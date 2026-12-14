// The legal documents of /legal (src/lib/legal): the Dutch text and its English counterpart keep the same
// shape, so "article 16.5" is the same clause in both, and the articles other documents and the order statement
// refer to by number are where they are said to be.

import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptableUseEn } from "../../src/lib/legal/acceptable-use.en.ts";
import { acceptableUseNl } from "../../src/lib/legal/acceptable-use.nl.ts";
import { cookiesEn } from "../../src/lib/legal/cookies.en.ts";
import { cookiesNl } from "../../src/lib/legal/cookies.nl.ts";
import { dataProcessingEn } from "../../src/lib/legal/data-processing.en.ts";
import { dataProcessingNl } from "../../src/lib/legal/data-processing.nl.ts";
import { disclaimerEn } from "../../src/lib/legal/disclaimer.en.ts";
import { disclaimerNl } from "../../src/lib/legal/disclaimer.nl.ts";
import { privacyEn } from "../../src/lib/legal/privacy.en.ts";
import { privacyNl } from "../../src/lib/legal/privacy.nl.ts";
import { referralTermsEn } from "../../src/lib/legal/referral-terms.en.ts";
import { referralTermsNl } from "../../src/lib/legal/referral-terms.nl.ts";
import { termsEn } from "../../src/lib/legal/terms.en.ts";
import { termsNl } from "../../src/lib/legal/terms.nl.ts";
import { testingAuthorisationEn } from "../../src/lib/legal/testing-authorisation.en.ts";
import { testingAuthorisationNl } from "../../src/lib/legal/testing-authorisation.nl.ts";
import { AGREEMENT_EFFECTIVE, AGREEMENT_VERSION } from "../../src/lib/legal/version.ts";

const DOCUMENTS = {
  terms: [termsNl, termsEn],
  "testing-authorisation": [testingAuthorisationNl, testingAuthorisationEn],
  "acceptable-use": [acceptableUseNl, acceptableUseEn],
  "data-processing": [dataProcessingNl, dataProcessingEn],
  privacy: [privacyNl, privacyEn],
  cookies: [cookiesNl, cookiesEn],
  disclaimer: [disclaimerNl, disclaimerEn],
  "referral-terms": [referralTermsNl, referralTermsEn],
};

/** What kind of clause this is, and how many list items or table cells it has. */
function shape(clause) {
  if (typeof clause === "string") return "text";
  if ("items" in clause) return `list of ${clause.items.length}`;
  return `table of ${clause.table.head.length} by ${clause.table.rows.length}`;
}

/** Every string of a document, with a name for the failure message. */
function* strings(text) {
  yield ["title", text.title];
  yield ["summary", text.summary];
  for (const [index, paragraph] of (text.preamble ?? []).entries()) yield [`preamble ${index + 1}`, paragraph];
  for (const [a, article] of text.articles.entries()) {
    yield [`article ${a + 1} title`, article.title];
    for (const [c, clause] of article.clauses.entries()) {
      const name = `${a + 1}.${c + 1}`;
      if (typeof clause === "string") {
        yield [name, clause];
        continue;
      }
      yield [name, clause.text];
      if ("items" in clause) for (const item of clause.items) yield [`${name} item`, item];
      else for (const cell of [...clause.table.head, ...clause.table.rows.flat()]) yield [`${name} cell`, cell];
    }
  }
}

test("the Dutch and the English text of every document have the same articles, clauses, lists and tables", () => {
  for (const [slug, [nl, en]] of Object.entries(DOCUMENTS)) {
    assert.equal(en.articles.length, nl.articles.length, `${slug}: the same number of articles`);
    assert.equal(en.preamble?.length ?? 0, nl.preamble?.length ?? 0, `${slug}: the same preamble`);
    for (const [index, article] of nl.articles.entries()) {
      assert.deepEqual(
        en.articles[index].clauses.map(shape),
        article.clauses.map(shape),
        `${slug}, article ${index + 1} ("${article.title}" / "${en.articles[index].title}")`,
      );
    }
  }
});

test("no document has an empty string, an em dash or an emoji", () => {
  for (const [slug, texts] of Object.entries(DOCUMENTS)) {
    for (const text of texts) {
      for (const [name, value] of strings(text)) {
        assert.ok(value.trim().length > 0, `${slug} ${name}: empty`);
        assert.ok(!value.includes(String.fromCharCode(0x2014)), `${slug} ${name}: em dash`);
        assert.doesNotMatch(value, /\p{Extended_Pictographic}/u, `${slug} ${name}: emoji`);
      }
    }
  }
});

test("the Dutch text spells its diaereses: no 'beeindig' or 'geinformeerd' left from a keyboard without them", () => {
  for (const [slug, [nl]] of Object.entries(DOCUMENTS)) {
    for (const [name, value] of strings(nl)) {
      assert.doesNotMatch(value, /beeindig|geinformeerd|reele|financiele|ideeen|geintegreerd/i, `${slug} ${name}`);
    }
  }
});

test("the articles of the general terms that other documents and the order statement name are where they say", () => {
  const titles = (text) => text.articles.map((article) => article.title);
  // Article 7: the risks of a test. 12: reports from third parties. 16: liability. 17: indemnity. 21: final provisions.
  for (const [number, nl, en] of [
    [7, /Risico/, /Risks/],
    [12, /Meldingen van derden/, /third parties/i],
    [16, /Aansprakelijkheid/, /Liability/],
    [17, /Vrijwaring/, /Indemnity|Indemnification/],
    [21, /Slotbepalingen/, /Final provisions/],
  ]) {
    assert.match(titles(termsNl)[number - 1], nl, `Dutch terms, article ${number}`);
    assert.match(titles(termsEn)[number - 1], en, `English terms, article ${number}`);
  }
  assert.equal(termsNl.articles.length, 21);
});

test("the liability article keeps its cap, its exclusions and its exception for intent", () => {
  const liability = (text) => [...strings({ ...text, articles: [text.articles[15]], preamble: [] })].map(([, value]) => value).join(" ");
  assert.match(liability(termsNl), /opzet of bewuste roekeloosheid/);
  assert.match(liability(termsEn), /intent or wilful recklessness/);
  assert.match(liability(termsNl), /directe schade/);
  assert.match(liability(termsEn), /direct damage/);
});

test("the agreement has a version and a day it took effect", () => {
  assert.match(AGREEMENT_VERSION, /^\d+\.\d+$/);
  assert.match(AGREEMENT_EFFECTIVE, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(!Number.isNaN(new Date(`${AGREEMENT_EFFECTIVE}T12:00:00Z`).getTime()));
});

// The referral programme: 20% of net received revenue, 20% of the clean fee on a clean run, new
// customers only within 12 months from the first paid test, and a monthly payout from €50.
test("the referral terms state the fee rule, the window, the exclusions and the payout", () => {
  const flat = (text) => [...strings(text)].map(([, value]) => value).join(" ");
  const en = flat(referralTermsEn);
  const nl = flat(referralTermsNl);
  for (const pattern of [
    /20% of the net received revenue/,
    /excluding VAT/,
    /clean fee we keep of that test's package/,
    /20% of the clean fee/,
    /clean fee/,
    /12 calendar months from the first paid test/,
    /Only new customers count/,
    /self-referral/,
    /hackmywebsite\.ai\/r\/<code>/,
    /hmw_ref/,
    /90 days/,
    /once a month/,
    /at least €50/,
    /manually/,
    /never attributed to that referrer/,
    /employee, agent or partner/,
    /No fee is due on a test that costs nothing/,
  ]) {
    assert.match(en, pattern, `referral terms (en) lacks ${pattern}`);
  }
  for (const pattern of [
    /20% van de netto ontvangen omzet/,
    /exclusief btw/,
    /20% van de clean fee/,
    /12 kalendermaanden vanaf de eerste betaalde test/,
    /Alleen nieuwe klanten tellen/,
    /zelfverwijzing/,
    /hackmywebsite\.ai\/r\/<code>/,
    /hmw_ref/,
    /90 dagen/,
    /één keer per maand/,
    /minstens €50/,
    /handmatig/,
    /nooit aan die verwijzer toegerekend/,
    /geen werknemer, agent of partner/,
    /Geen vergoeding is verschuldigd over een test die niets kost/,
  ]) {
    assert.match(nl, pattern, `verwijzingsvoorwaarden (nl) lacks ${pattern}`);
  }
});

test("the cookie statement names hmw_ref and the privacy statement the referral programme", () => {
  const flat = (text) => [...strings(text)].map(([, value]) => value).join(" ");
  for (const [name, text] of [["cookies en", cookiesEn], ["cookies nl", cookiesNl]]) {
    const body = flat(text);
    assert.match(body, /hmw_ref/, `${name}: the cookie`);
    assert.match(body, /hackmywebsite\.ai\/r\/\.\.\./, `${name}: where the cookie is set`);
    assert.match(body, /90 (days|dagen)/, `${name}: how long the cookie lasts`);
    assert.match(body, /new account|nieuw account/, `${name}: what the cookie is for`);
  }
  for (const [name, text] of [["privacy en", privacyEn], ["privacy nl", privacyNl]]) {
    const body = flat(text);
    assert.match(body, /referrer|verwijzer/, `${name}: the referrer`);
    assert.match(body, /payout|uitbetalingsgegevens/, `${name}: payout records`);
    assert.match(body, /name and email address|naam en e-mailadres/, `${name}: the referrer's name and email`);
  }
});
