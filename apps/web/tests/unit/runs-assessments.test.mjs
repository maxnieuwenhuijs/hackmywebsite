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
const { MARKUP, MAX_BUDGET_CENTS, MIN_BUDGET_CENTS, budgetProblem, internalCapCents, isCleanResult } = pricing;
const { ON_REQUEST, PACKAGES, RETEST_DAYS, formatPrice, needsExpertReview, packageForTier, priceLabel, retestDeadline, testLabel } = await import("../../src/lib/packages.ts");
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
  cleanFindings,
  dueBriefings,
  durationBand,
  formatBudget,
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

test("the three tiers are the three packages, at their prices in euros (contract D13)", () => {
  assert.deepEqual(
    ASSESSMENT_TIERS.map((tier) => [tier.id, tier.name, tier.priceCents, tier.minBudgetCents, tier.mode, tier.consent]),
    [
      ["RECON", "Quick scan", 24_900, 24_900, "RECON", false],
      ["PENTEST", "Pentest", 99_000, 99_000, "PENTEST", false],
      ["DEEP", "Deep", 249_000, 249_000, "PENTEST", true],
    ],
  );
  assert.deepEqual(
    PACKAGES.map((entry) => [entry.tier, entry.priceCents, priceLabel(entry)]),
    [["RECON", 24_900, "€249"], ["PENTEST", 99_000, "€990"], ["DEEP", 249_000, "from €2,490"]],
  );
  for (const entry of PACKAGES) {
    assert.equal(getTier(entry.tier)?.summary, entry.summary, `${entry.tier}: one source for the words`);
    assert.equal(budgetProblem(entry.priceCents), null, `${entry.tier}: the price is a hold the money side accepts`);
    // The swarm's internal budget is the price divided by the markup.
    assert.equal(internalCapCents(entry.priceCents), Math.floor(entry.priceCents / MARKUP));
  }
  assert.deepEqual(PACKAGES.map((entry) => internalCapCents(entry.priceCents)), [1_992, 7_920, 19_920]);
  assert.deepEqual([ON_REQUEST.name, ON_REQUEST.priceLabel], ["Larger or recurring", "On request"]);
  assert.equal(formatBudget(249_000), "€2,490");
  assert.equal(getTier("DEEP")?.aggressive, true);
  assert.equal(getTier("deep"), null);
  assert.equal(getTier(""), null);
});

test("the Quick scan is never sold as passive: its copy says read-only checks without exploitation", () => {
  const quick = PACKAGES.find((entry) => entry.tier === "RECON");
  const words = [quick.summary, ...quick.contents].join(" ");
  assert.match(words, /light checks/i);
  assert.match(words, /read-only requests only \(GET, HEAD and OPTIONS\)/);
  assert.match(words, /Nothing is exploited and nothing on the site is changed/);
  assert.doesNotMatch(words, /without attacking|passive|does not touch/i);
  for (const entry of [...PACKAGES, ON_REQUEST]) {
    const text = [entry.name, entry.summary, ...entry.contents].join(" ");
    assert.ok(!text.includes(String.fromCharCode(0x2014)), `${entry.name}: no em dash`);
    assert.doesNotMatch(text, /\p{Extended_Pictographic}/u, `${entry.name}: no emoji`);
  }
});

test("a Pentest and a Deep test include one free retest for 30 days after completion, a Quick scan none, and the cards say so", () => {
  assert.equal(RETEST_DAYS, 30);
  assert.deepEqual(PACKAGES.map((entry) => [entry.tier, entry.retestDays]), [["RECON", null], ["PENTEST", 30], ["DEEP", 30]]);
  const finished = new Date("2026-12-03T10:15:00.000Z");
  assert.equal(retestDeadline("PENTEST", finished)?.toISOString(), "2027-01-02T10:15:00.000Z");
  assert.equal(retestDeadline("DEEP", finished)?.toISOString(), "2027-01-02T10:15:00.000Z");
  assert.equal(retestDeadline("RECON", finished), null, "a Quick scan has no retest");
  assert.equal(retestDeadline("PENTEST", null), null, "a test that has not finished has no deadline yet");
  for (const entry of PACKAGES) {
    const named = entry.contents.some((line) => line === "One free retest of the same domain, started within 30 days after the test completes");
    assert.equal(named, entry.retestDays !== null, `${entry.tier}: the card names the retest exactly when the package has one`);
  }
});

test("only a Deep test waits for an expert review, and its card says so and names the call", () => {
  assert.deepEqual(PACKAGES.map((entry) => [entry.tier, entry.expertReview, needsExpertReview(entry.tier)]), [
    ["RECON", false, false],
    ["PENTEST", false, false],
    ["DEEP", true, true],
  ]);
  assert.equal(needsExpertReview("deep"), false, "only the exact tier");
  const deep = packageForTier("DEEP");
  assert.ok(deep.contents.includes("A person on our team reviews every finding before the report is released to you, also for the retest"));
  assert.ok(deep.contents.includes("With the released report, a link to plan a call with us about it"));
  for (const entry of PACKAGES.filter((item) => !item.expertReview)) {
    assert.ok(!entry.contents.some((line) => /review|call/i.test(line)), `${entry.tier}: no review or call is promised`);
  }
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

test("the package prices format as the cards show them", () => {
  assert.equal(formatPrice(24_900), "€249");
  assert.equal(formatPrice(99_000), "€990");
  assert.equal(formatPrice(249_000), "€2,490");
  assert.equal(formatPrice(1_250), "€12.50");
  assert.equal(formatPrice(-500), "-€5");
  assert.equal(testLabel(PACKAGES[2], "example.com"), "Deep test of example.com");
  assert.equal(packageForTier("PENTEST")?.name, "Pentest");
  assert.equal(packageForTier("NOPE"), null);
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

test("progress updates follow the package: 1 for a Quick scan, 2 for a Pentest, 3 for a Deep test", () => {
  assert.deepEqual(briefingThresholds(5_000), [50]);
  assert.deepEqual(briefingThresholds(24_900), [50]);
  assert.deepEqual(briefingThresholds(98_999), [50]);
  assert.deepEqual(briefingThresholds(99_000), [33, 66]);
  assert.deepEqual(briefingThresholds(248_999), [33, 66]);
  assert.deepEqual(briefingThresholds(249_000), [25, 50, 75]);
  assert.deepEqual(briefingThresholds(1_000_000), [25, 50, 75]);
  assert.equal(briefingCount(24_900), 1);
  assert.equal(briefingCount(99_000), 2);
  assert.equal(briefingCount(249_000), 3);
});

test("the stored plan wins over the budget, unless it is not a plan", () => {
  assert.deepEqual(planThresholds({ thresholds: [50], version: 1 }, 249_000), [50]);
  assert.deepEqual(planThresholds({ thresholds: [75, 25, 50, 50] }, 5_000), [25, 50, 75]);
  assert.deepEqual(planThresholds({}, 99_000), [33, 66]);
  assert.deepEqual(planThresholds(null, 5_000), [50]);
  assert.deepEqual(planThresholds({ thresholds: [] }, 5_000), [50]);
  assert.deepEqual(planThresholds({ thresholds: [0, 50] }, 5_000), [50]);
  assert.deepEqual(planThresholds({ thresholds: ["50"] }, 249_000), [25, 50, 75]);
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
  // A €50 hold: 200 cents of internal cost is exactly half the cap.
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
