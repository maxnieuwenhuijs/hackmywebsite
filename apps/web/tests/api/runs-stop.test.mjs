// Stopping a run (contract D17, D18, D19): the customer's own cancel, the stop order a
// worker has to obey, the kill switch by run and by egress address, and holds.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import { waitForMail } from "../support/mail.mjs";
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
  await prisma.abuseFlag.updateMany({ where: { status: "open", reason: { startsWith: "runs-test" } }, data: { status: "released", clearedAt: new Date(), clearedBy: "test cleanup" } });
  await disconnect();
});

const runRow = (id) => prisma.run.findUniqueOrThrow({ where: { id } });
const walletOf = (userId) => prisma.wallet.findUniqueOrThrow({ where: { userId } });

async function queued(prefix, options = {}) {
  const customer = await runCustomer({ prefix, ...options });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  return { ...customer, runId };
}

async function running(prefix, by = worker) {
  const customer = await queued(prefix);
  const claim = await claimRun(by, customer.runId);
  return { ...customer, claim };
}

/** Post one of the staff forms on the run dossier. Returns the ?done= code. */
async function staff(runId, pick, fields) {
  const answer = await submitForHtml(admin, `/admin/runs/${runId}`, pick, fields);
  assert.equal(answer.status, 303, `the staff form answered ${answer.status}`);
  return new URL(answer.location, "http://localhost").searchParams.get("done");
}

test("a customer cancels a run that waits: it ends at once, costs nothing, and no worker ever gets it (D17)", async () => {
  await drainQueue();
  const since = Date.now();
  const customer = await queued("runs-cancel-queued");
  const stranger = await runCustomer({ prefix: "runs-cancel-stranger" });

  // Somebody else cannot cancel it: not through the page, not with a form of their own.
  assert.equal((await stranger.client.fetch(`/assessments/${customer.runId}`)).status, 404);
  const strangerRun = await mustQueue(stranger.client, { domainId: stranger.domain.id });
  created.push(strangerRun);
  const borrowed = await captureForm(stranger.client, `/assessments/${strangerRun}`, 'name="confirm"');
  const hijack = await postForm(stranger.client, borrowed, { runId: customer.runId, confirm: true });
  assert.equal(hijack.status, 303);
  assert.match(hijack.location, /\/assessments$/, "a run that is not yours does not exist for you");
  assert.equal((await runRow(customer.runId)).status, "QUEUED");

  // Without the confirmation box nothing happens.
  const unsure = await cancelAsCustomer(customer.client, customer.runId, { confirm: false });
  assert.match(unsure.location, /cancel=confirm$/);
  assert.equal((await runRow(customer.runId)).status, "QUEUED");

  const done = await cancelAsCustomer(customer.client, customer.runId);
  assert.match(done.location, /cancel=done$/);
  const run = await runRow(customer.runId);
  assert.deepEqual([run.status, run.chargedCents], ["CANCELLED", 0]);
  assert.equal(run.stopActor, `customer:${customer.user.email}`);
  assert.ok(run.stopRequestedAt && run.finishedAt);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [PRICE.RECON, 0]);
  const mail = await waitForMail({ to: customer.user.email, subject: `Assessment cancelled for ${customer.domain.hostname}`, since });
  assert.match(mail.text, /Nothing was charged and the full hold is back on your balance/);
  const page = textOf(await (await customer.client.get(`/assessments/${customer.runId}`)).text());
  assert.match(page, /The run was cancelled\. Nothing was charged and the hold is back on your balance\./);
  assert.ok(!page.includes("Cancel assessment"), "a closed run has no cancel form");

  // Again: nothing to cancel, nothing changes.
  await cancelAsCustomer(stranger.client, strangerRun);
  await drainQueue({ keepRunIds: [customer.runId] });
  assert.deepEqual((await worker.claim()).body, { run: null }, "a cancelled run is never handed out");
  assert.equal(await prisma.ledgerEntry.count({ where: { runId: customer.runId, kind: "CHARGE" } }), 0);
});

test("a customer stops a run that is being worked on: the worker gets a stop order and the work done is charged (D17, D18)", async () => {
  const since = Date.now();
  const customer = await running("runs-cancel-running");
  await worker.progress(customer.runId, { internalCostCents: 120 });
  const leaseBefore = (await runRow(customer.runId)).leaseExpiresAt;

  const page = textOf(await (await customer.client.get(`/assessments/${customer.runId}`)).text());
  assert.match(page, /The work done so far is charged \(€15\.00 at this moment\)/, "the customer is told what stopping costs before they confirm");
  const stop = await cancelAsCustomer(customer.client, customer.runId);
  assert.match(stop.location, /cancel=requested$/);

  let run = await runRow(customer.runId);
  assert.equal(run.status, "RUNNING", "the run is not over until the worker stopped or ten minutes passed");
  assert.equal(run.cancelRequested, true);
  assert.equal(run.stopReason, "[cancel] Cancelled by the customer");
  assert.equal(run.stopActor, `customer:${customer.user.email}`);
  const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.stop", target: `run:${customer.runId}` } });
  assert.equal(audit.actor, `customer:${customer.user.email}`);
  assert.equal(audit.ip, customer.client.ip);

  // The worker learns it on the next heartbeat and on the control endpoint, and loses its lease extension.
  const beat = await worker.heartbeat(customer.runId, {});
  assert.equal(beat.status, 200);
  assert.equal(beat.body.cancelRequested, true);
  assert.equal(beat.body.stop.kind, "cancel");
  const deadline = new Date(beat.body.stop.deadlineAt).getTime() - new Date(beat.body.stop.requestedAt).getTime();
  assert.equal(deadline, 10 * 60_000, "the worker has ten minutes");
  const control = await worker.control(customer.runId);
  assert.equal(control.body.cancelRequested, true);
  assert.equal(control.body.stop.kind, "cancel");
  await worker.events(customer.runId, [{ seq: 1, type: "thought", payload: { text: "wrapping up" } }]);
  assert.equal((await runRow(customer.runId)).leaseExpiresAt.getTime(), leaseBefore.getTime(), "a stop order ends the lease extensions");

  const live = await feed(customer.client, customer.runId);
  assert.equal(live.body.stopRequested, true);
  assert.match(textOf(await (await customer.client.get(`/assessments/${customer.runId}`)).text()), /A stop was requested\. The worker is told to stop and the run ends within ten minutes\./);

  // The worker confirms with its final cost: 160 cents is €20.00.
  const done = await worker.complete(customer.runId, { status: "CANCELLED", internalCostCents: 160 });
  assert.deepEqual(done.body, { status: "CANCELLED", chargedCents: 2_000, bundleId: null });
  run = await runRow(customer.runId);
  assert.deepEqual([run.status, run.chargedCents], ["CANCELLED", 2_000]);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [PRICE.RECON - 2_000, 0]);
  const mail = await waitForMail({ to: customer.user.email, subject: `Assessment cancelled for ${customer.domain.hostname}`, since });
  assert.match(mail.text, /The work done before the stop was charged: €20\.00/);

  const again = await cancelAsCustomer(customer.client, customer.runId).catch((error) => ({ location: String(error) }));
  assert.ok(!/cancel=(done|requested)$/.test(again.location || ""), "a closed run cannot be cancelled again");
  assert.equal((await walletOf(customer.user.id)).balanceCents, PRICE.RECON - 2_000, "and is not charged twice");
});

test("a worker that ignores the stop order: after ten minutes the portal ends the run itself, and it never comes back (D18)", async () => {
  const customer = await running("runs-stop-deadline");
  await worker.progress(customer.runId, { internalCostCents: 80 });
  await cancelAsCustomer(customer.client, customer.runId);

  assert.equal((await runJob("runs")).status, 200);
  assert.equal((await runRow(customer.runId)).status, "RUNNING", "inside the ten minutes the worker still has the run");

  await prisma.run.update({ where: { id: customer.runId }, data: { stopRequestedAt: new Date(Date.now() - 10 * 60_000 - 5_000) } });
  const job = await runJob("runs");
  assert.ok(job.body.result.stopped.includes(customer.runId));
  const run = await runRow(customer.runId);
  assert.deepEqual([run.status, run.chargedCents, run.attempts], ["CANCELLED", 1_000, 1], "charged for the cost that was last reported");
  assert.equal((await walletOf(customer.user.id)).heldCents, 0);

  // The worker comes back too late: every door is closed, and the run is not started again.
  assert.equal((await worker.heartbeat(customer.runId, {})).status, 409);
  assert.equal((await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 400 })).status, 409);
  assert.deepEqual((await worker.control(customer.runId)).body, { cancelRequested: true, ended: true, status: "CANCELLED" });
  await runJob("runs");
  await drainQueue({ keepRunIds: [customer.runId] });
  assert.deepEqual((await worker.claim()).body, { run: null });
  assert.equal((await runRow(customer.runId)).chargedCents, 1_000);
});

test("a stop for a run whose worker is gone ends it at once and never restarts it", async () => {
  const customer = await running("runs-stop-deadworker");
  await expireLease(customer.runId);
  const stop = await cancelAsCustomer(customer.client, customer.runId);
  assert.match(stop.location, /cancel=stopped$/, "the customer is told it is over, not that a stop is on its way");
  const run = await runRow(customer.runId);
  assert.deepEqual([run.status, run.chargedCents], ["CANCELLED", 0], "nobody is left to wait for");
  assert.equal((await walletOf(customer.user.id)).heldCents, 0);
  await drainQueue({ keepRunIds: [customer.runId] });
  assert.deepEqual((await worker.claim()).body, { run: null }, "a stopped run is never requeued");
});

test("a stop that arrives after the work was finished does not take the report away", async () => {
  const customer = await running("runs-stop-late");
  await uploadReport(worker, customer.runId, customer.claim.reportKey);
  await cancelAsCustomer(customer.client, customer.runId);
  const done = await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 200 });
  assert.equal(done.status, 200);
  assert.equal(done.body.status, "COMPLETE");
  assert.equal(done.body.chargedCents, PRICE.RECON, "a finished run costs its package price");
  assert.ok(done.body.bundleId);
});

test("the kill switch for one run: no report is accepted, the run ends cancelled, and a waived charge is €0 (D9, D18)", async () => {
  const customer = await running("runs-kill");
  await worker.progress(customer.runId, { internalCostCents: 300 });

  assert.equal(await staff(customer.runId, "Stop this run", { reason: "" }), "reason", "a kill needs a reason");
  assert.equal((await runRow(customer.runId)).stopRequestedAt, null);
  const code = await staff(customer.runId, "Stop this run", { reason: "runs-test abuse notice LW-4411", ticketId: "LW-4411", waiveCharge: true });
  assert.equal(code, "killed");
  // The customer is told: stopped for a review, no names, no reason, and no promise that somebody will get in touch.
  const review = await prisma.notification.findFirstOrThrow({ where: { userId: customer.user.id, kind: "review" } });
  assert.equal(review.title, `Your assessment of ${customer.domain.hostname} is stopped for a review`);
  assert.ok(
    review.body.startsWith("Our abuse desk has stopped this run. It ends within ten minutes and does not start again. You get a message when it has ended, with what was charged."),
    review.body,
  );
  assert.ok(!/contact you|LW-4411|abuse notice|admin@/i.test(review.body), review.body);

  let run = await runRow(customer.runId);
  assert.equal(run.stopReason, "[kill:waived] runs-test abuse notice LW-4411");
  assert.match(run.stopActor, /^admin:/);
  assert.equal((await worker.control(customer.runId)).body.stop.kind, "kill");
  const refusedUpload = await uploadReport(worker, customer.runId, customer.claim.reportKey);
  assert.equal(refusedUpload.status, 409);
  assert.equal(refusedUpload.body.error, "run_stopped");

  // Even a worker that claims it finished gets a cancelled run.
  const done = await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 400 });
  assert.deepEqual(done.body, { status: "CANCELLED", chargedCents: 0, bundleId: null });
  run = await runRow(customer.runId);
  assert.deepEqual([run.status, run.chargedCents], ["CANCELLED", 0]);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [PRICE.RECON, 0]);
  const kill = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.kill", target: `run:${customer.runId}` } });
  assert.match(kill.actor, /^admin:/);
  assert.equal(kill.meta.ticketId, "LW-4411");
  assert.equal(kill.meta.waived, true);
  const ended = await prisma.notification.findFirstOrThrow({ where: { userId: customer.user.id, kind: "cancelled" } });
  assert.ok(ended.body.includes("Nothing was charged and the full hold is back on your balance. Our team stopped this run after a review. Questions about it:"), ended.body);
  assert.ok(!/contact you/i.test(ended.body));

  // The dossier shows staff what happened and when.
  const dossier = textOf(await (await admin.get(`/admin/runs/${customer.runId}`)).text());
  assert.match(dossier, /Stop ordered/);
  assert.match(dossier, /kill, no charge/);
  assert.match(dossier, /runs-test abuse notice LW-4411/);
});

test("the kill switch for an egress address stops every run on that address and no other (D18)", async () => {
  await drainQueue();
  const onEleven = await createWorker({ egressIp: "203.0.113.11" });
  const onTwelve = await createWorker({ egressIp: "203.0.113.12" });
  extraWorkers.push(onEleven, onTwelve);
  const hit = await queued("runs-killip-hit");
  const spared = await queued("runs-killip-spared");
  const waiting = await queued("runs-killip-waiting");
  await drainQueue({ keepRunIds: [hit.runId, spared.runId, waiting.runId] });
  assert.equal((await onEleven.claim()).body.run?.id, hit.runId);
  assert.equal((await onTwelve.claim()).body.run?.id, spared.runId);
  assert.equal((await runRow(hit.runId)).egressIp, "203.0.113.11");
  await onEleven.progress(hit.runId, { internalCostCents: 100 });

  const code = await staff(hit.runId, 'name="egressIp"', { reason: "runs-test provider notice for 203.0.113.11" });
  assert.equal(code, "killed-1");

  assert.equal((await onEleven.heartbeat(hit.runId, {})).body.stop.kind, "kill");
  const other = await onTwelve.heartbeat(spared.runId, {});
  assert.equal(other.body.cancelRequested, false, "a run on another address is not touched");
  assert.equal(other.body.stop, undefined);
  assert.equal((await runRow(waiting.runId)).status, "QUEUED", "a run that waits has no address and is not touched either");
  const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.kill", target: "ip:203.0.113.11" }, orderBy: { createdAt: "desc" } });
  assert.deepEqual(audit.meta.stopped, [hit.runId]);

  // Not waived: the work that was done is charged, like any stop.
  assert.deepEqual((await onEleven.complete(hit.runId, { status: "CANCELLED" })).body, { status: "CANCELLED", chargedCents: 1_250, bundleId: null });
  assert.equal((await onTwelve.complete(spared.runId, { status: "FAILED" })).status, 200);
  await cancelAsCustomer(waiting.client, waiting.runId);
});

test("a hold keeps a run out of a worker's hands until staff decide: release puts it back, reject cancels it at €0 (D19)", async () => {
  await drainQueue();
  const held = await queued("runs-hold-held");
  const behind = await queued("runs-hold-behind");
  const rejected = await queued("runs-hold-rejected");
  await drainQueue({ keepRunIds: [held.runId, behind.runId, rejected.runId] });

  assert.equal(await staff(held.runId, 'name="scope"', { scope: "run", reason: "runs-test hold one", ticketId: "T-1" }), "held");
  assert.equal(await staff(rejected.runId, 'name="scope"', { scope: "run", reason: "runs-test hold two" }), "held");
  const flag = await prisma.abuseFlag.findFirstOrThrow({ where: { runId: held.runId, status: "open" } });
  assert.match(flag.createdBy, /^admin:/);
  assert.equal(flag.ticketId, "T-1");
  const paused = await prisma.notification.findFirstOrThrow({ where: { userId: held.user.id, kind: "review" } });
  assert.equal(paused.title, `Your assessment of ${held.domain.hostname} is paused for a review`);
  assert.ok(paused.body.includes("It keeps its place in the queue and its hold, and nothing is charged while it waits. You can cancel it at no cost."), paused.body);
  assert.ok(!/contact you|runs-test hold one|T-1\b/i.test(paused.body), paused.body);
  // The dossier says what a decision on a hold takes.
  const dossier = textOf(await (await admin.get(`/admin/runs/${held.runId}`)).text());
  assert.ok(dossier.includes("Releasing and rejecting need a written reason and a tick, and are written to the audit trail with your name."));
  assert.ok(dossier.includes("Every control needs a reason and is written to the audit trail with your name. So do releasing and rejecting a hold, under Stops and holds."));

  // The customer sees why nothing moves.
  const live = await waitFor(
    async () => {
      const answer = await feed(held.client, held.runId);
      return answer.body.queue?.state === "held" ? answer : null;
    },
    { what: "the feed to report the hold", timeoutMs: 10_000 },
  );
  assert.equal(live.body.queue.position, null);
  // The line is shared between viewers for two seconds, so the page may be a moment behind.
  await waitFor(async () => /paused for a review by our abuse desk/.test(textOf(await (await held.client.get(`/assessments/${held.runId}`)).text())), {
    what: "the run page to say the run is paused for review",
    timeoutMs: 10_000,
  });
  await waitFor(async () => (await feed(behind.client, behind.runId)).body.queue?.position === 1, { what: "the customer behind to be first in line" });

  // The worker gets the run behind the held ones, and then nothing.
  assert.equal((await worker.claim()).body.run?.id, behind.runId);
  assert.equal((await worker.complete(behind.runId, { status: "FAILED" })).status, 200);
  assert.deepEqual((await worker.claim()).body, { run: null });
  assert.equal((await runRow(held.runId)).status, "QUEUED");
  assert.equal((await walletOf(held.user.id)).heldCents, PRICE.RECON, "the price stays held, nothing is charged");

  // A decision on a hold needs a written reason and a tick, like on the Holds page of the abuse desk.
  const rejectForm = (html) => html.includes('name="flagId"') && html.includes('value="reject"');
  const releaseForm = (html) => html.includes('name="flagId"') && html.includes('value="release"');
  assert.equal(await staff(rejected.runId, rejectForm, { reason: "Not authorized by the owner", confirm: false }), "confirm", "no tick, no decision");
  assert.equal(await staff(rejected.runId, rejectForm, { reason: "too short", confirm: true }), "hold-reason", "a reason of a few letters is not one");
  assert.equal(await staff(held.runId, releaseForm, { confirm: true }), "hold-reason", "no reason, no decision");
  assert.equal(await prisma.abuseFlag.count({ where: { runId: { in: [held.runId, rejected.runId] }, status: "open" } }), 2, "both holds are still open");
  const refusedPage = textOf(await (await admin.get(`/admin/runs/${held.runId}?done=hold-reason`)).text());
  assert.ok(refusedPage.includes("Nothing was done: write a reason of at least 10 characters. It goes into the audit log."));

  // Reject: cancelled at no charge.
  assert.equal(await staff(rejected.runId, rejectForm, { reason: "The owner of the site did not order this test", confirm: true }), "rejected");
  const rejectedFlag = await prisma.abuseFlag.findFirstOrThrow({ where: { runId: rejected.runId } });
  assert.deepEqual([rejectedFlag.status, rejectedFlag.note], ["rejected", "The owner of the site did not order this test"], "the reason is kept with the hold");
  const rejectAudit = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.hold.reject", target: `run:${rejected.runId}` } });
  assert.match(rejectAudit.actor, /^admin:/);
  assert.equal(rejectAudit.meta.note, "The owner of the site did not order this test", "and in the audit row");
  const gone = await runRow(rejected.runId);
  assert.deepEqual([gone.status, gone.chargedCents], ["CANCELLED", 0]);
  assert.equal((await walletOf(rejected.user.id)).heldCents, 0);

  // Release: back in line and claimable.
  assert.equal(await staff(held.runId, releaseForm, { reason: "Authorization checked with the owner by phone", confirm: true }), "released");
  const releaseAudit = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.hold.release", target: `run:${held.runId}` } });
  assert.equal(releaseAudit.meta.note, "Authorization checked with the owner by phone");
  const closed = await prisma.abuseFlag.findUniqueOrThrow({ where: { id: flag.id } });
  assert.equal(closed.status, "released");
  assert.match(closed.clearedBy, /^admin:/);
  assert.equal((await worker.claim()).body.run?.id, held.runId);
  assert.equal((await worker.complete(held.runId, { status: "FAILED" })).status, 200);
});

test("a run that is paused for a review can still be cancelled by its customer, at no cost (R21)", async () => {
  await drainQueue();
  const held = await queued("runs-hold-cancel");
  assert.equal(await staff(held.runId, 'name="scope"', { scope: "run", reason: "runs-test hold before a cancel" }), "held");
  // What the notice promised ("You can cancel it at no cost") is what the run page offers.
  const page = await waitFor(
    async () => {
      const text = textOf(await (await held.client.get(`/assessments/${held.runId}`)).text());
      return text.includes("This run is paused for a review by our abuse desk.") ? text : null;
    },
    { what: "the run page of the held run", timeoutMs: 10_000 },
  );
  assert.ok(page.includes("This run has not started. Cancelling it costs nothing and the full hold goes back to your balance."));
  const done = await cancelAsCustomer(held.client, held.runId);
  assert.match(done.location, /cancel=done$/);
  const run = await runRow(held.runId);
  assert.deepEqual([run.status, run.chargedCents], ["CANCELLED", 0]);
  const wallet = await walletOf(held.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [PRICE.RECON, 0]);
});

test("a hold on a run that is being worked on pauses it: the worker is stopped, the run waits in the queue, and a release starts it again", async () => {
  await drainQueue();
  const customer = await running("runs-hold-running");
  await worker.progress(customer.runId, { internalCostCents: 200 });
  await uploadReport(worker, customer.runId, customer.claim.reportKey);

  assert.equal(await staff(customer.runId, 'name="scope"', { scope: "customer", reason: "runs-test pause for review" }), "held");
  let run = await runRow(customer.runId);
  assert.equal(run.stopReason, "[hold] runs-test pause for review");
  assert.equal((await worker.heartbeat(customer.runId, {})).body.stop.kind, "hold");

  // The worker confirms. The run is not cancelled: it is parked, and the interrupted attempt costs nothing.
  const parked = await worker.complete(customer.runId, { status: "CANCELLED", internalCostCents: 200 });
  assert.deepEqual(parked.body, { status: "QUEUED", chargedCents: 0, bundleId: null });
  run = await runRow(customer.runId);
  assert.deepEqual([run.status, run.workerId, run.chargedCents, run.internalCostCents, run.stopRequestedAt, run.attempts], ["QUEUED", null, 0, 0, null, 1]);
  assert.equal(await prisma.reportBundle.count({ where: { runId: customer.runId } }), 0, "the report of the interrupted attempt is dropped");
  assert.equal((await walletOf(customer.user.id)).heldCents, PRICE.RECON);
  await drainQueue({ keepRunIds: [customer.runId] });
  assert.deepEqual((await worker.claim()).body, { run: null }, "held: not handed out");

  const releaseForm = (html) => html.includes('name="flagId"') && html.includes('value="release"');
  assert.equal(await staff(customer.runId, releaseForm, { reason: "Review closed, the run may go on", confirm: true }), "released");
  const claim = await worker.claim();
  assert.equal(claim.body.run?.id, customer.runId);
  assert.equal(claim.body.run.attempt, 2);
  assert.equal(await prisma.notification.count({ where: { userId: customer.user.id, kind: "started" } }), 1, "the customer is told about the start once");
  assert.equal((await worker.complete(customer.runId, { status: "FAILED" })).status, 200);
});
