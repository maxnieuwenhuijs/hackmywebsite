// The pure rules of a run: budget, spend, briefings, queue estimate, stop orders.

import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// The app's TypeScript files import each other without an extension. Node needs one.
register(
  `data:text/javascript,${encodeURIComponent(
    `export async function resolve(specifier, context, next) {
       try { return await next(specifier, context); }
       catch (error) {
         if (specifier.startsWith(".") && !/\\.[a-z]+$/i.test(specifier)) return next(specifier + ".ts", context);
         throw error;
       }
     }`,
  )}`,
  import.meta.url,
);
const pricing = await import("../../src/lib/pricing.ts");
const { MARKUP, MAX_BUDGET_CENTS, MIN_BUDGET_CENTS, isCleanResult } = pricing;
const assessments = await import("../../src/lib/assessments.ts");
const {
  ASSESSMENT_TIERS,
  CHARGE_MULTIPLIER,
  DURATION_BANDS,
  MAX_RUN_BUDGET_CENTS,
  MIN_HISTORY_SAMPLES,
  MIN_RUN_BUDGET_CENTS,
  STOP_PRIORITY,
  briefingCount,
  briefingThresholds,
  checkBudget,
  cleanFindings,
  dueBriefings,
  durationBand,
  encodeStopReason,
  etaWindow,
  formatMinutes,
  formatWindow,
  getTier,
  ipv4InCidr,
  isOpenStatus,
  isWorkingStatus,
  median,
  medianDurationMinutes,
  parseStopReason,
  planThresholds,
  queuePosition,
  spendCents,
  spendPct,
  statusLabel,
} = assessments;

test("the three tiers and their minimums (contract D13)", () => {
  assert.deepEqual(
    ASSESSMENT_TIERS.map((tier) => [tier.id, tier.minBudgetCents, tier.consent]),
    [["RECON", 5_000, false], ["PENTEST", 20_000, false], ["DEEP", 50_000, true]],
  );
  assert.equal(getTier("DEEP")?.aggressive, true);
  assert.equal(getTier("deep"), null);
  assert.equal(getTier(""), null);
});

test("the run side and the money side agree on the multiplier and the budget range", () => {
  assert.equal(CHARGE_MULTIPLIER, MARKUP);
  assert.equal(MIN_RUN_BUDGET_CENTS, MIN_BUDGET_CENTS);
  assert.equal(MAX_RUN_BUDGET_CENTS, MAX_BUDGET_CENTS);
  // The meter and the settlement use one formula.
  for (const cost of [0, 1, 39, 40, 199, 200, 399, 400, 401, 80_000]) {
    assert.equal(spendCents(cost, 1_000_000), Math.min(1_000_000, pricing.chargeCents(cost)), `cost ${cost}`);
  }
  assert.equal(MAX_RUN_BUDGET_CENTS, MAX_BUDGET_CENTS);
});

test("a budget is $50 to $10,000 and at least the tier minimum, and a bad one never throws (D12)", () => {
  const recon = getTier("RECON");
  const deep = getTier("DEEP");
  assert.deepEqual(checkBudget("50", recon), { ok: true, budgetCents: 5_000 });
  assert.deepEqual(checkBudget(50, recon), { ok: true, budgetCents: 5_000 });
  assert.deepEqual(checkBudget(" 199.99 ", recon), { ok: true, budgetCents: 19_999 });
  assert.deepEqual(checkBudget("10000", recon), { ok: true, budgetCents: 1_000_000 });
  assert.deepEqual(checkBudget("49.99", recon), { ok: false, reason: "below-tier" });
  assert.deepEqual(checkBudget("499", deep), { ok: false, reason: "below-tier" });
  assert.deepEqual(checkBudget("500", deep), { ok: true, budgetCents: 50_000 });
  assert.deepEqual(checkBudget("10000.01", recon), { ok: false, reason: "above-maximum" });
  assert.deepEqual(checkBudget("9999999", recon), { ok: false, reason: "above-maximum" });
  for (const junk of ["", "abc", "-50", "1e3", "50,00", "50.123", "NaN", "Infinity", null, undefined, {}, [], "99999999999"]) {
    assert.deepEqual(checkBudget(junk, recon), { ok: false, reason: "invalid" }, `budget ${JSON.stringify(junk)}`);
  }
});

test("spend is min(cap, ceil(cost x 12.5)) and never negative (D9)", () => {
  assert.equal(spendCents(0, 5_000), 0);
  assert.equal(spendCents(1, 5_000), 13);
  assert.equal(spendCents(240, 5_000), 3_000);
  assert.equal(spendCents(400, 5_000), 5_000);
  assert.equal(spendCents(401, 5_000), 5_000, "never above the cap");
  assert.equal(spendCents(1_000_000, 5_000), 5_000);
  assert.equal(spendCents(-5, 5_000), 0);
  assert.equal(spendCents(Number.NaN, 5_000), 0);
  assert.equal(spendCents(Number.POSITIVE_INFINITY, 5_000), 0);
  assert.equal(spendCents(100, 0), 0);
  assert.equal(spendPct(2_500, 5_000), 50);
  assert.equal(spendPct(2_499, 5_000), 49);
  assert.equal(spendPct(9_999, 5_000), 100);
  assert.equal(spendPct(0, 5_000), 0);
  assert.equal(spendPct(10, 0), 0);
});

test("briefing thresholds follow the budget: 1 below $200, 2 below $500, 3 from $500", () => {
  assert.deepEqual(briefingThresholds(5_000), [50]);
  assert.deepEqual(briefingThresholds(19_999), [50]);
  assert.deepEqual(briefingThresholds(20_000), [33, 66]);
  assert.deepEqual(briefingThresholds(49_999), [33, 66]);
  assert.deepEqual(briefingThresholds(50_000), [25, 50, 75]);
  assert.deepEqual(briefingThresholds(1_000_000), [25, 50, 75]);
  assert.equal(briefingCount(5_000), 1);
  assert.equal(briefingCount(50_000), 3);
});

test("the stored plan wins over the budget, unless it is not a plan", () => {
  assert.deepEqual(planThresholds({ thresholds: [50], version: 1 }, 50_000), [50]);
  assert.deepEqual(planThresholds({ thresholds: [75, 25, 50, 50] }, 5_000), [25, 50, 75]);
  assert.deepEqual(planThresholds({}, 20_000), [33, 66]);
  assert.deepEqual(planThresholds(null, 5_000), [50]);
  assert.deepEqual(planThresholds({ thresholds: [] }, 5_000), [50]);
  assert.deepEqual(planThresholds({ thresholds: [0, 50] }, 5_000), [50]);
  assert.deepEqual(planThresholds({ thresholds: ["50"] }, 50_000), [25, 50, 75]);
  assert.deepEqual(planThresholds({ thresholds: [50, 150] }, 5_000), [50]);
});

test("a briefing is due exactly when its threshold is reached, once", () => {
  const plan = { thresholds: [25, 50, 75], capCents: 100_000 };
  assert.deepEqual(dueBriefings({ ...plan, spentCents: 24_999, publishedSeqs: [] }), []);
  assert.deepEqual(dueBriefings({ ...plan, spentCents: 25_000, publishedSeqs: [] }), [{ seq: 1, thresholdPct: 25 }]);
  assert.deepEqual(dueBriefings({ ...plan, spentCents: 25_000, publishedSeqs: [1] }), []);
  assert.deepEqual(dueBriefings({ ...plan, spentCents: 60_000, publishedSeqs: [1] }), [{ seq: 2, thresholdPct: 50 }]);
  assert.deepEqual(
    dueBriefings({ ...plan, spentCents: 80_000, publishedSeqs: [] }),
    [{ seq: 1, thresholdPct: 25 }, { seq: 2, thresholdPct: 50 }, { seq: 3, thresholdPct: 75 }],
    "a jump past several thresholds makes each of them due, in order",
  );
  assert.deepEqual(dueBriefings({ ...plan, spentCents: 100_000, publishedSeqs: [1, 2, 3] }), []);
  assert.deepEqual(dueBriefings({ ...plan, spentCents: 0, publishedSeqs: [] }), []);
  assert.deepEqual(dueBriefings({ thresholds: [50], capCents: 0, spentCents: 10, publishedSeqs: [] }), []);
  // A $50 run: 200 cents of internal cost is exactly half the cap.
  assert.deepEqual(dueBriefings({ thresholds: [50], capCents: 5_000, spentCents: spendCents(199, 5_000), publishedSeqs: [] }), []);
  assert.deepEqual(dueBriefings({ thresholds: [50], capCents: 5_000, spentCents: spendCents(200, 5_000), publishedSeqs: [] }), [{ seq: 1, thresholdPct: 50 }]);
});

test("only title, severity, status and endpoint of a finding are kept", () => {
  const cleaned = cleanFindings([
    { title: "  Reads   another\naccount ", severity: "HIGH", status: "Confirmed", endpoint: "/api/x", evidence: "GET /secret 200", request: { headers: {} } },
    { title: "No severity" },
    { severity: "high" },
    null,
    "a string",
    ["an", "array"],
    { title: "Odd severity", severity: "apocalyptic", status: "" },
  ]);
  assert.deepEqual(cleaned, [
    { title: "Reads another account", severity: "high", status: "confirmed", endpoint: "/api/x" },
    { title: "No severity", severity: "medium", status: "confirmed", endpoint: "" },
    { title: "Untitled finding", severity: "high", status: "confirmed", endpoint: "" },
    { title: "Odd severity", severity: "medium", status: "confirmed", endpoint: "" },
  ]);
  assert.ok(!JSON.stringify(cleaned).includes("secret"), "evidence is dropped");
  assert.deepEqual(cleanFindings("nope"), []);
  assert.deepEqual(cleanFindings(undefined), []);
  assert.equal(cleanFindings(Array.from({ length: 500 }, (_, index) => ({ title: `Finding ${index}` }))).length, 200);
  assert.equal(cleanFindings([{ title: "x".repeat(900) }])[0].title.length, 200);
});

test("what the portal keeps of a finding never looks cleaner than what the worker sent", () => {
  // The clean-result rule of the money side reads the worker's own list. The list the portal
  // keeps and shows must lead to the same verdict, or a page could call a run clean that was not.
  const lists = [
    [],
    [{ title: "Header missing", severity: "low" }],
    [{ title: "Note", severity: "informational" }, { title: "Nothing", severity: "none" }],
    [{ title: "Moderate one", severity: "moderate" }],
    [{ title: "No severity" }],
    [{ title: "Odd", severity: "apocalyptic" }],
    [{ severity: "high" }],
    [{}],
    [{ title: "Maybe", severity: "high", status: "suspected" }],
    [{ title: "Maybe", severity: "medium", status: "Suspected" }],
    [{ title: "Not real", severity: "critical", status: "false-positive" }],
    [{ title: "Real", severity: "critical", status: "confirmed" }],
  ];
  for (const findings of lists) {
    const verdict = (list) => isCleanResult({ status: "COMPLETE", findings: list, coverage: { complete: true }, hasBundle: true });
    assert.equal(verdict(cleanFindings(findings)), verdict(findings), JSON.stringify(findings));
  }
  assert.deepEqual(cleanFindings([{ title: "a", severity: "Informational" }, { title: "b", severity: "MODERATE" }]).map((finding) => finding.severity), ["info", "medium"]);
});

test("the wallet names this module exports are the ones of the money rules", () => {
  assert.equal(assessments.TOPUP_PRESETS, pricing.TOPUP_PRESETS);
  assert.equal(assessments.MIN_TOPUP_CENTS, pricing.MIN_TOPUP_CENTS);
  assert.equal(assessments.availableWalletCents, pricing.availableCents);
  assert.equal(assessments.availableWalletCents({ balanceCents: 7_500, heldCents: 5_000 }), 2_500);
  assert.equal(assessments.availableWalletCents(null), 0);
});

test("duration bands cover every budget and follow the plan's seed table (D14)", () => {
  assert.equal(durationBand(5_000).id, "50-99");
  assert.equal(durationBand(9_999).id, "50-99");
  assert.equal(durationBand(10_000).id, "100-249");
  assert.equal(durationBand(25_000).id, "250-499");
  assert.equal(durationBand(50_000).id, "500-999");
  assert.equal(durationBand(100_000).id, "1000-4999");
  assert.equal(durationBand(500_000).id, "5000+");
  assert.equal(durationBand(1_000_000).id, "5000+");
  assert.equal(durationBand(1).id, "50-99");
  for (let index = 1; index < DURATION_BANDS.length; index++) {
    assert.equal(DURATION_BANDS[index].fromCents, DURATION_BANDS[index - 1].toCents + 1, "no gap between bands");
    assert.ok(DURATION_BANDS[index].medianMinutes > DURATION_BANDS[index - 1].medianMinutes);
    assert.ok(DURATION_BANDS[index].maxMinutes > DURATION_BANDS[index].medianMinutes);
  }
  assert.equal(durationBand(5_000).medianMinutes, 120);
});

test("the median comes from history once there is enough of it, and stays near the seed", () => {
  const band = durationBand(5_000);
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(medianDurationMinutes(band), 120);
  assert.equal(medianDurationMinutes(band, Array(MIN_HISTORY_SAMPLES - 1).fill(60)), 120, "too little history: the seed");
  assert.equal(medianDurationMinutes(band, Array(MIN_HISTORY_SAMPLES).fill(90)), 90);
  assert.equal(medianDurationMinutes(band, Array(20).fill(0.1)), 30, "never below a quarter of the seed");
  assert.equal(medianDurationMinutes(band, Array(20).fill(100_000)), 480, "never above four times the seed");
  assert.equal(medianDurationMinutes(band, [...Array(20).fill(90), Number.NaN, -5]), 90);
});

test("ETA = ceil(ahead / workers) x median, shown as 0.7x to 1.5x (D14)", () => {
  assert.deepEqual(etaWindow({ ahead: 0, workers: 1, medianMinutes: 120 }), { waves: 0, minutes: 0, lowMinutes: 0, highMinutes: 0 });
  assert.deepEqual(etaWindow({ ahead: 1, workers: 1, medianMinutes: 120 }), { waves: 1, minutes: 120, lowMinutes: 84, highMinutes: 180 });
  assert.deepEqual(etaWindow({ ahead: 3, workers: 1, medianMinutes: 120 }), { waves: 3, minutes: 360, lowMinutes: 252, highMinutes: 540 });
  assert.deepEqual(etaWindow({ ahead: 3, workers: 2, medianMinutes: 120 }), { waves: 2, minutes: 240, lowMinutes: 168, highMinutes: 360 });
  assert.deepEqual(etaWindow({ ahead: 4, workers: 2, medianMinutes: 120 }).waves, 2);
  assert.equal(etaWindow({ ahead: 2, workers: 0, medianMinutes: 60 }).waves, 2, "no live worker counts as one, the caller says the scanner is offline");
  assert.equal(etaWindow({ ahead: -3, workers: 1, medianMinutes: 60 }).minutes, 0);
});

test("durations and windows read like a person wrote them", () => {
  assert.equal(formatMinutes(45), "45 minutes");
  assert.equal(formatMinutes(2), "5 minutes");
  assert.equal(formatMinutes(120), "2 hours");
  assert.equal(formatMinutes(60 * 1.5), "1.5 hours");
  assert.equal(formatMinutes(60 * 24 * 3), "3 days");
  assert.equal(formatWindow({ lowMinutes: 84, highMinutes: 180 }), "1.5 to 3 hours");
  assert.equal(formatWindow({ lowMinutes: 42, highMinutes: 90 }), "40 minutes to 1.5 hours");
  assert.equal(formatWindow({ lowMinutes: 0, highMinutes: 0 }), null);
  assert.equal(formatWindow({ lowMinutes: 60 * 24 * 2, highMinutes: 60 * 24 * 4.5 }), "2 to 4.5 days");
});

test("position in the line is counted from 1", () => {
  assert.equal(queuePosition(["a", "b", "c"], "a"), 1);
  assert.equal(queuePosition(["a", "b", "c"], "c"), 3);
  assert.equal(queuePosition(["a", "b", "c"], "z"), null);
  assert.equal(queuePosition([], "a"), null);
});

test("an address is matched to its range", () => {
  assert.equal(ipv4InCidr("203.0.113.10", "203.0.113.0/28"), true);
  assert.equal(ipv4InCidr("203.0.113.15", "203.0.113.0/28"), true);
  assert.equal(ipv4InCidr("203.0.113.16", "203.0.113.0/28"), false);
  assert.equal(ipv4InCidr("203.0.113.10", "203.0.113.10"), true);
  assert.equal(ipv4InCidr("10.1.2.3", "0.0.0.0/0"), true);
  assert.equal(ipv4InCidr("203.0.113.999", "203.0.113.0/28"), false);
  assert.equal(ipv4InCidr("2001:db8::1", "203.0.113.0/28"), false);
  assert.equal(ipv4InCidr("203.0.113.10", "203.0.113.0/40"), false);
  assert.equal(ipv4InCidr("", ""), false);
});

test("a stop order carries its kind and waiver, and a stronger order outranks a weaker one (D18)", () => {
  assert.equal(encodeStopReason("kill", "abuse notice  LW-1", true), "[kill:waived] abuse notice LW-1");
  assert.deepEqual(parseStopReason("[kill:waived] abuse notice LW-1"), { kind: "kill", waiveCharge: true, reason: "abuse notice LW-1" });
  assert.deepEqual(parseStopReason(encodeStopReason("cancel", "Cancelled by the customer")), { kind: "cancel", waiveCharge: false, reason: "Cancelled by the customer" });
  assert.deepEqual(parseStopReason(encodeStopReason("hold", "")), { kind: "hold", waiveCharge: false, reason: "" });
  assert.deepEqual(parseStopReason("no prefix at all"), { kind: "cancel", waiveCharge: false, reason: "no prefix at all" });
  assert.deepEqual(parseStopReason("[nonsense] text"), { kind: "cancel", waiveCharge: false, reason: "[nonsense] text" });
  assert.deepEqual(parseStopReason(null), { kind: "cancel", waiveCharge: false, reason: "" });
  assert.ok(STOP_PRIORITY.kill > STOP_PRIORITY.hold);
  assert.ok(STOP_PRIORITY.hold > STOP_PRIORITY.cancel);
  assert.ok(STOP_PRIORITY.cancel > STOP_PRIORITY.timeout);
  assert.ok(STOP_PRIORITY.timeout > STOP_PRIORITY.stall);
});

test("status vocabulary", () => {
  for (const status of ["QUEUED", "PENDING_VERIFICATION", "RUNNING", "REPORTING"]) assert.equal(isOpenStatus(status), true, status);
  for (const status of ["COMPLETE", "PARTIAL", "FAILED", "CANCELLED", "INCONCLUSIVE", "REFUNDED", ""]) assert.equal(isOpenStatus(status), false, status);
  assert.equal(isWorkingStatus("RUNNING"), true);
  assert.equal(isWorkingStatus("REPORTING"), true);
  assert.equal(isWorkingStatus("QUEUED"), false);
  assert.equal(statusLabel("PENDING_VERIFICATION"), "PENDING VERIFICATION");
});
