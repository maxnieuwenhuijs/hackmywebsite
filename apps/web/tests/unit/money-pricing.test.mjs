// The money rules, without a database: what a run costs, what a clean result gives
// back, which credit is used first, what expires and which amounts are accepted.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CLEAN_FEE_CENTS,
  CLEAN_REVIEW_THRESHOLD_CENTS,
  ELITE_CLEAN_FEE_CENTS,
  HOLD_RELEASE_GRACE_DAYS,
  availableCents,
  budgetProblem,
  cleanFeeCents,
  computeSettlement,
  creditExpiryDate,
  dueLotReminders,
  formatSignedEur,
  formatEur,
  internalCapCents,
  isCleanResult,
  parseTopupAmount,
  planHoldRelease,
  planLotConsumption,
  planLotExpiry,
  sortLotsFifo,
} from "../../src/lib/pricing.ts";
import { PACKAGES, priceForTier } from "../../src/lib/packages.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-02T12:00:00Z");
const inDays = (days) => new Date(NOW.getTime() + days * DAY);
const lot = (id, remainingCents, expiresInDays, createdDaysAgo = 42 - expiresInDays) => ({
  id,
  remainingCents,
  expiresAt: inDays(expiresInDays),
  createdAt: inDays(-createdDaysAgo),
});

// ---------------------------------------------------------------- formatting

test("formatEur writes the sign before the euro sign", () => {
  assert.equal(formatEur(5000), "€50.00");
  assert.equal(formatEur(-5000), "-€50.00");
  assert.equal(formatEur(0), "€0.00");
  assert.equal(formatEur(-1), "-€0.01");
  assert.equal(formatEur(Number.NaN), "€0.00");
  assert.equal(formatEur(-0.4), "€0.00", "less than half a cent is not a negative amount");
});

test("formatEur groups thousands", () => {
  assert.equal(formatEur(99_999), "€999.99");
  assert.equal(formatEur(100_000), "€1,000.00");
  assert.equal(formatEur(250_000), "€2,500.00");
  assert.equal(formatEur(-1_000_000), "-€10,000.00");
  assert.equal(formatEur(6_422_768), "€64,227.68");
  assert.equal(formatEur(123_456_789_012), "€1,234,567,890.12");
});

test("formatSignedEur marks credits with a plus", () => {
  assert.equal(formatSignedEur(5000), "+€50.00");
  assert.equal(formatSignedEur(-3000), "-€30.00");
  assert.equal(formatSignedEur(0), "€0.00");
  assert.equal(formatSignedEur(100_000), "+€1,000.00");
  assert.equal(formatSignedEur(-1_000_000), "-€10,000.00");
});

test("availableCents is balance minus held and never negative", () => {
  assert.equal(availableCents({ balanceCents: 5000, heldCents: 2000 }), 3000);
  assert.equal(availableCents({ balanceCents: 1000, heldCents: 2000 }), 0);
  assert.equal(availableCents(null), 0);
});

// ------------------------------------------------------------------- budgets

test("a run budget is €50 to €10,000 in whole cents", () => {
  assert.equal(budgetProblem(5000), null);
  assert.equal(budgetProblem(1_000_000), null);
  assert.equal(budgetProblem(4999), "below-minimum");
  assert.equal(budgetProblem(1_000_001), "above-maximum");
  assert.equal(budgetProblem(5000.5), "invalid");
  assert.equal(budgetProblem(Number.NaN), "invalid");
  assert.equal(budgetProblem(Number.POSITIVE_INFINITY), "invalid");
  assert.equal(budgetProblem("5000"), "invalid");
});

test("the internal cap never lets the charge exceed the budget", () => {
  assert.equal(internalCapCents(5000), 400);
  assert.equal(internalCapCents(5001), 400);
  assert.throws(() => internalCapCents(4999), /budget outside allowed range/);
  assert.throws(() => internalCapCents(1_000_001), /budget outside allowed range/);
  for (const budget of [5000, 5001, 5012, 20_000, 33_333, 1_000_000]) {
    const settled = computeSettlement({ status: "COMPLETE", budgetCents: budget, internalCostCents: internalCapCents(budget) });
    assert.ok(settled.grossChargeCents <= budget, `budget ${budget}`);
  }
});

// ------------------------------------------------------------------- top-ups

test("top-up amounts: presets in cents, the free field in euros", () => {
  assert.deepEqual(parseTopupAmount({ amountCents: "5000" }), { ok: true, cents: 5000 });
  assert.deepEqual(parseTopupAmount({ amountEur: "50" }), { ok: true, cents: 5000 });
  assert.deepEqual(parseTopupAmount({ amountEur: "250.5" }), { ok: true, cents: 25_050 });
  assert.deepEqual(parseTopupAmount({ amountCents: null, amountEur: "100000" }), { ok: true, cents: 10_000_000 });
});

test("top-up amounts outside €50 to €100,000 or malformed are refused", () => {
  assert.deepEqual(parseTopupAmount({ amountEur: "49.99" }), { ok: false, reason: "below-minimum" });
  assert.deepEqual(parseTopupAmount({ amountCents: "1" }), { ok: false, reason: "below-minimum" });
  assert.deepEqual(parseTopupAmount({ amountEur: "100000.01" }), { ok: false, reason: "above-maximum" });
  assert.deepEqual(parseTopupAmount({ amountCents: "10000001" }), { ok: false, reason: "above-maximum" });
  for (const bad of ["", "abc", "-50", "1e5", "50.555", "NaN", "Infinity", " ", "50,00", "0x50"]) {
    assert.deepEqual(parseTopupAmount({ amountEur: bad }), { ok: false, reason: "invalid" }, `amountEur ${JSON.stringify(bad)}`);
  }
  for (const bad of ["5000.5", "-5000", "abc", "5e3"]) {
    assert.deepEqual(parseTopupAmount({ amountCents: bad }), { ok: false, reason: "invalid" }, `amountCents ${JSON.stringify(bad)}`);
  }
  assert.deepEqual(parseTopupAmount({}), { ok: false, reason: "invalid" });
});

test("a tampered preset wins over the free field and is still validated", () => {
  assert.deepEqual(parseTopupAmount({ amountCents: "1", amountEur: "500" }), { ok: false, reason: "below-minimum" });
});

// ---------------------------------------------------------------- settlement

test("a partial or stopped run pays the work done: min(price, ceil(cost x 12.5))", () => {
  const cases = [
    { cost: 240, budget: 5000, charge: 3000 },
    { cost: 400, budget: 5000, charge: 5000 },
    { cost: 401, budget: 5000, charge: 5000 },
    { cost: 1, budget: 5000, charge: 13 },
    { cost: 3, budget: 5000, charge: 38 },
    { cost: 0, budget: 5000, charge: 0 },
    { cost: 1600, budget: 20_000, charge: 20_000 },
    { cost: 1599, budget: 20_000, charge: 19_988 },
    // The packages: a Quick scan of €249 holds 1,992 cents of internal budget.
    { cost: 1_000, budget: 24_900, charge: 12_500 },
    { cost: 1_992, budget: 24_900, charge: 24_900 },
    { cost: 9_000, budget: 99_000, charge: 99_000 },
  ];
  for (const status of ["PARTIAL", "CANCELLED"]) {
    for (const { cost, budget, charge } of cases) {
      const settled = computeSettlement({ status, budgetCents: budget, internalCostCents: cost });
      assert.equal(settled.grossChargeCents, charge, `${status} cost ${cost} budget ${budget}`);
      assert.equal(settled.netChargeCents, charge);
      assert.equal(settled.cleanCreditCents, 0);
      assert.equal(settled.clean, false);
    }
  }
});

test("a completed run with findings pays its package price, whatever it used", () => {
  for (const [cost, budget] of [
    [0, 24_900],
    [240, 24_900],
    [1_992, 24_900],
    [5_000, 99_000],
    [19_920, 249_000],
  ]) {
    const settled = computeSettlement({ status: "COMPLETE", budgetCents: budget, internalCostCents: cost });
    assert.deepEqual(
      { gross: settled.grossChargeCents, net: settled.netChargeCents, credit: settled.cleanCreditCents, clean: settled.clean },
      { gross: budget, net: budget, credit: 0, clean: false },
      `cost ${cost} budget ${budget}`,
    );
  }
});

test("FAILED and INCONCLUSIVE cost nothing, whatever the worker spent", () => {
  for (const status of ["FAILED", "INCONCLUSIVE"]) {
    const settled = computeSettlement({ status, budgetCents: 5000, internalCostCents: 400 });
    assert.deepEqual(
      { gross: settled.grossChargeCents, net: settled.netChargeCents, credit: settled.cleanCreditCents },
      { gross: 0, net: 0, credit: 0 },
      status,
    );
  }
});

test("a waived charge costs nothing, also for a run that would be metered", () => {
  const settled = computeSettlement({ status: "CANCELLED", budgetCents: 5000, internalCostCents: 400, waiveCharge: true });
  assert.equal(settled.grossChargeCents, 0);
  const clean = computeSettlement({ status: "COMPLETE", budgetCents: 5000, internalCostCents: 400, clean: true, waiveCharge: true });
  assert.deepEqual({ gross: clean.grossChargeCents, clean: clean.clean }, { gross: 0, clean: false });
});

// The free retest ended on 9 December 2026 (src/lib/retests.ts); a retest queued before then still settles as free.
test("a free retest queued before the offer ended costs nothing whatever its status, and a clean one has nothing to credit or review", () => {
  for (const status of ["COMPLETE", "PARTIAL", "CANCELLED", "FAILED", "INCONCLUSIVE"]) {
    const settled = computeSettlement({ status, budgetCents: 99_000, internalCostCents: 6_000, free: true });
    assert.deepEqual([settled.grossChargeCents, settled.netChargeCents, settled.cleanCreditCents, settled.reviewCreditCents], [0, 0, 0, 0], status);
  }
  // For a paid Pentest with the default Quick-scan fee this result is €990.00 with €940.00 waiting for review. For its retest: nothing.
  const clean = computeSettlement({ status: "COMPLETE", budgetCents: 99_000, internalCostCents: 240, clean: true, free: true });
  assert.deepEqual(clean, { grossChargeCents: 0, keepCents: 0, cleanCreditCents: 0, reviewCreditCents: 0, netChargeCents: 0, clean: true });
});

test("a clean result keeps min(charge, €50) by default and credits the rest of the price", () => {
  const settled = computeSettlement({ status: "COMPLETE", budgetCents: 24_900, internalCostCents: 240, clean: true });
  assert.deepEqual(settled, {
    grossChargeCents: 24_900,
    keepCents: CLEAN_FEE_CENTS.RECON,
    cleanCreditCents: 19_900,
    reviewCreditCents: 0,
    netChargeCents: 5000,
    clean: true,
  });
  // The charge of a completed run is its price, so what is kept is €50 also when the run used next to nothing.
  const small = computeSettlement({ status: "COMPLETE", budgetCents: 10_000, internalCostCents: 80, clean: true });
  assert.deepEqual(
    { gross: small.grossChargeCents, keep: small.keepCents, credit: small.cleanCreditCents, net: small.netChargeCents },
    { gross: 10_000, keep: 5000, credit: 5000, net: 5000 },
  );
});

test("an Elite clean result keeps the Elite fee of its package", () => {
  const quick = computeSettlement({ status: "COMPLETE", budgetCents: 36_100, internalCostCents: 240, clean: true, cleanFeeCents: ELITE_CLEAN_FEE_CENTS.RECON });
  assert.deepEqual(quick, {
    grossChargeCents: 36_100,
    keepCents: ELITE_CLEAN_FEE_CENTS.RECON,
    cleanCreditCents: 26_100,
    reviewCreditCents: 0,
    netChargeCents: ELITE_CLEAN_FEE_CENTS.RECON,
    clean: true,
  });
  const pentest = computeSettlement({ status: "COMPLETE", budgetCents: 143_600, internalCostCents: 240, clean: true, cleanFeeCents: ELITE_CLEAN_FEE_CENTS.PENTEST });
  assert.equal(pentest.keepCents, ELITE_CLEAN_FEE_CENTS.PENTEST);
  assert.equal(pentest.reviewCreditCents, 126_600);
});

test("the clean fee is per package and per model", () => {
  // Flash agents: Quick scan €50, Pentest €125, Deep €275 (2026-12-14: raised to fund the 20% referral fee).
  assert.equal(cleanFeeCents("RECON"), 5_000);
  assert.equal(cleanFeeCents("PENTEST"), 12_500);
  assert.equal(cleanFeeCents("DEEP"), 27_500);
  // Elite agents: €100, €170, €390.
  assert.equal(cleanFeeCents("RECON", true), 10_000);
  assert.equal(cleanFeeCents("PENTEST", true), 17_000);
  assert.equal(cleanFeeCents("DEEP", true), 39_000);
  assert.deepEqual(CLEAN_FEE_CENTS, { RECON: 5_000, PENTEST: 12_500, DEEP: 27_500 });
  assert.deepEqual(ELITE_CLEAN_FEE_CENTS, { RECON: 10_000, PENTEST: 17_000, DEEP: 39_000 });
  // A tier from before the packages, or one we do not know, gets the Quick-scan fee.
  for (const tier of ["LEGACY", null, undefined, ""]) {
    assert.equal(cleanFeeCents(tier), 5_000, `Flash ${String(tier)}`);
    assert.equal(cleanFeeCents(tier, true), 10_000, `Elite ${String(tier)}`);
  }
  // computeSettlement's default is still the Quick-scan fee.
  assert.equal(computeSettlement({ status: "COMPLETE", budgetCents: 99_000, internalCostCents: 0, clean: true }).keepCents, 5_000);
});

test("every clean fee covers the internal budget of its own package, on Flash and Elite", () => {
  // The owner's rule rests on this: a clean run that spends its whole cap cannot cost us money.
  for (const entry of PACKAGES) {
    for (const premium of [false, true]) {
      const cap = internalCapCents(priceForTier(entry.tier, premium));
      const fee = cleanFeeCents(entry.tier, premium);
      assert.ok(fee >= cap, `${entry.tier} ${premium ? "Elite" : "Flash"}: the fee ${fee} must cover the cap ${cap}`);
      // Decision A (2026-12-14): after the 20% referral fee at least €20 of margin over the cap stays.
      const margin = (fee * 80) / 100 - cap;
      assert.ok(margin >= 2_000, `${entry.tier} ${premium ? "Elite" : "Flash"}: margin ${margin} after the 20% referral fee is below €20`);
    }
  }
});

test("a clean Pentest and a clean Deep test keep their package's fee and the rest waits for review", () => {
  const pentest = computeSettlement({ status: "COMPLETE", budgetCents: 99_000, internalCostCents: 3200, clean: true, cleanFeeCents: cleanFeeCents("PENTEST") });
  assert.deepEqual(
    {
      gross: pentest.grossChargeCents,
      keep: pentest.keepCents,
      credit: pentest.cleanCreditCents,
      review: pentest.reviewCreditCents,
      net: pentest.netChargeCents,
    },
    { gross: 99_000, keep: 12_500, credit: 0, review: 86_500, net: 99_000 },
  );
  const deep = computeSettlement({ status: "COMPLETE", budgetCents: 249_000, internalCostCents: 19_920, clean: true, cleanFeeCents: cleanFeeCents("DEEP") });
  assert.deepEqual(
    {
      gross: deep.grossChargeCents,
      keep: deep.keepCents,
      credit: deep.cleanCreditCents,
      review: deep.reviewCreditCents,
      net: deep.netChargeCents,
    },
    { gross: 249_000, keep: 27_500, credit: 0, review: 221_500, net: 249_000 },
  );
});

test("the clean rule only applies to COMPLETE", () => {
  for (const status of ["PARTIAL", "CANCELLED", "FAILED", "INCONCLUSIVE"]) {
    const settled = computeSettlement({ status, budgetCents: 5000, internalCostCents: 240, clean: true });
    assert.equal(settled.clean, false, status);
    assert.equal(settled.cleanCreditCents, 0, status);
  }
});

test("a clean credit of at most €300 is automatic, above that it waits for review", () => {
  // price €350.00 -> credit exactly €300.00
  const edge = computeSettlement({ status: "COMPLETE", budgetCents: 35_000, internalCostCents: 2800, clean: true });
  assert.deepEqual(
    { gross: edge.grossChargeCents, credit: edge.cleanCreditCents, review: edge.reviewCreditCents, net: edge.netChargeCents },
    { gross: 35_000, credit: CLEAN_REVIEW_THRESHOLD_CENTS, review: 0, net: 5000 },
  );
  // price €350.13 -> credit €300.13: not applied
  const over = computeSettlement({ status: "COMPLETE", budgetCents: 35_013, internalCostCents: 2801, clean: true });
  assert.deepEqual(
    { gross: over.grossChargeCents, credit: over.cleanCreditCents, review: over.reviewCreditCents, net: over.netChargeCents, clean: over.clean },
    { gross: 35_013, credit: 0, review: 30_013, net: 35_013, clean: true },
  );
  // So a clean Quick scan is credited at once, a clean Pentest or Deep test waits for review.
  assert.equal(computeSettlement({ status: "COMPLETE", budgetCents: 24_900, internalCostCents: 0, clean: true }).cleanCreditCents, 19_900);
  assert.equal(computeSettlement({ status: "COMPLETE", budgetCents: 99_000, internalCostCents: 0, clean: true }).reviewCreditCents, 94_000);
  assert.equal(computeSettlement({ status: "COMPLETE", budgetCents: 249_000, internalCostCents: 0, clean: true }).reviewCreditCents, 244_000);
});

test("settlement refuses nonsense instead of charging it", () => {
  for (const cost of [Number.NaN, -1, Number.POSITIVE_INFINITY, "240", null, undefined]) {
    assert.throws(() => computeSettlement({ status: "COMPLETE", budgetCents: 5000, internalCostCents: cost }), RangeError, String(cost));
  }
  assert.throws(() => computeSettlement({ status: "COMPLETE", budgetCents: 50.5, internalCostCents: 1 }), RangeError);
  assert.equal(computeSettlement({ status: "PARTIAL", budgetCents: 5000, internalCostCents: 239.2 }).grossChargeCents, 3000, "a fraction of a cent rounds up");
});

test("maxChargeCents never charges more than is there", () => {
  const settled = computeSettlement({ status: "COMPLETE", budgetCents: 5000, internalCostCents: 400, maxChargeCents: 1200 });
  assert.equal(settled.grossChargeCents, 1200);
  const clean = computeSettlement({ status: "COMPLETE", budgetCents: 5000, internalCostCents: 400, clean: true, maxChargeCents: 1200 });
  assert.deepEqual({ keep: clean.keepCents, credit: clean.cleanCreditCents, net: clean.netChargeCents }, { keep: 1200, credit: 0, net: 1200 });
});

// -------------------------------------------------------------- clean result

const CLEAN = { status: "COMPLETE", findings: [], coverage: { complete: true }, hasBundle: true };

test("isCleanResult: complete coverage, a bundle and nothing serious", () => {
  assert.equal(isCleanResult(CLEAN), true);
  assert.equal(
    isCleanResult({
      ...CLEAN,
      findings: [
        { severity: "low", status: "confirmed" },
        { severity: "info", status: "confirmed" },
        { severity: "medium", status: "suspected" },
        { severity: "critical", status: "rejected" },
        { severity: "High", status: "False-Positive" },
      ],
    }),
    true,
    "low and info, a suspected medium and dismissed findings do not spoil a clean result",
  );
});

test("isCleanResult: what makes a result not clean", () => {
  const not = (change, why) => assert.equal(isCleanResult({ ...CLEAN, ...change }), false, why);
  not({ status: "PARTIAL" }, "only COMPLETE");
  not({ hasBundle: false }, "no sealed bundle");
  not({ coverage: { complete: false } }, "coverage incomplete");
  not({ coverage: { routesProbed: 12 } }, "coverage does not say complete");
  not({ coverage: { complete: "true" } }, "complete must be the boolean true");
  not({ coverage: null }, "no coverage");
  not({ findings: undefined }, "findings missing");
  not({ findings: "none" }, "findings not a list");
  not({ findings: [{ severity: "medium", status: "confirmed" }] }, "confirmed medium");
  not({ findings: [{ severity: "HIGH", status: "Confirmed" }] }, "case does not matter");
  not({ findings: [{ severity: "critical", status: "confirmed" }] }, "confirmed critical");
  not({ findings: [{ severity: "high", status: "suspected" }] }, "suspected high");
  not({ findings: [{ severity: "critical", status: "unconfirmed" }] }, "suspected critical");
  not({ findings: [{ status: "confirmed" }] }, "a finding without severity counts as medium");
  not({ findings: [{ severity: "medium" }] }, "a finding without status counts as confirmed");
  not({ findings: [{ severity: "high", status: "partial" }] }, "partly confirmed counts as confirmed");
  not({ findings: [null] }, "a broken finding");
});

// --------------------------------------------------------------- credit lots

test("lots are used first in, first out: the one that expires first goes first", () => {
  const lots = [lot("c", 5000, 30), lot("a", 5000, 2), lot("b", 5000, 10)];
  assert.deepEqual(sortLotsFifo(lots).map((entry) => entry.id), ["a", "b", "c"]);
  assert.deepEqual(planLotConsumption(lots, 7000), {
    takes: [
      { id: "a", takeCents: 5000, remainingCents: 0 },
      { id: "b", takeCents: 2000, remainingCents: 3000 },
    ],
    unallocatedCents: 0,
  });
});

test("lot consumption: nothing to take, empty lots, and more than the lots hold", () => {
  assert.deepEqual(planLotConsumption([lot("a", 5000, 2)], 0), { takes: [], unallocatedCents: 0 });
  assert.deepEqual(planLotConsumption([lot("a", 0, 2), lot("b", 3000, 5)], 1000), {
    takes: [{ id: "b", takeCents: 1000, remainingCents: 2000 }],
    unallocatedCents: 0,
  });
  assert.deepEqual(planLotConsumption([lot("a", 3000, 2)], 5000), {
    takes: [{ id: "a", takeCents: 3000, remainingCents: 0 }],
    unallocatedCents: 2000,
  });
  assert.deepEqual(planLotConsumption([], 5000), { takes: [], unallocatedCents: 5000 });
  assert.deepEqual(planLotConsumption([lot("a", 3000, 2)], -100), { takes: [], unallocatedCents: 0 });
});

test("a lot with the same expiry is ordered by when it was bought", () => {
  const first = { id: "z", remainingCents: 100, expiresAt: inDays(5), createdAt: inDays(-10) };
  const second = { id: "a", remainingCents: 100, expiresAt: inDays(5), createdAt: inDays(-9) };
  assert.deepEqual(sortLotsFifo([second, first]).map((entry) => entry.id), ["z", "a"]);
});

test("expiry: credit past its date goes, credit that is still valid stays", () => {
  const plan = planLotExpiry([lot("old", 5000, -1), lot("new", 3000, 10)], { now: NOW, balanceCents: 8000, heldCents: 0 });
  assert.deepEqual(plan, { expiries: [{ id: "old", expireCents: 5000, remainingCents: 0 }], totalCents: 5000 });
  assert.deepEqual(planLotExpiry([lot("new", 3000, 10)], { now: NOW, balanceCents: 3000, heldCents: 0 }), { expiries: [], totalCents: 0 });
});

test("expiry happens at the expiry moment itself", () => {
  const exact = { id: "x", remainingCents: 1000, expiresAt: NOW, createdAt: inDays(-42) };
  assert.equal(planLotExpiry([exact], { now: NOW, balanceCents: 1000, heldCents: 0 }).totalCents, 1000);
  const later = { ...exact, expiresAt: new Date(NOW.getTime() + 1) };
  assert.equal(planLotExpiry([later], { now: NOW, balanceCents: 1000, heldCents: 0 }).totalCents, 0);
});

test("expiry: credit that is held for a run does not expire", () => {
  // The only lot is past its date and all of it is held: nothing expires.
  assert.deepEqual(planLotExpiry([lot("old", 5000, -1)], { now: NOW, balanceCents: 5000, heldCents: 5000 }), { expiries: [], totalCents: 0 });
  // Part of it is held: the rest expires.
  assert.deepEqual(planLotExpiry([lot("old", 5000, -1)], { now: NOW, balanceCents: 5000, heldCents: 2000 }), {
    expiries: [{ id: "old", expireCents: 3000, remainingCents: 2000 }],
    totalCents: 3000,
  });
});

test("expiry: a hold is reserved from the oldest lots first, as a charge will use them", () => {
  // €50 expired, €100 valid, €120 held: the hold reserves the expired €50 and €70 of the valid lot.
  const plan = planLotExpiry([lot("old", 5000, -1), lot("new", 10_000, 10)], { now: NOW, balanceCents: 15_000, heldCents: 12_000 });
  assert.deepEqual(plan, { expiries: [], totalCents: 0 });
  // €30 held: reserved from the expired lot, its other €20 expires, the valid lot is untouched.
  const partly = planLotExpiry([lot("old", 5000, -1), lot("new", 10_000, 10)], { now: NOW, balanceCents: 15_000, heldCents: 3000 });
  assert.deepEqual(partly, { expiries: [{ id: "old", expireCents: 2000, remainingCents: 3000 }], totalCents: 2000 });
});

test("expiry never takes more than is available, even when the lots say otherwise", () => {
  const plan = planLotExpiry([lot("old", 5000, -1)], { now: NOW, balanceCents: 1200, heldCents: 0 });
  assert.deepEqual(plan, { expiries: [{ id: "old", expireCents: 1200, remainingCents: 3800 }], totalCents: 1200 });
});

test("reminders are due 12 and 4 days before credit expires", () => {
  const stages = (expiresInDays) => dueLotReminders([lot("a", 5000, expiresInDays)], NOW).map((entry) => [entry.stage, entry.daysLeft]);
  assert.deepEqual(stages(13), [], "day 29: nothing yet");
  assert.deepEqual(stages(12), [[30, 12]], "day 30");
  assert.deepEqual(stages(5), [[30, 5]], "day 37: still the first stage");
  assert.deepEqual(stages(4), [[38, 4]], "day 38");
  assert.deepEqual(stages(0.5), [[38, 1]], "the last day");
  assert.deepEqual(stages(-1), [], "already expired");
  assert.deepEqual(dueLotReminders([lot("a", 0, 4)], NOW), [], "an empty lot needs no reminder");
});

test("credit bought now is usable for 42 days", () => {
  assert.equal(creditExpiryDate(NOW).getTime() - NOW.getTime(), 42 * DAY);
});

// ------------------------------------------------- credit that a hold gives back

const released = (lots, stillHeldCents, releasedCents) => planHoldRelease(lots, { now: NOW, stillHeldCents, releasedCents });

test("credit that comes back from a hold after its date stays valid for 7 days from the release", () => {
  assert.equal(HOLD_RELEASE_GRACE_DAYS, 7);
  // A run held all of a lot that has since passed its date, and ended at €0.
  const all = released([lot("old", 5000, -3)], 0, 5000);
  assert.equal(all.until.getTime(), NOW.getTime() + 7 * DAY);
  assert.deepEqual([all.keeps, all.totalCents], [[{ id: "old", keepCents: 5000, wholeLot: true }], 5000]);
  // The run was charged €30.00 first: what is left of the lot is what came back.
  assert.deepEqual(released([lot("old", 2000, -3)], 0, 2000).keeps, [{ id: "old", keepCents: 2000, wholeLot: true }]);
  // On the day itself, and with less than 7 days to go, the same holds.
  assert.deepEqual(released([lot("today", 5000, 0)], 0, 5000).totalCents, 5000);
  assert.deepEqual(released([lot("soon", 5000, 6.5)], 0, 5000).totalCents, 5000);
  assert.deepEqual(released([lot("week", 5000, 7)], 0, 5000).totalCents, 5000, "exactly 7 days left: the date stays what it is");
});

test("credit that has more than 7 days left when it comes back keeps its own date", () => {
  assert.deepEqual(released([lot("fine", 5000, 7.01)], 0, 5000), { until: inDays(7), keeps: [], totalCents: 0 });
  assert.deepEqual(released([lot("fresh", 5000, 30)], 0, 5000).keeps, []);
});

test("only the credit that the hold gave back gets the new date: the rest of a lot is split off from it", () => {
  // €100.00 that expires in 3 days, of which a run held €50.00 and gave all of it back.
  assert.deepEqual(released([lot("a", 10_000, 3)], 0, 5000).keeps, [{ id: "a", keepCents: 5000, wholeLot: false }]);
  // Two lots: the old one is given back whole, the newer one has time enough.
  assert.deepEqual(released([lot("old", 3000, -1), lot("new", 10_000, 20)], 0, 5000).keeps, [{ id: "old", keepCents: 3000, wholeLot: true }]);
  // Two old lots, the hold reached into the second one.
  assert.deepEqual(released([lot("a", 3000, -5), lot("b", 4000, -1)], 0, 5000).keeps, [
    { id: "a", keepCents: 3000, wholeLot: true },
    { id: "b", keepCents: 2000, wholeLot: false },
  ]);
});

test("what other open runs still hold comes first and is not given back", () => {
  // Two runs held €50.00 each on a lot that has passed its date. One ended at €0.
  const one = released([lot("old", 10_000, -2)], 5000, 5000);
  assert.deepEqual(one.keeps, [{ id: "old", keepCents: 5000, wholeLot: false }], "the part the other run holds keeps waiting under its old date");
  // The other run's hold is in the older lot, this run's credit in the next one.
  assert.deepEqual(released([lot("older", 5000, -9), lot("old", 5000, -2)], 5000, 5000).keeps, [{ id: "old", keepCents: 5000, wholeLot: true }]);
});

test("nothing given back, nothing kept; nonsense amounts are read as nothing", () => {
  const lots = [lot("old", 5000, -3)];
  assert.deepEqual(released(lots, 0, 0).keeps, []);
  assert.deepEqual(released(lots, 0, -100).keeps, []);
  assert.deepEqual(released(lots, 0, Number.NaN).keeps, []);
  assert.deepEqual(released(lots, 9999, 5000).keeps, [], "everything is still held by other runs");
  assert.deepEqual(released([], 0, 5000).keeps, []);
  assert.deepEqual(released([lot("empty", 0, -3)], 0, 5000).keeps, []);
  assert.deepEqual(released(lots, 0, 7000).totalCents, 5000, "never more than the lots hold");
  assert.equal(planHoldRelease(lots, { now: NOW, stillHeldCents: 0, releasedCents: 5000, graceDays: 2 }).until.getTime(), NOW.getTime() + 2 * DAY);
});

test("credit with a date that a release set gets no expiry reminder", () => {
  const kept = { ...lot("kept", 5000, 7), kept: true };
  assert.deepEqual(dueLotReminders([kept], NOW), []);
  assert.deepEqual(dueLotReminders([{ ...kept, expiresAt: inDays(3) }], NOW), [], "also not at four days");
  assert.deepEqual(dueLotReminders([{ ...kept, kept: false }], NOW).map((entry) => entry.stage), [30], "ordinary credit with 7 days left does");
});
