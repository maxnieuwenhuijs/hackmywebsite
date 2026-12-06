// The translator: a key missing in a locale falls back to English, a key missing everywhere
// shows its path, a broken translation falls back to English, and ICU plurals work.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createTranslator, withFallback } from "../../src/i18n/core.ts";

const en = { footer: { tagline: "Authorized assessments only.", pricing: "Pricing" }, runs: { count: "{count, plural, one {# run} other {# runs}} on {host}" } };
const de = { footer: { pricing: "Preise" }, runs: { count: "{count, plural, one {# Test} other {# Tests" } };

test("a key missing in the locale shows the English text", () => {
  const t = createTranslator("de", de, en);
  assert.equal(t("footer.pricing"), "Preise");
  assert.equal(t("footer.tagline"), "Authorized assessments only.");
  assert.equal(createTranslator("de", de, en, "footer")("tagline"), "Authorized assessments only.");
});

test("a key missing everywhere shows its path and a broken message falls back to English", () => {
  const t = createTranslator("de", de, en);
  assert.equal(t("footer.nothing"), "footer.nothing");
  assert.equal(t("runs.count", { count: 2, host: "example.com" }), "2 runs on example.com");
});

test("ICU plurals and placeholders", () => {
  const t = createTranslator("en-GB", en, en);
  assert.equal(t("runs.count", { count: 1, host: "a.test" }), "1 run on a.test");
  assert.equal(t("runs.count", { count: 3, host: "a.test" }), "3 runs on a.test");
});

test("merging keeps every English key and only English keys", () => {
  const merged = withFallback({ ...de, extra: "x" }, en);
  assert.equal(merged.footer.pricing, "Preise");
  assert.equal(merged.footer.tagline, "Authorized assessments only.");
  assert.equal(merged.extra, undefined);
});
