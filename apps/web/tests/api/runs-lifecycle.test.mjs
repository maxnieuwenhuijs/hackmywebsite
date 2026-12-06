// A run from queue to settlement, with the test playing the worker through the real
// worker API: claim, heartbeat, events, progress, upload, complete.
// Contract D9 (charge), D15 (progress and briefings), D16 (notifications and mail).

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { waitForApp } from "../support/http.mjs";
import { waitForMail } from "../support/mail.mjs";
import { PRICE, claimRun, closeRuns, drainQueue, feed, mustQueue, runCustomer, seededWorker, uploadReport, waitFor } from "../support/runs.mjs";

const worker = seededWorker();
const created = [];

before(async () => {
  await waitForApp();
  await drainQueue();
});

after(async () => {
  await closeRuns(created);
  await disconnect();
});

/** A customer with a queued run that the seeded worker has claimed. */
async function startedRun({ prefix, tier = "RECON" }) {
  const customer = await runCustomer({ prefix, balanceCents: PRICE[tier] });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id, tier });
  created.push(runId);
  const claim = await claimRun(worker, runId);
  return { ...customer, runId, claim };
}

const wallet = (userId) => prisma.wallet.findUniqueOrThrow({ where: { userId } });
const runRow = (id) => prisma.run.findUniqueOrThrow({ where: { id } });

test("a €990 Pentest run: queued, claimed, two briefings at 33% and 66%, sealed, charged its price", async () => {
  const since = Date.now();
  const customer = await runCustomer({ prefix: "runs-happy", balanceCents: PRICE.PENTEST });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id, tier: "PENTEST" });
  created.push(runId);

  // Queued: the budget is held and the customer is told where they stand.
  let run = await runRow(runId);
  assert.equal(run.status, "QUEUED");
  assert.deepEqual(run.briefingPlan, { thresholds: [33, 66], version: 1 });
  assert.equal((await wallet(customer.user.id)).heldCents, 99_000);
  const queuedNote = await prisma.notification.findFirstOrThrow({ where: { userId: customer.user.id, kind: "queued" } });
  assert.equal(queuedNote.title, "Assessment queued");
  assert.match(queuedNote.body, /Position \d+ of \d+ in the queue\. Estimated start: /, "the queued notification carries position and estimate (D14)");
  const queuedMail = await waitForMail({ to: customer.user.email, subject: "Assessment queued", since });
  assert.match(queuedMail.text, /Position \d+ of \d+ in the queue\. Estimated start: /, "and so does the mail (D16)");

  // Claimed: everything a worker needs, nothing it does not.
  const claim = await claimRun(worker, runId);
  assert.equal(claim.run.status, "RUNNING");
  assert.equal(claim.run.attempt, 1);
  assert.equal(claim.run.tier, "PENTEST");
  assert.equal(claim.run.aggressive, false);
  assert.equal(claim.run.customerBudgetCents, 99_000);
  assert.equal(claim.run.internalCapCents, 7_920);
  assert.deepEqual(claim.run.briefingPlan, { thresholds: [33, 66], version: 1 });
  assert.deepEqual(claim.reportKey, { keyId: customer.key.keyId, publicKeySpki: customer.key.publicKeySpki });
  assert.equal(claim.domain.hostname, customer.domain.hostname);
  assert.equal(claim.egress.ip, "203.0.113.10");
  assert.equal(claim.egress.range, "203.0.113.0/28");
  assert.equal(claim.nextEventSeq, 1);
  assert.equal(claim.authorization.aggressive, false);
  const leaseMs = new Date(claim.leaseExpiresAt).getTime() - Date.now();
  assert.ok(leaseMs > 9 * 60_000 && leaseMs <= 10 * 60_000, `the lease is ten minutes (got ${Math.round(leaseMs / 1000)} s)`);
  assert.ok(!JSON.stringify(claim).includes(customer.user.email), "the worker is not given the customer's email");
  const started = await waitForMail({ to: customer.user.email, subject: "Your assessment started", since });
  assert.match(started.text, /progress update at 33% and 66% of the budget/);

  // Heartbeat: the real end of the lease, and no stop order.
  const beat = await worker.heartbeat(runId, { version: "runs-test-1", egressIp: "203.0.113.10" });
  assert.equal(beat.status, 200);
  assert.equal(beat.body.status, "RUNNING");
  assert.equal(beat.body.cancelRequested, false);
  assert.equal(beat.body.stop, undefined);
  assert.equal(beat.body.budgetExhausted, false);
  assert.ok(new Date(beat.body.leaseExpiresAt).getTime() - Date.now() > 9 * 60_000, "leaseExpiresAt is the new end of the lease, not now");
  assert.deepEqual((await worker.control(runId)).body, { cancelRequested: false });

  // Notes: stored once per (run, seq), shown to the owner in order.
  const notes = [1, 2, 3].map((seq) => ({ seq, type: "thought", payload: { agent: "mapper", text: `Note ${seq} of the happy run.` } }));
  assert.deepEqual((await worker.events(runId, notes)).body, { accepted: 3 });
  assert.deepEqual((await worker.events(runId, notes)).body, { accepted: 0, duplicates: 3 }, "the same batch again stores nothing");
  let live = await feed(customer.client, runId);
  assert.deepEqual(live.body.events.map((event) => event.text), notes.map((note) => note.payload.text));
  assert.equal(live.body.total, 3);
  assert.equal((await feed(customer.client, runId, 2)).body.events.length, 1, "?after=2 returns only what is newer");

  // Progress: 2,613 cents of internal cost is €326.63, just under 33% of €990.
  const under = await worker.progress(runId, {
    internalCostCents: 2_613,
    findings: [{ title: "Reset reveals accounts", severity: "medium", status: "confirmed", endpoint: "/reset", evidence: "RAW-EVIDENCE-MUST-NOT-BE-STORED" }],
    coverage: { routesProbed: 12 },
  });
  assert.equal(under.status, 200);
  assert.equal(under.body.spentCents, 32_663);
  assert.deepEqual(under.body.briefingsCreated, []);
  live = await feed(customer.client, runId);
  assert.equal(live.body.chargedCents, 32_663, "the owner sees the spend while the run is working");
  assert.equal(live.body.findingsCount, 1);
  run = await runRow(runId);
  assert.deepEqual(run.findings, [{ title: "Reset reveals accounts", severity: "medium", status: "confirmed", endpoint: "/reset" }]);
  assert.ok(!JSON.stringify(run).includes("RAW-EVIDENCE"), "evidence a worker sends along is not stored");

  // 2,614 cents passes 33%: briefing 1, once.
  const first = await worker.progress(runId, { internalCostCents: 2_614, summary: "One finding so far. The reset flow leaks which accounts exist." });
  assert.deepEqual(first.body.briefingsCreated, [1]);
  assert.equal(first.body.briefingsSent, 1);
  assert.deepEqual((await worker.progress(runId, { internalCostCents: 2_614 })).body.briefingsCreated, [], "the same report again creates nothing (D15)");

  // Five reports at the same moment pass 66%: briefing 2 is created exactly once.
  const burst = await Promise.all([1, 2, 3, 4, 5].map(() => worker.progress(runId, { internalCostCents: 5_228 })));
  assert.deepEqual(burst.map((answer) => answer.status), [200, 200, 200, 200, 200]);
  assert.equal(burst.flatMap((answer) => answer.body.briefingsCreated).length, 1, "one of the five created it");
  const briefings = await prisma.runBriefing.findMany({ where: { runId }, orderBy: { seq: "asc" } });
  assert.deepEqual(briefings.map((briefing) => [briefing.seq, briefing.thresholdPct, briefing.status]), [[1, 33, "SENT"], [2, 66, "SENT"]]);
  assert.equal(briefings[0].summary, "One finding so far. The reset flow leaks which accounts exist.");
  assert.deepEqual(briefings[0].findings, [{ title: "Reset reveals accounts", severity: "medium" }]);
  assert.equal((await runRow(runId)).briefingsSent, 2);
  const briefingNotes = await prisma.notification.findMany({ where: { userId: customer.user.id, kind: "briefing" }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(briefingNotes.map((note) => note.title), [`Progress update 1 ready for ${customer.domain.hostname}`, `Progress update 2 ready for ${customer.domain.hostname}`]);
  await waitForMail({ to: customer.user.email, subject: `Progress update 2 ready for ${customer.domain.hostname}`, since });

  // A late, lower report cannot turn the meter back.
  assert.equal((await worker.progress(runId, { internalCostCents: 100 })).body.spentCents, 65_350);

  // No sealed report, no completed run (D8).
  const early = await worker.complete(runId, { status: "COMPLETE", internalCostCents: 1_200 });
  assert.equal(early.status, 409);
  assert.equal(early.body.error, "bundle_required");
  assert.equal((await runRow(runId)).status, "RUNNING");

  // Upload: ciphertext only, and the run is REPORTING.
  const upload = await uploadReport(worker, runId, claim.reportKey);
  assert.equal(upload.status, 200);
  assert.match(upload.body.bundleId, /^report_/);
  assert.equal((await runRow(runId)).status, "REPORTING");
  assert.deepEqual((await worker.upload(runId, upload.sealed)).body, upload.body, "the same bundle again answers the same");
  assert.equal((await feed(customer.client, runId)).body.status, "REPORTING");

  // Complete: a completed Pentest is charged its price, €990.00, whatever it used. The chargedCents the worker sends is ignored (D9).
  const done = await worker.complete(runId, { status: "COMPLETE", internalCostCents: 6_000, chargedCents: 1, coverage: { complete: true } });
  assert.deepEqual(done, { status: 200, body: { status: "COMPLETE", chargedCents: 99_000, bundleId: upload.body.bundleId } });
  run = await runRow(runId);
  assert.deepEqual([run.status, run.chargedCents, run.internalCostCents, run.leaseExpiresAt], ["COMPLETE", 99_000, 6_000, null]);
  assert.ok(run.finishedAt);
  const after = await wallet(customer.user.id);
  assert.deepEqual([after.balanceCents, after.heldCents], [0, 0], "the hold is released and the price left the balance");
  const charges = await prisma.ledgerEntry.findMany({ where: { runId, kind: "CHARGE" } });
  assert.deepEqual(charges.map((entry) => entry.amountCents), [-99_000]);
  // The customer hears it once: one notice in the portal and the one mail with the delivery code.
  await waitForMail({ to: customer.user.email, subject: `Sealed report ready for ${customer.domain.hostname}`, since });
  const ready = await prisma.notification.findMany({ where: { userId: customer.user.id, kind: { in: ["complete", "report_ready"] } } });
  assert.deepEqual(ready.map((notice) => [notice.kind, notice.title, notice.href]), [["report_ready", `Sealed report ready for ${customer.domain.hostname}`, `/assessments/${runId}`]]);

  // The run is closed: the worker can do nothing more with it, and nothing is charged twice.
  assert.equal((await worker.complete(runId, { status: "COMPLETE", internalCostCents: 1_600 })).status, 409);
  assert.equal((await worker.heartbeat(runId, {})).status, 409);
  assert.equal((await worker.events(runId, [{ seq: 99, type: "thought", payload: { text: "too late" } }])).status, 409);
  assert.equal((await worker.progress(runId, { internalCostCents: 1_600 })).status, 409);
  assert.deepEqual((await worker.control(runId)).body, { cancelRequested: true, ended: true, status: "COMPLETE" });
  assert.equal((await runRow(runId)).chargedCents, 99_000);
  assert.equal((await wallet(customer.user.id)).balanceCents, 0);
  assert.equal(await prisma.ledgerEntry.count({ where: { runId, kind: "CHARGE" } }), 1);
  await drainQueue();
  assert.deepEqual((await worker.claim()).body, { run: null }, "an empty queue answers exactly { run: null }");
});

test("the charge never passes the cap, whatever cost the worker reports", async () => {
  const { user, runId, claim } = await startedRun({ prefix: "runs-cap" });
  const over = await worker.progress(runId, { internalCostCents: 50_000 });
  assert.equal(over.body.spentCents, PRICE.RECON);
  assert.equal(over.body.spentPct, 100);
  assert.equal(over.body.budgetExhausted, true, "the worker is told to wrap up");
  assert.equal((await worker.heartbeat(runId, {})).body.budgetExhausted, true);
  await uploadReport(worker, runId, claim.reportKey);
  const done = await worker.complete(runId, { status: "COMPLETE", internalCostCents: 9_999_999, chargedCents: 99_999_999 });
  assert.deepEqual(done.body.chargedCents, PRICE.RECON);
  const after = await wallet(user.id);
  assert.deepEqual([after.balanceCents, after.heldCents], [0, 0]);
});

test("a failed run costs nothing and the customer is told, in the portal and by mail", async () => {
  const since = Date.now();
  const { user, domain, runId } = await startedRun({ prefix: "runs-failed" });
  await worker.progress(runId, { internalCostCents: 300 });
  const done = await worker.complete(runId, { status: "FAILED", internalCostCents: 300, chargedCents: 3_750, error: "scanner crashed" });
  assert.deepEqual(done, { status: 200, body: { status: "FAILED", chargedCents: 0, bundleId: null } });
  const run = await runRow(runId);
  assert.deepEqual([run.status, run.chargedCents, run.error], ["FAILED", 0, "scanner crashed"]);
  const after = await wallet(user.id);
  assert.deepEqual([after.balanceCents, after.heldCents], [PRICE.RECON, 0], "the full hold is back");
  assert.equal(await prisma.ledgerEntry.count({ where: { runId, kind: "CHARGE" } }), 0);
  const note = await prisma.notification.findFirstOrThrow({ where: { userId: user.id, kind: "failed" } });
  assert.equal(note.title, `Assessment failed for ${domain.hostname}`);
  assert.match(note.body, /Nothing was charged/);
  assert.ok(!note.body.includes("scanner crashed"), "the technical reason is for staff");
  // Credit that comes back from a hold may be valid only a few more days: the notice names no date and points at the wallet.
  assert.ok(note.body.includes("Nothing was charged and the full hold is back on your balance."), note.body);
  assert.ok(note.body.endsWith("Your wallet shows how long that credit stays valid."), note.body);
  assert.ok(!/stays on your (account|balance)|42 days/.test(note.body), "no promise about how long the credit lasts");
  await waitForMail({ to: user.email, subject: `Assessment failed for ${domain.hostname}`, since });
});

test("INCONCLUSIVE costs nothing and is told as what it is, PARTIAL with a sealed report is metered", async () => {
  const sinceInconclusive = Date.now();
  const inconclusive = await startedRun({ prefix: "runs-inconclusive" });
  await worker.progress(inconclusive.runId, { internalCostCents: 200 });
  assert.deepEqual((await worker.complete(inconclusive.runId, { status: "INCONCLUSIVE", internalCostCents: 200 })).body, {
    status: "INCONCLUSIVE",
    chargedCents: 0,
    bundleId: null,
  });
  assert.equal((await wallet(inconclusive.user.id)).balanceCents, PRICE.RECON);
  // Not "Assessment failed": the customer reads what happened and what to do next.
  const told = await prisma.notification.findMany({ where: { userId: inconclusive.user.id, kind: { in: ["failed", "inconclusive"] } } });
  assert.deepEqual(told.map((notice) => [notice.kind, notice.title]), [["inconclusive", `Assessment inconclusive for ${inconclusive.domain.hostname}`]]);
  assert.match(told[0].body, /ended without a usable result, so there is no report\. Nothing was charged and the full hold is back on your balance\./);
  assert.match(told[0].body, /You can queue a new assessment from the portal\. If your site was down or blocked our scanner, wait until it is reachable again first\./);
  assert.ok(told[0].body.endsWith("Your wallet shows how long that credit stays valid."), told[0].body);
  assert.ok(!/failed/i.test(`${told[0].title} ${told[0].body}`), "an inconclusive run is not called failed");
  const inconclusiveMail = await waitForMail({ to: inconclusive.user.email, subject: `Assessment inconclusive for ${inconclusive.domain.hostname}`, since: sinceInconclusive });
  assert.match(inconclusiveMail.text, /Nothing was charged/);
  const runPage = await (await inconclusive.client.get(`/assessments/${inconclusive.runId}`)).text();
  assert.ok(runPage.includes("The run ended without a usable result."));

  const partial = await startedRun({ prefix: "runs-partial" });
  assert.equal((await worker.complete(partial.runId, { status: "PARTIAL", internalCostCents: 100 })).status, 409, "PARTIAL needs a bundle too");
  const upload = await uploadReport(worker, partial.runId, partial.claim.reportKey);
  assert.deepEqual((await worker.complete(partial.runId, { status: "PARTIAL", internalCostCents: 100 })).body, {
    status: "PARTIAL",
    chargedCents: 1_250,
    bundleId: upload.body.bundleId,
  });
  const after = await wallet(partial.user.id);
  assert.deepEqual([after.balanceCents, after.heldCents], [PRICE.RECON - 1_250, 0]);
});

test("a worker that gives up without a stop order has failed the run: the customer does not pay", async () => {
  const { user, runId } = await startedRun({ prefix: "runs-giveup" });
  await worker.progress(runId, { internalCostCents: 320 });
  const done = await worker.complete(runId, { status: "CANCELLED", internalCostCents: 320 });
  assert.deepEqual(done.body, { status: "FAILED", chargedCents: 0, bundleId: null });
  assert.equal((await wallet(user.id)).balanceCents, PRICE.RECON);
});

test("a completion the portal cannot read changes nothing", async () => {
  const { user, runId } = await startedRun({ prefix: "runs-badcomplete" });
  for (const body of [
    { status: "DONE" },
    { status: "" },
    {},
    { status: "FAILED", internalCostCents: "300" },
    { status: "FAILED", internalCostCents: -1 },
    { status: "FAILED", internalCostCents: 1.5 },
    { status: "FAILED", internalCostCents: 9_999_999_999 },
    [],
    "COMPLETE",
  ]) {
    const answer = await worker.complete(runId, body);
    assert.equal(answer.status, 400, `completion ${JSON.stringify(body)}`);
  }
  assert.equal((await runRow(runId)).status, "RUNNING");
  assert.equal((await wallet(user.id)).heldCents, PRICE.RECON);
  assert.equal((await worker.complete(runId, { status: "FAILED" })).status, 200);
});
