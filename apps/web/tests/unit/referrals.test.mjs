// The referral programme, without a database: codes, the cookie, the attribution rule, the fee
// maths (clean / normal / zero charge, 12-month window, self-referral), the payout totals and the
// CSV helpers.
//
//   node --experimental-strip-types --test tests/unit/referrals.test.mjs
//
// src/lib/referrals.ts is pure, so it is loaded here directly. The amounts of the clean fees are
// explicit here (5000, 12500, 27500 and the Elite ones) so the tests do not depend on the pricing
// constants of the day; the settlement integration at the bottom passes its clean fee explicitly.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FEE_PCT,
  PAYOUT_MIN_CENTS,
  REFERRAL_COOKIE,
  REFERRAL_COOKIE_DAYS,
  REFERRAL_MAIL_KIND,
  REFERRAL_WINDOW_MONTHS,
  addMonths,
  attributionDecision,
  csvCell,
  csvCents,
  csvText,
  feeCents,
  isPendingFee,
  linkCode,
  normalizeEmail,
  normalizeReferralCode,
  normalizeReferrerName,
  payoutPlan,
  payoutTotals,
  referralCookieOptions,
  referralFeeBaseCents,
  referralFeeForRun,
  referralLinkUrl,
  referralSlug,
  referralWindowEnd,
  referralWindowOpen,
  referrerCode,
  randomCodeSuffix,
} from "../../src/lib/referrals.ts";
import { computeSettlement } from "../../src/lib/pricing.ts";

const DAY = 24 * 60 * 60 * 1000;
const at = (iso) => new Date(iso);

// ---------------------------------------------------------------- constants and cookie

test("the programme constants are the owner's decisions", () => {
  assert.equal(REFERRAL_COOKIE, "hmw_ref");
  assert.equal(REFERRAL_COOKIE_DAYS, 90);
  assert.equal(FEE_PCT, 20);
  assert.equal(PAYOUT_MIN_CENTS, 5_000);
  assert.equal(REFERRAL_WINDOW_MONTHS, 12);
  assert.equal(REFERRAL_MAIL_KIND, "referral");
});

test("the hmw_ref cookie: 90 days, HttpOnly, SameSite=Lax, path /, Secure only in production", () => {
  const dev = referralCookieOptions(false);
  assert.equal(dev.httpOnly, true);
  assert.equal(dev.sameSite, "lax");
  assert.equal(dev.path, "/");
  assert.equal(dev.maxAge, 90 * 24 * 60 * 60, "90 days in seconds");
  assert.equal(dev.secure, false);
  assert.equal(referralCookieOptions(true).secure, true);
  assert.equal(referralCookieOptions(true).maxAge, dev.maxAge);
});

// ---------------------------------------------------------------- codes and links

test("codes and slugs are lower case, stable and safe in a URL", () => {
  assert.equal(referralSlug("Jan de Vries"), "jan-de-vries");
  assert.equal(referralSlug("  Café de l'Étoile  "), "cafe-de-l-etoile");
  assert.equal(referralSlug("!!!___!!!"), "partner");
  assert.equal(referralSlug(""), "partner");
  assert.equal(referralSlug("a".repeat(80)), "a".repeat(24), "a slug is at most 24 characters");
  assert.equal(referrerCode("Jan de Vries", "ab12"), "hmw-ref-jan-de-vries-ab12");
  assert.equal(referrerCode("Jan de Vries", "AB-1!"), "hmw-ref-jan-de-vries-ab1");
  assert.equal(linkCode("Jan de Vries", "abc123"), "jan-de-vries-abc123");
  assert.equal(linkCode("Jan de Vries", "XYZ"), "jan-de-vries-xyz", "a short suffix is kept as given");
  assert.match(referrerCode("Partner"), /^hmw-ref-partner-[a-z0-9]{4}$/);
  assert.match(linkCode("Partner"), /^partner-[a-z0-9]{6}$/);
  assert.equal(randomCodeSuffix(8).length, 8);
  assert.ok(/^[a-z0-9]{8}$/.test(randomCodeSuffix(8)));
});

test("normalizeReferralCode accepts only a plausible code", () => {
  assert.equal(normalizeReferralCode("  Jan-de-Vries-ABC123  "), "jan-de-vries-abc123");
  assert.equal(normalizeReferralCode("ab"), "ab");
  assert.equal(normalizeReferralCode("a"), null, "one character is not a code");
  assert.equal(normalizeReferralCode(""), null);
  assert.equal(normalizeReferralCode(null), null);
  assert.equal(normalizeReferralCode("../../etc/passwd"), null);
  assert.equal(normalizeReferralCode("a b"), null);
  assert.equal(normalizeReferralCode("x".repeat(65)), null);
});

test("a referral link is <base>/r/<code>", () => {
  assert.equal(referralLinkUrl("https://hackmywebsite.ai", "jan-abc123"), "https://hackmywebsite.ai/r/jan-abc123");
  assert.equal(referralLinkUrl("https://hackmywebsite.ai/", "jan-abc123"), "https://hackmywebsite.ai/r/jan-abc123");
  assert.equal(referralLinkUrl("", "jan-abc123"), "/r/jan-abc123");
});

test("e-mail and name normalisation", () => {
  assert.equal(normalizeEmail("  Jan@Example.COM "), "jan@example.com");
  assert.equal(normalizeReferrerName("  Jan   de  Vries "), "Jan de Vries");
  assert.equal(normalizeReferrerName("x".repeat(150)).length, 100);
});

// ---------------------------------------------------------------- attribution

const ACTIVE_LINK = {
  id: "link-1",
  code: "jan-abc123",
  referrerId: "ref-1",
  active: true,
  referrer: { id: "ref-1", email: "jan@partner.test", status: "ACTIVE" },
};

test("a new account with the cookie of an active link is attributed once", () => {
  const decision = attributionDecision({
    newAccount: true,
    userEmail: "Customer@Example.test",
    cookieCode: "jan-abc123",
    existingReferrerId: null,
    link: ACTIVE_LINK,
  });
  assert.deepEqual(decision, { attribute: true, reason: "attributed", referrerId: "ref-1", linkId: "link-1" });
});

test("the cookie is trimmed and compared without case", () => {
  const decision = attributionDecision({ newAccount: true, userEmail: "c@example.test", cookieCode: "  JAN-ABC123 ", link: ACTIVE_LINK });
  assert.equal(decision.attribute, true);
});

test("an existing account is never attributed, with or without a cookie", () => {
  const existing = attributionDecision({ newAccount: false, userEmail: "c@example.test", cookieCode: "jan-abc123", link: ACTIVE_LINK });
  assert.deepEqual(existing, { attribute: false, reason: "not-new-account" });
  const noCookie = attributionDecision({ newAccount: false, userEmail: "c@example.test", cookieCode: null, link: null });
  assert.equal(noCookie.reason, "not-new-account");
});

test("first touch only: an account that already has a referrer is never re-attributed", () => {
  const decision = attributionDecision({
    newAccount: true,
    userEmail: "c@example.test",
    cookieCode: "jan-abc123",
    existingReferrerId: "ref-1",
    link: ACTIVE_LINK,
  });
  assert.deepEqual(decision, { attribute: false, reason: "already-attributed" });
});

test("no cookie, an unknown code, an inactive link and an inactive referrer attribute nothing", () => {
  assert.deepEqual(attributionDecision({ newAccount: true, userEmail: "c@example.test", cookieCode: null, link: ACTIVE_LINK }), {
    attribute: false,
    reason: "no-code",
  });
  assert.equal(attributionDecision({ newAccount: true, userEmail: "c@example.test", cookieCode: "nope-nope", link: null }).reason, "unknown-link");
  assert.equal(attributionDecision({ newAccount: true, userEmail: "c@example.test", cookieCode: "jan-abc123", link: null }).reason, "unknown-link");
  assert.equal(
    attributionDecision({ newAccount: true, userEmail: "c@example.test", cookieCode: "jan-abc123", link: { ...ACTIVE_LINK, active: false } }).reason,
    "link-inactive",
  );
  assert.equal(
    attributionDecision({
      newAccount: true,
      userEmail: "c@example.test",
      cookieCode: "jan-abc123",
      link: { ...ACTIVE_LINK, referrer: { id: "ref-1", email: "jan@partner.test", status: "DISABLED" } },
    }).reason,
    "referrer-inactive",
  );
  // A link row whose code is not the cookie's code (a lookup mix-up) is not trusted.
  assert.equal(
    attributionDecision({ newAccount: true, userEmail: "c@example.test", cookieCode: "jan-abc123", link: { ...ACTIVE_LINK, code: "other-code" } }).reason,
    "unknown-link",
  );
});

test("a self-referral (the referrer's own e-mail) is refused, without case", () => {
  const decision = attributionDecision({
    newAccount: true,
    userEmail: "  JAN@Partner.TEST ",
    cookieCode: "jan-abc123",
    link: ACTIVE_LINK,
  });
  assert.deepEqual(decision, { attribute: false, reason: "self-referral" });
});

test("an account without an e-mail is not attributed", () => {
  assert.equal(attributionDecision({ newAccount: true, userEmail: "", cookieCode: "jan-abc123", link: ACTIVE_LINK }).reason, "no-user-email");
});

// ---------------------------------------------------------------- fee maths

test("feeCents is 20% of the base, rounded down to the whole cent", () => {
  assert.equal(feeCents(5_000), 1_000, "clean fee 50.00 -> 10.00");
  assert.equal(feeCents(12_500), 2_500, "clean fee 125.00 -> 25.00");
  assert.equal(feeCents(17_000), 3_400, "Elite clean fee 170.00 -> 34.00");
  assert.equal(feeCents(27_500), 5_500, "clean fee 275.00 -> 55.00");
  assert.equal(feeCents(39_000), 7_800, "Elite clean fee 390.00 -> 78.00");
  assert.equal(feeCents(99_000), 19_800, "Pentest 990.00 -> 198.00");
  assert.equal(feeCents(249_000), 49_800, "Deep 2490.00 -> 498.00");
  assert.equal(feeCents(143_600), 28_720, "Elite Pentest 1436.00 -> 287.20");
  assert.equal(feeCents(361_100), 72_220, "Elite Deep 3611.00 -> 722.20");
  assert.equal(feeCents(12_345), 2_469, "2469.0 -> 2469");
  assert.equal(feeCents(12_349), 2_469, "2469.8 rounds down");
  assert.equal(feeCents(1), 0, "half a cent floors to nothing");
  assert.equal(feeCents(4), 0);
});

test("no fee on a zero, negative or non-numeric base", () => {
  assert.equal(feeCents(0), 0);
  assert.equal(feeCents(-5_000), 0);
  assert.equal(feeCents(Number.NaN), 0);
  assert.equal(feeCents(Number.POSITIVE_INFINITY), 0);
  assert.equal(feeCents(undefined), 0);
  assert.equal(feeCents(null), 0);
});

test("the fee base: the clean fee kept on a clean run, the net charge on a normal run", () => {
  // Normal COMPLETE run: the package price is the net charge.
  assert.equal(referralFeeBaseCents({ clean: false, keepCents: 99_000, netChargeCents: 99_000 }), 99_000);
  // Clean Quick scan: the credit is applied at once, so the net charge is the clean fee kept.
  assert.equal(referralFeeBaseCents({ clean: true, keepCents: 5_000, netChargeCents: 5_000 }), 5_000);
  // Clean Pentest with the clean credit waiting for review: the full charge stands, but the fee is
  // 20% of the clean fee that is kept, NOT of the price.
  assert.equal(referralFeeBaseCents({ clean: true, keepCents: 12_500, netChargeCents: 99_000 }), 12_500);
  assert.equal(referralFeeBaseCents({ clean: true, keepCents: 27_500, netChargeCents: 249_000 }), 27_500);
  // Partial / cancelled: the metered charge. Failed / inconclusive / waived / free: zero.
  assert.equal(referralFeeBaseCents({ clean: false, keepCents: 4_000, netChargeCents: 4_000 }), 4_000);
  assert.equal(referralFeeBaseCents({ clean: false, keepCents: 0, netChargeCents: 0 }), 0);
  assert.equal(referralFeeBaseCents({ clean: false, keepCents: 0, netChargeCents: -10 }), 0);
  assert.equal(referralFeeBaseCents(null), 0);
  assert.equal(referralFeeBaseCents(undefined), 0);
  // A clean plan without keepCents never falls back to the price: no fee rather than 20% of the price.
  assert.equal(referralFeeBaseCents({ clean: true, netChargeCents: 99_000 }), 0);
});

test("a clean run integrated with computeSettlement uses the clean fee kept, not the price", () => {
  const cleanQuick = computeSettlement({ status: "COMPLETE", budgetCents: 24_900, internalCostCents: 2_000, clean: true, cleanFeeCents: 5_000 });
  assert.equal(cleanQuick.clean, true);
  assert.equal(cleanQuick.netChargeCents, 5_000, "the credit is applied at once");
  assert.equal(feeCents(referralFeeBaseCents(cleanQuick)), 1_000);

  const cleanPentest = computeSettlement({ status: "COMPLETE", budgetCents: 99_000, internalCostCents: 8_000, clean: true, cleanFeeCents: 12_500 });
  assert.ok(cleanPentest.reviewCreditCents > 0, "a clean Pentest waits for the clean-credit review");
  assert.equal(cleanPentest.netChargeCents, 99_000, "the full charge stands until the review");
  assert.equal(referralFeeBaseCents(cleanPentest), 12_500, "the fee is on the clean fee kept");
  assert.equal(feeCents(referralFeeBaseCents(cleanPentest)), 2_500);

  const normal = computeSettlement({ status: "COMPLETE", budgetCents: 99_000, internalCostCents: 8_000, clean: false, cleanFeeCents: 12_500 });
  assert.equal(referralFeeBaseCents(normal), 99_000);
  assert.equal(feeCents(referralFeeBaseCents(normal)), 19_800);

  const partial = computeSettlement({ status: "PARTIAL", budgetCents: 99_000, internalCostCents: 1_000, cleanFeeCents: 12_500 });
  assert.equal(referralFeeBaseCents(partial), 12_500, "1000 cents of work x 12.5");
  assert.equal(feeCents(referralFeeBaseCents(partial)), 2_500);

  const cancelled = computeSettlement({ status: "CANCELLED", budgetCents: 99_000, internalCostCents: 2_000, cleanFeeCents: 12_500 });
  assert.equal(referralFeeBaseCents(cancelled), 25_000, "a stopped run pays the work done: 2000 x 12.5");
  assert.equal(feeCents(referralFeeBaseCents(cancelled)), 5_000);

  const cancelledAtOnce = computeSettlement({ status: "CANCELLED", budgetCents: 99_000, internalCostCents: 0, cleanFeeCents: 12_500 });
  assert.equal(referralFeeBaseCents(cancelledAtOnce), 0, "cancelled before it started: no charge, no fee");

  const failed = computeSettlement({ status: "FAILED", budgetCents: 99_000, internalCostCents: 8_000, cleanFeeCents: 12_500 });
  assert.equal(referralFeeBaseCents(failed), 0);
  assert.equal(feeCents(referralFeeBaseCents(failed)), 0);

  const waived = computeSettlement({ status: "COMPLETE", budgetCents: 99_000, internalCostCents: 8_000, clean: false, waiveCharge: true, cleanFeeCents: 12_500 });
  assert.equal(referralFeeBaseCents(waived), 0);

  const free = computeSettlement({ status: "COMPLETE", budgetCents: 99_000, internalCostCents: 8_000, clean: false, free: true, cleanFeeCents: 12_500 });
  assert.equal(referralFeeBaseCents(free), 0);
});

// ---------------------------------------------------------------- the fee of one run

const PAID_AT = at("2026-12-14T12:00:00.000Z");
const REFERRER = "ref-1";

test("the first paid run stamps the account and earns 20% of the net charge", () => {
  const decision = referralFeeForRun({
    referrerId: REFERRER,
    referrerEmail: "jan@partner.test",
    userEmail: "customer@example.test",
    baseCents: 99_000,
    firstPaidAt: null,
    paidAt: PAID_AT,
  });
  assert.equal(decision.eligible, true);
  assert.equal(decision.reason, "eligible");
  assert.equal(decision.baseCents, 99_000);
  assert.equal(decision.feeCents, 19_800);
  assert.equal(decision.firstPaidAt.getTime(), PAID_AT.getTime(), "the first paid run is stamped");
  assert.equal(decision.windowStart.getTime(), PAID_AT.getTime());
});

test("a clean run earns 20% of the clean fee kept and still starts the window", () => {
  const decision = referralFeeForRun({
    referrerId: REFERRER,
    referrerEmail: "jan@partner.test",
    userEmail: "customer@example.test",
    baseCents: 12_500,
    firstPaidAt: null,
    paidAt: PAID_AT,
  });
  assert.equal(decision.eligible, true);
  assert.equal(decision.feeCents, 2_500);
  assert.equal(decision.baseCents, 12_500);
});

test("no fee on a zero charge and the window does not start", () => {
  for (const [name, baseCents] of [["failed", 0], ["cancelled before start", 0], ["waived", 0], ["free retest", 0], ["negative", -1]]) {
    const decision = referralFeeForRun({
      referrerId: REFERRER,
      referrerEmail: "jan@partner.test",
      userEmail: "customer@example.test",
      baseCents,
      firstPaidAt: null,
      paidAt: PAID_AT,
    });
    assert.equal(decision.eligible, false, name);
    assert.equal(decision.reason, "no-charge", name);
    assert.equal(decision.feeCents, 0, name);
    assert.equal(decision.firstPaidAt, null, `${name}: a run with no charge is not the first paid order`);
  }
});

test("no referrer or the referrer's own e-mail means no fee", () => {
  const none = referralFeeForRun({ referrerId: null, userEmail: "c@example.test", baseCents: 99_000, paidAt: PAID_AT });
  assert.deepEqual(none, { eligible: false, reason: "no-referrer", baseCents: 0, feeCents: 0, firstPaidAt: null, windowStart: null });
  const self = referralFeeForRun({
    referrerId: REFERRER,
    referrerEmail: "Jan@Partner.test",
    userEmail: " jan@partner.TEST ",
    baseCents: 99_000,
    firstPaidAt: null,
    paidAt: PAID_AT,
  });
  assert.equal(self.eligible, false);
  assert.equal(self.reason, "self-referral");
  assert.equal(self.feeCents, 0);
});

test("a base whose 20% floors to 0 earns no fee but still counts as the first paid run", () => {
  const decision = referralFeeForRun({
    referrerId: REFERRER,
    userEmail: "c@example.test",
    baseCents: 4,
    firstPaidAt: null,
    paidAt: PAID_AT,
  });
  assert.equal(decision.eligible, false);
  assert.equal(decision.reason, "zero-fee");
  assert.equal(decision.feeCents, 0);
  assert.equal(decision.firstPaidAt.getTime(), PAID_AT.getTime());
});

test("the window is 12 calendar months from the first paid run, boundary inclusive", () => {
  const firstPaidAt = at("2026-12-14T12:00:00.000Z");
  assert.equal(referralWindowEnd(firstPaidAt).toISOString(), "2027-12-14T12:00:00.000Z");
  assert.equal(referralWindowOpen(firstPaidAt, firstPaidAt), true);
  assert.equal(referralWindowOpen(firstPaidAt, at("2027-12-14T12:00:00.000Z")), true, "the boundary itself still earns a fee");
  assert.equal(referralWindowOpen(firstPaidAt, at("2027-12-14T12:00:00.001Z")), false, "one millisecond after does not");

  const inside = referralFeeForRun({
    referrerId: REFERRER,
    userEmail: "c@example.test",
    baseCents: 99_000,
    firstPaidAt,
    paidAt: at("2027-06-01T00:00:00.000Z"),
  });
  assert.equal(inside.eligible, true);
  assert.equal(inside.feeCents, 19_800);
  assert.equal(inside.firstPaidAt, null, "the stamp is not written again");
  assert.equal(inside.windowStart.getTime(), firstPaidAt.getTime());

  const boundary = referralFeeForRun({
    referrerId: REFERRER,
    userEmail: "c@example.test",
    baseCents: 99_000,
    firstPaidAt,
    paidAt: at("2027-12-14T12:00:00.000Z"),
  });
  assert.equal(boundary.eligible, true, "exactly 12 months later is still inside");

  const after = referralFeeForRun({
    referrerId: REFERRER,
    userEmail: "c@example.test",
    baseCents: 99_000,
    firstPaidAt,
    paidAt: at("2027-12-14T12:00:00.001Z"),
  });
  assert.equal(after.eligible, false);
  assert.equal(after.reason, "outside-window");
  assert.equal(after.feeCents, 0);
  assert.equal(after.firstPaidAt, null, "the first paid run stays the one it was");
});

test("the window covers the same day a year later, also across a leap year and month ends", () => {
  assert.equal(addMonths(at("2028-02-29T08:30:00.000Z"), 12).toISOString(), "2029-02-28T08:30:00.000Z", "29 Feb clamps to 28 Feb");
  assert.equal(addMonths(at("2026-01-31T00:00:00.000Z"), 12).toISOString(), "2027-01-31T00:00:00.000Z");
  assert.equal(addMonths(at("2026-03-31T00:00:00.000Z"), 12).toISOString(), "2027-03-31T00:00:00.000Z");
  const firstPaidAt = at("2028-02-29T08:30:00.000Z");
  assert.equal(referralWindowOpen(firstPaidAt, at("2029-02-28T08:30:00.000Z")), true);
  assert.equal(referralWindowOpen(firstPaidAt, at("2029-02-28T08:30:00.001Z")), false);
  assert.equal(referralWindowOpen(null, PAID_AT), false);
  assert.equal(referralWindowOpen("not a date", PAID_AT), false);
});

// ---------------------------------------------------------------- payouts

const fee = (id, feeCents, baseCents, extra = {}) => ({ id, feeCents, baseCents, status: "PENDING", payoutId: null, voidedAt: null, ...extra });

test("pending, paid and voided fees add up per referrer", () => {
  const fees = [
    fee("f1", 2_500, 12_500, { status: "PENDING" }),
    fee("f2", 19_800, 99_000, { status: "PAID", payoutId: "p1" }),
    fee("f3", 1_000, 5_000, { status: "VOID", voidedAt: at("2026-12-15T00:00:00.000Z") }),
    fee("f4", 2_000, 10_000, { status: "PENDING" }),
  ];
  const totals = payoutTotals(fees);
  assert.equal(totals.pendingCents, 4_500);
  assert.equal(totals.pendingCount, 2);
  assert.equal(totals.paidCents, 19_800);
  assert.equal(totals.paidCount, 1);
  assert.equal(totals.voidCents, 1_000);
  assert.equal(totals.voidCount, 1);
  assert.equal(totals.netRevenueCents, 12_500 + 99_000 + 10_000, "the voided fee is not revenue");
  assert.equal(totals.paidRuns, 3, "one per fee row that was not voided");
  assert.equal(totals.canPayOut, false, "4500 is below 5000");
  assert.equal(totals.shortfallCents, 500);
});

test("the payout minimum is EUR 50 of pending fees, boundary inclusive", () => {
  const below = payoutTotals([fee("f1", 2_000, 10_000), fee("f2", 2_999, 14_995)]);
  assert.equal(below.pendingCents, 4_999);
  assert.equal(below.canPayOut, false);
  assert.equal(below.shortfallCents, 1);
  assert.equal(payoutPlan([fee("f1", 2_000, 10_000), fee("f2", 2_999, 14_995)]).eligible, false);
  assert.equal(payoutPlan([fee("f1", 2_000, 10_000), fee("f2", 2_999, 14_995)]).reason, "below-minimum");

  const exact = payoutTotals([fee("f1", 2_000, 10_000), fee("f2", 3_000, 15_000)]);
  assert.equal(exact.pendingCents, 5_000);
  assert.equal(exact.canPayOut, true);
  assert.equal(exact.shortfallCents, 0);
  const plan = payoutPlan([fee("f1", 2_000, 10_000), fee("f2", 3_000, 15_000)]);
  assert.equal(plan.eligible, true);
  assert.equal(plan.reason, "ok");
  assert.equal(plan.amountCents, 5_000);
  assert.deepEqual(plan.feeIds, ["f1", "f2"]);
});

test("a payout selects only pending fees that are not already in a payout", () => {
  const fees = [
    fee("f1", 3_000, 15_000),
    fee("f2", 3_000, 15_000, { payoutId: "p-old" }),
    fee("f3", 3_000, 15_000, { status: "PAID", payoutId: "p-old" }),
    fee("f4", 3_000, 15_000, { status: "VOID", voidedAt: at("2026-12-15T00:00:00.000Z") }),
    fee("f5", 2_000, 10_000),
  ];
  const plan = payoutPlan(fees);
  assert.equal(plan.eligible, true);
  assert.equal(plan.amountCents, 5_000);
  assert.deepEqual(plan.feeIds, ["f1", "f5"]);
  const totals = payoutTotals(fees);
  assert.equal(totals.pendingCents, 5_000, "f2 is not pending: it belongs to a payout");
  assert.equal(totals.paidCents, 6_000, "f2 counts as paid (it is in a payout) and f3 as paid");
  assert.equal(totals.paidCount, 2);
  assert.equal(totals.canPayOut, true);
});

test("no pending fees means no payout", () => {
  const plan = payoutPlan([fee("f1", 3_000, 15_000, { status: "PAID", payoutId: "p1" }), fee("f2", 3_000, 15_000, { status: "VOID", voidedAt: PAID_AT })]);
  assert.equal(plan.eligible, false);
  assert.equal(plan.reason, "none");
  assert.equal(plan.amountCents, 0);
  assert.deepEqual(plan.feeIds, []);
  assert.equal(plan.shortfallCents, 5_000);
  assert.deepEqual(payoutTotals([]), {
    pendingCents: 0,
    pendingCount: 0,
    paidCents: 0,
    paidCount: 0,
    voidCents: 0,
    voidCount: 0,
    netRevenueCents: 0,
    paidRuns: 0,
    canPayOut: false,
    shortfallCents: 5_000,
  });
});

test("isPendingFee is true only for a pending fee outside any payout and not voided", () => {
  assert.equal(isPendingFee(fee("f1", 1_000, 5_000)), true);
  assert.equal(isPendingFee(fee("f1", 1_000, 5_000, { status: "paid", payoutId: "p" })), false);
  assert.equal(isPendingFee(fee("f1", 1_000, 5_000, { payoutId: "p" })), false);
  assert.equal(isPendingFee(fee("f1", 1_000, 5_000, { status: "VOID" })), false);
  assert.equal(isPendingFee(fee("f1", 1_000, 5_000, { voidedAt: PAID_AT })), false);
  assert.equal(isPendingFee(null), false);
});

// ---------------------------------------------------------------- CSV

test("CSV cells are quoted when needed and formulas are tamed", () => {
  assert.equal(csvCell("plain"), "plain");
  assert.equal(csvCell("a,b"), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell("line\nbreak"), '"line\nbreak"');
  assert.equal(csvCell("=SUM(A1)"), "'=SUM(A1)");
  assert.equal(csvCell("+1"), "'+1");
  assert.equal(csvCell("-1"), "'-1");
  assert.equal(csvCell("@cmd"), "'@cmd");
  assert.equal(csvCents(12_500), "125.00");
  assert.equal(csvCents(5), "0.05");
  assert.equal(csvCents(0), "0.00");
  assert.equal(csvText([["a", "b,c"], [1, "=x"]]), 'a,"b,c"\r\n1,\'=x\r\n');
});
