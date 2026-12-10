// What a run costs, end to end: queued through the form, driven through the worker API
// and ended in every way a run can end. After each case the customer's ledger is
// checked row by row (kind, amount and the available amount after it), the hold must be
// gone, the credit lots must add up to the balance, and the books check that staff see
// on /admin/payments (walletBooks) must have nothing to say about this customer.
//
// tests/api/runs-money.test.mjs covers which completions count as clean and the race
// between heartbeats and a completion. This file is about the money that follows.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import { inbox, waitForMail } from "../support/mail.mjs";
import { assertBooks, postForm, readPage } from "../support/money.mjs";
import {
  PRICE,
  adminClient,
  cancelAsCustomer,
  claimRun,
  closeRuns,
  drainQueue,
  mustQueue,
  runCustomer,
  seededWorker,
  sleep,
  submitForHtml,
  textOf,
  uploadReport,
} from "../support/runs.mjs";

const DAY = 24 * 60 * 60 * 1000;
const worker = seededWorker();
const created = [];
let admin;

before(async () => {
  await waitForApp();
  admin = await adminClient();
});

after(async () => {
  await closeRuns(created);
  await disconnect();
});

const runRow = (id) => prisma.run.findUniqueOrThrow({ where: { id } });

/** A run of a package (a Quick scan unless told otherwise), queued from a balance of exactly its price. */
async function queued(prefix, { tier = "RECON", balanceCents = PRICE[tier] } = {}) {
  const customer = await runCustomer({ prefix, balanceCents });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id, tier });
  created.push(runId);
  return { ...customer, runId };
}

async function running(prefix, options) {
  const customer = await queued(prefix, options);
  const claim = await claimRun(worker, customer.runId);
  return { ...customer, claim };
}

/** Queued, claimed and with a sealed report uploaded: ready for any completion. */
async function sealed(prefix, options) {
  const customer = await running(prefix, options);
  const upload = await uploadReport(worker, customer.runId, customer.claim.reportKey);
  assert.equal(upload.status, 200);
  return { ...customer, upload };
}

/**
 * The customer's money after a case: the ledger row by row as [kind, amount, available
 * after], the hold fully released, the lots adding up to the balance (assertBooks), and
 * no difference for this customer in the books check on the staff page.
 */
async function settledBooks(customer, ledger, label) {
  const state = await assertBooks(customer.user.id, label);
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents, row.balanceAfterCents]), ledger, `${label}: the ledger, row by row`);
  assert.equal(state.heldCents, 0, `${label}: the hold is fully released`);
  assert.equal(state.balanceCents, ledger.at(-1)[2], `${label}: the balance is what the last row says`);
  for (const row of state.ledger.filter((entry) => entry.kind !== "TOPUP" && entry.kind !== "EXPIRY")) {
    assert.equal(row.runId, customer.runId, `${label}: the ${row.kind} row points at the run`);
  }
  const page = await readPage(admin, `/admin/payments?q=${encodeURIComponent(customer.user.email)}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /Books check These wallets add up For each of the 1 wallets of the customers you filtered on/, `${label}: the books check on the staff page`);
  return state;
}

// A Quick scan: €249.00 paid in, held, and released when the run ends.
const TOPUP = ["TOPUP", 24_900, 24_900];
const HOLD = ["HOLD", -24_900, 0];
const RELEASE = ["RELEASE", 24_900, 24_900];

// --------------------------------------------------------------- completions

test("a completed run with findings pays its package price, whatever it used; a partial run pays min(price, ceil(cost x 12.5))", async () => {
  const cases = [
    ["COMPLETE with 240 cents of cost is the €249.00 price", "COMPLETE", 240, 24_900],
    ["COMPLETE with the whole internal budget used is the price too", "COMPLETE", 1_992, 24_900],
    ["PARTIAL with 240 cents of cost is €30.00", "PARTIAL", 240, 3000],
    ["PARTIAL with 241 cents is €30.125, charged as €30.13", "PARTIAL", 241, 3013],
    ["PARTIAL with 1,992 cents is exactly the €249.00 price", "PARTIAL", 1_992, 24_900],
    ["PARTIAL with 3,000 cents would be €375.00: the price of €249.00 is the limit", "PARTIAL", 3_000, 24_900],
  ];
  for (const [label, status, cost, charge] of cases) {
    await drainQueue();
    const customer = await sealed("money-settle");
    const done = await worker.complete(customer.runId, {
      status,
      internalCostCents: cost,
      coverage: { complete: false },
      findings: [{ title: "Invoice of another account is readable", severity: "high", status: "confirmed" }],
    });
    assert.deepEqual([done.status, done.body.status, done.body.chargedCents], [200, status, charge], label);
    const run = await runRow(customer.runId);
    assert.deepEqual([run.status, run.chargedCents, run.internalCostCents], [status, charge, cost], label);
    assert.equal(run.cleanCert, status === "COMPLETE" ? false : null, label);
    await settledBooks(customer, [TOPUP, HOLD, RELEASE, ["CHARGE", -charge, 24_900 - charge]], label);
  }
});

test("a clean result under €250: the price is charged, all but €50.00 comes back at once, and the customer gets one mail about it", async () => {
  await drainQueue();
  const since = Date.now();
  const customer = await sealed("money-clean");
  const done = await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 240, coverage: { complete: true }, findings: [] });
  assert.deepEqual([done.status, done.body.chargedCents], [200, 5000]);
  const run = await runRow(customer.runId);
  assert.deepEqual([run.status, run.chargedCents, run.cleanCert], ["COMPLETE", 5000, true]);
  await settledBooks(customer, [TOPUP, HOLD, RELEASE, ["CHARGE", -24_900, 0], ["CLEAN_CREDIT", 19_900, 19_900]], "clean");
  assert.equal(await prisma.refund.count({ where: { runId: customer.runId } }), 0, "nothing waits for review");

  const mail = await waitForMail({ to: customer.user.email, subject: "Clean result: €199.00 credited back", since });
  assert.ok(
    mail.text.includes(
      `The assessment of ${customer.domain.hostname} came back clean: coverage was complete and nothing of medium severity or higher was confirmed. We kept €50.00 and credited €199.00 back to your balance.`,
    ),
    mail.text,
  );
  assert.ok(mail.text.includes(`${TEST.appUrl}/assessments/${customer.runId}`), "the mail links to the run");
  // A second completion is refused and tells nobody anything.
  assert.equal((await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 240, coverage: { complete: true }, findings: [] })).status, 409);
  await sleep(1500);
  assert.equal((await inbox({ to: customer.user.email, subject: "Clean result" })).length, 1, "one mail about the credit");
  assert.equal(await prisma.notification.count({ where: { userId: customer.user.id, kind: "clean_credit" } }), 1);
  assert.equal(await prisma.emailOutbox.count({ where: { userId: customer.user.id, kind: "clean_credit" } }), 1);

  // The charge of a completed run is its price, so a clean run that used next to nothing keeps €50.00 too.
  await drainQueue();
  const cheap = await sealed("money-clean-cheap");
  const small = await worker.complete(cheap.runId, { status: "COMPLETE", internalCostCents: 80, coverage: { complete: true }, findings: [] });
  assert.equal(small.body.chargedCents, 5000);
  await settledBooks(cheap, [TOPUP, HOLD, RELEASE, ["CHARGE", -24_900, 0], ["CLEAN_CREDIT", 19_900, 19_900]], "clean and cheap");
  assert.equal(await prisma.notification.count({ where: { userId: cheap.user.id, kind: "clean_credit" } }), 1);
});

test("a clean result with a credit above €250 waits for staff: the full charge stands, approving adds the credit once, declining moves nothing", async () => {
  // A clean Pentest: the €990.00 price is charged, we keep its €100.00 clean fee and €890.00 would come back, above €250.
  const BIG = { tier: "PENTEST" };
  const top = ["TOPUP", 99_000, 99_000];
  const settledLedger = [top, ["HOLD", -99_000, 0], ["RELEASE", 99_000, 99_000], ["CHARGE", -99_000, 0]];

  for (const decision of ["approve", "decline"]) {
    await drainQueue();
    const since = Date.now();
    const customer = await sealed(`money-review-${decision}`, BIG);
    const done = await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 3200, coverage: { complete: true }, findings: [] });
    assert.deepEqual([done.status, done.body.chargedCents], [200, 99_000], decision);
    await settledBooks(customer, settledLedger, `${decision}: before the decision`);
    const review = await prisma.refund.findFirstOrThrow({ where: { runId: customer.runId, reason: "clean_result" } });
    assert.deepEqual([review.status, review.amountCents], ["pending_review", 89_000]);

    const waiting = await waitForMail({ to: customer.user.email, subject: "Clean result credit is being checked", since });
    assert.ok(waiting.text.includes("The credit of €890.00 is above €250, so our team checks it before it is added."), waiting.text);
    assert.equal(await prisma.emailOutbox.count({ where: { userId: customer.user.id, kind: "clean_credit_review" } }), 1);
    assert.equal(await prisma.notification.count({ where: { userId: customer.user.id, kind: "clean_credit" } }), 0, "nothing is called credited yet");
    assert.match((await readPage(customer.client, "/wallet")).text, /A clean result credit of €890\.00 is being checked by our team\./);

    // Staff find it in the queue and decide.
    const queue = await readPage(admin, "/admin/payments");
    assert.match(queue.text, new RegExp(`€890\\.00 credit for ${customer.domain.hostname.replaceAll(".", "\\.")}`));
    assert.match(queue.text, new RegExp(`${customer.user.email.replaceAll(".", "\\.")} · charged €990\\.00`));
    let decided = await postForm(admin, "/admin/payments", `value="${review.id}"`, { decision, note: decision === "approve" ? "Coverage report checked" : "Coverage was not complete" });
    if (decision === "approve") {
      // €890 is above €100: the seeded admin asks, the second admin approves (S3d), and only then does the credit move.
      assert.equal(decided.location, "/admin/payments?ok=approval-requested");
      await settledBooks(customer, settledLedger, "approve: asked, not yet approved");
      const approval = await prisma.moneyApproval.findFirstOrThrow({ where: { refundId: review.id, status: "pending" } });
      const approver = new Client();
      await approver.loginAs(TEST.secondAdminEmail);
      decided = await postForm(approver, `/admin/payments?q=${encodeURIComponent(customer.user.email)}`, `data-approval-approve="${approval.id}"`, {});
    }
    assert.equal(decided.location, `/admin/payments?ok=credit-${decision === "approve" ? "approved" : "declined"}`);

    const runPage = textOf(await (await customer.client.get(`/assessments/${customer.runId}`)).text());
    if (decision === "approve") {
      const state = await settledBooks(customer, [...settledLedger, ["CLEAN_CREDIT", 89_000, 89_000]], "approved");
      assert.equal(state.ledger.at(-1).runId, customer.runId);
      assert.equal((await runRow(customer.runId)).chargedCents, 10_000, "the run now shows what we kept");
      const mail = await waitForMail({ to: customer.user.email, subject: "Clean result credit added", since });
      assert.ok(mail.text.includes("We checked the clean result of your assessment. €890.00 was credited back to your balance."), mail.text);
      assert.ok(runPage.includes("We credited €890.00 back to your balance. This run cost you €100.00."), runPage.slice(0, 2000));
      assert.match((await readPage(customer.client, "/wallet")).text, /Available now €890\.00/);
    } else {
      await settledBooks(customer, settledLedger, "declined");
      assert.equal((await runRow(customer.runId)).chargedCents, 99_000, "the full charge stands");
      const mail = await waitForMail({ to: customer.user.email, subject: "Clean result credit not applied", since });
      assert.match(mail.text, /did not apply the credit of €890\.00\. Email \S+@\S+ and we will go through it with you\./);
      assert.ok(runPage.includes("We checked this result and did not apply the credit of €890.00, so the charge of €990.00 stands."), runPage.slice(0, 2000));
      assert.match((await readPage(customer.client, "/wallet")).text, /Available now €0\.00/);
    }
    assert.equal((await readPage(admin, "/admin/payments")).html.includes(`value="${review.id}"`), false, "it left the queue");
  }
});

test("FAILED and INCONCLUSIVE cost nothing, whatever the worker spent", async () => {
  for (const status of ["FAILED", "INCONCLUSIVE"]) {
    await drainQueue();
    const customer = await running(`money-${status.toLowerCase()}`);
    await worker.progress(customer.runId, { internalCostCents: 300 });
    const done = await worker.complete(customer.runId, { status, internalCostCents: 360, error: status === "FAILED" ? "The scanner crashed" : undefined });
    assert.deepEqual([done.status, done.body.status, done.body.chargedCents], [200, status, 0], status);
    const run = await runRow(customer.runId);
    assert.deepEqual([run.status, run.chargedCents, run.cleanCert], [status, 0, null], status);
    await settledBooks(customer, [TOPUP, HOLD, RELEASE], status);
  }
});

// ---------------------------------------------------------------------- stops

test("a customer who cancels pays nothing while the run waits, and for the work done once it runs", async () => {
  await drainQueue();
  const waiting = await queued("money-cancel-queued");
  await cancelAsCustomer(waiting.client, waiting.runId);
  let run = await runRow(waiting.runId);
  assert.deepEqual([run.status, run.chargedCents], ["CANCELLED", 0]);
  await settledBooks(waiting, [TOPUP, HOLD, RELEASE], "cancelled while queued");

  await drainQueue();
  const busy = await running("money-cancel-running");
  await worker.progress(busy.runId, { internalCostCents: 200 });
  await cancelAsCustomer(busy.client, busy.runId);
  assert.equal((await runRow(busy.runId)).status, "RUNNING", "the worker is asked to stop, the run is not settled yet");
  assert.equal((await assertBooks(busy.user.id)).heldCents, 24_900, "and the hold stays until it is");
  const done = await worker.complete(busy.runId, { status: "CANCELLED", internalCostCents: 200 });
  assert.deepEqual([done.status, done.body.status, done.body.chargedCents], [200, "CANCELLED", 2500]);
  run = await runRow(busy.runId);
  assert.deepEqual([run.status, run.chargedCents], ["CANCELLED", 2500]);
  await settledBooks(busy, [TOPUP, HOLD, RELEASE, ["CHARGE", -2500, 22_400]], "cancelled while running");
});

test("a stop by staff with the charge waived costs nothing, also when the worker reports a finished run", async () => {
  await drainQueue();
  const customer = await running("money-waived");
  await worker.progress(customer.runId, { internalCostCents: 300 });
  const stop = await submitForHtml(admin, `/admin/runs/${customer.runId}`, "Stop this run", {
    reason: "money-test abuse notice MT-7",
    ticketId: "MT-7",
    waiveCharge: true,
  });
  assert.equal(new URL(stop.location, TEST.appUrl).searchParams.get("done"), "killed");
  const done = await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 400 });
  assert.deepEqual(done.body, { status: "CANCELLED", chargedCents: 0, bundleId: null });
  const run = await runRow(customer.runId);
  assert.deepEqual([run.status, run.chargedCents], ["CANCELLED", 0]);
  await settledBooks(customer, [TOPUP, HOLD, RELEASE], "waived");
});

test("a parked run that is not verified again within seven days is cancelled at €0 and its hold comes back", async () => {
  await drainQueue();
  const customer = await queued("money-parked");
  await prisma.domain.update({ where: { id: customer.domain.id }, data: { status: "REVOKED" } });
  await drainQueue({ keepRunIds: [customer.runId] });
  assert.deepEqual((await worker.claim()).body, { run: null });
  assert.equal((await runRow(customer.runId)).status, "PENDING_VERIFICATION");
  let state = await assertBooks(customer.user.id);
  assert.deepEqual([state.balanceCents, state.heldCents], [24_900, 24_900], "the hold is kept while the run is parked");

  const record = await prisma.runAuthorization.findUniqueOrThrow({ where: { runId: customer.runId } });
  await prisma.runAuthorization.update({
    where: { runId: customer.runId },
    data: { recheck: { ...record.recheck, parkedAt: new Date(Date.now() - 7 * DAY - 60_000).toISOString() } },
  });
  const job = await runJob("runs");
  assert.ok(job.body.result.cancelled.includes(customer.runId), JSON.stringify(job.body));
  const run = await runRow(customer.runId);
  assert.deepEqual([run.status, run.chargedCents], ["CANCELLED", 0]);
  state = await settledBooks(customer, [TOPUP, HOLD, RELEASE], "parked for seven days");
  assert.equal(state.lots[0].remainingCents, 24_900);
});

// ------------------------------------------------------------------ bad input

test("a cost that is negative, not a number or a string is refused and settles nothing: the hold stays until a real completion", async () => {
  await drainQueue();
  const customer = await sealed("money-badcost");
  for (const cost of [-1, -240, "240", "NaN", "12 dollars", true]) {
    const answer = await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: cost });
    assert.equal(answer.status, 400, `cost ${JSON.stringify(cost)} is refused`);
  }
  // NaN and Infinity cannot be written in JSON at all: such a body is refused as a whole.
  for (const body of ['{"status":"COMPLETE","internalCostCents":NaN}', '{"status":"COMPLETE","internalCostCents":Infinity}']) {
    const response = await fetch(`${TEST.appUrl}/api/worker/runs/${customer.runId}/complete`, {
      method: "POST",
      headers: { authorization: `Bearer ${TEST.workerToken}`, "content-type": "application/json" },
      body,
    });
    assert.ok(response.status >= 400 && response.status < 500, `${body} answered ${response.status}`);
  }
  assert.equal((await runRow(customer.runId)).status, "REPORTING", "the run is still open");
  const state = await assertBooks(customer.user.id);
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents, row.balanceAfterCents]), [TOPUP, HOLD], "nothing was settled");
  assert.deepEqual([state.balanceCents, state.heldCents], [24_900, 24_900]);

  const done = await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 240, coverage: { complete: false }, findings: [] });
  assert.deepEqual([done.status, done.body.chargedCents], [200, 24_900]);
  await settledBooks(customer, [TOPUP, HOLD, RELEASE, ["CHARGE", -24_900, 0]], "after the refusals");
});

// ------------------------------------------------------------- expiry and holds

test("credit that passes its 42 days while a run holds it is kept for that run; what the run leaves over stays valid for 7 more days (D11)", async () => {
  await drainQueue();
  const since = Date.now();
  const customer = await queued("money-held-expiry");
  // The run was queued while the credit was valid. Then its 42 days pass.
  const lot = await prisma.creditLot.findFirstOrThrow({ where: { userId: customer.user.id } });
  await prisma.creditLot.update({ where: { id: lot.id }, data: { expiresAt: new Date(Date.now() - DAY) } });

  const credits = async () => {
    for (let attempt = 0; attempt < 40; attempt++) {
      const answer = await runJob("credits");
      if (answer.status !== 409) return answer;
      await sleep(500);
    }
    throw new Error("the credits job stayed busy");
  };
  assert.equal((await credits()).status, 200);
  let state = await assertBooks(customer.user.id);
  assert.deepEqual([state.balanceCents, state.heldCents, state.kinds.includes("EXPIRY")], [24_900, 24_900, false], "held credit does not expire");
  const wallet = await readPage(customer.client, "/wallet");
  assert.match(wallet.text, /Available now €0\.00/);
  assert.match(wallet.text, /€249\.00 left from €249\.00 · test past its date since \d{2}\/\d{2}\/\d{4} kept for your active run/);

  // The run is done by a worker, ends with a partial result and is paid from that credit.
  const claim = await claimRun(worker, customer.runId);
  assert.equal((await uploadReport(worker, customer.runId, claim.reportKey)).status, 200);
  const done = await worker.complete(customer.runId, { status: "PARTIAL", internalCostCents: 240, coverage: { complete: false }, findings: [] });
  assert.deepEqual([done.status, done.body.chargedCents], [200, 3000]);
  state = await assertBooks(customer.user.id);
  assert.deepEqual([state.balanceCents, state.heldCents], [21_900, 0], "the run was paid from the credit that was kept for it");

  // What it left over came back from the hold after its date: it stays valid for 7 more days,
  // so the credits job leaves it alone and the customer is told the new date once.
  assert.equal((await credits()).status, 200);
  await credits();
  await settledBooks(customer, [TOPUP, HOLD, RELEASE, ["CHARGE", -3000, 21_900]], "right after the run");
  const kept = await prisma.creditLot.findFirstOrThrow({ where: { userId: customer.user.id, remainingCents: { gt: 0 } } });
  const daysLeft = (kept.expiresAt.getTime() - Date.now()) / DAY;
  assert.ok(daysLeft > 6.9 && daysLeft <= 7.01, `valid for seven more days, got ${daysLeft.toFixed(2)}`);
  const keptNotices = await prisma.notification.findMany({ where: { userId: customer.user.id, kind: "credit_kept" } });
  assert.equal(keptNotices.length, 1, "the new date is told once");
  assert.match(keptNotices[0].title, /^Released credit stays valid until /);
  assert.ok(keptNotices[0].body.includes("€219.00 came back from the hold"), keptNotices[0].body);
  assert.equal((await inbox({ to: customer.user.email, subject: "Credit expired" })).length, 0, "nothing expired yet");

  // Seven days later it is past that date too, and it expires like any other credit.
  await prisma.creditLot.update({ where: { id: kept.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });
  assert.equal((await credits()).status, 200);
  await credits();
  await settledBooks(customer, [TOPUP, HOLD, RELEASE, ["CHARGE", -3000, 21_900], ["EXPIRY", -21_900, 0]], "after the seven days");
  const mail = await waitForMail({ to: customer.user.email, subject: "Credit expired", since });
  assert.ok(mail.text.includes("€219.00 of unused credit passed its 42 days and was removed from your balance."), mail.text);
  assert.equal((await inbox({ to: customer.user.email, subject: "Credit expired" })).length, 1, "told once");
});
