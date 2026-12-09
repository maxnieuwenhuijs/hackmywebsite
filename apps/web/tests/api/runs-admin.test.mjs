// Staff side of the run lifecycle: /admin/runs (search), the run dossier with its JSON
// export, and /admin/workers. Stops and holds are covered in runs-stop.test.mjs.
// Contract D24: requireAdmin() first on every page, action and route, audit() on every action.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import {
  adminClient,
  captureForm,
  claimRun,
  closeRuns,
  createWorker,
  drainQueue,
  mustQueue,
  postForm,
  removeWorker,
  runCustomer,
  submitForHtml,
  textOf,
  uploadReport,
  workerTokenHash,
} from "../support/runs.mjs";
import { WorkerClient } from "../support/worker.mjs";

const ADMIN_ACTOR = `admin:${TEST.adminEmail}`;
const UTC_MINUTE = /\d{4}-\d\d-\d\d \d\d:\d\d UTC/;

let admin;
const created = [];
const workers = [];

before(async () => {
  await waitForApp();
  // Workers a crashed earlier run of this suite left behind.
  await prisma.worker.deleteMany({ where: { name: { startsWith: "runs-t-" } } });
  admin = await adminClient();
});

after(async () => {
  await closeRuns(created);
  for (const worker of workers) await removeWorker(worker);
  await prisma.worker.deleteMany({ where: { name: { startsWith: "runs-t-" } } });
  await disconnect();
});

const runRow = (id) => prisma.run.findUniqueOrThrow({ where: { id } });

async function queued(prefix, options = {}) {
  const customer = await runCustomer({ prefix, ...options });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  return { ...customer, runId };
}

async function testWorker(egressIp) {
  const worker = await createWorker({ egressIp });
  workers.push(worker);
  return worker;
}

async function page(client, path) {
  const response = await client.get(path);
  const html = await response.text();
  return { status: response.status, html, text: textOf(html) };
}

/** The card of one worker on /admin/workers, as text. */
function workerCard(html, name) {
  const card = html.split(/<section\b/).find((part) => part.includes(`>${name}</h2>`));
  assert.ok(card, `a card for worker ${name}`);
  return textOf(`<section${card}`);
}

/** Where a form answer redirects to, as a path with its query (the header may be absolute). */
function target(answer) {
  if (!answer.location) return null;
  const url = new URL(answer.location, TEST.appUrl);
  return `${url.pathname}${url.search}`;
}

/** The one-time token in the answer of a register or rotate form. */
function tokenIn(html) {
  return html.match(/value="(hmw_wk_[A-Za-z0-9_-]{20,})"/)?.[1] ?? null;
}

test("the run pages, the export and every control are for staff only (D24)", async () => {
  await drainQueue();
  const victim = await queued("runs-adm-victim");
  const worker = await testWorker("203.0.113.4");
  const visitor = new Client();
  const paths = ["/admin/runs", `/admin/runs?q=${victim.domain.hostname}`, `/admin/runs/${victim.runId}`, `/admin/runs/${victim.runId}/export`, "/admin/workers"];

  for (const path of paths) {
    const signedOut = await visitor.fetch(path);
    const body = await signedOut.text();
    assert.ok([302, 303, 307, 308].includes(signedOut.status), `signed out ${path}: ${signedOut.status}`);
    assert.match(signedOut.headers.get("location") || "", /\/login/);
    // The address may repeat what the visitor typed (the host in ?q=). Nothing from the database may be in it.
    assert.ok(!body.includes(victim.user.email) && !body.includes("Authorization record") && !body.includes("Scanner fleet"), `signed out ${path} shows no customer data`);

    const asCustomer = await victim.client.fetch(path);
    const customerBody = await asCustomer.text();
    assert.equal(asCustomer.status, 404, `a customer on ${path}`);
    assert.ok(!customerBody.includes("Authorization record") && !customerBody.includes("Scanner fleet"), `a customer on ${path} sees no console`);
  }

  // The forms of the console, posted by somebody who is not staff.
  const kill = await captureForm(admin, `/admin/runs/${victim.runId}`, (form) => form.includes("Stop this run"));
  const cancel = await captureForm(admin, `/admin/runs/${victim.runId}`, (form) => form.includes("Cancel run"));
  const hold = await captureForm(admin, `/admin/runs/${victim.runId}`, (form) => form.includes("Place hold"));
  const disable = await captureForm(admin, "/admin/workers", (form) => form.includes(`value="${worker.id}"`) && form.includes('value="disable"'));
  const rotate = await captureForm(admin, "/admin/workers", (form) => form.includes(`value="${worker.id}"`) && form.includes("New token"));
  const egress = await captureForm(admin, "/admin/workers", (form) => form.includes(`value="${worker.id}"`) && form.includes('name="egressIp"'));
  const register = await captureForm(admin, "/admin/workers", 'name="name"');
  const forged = [
    [kill, { reason: "forged", waiveCharge: true }],
    [cancel, { reason: "forged" }],
    [hold, { reason: "forged", scope: "customer" }],
    [disable, {}],
    [rotate, {}],
    [egress, { egressIp: "203.0.113.3", egressRange: "203.0.113.0/28" }],
    [register, { name: "runs-t-forged", egressIp: "203.0.113.3", egressRange: "203.0.113.0/28" }],
  ];
  const tokenHashBefore = (await prisma.worker.findUniqueOrThrow({ where: { id: worker.id } })).tokenHash;
  for (const [form, fields] of forged) {
    const asCustomer = await postForm(victim.client, form, fields);
    assert.equal(asCustomer.status, 404, "a customer posting a staff form");
    assert.ok(!tokenIn(asCustomer.html), "no token for a customer");
    const signedOut = await postForm(visitor, form, fields);
    assert.ok([302, 303, 307, 308].includes(signedOut.status), `a signed-out post: ${signedOut.status}`);
    assert.match(signedOut.location || "", /\/login/);
    assert.ok(!tokenIn(signedOut.html), "no token for a visitor");
  }

  const run = await runRow(victim.runId);
  assert.deepEqual([run.status, run.stopRequestedAt, run.cancelRequested], ["QUEUED", null, false], "the run was not touched");
  assert.equal(await prisma.abuseFlag.count({ where: { userId: victim.user.id } }), 0, "no hold was placed");
  const workerRow = await prisma.worker.findUniqueOrThrow({ where: { id: worker.id } });
  assert.deepEqual([workerRow.status, workerRow.egressIp, workerRow.tokenHash], ["OFFLINE", "203.0.113.4", tokenHashBefore], "the worker was not touched");
  assert.equal(await prisma.worker.count({ where: { name: "runs-t-forged" } }), 0, "no worker was registered");
  // Opening the run file writes run.view (a trace of looking, not an action), so it is not counted here.
  assert.equal(await prisma.auditLog.count({ where: { target: `run:${victim.runId}`, actor: { startsWith: "admin:" }, action: { not: "run.view" } } }), 0, "nothing was done in the name of staff");
});

test("staff find a run by host, customer, run id, status, and by source address at a moment", async () => {
  await drainQueue();
  const first = await queued("runs-adm-one");
  const workerOne = await testWorker("203.0.113.5");
  await claimRun(workerOne, first.runId);
  assert.equal((await workerOne.complete(first.runId, { status: "FAILED", error: "search fixture" })).status, 200);

  const second = await queued("runs-adm-two");
  const workerTwo = await testWorker("203.0.113.6");
  await claimRun(workerTwo, second.runId);

  const has = (result, runId) => result.html.includes(runId);
  const search = (query) => page(admin, `/admin/runs?${new URLSearchParams(query)}`);

  const byHost = await search({ q: first.domain.hostname });
  assert.equal(byHost.status, 200);
  assert.deepEqual([has(byHost, first.runId), has(byHost, second.runId)], [true, false], "by host");
  assert.ok(byHost.text.includes(first.user.email) && byHost.text.includes(workerOne.name) && byHost.text.includes("203.0.113.5"), "the row names customer, worker and source address");
  assert.match(byHost.text, UTC_MINUTE, "times are shown in UTC");

  const byHostCaps = await search({ q: `  ${first.domain.hostname.toUpperCase()} ` });
  assert.ok(has(byHostCaps, first.runId), "the search ignores case and spaces around it");
  const byCustomer = await search({ q: second.user.email });
  assert.deepEqual([has(byCustomer, first.runId), has(byCustomer, second.runId)], [false, true], "by customer");
  const byId = await search({ q: first.runId });
  assert.deepEqual([has(byId, first.runId), has(byId, second.runId)], [true, false], "by run id");

  const byIp = await search({ ip: "203.0.113.5" });
  assert.deepEqual([has(byIp, first.runId), has(byIp, second.runId)], [true, false], "by source address");

  // The question of an abuse notice: which run was sending from this address at that moment?
  const now = new Date().toISOString().slice(0, 16).replace("T", " ");
  const atThatMoment = await search({ ip: "203.0.113.6", at: now });
  assert.deepEqual([has(atThatMoment, first.runId), has(atThatMoment, second.runId)], [false, true], "address plus moment");
  assert.match(atThatMoment.text, /Runs that were being worked on within 15 minutes of \d{4}-\d\d-\d\d \d\d:\d\d UTC, from 203\.0\.113\.6\./);
  const finishedOne = await search({ ip: "203.0.113.5", at: now });
  assert.ok(has(finishedOne, first.runId), "a run that ended a moment ago still answers for its address");
  const earlier = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 16);
  const before = await search({ ip: "203.0.113.6", at: earlier });
  assert.ok(!has(before, second.runId), "three hours earlier that run was not sending yet");
  const anyAtMoment = await search({ at: now, q: second.domain.hostname });
  assert.ok(has(anyAtMoment, second.runId), "a moment without an address");

  const running = await search({ q: second.domain.hostname, status: "RUNNING" });
  assert.ok(has(running, second.runId));
  const open = await search({ q: second.domain.hostname, status: "open" });
  assert.ok(has(open, second.runId));
  const none = await search({ q: second.domain.hostname, status: "FAILED" });
  assert.ok(!has(none, second.runId));
  assert.ok(none.text.includes("No run matches this search."));
  const unreadable = await search({ at: "last tuesday" });
  assert.ok(unreadable.text.includes("That moment could not be read."));
  const hostile = await search({ q: '"><script>alert(1)</script>' });
  assert.equal(hostile.status, 200);
  assert.ok(!hostile.html.includes("<script>alert(1)</script>"), "a search term is shown as text");

  assert.equal((await workerTwo.complete(second.runId, { status: "FAILED", error: "search fixture" })).status, 200);
});

test("the dossier of a run answers who authorized it, on which proof, who ran it and from where, and exports as JSON", async () => {
  await drainQueue();
  const customer = await queued("runs-adm-dossier");
  const worker = await testWorker("203.0.113.5");
  const claim = await claimRun(worker, customer.runId);
  const secretNote = `note-${randomBytes(6).toString("hex")} the admin console must not show`;
  const secretFinding = `Finding ${randomBytes(6).toString("hex")} that stays with the customer`;
  assert.deepEqual((await worker.events(customer.runId, [{ seq: 1, type: "thought", payload: { agent: "mapper", text: secretNote } }])).body, { accepted: 1 });
  assert.equal((await worker.progress(customer.runId, { internalCostCents: 30, findings: [{ title: secretFinding, severity: "high", endpoint: "/login" }] })).status, 200);
  const upload = await uploadReport(worker, customer.runId, claim.reportKey);
  assert.equal(upload.status, 200);
  const done = await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 40, findings: [{ title: secretFinding, severity: "high" }] });
  // A completed Quick scan with a finding costs its package price.
  assert.deepEqual(done.body, { status: "COMPLETE", chargedCents: 24_900, bundleId: upload.body.bundleId });

  const record = await prisma.runAuthorization.findUniqueOrThrow({ where: { runId: customer.runId } });
  assert.equal(record.statementHash, createHash("sha256").update(record.statement, "utf8").digest("hex"), "the stored hash is the hash of the stored words");

  const dossier = await page(admin, `/admin/runs/${customer.runId}`);
  assert.equal(dossier.status, 200);
  for (const expected of [
    "Authorization record",
    `By ${customer.user.email}`,
    `From IP ${customer.client.ip}`,
    `Statement version ${record.statementVersion}`,
    record.statementHash,
    "I own the selected domain or I am authorized to act for its owner.",
    `Scope ${customer.domain.hostname} and www.${customer.domain.hostname}`,
    "Proof of ownership",
    "Checked again at start",
    "Attempts 1",
    `Worker ${worker.name}`,
    "Source IP 203.0.113.5",
    "Range 203.0.113.0/28",
    "Budget cap €249.00",
    "Charged €249.00",
    "Briefings 0 of 1",
    "Findings 1 high",
    "Sealed report",
    upload.sealed.sha256,
    "No stop order was given for this run.",
    "run.queue",
    "run.claim",
    "run.finish",
    "Export JSON",
  ]) {
    assert.ok(dossier.text.includes(expected), `the dossier shows: ${expected}`);
  }
  assert.match(dossier.text, /Accepted \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC/);
  assert.match(dossier.text, /Started \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC/);
  assert.ok(!dossier.html.includes(secretNote) && !dossier.html.includes(secretFinding), "metadata only: no notes of the swarm and no finding titles");
  assert.ok(!dossier.text.includes("Cancel for the customer") && !dossier.text.includes("Stop for abuse"), "a finished run has no stop controls");

  const exported = await admin.fetch(`/admin/runs/${customer.runId}/export`);
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get("content-type") || "", /^application\/json/);
  assert.equal(exported.headers.get("content-disposition"), `attachment; filename="run-${customer.runId}-dossier.json"`);
  assert.equal(exported.headers.get("cache-control"), "no-store");
  const raw = await exported.text();
  assert.ok(!raw.includes(secretNote) && !raw.includes(secretFinding), "the export is metadata only too");
  const data = JSON.parse(raw);
  const isoUtc = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

  assert.equal(data.exportedBy, ADMIN_ACTOR);
  assert.match(data.generatedAt, isoUtc);
  assert.deepEqual(
    [data.run.id, data.run.status, data.run.budgetCents, data.run.chargedCents, data.run.internalCostCents, data.run.attempts, data.run.swarmNotes],
    [customer.runId, "COMPLETE", 24_900, 24_900, 40, 1, 1],
  );
  assert.deepEqual(data.run.findings, { total: 1, bySeverity: { high: 1 } });
  for (const moment of [data.run.queuedAt, data.run.startedAt, data.run.finishedAt]) assert.match(moment, isoUtc);
  assert.deepEqual([data.customer.userId, data.customer.email], [customer.user.id, customer.user.email]);
  assert.deepEqual(
    [data.authorization.accountEmail, data.authorization.ip, data.authorization.hostname, data.authorization.tier, data.authorization.aggressive],
    [customer.user.email, customer.client.ip, customer.domain.hostname, "RECON", false],
  );
  assert.deepEqual(
    [data.authorization.statementVersion, data.authorization.statementHash, data.authorization.statement],
    [record.statementVersion, record.statementHash, record.statement],
  );
  assert.match(data.authorization.acceptedAt, isoUtc);
  assert.match(data.authorization.recheckedAt, isoUtc);
  assert.deepEqual([data.authorization.recheck.ok, data.authorization.recheck.attempt], [true, 1], "the check at the start of the run is on record");
  assert.equal(data.authorization.ownershipAtQueue.hostname, customer.domain.hostname);
  assert.deepEqual([data.ownership.domainNow.hostname, data.ownership.domainNow.status], [customer.domain.hostname, "VERIFIED"]);
  assert.deepEqual([data.worker.id, data.worker.name], [worker.id, worker.name]);
  assert.deepEqual([data.egress.ip, data.egress.range], ["203.0.113.5", "203.0.113.0/28"]);
  assert.equal(data.egress.assignments.length, 1);
  assert.deepEqual(
    [data.egress.assignments[0].ip, data.egress.assignments[0].range, data.egress.assignments[0].worker],
    ["203.0.113.5", "203.0.113.0/28", worker.name],
  );
  assert.match(data.egress.assignments[0].from, isoUtc);
  assert.match(data.egress.assignments[0].until, isoUtc, "the address was released when the run ended");
  assert.equal(data.stop, null);
  assert.deepEqual(data.holds, []);
  assert.deepEqual([data.report.bundleId, data.report.sha256, data.report.keyId], [upload.body.bundleId, upload.sealed.sha256, claim.reportKey.keyId]);
  const happened = data.timeline.map((entry) => entry.what);
  for (const step of ["run.queue", "claimed", "run.claim", "progress", "finished", "run.finish"]) assert.ok(happened.includes(step), `timeline has ${step}: ${happened.join(", ")}`);
  assert.deepEqual([...data.timeline].sort((left, right) => left.at.localeCompare(right.at)), data.timeline, "the timeline is in order of time");
  const queuedEntry = data.timeline.find((entry) => entry.what === "run.queue");
  assert.deepEqual([queuedEntry.actor, queuedEntry.ip], [`customer:${customer.user.email}`, customer.client.ip]);

  // Every export leaves a trace: who took the record of which customer.
  const audits = await prisma.auditLog.findMany({ where: { action: "run.export", target: `run:${customer.runId}` } });
  assert.equal(audits.length, 1);
  assert.deepEqual([audits[0].actor, audits[0].userId, audits[0].ip], [ADMIN_ACTOR, customer.user.id, admin.ip]);

  const unknown = await admin.fetch("/admin/runs/does-not-exist/export");
  assert.equal(unknown.status, 404);
  assert.equal((await admin.fetch("/admin/runs/does-not-exist")).status, 404);
});

test("a control without a reason does nothing, and every control says what it did", async () => {
  await drainQueue();
  const customer = await queued("runs-adm-reason");
  const path = `/admin/runs/${customer.runId}`;
  const cancel = await captureForm(admin, path, (form) => form.includes("Cancel run"));
  const kill = await captureForm(admin, path, (form) => form.includes("Stop this run"));
  const hold = await captureForm(admin, path, (form) => form.includes("Place hold"));

  for (const [form, fields] of [[cancel, { reason: "" }], [cancel, { reason: "   " }], [kill, { reason: "", waiveCharge: true }], [hold, { reason: " ", scope: "customer" }]]) {
    const answer = await postForm(admin, form, fields);
    assert.equal(answer.status, 303);
    assert.equal(target(answer), `${path}?done=reason`);
  }
  assert.ok((await page(admin, `${path}?done=reason`)).text.includes("Nothing was done: a reason is required."));
  const untouched = await runRow(customer.runId);
  assert.deepEqual([untouched.status, untouched.stopRequestedAt], ["QUEUED", null]);
  assert.equal(await prisma.abuseFlag.count({ where: { userId: customer.user.id } }), 0);
  assert.equal(await prisma.auditLog.count({ where: { target: `run:${customer.runId}`, actor: ADMIN_ACTOR, action: { not: "run.view" } } }), 0);

  const stopped = await postForm(admin, cancel, { reason: "Customer asked by phone" });
  assert.equal(target(stopped), `${path}?done=cancelled`);
  const after = await page(admin, `${path}?done=cancelled`);
  assert.ok(after.text.includes("The run was waiting and is cancelled. Nothing was charged."));
  assert.ok(!after.text.includes("Cancel for the customer"), "a run that ended has no controls");
  const ended = await runRow(customer.runId);
  assert.deepEqual([ended.status, ended.chargedCents], ["CANCELLED", 0]);
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: customer.user.id } });
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [24_900, 0], "the whole hold is back");
  const trail = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.stop", target: `run:${customer.runId}` } });
  assert.deepEqual([trail.actor, trail.ip, trail.userId], [ADMIN_ACTOR, admin.ip, customer.user.id]);
  assert.match(JSON.stringify(trail.meta), /Customer asked by phone/);

  // The same form once more, from a page that was still open.
  const again = await postForm(admin, cancel, { reason: "Second click" });
  assert.equal(target(again), `${path}?done=not-active`);
  assert.ok((await page(admin, `${path}?done=not-active`)).text.includes("Nothing to stop: no open run matched."));
  const killAgain = await postForm(admin, kill, { reason: "Second click" });
  assert.equal(target(killAgain), `${path}?done=not-active`);
  assert.equal((await runRow(customer.runId)).status, "CANCELLED");
});

test("workers: registered with a token that is shown once, switched off and on, given a new token, and told where to send from", async () => {
  await drainQueue();
  const name = `runs-t-${randomBytes(5).toString("hex")}`;

  // What the form refuses.
  for (const [fields, message] of [
    [{ name: "Bad Name!", egressIp: "", egressRange: "" }, "Use a name of 2 to 40 lower-case letters, digits and dashes."],
    [{ name, egressIp: "203.0.113.999", egressRange: "203.0.113.0/28" }, "The source IP is not an IPv4 address."],
    [{ name, egressIp: "203.0.113.7", egressRange: "203.0.113.0/40" }, "The range is not an IPv4 block like 203.0.113.0/28."],
    [{ name, egressIp: "198.51.100.7", egressRange: "203.0.113.0/28" }, "The source IP is not inside the range."],
  ]) {
    const refused = await submitForHtml(admin, "/admin/workers", 'name="name"', fields);
    assert.ok(textOf(refused.html).includes(message), `refusal: ${message}`);
    assert.equal(tokenIn(refused.html), null);
  }
  assert.equal(await prisma.worker.count({ where: { name } }), 0);

  const registered = await submitForHtml(admin, "/admin/workers", 'name="name"', { name, egressIp: "203.0.113.7", egressRange: "203.0.113.0/28" });
  const token = tokenIn(registered.html);
  assert.ok(token, "the token is in the answer of the form");
  assert.ok(textOf(registered.html).includes(`Worker ${name} is registered.`));
  assert.ok(textOf(registered.html).includes("It is shown once: only its hash is stored here."));
  const row = await prisma.worker.findUniqueOrThrow({ where: { name } });
  assert.deepEqual([row.tokenHash, row.status, row.egressIp, row.egressRange], [workerTokenHash(token), "OFFLINE", "203.0.113.7", "203.0.113.0/28"]);
  assert.ok(!JSON.stringify(row).includes(token), "the token itself is not stored");
  const registerAudit = await prisma.auditLog.findFirstOrThrow({ where: { action: "worker.register", target: `worker:${name}` } });
  assert.equal(registerAudit.actor, ADMIN_ACTOR);
  assert.ok(!JSON.stringify(registerAudit).includes(token), "and it is not in the audit trail");
  const fleet = await page(admin, "/admin/workers");
  assert.ok(!fleet.html.includes(token), "a reload no longer shows it");
  assert.match(workerCard(fleet.html, name), /\boffline\b/);
  assert.ok(workerCard(fleet.html, name).includes("never seen"));
  const twice = await submitForHtml(admin, "/admin/workers", 'name="name"', { name, egressIp: "", egressRange: "" });
  assert.ok(textOf(twice.html).includes("A worker with this name exists already."));
  // One source address, one worker: otherwise nobody can say whose traffic it was.
  const sameAddress = await submitForHtml(admin, "/admin/workers", 'name="name"', { name: `${name}-b`, egressIp: "203.0.113.7", egressRange: "203.0.113.0/28" });
  assert.ok(textOf(sameAddress.html).includes(`Worker ${name} already sends from 203.0.113.7. Every worker needs its own source IP.`));
  assert.equal(tokenIn(sameAddress.html), null);
  assert.equal(await prisma.worker.count({ where: { name: `${name}-b` } }), 0);

  // The worker calls in with its token and takes a run.
  const customer = await queued("runs-adm-worker");
  const worker = new WorkerClient({ token });
  worker.id = row.id;
  worker.name = name;
  await claimRun(worker, customer.runId);
  const liveCard = workerCard((await page(admin, "/admin/workers")).html, name);
  assert.match(liveCard, /\blive\b/);
  assert.ok(liveCard.includes(customer.domain.hostname), "the card lists the run it holds");

  // Switched off: refused at once, and its run goes back to the queue.
  const off = await submitForHtml(admin, "/admin/workers", (form) => form.includes(`value="${row.id}"`) && form.includes('value="disable"'));
  assert.equal(off.status, 303);
  assert.equal(target(off), `/admin/workers?done=disabled&worker=${name}&n=1`);
  const offPage = await page(admin, target(off));
  assert.ok(offPage.text.includes(`Worker ${name} is switched off: its requests are refused from now on. The run it held was taken from it.`));
  assert.match(workerCard(offPage.html, name), /\bdisabled\b/);
  assert.ok(workerCard(offPage.html, name).includes("Switched off: every request of this worker is refused."));
  const requeued = await runRow(customer.runId);
  assert.deepEqual([requeued.status, requeued.workerId, requeued.attempts, requeued.egressIp], ["QUEUED", null, 1, null]);
  for (const answer of [await worker.heartbeat(customer.runId), await worker.claim(), await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 400 })]) {
    assert.equal(answer.status, 403);
    assert.equal(answer.body.error, "worker_disabled");
  }
  assert.equal((await runRow(customer.runId)).status, "QUEUED", "a worker that is switched off cannot finish anything");
  const offAudit = await prisma.auditLog.findFirstOrThrow({ where: { action: "worker.disable", target: `worker:${name}` } });
  assert.deepEqual([offAudit.actor, offAudit.meta.requeued], [ADMIN_ACTOR, [customer.runId]]);
  const told = await prisma.notification.findFirst({ where: { userId: customer.user.id, kind: "requeued" } });
  assert.ok(told, "the customer is told the run starts again");

  // Switched on again, with a new token: the old one is dead.
  const on = await submitForHtml(admin, "/admin/workers", (form) => form.includes(`value="${row.id}"`) && form.includes('value="enable"'));
  assert.equal(target(on), `/admin/workers?done=enabled&worker=${name}`);
  assert.equal((await prisma.worker.findUniqueOrThrow({ where: { id: row.id } })).status, "OFFLINE");
  const rotated = await submitForHtml(admin, "/admin/workers", (form) => form.includes(`value="${row.id}"`) && form.includes("New token"));
  const newToken = tokenIn(rotated.html);
  assert.ok(newToken && newToken !== token, "a new token is shown");
  assert.ok(textOf(rotated.html).includes(`The old token of ${name} stopped working.`));
  assert.equal((await worker.call("GET", `/api/worker/runs/${customer.runId}/control`)).status, 401, "the old token is refused");
  assert.equal((await prisma.worker.findUniqueOrThrow({ where: { id: row.id } })).tokenHash, workerTokenHash(newToken));
  const rotateAudit = await prisma.auditLog.findFirstOrThrow({ where: { action: "worker.rotate_token", target: `worker:${name}` } });
  assert.ok(!JSON.stringify(rotateAudit).includes(newToken));
  const renewed = new WorkerClient({ token: newToken });
  const second = await claimRun(renewed, customer.runId);
  assert.equal(second.run.attempt, 2, "the run it lost is tried again");
  assert.equal((await renewed.complete(customer.runId, { status: "FAILED", error: "worker fixture" })).status, 200);

  // Where it sends from. A worker without a usable address is given no runs.
  const save = (fields) => submitForHtml(admin, "/admin/workers", (form) => form.includes(`value="${row.id}"`) && form.includes('name="egressIp"'), fields);
  assert.equal(target(await save({ egressIp: "203.0.113.300", egressRange: "203.0.113.0/28" })), `/admin/workers?done=egress-ip&worker=${name}`);
  assert.equal(target(await save({ egressIp: "198.51.100.7", egressRange: "203.0.113.0/28" })), `/admin/workers?done=egress-outside&worker=${name}`);
  assert.ok((await page(admin, `/admin/workers?done=egress-outside&worker=${name}`)).text.includes("Nothing was saved: the source IP is not inside the range."));
  // 203.0.113.10 is the address of the seeded worker.
  assert.equal(target(await save({ egressIp: "203.0.113.10", egressRange: "203.0.113.0/28" })), `/admin/workers?done=egress-taken&worker=${name}`);
  assert.ok((await page(admin, `/admin/workers?done=egress-taken&worker=${name}`)).text.includes("Nothing was saved: another worker already sends from that source IP. Every worker needs its own."));
  assert.equal((await prisma.worker.findUniqueOrThrow({ where: { id: row.id } })).egressIp, "203.0.113.7", "a refused address changes nothing");
  assert.equal(target(await save({ egressIp: "203.0.113.7", egressRange: "203.0.113.0/28" })), `/admin/workers?done=egress-saved&worker=${name}`, "its own address again is no conflict");
  assert.equal(target(await save({ egressIp: "", egressRange: "" })), `/admin/workers?done=egress-saved&worker=${name}`);
  const cleared = await page(admin, `/admin/workers?done=egress-saved&worker=${name}`);
  assert.ok(cleared.text.includes(`The source address of ${name} is saved.`));
  assert.ok(workerCard(cleared.html, name).includes("No source IP set: this worker is given no runs."));
  assert.deepEqual((await renewed.claim()).body, { run: null, reason: "egress_not_configured" });
  const egressAudit = await prisma.auditLog.findFirstOrThrow({ where: { action: "worker.egress.update", target: `worker:${name}` }, orderBy: { createdAt: "desc" } });
  assert.deepEqual([egressAudit.actor, egressAudit.meta.from, egressAudit.meta.to], [ADMIN_ACTOR, { ip: "203.0.113.7", range: "203.0.113.0/28" }, { ip: null, range: null }]);
  assert.equal(target(await save({ egressIp: "198.18.0.9", egressRange: "" })), `/admin/workers?done=egress-saved&worker=${name}`);
  assert.ok(workerCard((await page(admin, "/admin/workers")).html, name).includes("Its source IP is in none of our ranges: this worker is given no runs."));

  // A name from the address bar is only shown when it is a registered worker.
  const spoofed = await page(admin, `/admin/workers?done=enabled&worker=${encodeURIComponent("<b>nobody</b>")}`);
  assert.ok(spoofed.text.includes("The worker is switched on again."));
  assert.ok(!spoofed.html.includes("<b>nobody</b>"));
});
