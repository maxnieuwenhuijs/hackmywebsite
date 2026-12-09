// Helpers for the run-lifecycle tests (tests/api/runs-*, tests/e2e/runs-*).
//
// The run queue is global and these are the only tests that claim from it.
// Every test that claims starts with drainQueue() and finishes its own runs.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createReportKey, sealForKey } from "./crypto.mjs";
import { prisma } from "./db.mjs";
import { TEST, WEB_ROOT } from "./env.mjs";
import { createCustomer, unique, uniqueEmail } from "./factories.mjs";
import { Client } from "./http.mjs";
import { drainQueue as drainQueueOnce } from "./queue.mjs";
import { WorkerClient } from "./worker.mjs";

/** A transaction that lost a race with the app or with another suite and may simply be tried again. */
function lostRace(error) {
  return error?.code === "P2034" || /deadlock|write conflict|Record has changed since last read|try restarting transaction/i.test(String(error?.message || ""));
}

async function retryLostRace(work) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= 6 || !lostRace(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 120 * attempt));
    }
  }
}

/**
 * drainQueue() from tests/support/queue.mjs, tried again when its transaction collides
 * with a write of the app or of a suite of another area that runs at the same moment.
 */
export function drainQueue(options) {
  return retryLostRace(() => drainQueueOnce(options));
}

/** The seeded demo pool. Test workers take their source address from it. */
export const DEMO_RANGE = "203.0.113.0/28";

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Poll until check() returns something truthy. Returns that value. */
export async function waitFor(check, { timeoutMs = 20_000, everyMs = 250, what = "the condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await sleep(everyMs);
  }
  throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`);
}

// ------------------------------------------------------------------- clients

/** Send again, once, when the request failed before any answer arrived ("fetch failed"). */
async function retryNetwork(send) {
  try {
    return await send();
  } catch (error) {
    if (!(error instanceof TypeError) || !/fetch failed/i.test(String(error.message))) throw error;
    await sleep(500);
    return send();
  }
}

/**
 * The same for a worker client. Every worker call may be repeated: events, progress and
 * upload are idempotent, and a claim or completion that did get through the first time
 * answers the repeat with a refusal the test then sees.
 */
function steady(workerClient) {
  const plainCall = workerClient.call.bind(workerClient);
  workerClient.call = (method, path, body) => retryNetwork(() => plainCall(method, path, body));
  return workerClient;
}

/**
 * The stack is a dev server that several people edit while tests run. A page that is
 * rendered in the middle of somebody's edit can answer 500 once (a module that is being
 * replaced). A page load is safe to repeat, so a 5xx is tried again twice before it
 * counts. Forms are never posted twice.
 */
export function patient(client) {
  // A request that never reached the server (a connection the dev server closed or refused
  // at that very moment) is sent once more. Only for requests that are safe to repeat.
  const plainFetch = client.fetch.bind(client);
  client.fetch = (path, init = {}) => {
    const repeatable = !init.method || /^(GET|HEAD)$/i.test(init.method);
    return repeatable ? retryNetwork(() => plainFetch(path, init)) : plainFetch(path, init);
  };
  const plainGet = client.get.bind(client);
  client.get = async (path, options) => {
    let response = await plainGet(path, options);
    for (let attempt = 0; attempt < 2 && response.status >= 500; attempt++) {
      await response.arrayBuffer().catch(() => undefined);
      await sleep(4000);
      response = await plainGet(path, options);
    }
    return response;
  };
  return client;
}

// ----------------------------------------------------------------- customers

/**
 * A report key for a test customer. The public half is real, so a test worker can seal
 * to it. The key-derivation is cheap on purpose: these tests never open the report.
 */
export async function createFastKey(userId) {
  const material = await createReportKey(`runs-fixture-${randomUUID()}`, { iterations: 1000 });
  return prisma.userKey.create({
    data: {
      userId,
      keyId: `rk_${randomBytes(12).toString("hex")}`,
      publicKeySpki: material.publicKeySpki,
      encryptedPrivateKey: material.encryptedPrivateKey,
      kdfSalt: material.kdfSalt,
      kdfIters: material.kdfIters,
    },
  });
}

/** The package prices in euro cents (src/lib/packages.ts): what a run of each tier holds. */
export const PRICE = { RECON: 24_900, PENTEST: 99_000, DEEP: 249_000 };

/**
 * A customer who can queue a run from credit: balance (by default exactly the price of a Quick scan),
 * a verified domain and a report key. Returns { user, domain, key, client } with `client` signed in.
 */
export async function runCustomer({ prefix = "runs", balanceCents = PRICE.RECON, key = true, signIn = true } = {}) {
  const customer = await createCustomer({ email: uniqueEmail(prefix), balanceCents, verifiedDomain: true });
  const userKey = key ? await createFastKey(customer.user.id) : null;
  let client = null;
  if (signIn) {
    client = patient(new Client());
    await client.loginAs(customer.user.email);
  }
  return { ...customer, key: userKey, client };
}

/**
 * Submit the new-assessment form as this client: a package (tier) for a domain. Returns
 * { status, location, runId, error }: runId when the run was queued from credit, error (the
 * ?error= code) when the form was refused. A package the balance does not cover goes to a
 * checkout instead: then `location` is that checkout and runId is null.
 */
export async function queueRun(client, { domainId, tier = "RECON", consent = true, consentDeep = false, fields = {} } = {}) {
  const result = await client.submitActionForm("/assessments/new", "data-new-test", {
    domainId,
    tier,
    consent,
    consentDeep,
    ...fields,
  });
  const location = result.location || "";
  const runId = location.match(/\/assessments\/([a-z0-9]+)$/)?.[1];
  const error = location.includes("error=") ? new URL(location, TEST.appUrl).searchParams.get("error") : null;
  return { status: result.status, location, runId: runId && runId !== "new" ? runId : null, error };
}

/** Queue a run and fail loudly when the form refuses it. Returns the run id. */
export async function mustQueue(client, options) {
  const queued = await queueRun(client, options);
  if (!queued.runId) throw new Error(`The run was not queued: status ${queued.status}, location ${queued.location}`);
  return queued.runId;
}

/** The live feed of a run as its owner sees it: GET /api/assessments/:id/events. */
export async function feed(client, runId, after) {
  const response = await client.fetch(`/api/assessments/${runId}/events${after ? `?after=${after}` : ""}`);
  return { status: response.status, body: await response.json().catch(() => null) };
}

/** Submit the customer's own cancel form on the run page. Returns { status, location }. */
export async function cancelAsCustomer(client, runId, { confirm = true } = {}) {
  return client.submitActionForm(`/assessments/${runId}`, 'name="confirm"', { confirm });
}

// ------------------------------------------------------------------- workers

export function workerTokenHash(token) {
  return createHash("sha256").update(`${token}:${TEST.workerTokenPepper}`).digest("hex");
}

/** The seeded worker, with a fresh "last seen" so it counts as live. */
export function seededWorker() {
  return steady(new WorkerClient());
}

/**
 * Register an extra worker straight in the database and return its client.
 * `egressIp` must lie inside an egress pool, or the worker is given no runs.
 * The portal sees the client's requests come from that address (x-forwarded-for, see worker.mjs).
 * Remember to call removeWorker() afterwards.
 */
export async function createWorker({ egressIp = "203.0.113.11", egressRange = DEMO_RANGE, status = "OFFLINE", capabilities } = {}) {
  const token = `test-worker-${randomBytes(18).toString("hex")}`;
  const row = await prisma.worker.create({
    data: {
      name: unique("wk"),
      tokenHash: workerTokenHash(token),
      status,
      egressIp,
      egressRange,
      ...(capabilities ? { capabilities } : {}),
    },
  });
  const client = steady(new WorkerClient({ token, sourceIp: egressIp ?? null }));
  client.row = row;
  client.id = row.id;
  client.name = row.name;
  return client;
}

export async function removeWorker(worker) {
  if (!worker?.id) return;
  await prisma.run.updateMany({ where: { workerId: worker.id }, data: { workerId: null } });
  await prisma.egressAssignment.updateMany({ where: { workerId: worker.id }, data: { workerId: null } });
  await prisma.worker.deleteMany({ where: { id: worker.id } });
}

/**
 * Claim as this worker and insist on getting `runId`. The queue is drained of everything
 * else first, so a run another suite left behind can never be handed out instead.
 */
export async function claimRun(worker, runId, { keep = [] } = {}) {
  let last = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    await drainQueue({ keepRunIds: [runId, ...keep] });
    const claim = await worker.claim();
    last = claim;
    if (claim.status === 200 && claim.body?.run?.id === runId) return claim.body;
    // A run somebody queued in the split second after the drain: hand it back as failed and try again.
    const stray = claim.body?.run?.id;
    if (claim.status === 200 && stray) {
      await worker.complete(stray, { status: "FAILED", error: "Claimed by the run tests by accident" });
      continue;
    }
    break;
  }
  throw new Error(`Expected to claim ${runId}, got status ${last?.status} and ${JSON.stringify(last?.body).slice(0, 300)}`);
}

/** Seal a small report to the key from the claim and upload it. Returns the upload answer. */
export async function uploadReport(worker, runId, reportKey, { marker = randomUUID() } = {}) {
  const sealed = await sealForKey({
    keyId: reportKey.keyId,
    publicKeySpki: reportKey.publicKeySpki,
    plaintext: `<!doctype html><title>Run test report</title><h1>Report ${marker}</h1><p>Written by the run-lifecycle tests.</p>`,
  });
  const answer = await worker.upload(runId, sealed);
  return { ...answer, sealed };
}

/**
 * A free retest of `original` as it was queued before that offer ended on 9 December 2026 (src/lib/retests.ts).
 * Nothing in the app starts one any more, so it is written straight in the database: the depth of the test it
 * retests, no hold, and the authorization record a run needs before a worker may claim it. A Deep retest carries
 * the consent for tests that change data, as its form asked.
 */
export async function queuedRetest(original, { aggressive = original.tier === "DEEP" } = {}) {
  const owner = await prisma.user.findUniqueOrThrow({ where: { id: original.userId }, select: { email: true } });
  const retest = await prisma.run.create({
    data: {
      userId: original.userId,
      domainId: original.domainId,
      url: original.url,
      host: original.host,
      tier: original.tier,
      mode: original.mode,
      engine: original.engine,
      status: "QUEUED",
      customerBudgetCents: original.customerBudgetCents,
      internalCapCents: original.internalCapCents,
      ...(original.briefingPlan ? { briefingPlan: original.briefingPlan } : {}),
      retestOfRunId: original.id,
    },
  });
  await prisma.runAuthorization.create({
    data: {
      runId: retest.id,
      userId: original.userId,
      accountEmail: owner.email,
      hostname: original.host,
      url: original.url,
      tier: original.tier,
      mode: original.mode,
      aggressive,
      // The version of the words when the offer ended. The retest's own words are kept with the records from then.
      statementVersion: "2026-12-03.2",
      statementHash: "0".repeat(64),
      statement: "Fixture: the authorization of a free retest, given before that offer ended on 9 December 2026.",
      ownership: {},
    },
  });
  return retest;
}

/** Close whatever a failed test left open, so the next test starts clean. Safe to call twice. */
export async function closeRuns(runIds) {
  const ids = runIds.filter(Boolean);
  if (ids.length === 0) return;
  const open = await prisma.run.findMany({ where: { id: { in: ids }, status: { in: ["QUEUED", "RUNNING", "REPORTING", "PENDING_VERIFICATION"] } } });
  for (const run of open) {
    await retryLostRace(() =>
      prisma.$transaction(async (tx) => {
        const wallet = await tx.wallet.findUnique({ where: { userId: run.userId } });
        // A free retest, queued before that offer ended on 9 December 2026 (src/lib/retests.ts), holds nothing, so there is no hold to release.
        if (wallet && !run.retestOfRunId) await tx.wallet.update({ where: { userId: run.userId }, data: { heldCents: Math.max(0, wallet.heldCents - run.customerBudgetCents) } });
        await tx.run.update({
          where: { id: run.id },
          data: { status: "CANCELLED", cancelRequested: true, finishedAt: new Date(), leaseExpiresAt: null, error: "Closed by the run-lifecycle tests" },
        });
        await tx.egressAssignment.updateMany({ where: { runId: run.id, releasedAt: null }, data: { status: "OFFLINE", releasedAt: new Date() } });
      }),
    );
  }
}

// --------------------------------------------------------------------- admin

export async function adminClient() {
  const client = patient(new Client());
  await client.loginAs(TEST.adminEmail);
  return client;
}

/**
 * Load a page and keep one of its server-action forms, to post it later with postForm().
 * Between the two a test can change the world (revoke a key, expire a proof) and see
 * what the action itself does about it. Returns { pagePath, html } of the form.
 */
export async function captureForm(client, pagePath, pick) {
  const page = await client.get(pagePath);
  const html = await page.text();
  if (page.status !== 200) throw new Error(`captureForm: GET ${pagePath} answered ${page.status}`);
  const forms = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map((match) => match[0]);
  const matcher = typeof pick === "function" ? pick : (formHtml) => formHtml.includes(pick);
  const form = forms.find(matcher);
  if (!form) throw new Error(`captureForm: no form on ${pagePath} matches ${String(pick)} (found ${forms.length} forms)`);
  return { pagePath, html: form };
}

/**
 * Post a captured form. Unlike Client.submitActionForm, a value in `fields` replaces
 * the hidden input of the same name. Returns { status, location, error, html }.
 */
export async function postForm(client, form, fields = {}) {
  const body = new FormData();
  for (const input of form.html.matchAll(/<input\b[^>]*>/gi)) {
    const tag = input[0];
    const name = tag.match(/\bname="([^"]*)"/i)?.[1];
    if (!name || name in fields) continue;
    const type = (tag.match(/\btype="([^"]*)"/i)?.[1] || "text").toLowerCase();
    const value = (tag.match(/\bvalue="([^"]*)"/i)?.[1] ?? "").replaceAll("&amp;", "&").replaceAll("&quot;", '"');
    if (type === "hidden") body.append(name, value);
    else if ((type === "radio" || type === "checkbox") && /\bchecked\b/i.test(tag)) body.append(name, value || "on");
  }
  for (const select of form.html.matchAll(/<select\b[^>]*\bname="([^"]*)"[^>]*>([\s\S]*?)<\/select>/gi)) {
    if (select[1] in fields) continue;
    const first = select[2].match(/<option\b[^>]*\bvalue="([^"]*)"/i)?.[1] ?? "";
    body.append(select[1], first);
  }
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === false) continue;
    body.append(name, value === true ? "on" : String(value));
  }
  const response = await client.fetch(form.pagePath, {
    method: "POST",
    headers: { origin: client.baseUrl, accept: "text/html,application/xhtml+xml" },
    body,
  });
  const location = response.headers.get("location");
  const text = await response.text().catch(() => "");
  const error = location && location.includes("error=") ? new URL(location, TEST.appUrl).searchParams.get("error") : null;
  return { status: response.status, location, error, html: text };
}

/** Capture and post in one go, and return the HTML of the answer (for forms that answer in place). */
export async function submitForHtml(client, pagePath, pick, fields = {}) {
  return postForm(client, await captureForm(client, pagePath, pick), fields);
}

/** Plain text of an HTML page, for assertions on what a reader sees. */
export function textOf(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replace(/\s+/g, " ");
}

/** Whether the mail side of notify({ email: true }) is in place (owned by the mail area). */
export function mailFromNotifyIsLive() {
  try {
    return fs.readFileSync(path.join(WEB_ROOT, "src", "lib", "notifications.ts"), "utf8").includes("queueEmail");
  } catch {
    return false;
  }
}
