// Only a run that ended COMPLETE or PARTIAL has a report. Whatever the scanner uploaded
// before another ending is taken away for good: no card on the run page, no new code,
// no stored file. And a scanner counts as online for a customer only when it can
// actually be handed a run.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import { inbox } from "../support/mail.mjs";
import { expireLease } from "../support/queue.mjs";
import {
  PRICE,
  adminClient,
  cancelAsCustomer,
  captureForm,
  claimRun,
  closeRuns,
  createWorker,
  drainQueue,
  feed,
  mustQueue,
  postForm,
  removeWorker,
  runCustomer,
  seededWorker,
  sleep,
  submitForHtml,
  textOf,
  uploadReport,
  waitFor,
} from "../support/runs.mjs";

const worker = seededWorker();
const created = [];
const extraWorkers = [];
let admin;

before(async () => {
  await waitForApp();
  admin = await adminClient();
});

after(async () => {
  await closeRuns(created);
  for (const extra of extraWorkers) await removeWorker(extra);
  await prisma.egressIpState.deleteMany({ where: { ip: "203.0.113.13", reason: "runs-reports fixture" } });
  await disconnect();
});

const runRow = (id) => prisma.run.findUniqueOrThrow({ where: { id } });
const REMOVED = "The scanner had already uploaded a report for this run. A run that ends this way has no report, so that file was removed and cannot be opened.";

/** A run whose scanner has uploaded its sealed report and has not ended yet. */
async function uploaded(prefix, { balanceCents = PRICE.RECON } = {}) {
  const customer = await runCustomer({ prefix, balanceCents });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  const claim = await claimRun(worker, runId);
  const upload = await uploadReport(worker, runId, claim.reportKey);
  assert.equal(upload.status, 200);
  const bundle = await prisma.reportBundle.findUniqueOrThrow({ where: { runId } });
  const file = path.join(TEST.reportStorageDir, bundle.storageKey);
  assert.ok(fs.existsSync(file), "the sealed file is stored");
  assert.equal((await runRow(runId)).status, "REPORTING");
  return { ...customer, runId, claim, upload, bundle, file };
}

/** Everything that would let somebody get at the report of this run. */
async function assertNoReport(run, { status, chargedCents, noticeKind, since }) {
  const row = await runRow(run.runId);
  assert.deepEqual([row.status, row.chargedCents], [status, chargedCents]);
  assert.equal(await prisma.reportBundle.count({ where: { runId: run.runId } }), 0, "the bundle row is gone");
  assert.equal(await prisma.deliveryCode.count({ where: { bundleId: run.bundle.id } }), 0, "no delivery code exists");
  assert.equal(fs.existsSync(run.file), false, "the stored file is gone");

  const withdrawn = await prisma.auditLog.findMany({ where: { action: "report.withdraw", target: `run:${run.runId}` } });
  assert.equal(withdrawn.length, 1, "the removal is on record, once");
  assert.deepEqual([withdrawn[0].meta.runStatus, withdrawn[0].meta.bundleId, withdrawn[0].meta.sha256], [status, run.bundle.id, run.upload.sealed.sha256]);
  assert.match(withdrawn[0].meta.reason, new RegExp(`^The run ended ${status}`));

  // The run page: the card says there is no report and offers no way to one.
  const html = await (await run.client.get(`/assessments/${run.runId}`)).text();
  assert.match(html, /data-final-report-card="no-report"/);
  const text = textOf(html);
  assert.ok(text.includes("This run ended without a report."));
  assert.ok(!text.includes("Open sealed report") && !text.includes("Email me a new code"), "no link and no new code");

  // The customer is told once, in the notice about the ending, and no report mail goes out.
  const notices = await prisma.notification.findMany({ where: { userId: run.user.id, kind: noticeKind } });
  assert.equal(notices.length, 1);
  assert.ok(notices[0].body.includes(REMOVED), `the ${noticeKind} notice says the upload was removed`);
  await sleep(1500);
  const mails = await inbox({ to: run.user.email, since });
  assert.ok(!mails.some((mail) => /Sealed report ready|New delivery code/.test(mail.subject)), `no report mail: ${mails.map((mail) => mail.subject).join(" | ")}`);
}

test("a report that was uploaded before the run failed or ended inconclusive is gone: no card, no code, no file", async () => {
  for (const [what, status, noticeKind] of [
    ["the scanner reports a failure", "FAILED", "failed"],
    ["the scanner reports no usable result", "INCONCLUSIVE", "inconclusive"],
  ]) {
    await drainQueue();
    const since = Date.now();
    const run = await uploaded(`runs-rep-${status.toLowerCase()}`);
    const done = await worker.complete(run.runId, { status, internalCostCents: 200, error: "The target stopped answering." });
    assert.deepEqual(done.body, { status, chargedCents: 0, bundleId: null }, what);
    await assertNoReport(run, { status, chargedCents: 0, noticeKind, since });
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: run.user.id } });
    assert.deepEqual([wallet.balanceCents, wallet.heldCents], [PRICE.RECON, 0], `${what}: nothing was charged`);
  }
});

test("a customer who stops a run after the upload pays for the work done and gets no report", async () => {
  await drainQueue();
  const since = Date.now();
  const run = await uploaded("runs-rep-cancel");
  const stop = await cancelAsCustomer(run.client, run.runId);
  assert.match(stop.location, /cancel=requested$/);
  assert.equal(await prisma.reportBundle.count({ where: { runId: run.runId } }), 1, "while the stop is on its way nothing is removed yet");

  const done = await worker.complete(run.runId, { status: "CANCELLED", internalCostCents: 100 });
  assert.deepEqual(done.body, { status: "CANCELLED", chargedCents: 1250, bundleId: null });
  await assertNoReport(run, { status: "CANCELLED", chargedCents: 1250, noticeKind: "cancelled", since });
});

test("staff stop a run with the charge waived after the upload: the customer pays nothing and no report can be had, not with a borrowed form either", async () => {
  await drainQueue();
  const since = Date.now();
  // The same customer has a finished run with a real report: its "Email me a new code" form is the one to borrow.
  const run = await uploaded("runs-rep-waived", { balanceCents: 2 * PRICE.RECON });
  const stopped = await submitForHtml(admin, `/admin/runs/${run.runId}`, "Stop this run", {
    reason: "runs-reports: the authorization proved invalid",
    waiveCharge: true,
  });
  assert.match(stopped.location, /done=killed$/);
  const done = await worker.complete(run.runId, { status: "COMPLETE", internalCostCents: 240, coverage: { complete: true }, findings: [] });
  assert.deepEqual(done.body, { status: "CANCELLED", chargedCents: 0, bundleId: null }, "a stopped run does not complete, whatever the scanner says");
  await assertNoReport(run, { status: "CANCELLED", chargedCents: 0, noticeKind: "cancelled", since });

  const good = await mustQueue(run.client, { domainId: run.domain.id });
  created.push(good);
  const claim = await claimRun(worker, good);
  assert.equal((await uploadReport(worker, good, claim.reportKey)).status, 200);
  assert.equal((await worker.complete(good, { status: "COMPLETE", internalCostCents: 40 })).status, 200);
  const reissue = await captureForm(run.client, `/assessments/${good}`, (form) => form.includes("Email me a new code"));
  const codesBefore = await prisma.deliveryCode.count({ where: { userId: run.user.id } });
  const borrowed = await postForm(run.client, { ...reissue, pagePath: `/assessments/${run.runId}` }, { runId: run.runId });
  assert.equal(borrowed.status, 303);
  assert.match(borrowed.location, new RegExp(`/assessments/${run.runId}\\?error=report$`), "the stopped run has no report to send a code for");
  assert.equal(await prisma.deliveryCode.count({ where: { userId: run.user.id } }), codesBefore, "no code was made");
  assert.equal(await prisma.reportBundle.count({ where: { runId: good } }), 1, "the report of the finished run is untouched");
});

test("staff stop a run after the upload and the scanner never answers: the portal ends the run and removes the report itself", async () => {
  await drainQueue();
  const since = Date.now();
  const run = await uploaded("runs-rep-silent");
  const stopped = await submitForHtml(admin, `/admin/runs/${run.runId}`, "Stop this run", { reason: "runs-reports: complaint from the target" });
  assert.match(stopped.location, /done=killed$/);
  assert.equal(await prisma.reportBundle.count({ where: { runId: run.runId } }), 1);
  // Ten minutes later the scanner has still not confirmed.
  await prisma.run.update({ where: { id: run.runId }, data: { stopRequestedAt: new Date(Date.now() - 11 * 60_000) } });
  const job = await runJob("runs");
  assert.ok(job.body.result.stopped.includes(run.runId));
  await assertNoReport(run, { status: "CANCELLED", chargedCents: 0, noticeKind: "cancelled", since });
});

test("an upload that outlived its run for any other reason is removed by the runs job", async () => {
  await drainQueue();
  const run = await uploaded("runs-rep-leftover");
  // A run row that ended without a report while its upload stayed behind (older data, or a removal that failed).
  await prisma.run.update({ where: { id: run.runId }, data: { status: "FAILED", finishedAt: new Date(), leaseExpiresAt: null, error: "fixture: ended outside the lifecycle" } });
  const job = await runJob("runs");
  assert.equal(job.status, 200);
  assert.ok(job.body.result.withdrawn.includes(run.runId), "the job names what it removed");
  assert.equal(await prisma.reportBundle.count({ where: { runId: run.runId } }), 0);
  assert.equal(fs.existsSync(run.file), false);
  const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "report.withdraw", target: `run:${run.runId}` } });
  assert.equal(audit.actor, "system");
  assert.equal((await runJob("runs")).body.result.withdrawn.includes(run.runId), false, "nothing is left for a second run of the job");
  // The fixture left a hold behind: give it back so the customer's books are whole again.
  await prisma.wallet.update({ where: { userId: run.user.id }, data: { heldCents: 0 } });
});

test("a run that is interrupted after the upload goes back to the queue without its report, and the removal is on record", async () => {
  await drainQueue();
  const run = await uploaded("runs-rep-requeue");
  await expireLease(run.runId);
  const again = await worker.claim();
  assert.equal(again.body.run?.id, run.runId);
  assert.equal(again.body.run.attempt, 2);
  assert.equal(await prisma.reportBundle.count({ where: { runId: run.runId } }), 0);
  assert.equal(fs.existsSync(run.file), false);
  const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "report.withdraw", target: `run:${run.runId}` } });
  assert.match(audit.meta.reason, /^The attempt was interrupted \(lease: /);
  assert.equal((await worker.complete(run.runId, { status: "FAILED" })).status, 200);
});

test("a scanner that calls in but cannot be handed a run does not count as online for the customer", async () => {
  await drainQueue();
  // Nobody that could take a run has been seen for ten minutes.
  await prisma.worker.updateMany({ data: { lastSeenAt: new Date(Date.now() - 10 * 60_000) } });
  const noAddress = await createWorker({ egressIp: null, egressRange: null });
  const quarantined = await createWorker({ egressIp: "203.0.113.13" });
  extraWorkers.push(noAddress, quarantined);
  await prisma.egressIpState.upsert({
    where: { ip: "203.0.113.13" },
    update: { status: "QUARANTINED", reason: "runs-reports fixture" },
    create: { ip: "203.0.113.13", status: "QUARANTINED", reason: "runs-reports fixture" },
  });

  const customer = await runCustomer({ prefix: "runs-offline" });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  // Both scanners call in, and both are refused a run.
  assert.deepEqual((await noAddress.claim()).body, { run: null, reason: "egress_not_configured" });
  assert.deepEqual((await quarantined.claim()).body, { run: null, reason: "egress_quarantined" });
  assert.ok((await prisma.worker.findUniqueOrThrow({ where: { id: noAddress.id } })).lastSeenAt > new Date(Date.now() - 60_000), "it was seen just now");

  const offline = await waitFor(
    async () => {
      const live = await feed(customer.client, runId);
      return live.body.queue?.workers === 0 ? live : null;
    },
    { what: "the queue to count no scanner as online", timeoutMs: 10_000 },
  );
  assert.deepEqual([offline.body.queue.state, offline.body.queue.position, offline.body.queue.etaText], ["in-line", 1, null]);
  const page = textOf(await (await customer.client.get(`/assessments/${runId}`)).text());
  assert.ok(page.includes("Estimated start: not known while the scanner is offline. Your place is kept."));
  assert.ok(!page.includes("usually within a minute"));
  assert.ok(textOf(await (await customer.client.get("/assessments")).text()).includes("scanner offline"));

  // Staff see the difference: live is not the same as ready for a run.
  const fleet = await (await admin.get("/admin/workers")).text();
  const counted = textOf(fleet).match(/(\d+) live, (\d+) ready for a run \/ (\d+) registered/);
  assert.ok(counted, "the fleet page counts both");
  assert.deepEqual([Number(counted[1]) >= 2, Number(counted[2])], [true, 0]);
  assert.ok(textOf(fleet).includes("No source IP set: this worker is given no runs."));
  assert.ok(textOf(fleet).includes("Its source IP is quarantined: this worker is given no runs."));
  // And what a worker gets and sends, as it is: notes and finding titles are readable, only the report is ciphertext.
  assert.ok(textOf(fleet).includes("send notes and finding titles in readable form, upload the report as ciphertext only"));
  assert.ok(textOf(fleet).includes("Customers are told a scanner is online only when a live worker can also be handed a run."));
  assert.ok(!textOf(fleet).includes("They get metadata only"));

  // A scanner that could take a run calls in: now one is online. Staff switch it off a moment later: it called in
  // within the last two minutes, but a switched-off scanner starts nothing, so it does not count.
  const switchedOff = await createWorker({ egressIp: "203.0.113.14" });
  extraWorkers.push(switchedOff);
  assert.equal((await switchedOff.call("GET", "/api/worker/runs/none/control")).status, 404);
  await waitFor(async () => (await feed(customer.client, runId)).body.queue?.workers === 1, { what: "the usable scanner to count", timeoutMs: 10_000 });
  const off = await submitForHtml(admin, "/admin/workers", (form) => form.includes(`value="${switchedOff.id}"`) && form.includes('value="disable"'));
  assert.match(off.location, /done=disabled/);
  const offRow = await prisma.worker.findUniqueOrThrow({ where: { id: switchedOff.id } });
  assert.equal(offRow.status, "DISABLED");
  assert.ok(offRow.lastSeenAt > new Date(Date.now() - 90_000), "it was seen within the last two minutes");
  await waitFor(async () => (await feed(customer.client, runId)).body.queue?.workers === 0, { what: "the switched-off scanner to stop counting", timeoutMs: 10_000 });
  // The page and the feed each keep the queue for two seconds, so the page may lag the feed briefly.
  await waitFor(
    async () => textOf(await (await customer.client.get(`/assessments/${runId}`)).text()).includes("Estimated start: not known while the scanner is offline. Your place is kept."),
    { what: "the run page to say the scanner is offline", timeoutMs: 10_000 },
  );
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: runId } })).status, "QUEUED", "the run kept its place");

  // A scanner that can take a run calls in (without taking one): now the customer is told a scanner is online.
  assert.equal((await worker.call("GET", "/api/worker/runs/none/control")).status, 404);
  const online = await waitFor(
    async () => {
      const live = await feed(customer.client, runId);
      return live.body.queue?.workers === 1 ? live : null;
    },
    { what: "the queue to count the usable scanner", timeoutMs: 10_000 },
  );
  assert.equal(online.body.queue.position, 1);
  await waitFor(
    async () => textOf(await (await customer.client.get(`/assessments/${runId}`)).text()).includes("Estimated start: as soon as the worker picks it up, usually within a minute."),
    { what: "the run page to say the scanner is online", timeoutMs: 10_000 },
  );
});
