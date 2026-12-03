// What happens to a run when things go wrong on the worker's side: a worker that
// dies, a run that keeps failing, a worker that is alive but stuck, a run that never
// ends. The "runs" job (reconcileRuns) is run the way a production cron would.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import { waitForMail } from "../support/mail.mjs";
import { expireLease } from "../support/queue.mjs";
import { PRICE, claimRun, closeRuns, createWorker, drainQueue, feed, mustQueue, removeWorker, runCustomer, seededWorker, uploadReport } from "../support/runs.mjs";

const worker = seededWorker();
const created = [];
const extraWorkers = [];
const HOUR = 60 * 60 * 1000;

before(async () => {
  await waitForApp();
});

after(async () => {
  await closeRuns(created);
  for (const extra of extraWorkers) await removeWorker(extra);
  await disconnect();
});

const runRow = (id) => prisma.run.findUniqueOrThrow({ where: { id } });
const walletOf = (userId) => prisma.wallet.findUniqueOrThrow({ where: { userId } });

async function queued(prefix) {
  const customer = await runCustomer({ prefix });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  return { ...customer, runId };
}

test("a worker dies in the middle of a run: another worker takes it over, the first one is locked out, and the customer pays once", async () => {
  await drainQueue();
  const doomed = await createWorker({ egressIp: "203.0.113.11" });
  extraWorkers.push(doomed);
  const customer = await queued("runs-killed-worker");

  const first = await claimRun(doomed, customer.runId);
  assert.equal(first.run.attempt, 1);
  assert.equal(first.nextEventSeq, 1);
  const startedAt = (await runRow(customer.runId)).startedAt;
  assert.deepEqual((await doomed.events(customer.runId, [1, 2].map((seq) => ({ seq, type: "thought", payload: { agent: "mapper", text: `Attempt one, note ${seq}.` } })))).body, { accepted: 2 });
  // A Quick scan holds €249.00: 1,000 cents of cost is €125.00 used, past its one progress update at 50%.
  assert.deepEqual((await doomed.progress(customer.runId, { internalCostCents: 1_000 })).body.briefingsCreated, [1]);
  assert.equal((await runRow(customer.runId)).chargedCents, 12_500);

  // The worker stops answering. Ten minutes later its lease is over.
  await expireLease(customer.runId);
  const second = await worker.claim();
  assert.equal(second.body.run?.id, customer.runId, "the next worker that asks gets the abandoned run");
  assert.equal(second.body.run.attempt, 2);
  assert.equal(second.body.nextEventSeq, 3, "it continues the numbering of the notes");
  assert.equal(second.body.egress.ip, "203.0.113.10");
  let run = await runRow(customer.runId);
  assert.equal(run.startedAt.getTime(), startedAt.getTime(), "the first start stays the start");
  assert.deepEqual([run.status, run.attempts, run.chargedCents, run.internalCostCents], ["RUNNING", 2, 0, 0], "the interrupted attempt is not charged");
  assert.equal(await prisma.notification.count({ where: { userId: customer.user.id, kind: "started" } }), 1, "one start notification, not two");
  const restart = await prisma.notification.findFirstOrThrow({ where: { userId: customer.user.id, kind: "requeued" } });
  assert.match(restart.body, /It is back in the queue, ahead of newer runs, and starts again from the beginning. The interrupted attempt is not charged./);
  const assignments = await prisma.egressAssignment.findMany({ where: { runId: customer.runId }, orderBy: { assignedAt: "asc" } });
  assert.deepEqual(assignments.map((item) => [item.ip, item.releasedAt === null]), [["203.0.113.11", false], ["203.0.113.10", true]]);

  // The first worker comes back to life: it is refused everywhere and can change nothing.
  assert.equal((await doomed.heartbeat(customer.runId, {})).status, 404);
  assert.equal((await doomed.events(customer.runId, [{ seq: 50, type: "thought", payload: { text: "ghost" } }])).status, 404);
  assert.equal((await doomed.progress(customer.runId, { internalCostCents: 399 })).status, 404);
  assert.equal((await doomed.control(customer.runId)).status, 404);
  assert.equal((await uploadReport(doomed, customer.runId, first.reportKey)).status, 404);
  assert.equal((await doomed.complete(customer.runId, { status: "COMPLETE", internalCostCents: 399 })).status, 404);
  run = await runRow(customer.runId);
  assert.deepEqual([run.status, run.chargedCents], ["RUNNING", 0]);

  // The second attempt passes 50% again: the briefing that was already published is not published twice.
  assert.deepEqual((await worker.events(customer.runId, [{ seq: second.body.nextEventSeq, type: "thought", payload: { agent: "chain", text: "Attempt two, first note." } }])).body, { accepted: 1 });
  assert.deepEqual((await worker.progress(customer.runId, { internalCostCents: 1_100 })).body.briefingsCreated, []);
  assert.equal(await prisma.runBriefing.count({ where: { runId: customer.runId } }), 1);
  const notes = (await feed(customer.client, customer.runId)).body.events.map((event) => event.text);
  assert.deepEqual(notes, ["Attempt one, note 1.", "Attempt one, note 2.", "Attempt two, first note."], "the customer keeps every note, in order");

  await uploadReport(worker, customer.runId, second.body.reportKey);
  const done = await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 240 });
  assert.equal(done.body.chargedCents, PRICE.RECON, "a completed run costs its package price, once");
  assert.equal(await prisma.ledgerEntry.count({ where: { runId: customer.runId, kind: "CHARGE" } }), 1);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [0, 0]);
  assert.equal(await prisma.egressAssignment.count({ where: { runId: customer.runId, releasedAt: null } }), 0);
});

test("a run that keeps losing its worker is tried three times, then it fails at no charge and stops blocking the queue", async () => {
  await drainQueue();
  const since = Date.now();
  const cursed = await queued("runs-cursed");
  const behind = await queued("runs-after-cursed");
  await drainQueue({ keepRunIds: [cursed.runId, behind.runId] });

  for (const attempt of [1, 2, 3]) {
    const claim = await worker.claim();
    assert.equal(claim.body.run?.id, cursed.runId, `attempt ${attempt}: the abandoned run goes first again`);
    assert.equal(claim.body.run.attempt, attempt);
    await worker.progress(cursed.runId, { internalCostCents: 50 });
    await expireLease(cursed.runId);
  }
  // The claim that finds the third lease expired gives up on the run and serves the next customer.
  const next = await worker.claim();
  assert.equal(next.body.run?.id, behind.runId);
  const run = await runRow(cursed.runId);
  assert.deepEqual([run.status, run.chargedCents, run.attempts], ["FAILED", 0, 3]);
  assert.match(run.error, /Gave up after 3 attempts/);
  const wallet = await walletOf(cursed.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [PRICE.RECON, 0]);
  const mail = await waitForMail({ to: cursed.user.email, subject: `Assessment failed for ${cursed.domain.hostname}`, since });
  assert.match(mail.text, /Nothing was charged/);
  assert.match(mail.text, /We tried several times and could not finish it/);
  assert.equal((await worker.complete(behind.runId, { status: "FAILED" })).status, 200);
});

test("no worker is asking: the runs job still puts an abandoned run back in the queue", async () => {
  await drainQueue();
  const customer = await queued("runs-job-requeue");
  await claimRun(worker, customer.runId);
  assert.equal((await runJob("runs")).status, 200);
  assert.equal((await runRow(customer.runId)).status, "RUNNING", "a live lease is left alone");

  await expireLease(customer.runId);
  const job = await runJob("runs");
  assert.equal(job.status, 200);
  assert.ok(job.body.result.requeued.includes(customer.runId));
  const run = await runRow(customer.runId);
  assert.deepEqual([run.status, run.workerId, run.leaseExpiresAt, run.attempts], ["QUEUED", null, null, 1]);
  assert.equal((await feed(customer.client, customer.runId)).body.status, "QUEUED");
  assert.equal((await walletOf(customer.user.id)).heldCents, PRICE.RECON, "the hold stays while the run waits again");

  // The runs job needs the cron secret.
  const noSecret = await fetch(`${TEST.appUrl}/api/internal/jobs/runs`, { method: "POST" });
  assert.equal(noSecret.status, 401);
  const wrongSecret = await fetch(`${TEST.appUrl}/api/internal/jobs/runs`, { method: "POST", headers: { "x-cron-secret": "not-the-secret" } });
  assert.equal(wrongSecret.status, 401);
  await drainQueue();
});

test("a worker dies after the upload: the half-finished report is dropped and the next attempt delivers its own", async () => {
  await drainQueue();
  const customer = await queued("runs-died-reporting");
  const first = await claimRun(worker, customer.runId);
  const orphan = await uploadReport(worker, customer.runId, first.reportKey);
  assert.equal(orphan.status, 200);
  assert.equal((await runRow(customer.runId)).status, "REPORTING");
  // The bundle is stored under a file name in the report storage, as ciphertext.
  const stored = await prisma.reportBundle.findUniqueOrThrow({ where: { id: orphan.body.bundleId } });
  assert.equal(stored.storageKey, path.basename(stored.storageKey), "a file name, not a path of this machine");
  const orphanFile = path.join(TEST.reportStorageDir, stored.storageKey);
  assert.equal(fs.readFileSync(orphanFile).toString("base64"), orphan.sealed.ciphertext, "what is on disk is what the worker sealed");

  await expireLease(customer.runId);
  const second = await worker.claim();
  assert.equal(second.body.run?.id, customer.runId, "a run that was stuck in REPORTING is recovered too");
  assert.equal(await prisma.reportBundle.count({ where: { id: orphan.body.bundleId } }), 0);
  assert.equal(await prisma.deliveryCode.count({ where: { bundleId: orphan.body.bundleId } }), 0, "nothing of the dead attempt was delivered");
  assert.equal(fs.existsSync(orphanFile), false, "and its file is gone from the storage");

  const fresh = await uploadReport(worker, customer.runId, second.body.reportKey);
  assert.equal(fresh.status, 200);
  assert.notEqual(fresh.body.bundleId, orphan.body.bundleId);
  const done = await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 100 });
  assert.deepEqual(done.body, { status: "COMPLETE", chargedCents: PRICE.RECON, bundleId: fresh.body.bundleId });
});

test("a worker that is alive but shows no progress for an hour is told to stop, and the run is tried again", async () => {
  await drainQueue();
  const customer = await queued("runs-stalled");
  await claimRun(worker, customer.runId);
  await worker.events(customer.runId, [{ seq: 1, type: "thought", payload: { text: "the last sign of life" } }]);

  await runJob("runs");
  assert.equal((await runRow(customer.runId)).stopRequestedAt, null, "a run that just showed progress is not stuck");

  // An hour and a bit later: heartbeats kept the lease alive, but nothing was reported.
  const longAgo = new Date(Date.now() - HOUR - 5 * 60_000);
  await prisma.runEvent.updateMany({ where: { runId: customer.runId }, data: { createdAt: longAgo } });
  await prisma.run.update({ where: { id: customer.runId }, data: { egressAssignedAt: longAgo } });
  assert.equal((await worker.heartbeat(customer.runId, {})).status, 200);
  const job = await runJob("runs");
  assert.ok(job.body.result.stalled.includes(customer.runId));
  const beat = await worker.heartbeat(customer.runId, {});
  assert.equal(beat.body.stop.kind, "stall");

  // The worker stops: the run is not cancelled, it goes back in line for another attempt.
  const confirmed = await worker.complete(customer.runId, { status: "CANCELLED" });
  assert.deepEqual(confirmed.body, { status: "QUEUED", chargedCents: 0, bundleId: null });
  const again = await worker.claim();
  assert.equal(again.body.run?.id, customer.runId);
  assert.equal(again.body.run.attempt, 2);
  assert.equal((await worker.complete(customer.runId, { status: "FAILED" })).status, 200);
});

test("a run that passes its time limit is stopped: it may still hand in a partial report, otherwise it fails at no charge", async () => {
  await drainQueue();
  const since = Date.now();

  // One that hands in what it has.
  const finisher = await queued("runs-timeout-partial");
  const claim = await claimRun(worker, finisher.runId);
  await worker.progress(finisher.runId, { internalCostCents: 320 });
  const tooLong = new Date(Date.now() - 19 * HOUR);
  await prisma.run.update({ where: { id: finisher.runId }, data: { egressAssignedAt: tooLong } });
  let job = await runJob("runs");
  assert.ok(job.body.result.timedOut.includes(finisher.runId), "a Quick scan may take eighteen hours, not nineteen");
  assert.equal((await worker.control(finisher.runId)).body.stop.kind, "timeout");
  await uploadReport(worker, finisher.runId, claim.reportKey);
  const partial = await worker.complete(finisher.runId, { status: "PARTIAL", internalCostCents: 320 });
  assert.equal(partial.status, 200);
  assert.deepEqual([partial.body.status, partial.body.chargedCents], ["PARTIAL", 4_000]);

  // One that does not answer.
  const silent = await queued("runs-timeout-silent");
  await claimRun(worker, silent.runId);
  await worker.progress(silent.runId, { internalCostCents: 320 });
  await prisma.run.update({ where: { id: silent.runId }, data: { egressAssignedAt: tooLong } });
  job = await runJob("runs");
  assert.ok(job.body.result.timedOut.includes(silent.runId));
  await prisma.run.update({ where: { id: silent.runId }, data: { stopRequestedAt: new Date(Date.now() - 11 * 60_000) } });
  // Two jobs at the same moment: the run is ended once.
  const both = await Promise.all([runJob("runs"), runJob("runs")]);
  assert.ok(both.some((answer) => answer.status === 200));
  const run = await runRow(silent.runId);
  assert.deepEqual([run.status, run.chargedCents], ["FAILED", 0]);
  const wallet = await walletOf(silent.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [PRICE.RECON, 0]);
  assert.equal(await prisma.ledgerEntry.count({ where: { runId: silent.runId, kind: "CHARGE" } }), 0);
  const mail = await waitForMail({ to: silent.user.email, subject: `Assessment failed for ${silent.domain.hostname}`, since });
  assert.match(mail.text, /It ran past its time limit/);
  assert.equal(await prisma.notification.count({ where: { userId: silent.user.id, kind: "failed" } }), 1, "one failure, one message");
});
