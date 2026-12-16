// The worker API as an attack surface: who gets in, what a worker may send, and what
// the portal refuses. Contract D8 (egress and quarantine at claim), D21 (stale key).

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { uniqueIp, waitForApp } from "../support/http.mjs";
import { sealForKey } from "../support/crypto.mjs";
import { expireLease } from "../support/queue.mjs";
import {
  adminClient,
  claimRun,
  closeRuns,
  createFastKey,
  createWorker,
  drainQueue,
  feed,
  mustQueue,
  removeWorker,
  runCustomer,
  seededWorker,
  textOf,
  uploadReport,
  workerTokenHash,
} from "../support/runs.mjs";
import { WorkerClient } from "../support/worker.mjs";

const worker = seededWorker();
const created = [];
const extraWorkers = [];
const cleanup = [];

before(async () => {
  await waitForApp();
});

after(async () => {
  await closeRuns(created);
  for (const extra of extraWorkers) await removeWorker(extra);
  for (const undo of cleanup) await undo().catch(() => undefined);
  await disconnect();
});

const runRow = (id) => prisma.run.findUniqueOrThrow({ where: { id } });

async function queued(prefix) {
  const customer = await runCustomer({ prefix });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  return { ...customer, runId };
}

async function running(prefix) {
  const customer = await queued(prefix);
  const claim = await claimRun(worker, customer.runId);
  return { ...customer, claim };
}

/** Every worker route, as [method, path, body]. */
function routes(runId) {
  return [
    ["POST", "/api/worker/claim", {}],
    ["POST", `/api/worker/runs/${runId}/heartbeat`, {}],
    ["GET", `/api/worker/runs/${runId}/control`, undefined],
    ["POST", `/api/worker/runs/${runId}/events`, { events: [{ seq: 1, type: "thought", payload: { text: "x" } }] }],
    ["POST", `/api/worker/runs/${runId}/progress`, { internalCostCents: 400 }],
    ["POST", `/api/worker/runs/${runId}/upload`, { keyId: "rk_x", sha256: "00", ciphertext: "AAAA", envelope: {} }],
    ["POST", `/api/worker/runs/${runId}/complete`, { status: "COMPLETE", internalCostCents: 400 }],
  ];
}

/**
 * Claim with an empty queue. Another suite may queue a run in the split second after the
 * drain: such a run is handed back as failed and the claim is repeated.
 */
async function claimNothing(client) {
  let last = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    await drainQueue();
    last = await client.claim();
    const stray = last.body?.run?.id;
    if (!stray) return last;
    await client.complete(stray, { status: "FAILED", error: "Claimed by the run tests by accident" });
  }
  return last;
}

async function raw(method, path, body, headers = {}) {
  const response = await fetch(`${TEST.appUrl}${path}`, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, body: json, text };
}

test("no token, a wrong token or a browser session: every worker route answers 401 and tells nothing", async () => {
  await drainQueue();
  const customer = await running("runs-auth");
  const cookie = customer.client.cookieHeader();
  const attempts = [
    ["no token", {}],
    ["a wrong token", { authorization: "Bearer not-a-worker-token" }],
    ["an empty bearer", { authorization: "Bearer " }],
    ["another scheme", { authorization: `Basic ${Buffer.from(`worker:${TEST.workerToken}`).toString("base64")}` }],
    ["the owner's browser session", { cookie }],
  ];
  for (const [who, headers] of attempts) {
    // Each caller on its own address: twenty refusals from one address lock that address out
    // (next test), and without this header every local caller shares the loopback address.
    const from = { "x-forwarded-for": uniqueIp() };
    for (const [method, path, body] of routes(customer.runId)) {
      const answer = await raw(method, path, body, { ...headers, ...from });
      assert.equal(answer.status, 401, `${who}: ${method} ${path}`);
      assert.deepEqual(answer.body, { error: "unauthorized", message: "Invalid worker token" }, `${who}: ${path} says nothing about the run`);
    }
  }
  const run = await runRow(customer.runId);
  assert.deepEqual([run.status, run.internalCostCents], ["RUNNING", 0], "nothing got through");
  // And the other way round: a worker token is not a customer session.
  const asWorker = await raw("GET", `/api/assessments/${customer.runId}/events`, undefined, { authorization: `Bearer ${TEST.workerToken}` });
  assert.equal(asWorker.status, 401);
  assert.equal((await worker.complete(customer.runId, { status: "FAILED" })).status, 200);
});

test("a worker that is switched off is refused at once and stays off, and a new token replaces the old one", async () => {
  await drainQueue();
  const extra = await createWorker({ egressIp: "203.0.113.12" });
  extraWorkers.push(extra);
  assert.deepEqual((await claimNothing(extra)).body, { run: null });
  assert.equal((await prisma.worker.findUniqueOrThrow({ where: { id: extra.id } })).status, "ONLINE");

  await prisma.worker.update({ where: { id: extra.id }, data: { status: "DISABLED" } });
  for (const [method, path, body] of routes("anything")) {
    const answer = await extra.call(method, path, body);
    assert.equal(answer.status, 403, `${method} ${path}`);
    assert.equal(answer.body.error, "worker_disabled");
  }
  assert.equal((await prisma.worker.findUniqueOrThrow({ where: { id: extra.id } })).status, "DISABLED", "a request from a disabled worker never switches it back on");

  await prisma.worker.update({ where: { id: extra.id }, data: { status: "OFFLINE" } });
  assert.equal((await claimNothing(extra)).status, 200);

  // A new token: the old one is dead immediately.
  const fresh = `rotated-token-for-the-runs-tests-${extra.id}`;
  await prisma.worker.update({ where: { id: extra.id }, data: { tokenHash: workerTokenHash(fresh) } });
  assert.equal((await extra.claim()).status, 401);
  assert.equal((await claimNothing(new WorkerClient({ token: fresh }))).status, 200);
});

test("twenty wrong tokens from one address and that address is refused, also with a good token", async () => {
  const ip = uniqueIp();
  const from = { "x-forwarded-for": ip };
  for (let attempt = 1; attempt <= 20; attempt++) {
    const answer = await raw("POST", "/api/worker/claim", {}, { ...from, authorization: `Bearer guess-${attempt}` });
    assert.equal(answer.status, 401, `wrong token ${attempt}`);
  }
  const blocked = await raw("POST", "/api/worker/claim", {}, { ...from, authorization: "Bearer guess-21" });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error, "too_many_attempts");
  // The heartbeat of no run at all: a route that changes nothing, asked with the real token.
  const good = await raw("GET", "/api/worker/runs/none/control", undefined, { ...from, authorization: `Bearer ${TEST.workerToken}` });
  assert.equal(good.status, 429, "guessing from an address locks that address out, whatever it sends next");
  const elsewhere = await raw("GET", "/api/worker/runs/none/control", undefined, { "x-forwarded-for": uniqueIp(), authorization: `Bearer ${TEST.workerToken}` });
  assert.equal(elsewhere.status, 404, "the real worker on its own address is not affected");
});

test("a worker without a usable source address is given no run: no address, an address outside every pool, a quarantined address or pool (D8)", async () => {
  await drainQueue();
  const customer = await queued("runs-egress");
  await drainQueue({ keepRunIds: [customer.runId] });

  const noAddress = await createWorker({ egressIp: null, egressRange: null });
  const outside = await createWorker({ egressIp: "198.18.44.7", egressRange: "198.18.44.0/28" });
  const quarantinedIp = await createWorker({ egressIp: "203.0.113.13" });
  const inBadPool = await createWorker({ egressIp: "203.0.113.249", egressRange: "203.0.113.248/30" });
  const healthy = await createWorker({ egressIp: "203.0.113.14" });
  extraWorkers.push(noAddress, outside, quarantinedIp, inBadPool, healthy);

  // Per-address quarantine is written by the abuse desk. The claim only reads it.
  await prisma.egressIpState.upsert({
    where: { ip: "203.0.113.13" },
    update: { status: "QUARANTINED", reason: "runs test" },
    create: { ip: "203.0.113.13", status: "QUARANTINED", reason: "runs test" },
  });
  cleanup.push(() => prisma.egressIpState.deleteMany({ where: { ip: "203.0.113.13" } }));
  assert.deepEqual((await noAddress.claim()).body, { run: null, reason: "egress_not_configured" });
  assert.deepEqual((await outside.claim()).body, { run: null, reason: "egress_not_configured" });
  assert.deepEqual((await quarantinedIp.claim()).body, { run: null, reason: "egress_quarantined" });

  // A whole range in quarantine. The fixture pool exists only for this one claim. Its block is a
  // documentation range (never published) next to the seeded demo pool, away from the blocks the
  // admin fixtures pick from.
  const removePool = () => prisma.egressPool.deleteMany({ where: { cidr: "203.0.113.248/30" } });
  cleanup.push(removePool);
  await removePool();
  await prisma.egressPool.create({
    data: { cidr: "203.0.113.248/30", region: "TEST", provider: "Runs test fixture", status: "QUARANTINED", notes: "Test fixture. Documentation range." },
  });
  try {
    assert.deepEqual((await inBadPool.claim()).body, { run: null, reason: "egress_quarantined" });
  } finally {
    await removePool();
  }
  assert.deepEqual((await inBadPool.claim()).body, { run: null, reason: "egress_not_configured" }, "without the pool the address belongs to no range at all");
  assert.equal((await runRow(customer.runId)).status, "QUEUED", "the run waits for a worker that may send traffic");

  const claim = await healthy.claim();
  assert.equal(claim.body.run?.id, customer.runId);
  assert.deepEqual(claim.body.egress, { ip: "203.0.113.14", range: "203.0.113.0/28", region: "EU" });
  const run = await runRow(customer.runId);
  assert.deepEqual([run.egressIp, run.egressRange], ["203.0.113.14", "203.0.113.0/28"]);
  assert.ok(run.egressAssignedAt);
  const assignment = await prisma.egressAssignment.findFirstOrThrow({ where: { runId: customer.runId, releasedAt: null } });
  assert.deepEqual([assignment.ip, assignment.workerId, assignment.status], ["203.0.113.14", healthy.id, "ACTIVE"]);

  // The traffic must leave from the assigned address: anything else ends the run (S2, worker-egress.test.mjs).
  // Here the portal measures the right address and the worker reports another one.
  const mismatch = await healthy.heartbeat(customer.runId, { egressIp: "198.51.100.77" });
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.body.error, "egress_mismatch");
  const ended = await runRow(customer.runId);
  assert.deepEqual([ended.status, ended.chargedCents], ["INCONCLUSIVE", 0]);
  assert.match(ended.error, /^egress address mismatch: assigned 203\.0\.113\.14, measured 203\.0\.113\.14, reported 198\.51\.100\.77/);
  const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.egress_mismatch", target: `run:${customer.runId}` } });
  assert.deepEqual(audit.meta, { assigned: "203.0.113.14", measured: "203.0.113.14", reported: "198.51.100.77" });
  assert.equal(await prisma.egressAssignment.count({ where: { runId: customer.runId, releasedAt: null } }), 0);
  // The abuse desk's alert for it is a ticket of its own. It is this test's to remove.
  const alert = await prisma.abuseTicket.findFirstOrThrow({ where: { runId: customer.runId, createdBy: "system" } });
  assert.equal(alert.sourceIp, "198.51.100.77");
  cleanup.push(async () => {
    await prisma.auditLog.deleteMany({ where: { target: `abuse:${alert.reference}` } });
    await prisma.abuseTicket.deleteMany({ where: { id: alert.id } });
  });
});

test("events: a batch the portal cannot read is refused whole, and what is stored is shown as plain text", async () => {
  await drainQueue();
  const customer = await running("runs-events");
  const ok = { seq: 1, type: "thought", payload: { agent: "mapper", text: "fine" } };
  const bad = [
    [{ events: Array.from({ length: 201 }, (_, index) => ({ seq: index + 1, type: "thought", payload: { text: "x" } })) }, "201 events"],
    [{ events: [ok, { seq: 2, type: "thought", payload: { text: "x".repeat(12_001) } }] }, "a payload over 12,000 characters"],
    [{ events: [ok, { seq: 0, type: "thought", payload: { text: "x" } }] }, "seq 0"],
    [{ events: [ok, { seq: -4, type: "thought", payload: { text: "x" } }] }, "a negative seq"],
    [{ events: [ok, { seq: 1.5, type: "thought", payload: { text: "x" } }] }, "a fractional seq"],
    [{ events: [ok, { seq: "2", type: "thought", payload: { text: "x" } }] }, "a seq that is a string"],
    [{ events: [ok, { seq: 2_147_483_648, type: "thought", payload: { text: "x" } }] }, "a seq past the 32-bit range"],
    [{ events: [ok, { seq: 2, type: "system.claimed", payload: { text: "x" } }] }, "a reserved type"],
    [{ events: [ok, { seq: 2, type: "two words", payload: { text: "x" } }] }, "a type with a space"],
    [{ events: [ok, { seq: 2, type: "", payload: { text: "x" } }] }, "an empty type"],
    [{ events: [ok, { seq: 2, type: "thought", payload: ["text"] }] }, "a payload that is a list"],
    [{ events: [ok, { seq: 2, type: "thought", payload: "text" }] }, "a payload that is a string"],
    [{ events: [ok, { seq: 2, type: "thought" }] }, "no payload"],
    [{ events: [ok, null] }, "an event that is null"],
    [{ events: "not a list" }, "events that are not a list"],
    [{}, "no events"],
    [[ok], "a bare list"],
  ];
  for (const [body, what] of bad) {
    const answer = await worker.call("POST", `/api/worker/runs/${customer.runId}/events`, body);
    assert.equal(answer.status, 400, what);
    assert.ok(["invalid_batch", "invalid_event", "event_too_large"].includes(answer.body.error), `${what}: ${answer.body.error}`);
  }
  const notJson = await raw("POST", `/api/worker/runs/${customer.runId}/events`, undefined, { authorization: `Bearer ${TEST.workerToken}`, "content-type": "application/json" });
  assert.equal(notJson.status, 400);
  assert.equal(await prisma.runEvent.count({ where: { runId: customer.runId, seq: { gt: 0 } } }), 0, "nothing of a refused batch is stored, not even its good events");

  const hostile = '<script>alert(1)</script><img src=x onerror="alert(2)"> & "quotes"';
  const stored = await worker.events(customer.runId, [
    { seq: 1, type: "thought", payload: { agent: "mapper", text: hostile, tag: "<b>" } },
    { seq: 2, type: "metric", payload: { requests: 12 } },
    { seq: 3, type: "thought", payload: { agent: "nobody-knows-me", text: "from an unknown agent" } },
    { seq: 4, type: "thought", payload: { text: "   " } },
  ]);
  assert.deepEqual(stored.body, { accepted: 4 });
  const live = await feed(customer.client, customer.runId);
  assert.deepEqual(live.body.events.map((event) => [event.seq, event.text]), [[1, hostile], [3, "from an unknown agent"]], "only notes with text are shown, as the text they are");
  assert.equal(live.body.lastSeq, 4, "the feed still moves past what it does not show");
  const page = await (await customer.client.get(`/assessments/${customer.runId}`)).text();
  assert.ok(!page.includes("<script>alert(1)</script>"), "the page never contains the markup as markup");
  assert.ok(!page.includes('onerror="alert(2)"'));
  assert.equal((await worker.complete(customer.runId, { status: "FAILED" })).status, 200);
});

test("progress: only a readable report moves the meter", async () => {
  await drainQueue();
  const customer = await running("runs-progress");
  for (const [body, what] of [
    [{}, "no cost"],
    [{ internalCostCents: "200" }, "a cost that is a string"],
    [{ internalCostCents: -1 }, "a negative cost"],
    [{ internalCostCents: 12.5 }, "a fractional cost"],
    [{ internalCostCents: 9_999_999_999 }, "a cost past the 32-bit range"],
    [{ internalCostCents: 100, phase: "celebrating" }, "an unknown phase"],
    [[], "a list"],
  ]) {
    assert.equal((await worker.progress(customer.runId, body)).status, 400, what);
  }
  assert.equal((await runRow(customer.runId)).internalCostCents, 0);

  // A body past the limit of the route (1 MB here) is refused, with or without a declared length,
  // and the connection it came over is either clean or closed: the next request never hangs on it.
  const progressUrl = `${TEST.appUrl}/api/worker/runs/${customer.runId}/progress`;
  const auth = { authorization: `Bearer ${TEST.workerToken}`, "content-type": "application/json" };
  const bodyOf = (bytes) => JSON.stringify({ internalCostCents: 10, summary: "x".repeat(bytes) });
  for (const [bytes, streamed, closes] of [
    [1_500_000, false, false],
    [1_500_000, true, false],
    [2_500_000, false, true],
    [2_500_000, true, true],
  ]) {
    const what = `${bytes} bytes ${streamed ? "in chunks, without a length" : "with a declared length"}`;
    const refused = await fetch(progressUrl, {
      method: "POST",
      headers: auth,
      signal: AbortSignal.timeout(20_000),
      ...(streamed ? { body: new Blob([bodyOf(bytes)]).stream(), duplex: "half" } : { body: bodyOf(bytes) }),
    });
    assert.equal(refused.status, 413, what);
    assert.equal((await refused.json()).error, "body_too_large");
    assert.equal(refused.headers.get("connection"), closes ? "close" : "keep-alive", `${what}: the connection`);
    for (let attempt = 0; attempt < 4; attempt++) {
      const next = await fetch(`${TEST.appUrl}/api/worker/runs/${customer.runId}/control`, { headers: auth, signal: AbortSignal.timeout(10_000) });
      assert.equal(next.status, 200, `a request after ${what}`);
      await next.arrayBuffer();
    }
  }
  const noisyBeat = await fetch(`${TEST.appUrl}/api/worker/runs/${customer.runId}/heartbeat`, {
    method: "POST",
    // From the run's own address, as every request of the worker (S2, tests/support/worker.mjs).
    headers: { authorization: `Bearer ${TEST.workerToken}`, "content-type": "application/json", "x-forwarded-for": customer.claim.egress.ip },
    body: "this is not json",
  });
  assert.equal(noisyBeat.status, 200, "a heartbeat is a heartbeat, whatever its body");
  assert.equal((await noisyBeat.json()).cancelRequested, false);
  assert.equal((await runRow(customer.runId)).internalCostCents, 0);

  // Junk around a good report is dropped, not stored.
  const messy = await worker.progress(customer.runId, {
    internalCostCents: 80,
    findings: [null, "text", { severity: "high" }, ...Array.from({ length: 300 }, (_, index) => ({ title: `Finding ${index}`, severity: "LOW", proof: { request: "GET /secret" } }))],
    coverage: "not an object",
    agentStats: [1, 2, 3],
    summary: 42,
    phase: "reporting",
  });
  assert.equal(messy.status, 200);
  assert.equal(messy.body.status, "REPORTING", 'phase "reporting" moves the run to REPORTING');
  const run = await runRow(customer.runId);
  assert.equal(run.findings.length, 200, "at most 200 findings are kept");
  assert.deepEqual(run.findings[0], { title: "Untitled finding", severity: "high", status: "confirmed", endpoint: "" }, "a finding without a title is still a finding");
  assert.deepEqual(run.findings[1], { title: "Finding 0", severity: "low", status: "confirmed", endpoint: "" });
  assert.ok(!JSON.stringify(run.findings).includes("secret"));
  assert.equal(run.coverage, null);
  assert.equal((await feed(customer.client, customer.runId)).body.status, "REPORTING");
  assert.equal((await worker.complete(customer.runId, { status: "FAILED" })).status, 200);
});

test("upload: only a sealed bundle for the customer's active key is accepted (D21)", async () => {
  await drainQueue();
  const customer = await running("runs-upload");
  const good = await sealForKey({ keyId: customer.claim.reportKey.keyId, publicKeySpki: customer.claim.reportKey.publicKeySpki, plaintext: "<h1>upload test report</h1><p>long enough to be a bundle</p>" });
  for (const [body, what] of [
    [{ ...good, sha256: "0".repeat(64) }, "a hash that does not match"],
    [{ ...good, ciphertext: "not base64 !!" }, "ciphertext that is not base64"],
    [{ ...good, ciphertext: "AAAA", sha256: "709e80c88487a2411e1ee4dfb9f22a861492d20c4765150c0c794abd70f8147c" }, "three bytes of ciphertext"],
    [{ ...good, envelope: { ...good.envelope, wrappedKey: undefined } }, "an envelope without the wrapped key"],
    [{ ...good, envelope: "sealed" }, "an envelope that is a string"],
    [{ ...good, keyId: "" }, "no key id"],
    [[], "a list"],
  ]) {
    const answer = await worker.upload(customer.runId, body);
    assert.equal(answer.status, 400, what);
    assert.equal(answer.body.error, "invalid_bundle");
  }
  assert.equal(await prisma.reportBundle.count({ where: { runId: customer.runId } }), 0);
  assert.equal((await runRow(customer.runId)).status, "RUNNING");

  // The customer replaces the key while the run is working: the old key is retired.
  await prisma.userKey.update({ where: { id: customer.key.id }, data: { revokedAt: new Date() } });
  const noKey = await worker.upload(customer.runId, good);
  assert.equal(noKey.status, 409);
  assert.equal(noKey.body.error, "no_report_key");
  const replacement = await createFastKey(customer.user.id);
  const stale = await worker.upload(customer.runId, good);
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, "stale_key");
  assert.deepEqual(stale.body.reportKey, { keyId: replacement.keyId, publicKeySpki: replacement.publicKeySpki }, "the answer carries the key to seal to");
  assert.equal(await prisma.reportBundle.count({ where: { runId: customer.runId } }), 0);

  const resealed = await uploadReport(worker, customer.runId, stale.body.reportKey);
  assert.equal(resealed.status, 200);
  const bundle = await prisma.reportBundle.findUniqueOrThrow({ where: { runId: customer.runId } });
  assert.equal(bundle.keyId, replacement.keyId);
  const different = await uploadReport(worker, customer.runId, stale.body.reportKey);
  assert.equal(different.status, 409, "a second, different bundle for the same run");
  assert.equal(different.body.error, "bundle_exists");
  assert.equal((await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 40 })).status, 200);
});

test("the worker says which User-Agent its scanner sends, and the portal keeps it with the run for abuse replies", async () => {
  await drainQueue();
  const customer = await queued("runs-scanner-ua");
  await drainQueue({ keepRunIds: [customer.runId] });
  const userAgent = "hmw-test-scanner/9.9 (+https://hackmywebsite.test/abuse)";

  const claim = await worker.call("POST", "/api/worker/claim", { scannerUserAgent: userAgent });
  assert.equal(claim.body.run?.id, customer.runId);
  assert.equal((await runRow(customer.runId)).scannerUserAgent, userAgent, "Run.scannerUserAgent");
  const claimed = await prisma.runEvent.findFirstOrThrow({ where: { runId: customer.runId, type: "system.claimed" }, orderBy: { createdAt: "desc" } });
  assert.deepEqual([claimed.payload.attempt, claimed.payload.scannerUserAgent], [1, userAgent], "and per attempt in the run's own log");

  // Staff read it on the dossier and in the export. The customer's page does not show it.
  const admin = await adminClient();
  const dossier = textOf(await (await admin.get(`/admin/runs/${customer.runId}`)).text());
  assert.ok(dossier.includes(`Scanner user agent ${userAgent}`));
  const exported = await (await admin.fetch(`/admin/runs/${customer.runId}/export`)).json();
  assert.equal(exported.scanner.userAgent, userAgent);
  assert.ok(!(await (await customer.client.get(`/assessments/${customer.runId}`)).text()).includes("hmw-test-scanner"));

  // What a worker sends is kept as one line of at most 300 characters. Anything that is not text is ignored.
  assert.equal((await worker.progress(customer.runId, { internalCostCents: 10, scannerUserAgent: 12345 })).status, 200);
  assert.equal((await runRow(customer.runId)).scannerUserAgent, userAgent);
  const noisy = `  second-scanner/1.0\r\nX-Injected: yes\u0000 ${"x".repeat(400)}`;
  assert.equal((await worker.progress(customer.runId, { internalCostCents: 11, scannerUserAgent: noisy })).status, 200);
  const stored = (await runRow(customer.runId)).scannerUserAgent;
  assert.equal(stored.length, 300);
  assert.ok(stored.startsWith("second-scanner/1.0 X-Injected: yes x"), stored.slice(0, 60));
  assert.ok(!/[\r\n\u0000]/.test(stored), "one line, no control characters");

  // The worker dies and the next claim names no user agent: what is known is kept.
  await expireLease(customer.runId);
  const again = await worker.call("POST", "/api/worker/claim", {});
  assert.equal(again.body.run?.id, customer.runId);
  assert.equal(again.body.run.attempt, 2);
  assert.equal((await runRow(customer.runId)).scannerUserAgent, stored);
  assert.equal((await worker.complete(customer.runId, { status: "FAILED" })).status, 200);
});

test("the worker says which release it runs with every claim, and staff read that on the workers page while it is idle", async () => {
  await drainQueue();
  const extra = await createWorker({ egressIp: "203.0.113.9" });
  extraWorkers.push(extra);
  const version = async () => (await prisma.worker.findUniqueOrThrow({ where: { id: extra.id } })).version;
  const claim = (body) => extra.call("POST", "/api/worker/claim", body);

  // A worker that says nothing: nothing is known.
  assert.deepEqual((await claim({})).body, { run: null });
  assert.equal(await version(), null);

  // An idle worker has no run and sends no heartbeat. The claim alone tells the portal what it runs.
  assert.deepEqual((await claim({ version: "worker-service-0.5+aaaaaaa" })).body, { run: null });
  assert.equal(await version(), "worker-service-0.5+aaaaaaa");
  const admin = await adminClient();
  assert.ok(textOf(await (await admin.get("/admin/workers")).text()).includes("worker-service-0.5+aaaaaaa"), "shown on /admin/workers");

  // After a release the worker starts again and names the new commit.
  assert.equal((await claim({ version: "worker-service-0.5+bbbbbbb" })).status, 200);
  assert.equal(await version(), "worker-service-0.5+bbbbbbb");

  // Anything that is not text is ignored, and what is known is kept.
  for (const body of [{ version: 12345 }, { version: "   " }, { version: null }, {}]) assert.equal((await claim(body)).status, 200);
  assert.equal(await version(), "worker-service-0.5+bbbbbbb");

  // What a worker sends is kept as one line of at most 100 characters.
  assert.equal((await claim({ version: `  next\r\nX-Injected: yes ${"x".repeat(200)}` })).status, 200);
  const stored = await version();
  assert.equal(stored.length, 100);
  assert.ok(stored.startsWith("next X-Injected: yes x"), stored.slice(0, 40));
  assert.ok(!/[\r\n]/.test(stored), "one line");
});
