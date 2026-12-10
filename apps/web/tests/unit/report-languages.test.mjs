// The languages a customer can pick for a report (src/lib/report-languages.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { LANGS } from "../../../../i18n.mjs";
import { LANGUAGES } from "../../src/i18n/config.ts";
import { REPORT_LANGUAGES, isReportLanguage, reportLanguage, reportLanguageName } from "../../src/lib/report-languages.ts";

test("the languages to pick from are the ones the report engine writes in, named as in the language menu of the site", () => {
  assert.deepEqual(REPORT_LANGUAGES.map(({ code }) => code).sort(), LANGS.map(({ code }) => code).sort());
  const menu = LANGUAGES.map(({ locale, name }) => ({ code: locale, name }));
  assert.deepEqual(REPORT_LANGUAGES, menu.filter(({ code }) => isReportLanguage(code)), "in the order of that menu too");
});

test("the first choice that a report comes in counts, otherwise it is English", () => {
  assert.equal(reportLanguage("nl"), "nl");
  assert.equal(reportLanguage(null, "de"), "de", "a form without the choice: the language of the site");
  assert.equal(reportLanguage("pl", "fr"), "fr", "a report does not come in Polish yet");
  assert.equal(reportLanguage("pl"), "en");
  assert.equal(reportLanguage("NL", {}, undefined), "en");
  assert.equal(reportLanguageName("nl"), "Nederlands");
  assert.equal(reportLanguageName("xx"), "xx");
});
