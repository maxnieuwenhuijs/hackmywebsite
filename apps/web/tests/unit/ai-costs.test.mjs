// The AI provider economics behind the admin Costs & margin tool. No database:
// token prices, FX, markup factor and the input parser are pure functions.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  AI_MODELS,
  DEFAULT_USD_EUR_RATE,
  TARGET_FACTOR_MAX,
  TARGET_FACTOR_MIN,
  eurCentsToUsd,
  factorInBand,
  formatFactor,
  formatUsdCents,
  marginCents,
  marginPercent,
  markupFactor,
  modelFor,
  parseTokenUsage,
  recommendedPriceCents,
  tokenCostUsd,
  usableRate,
  usdToEurCents,
} from "../../src/lib/ai-costs.ts";

const ultra = modelFor("orca/orcacyber-ultra-1.0");
const flash = modelFor("orca/orcacyber-flash-1214");
const flashBefore = modelFor("orca/orcacyber-flash-1.0");

// ------------------------------------------------------------------- models

test("the Orca Ultra rates are the published 5/10 USD per million, and 0.75 for cache read", () => {
  assert.ok(ultra);
  assert.equal(ultra.inputUsdPerMillion, 5);
  assert.equal(ultra.outputUsdPerMillion, 10);
  assert.equal(ultra.cacheReadUsdPerMillion, 0.75);
  assert.equal(ultra.contextTokens, 1_000_000);
  assert.match(ultra.sourceUrl ?? "", /orcarouter\.ai/);
  assert.ok(AI_MODELS.some((model) => model.id === "orca/orcacyber-flash-1214"));
  assert.ok(flash);
  assert.equal(flash.inputUsdPerMillion, 1.6);
  assert.equal(flash.outputUsdPerMillion, 3.2);
  assert.equal(flash.cacheReadUsdPerMillion, 0.3);
  assert.equal(flash.contextTokens, 1_048_576);
  assert.match(flash.sourceUrl ?? "", /orcarouter\.ai\/models\/orca\/orcacyber-flash-1214/);
  // The Flash model before 2026-12-16 stays known: runs from before the switch keep their label and prices.
  assert.ok(flashBefore);
  assert.equal(flashBefore.cacheReadUsdPerMillion, 0.15);
  assert.equal(modelFor("does-not-exist"), null);
  assert.equal(modelFor(null), null);
});

test("a model costs here what the worker's own pricing file says", () => {
  // The worker counts a run's cost with pricing.*.json at the root of the repository. An estimate on other rates
  // is wrong for every run: Ultra's cache read once stood at the input rate here, nearly seven times too high.
  for (const [file, id] of [
    ["pricing.orca-ultra.json", "orca/orcacyber-ultra-1.0"],
    ["pricing.orca-flash.json", "orca/orcacyber-flash-1214"],
    ["pricing.json", "orca/orcacyber-flash-1214"],
    ["pricing.deepseek.json", "deepseek-flash"],
  ]) {
    const pricing = JSON.parse(fs.readFileSync(new URL(`../../../../${file}`, import.meta.url), "utf8"));
    const model = modelFor(id);
    assert.equal(pricing.model, id, file);
    assert.ok(model, `${id} is not a model of the cost tool`);
    assert.deepEqual(
      { input: model.inputUsdPerMillion, output: model.outputUsdPerMillion, cacheRead: model.cacheReadUsdPerMillion },
      pricing.ratesPerMillion,
      file,
    );
  }
});

// -------------------------------------------------------------------- costs

test("token cost is input and output at their own rates", () => {
  assert.equal(tokenCostUsd({ input: 1_000_000, output: 0, cacheRead: 0 }, ultra), 5);
  assert.equal(tokenCostUsd({ input: 0, output: 1_000_000, cacheRead: 0 }, ultra), 10);
  assert.equal(tokenCostUsd({ input: 500_000, output: 100_000, cacheRead: 0 }, ultra), 3.5);
  assert.equal(tokenCostUsd({ input: 0, output: 0, cacheRead: 0 }, ultra), 0);
});

test("cache read costs its own rate, and the input rate only when the provider publishes none", () => {
  assert.equal(tokenCostUsd({ input: 0, output: 0, cacheRead: 1_000_000 }, ultra), 0.75);
  assert.equal(tokenCostUsd({ input: 0, output: 0, cacheRead: 1_000_000 }, flash), 0.3);
  assert.equal(tokenCostUsd({ input: 0, output: 0, cacheRead: 1_000_000 }, flashBefore), 0.15);
  assert.equal(tokenCostUsd({ input: 0, output: 0, cacheRead: 1_000_000 }, { ...ultra, cacheReadUsdPerMillion: null }), 5);
});

test("negative and non-finite token counts cannot make a run cheaper", () => {
  assert.equal(tokenCostUsd({ input: -1_000_000, output: 0, cacheRead: 0 }, ultra), 0);
  assert.equal(tokenCostUsd({ input: Number.NaN, output: 0, cacheRead: 0 }, ultra), 0);
});

// ----------------------------------------------------------------------- FX

test("USD converts to whole euro cents at the given rate", () => {
  assert.equal(usdToEurCents(5, 0.92), 460);
  assert.equal(usdToEurCents(3.5, 0.92), 322);
  assert.equal(usdToEurCents(0, 0.92), 0);
  assert.equal(usdToEurCents(-1, 0.92), 0);
  assert.equal(usdToEurCents(1, 0.5), 92, "an unusable rate falls back to the default");
});

test("euro cents convert back to USD at the same rate", () => {
  assert.ok(Math.abs(eurCentsToUsd(460, 0.92) - 5) < 1e-9);
  assert.equal(eurCentsToUsd(0, 0.92), 0);
  assert.equal(eurCentsToUsd(100, 1), 1);
});

test("a usable rate is EUR per USD, not a percentage or a typo", () => {
  assert.equal(usableRate(0.92), 0.92);
  assert.equal(usableRate("0.95"), 0.95);
  assert.equal(usableRate(0.5), null);
  assert.equal(usableRate(92), null);
  assert.equal(usableRate("abc"), null);
  assert.equal(usableRate(DEFAULT_USD_EUR_RATE), DEFAULT_USD_EUR_RATE);
});

// ------------------------------------------------------------------- margin

test("the factor is charged divided by provider cost", () => {
  assert.equal(markupFactor(24_900, 1_992), 12.5);
  assert.equal(markupFactor(24_900, 0), null);
  assert.equal(markupFactor(0, 1_000), 0);
  assert.equal(markupFactor(Number.NaN, 1_000), null);
});

test("the recommended price is the cost times the factor, rounded up to a cent", () => {
  assert.equal(recommendedPriceCents(1_000, 10), 10_000);
  assert.equal(recommendedPriceCents(1_000, TARGET_FACTOR_MAX), 12_500);
  assert.equal(recommendedPriceCents(1, 12.5), 13);
  assert.equal(recommendedPriceCents(0, 10), 0);
  assert.equal(recommendedPriceCents(-1, 10), 0);
});

test("margin is charged minus cost, and the percentage uses charged", () => {
  assert.equal(marginCents(24_900, 1_992), 22_908);
  assert.equal(marginCents(1_000, 2_000), -1_000);
  assert.equal(marginPercent(24_900, 1_992), ((24_900 - 1_992) / 24_900) * 100);
  assert.equal(marginPercent(0, 1_000), null);
  assert.equal(marginPercent(1_000, 1_000), 0);
});

test("the target band is 10x to 12.5x", () => {
  assert.equal(TARGET_FACTOR_MIN, 10);
  assert.equal(TARGET_FACTOR_MAX, 12.5);
  assert.equal(factorInBand(10), true);
  assert.equal(factorInBand(12.5), true);
  assert.equal(factorInBand(9.99), false);
  assert.equal(factorInBand(12.51), false);
  assert.equal(factorInBand(null), false);
});

// ------------------------------------------------------------------- parser

test("token usage accepts both DSH and short field names", () => {
  assert.deepEqual(parseTokenUsage({ input: 1, output: 2, cacheRead: 3 }), { input: 1, output: 2, cacheRead: 3 });
  assert.deepEqual(parseTokenUsage({ inputTokens: 4, outputTokens: 5, cacheReadTokens: 6 }), {
    input: 4,
    output: 5,
    cacheRead: 6,
  });
  assert.deepEqual(parseTokenUsage({ input: 1 }), { input: 1, output: 0, cacheRead: 0 });
  assert.deepEqual(parseTokenUsage({}), { input: 0, output: 0, cacheRead: 0 });
});

test("malformed token usage is refused, not stored as zero", () => {
  assert.equal(parseTokenUsage(null), null);
  assert.equal(parseTokenUsage(undefined), null);
  assert.equal(parseTokenUsage("1000"), null);
  assert.equal(parseTokenUsage([1, 2, 3]), null);
  assert.equal(parseTokenUsage({ input: -1 }), null);
  assert.equal(parseTokenUsage({ input: 1.5 }), null);
  assert.equal(parseTokenUsage({ input: "1000" }), null);
  assert.equal(parseTokenUsage({ input: 1_000_000_000_001 }), null);
  assert.deepEqual(parseTokenUsage({ output: null, input: 1 }), { input: 1, output: 0, cacheRead: 0 });
});

// ---------------------------------------------------------------- formatting

test("USD and factor formatting for the admin table", () => {
  assert.equal(formatUsdCents(500), "$5.00");
  assert.equal(formatUsdCents(123_456), "$1,234.56");
  assert.equal(formatUsdCents(0), "$0.00");
  assert.equal(formatUsdCents(-1), "-$0.01");
  assert.equal(formatFactor(10.04), "10.0x");
  assert.equal(formatFactor(null), "n/a");
});
