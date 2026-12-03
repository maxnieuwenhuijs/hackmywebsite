// The Stripe webhook endpoint, with payloads this test signs itself: who gets in,
// what a valid event may and may not do, and that every outcome happens once.
// No Stripe, and no fake Stripe server either: only POST /api/webhooks/stripe.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";
import { waitForApp } from "../support/http.mjs";
import {
  SKIP_NO_WEBHOOK,
  STRIPE,
  assertBooks,
  chargeFor,
  paidSessionFor,
  pendingStripePayment,
  postStripeWebhook,
  refundFor,
  signStripePayload,
  stripeEvent,
} from "../support/money.mjs";

const skip = SKIP_NO_WEBHOOK;

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

async function pending(cents = 5000) {
  const { user } = await createCustomer({ email: uniqueEmail("money-hook") });
  const payment = await pendingStripePayment(user.id, cents);
  return { user, payment };
}

const completed = (session) => stripeEvent("checkout.session.completed", session);

/** A customer with one paid Stripe top-up, credited through the webhook itself. */
async function paid(cents = 5000) {
  const { user, payment } = await pending(cents);
  const session = paidSessionFor(payment);
  const answer = await postStripeWebhook({ event: completed(session) });
  assert.equal(answer.body.result, "credited");
  return { user, payment: await prisma.payment.findUnique({ where: { id: payment.id } }), session };
}

// ----------------------------------------------------------------- signature

test("a webhook without a valid signature is refused and changes nothing", { skip }, async () => {
  const { user, payment } = await pending();
  const event = completed(paidSessionFor(payment));
  const body = JSON.stringify(event);
  const now = Math.floor(Date.now() / 1000);

  const attempts = {
    "no signature header": { event, signature: null },
    "an empty signature header": { event, signature: "" },
    "a signature with another secret": { event, secret: "whsec_not_the_real_secret" },
    "a signature that is not hex": { event, signature: `t=${now},v1=zzzz` },
    "a header without a timestamp": { event, signature: `v1=${signStripePayload(body, STRIPE.webhookSecret, now).split("v1=")[1]}` },
    "a signature for another body": { raw: body.replace('"paid"', '"paid" '), signature: signStripePayload(body, STRIPE.webhookSecret, now) },
    "a signature older than five minutes": { event, timestamp: now - 301 },
    "a replay from yesterday": { event, timestamp: now - 86_400 },
  };
  for (const [label, attempt] of Object.entries(attempts)) {
    const answer = await postStripeWebhook(attempt);
    assert.deepEqual([answer.status, answer.body], [400, { error: "Invalid signature" }], label);
  }
  assert.equal((await prisma.payment.findUnique({ where: { id: payment.id } })).status, "PENDING");
  assert.equal((await assertBooks(user.id)).balanceCents, 0);
});

test("a signed body that is not an event is refused", { skip }, async () => {
  const answer = await postStripeWebhook({ raw: "this is not json" });
  assert.equal(answer.status, 400);
});

test("an oversized body is refused before anything is parsed", { skip }, async () => {
  const response = await fetch(`${TEST.appUrl}/api/webhooks/stripe`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=00" },
    body: "x".repeat(1_000_001),
  });
  assert.equal(response.status, 413);
});

test("GET on the webhook endpoint is not a thing", { skip }, async () => {
  const response = await fetch(`${TEST.appUrl}/api/webhooks/stripe`);
  assert.equal(response.status, 405);
});

// -------------------------------------------------------------------- credit

test("a paid session credits the account of our payment row, once", { skip }, async () => {
  const { user, payment } = await pending(20_000);
  const session = paidSessionFor(payment);
  const first = await postStripeWebhook({ event: completed(session) });
  assert.deepEqual([first.status, first.body], [200, { received: true, result: "credited", paymentId: payment.id }]);
  const second = await postStripeWebhook({ event: completed(session) });
  assert.deepEqual([second.status, second.body], [200, { received: true, result: "duplicate", paymentId: payment.id }]);
  const sameEventAgain = await postStripeWebhook({ event: completed(session), timestamp: Math.floor(Date.now() / 1000) - 60 });
  assert.equal(sameEventAgain.body.result, "duplicate");

  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 20_000);
  assert.deepEqual(state.kinds, ["TOPUP"]);
  assert.deepEqual(
    { status: state.payments[0].status, intent: state.payments[0].paymentIntentId, session: state.payments[0].raw.sessionId },
    { status: "PAID", intent: session.payment_intent, session: session.id },
  );
  assert.equal(await prisma.notification.count({ where: { userId: user.id, kind: "topup" } }), 1);
});

test("ten signed copies at the same moment credit exactly once", { skip }, async () => {
  const { user, payment } = await pending();
  const event = completed(paidSessionFor(payment));
  const answers = await Promise.all(Array.from({ length: 10 }, () => postStripeWebhook({ event })));
  assert.deepEqual([...new Set(answers.map((answer) => answer.status))], [200]);
  const results = answers.map((answer) => answer.body.result);
  assert.equal(results.filter((result) => result === "credited").length, 1, results.join(", "));
  assert.equal(results.filter((result) => result === "duplicate").length, 9, results.join(", "));
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000);
  assert.equal(state.lots.length, 1);
});

test("the account and the amount come from our payment, not from what the session claims", { skip }, async () => {
  const victim = await pending();
  const attacker = await createCustomer({ email: uniqueEmail("money-hook") });

  const otherUser = paidSessionFor(victim.payment);
  otherUser.metadata.userId = attacker.user.id;
  const first = await postStripeWebhook({ event: completed(otherUser) });
  assert.deepEqual([first.status, first.body.result, first.body.reason], [200, "rejected", "user-mismatch"]);

  const moreMoney = paidSessionFor(victim.payment);
  moreMoney.metadata.topupCents = "500000";
  const second = await postStripeWebhook({ event: completed(moreMoney) });
  assert.deepEqual([second.body.result, second.body.reason], ["rejected", "amount-mismatch"]);

  const underpaid = await postStripeWebhook({ event: completed(paidSessionFor(victim.payment, { amount_total: 100, amount_subtotal: 100 })) });
  assert.deepEqual([underpaid.body.result, underpaid.body.reason], ["rejected", "underpaid"]);

  const dollars = await postStripeWebhook({ event: completed(paidSessionFor(victim.payment, { currency: "usd" })) });
  assert.deepEqual([dollars.body.result, dollars.body.reason], ["rejected", "currency"]);

  const free = await postStripeWebhook({ event: completed(paidSessionFor(victim.payment, { payment_status: "no_payment_required" })) });
  assert.deepEqual([free.body.result, free.body.reason], ["rejected", "no-payment"]);

  const otherSession = await postStripeWebhook({ event: completed(paidSessionFor(victim.payment, { id: "cs_test_another_session" })) });
  assert.deepEqual([otherSession.body.result, otherSession.body.reason], ["rejected", "session-mismatch"]);

  assert.equal((await assertBooks(victim.user.id)).balanceCents, 0);
  assert.equal((await assertBooks(attacker.user.id)).balanceCents, 0);
  assert.equal((await prisma.payment.findUnique({ where: { id: victim.payment.id } })).status, "PENDING", "the real payment can still be paid");
  const audits = await prisma.auditLog.findMany({ where: { target: `payment:${victim.payment.id}`, action: "stripe.session.rejected" } });
  assert.deepEqual(
    audits.map((row) => row.meta.reason).sort(),
    ["amount-mismatch", "currency", "no-payment", "session-mismatch", "underpaid", "user-mismatch"],
    "every refusal is on record",
  );

  // The honest event still works afterwards.
  const honest = await postStripeWebhook({ event: completed(paidSessionFor(victim.payment)) });
  assert.equal(honest.body.result, "credited");
  assert.equal((await assertBooks(victim.user.id)).balanceCents, 5000);
});

test("sessions that are not ours are acknowledged and left alone", { skip }, async () => {
  const foreign = await postStripeWebhook({
    event: completed({ id: `cs_live_${randomUUID()}`, object: "checkout.session", payment_status: "paid", amount_total: 9900, currency: "eur", metadata: { order: "42" } }),
  });
  assert.deepEqual([foreign.status, foreign.body], [200, { received: true, result: "ignored", reason: "not-ours" }]);

  const noMetadata = await postStripeWebhook({
    event: completed({ id: `cs_live_${randomUUID()}`, object: "checkout.session", payment_status: "paid", amount_total: 9900, currency: "eur", metadata: null }),
  });
  assert.equal(noMetadata.body.reason, "not-ours");

  const sessionId = `cs_test_${randomUUID()}`;
  const unknown = await postStripeWebhook({
    event: completed({
      id: sessionId,
      object: "checkout.session",
      payment_status: "paid",
      amount_total: 5000,
      currency: "eur",
      metadata: { kind: "hmw_topup", paymentId: "payment-that-does-not-exist", userId: "nobody", topupCents: "5000" },
    }),
  });
  assert.deepEqual([unknown.status, unknown.body], [200, { received: true, result: "ignored", reason: "unknown-session" }]);
  const audit = await prisma.auditLog.findFirst({ where: { target: `stripe:${sessionId}`, action: "stripe.session.unknown" } });
  assert.ok(audit, "a session that claims to be ours but is unknown is on record");
});

test("event types we do not handle are acknowledged", { skip }, async () => {
  const answer = await postStripeWebhook({ event: stripeEvent("customer.created", { id: "cus_1", object: "customer" }) });
  assert.deepEqual([answer.status, answer.body], [200, { received: true, result: "ignored" }]);
});

// ------------------------------------------------- delayed, failed, expired

test("completed but not paid waits; the later payment credits it once", { skip }, async () => {
  const { user, payment } = await pending();
  const unpaid = paidSessionFor(payment, { payment_status: "unpaid" });
  const waiting = await postStripeWebhook({ event: completed(unpaid) });
  assert.deepEqual([waiting.status, waiting.body.result, waiting.body.reason], [200, "waiting", "unpaid"]);
  assert.equal((await assertBooks(user.id)).balanceCents, 0, "nothing is credited before the money is there");

  const succeeded = await postStripeWebhook({ event: stripeEvent("checkout.session.async_payment_succeeded", { ...unpaid, payment_status: "paid" }) });
  assert.equal(succeeded.body.result, "credited");
  const again = await postStripeWebhook({ event: completed({ ...unpaid, payment_status: "paid" }) });
  assert.equal(again.body.result, "duplicate");
  assert.equal((await assertBooks(user.id)).balanceCents, 5000);
});

test("a failed or expired checkout closes the payment and it can never be credited", { skip }, async () => {
  for (const type of ["checkout.session.async_payment_failed", "checkout.session.expired"]) {
    const { user, payment } = await pending();
    const session = paidSessionFor(payment, { payment_status: "unpaid", status: type.endsWith("expired") ? "expired" : "complete" });
    const closed = await postStripeWebhook({ event: stripeEvent(type, session) });
    assert.deepEqual([closed.status, closed.body.result], [200, "closed"], type);
    assert.equal((await postStripeWebhook({ event: stripeEvent(type, session) })).body.result, "duplicate", `${type} again`);
    const row = await prisma.payment.findUnique({ where: { id: payment.id } });
    assert.deepEqual(
      { status: row.status, reason: row.raw.reason },
      { status: "FAILED", reason: type.endsWith("expired") ? "checkout_expired" : "payment_failed" },
      type,
    );
    const late = await postStripeWebhook({ event: completed(paidSessionFor(payment)) });
    assert.equal(late.body.result, "duplicate", `${type}: a later paid event`);
    assert.equal((await assertBooks(user.id)).balanceCents, 0, type);
  }
});

test("a failed or expired event cannot undo a payment that was credited", { skip }, async () => {
  const { user, payment, session } = await paid();
  for (const type of ["checkout.session.async_payment_failed", "checkout.session.expired"]) {
    const answer = await postStripeWebhook({ event: stripeEvent(type, session) });
    assert.equal(answer.body.result, "duplicate", type);
  }
  assert.equal((await prisma.payment.findUnique({ where: { id: payment.id } })).status, "PAID");
  assert.equal((await assertBooks(user.id)).balanceCents, 5000);
});

// ------------------------------------------------------ receipts and refunds

test("a charge event adds the receipt, before or after the credit, without losing anything", { skip }, async () => {
  const { user, payment } = await pending();
  const session = paidSessionFor(payment);
  const charge = chargeFor(payment, { paymentIntentId: session.payment_intent });
  // Stripe often sends charge.succeeded first: the payment does not know its payment intent yet.
  const [noted, credited] = await Promise.all([
    postStripeWebhook({ event: stripeEvent("charge.succeeded", charge) }),
    postStripeWebhook({ event: completed(session) }),
  ]);
  assert.deepEqual([noted.status, noted.body.result], [200, "noted"]);
  assert.equal(credited.body.result, "credited");
  const row = await prisma.payment.findUnique({ where: { id: payment.id } });
  assert.deepEqual(
    { status: row.status, intent: row.paymentIntentId, receipt: row.raw.receiptUrl, session: row.raw.sessionId, charge: row.raw.chargeId },
    { status: "PAID", intent: session.payment_intent, receipt: charge.receipt_url, session: session.id, charge: charge.id },
  );
  assert.equal((await assertBooks(user.id)).balanceCents, 5000);

  const foreign = await postStripeWebhook({ event: stripeEvent("charge.succeeded", { ...charge, payment_intent: "pi_someone_else", metadata: {} }) });
  assert.equal(foreign.body.result, "ignored");
});

test("a refund made at Stripe takes the unused credit back, once per report", { skip }, async () => {
  const { user, payment } = await paid(10_000);
  const partly = chargeFor(payment, { amountRefunded: 4000 });
  const first = await postStripeWebhook({ event: stripeEvent("charge.refunded", partly) });
  assert.deepEqual([first.status, first.body.result, first.body.appliedCents, first.body.clawedBackCents], [200, "refund", 4000, 4000]);
  const repeat = await postStripeWebhook({ event: stripeEvent("charge.refunded", partly) });
  assert.deepEqual([repeat.body.appliedCents, repeat.body.clawedBackCents], [0, 0]);
  let state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 6000);
  assert.equal(state.payments[0].status, "PAID");

  const fully = await postStripeWebhook({ event: stripeEvent("charge.refunded", chargeFor(payment, { amountRefunded: 10_000 })) });
  assert.deepEqual([fully.body.appliedCents, fully.body.clawedBackCents], [6000, 6000]);
  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.equal(state.payments[0].status, "REFUNDED");
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents]), [
    ["TOPUP", 10_000],
    ["REFUND", -4000],
    ["REFUND", -6000],
  ]);
  assert.equal(await prisma.notification.count({ where: { userId: user.id, title: "Payment refunded" } }), 2);

  const foreign = await postStripeWebhook({ event: stripeEvent("charge.refunded", { ...partly, payment_intent: "pi_someone_else", metadata: {} }) });
  assert.equal(foreign.body.result, "ignored");
});

test("a refund that fails at the bank later gives the credit back, once, whichever event reports it", { skip }, async () => {
  const { user, payment } = await paid(10_000);
  // Refunded in Stripe's dashboard: €40 of unused credit goes.
  await postStripeWebhook({ event: stripeEvent("charge.refunded", chargeFor(payment, { amountRefunded: 4000 })) });
  assert.equal((await assertBooks(user.id)).balanceCents, 6000);

  const refund = refundFor(payment, { amount: 4000, failureReason: "lost_or_stolen_card" });
  const first = await postStripeWebhook({ event: stripeEvent("refund.failed", refund) });
  assert.deepEqual([first.status, first.body], [200, { received: true, result: "refund-failed", paymentId: payment.id, restoredCents: 4000 }]);
  for (const type of ["refund.failed", "refund.updated", "charge.refund.updated"]) {
    const repeat = await postStripeWebhook({ event: stripeEvent(type, refund) });
    assert.deepEqual([repeat.status, repeat.body.result, repeat.body.restoredCents], [200, "duplicate", 0], `${type} for a refund that was handled`);
  }

  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 10_000);
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents]), [
    ["TOPUP", 10_000],
    ["REFUND", -4000],
    ["ADJUSTMENT", 4000],
  ]);
  assert.deepEqual(state.refunds.map((row) => [row.status, row.amountCents]), [["failed", 4000]]);
  assert.equal(state.payments[0].status, "PAID");
  const audits = await prisma.auditLog.findMany({ where: { target: `payment:${payment.id}`, action: "payment.refund.failed" } });
  assert.deepEqual(audits.map((row) => [row.actor, row.meta.providerRefundId, row.meta.detail, row.meta.restoredCents]), [["system", refund.id, "lost_or_stolen_card", 4000]]);
  assert.equal(await prisma.notification.count({ where: { userId: user.id, kind: "refund_failed" } }), 1, "the customer is told once");
});

test("ten copies of a failed refund at the same moment give the credit back once; a cancelled refund counts as failed", { skip }, async () => {
  const { user, payment } = await paid(5000);
  await postStripeWebhook({ event: stripeEvent("charge.refunded", chargeFor(payment, { amountRefunded: 5000 })) });
  assert.equal((await prisma.payment.findUnique({ where: { id: payment.id } })).status, "REFUNDED");

  const event = stripeEvent("refund.updated", refundFor(payment, { amount: 5000, status: "canceled", failureReason: "merchant_request" }));
  const answers = await Promise.all(Array.from({ length: 10 }, () => postStripeWebhook({ event })));
  assert.deepEqual([...new Set(answers.map((answer) => answer.status))], [200]);
  const results = answers.map((answer) => answer.body.result);
  assert.equal(results.filter((result) => result === "refund-failed").length, 1, results.join(", "));
  assert.equal(results.filter((result) => result === "duplicate").length, 9, results.join(", "));

  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000);
  assert.deepEqual(state.kinds, ["TOPUP", "REFUND", "ADJUSTMENT"]);
  assert.equal(state.payments[0].status, "PAID", "the payment is no longer refunded");
  assert.equal(await prisma.notification.count({ where: { userId: user.id, kind: "refund_failed" } }), 1);
});

test("refund events that are not failures, not ours or not on record move no money", { skip }, async () => {
  const { user, payment } = await paid(5000);
  await postStripeWebhook({ event: stripeEvent("charge.refunded", chargeFor(payment, { amountRefunded: 2000 })) });

  for (const status of ["succeeded", "pending", "requires_action"]) {
    const answer = await postStripeWebhook({ event: stripeEvent("refund.updated", refundFor(payment, { amount: 2000, status })) });
    assert.deepEqual([answer.status, answer.body], [200, { received: true, result: "ignored", reason: "refund-not-failed" }], status);
  }
  const foreign = await postStripeWebhook({ event: stripeEvent("refund.failed", refundFor(payment, { amount: 2000, paymentIntentId: "pi_someone_else" })) });
  assert.deepEqual([foreign.status, foreign.body], [200, { received: true, result: "ignored" }]);
  assert.equal((await assertBooks(user.id)).balanceCents, 3000, "nothing came back so far");

  // A failed refund on our payment that we never saw as a refund: on record for staff, no money moves.
  const unseen = refundFor(payment, { amount: 1234 });
  const recorded = await postStripeWebhook({ event: stripeEvent("refund.failed", unseen) });
  assert.deepEqual([recorded.status, recorded.body], [200, { received: true, result: "refund-failed-unrecorded", paymentId: payment.id, restoredCents: 0 }]);
  assert.equal((await postStripeWebhook({ event: stripeEvent("refund.failed", unseen) })).body.result, "duplicate");

  // Our ids on a refund are only believed when they belong to the payment the refund is on.
  const victim = await paid(5000);
  const ours = await prisma.refund.findFirstOrThrow({ where: { paymentId: payment.id, status: "succeeded" } });
  const mixed = refundFor(victim.payment, { amount: 2000, metadata: { kind: "hmw_topup", paymentId: payment.id, refundId: ours.id } });
  const answer = await postStripeWebhook({ event: stripeEvent("refund.failed", mixed) });
  assert.equal(answer.body.result, "refund-failed-unrecorded", "it is not taken for the other customer's refund");
  assert.equal((await prisma.refund.findUnique({ where: { id: ours.id } })).status, "succeeded");

  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 3000);
  assert.deepEqual(
    state.refunds.map((row) => [row.status, row.amountCents, row.reason]),
    [
      ["succeeded", 2000, "Refunded at the payment provider"],
      ["failed", 1234, `Failed at the payment provider, not in our records (${unseen.id})`],
    ],
  );
  assert.equal(await prisma.notification.count({ where: { userId: user.id, kind: "refund_failed" } }), 0, "the customer is not told about a refund that moved nothing of theirs");
  assert.equal((await assertBooks(victim.user.id)).balanceCents, 5000);
});

test("a card dispute takes the credit out; a won dispute returns it; each step once", { skip }, async () => {
  const { user, payment } = await paid();
  const dispute = { id: `dp_test_${randomUUID()}`, object: "dispute", amount: 5000, currency: "eur", charge: "ch_test_1", payment_intent: payment.paymentIntentId, status: "needs_response" };
  const opened = await postStripeWebhook({ event: stripeEvent("charge.dispute.created", dispute) });
  assert.deepEqual([opened.status, opened.body.result, opened.body.changed, opened.body.cents], [200, "dispute-opened", true, 5000]);
  assert.equal((await postStripeWebhook({ event: stripeEvent("charge.dispute.created", dispute) })).body.changed, false);
  assert.equal((await assertBooks(user.id)).balanceCents, 0);

  const open = await postStripeWebhook({ event: stripeEvent("charge.dispute.closed", { ...dispute, status: "under_review" }) });
  assert.deepEqual([open.body.result, open.body.reason], ["ignored", "dispute-still-open"]);

  const won = await postStripeWebhook({ event: stripeEvent("charge.dispute.closed", { ...dispute, status: "won" }) });
  assert.deepEqual([won.body.result, won.body.changed, won.body.cents], ["dispute-won", true, 5000]);
  assert.equal((await postStripeWebhook({ event: stripeEvent("charge.dispute.closed", { ...dispute, status: "won" }) })).body.changed, false);
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000);
  assert.deepEqual(state.kinds, ["TOPUP", "REFUND", "ADJUSTMENT"]);
  assert.equal(state.payments[0].status, "PAID");
});

test("a lost dispute keeps the credit out and marks the payment refunded", { skip }, async () => {
  const { user, payment } = await paid();
  const dispute = { id: `dp_test_${randomUUID()}`, object: "dispute", amount: 5000, currency: "eur", charge: "ch_test_1", payment_intent: payment.paymentIntentId, status: "needs_response" };
  await postStripeWebhook({ event: stripeEvent("charge.dispute.created", dispute) });
  const lost = await postStripeWebhook({ event: stripeEvent("charge.dispute.closed", { ...dispute, status: "lost" }) });
  assert.deepEqual([lost.body.result, lost.body.changed], ["dispute-lost", true]);
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.equal(state.payments[0].status, "REFUNDED");
  assert.deepEqual(state.refunds.map((refund) => refund.status), ["dispute_lost"]);
});
