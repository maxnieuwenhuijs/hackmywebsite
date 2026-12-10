// Helpers for the ownership-verification tests (tests/api/verify-*.test.mjs and
// tests/e2e/verify-*.spec.mjs): driving the /domains forms, the fake DNS server
// and the fake HTTPS site.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "./db.mjs";
import { TEST, WEB_ROOT } from "./env.mjs";
import { Client, waitForApp } from "./http.mjs";
import { VERIFY_URLS, publishValueFor } from "./verify-stack.mjs";

export { publishValueFor };

export const TXT_LABEL = "_hackmywebsite";
export const WELL_KNOWN = "/.well-known/hackmywebsite-verification.txt";
export const PUBLISH_VALUE = /hmw-verify=[0-9a-f]{40}/;

// ------------------------------------------------------------ fake servers

async function control(base, method, route, body) {
  const send = () =>
    fetch(`${base}${route}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  let response;
  try {
    response = await send();
  } catch {
    // A kept-alive connection that the server closed at that very moment. Every control call may be repeated.
    await new Promise((resolve) => setTimeout(resolve, 250));
    response = await send();
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${method} ${base}${route} answered ${response.status}: ${JSON.stringify(data)}`);
  return data;
}

/**
 * Whether the DNS, file and meta checks can run for real: both fake servers answer
 * and the app was started with the VERIFY_* overrides. Returns { ready, reason }.
 */
export async function networkReady() {
  const [dns, site, hooks] = await Promise.all([
    fetch(`${VERIFY_URLS.dnsControl}/__health`).then((response) => response.ok).catch(() => false),
    fetch(`${VERIFY_URLS.siteControl}/__health`).then((response) => response.ok).catch(() => false),
    fetch(`${TEST.appUrl}/api/domains/test-hooks`).then((response) => (response.ok ? response.json() : null)).catch(() => null),
  ]);
  if (!dns || !site) return { ready: false, reason: "the fake DNS server and fake HTTPS site are not running (stack.mjs does not start them yet)" };
  if (!hooks?.dns || !hooks?.https || !hooks?.loopback || !hooks?.authority) {
    return { ready: false, reason: "the app was started without the VERIFY_* overrides (env.mjs does not set them yet)" };
  }
  return { ready: true, reason: "" };
}

export const dns = {
  set: (name, type, values) => control(VERIFY_URLS.dnsControl, "PUT", "/__dns", { name, type, values }),
  remove: (name) => control(VERIFY_URLS.dnsControl, "DELETE", `/__dns?name=${encodeURIComponent(name)}`),
  fail: (name, mode = "servfail", times = 1) => control(VERIFY_URLS.dnsControl, "POST", "/__dns/fail", { name, mode, times }),
  queries: async (name) => (await control(VERIFY_URLS.dnsControl, "GET", `/__queries?name=${encodeURIComponent(name)}`)).queries,
};

export const site = {
  set: (host, routePath, route = {}) => control(VERIFY_URLS.siteControl, "PUT", "/__site", { host, path: routePath, ...route }),
  tls: (host, mode) => control(VERIFY_URLS.siteControl, "PUT", "/__site/tls", { host, mode }),
  remove: (host) => control(VERIFY_URLS.siteControl, "DELETE", `/__site?host=${encodeURIComponent(host)}`),
  requests: async (host) => (await control(VERIFY_URLS.siteControl, "GET", `/__requests?host=${encodeURIComponent(host)}`)).requests,
};

/** Publish the TXT record a customer would add. */
export function publishTxt(host, value) {
  return dns.set(`${TXT_LABEL}.${host}`, "TXT", Array.isArray(value) ? value : [value]);
}

export function removeTxt(host) {
  return dns.remove(`${TXT_LABEL}.${host}`);
}

/** Make a test host resolve to the fake HTTPS site. */
export function pointAtSite(host) {
  return dns.set(host, "A", ["127.0.0.1"]);
}

/** Serve the verification file on a host that resolves to the fake site. */
export async function publishFile(host, value) {
  await pointAtSite(host);
  await site.set(host, WELL_KNOWN, { body: `${value}\n` });
}

/** Serve a home page with the verification meta tag in its head. */
export async function publishMeta(host, value) {
  await pointAtSite(host);
  await site.set(host, "/", {
    headers: { "content-type": "text/html; charset=utf-8" },
    body: `<!doctype html><html><head><title>Test site</title><meta name="hackmywebsite-verification" content="${value}"></head><body><h1>Hello</h1></body></html>`,
  });
}

// ------------------------------------------------------------------- forms

function decodeEntities(value) {
  return value.replaceAll("&amp;", "&").replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">");
}

/**
 * Like Client.submitActionForm, but values in `fields` REPLACE hidden inputs of the
 * same name. That is what a forged request does: keep the action id, swap the ids.
 */
export async function submitForged(client, pagePath, pick, fields = {}) {
  const page = await getPage(client, pagePath);
  const html = await page.text();
  if (page.status !== 200) throw new Error(`submitForged: GET ${pagePath} answered ${page.status}`);
  const forms = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map((match) => match[0]);
  const form = forms.find(typeof pick === "function" ? pick : (formHtml) => formHtml.includes(pick));
  if (!form) throw new Error(`submitForged: no form on ${pagePath} matches ${String(pick)}`);
  const body = new FormData();
  for (const input of form.matchAll(/<input\b[^>]*>/gi)) {
    const name = input[0].match(/\bname="([^"]*)"/i)?.[1];
    const type = (input[0].match(/\btype="([^"]*)"/i)?.[1] || "text").toLowerCase();
    if (!name || type !== "hidden" || name in fields) continue;
    body.append(name, decodeEntities(input[0].match(/\bvalue="([^"]*)"/i)?.[1] ?? ""));
  }
  for (const [name, value] of Object.entries(fields)) body.append(name, String(value));
  const response = await client.fetch(pagePath, { method: "POST", headers: { origin: client.baseUrl, accept: "text/html" }, body });
  const location = response.headers.get("location");
  await response.arrayBuffer().catch(() => undefined);
  return { status: response.status, location };
}

/** Query parameters of a redirect location: { domain, method, error, notice }. */
export function outcome(result) {
  const url = new URL(result.location || "/", TEST.appUrl);
  return { status: result.status, path: url.pathname, ...Object.fromEntries(url.searchParams) };
}

/** The visible text of a page: no tags, scripts or comments, the common entities decoded, white space folded. */
export function pageText(html) {
  return decodeEntities(html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
}

/**
 * Load a page now and keep one of its forms to post later: what a tab that stayed open does
 * while something changes behind it. Returns post(fields), where `fields` replace hidden inputs
 * of the same name. post() answers the redirect outcome plus its raw location.
 */
export async function captureForm(client, pagePath, pick) {
  const page = await getPage(client, pagePath);
  const html = await page.text();
  if (page.status !== 200) throw new Error(`captureForm: GET ${pagePath} answered ${page.status}`);
  const forms = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map((match) => match[0]);
  const form = forms.find(typeof pick === "function" ? pick : (formHtml) => formHtml.includes(pick));
  if (!form) throw new Error(`captureForm: no form on ${pagePath} matches ${String(pick)}`);
  const hidden = [];
  for (const input of form.matchAll(/<input\b[^>]*>/gi)) {
    const name = input[0].match(/\bname="([^"]*)"/i)?.[1];
    const type = (input[0].match(/\btype="([^"]*)"/i)?.[1] || "text").toLowerCase();
    if (name && type === "hidden") hidden.push([name, decodeEntities(input[0].match(/\bvalue="([^"]*)"/i)?.[1] ?? "")]);
  }
  return async (fields = {}) => {
    const body = new FormData();
    for (const [name, value] of hidden) if (!(name in fields)) body.append(name, value);
    for (const [name, value] of Object.entries(fields)) body.append(name, String(value));
    const response = await client.fetch(pagePath, { method: "POST", headers: { origin: client.baseUrl, accept: "text/html" }, body });
    const location = response.headers.get("location");
    await response.arrayBuffer().catch(() => undefined);
    return { ...outcome({ status: response.status, location }), location };
  };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The dev server answers 500 for a moment while it recompiles a file another agent
 * just saved. Loading a page has no side effect, so a page load is tried again.
 */
export async function getPage(client, pagePath) {
  for (let attempt = 0; ; attempt++) {
    const response = await client.get(pagePath);
    if (response.status < 500 || attempt >= 3) return response;
    await response.arrayBuffer().catch(() => undefined);
    await pause(5000);
  }
}

/** True while the dev server as a whole answers, false while a broken save has taken every route down. */
async function serverUp() {
  try {
    const response = await fetch(`${TEST.appUrl}/api/health`);
    await response.arrayBuffer().catch(() => undefined);
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Client.submitActionForm, tried again in two cases, neither of which can submit twice:
 * the page that holds the form answered 5xx (nothing was posted yet), or the post itself
 * answered 5xx while the health check failed too (the server was down for a recompile, so
 * no action ran). A 5xx from a healthy server is the action's own failure and is returned.
 */
export async function submitForm(client, pagePath, pick, fields = {}) {
  for (let attempt = 0; ; attempt++) {
    let result;
    try {
      result = await client.submitActionForm(pagePath, pick, fields);
    } catch (error) {
      if (attempt >= 3 || !/answered 5\d\d/.test(String(error?.message))) throw error;
      await pause(5000);
      continue;
    }
    if (result.status < 500 || attempt >= 3 || (await serverUp())) return result;
    await waitForApp();
  }
}

/** A signed-in customer. Returns { client, email, user }. */
export async function signedInCustomer(email) {
  const client = new Client();
  await client.loginAs(email);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  return { client, email, user };
}

/** Add a domain through the form. Returns the redirect outcome plus the Domain row (or null). */
export async function addDomain(client, hostname) {
  const result = outcome(await submitForm(client, "/domains?add=1", 'name="hostname"', { hostname }));
  const domain = result.domain ? await prisma.domain.findUnique({ where: { id: result.domain } }) : null;
  return { ...result, row: domain };
}

/**
 * The page of one domain, which shows one screen at a time. Without a method that is where the domain stands: its
 * proof and its assessments, or the choice of a method while nothing proves it. With a method it is a step of that
 * method, such as "email" with step "mailbox" or "code".
 */
export async function domainPage(client, domainId, method = null, step = null) {
  const response = await getPage(client, domainUrl(domainId, method, step));
  return { status: response.status, html: await response.text() };
}

export function domainUrl(domainId, method = null, step = null) {
  return `/domains?domain=${domainId}${method ? `&method=${method}` : ""}${step ? `&step=${step}` : ""}`;
}

/** The value the page tells the customer to publish. */
export async function readPublishValue(client, domainId, method = "dns") {
  const { html } = await domainPage(client, domainId, method);
  const value = html.match(PUBLISH_VALUE)?.[0];
  if (!value) throw new Error(`No publish value on /domains?domain=${domainId}&method=${method}`);
  return value;
}

/** Press "Check now" for the DNS, file or meta method. */
export async function checkNow(client, domainId, method) {
  return outcome(await submitForm(client, domainUrl(domainId, method), (form) => form.includes(`name="method" value="${method}"`)));
}

export async function sendCode(client, domainId, email) {
  return outcome(await submitForm(client, domainUrl(domainId, "email", "mailbox"), 'name="email"', { email }));
}

export async function enterCode(client, domainId, code) {
  return outcome(await submitForm(client, domainUrl(domainId, "email", "code"), 'name="code"', { code }));
}

/** The confirmation step of "Remove domain" on /domains. */
export const removePage = (domainId) => `/domains?domain=${domainId}&remove=confirm`;

/** The removal form, which exists only on the confirmation step. */
export const REMOVE_FORM = 'name="confirm" value="remove"';

/** Remove a domain the way a customer does: open the confirmation step and confirm. */
export async function removeDomain(client, domainId) {
  return outcome(await submitForm(client, removePage(domainId), REMOVE_FORM));
}

/** The eight digits in a verification mail (S4). */
export function codeFromMail(message) {
  const code = `${message.text || ""}`.match(/Verification code: (\d{8})\b/)?.[1];
  if (!code) throw new Error("The mail has no verification code line");
  return code;
}

/** A code of the same length that is certainly not the given one. */
export function otherCode(code, offset = 1) {
  return String((Number(code) + offset) % 10 ** code.length).padStart(code.length, "0");
}

// ------------------------------------------------------ signed authorization

export const PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1");

export const SIGNER = {
  signerName: "Dana Smith",
  signerTitle: "Chief Technology Officer",
  organisation: "Example Trading BV",
  signerEmail: "dana.smith@example-trading.test",
  signerPhone: "+31 20 123 4567",
};

const CP1252 = new TextDecoder("windows-1252");

/**
 * The text of a PDF the app made (src/lib/pdf-core.ts), page by page: the words on one line joined
 * by a space, the lines from the top of the page down. It reads no other PDF.
 */
export function pdfPages(bytes) {
  const source = Buffer.from(bytes).toString("latin1");
  const pages = [];
  for (const stream of source.matchAll(/stream\n([\s\S]*?)\nendstream/g)) {
    const lines = new Map();
    for (const op of stream[1].matchAll(/1 0 0 1 (-?[\d.]+) (-?[\d.]+) Tm \(((?:\\.|[^\\)])*)\) Tj/g)) {
      const text = op[3].replace(/\\([0-7]{3})|\\(.)/g, (_, octal, char) => (octal ? CP1252.decode(Uint8Array.of(parseInt(octal, 8))) : char));
      const row = lines.get(op[2]) ?? [];
      row.push({ x: Number(op[1]), text });
      lines.set(op[2], row);
    }
    pages.push(
      [...lines.entries()]
        .sort(([a], [b]) => Number(b) - Number(a))
        .map(([, row]) => row.sort((a, b) => a.x - b.x).map((part) => part.text).join(" "))
        .join("\n"),
    );
  }
  return pages;
}

/** Post the upload form of the signed-authorization method. `file: null` sends no file. */
export async function uploadAuthorization(client, domainId, { fields = SIGNER, file = { name: "signed.pdf", bytes: PDF_BYTES, type: "application/pdf" }, confirm = true, origin = TEST.appUrl } = {}) {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) if (value !== undefined && value !== null) body.append(name, String(value));
  if (file) body.append("document", new Blob([file.bytes], { type: file.type || "application/octet-stream" }), file.name);
  if (confirm) body.append("confirm", "on");
  const response = await client.fetch(`/api/domains/${domainId}/authorization`, { method: "POST", headers: origin ? { origin } : {}, body });
  const location = response.headers.get("location");
  await response.arrayBuffer().catch(() => undefined);
  return outcome({ status: response.status, location });
}

/** Where the app stored an uploaded document. The test stack uses data/test-authorizations, a plain dev start data/authorizations. */
export function storedDocumentPath(storedAs) {
  for (const directory of ["test-authorizations", "authorizations"]) {
    const candidate = path.join(WEB_ROOT, "data", directory, storedAs);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export async function adminClient() {
  const client = new Client();
  await client.loginAs(TEST.adminEmail);
  return client;
}

/** Outcome of an admin action on /admin/verifications. */
export async function adminAction(client, pagePath, pick, fields = {}) {
  return outcome(await submitForm(client, pagePath, pick, fields));
}

/** The result of the newest staff re-check of a domain, as recorded in the audit trail. */
export async function lastRecheck(domainId) {
  const row = await prisma.auditLog.findFirst({ where: { target: `domain:${domainId}`, action: "domain.recheck" }, orderBy: { createdAt: "desc" } });
  return row?.meta?.result ?? null;
}

/** Ask for a re-check as staff (the same function a run start calls) and return its result. */
export async function recheckAsStaff(admin, domainId) {
  const result = await adminAction(admin, `/admin/verifications?domain=${domainId}`, (form) => form.includes("Re-check now"));
  if (result.status !== 303 || result.done !== "rechecked") throw new Error(`Re-check did not run: ${JSON.stringify(result)}`);
  return lastRecheck(domainId);
}

// ---------------------------------------------------------------- fixtures

const DAY = 24 * 60 * 60 * 1000;

/**
 * A verified domain with its proof row, written straight to the database.
 * method "email" (default) and "manual" pass the re-check without any DNS.
 * method "dns", "file" or "meta" is re-checked live: publish publishValueFor(domain) as well.
 */
export async function verifiedDomainFixture(user, hostname, { method = "email", expiresInDays = 90, verifiedDaysAgo = 0 } = {}) {
  const verifiedAt = new Date(Date.now() - verifiedDaysAgo * DAY);
  const expiresAt = new Date(Date.now() + expiresInDays * DAY);
  const domain = await prisma.domain.create({
    data: { userId: user.id, hostname, status: "VERIFIED", method, verifiedMethod: method, verifiedAt, expiresAt },
  });
  const evidence = { method, hostname, mode: "test-fixture" };
  const proof = await prisma.ownershipProof.create({
    data: {
      domainId: domain.id,
      userId: user.id,
      accountEmail: (user.email || "").toLowerCase(),
      hostname,
      method,
      evidence,
      evidenceHash: "0".repeat(64),
      scope: { hosts: [hostname, `www.${hostname}`], scheme: "https", port: 443 },
      ip: "100.64.0.1",
      userAgent: "test-fixture",
      verifiedAt,
      validUntil: expiresAt,
    },
  });
  const updated = await prisma.domain.update({ where: { id: domain.id }, data: { evidence: { proofId: proof.id, method, verifiedAt: verifiedAt.toISOString() } } });
  return { domain: updated, proof };
}

// -------------------------------------------------------------------- runs
//
// Runs that wait or are queued, written straight to the database with their hold,
// so the ownership tests can see what a verification or a withdrawal does to them.
// No test here ever claims a run, and no worker test can be handed one of these: a fixture
// run has no RunAuthorization row, and the start gate never hands out a run without one.
// Every fixture run is closed again with closeRunFixtures().

/** Behind every real run in the line, so a worker test that walks the queue meets its own runs first. */
export const FIXTURE_QUEUED_AT = () => new Date(Date.now() + 6 * 60 * 60 * 1000);

/**
 * An open run of `user` for `domain`, with the money held for it: a credit lot for the
 * budget, the HOLD ledger row and the wallet's held amount, as queueing a run writes them.
 * status: "PENDING_VERIFICATION" (parked, the default), "QUEUED", or "RUNNING" with the
 * lease fields in `data` (no worker is attached to it).
 */
export async function openRunFixture(user, domain, { status = "PENDING_VERIFICATION", budgetCents = 5000, queuedAt = FIXTURE_QUEUED_AT(), data = {} } = {}) {
  const before = await prisma.wallet.findUniqueOrThrow({ where: { userId: user.id } });
  const payment = await prisma.payment.create({
    data: { userId: user.id, provider: "test", providerId: `test-verify-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`, amountCents: budgetCents, status: "PAID", raw: { mode: "test" } },
  });
  await prisma.creditLot.create({
    data: { userId: user.id, cents: budgetCents, remainingCents: budgetCents, source: "test", paymentId: payment.id, expiresAt: new Date(Date.now() + 42 * DAY) },
  });
  await prisma.ledgerEntry.create({
    data: { userId: user.id, kind: "TOPUP", amountCents: budgetCents, balanceAfterCents: before.balanceCents - before.heldCents + budgetCents, meta: { paymentId: payment.id, provider: "test" } },
  });
  const run = await prisma.run.create({
    data: {
      userId: user.id,
      domainId: domain.id,
      url: `https://${domain.hostname}/`,
      host: domain.hostname,
      tier: "RECON",
      mode: "RECON",
      engine: "SWARM",
      status,
      customerBudgetCents: budgetCents,
      internalCapCents: Math.floor(budgetCents / 12.5),
      queuedAt,
      briefingPlan: { thresholds: [50], version: 1 },
      ...data,
    },
  });
  await prisma.ledgerEntry.create({
    data: { userId: user.id, runId: run.id, kind: "HOLD", amountCents: -budgetCents, balanceAfterCents: before.balanceCents - before.heldCents, meta: { tier: "RECON", budgetCents } },
  });
  await prisma.wallet.update({ where: { userId: user.id }, data: { balanceCents: { increment: budgetCents }, heldCents: { increment: budgetCents } } });
  return run;
}

/**
 * An assessment that finished long ago, with the authorization record its queueing wrote
 * (D7): who agreed to what, on which proof. COMPLETE and settled, so no queue, sweep or
 * worker ever looks at it, and no money is held for it.
 */
export async function finishedRunFixture(user, domain, proof) {
  const finishedAt = new Date(Date.now() - 2 * DAY);
  const run = await prisma.run.create({
    data: {
      userId: user.id,
      domainId: domain.id,
      url: `https://${domain.hostname}/`,
      host: domain.hostname,
      tier: "RECON",
      mode: "RECON",
      engine: "SWARM",
      status: "COMPLETE",
      customerBudgetCents: 5000,
      internalCapCents: 400,
      internalCostCents: 100,
      chargedCents: 1250,
      queuedAt: new Date(finishedAt.getTime() - 60 * 60 * 1000),
      startedAt: new Date(finishedAt.getTime() - 50 * 60 * 1000),
      finishedAt,
    },
  });
  const statement = "I am authorized to test this website and I authorize hackmywebsite.ai to assess it within the chosen tier.";
  const authorization = await prisma.runAuthorization.create({
    data: {
      runId: run.id,
      userId: user.id,
      accountEmail: (user.email || "").toLowerCase(),
      hostname: domain.hostname,
      url: run.url,
      tier: "RECON",
      mode: "RECON",
      statementVersion: "verify-test-1",
      statementHash: createHash("sha256").update(statement).digest("hex"),
      statement,
      ownershipProofId: proof?.id ?? null,
      ownership: { proofId: proof?.id ?? null, method: proof?.method ?? null, mode: "test-fixture" },
      ip: "100.64.0.9",
      userAgent: "verify-test-fixture",
      acceptedAt: run.queuedAt,
    },
  });
  return { run, authorization };
}

/**
 * The queue is one line for every suite, and the suites that claim runs empty it first
 * (drainQueue in queue.mjs, clearRunQueue in journey.mjs). A fixture run that is QUEUED
 * or RUNNING at that moment is closed with it. True when that happened to one of `runIds`.
 */
export async function closedByAnotherSuite(runIds) {
  const closed = await prisma.run.findMany({ where: { id: { in: runIds.filter(Boolean) }, status: "CANCELLED" }, select: { error: true } });
  return closed.some((run) => /^(Removed by test setup|Closed by the e2e suite)/.test(run.error || ""));
}

/** Close fixture runs that are still open and give their hold back. Safe to call twice. */
export async function closeRunFixtures(runIds) {
  const open = await prisma.run.findMany({ where: { id: { in: runIds.filter(Boolean) }, status: { in: ["QUEUED", "RUNNING", "REPORTING", "PENDING_VERIFICATION"] } } });
  for (const run of open) {
    await prisma.$transaction(async (tx) => {
      const wallet = await tx.wallet.findUnique({ where: { userId: run.userId } });
      if (wallet) await tx.wallet.update({ where: { userId: run.userId }, data: { heldCents: Math.max(0, wallet.heldCents - run.customerBudgetCents) } });
      await tx.run.update({
        where: { id: run.id },
        data: { status: "CANCELLED", cancelRequested: true, finishedAt: new Date(), leaseExpiresAt: null, error: "Closed by the ownership tests" },
      });
    });
  }
}
