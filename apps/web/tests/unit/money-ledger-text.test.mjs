// How ledger rows and payments are worded for the customer.

import { test } from "node:test";
import assert from "node:assert/strict";
import { describeLedgerEntry, describePayment } from "../../src/app/(portal)/wallet/ledger-text.ts";

const entry = (kind, meta, amountCents = 0) => ({ kind, amountCents, meta });

test("every ledger kind has a plain sentence", () => {
  assert.equal(describeLedgerEntry(entry("TOPUP", { provider: "stripe" })), "Top-up");
  assert.equal(describeLedgerEntry(entry("TOPUP", { provider: "dev" })), "Top-up with the local dev provider");
  // The payment of one test (fixed packages) names the test.
  assert.equal(describeLedgerEntry(entry("TOPUP", { provider: "stripe", orderId: "o1", test: "Pentest of example.com" })), "Payment for Pentest of example.com");
  assert.equal(describeLedgerEntry(entry("HOLD")), "Price held for a run");
  assert.equal(describeLedgerEntry(entry("RELEASE")), "Hold released");
  assert.equal(
    describeLedgerEntry(entry("RELEASE", { status: "FAILED", graceCents: 123_450, graceUntil: "2026-12-09T12:00:00.000Z" })),
    "Hold released: €1,234.50 of it stays valid until 09/12/2026",
    "credit that came back at the end of its 42 days, with its new date",
  );
  assert.equal(describeLedgerEntry(entry("RELEASE", { graceCents: 0, graceUntil: "2026-12-09T12:00:00.000Z" })), "Hold released");
  assert.equal(describeLedgerEntry(entry("RELEASE", { graceCents: 2000, graceUntil: "not a date" })), "Hold released");
  assert.equal(describeLedgerEntry(entry("CHARGE", { status: "COMPLETE" })), "Charged for the run");
  assert.equal(describeLedgerEntry(entry("CHARGE", { status: "CANCELLED" })), "Charged for the work done before the run was stopped");
  assert.equal(describeLedgerEntry(entry("CLEAN_CREDIT")), "Clean result: charge credited back");
  assert.equal(describeLedgerEntry(entry("EXPIRY")), "Unused credit expired after 42 days");
});

test("in another language the hooks give the words, the name of a test included", () => {
  const i18n = { t: (key, values) => `${key}: ${values?.test ?? ""}`, test: (stored) => stored.replace("Deep test of", "Deep-test van") };
  assert.equal(describeLedgerEntry(entry("TOPUP", { test: "Deep test of example.com" }), i18n), "paymentFor: Deep-test van example.com");
});

test("refunds and adjustments say where they came from", () => {
  assert.equal(describeLedgerEntry(entry("REFUND", {})), "Refunded to your card");
  assert.equal(describeLedgerEntry(entry("REFUND", { provider: "stripe" })), "Refunded to your card");
  assert.equal(describeLedgerEntry(entry("REFUND", { provider: "dev" })), "Unused credit removed", "no card, no card refund");
  assert.equal(describeLedgerEntry(entry("REFUND", { source: "provider" })), "Refunded to your card by the payment provider");
  assert.equal(describeLedgerEntry(entry("REFUND", { source: "dispute" })), "Taken out for a card dispute");
  assert.equal(describeLedgerEntry(entry("ADJUSTMENT", { reason: "refund_failed" })), "Refund could not be sent: credit returned");
  assert.equal(describeLedgerEntry(entry("ADJUSTMENT", { reason: "dispute_won" })), "Card dispute closed in your favour: credit returned");
  assert.equal(describeLedgerEntry(entry("ADJUSTMENT", { reason: "Goodwill for a delayed run" })), "Adjustment by support: Goodwill for a delayed run");
  assert.equal(describeLedgerEntry(entry("ADJUSTMENT", null)), "Adjustment by support");
});

test("broken or unknown rows still read as something", () => {
  assert.equal(describeLedgerEntry(entry("SOMETHING_NEW", "not an object")), "something new");
  assert.equal(describeLedgerEntry({ kind: "TOPUP", amountCents: 1 }), "Top-up");
  assert.equal(describeLedgerEntry(entry("CHARGE", [1, 2, 3])), "Charged for the run");
});

test("no wording leaks internal cost or the markup", () => {
  const all = ["TOPUP", "HOLD", "RELEASE", "CHARGE", "CLEAN_CREDIT", "EXPIRY", "REFUND", "ADJUSTMENT"].map((kind) =>
    describeLedgerEntry(entry(kind, { internalCostCents: 240, source: "worker", status: "COMPLETE" })),
  );
  assert.doesNotMatch(all.join(" "), /240|12\.5|internal|markup|cost/i);
});

test("a payment's state in plain words", () => {
  const payment = (status, raw = {}) => ({ status, amountCents: 5000, raw });
  assert.deepEqual(describePayment(payment("PAID")), { label: "Paid", tone: "green" });
  assert.deepEqual(describePayment(payment("PAID"), 2000), { label: "Paid, partly refunded", tone: "green" });
  assert.deepEqual(describePayment(payment("REFUNDED"), 5000), { label: "Refunded", tone: "slate" });
  assert.deepEqual(describePayment(payment("PENDING", { checkoutUrl: "http://x" })), { label: "Not paid yet", tone: "amber" });
  assert.deepEqual(describePayment(payment("FAILED", { reason: "cancelled_by_customer" })), { label: "Cancelled", tone: "slate" });
  assert.deepEqual(describePayment(payment("FAILED", { reason: "checkout_expired" })), { label: "Expired, not paid", tone: "slate" });
  assert.deepEqual(describePayment(payment("FAILED", { reason: "payment_failed" })), { label: "Not completed", tone: "red" });
  assert.deepEqual(describePayment(payment("FAILED", null)), { label: "Not completed", tone: "red" });
});
