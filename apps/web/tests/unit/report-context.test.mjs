// The context a customer takes out of their previous report: the host rule (a report of
// www.example.com belongs to example.com), what the server accepts, and the 90-day window.
// Pure: no browser, no database.

import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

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

const {
  CONTEXT_MAX_AGE_DAYS,
  MAX_CONTEXT_JSON_CHARS,
  isReportContextFresh,
  normalizeHost,
  reportContextMatchesHost,
  sanitizeReportContext,
} = await import("../../src/lib/report-context.ts");

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
const reportDate = new Date(now - 2 * DAY).toISOString();
const base = {
  version: 1,
  source: "sealed",
  runId: "cmxonj380000o01s8pb305229",
  host: "www.ikmaakwebbys.nl",
  reportDate,
  story: { title: "Titel", lede: "Lede" },
  findings: [{ title: "Adminlogin mist lockout", severity: "high", status: "CONFIRMED", endpoint: "/admin" }],
  findingsTotal: 1,
  advice: null,
  limits: [],
};

test("a report of www.example.com belongs to example.com, in either direction", () => {
  assert.equal(normalizeHost("WWW.IkmaakWebbys.nl."), "ikmaakwebbys.nl");
  // the case from the new-test form: the report says www.…, the chosen domain is bare
  assert.equal(reportContextMatchesHost({ host: "www.ikmaakwebbys.nl" }, "ikmaakwebbys.nl"), true);
  // the other way round: a run recorded the bare host, the report says www.
  assert.equal(reportContextMatchesHost({ host: "ikmaakwebbys.nl" }, "www.ikmaakwebbys.nl"), true);
  // an already normalised context still matches
  assert.equal(reportContextMatchesHost({ host: "ikmaakwebbys.nl" }, "ikmaakwebbys.nl"), true);
  // another host never matches, with or without www.
  assert.equal(reportContextMatchesHost({ host: "www.poortgenoten.nl" }, "ikmaakwebbys.nl"), false);
  assert.equal(reportContextMatchesHost({ host: "poortgenoten.nl" }, "ikmaakwebbys.nl"), false);
  assert.equal(reportContextMatchesHost({ host: "www.ikmaakwebbys.nl" }, ""), false);
});

test("the server accepts the form's context again, with the host without www. and no stray fields", () => {
  const cleaned = sanitizeReportContext(
    JSON.stringify({ ...base, extra: "junk", findings: [{ title: "A", severity: "nonsense", status: "nope", endpoint: "/a", evidence: "secret" }] }),
  );
  assert.ok(cleaned);
  assert.equal(cleaned.host, "ikmaakwebbys.nl");
  assert.equal(cleaned.source, "sealed");
  assert.equal(cleaned.runId, base.runId);
  assert.equal(cleaned.findings[0].severity, "info");
  assert.equal(cleaned.findings[0].status, "SUSPECTED");
  assert.ok(!JSON.stringify(cleaned).includes("secret"));
  assert.ok(!JSON.stringify(cleaned).includes("junk"));
  // A report from an upload carries no run id, even when the form sends one.
  assert.equal(sanitizeReportContext({ ...base, source: "upload" })?.runId, undefined);
  // Nothing usable in, nothing out.
  assert.equal(sanitizeReportContext("nope"), null);
  assert.equal(sanitizeReportContext({ host: "" }), null);
  assert.equal(sanitizeReportContext({ ...base, findings: [], story: { title: "", lede: "" } }), null);
  // Too much for one form field is refused rather than trimmed to something else.
  assert.equal(sanitizeReportContext({ ...base, findings: Array.from({ length: 5000 }, () => ({ title: "x".repeat(240), severity: "high", status: "CONFIRMED", endpoint: "/x" })) }), null);
  assert.ok(MAX_CONTEXT_JSON_CHARS > 0);
});

test("a context is usable for 90 days, and only for real dates that are not in the future", () => {
  assert.equal(CONTEXT_MAX_AGE_DAYS, 90);
  assert.equal(isReportContextFresh({ reportDate }), true);
  assert.equal(isReportContextFresh({ reportDate: new Date(now - 89 * DAY).toISOString() }), true);
  assert.equal(isReportContextFresh({ reportDate: new Date(now - 91 * DAY).toISOString() }), false);
  assert.equal(isReportContextFresh({ reportDate: new Date(now + 2 * DAY).toISOString() }), false);
  assert.equal(isReportContextFresh({ reportDate: "geen datum" }), false);
  assert.equal(isReportContextFresh(null), false);
});
