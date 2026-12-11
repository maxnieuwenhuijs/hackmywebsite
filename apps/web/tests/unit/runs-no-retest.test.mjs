// The free retest of a Pentest or a Deep test ended on 9 December 2026, by decision of the owner (src/lib/retests.ts):
// no text a customer reads may offer one. A run that was queued as a retest before then still meters as the free
// run it is.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const source = (file) => fs.readFileSync(path.join(root, file), "utf8");
const { PACKAGES } = await import("../../src/lib/packages.ts");
const { meterCents } = await import("../../src/lib/retests.ts");
const { spendCents } = await import("../../src/lib/assessments.ts");

function flatten(node, trail = "", out = new Map()) {
  for (const [key, value] of Object.entries(node)) {
    const p = trail ? `${trail}.${key}` : key;
    if (value && typeof value === "object") flatten(value, p, out);
    else out.set(p, value);
  }
  return out;
}
const messages = (lang) => flatten(JSON.parse(source(`messages/${lang}.json`)));
const english = messages("en");

test("no customer text offers or names a retest, in any language", () => {
  // The staff console (admin.) is no customer text: it still names the free retests queued before the offer ended.
  // The sample report tells a reader to test a fix again, in those words: "retest" would read as an offer.
  const ownWord = { hi: /रीटेस्ट/, it: /\britest/i, ja: /再テスト/, nl: /hertest/i, zh: /复测/ };
  const files = fs.readdirSync(path.join(root, "messages")).filter((f) => f.endsWith(".json"));
  assert.equal(files.length, 31, "every language is checked");
  for (const file of files) {
    const lang = file.replace(/\.json$/, "");
    for (const [key, value] of messages(lang)) {
      const text = String(value);
      assert.ok(!text.includes("{retest,"), `${file} ${key} still selects on a retest`);
      if (key.startsWith("admin.")) continue;
      for (const word of [/\bre-?test/i, ownWord[lang]].filter(Boolean)) {
        assert.doesNotMatch(text, word, `${file} ${key} names a retest`);
      }
    }
  }
  assert.doesNotMatch(source("src/lib/sample-report.ts"), /\bre-?test/i, "the sample report names no retest");
});

test("a free retest from before meters with its cost, a paid run with its charge", () => {
  const retest = { retestOfRunId: "run_old", chargedCents: 0, internalCostCents: 1_234, customerBudgetCents: 99_000 };
  assert.ok(spendCents(1_234, 99_000) > 0);
  assert.equal(meterCents(retest), spendCents(1_234, 99_000));
  const paid = { retestOfRunId: null, chargedCents: 4_200, internalCostCents: 1_234, customerBudgetCents: 99_000 };
  assert.equal(meterCents(paid), 4_200);
});

test("the package cards show the lines of packages.ts, and none names a retest", () => {
  for (const entry of PACKAGES) {
    const lines = [...english].filter(([key]) => key.startsWith(`packages.${entry.tier}.contents.`)).map(([, line]) => line);
    assert.deepEqual(lines, entry.contents, `${entry.tier}: en.json has the card's lines`);
    assert.doesNotMatch([entry.name, entry.summary, ...entry.contents].join(" "), /\bre-?test/i, `${entry.tier}: the card names no retest`);
  }
});
