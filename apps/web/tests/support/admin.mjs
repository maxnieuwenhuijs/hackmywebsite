// Helpers for the admin-area tests.
//
// - listAdminRoutes()        every page and route handler under /admin, read from the filesystem
// - listConsolePages()       the pages the menu of the console leads to, read the same way
// - forgedTrees(), forgedGet()  the partial-render request that asks Next.js for a page without its layout
// - captureForms(), replayForm() take a server-action form from a page one identity can see and
//                              post it with another identity's cookies
// - createAdminFixtures()    one recognisable row per admin table, and their clean-up

import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "./db.mjs";
import { TEST, WEB_ROOT } from "./env.mjs";
import { addBalance, createCustomer, createSealedReport, createUserKey, unique, uniqueEmail, uniqueHost } from "./factories.mjs";
import { Client } from "./http.mjs";

const APP_DIR = path.join(WEB_ROOT, "src", "app");

// ---------------------------------------------------------------------------
// Route enumeration
// ---------------------------------------------------------------------------

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/**
 * Every page.tsx and route.ts under src/app/admin and src/app/api/admin.
 * Returns [{ kind: "page" | "route", pattern: "/admin/customers/[id]", file, methods }].
 * Route groups "(name)" do not appear in the URL and are dropped.
 */
export function listAdminRoutes() {
  const roots = [path.join(APP_DIR, "admin"), path.join(APP_DIR, "api", "admin")];
  const routes = [];
  for (const root of roots) {
    for (const file of walk(root)) {
      const base = path.basename(file);
      const kind = /^page\.(tsx|ts|jsx|js)$/.test(base) ? "page" : /^route\.(ts|js)$/.test(base) ? "route" : null;
      if (!kind) continue;
      const segments = path
        .relative(APP_DIR, path.dirname(file))
        .split(path.sep)
        .filter((segment) => segment && !/^\(.*\)$/.test(segment));
      const source = fs.readFileSync(file, "utf8");
      const methods = kind === "route" ? [...source.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]) : ["GET"];
      routes.push({ kind, pattern: `/${segments.join("/")}`, file: path.relative(WEB_ROOT, file).replaceAll("\\", "/"), methods });
    }
  }
  return routes.sort((a, b) => a.pattern.localeCompare(b.pattern));
}

/** Where a role without the right is sent: a page under /admin that is no place of the menu. */
const OFF_MENU = new Set(["/admin/not-allowed"]);

/**
 * The pages the menu of the console leads to: the overview, and every folder directly under
 * src/app/admin with a page of its own. Read from the filesystem, so the tests of the menu
 * follow a page that is added or removed, and need no list of their own to keep up.
 */
export function listConsolePages() {
  return listAdminRoutes()
    .filter((route) => route.kind === "page" && /^\/admin(\/[^/[]+)?$/.test(route.pattern) && !OFF_MENU.has(route.pattern))
    .map((route) => route.pattern);
}

/** Every "use server" module under src/app/admin, with the source of each exported action. */
export function listAdminActions() {
  const actions = [];
  for (const file of walk(path.join(APP_DIR, "admin"))) {
    if (!/\.(ts|tsx)$/.test(file)) continue;
    const source = fs.readFileSync(file, "utf8");
    if (!/^\s*["']use server["'];?/m.test(source)) continue;
    const relative = path.relative(WEB_ROOT, file).replaceAll("\\", "/");
    const starts = [...source.matchAll(/export\s+async\s+function\s+([A-Za-z0-9_]+)\s*\(/g)];
    starts.forEach((match, index) => {
      const end = index + 1 < starts.length ? starts[index + 1].index : source.length;
      actions.push({ file: relative, name: match[1], body: source.slice(match.index, end) });
    });
  }
  return actions;
}

/**
 * Fill the dynamic segments of a route pattern from the fixtures.
 * Returns { path, params } or null when a segment cannot be filled.
 */
export function resolveRoute(pattern, fixtures) {
  const area = pattern.split("/").filter(Boolean).find((segment) => !["admin", "api"].includes(segment) && !segment.startsWith("["));
  const byArea = {
    customers: fixtures.customer.user.id,
    abuse: fixtures.ticket.id,
    egress: fixtures.pool.id,
    audit: fixtures.audit.id,
    runs: fixtures.run.id,
    verifications: fixtures.pendingDomain.id,
    payments: fixtures.payment.id,
    email: fixtures.mail.id,
    workers: fixtures.worker.id,
  };
  const params = {};
  let ok = true;
  const filled = pattern.replace(/\[(?:\.\.\.)?([^\]]+)\]/g, (_, name) => {
    const value = byArea[area];
    if (!value) ok = false;
    params[name] = value || "";
    return encodeURIComponent(value || "missing");
  });
  return ok ? { path: filled, params } : null;
}

// ---------------------------------------------------------------------------
// The forged partial-render request
// ---------------------------------------------------------------------------

function segmentFor(patternSegment, params) {
  const match = patternSegment.match(/^\[(\.\.\.)?([^\]]+)\]$/);
  if (!match) return patternSegment;
  // [param name, cache key, type, static siblings]
  return [match[2], String(params[match[2]] ?? ""), match[1] ? "c" : "d", null];
}

function nest(segments, leaf) {
  let node = leaf;
  for (let index = segments.length - 1; index >= 0; index--) node = [segments[index], { children: node }, null, null];
  return ["", { children: node }, null, null];
}

/**
 * Next.js renders only the route segments that the client says it does not have yet
 * (the Next-Router-State-Tree header). A forged header that claims "I already have the
 * admin layout" makes the server render the page alone, without the layout and its guard.
 *
 * Returns one tree per depth: the layout claimed, every deeper parent claimed, and finally
 * everything claimed except the page itself. Each is { label, header }.
 */
export function forgedTrees(pattern, params = {}) {
  const segments = pattern.split("/").filter(Boolean).map((segment) => segmentFor(segment, params));
  const trees = [];
  for (let depth = 1; depth <= segments.length; depth++) {
    const claimed = segments.slice(0, depth);
    const last = depth === segments.length;
    const leaf = last
      ? ['__PAGE__?{"forged":"1"}', {}, null, null]
      : ["__forged__", { children: ["__PAGE__", {}, null, null] }, null, null];
    trees.push({
      label: last ? "everything but the page claimed" : `${depth} segment${depth === 1 ? "" : "s"} claimed`,
      header: encodeURIComponent(JSON.stringify(nest(claimed, leaf))),
    });
  }
  return trees;
}

/** GET a page the way the client router would during a navigation, with a forged router state. */
export async function forgedGet(client, urlPath, tree) {
  const response = await client.fetch(urlPath, { headers: { rsc: "1", "next-router-state-tree": tree.header } });
  return { status: response.status, type: response.headers.get("content-type") || "", body: await response.text() };
}

/** Text of every <h1> in an HTML document or a React server payload. */
export function headings(body) {
  const found = [];
  for (const match of body.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)) {
    found.push(match[1].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").trim());
  }
  for (const match of body.matchAll(/\["\$","h1",[^\]]*?"children":"((?:[^"\\]|\\.)*)"/g)) found.push(match[1].trim());
  if (/\["\$","h1",/.test(body) && found.length === 0) found.push("(h1 with nested content)");
  return found;
}

// ---------------------------------------------------------------------------
// Server-action forms: capture as one identity, replay as another
// ---------------------------------------------------------------------------

function decodeEntities(value) {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

/**
 * GET a page as text, following redirects. Returns { status, html }.
 * While several people edit the app, the dev server now and then answers one request
 * with a 500 ("module factory is not available", a hot-reload race). That says nothing
 * about the page, so a 500 is asked again after a pause, twice at most.
 */
export async function getPage(client, pagePath) {
  let response = await client.get(pagePath);
  for (let attempt = 0; attempt < 2 && response.status === 500; attempt++) {
    await response.arrayBuffer().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 8000));
    response = await client.get(pagePath);
  }
  return { status: response.status, html: await response.text() };
}

/**
 * Load a page and return its server-action forms.
 * Each form is { html, page, fields: [[name, value]], action: string | null }.
 * `fields` holds what a browser would post untouched: hidden inputs (the action id among them),
 * checked boxes, selected options and prefilled text.
 */
export async function captureForms(client, pagePath) {
  const { status, html } = await getPage(client, pagePath);
  if (status !== 200) throw new Error(`captureForms: GET ${pagePath} answered ${status}`);
  return formsIn(html, pagePath);
}

/** The forms in a page that was already fetched from `pagePath`. Same result as captureForms(), without a second request. */
export function formsIn(html, pagePath) {
  const forms = [];
  for (const match of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const formHtml = match[0];
    const fields = [];
    for (const input of formHtml.matchAll(/<input\b[^>]*>/gi)) {
      const tag = input[0];
      const name = tag.match(/\bname="([^"]*)"/i)?.[1];
      if (!name) continue;
      const type = (tag.match(/\btype="([^"]*)"/i)?.[1] || "text").toLowerCase();
      const value = decodeEntities(tag.match(/\bvalue="([^"]*)"/i)?.[1] ?? "");
      if (type === "hidden") fields.push([name, value]);
      else if (type === "radio" || type === "checkbox") {
        if (/\bchecked\b/i.test(tag)) fields.push([name, value || "on"]);
      } else if (!["submit", "button", "file"].includes(type) && value) fields.push([name, value]);
    }
    for (const select of formHtml.matchAll(/<select\b[^>]*\bname="([^"]*)"[^>]*>([\s\S]*?)<\/select>/gi)) {
      const options = [...select[2].matchAll(/<option\b([^>]*)>/gi)];
      const chosen = options.find((option) => /\bselected\b/i.test(option[1])) || options[0];
      const value = chosen ? decodeEntities(chosen[1].match(/\bvalue="([^"]*)"/i)?.[1] ?? "") : "";
      fields.push([select[1], value]);
    }
    for (const area of formHtml.matchAll(/<textarea\b[^>]*\bname="([^"]*)"[^>]*>([\s\S]*?)<\/textarea>/gi)) {
      if (area[2]) fields.push([area[1], decodeEntities(area[2])]);
    }
    const isAction = fields.some(([name]) => name.startsWith("$ACTION_"));
    const action = match[1].match(/\baction="([^"]*)"/i)?.[1] ?? null;
    forms.push({ html: formHtml, page: pagePath, fields, action: action ? decodeEntities(action) : null, isAction });
  }
  return forms;
}

/** The first captured form whose HTML contains `pick`, or for which pick(form) is true. */
export function pickForm(forms, pick) {
  const matcher = typeof pick === "function" ? pick : (form) => form.html.includes(pick);
  const form = forms.find(matcher);
  if (!form) throw new Error(`pickForm: none of the ${forms.length} forms matches ${String(pick)}`);
  return form;
}

/**
 * Post a captured form with `client`'s cookies, the way a browser without JavaScript would.
 * Use it to replay an admin's form as a customer or as a signed-out visitor: the action id is
 * the admin's, the identity is the caller's. `fields` overrides or adds values; null removes one.
 * Returns { status, location, body }.
 */
export async function replayForm(client, form, fields = {}) {
  const body = new FormData();
  const overridden = new Set(Object.keys(fields));
  for (const [name, value] of form.fields) {
    if (!overridden.has(name)) body.append(name, value);
  }
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === false) continue;
    body.append(name, value === true ? "on" : String(value));
  }
  const response = await client.fetch(form.page, {
    method: "POST",
    headers: { origin: client.baseUrl, accept: "text/html,application/xhtml+xml" },
    body,
  });
  const location = response.headers.get("location");
  const text = await response.text().catch(() => "");
  return { status: response.status, location, body: text };
}

/** Capture a form as `owner` and submit it as `owner` too: the normal, permitted path. */
export async function submitForm(owner, pagePath, pick, fields = {}) {
  const form = pickForm(await captureForms(owner, pagePath), pick);
  return replayForm(owner, form, fields);
}

// ---------------------------------------------------------------------------
// Identities
// ---------------------------------------------------------------------------

/**
 * A staff session past its second factor. The role comes from the stack's lists (S3d):
 * TEST.adminEmail and TEST.secondAdminEmail are ADMIN, TEST.opsEmail is OPS and
 * TEST.supportEmail is SUPPORT.
 */
export async function adminClient(email = TEST.adminEmail) {
  const client = new Client();
  await client.loginAs(email);
  return client;
}

/** The staff member with the Ops role, past its second factor. */
export async function opsClient() {
  return adminClient(TEST.opsEmail);
}

/** The staff member with the Support role, past its second factor. */
export async function supportClient() {
  return adminClient(TEST.supportEmail);
}

export async function customerClient(email = uniqueEmail("admin-outsider")) {
  const client = new Client();
  await client.loginAs(email);
  return client;
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const toNumber = (ip) => ip.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);

/**
 * A free block inside the documentation ranges (RFC 5737), which are never published
 * as ours: 192.0.2.0/24 and 198.51.100.0/24. It overlaps no pool that exists now.
 * (203.0.113.0/24 is left alone: the seeded demo pool lives there.)
 *
 * It also holds no address that a run, an egress assignment or a worker still names.
 * Earlier tests and journeys delete their pools but can leave runs behind, and a block
 * that reused such an address would let a search by address and time find those runs.
 */
export async function freeFixtureCidr(prefix = 30) {
  const size = 2 ** (32 - prefix);
  const taken = (await prisma.egressPool.findMany({ select: { cidr: true } })).map((pool) => {
    const [network, bits] = pool.cidr.split("/");
    const start = toNumber(network);
    return [start, start + 2 ** (32 - Number(bits)) - 1];
  });
  const inRanges = (field) => ({ OR: [{ [field]: { startsWith: "192.0.2." } }, { [field]: { startsWith: "198.51.100." } }] });
  const [runs, measured, assignments, workers] = await Promise.all([
    prisma.run.findMany({ where: inRanges("egressIp"), select: { egressIp: true }, distinct: ["egressIp"] }),
    // S2: an address the portal measured for a run counts as used too (the abuse desk finds runs by it).
    prisma.run.findMany({ where: inRanges("sourceIpMeasured"), select: { sourceIpMeasured: true }, distinct: ["sourceIpMeasured"] }),
    prisma.egressAssignment.findMany({ where: inRanges("ip"), select: { ip: true }, distinct: ["ip"] }),
    prisma.worker.findMany({ where: inRanges("egressIp"), select: { egressIp: true } }),
  ]);
  for (const ip of [...runs.map((row) => row.egressIp), ...measured.map((row) => row.sourceIpMeasured), ...assignments.map((row) => row.ip), ...workers.map((row) => row.egressIp)]) {
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip || "")) taken.push([toNumber(ip), toNumber(ip)]);
  }
  const blocks = [];
  for (const base of ["192.0.2", "198.51.100"]) {
    for (let last = 0; last + size <= 256; last += size) blocks.push(`${base}.${last}`);
  }
  for (let attempt = 0; attempt < 200; attempt++) {
    const network = blocks[randomBytes(2).readUInt16BE(0) % blocks.length];
    const start = toNumber(network);
    if (taken.some(([from, to]) => start <= to && from <= start + size - 1)) continue;
    return `${network}/${prefix}`;
  }
  throw new Error("freeFixtureCidr: the documentation ranges are full of fixture pools. Delete leftovers from EgressPool.");
}

export async function createFixturePool({ prefix = 30, status = "OFFLINE" } = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const cidr = await freeFixtureCidr(prefix);
    try {
      return await prisma.egressPool.create({
        data: { cidr, region: "TEST", provider: `Fixture ${unique("pool")}`, status, ptr: null, notes: "Test fixture. Documentation range." },
      });
    } catch (error) {
      if (error?.code !== "P2002") throw error; // another test took the same block: pick again
    }
  }
  throw new Error("createFixturePool: could not claim a documentation range");
}

/**
 * One recognisable row for every admin table. `markers` are strings that only an
 * admin may ever see; `secrets` are strings that nobody may see, admin included.
 */
export async function createAdminFixtures() {
  const tag = unique("adm");
  const passphrase = `fixture-pass-${tag}`;
  const customer = await createCustomer({ email: uniqueEmail("admfix"), verifiedDomain: true });
  await addBalance(customer.user.id, 20_000);
  const payment = await prisma.payment.findFirstOrThrow({ where: { userId: customer.user.id }, orderBy: { createdAt: "desc" } });
  const key = await createUserKey(customer.user.id, passphrase);
  const deliveryCode = `FIXT-${randomBytes(2).toString("hex").toUpperCase()}-${randomBytes(2).toString("hex").toUpperCase()}`;
  const sealed = await createSealedReport({ user: customer.user, domain: customer.domain, key, code: deliveryCode });
  const pendingDomain = await prisma.domain.create({
    data: { userId: customer.user.id, hostname: uniqueHost("admfix-pending"), status: "PENDING" },
  });
  const mailSecret = `MAILSECRET-${tag}`;
  const mail = await prisma.emailOutbox.create({
    data: {
      userId: customer.user.id,
      kind: "fixture",
      toAddress: customer.user.email,
      subject: `Fixture mail ${tag}`,
      html: `<p>Body with ${mailSecret}</p>`,
      text: `Body with ${mailSecret}`,
      status: "sent",
      attempts: 1,
      providerId: "fixture",
      sentAt: new Date(),
    },
  });
  const workerTokenHash = randomBytes(32).toString("hex");
  const worker = await prisma.worker.create({
    data: { name: `fixture-worker-${tag}`, tokenHash: workerTokenHash, status: "DISABLED", version: "fixture" },
  });
  const pool = await createFixturePool();
  const audit = await prisma.auditLog.create({
    data: { actor: "system", action: `fixture.marker.${tag}`, target: `user:${customer.user.id}`, meta: { note: `audit-meta-${tag}` }, userId: customer.user.id },
  });
  const ticket = await prisma.abuseTicket.create({
    data: {
      reference: `AB-FIX-${tag}`.toUpperCase(),
      receivedAt: new Date(),
      channel: "email",
      sender: `soc-${tag}@reporter.e2e.test`,
      senderDomain: "reporter.e2e.test",
      deadlineAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      sourceIp: "198.51.100.77",
      target: customer.domain.hostname,
      nature: "scan",
      rawMessage: `Fixture notice ${tag}`,
      createdBy: "admin:fixture",
    },
  });

  const markers = {
    email: customer.user.email,
    host: customer.domain.hostname,
    pendingHost: pendingDomain.hostname,
    mailSubject: mail.subject,
    worker: worker.name,
    cidr: pool.cidr,
    auditAction: audit.action,
    ticketReference: ticket.reference,
    ticketSender: ticket.sender,
  };
  const secrets = {
    deliveryCode,
    deliveryToken: sealed.token,
    deliveryCodeHmac: sealed.delivery.codeHmac,
    deliveryTokenHash: sealed.delivery.tokenHash,
    workerTokenHash,
    encryptedPrivateKey: key.encryptedPrivateKey.slice(0, 48),
    kdfSalt: key.kdfSalt,
    mailBody: mailSecret,
    findingTitle: "Fixture finding",
    passphrase,
  };

  async function cleanup() {
    await prisma.abuseTicket.deleteMany({ where: { id: ticket.id } });
    await prisma.auditLog.deleteMany({ where: { id: audit.id } });
    await prisma.egressIpState.deleteMany({ where: { poolId: pool.id } });
    await prisma.egressPool.deleteMany({ where: { id: pool.id } });
    await prisma.worker.deleteMany({ where: { id: worker.id } });
    await prisma.emailOutbox.deleteMany({ where: { id: mail.id } });
    await prisma.run.deleteMany({ where: { userId: customer.user.id } });
    // Proofs and authorizations are kept on purpose when an account goes. Fixtures clean up their own.
    await prisma.runAuthorization.deleteMany({ where: { userId: customer.user.id } });
    await prisma.ownershipProof.deleteMany({ where: { userId: customer.user.id } });
    await prisma.user.deleteMany({ where: { id: customer.user.id } });
  }

  return { tag, customer, payment, key, run: sealed.run, sealed, pendingDomain, mail, worker, pool, audit, ticket, markers, secrets, cleanup };
}

export const FIXTURE_STATEMENT = "I am authorized to test this website and I authorize hackmywebsite.ai to assess it within the chosen tier.";

/**
 * A finished run of a fresh customer, as the abuse desk needs it: the source address it
 * used during a known window (on the run and as an egress assignment of `pool`), the
 * ownership proof from before the run and, unless authorize is false, the customer's
 * authorization for the run. The run is COMPLETE, so it never enters the queue.
 * Returns { customer, run, proof, authorization, host, cleanup }.
 */
export async function createAuthorizedRun({ pool, ip, from, to, authorize = true, tier = "PENTEST", findingTitle = "Fixture finding" }) {
  const customer = await createCustomer({ verifiedDomain: true });
  const host = customer.domain.hostname;
  const run = await prisma.run.create({
    data: {
      userId: customer.user.id,
      domainId: customer.domain.id,
      url: `https://${host}/`,
      host,
      tier,
      mode: tier === "RECON" ? "RECON" : "PENTEST",
      engine: "SWARM",
      status: "COMPLETE",
      customerBudgetCents: 20_000,
      internalCapCents: 1_600,
      chargedCents: 12_000,
      egressIp: ip,
      egressRange: pool.cidr,
      queuedAt: new Date(from.getTime() - 10 * 60_000),
      startedAt: from,
      finishedAt: to,
      findings: [{ title: findingTitle, severity: "high", status: "confirmed", endpoint: "/secret" }],
    },
  });
  await prisma.egressAssignment.create({ data: { poolId: pool.id, runId: run.id, ip, status: "OFFLINE", assignedAt: from, releasedAt: to } });
  // Ownership was proven before the run was queued, as it is in real life.
  const provenAt = new Date(from.getTime() - 2 * 60 * 60_000);
  await prisma.domain.update({ where: { id: customer.domain.id }, data: { verifiedAt: provenAt } });
  const proof = await prisma.ownershipProof.update({
    where: { id: (await prisma.ownershipProof.findFirstOrThrow({ where: { domainId: customer.domain.id } })).id },
    data: { verifiedAt: provenAt },
  });
  const authorization = authorize
    ? await prisma.runAuthorization.create({
        data: {
          runId: run.id,
          userId: customer.user.id,
          accountEmail: customer.user.email,
          hostname: host,
          url: run.url,
          tier,
          mode: run.mode,
          aggressive: false,
          statementVersion: "test-1",
          statementHash: createHash("sha256").update(FIXTURE_STATEMENT).digest("hex"),
          statement: FIXTURE_STATEMENT,
          ownershipProofId: proof.id,
          ownership: { proofId: proof.id, method: proof.method, verifiedAt: proof.verifiedAt.toISOString() },
          ip: "100.64.9.9",
          userAgent: "fixture-browser/1.0",
          acceptedAt: new Date(from.getTime() - 10 * 60_000),
        },
      })
    : null;

  async function cleanup() {
    await prisma.run.deleteMany({ where: { userId: customer.user.id } });
    await prisma.runAuthorization.deleteMany({ where: { userId: customer.user.id } });
    await prisma.ownershipProof.deleteMany({ where: { userId: customer.user.id } });
    await prisma.user.deleteMany({ where: { id: customer.user.id } });
  }
  return { customer, run, proof, authorization, host, cleanup };
}

/**
 * An open run of a fresh customer, written straight to the database: no worker claims
 * anything. With status "RUNNING" or "REPORTING" it has a fixture worker that never
 * asks for work, a lease that is still valid and, when `pool` and `ip` are given, that
 * source address. "QUEUED" and "PENDING_VERIFICATION" wait.
 *
 * The run cannot end up in another suite's hands: a waiting run is created without a
 * RunAuthorization, and a worker is never handed such a run (contract D8). Pass
 * authorize: true only for a run that is already being worked on. A parked run
 * (PENDING_VERIFICATION) gets a lapsed ownership proof, so the runs job leaves it parked.
 *
 * The budget is held on the wallet the way the app holds it (HOLD ledger row), so the
 * money that a stop releases or charges can be checked.
 * Returns { customer, run, host, worker, proof, authorization, cleanup }.
 */
export async function createOpenRun({
  status = "RUNNING",
  pool = null,
  ip = null,
  authorize = false,
  customer = null,
  budgetCents = 5_000,
  internalCostCents = 100,
  leaseMs = 10 * 60_000,
} = {}) {
  const working = status === "RUNNING" || status === "REPORTING";
  if (authorize && !working) throw new Error("createOpenRun: only a run that is being worked on may carry an authorization, or a worker could claim it");
  const owner = customer ?? (await createCustomer({ verifiedDomain: true, balanceCents: 20_000 }));
  const host = owner.domain.hostname;
  const now = Date.now();
  const startedAt = working ? new Date(now - 5 * 60_000) : null;
  // A waiting fixture joins the end of the line, so it never stands in front of another suite's run.
  const queuedAt = new Date(working ? now - 15 * 60_000 : now);

  // Ownership was proven before the run was queued. A parked run is parked because that proof lapsed.
  const provenAt = new Date(now - 3 * 60 * 60_000);
  const lapsed = status === "PENDING_VERIFICATION" ? new Date(now - 60_000) : null;
  await prisma.domain.update({ where: { id: owner.domain.id }, data: { verifiedAt: provenAt, ...(lapsed ? { expiresAt: lapsed } : {}) } });
  const proof = await prisma.ownershipProof.update({
    where: { id: (await prisma.ownershipProof.findFirstOrThrow({ where: { domainId: owner.domain.id }, orderBy: { verifiedAt: "desc" } })).id },
    data: { verifiedAt: provenAt, ...(lapsed ? { validUntil: lapsed } : {}) },
  });

  const worker = working
    ? await prisma.worker.create({
        data: { name: `fixture-worker-${unique("open")}`, tokenHash: randomBytes(32).toString("hex"), status: "DISABLED", version: "fixture" },
      })
    : null;
  const run = await prisma.run.create({
    data: {
      userId: owner.user.id,
      domainId: owner.domain.id,
      url: `https://${host}/`,
      host,
      tier: "PENTEST",
      mode: "PENTEST",
      engine: "SWARM",
      status,
      customerBudgetCents: budgetCents,
      internalCapCents: Math.floor(budgetCents / 12.5),
      internalCostCents: working ? internalCostCents : 0,
      briefingPlan: {},
      queuedAt,
      startedAt,
      ...(working
        ? {
            workerId: worker.id,
            attempts: 1,
            heartbeatAt: new Date(now),
            leaseExpiresAt: new Date(now + leaseMs),
            egressIp: ip,
            egressRange: pool?.cidr ?? null,
            egressAssignedAt: startedAt,
          }
        : {}),
    },
  });
  if (working && pool && ip) {
    await prisma.egressAssignment.create({ data: { poolId: pool.id, workerId: worker.id, runId: run.id, ip, status: "ACTIVE", assignedAt: startedAt } });
  }

  // The hold, as createRunWithHold() in src/lib/wallet.ts leaves it.
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: owner.user.id } });
  await prisma.ledgerEntry.create({
    data: {
      userId: owner.user.id,
      runId: run.id,
      kind: "HOLD",
      amountCents: -budgetCents,
      balanceAfterCents: wallet.balanceCents - wallet.heldCents - budgetCents,
      meta: { tier: "PENTEST", budgetCents },
    },
  });
  await prisma.wallet.update({ where: { userId: owner.user.id }, data: { heldCents: { increment: budgetCents } } });

  const authorization = authorize
    ? await prisma.runAuthorization.create({
        data: {
          runId: run.id,
          userId: owner.user.id,
          accountEmail: owner.user.email,
          hostname: host,
          url: run.url,
          tier: "PENTEST",
          mode: "PENTEST",
          aggressive: false,
          statementVersion: "test-1",
          statementHash: createHash("sha256").update(FIXTURE_STATEMENT).digest("hex"),
          statement: FIXTURE_STATEMENT,
          ownershipProofId: proof.id,
          ownership: { proofId: proof.id, method: proof.method, verifiedAt: proof.verifiedAt.toISOString() },
          ip: "100.64.9.9",
          userAgent: "fixture-browser/1.0",
          acceptedAt: queuedAt,
        },
      })
    : null;

  async function cleanup() {
    await prisma.auditLog.deleteMany({ where: { target: `run:${run.id}` } });
    await prisma.run.deleteMany({ where: { id: run.id } });
    if (worker) await prisma.worker.deleteMany({ where: { id: worker.id } });
    if (!customer) {
      await prisma.runAuthorization.deleteMany({ where: { userId: owner.user.id } });
      await prisma.ownershipProof.deleteMany({ where: { userId: owner.user.id } });
      await prisma.auditLog.deleteMany({ where: { OR: [{ userId: owner.user.id }, { target: `user:${owner.user.id}` }] } });
      await prisma.user.deleteMany({ where: { id: owner.user.id } });
    }
  }
  return { customer: owner, run, host, worker, proof, authorization, cleanup };
}

/**
 * The queue is one line for every suite, and other suites empty it before they claim
 * (drainQueue, clearRunQueue) or let the runs job tidy it. When that happened to a
 * fixture run, the scenario says nothing about the app: arrange it again.
 * Returns a sentence when the run was touched from outside, or null.
 */
export async function disturbedRun(runId) {
  const run = await prisma.run.findUnique({ where: { id: runId }, select: { error: true } });
  if (!run) return `run ${runId} was deleted`;
  if (run.error && /Removed by test setup|Closed by the e2e suite|Closed by the run-lifecycle tests|Closed by the ownership tests/.test(run.error)) {
    return `run ${runId} was closed by another suite (${run.error})`;
  }
  const moved = await prisma.auditLog.findFirst({ where: { target: `run:${runId}`, action: { in: ["run.requeue", "run.resume"] } }, select: { action: true } });
  return moved ? `run ${runId} was moved by the runs job (${moved.action})` : null;
}

export class Disturbed extends Error {}

/**
 * Run a scenario that puts fixture runs in the global queue. The scenario hands each
 * fixture to track(), which returns it: `const fixture = track(await createOpenRun())`.
 * When the scenario fails and another suite touched one of those runs meanwhile, the
 * failure says nothing about the app, and the scenario is arranged and run again after
 * a short pause, six times at most (a suite that claims runs empties the queue before
 * every claim). A failure with untouched runs is thrown as it is.
 * The fixtures are cleaned up after every attempt.
 */
export async function undisturbed(scenario, { attempts = 6 } = {}) {
  for (let attempt = 1; ; attempt++) {
    const fixtures = [];
    const track = (fixture) => {
      fixtures.push(fixture);
      return fixture;
    };
    let failure = null;
    let result;
    try {
      result = await scenario(track);
    } catch (error) {
      failure = error ?? new Error("the scenario threw nothing");
    }
    let reason = failure instanceof Disturbed ? failure.message : null;
    if (failure && !reason) {
      for (const fixture of fixtures) reason = reason || (await disturbedRun(fixture.run.id));
    }
    for (const fixture of fixtures.reverse()) await fixture.cleanup().catch((error) => console.error("fixture cleanup failed", error));
    if (!failure) return result;
    if (!reason || attempt >= attempts) throw failure;
    console.error(`[admin tests] arranging the scenario again (attempt ${attempt + 1}): ${reason}`);
    // Not in step with the other suite: a different pause every time.
    await new Promise((resolve) => setTimeout(resolve, 700 * attempt + Math.floor(Math.random() * 900)));
  }
}

/** Throw Disturbed when one of these runs was touched by another suite. Call it before asserting on them. */
export async function assertUndisturbed(...runIds) {
  for (const runId of runIds) {
    const reason = await disturbedRun(runId);
    if (reason) throw new Disturbed(reason);
  }
}

/** Which of the given strings appear in a body. */
export function found(body, strings) {
  return Object.entries(strings)
    .filter(([, value]) => typeof value === "string" && value.length > 0 && body.includes(value))
    .map(([name]) => name);
}

// ---------------------------------------------------------------------------
// The staff journey (tests/e2e/admin-journey.spec.mjs)
// ---------------------------------------------------------------------------

// Same rule as isWorkerLive in src/lib/queue.ts: not disabled and heard from in the last two minutes.
const WORKER_LIVE_MS = 2 * 60 * 1000;
// Same rule as HOLD_ATTENTION_DAYS in src/lib/abuse.ts: a hold open longer than this asks for a decision.
export const HOLD_ATTENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** The figures of the overview page, counted in the database the way the page defines them. */
export async function overviewTruth(now = new Date()) {
  const [accounts, paid, queued, running, verifiedDomains, openTickets, overdueTickets, openHolds, oldHolds, failedMail, stalledRuns, workers, quarantinedPools, quarantinedIps, waitingReviews] =
    await Promise.all([
      prisma.user.count(),
      prisma.payment.aggregate({ where: { status: "PAID" }, _sum: { amountCents: true }, _count: true }),
      prisma.run.count({ where: { status: "QUEUED" } }),
      prisma.run.count({ where: { status: { in: ["RUNNING", "REPORTING"] } } }),
      prisma.domain.count({ where: { status: "VERIFIED" } }),
      prisma.abuseTicket.count({ where: { status: { not: "closed" } } }),
      prisma.abuseTicket.count({ where: { status: { not: "closed" }, deadlineAt: { lt: now } } }),
      prisma.abuseFlag.count({ where: { status: "open" } }),
      prisma.abuseFlag.count({ where: { status: "open", createdAt: { lt: new Date(now.getTime() - HOLD_ATTENTION_MS) } } }),
      prisma.emailOutbox.count({ where: { status: "failed" } }),
      prisma.run.count({ where: { status: { in: ["RUNNING", "REPORTING"] }, leaseExpiresAt: { lt: now } } }),
      prisma.worker.findMany({ where: { status: { not: "DISABLED" } }, select: { status: true, lastSeenAt: true } }),
      prisma.egressPool.count({ where: { status: "QUARANTINED" } }),
      prisma.egressIpState.count({ where: { status: "QUARANTINED" } }),
      // Deep tests whose report waits for its expert review (src/lib/deep-review.ts).
      prisma.runReview.count({ where: { status: "waiting" } }),
    ]);
  return {
    accounts,
    paidCents: paid._sum.amountCents || 0,
    paidCount: paid._count,
    queued,
    running,
    verifiedDomains,
    openTickets: openTickets - overdueTickets,
    overdueTickets,
    openHolds,
    oldHolds,
    failedMail,
    stalledRuns,
    liveWorkers: workers.filter((worker) => worker.lastSeenAt && now.getTime() - worker.lastSeenAt.getTime() <= WORKER_LIVE_MS).length,
    quarantinedPools,
    quarantinedIps,
    waitingReviews,
  };
}

/** Where each "needs attention" line must send staff, and which figure it counts. */
const ATTENTION = {
  overdue: { href: "/admin/abuse", counts: (truth) => [truth.overdueTickets] },
  tickets: { href: "/admin/abuse", counts: (truth) => [truth.openTickets] },
  "old-holds": { href: "/admin/abuse/holds", counts: (truth) => [truth.oldHolds] },
  holds: { href: "/admin/abuse/holds", counts: (truth) => [truth.openHolds - truth.oldHolds] },
  stalled: { href: "/admin/runs", counts: (truth) => [truth.stalledRuns] },
  workers: { href: "/admin/workers", counts: (truth) => [truth.liveWorkers === 0 ? truth.queued : 0] },
  mail: { href: "/admin/email", counts: (truth) => [truth.failedMail] },
  egress: { href: "/admin/egress", counts: (truth) => [truth.quarantinedPools, truth.quarantinedIps] },
  reviews: { href: "/admin/runs?review=waiting", counts: (truth) => [truth.waitingReviews] },
};

const number = (text) => Number(String(text).replace(/[^0-9.]/g, ""));

/** The overview as a Playwright page that is on /admin shows it: the four figures and the "needs attention" lines. */
export async function readOverview(page) {
  const stat = async (label) => {
    const card = page.locator(`[data-stat="${label}"]`);
    return {
      value: (await card.locator("[data-stat-value]").innerText()).trim(),
      note: (await card.locator("[data-stat-note]").innerText()).trim(),
      href: await card.getAttribute("href"),
    };
  };
  const accounts = await stat("Accounts");
  const paid = await stat("Payments");
  const runs = await stat("Runs");
  const domains = await stat("Verified domains");
  const attention = {};
  for (const item of await page.locator("li[data-attention]").all()) {
    const link = item.getByRole("link");
    attention[await item.getAttribute("data-attention")] = {
      text: (await item.locator("span").first().innerText()).trim(),
      href: await link.getAttribute("href"),
      action: (await link.innerText()).trim(),
    };
  }
  return {
    accounts: number(accounts.value),
    paidCents: Math.round(number(paid.value) * 100),
    paidCount: number(paid.note.match(/^([\d,]+) payment/)?.[1] ?? "NaN"),
    running: number(runs.value.match(/^([\d,]+) running/)?.[1] ?? "NaN"),
    queued: number(runs.note.match(/([\d,]+) queued/)?.[1] ?? "NaN"),
    liveWorkers: number(runs.note.match(/([\d,]+) workers? reporting/)?.[1] ?? "NaN"),
    verifiedDomains: number(domains.value),
    links: { accounts: accounts.href, paid: paid.href, runs: runs.href, domains: domains.href },
    attention,
  };
}

/**
 * Open the overview and hold every figure on it against the database. Other suites write
 * to the same database while this runs, so the figures are counted before and after the
 * page was loaded: what the page shows must lie between the two counts. Tried three
 * times. Returns { shown, truth, problems }, with one sentence per figure that is off.
 */
export async function checkOverview(page) {
  for (let attempt = 1; ; attempt++) {
    const before = await overviewTruth();
    await page.goto("/admin");
    const shown = await readOverview(page);
    const after = await overviewTruth();
    const problems = [];
    const between = (name, value, a, b) => {
      if (!(value >= Math.min(a, b) && value <= Math.max(a, b))) problems.push(`${name}: the page shows ${value}, the database says ${a === b ? a : `${a} or ${b}`}`);
    };
    for (const key of ["accounts", "paidCents", "paidCount", "running", "queued", "liveWorkers", "verifiedDomains"]) between(key, shown[key], before[key], after[key]);
    for (const [key, rule] of Object.entries(ATTENTION)) {
      const item = shown.attention[key];
      const [a, b] = [rule.counts(before), rule.counts(after)];
      const expectedBefore = a.some((count) => count > 0);
      const expectedAfter = b.some((count) => count > 0);
      if (!item) {
        if (expectedBefore && expectedAfter) problems.push(`needs attention: the line "${key}" is missing (the database counts ${a.join(" and ")})`);
        continue;
      }
      if (!expectedBefore && !expectedAfter) problems.push(`needs attention: the line "${key}" is shown, but the database counts nothing for it`);
      if (item.href !== rule.href) problems.push(`needs attention: "${key}" links to ${item.href}, not to ${rule.href}`);
      const counted = [...item.text.matchAll(/\d+/g)].slice(0, a.length).map((match) => Number(match[0]));
      counted.forEach((value, index) => between(`needs attention "${key}"`, value, a[index], b[index]));
    }
    for (const key of Object.keys(shown.attention)) if (!ATTENTION[key]) problems.push(`needs attention: unknown line "${key}"`);
    if (problems.length === 0 || attempt >= 3) return { shown, truth: after, problems };
  }
}
