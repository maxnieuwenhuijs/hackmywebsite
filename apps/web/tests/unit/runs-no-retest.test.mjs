// The free retest of a Pentest or a Deep test ended on 9 December 2026 (src/lib/retests.ts): nothing offers or
// starts one any more. A completed Pentest offers no retest: no package includes one, no customer text names one,
// the run page has no retest card and there is no server action to start one. A run that was queued as a retest
// before then still meters as the free run it is.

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
const packages = await import("../../src/lib/packages.ts");
const retests = await import("../../src/lib/retests.ts");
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

/** Every .ts and .tsx file under src/, with its comments taken out: history in a comment may name what is gone. */
function codeFiles(dir = path.join(root, "src"), out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) codeFiles(full, out);
    else if (/\.tsx?$/.test(entry.name)) {
      const code = fs
        .readFileSync(full, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
      out.push([path.relative(root, full), code]);
    }
  }
  return out;
}

test("a completed Pentest offers no retest: no package includes one and no card names one", () => {
  for (const gone of ["RETEST_DAYS", "RETEST_LINE", "retestDeadline"]) {
    assert.equal(packages[gone], undefined, `packages.ts no longer exports ${gone}`);
  }
  for (const entry of [...packages.PACKAGES, packages.ON_REQUEST]) {
    assert.ok(!("retestDays" in entry), `${entry.tier ?? entry.name}: no retest days`);
    const words = [entry.name, entry.summary, ...entry.contents].join(" ");
    assert.doesNotMatch(words, /retest|test again|free re/i, `${entry.tier ?? entry.name}: the card names no retest`);
  }
  const pentest = packages.packageForTier("PENTEST");
  assert.deepEqual(pentest.contents, [
    "The full agent swarm, without changing data on the site",
    "Verified findings: every high and critical claim is reproduced before it reaches the report",
    "Sealed final report",
  ]);
  // The cards in every language show the lines of packages.ts by index: English has exactly those lines, and the
  // other locale files hold no key that English lacks (i18n-messages.test.mjs), so no old retest line is left.
  for (const entry of packages.PACKAGES) {
    const lines = [...english].filter(([key]) => key.startsWith(`packages.${entry.tier}.contents.`)).map(([, v]) => v);
    assert.deepEqual(lines, entry.contents, `${entry.tier}: en.json has the card's lines`);
  }
});

test("retests.ts no longer offers or queues a retest: it only meters a run queued before the offer ended", () => {
  assert.deepEqual(Object.keys(retests).sort(), ["meterCents"]);
  const retest = { retestOfRunId: "run_old", chargedCents: 0, internalCostCents: 1_234, customerBudgetCents: 99_000 };
  assert.equal(retests.meterCents(retest), spendCents(1_234, 99_000), "a free run meters with its cost");
  assert.ok(retests.meterCents(retest) > 0);
  const paid = { retestOfRunId: null, chargedCents: 4_200, internalCostCents: 1_234, customerBudgetCents: 99_000 };
  assert.equal(retests.meterCents(paid), 4_200, "a paid run meters with its charge");
});

test("the run page has no retest card and there is no server action or helper that starts a retest", () => {
  assert.equal(fs.existsSync(path.join(root, "src/app/(portal)/assessments/retest-card.tsx")), false);
  const page = source("src/app/(portal)/assessments/[id]/page.tsx");
  assert.doesNotMatch(page, /RetestCard|retest-card|startRetest|data-start-retest|data-retest[^-]|searchParams.*retest/);
  const actions = source("src/app/(portal)/assessments/actions.ts");
  assert.doesNotMatch(actions, /export async function startRetest|queueRetest/);
  const gone = /\b(queueRetest|tellRetestQueued|startRetestAction|retestOffer|RetestCard|RETEST_AUTHORIZATION|retestAuthorizationStatement|RETEST_DAYS|retestDeadline|retestUntil)\b/;
  const files = codeFiles();
  assert.ok(files.length > 50, "the whole of src/ is searched");
  for (const [file, code] of files) {
    assert.doesNotMatch(code, gone, `${file} still uses the free retest`);
  }
});

test("no customer text offers or names a retest, in any language", () => {
  const retired = [
    "portal.dashboard.freeRetest",
    "portal.assessments.freeRetest",
    "portal.newTest.packageNote3",
    "portal.run.retest.",
    "packages.retestLine",
    "packages.PENTEST.contents.3",
    "packages.DEEP.contents.5",
    "notifications.retestQueued.",
  ];
  for (const key of english.keys()) {
    assert.ok(!retired.some((r) => (r.endsWith(".") ? key.startsWith(r) : key === r)), `${key} is retired`);
  }
  assert.doesNotMatch(english.get("home.pricing.text"), /\{days\}/);
  assert.doesNotMatch(english.get("home.faq.cost.a"), /\{days\}/);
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

test("an expert from our team reviews a Deep test, in the card and in the texts around the review", () => {
  const deep = packages.packageForTier("DEEP");
  assert.ok(deep.contents.includes("An expert from our team reviews every finding before the report is released to you"));
  for (const [key, value] of english) {
    assert.doesNotMatch(String(value), /a person on our team|someone (on|from) our team/i, `${key} still says a person`);
    assert.doesNotMatch(String(value), /(?<!expert from )our team (has )?review(s|ed) (the|its|every) finding/i, `${key} names no expert`);
  }
  for (const [key, value] of messages("nl")) {
    assert.doesNotMatch(String(value), /iemand (uit|van) ons team/i, `nl ${key} still says someone`);
    assert.doesNotMatch(String(value), /(?<!expert (uit|van) )ons team (nu )?(de|elke) bevinding/i, `nl ${key} names no expert`);
  }
});
