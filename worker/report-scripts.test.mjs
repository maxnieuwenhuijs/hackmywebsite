// Offline tests of the report scripts themselves (report-pipeline.test.mjs fakes them).
//
// A made-up scan of example.com goes through them and comes out as the report a customer gets. The model is a small
// server in this file, and the home folder is the scan folder: no network, and no key of this computer is read.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { LANGS, translateHtml } from "../i18n.mjs";
import { findOverclaim, withoutOverclaims } from "../no-overclaims.mjs";
import { embeddedPdf } from "../report-kit/pdf.mjs";
import { buildReportHtml } from "./report-pipeline.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

/**
 * A throwaway scan directory with these files, removed when the test ends. A value that is no text becomes JSON.
 * The report takes its style from ../../report-kit, so that goes with it.
 */
function makeScanDir(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hmw-report-scripts-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.cpSync(path.join(REPO_ROOT, "report-kit"), path.join(root, "report-kit"), { recursive: true });
  const dir = path.join(root, "scans", "scan-test");
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
  return dir;
}

const offline = (dir) => ({ HOME: dir, USERPROFILE: dir, DEEPSEEK_API_KEY: "", DEEPSEEK_BASE_URL: "http://127.0.0.1:9" });
const SCAN = { id: "scan-test", url: "https://example.com", host: "example.com", startedAt: Date.UTC(2026, 11, 10, 12), status: "COMPLETE", budgetUsd: 10, spentUsd: 2, steps: 5, mode: "pentest" };

// ------------------------------------------------------------ the whole report

const COMMAND = "node probe.mjs GET https://example.com/api/orders/2 --max 4000";
const ORDER = '{"id":2,"name":"Someone Else","total":"19.95"}';

/** The log of a scan by one agent (runner.mjs): one request, which brings back somebody else's order. */
const EVENTS = [
  { type: "tool_call", callId: "c1", tool: "bash", input: { command: COMMAND } },
  { type: "tool_result", callId: "c1", status: "completed", result: JSON.stringify({ status: 200, finalUrl: "https://example.com/api/orders/2", body: ORDER }, null, 2) },
].map((event) => JSON.stringify(event)).join("\n");

/** Its findings: one the log proves, and one it has nothing about. */
const FINDINGS = [
  { title: "Anyone can read the orders of other customers", severity: "high", status: "CONFIRMED", category: "Access control", request: COMMAND, response: `HTTP 200\n${ORDER}`, evidence: { rows: [{ id: 2, total: "19.95" }], count: 1 }, impact: "Names and amounts.", rootCause: "No check.", fix: "Check the owner." },
  { title: "The guest list may be open", severity: "medium", status: "SUSPECTED", category: "Access control", request: "", response: "", evidence: "The page names a guest list.", impact: "", rootCause: "", fix: "" },
];

/** What the model makes of them. The last sentence says more than was shown. */
const WRITTEN = {
  verdict_title: "Bestellingen liggen open",
  verdict_lede: "Er zijn twee punten.",
  findings: [
    { src_n: [1], title: "Iedereen leest bestellingen van anderen", where: "/api/orders/2", sev: "hoog", status: "bevestigd", ease: 5, impact: 4, lede: "De bestelling van een ander opent zonder inlog.", risk: "Namen liggen op straat.", fix: "Vraag om een inlog.", cause: "Geen controle.", solution: "Controleer de eigenaar.", note: "Open voor iedereen." },
    { src_n: [2], title: "De gastenlijst ligt mogelijk open", where: "/gasten", sev: "middel", status: "vermoedelijk", status_note: "Niet herhaald.", ease: 3, impact: 3, lede: "De pagina noemt een gastenlijst.", risk: "Een aanvaller kan gegevens van gasten ophalen.", fix: "Kijk wie erbij kan.", cause: "Onbekend.", solution: "Sluit de lijst af.", note: "Niet aangetoond." },
  ],
  plan: { vandaag: [{ title: "Sluit de bestellingen af", text: "Begin hier.", refs: [1], effort: "klein" }], week: [], maand: [] },
};

async function fakeModel(t) {
  const server = http.createServer((request, response) => {
    request.resume();
    request.on("end", () => response.end(JSON.stringify({ model: "deepseek-flash", usage: {}, choices: [{ message: { content: JSON.stringify(WRITTEN) } }] })));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test("a scan by one agent becomes a report: with its proof, without empty boxes, and never dark", async (t) => {
  const dir = makeScanDir(t, { "scan.json": SCAN, "findings.json": { findings: FINDINGS, tested: [] }, "events.jsonl": EVENTS });
  const { published, reasons, html } = await buildReportHtml({
    scanDir: dir,
    lang: "nl",
    log: () => {},
    env: { ...offline(dir), DEEPSEEK_API_KEY: "test", DEEPSEEK_BASE_URL: await fakeModel(t) },
  });
  assert.deepEqual([published, reasons], [true, []], "the sentence that says too much does not hold the report up");
  assert.match(html, /Een aanvaller kan mogelijk gegevens van gasten ophalen\./);

  // The request in the log proves the first point. Nothing proves the second.
  const verdicts = JSON.parse(fs.readFileSync(path.join(dir, "verification.json"), "utf8")).findings;
  assert.deepEqual(verdicts.map((verdict) => [verdict.verdict, verdict.recommendedStatus]), [["supported", "bevestigd"], ["unsupported", "vermoedelijk"]]);

  const boxes = [...html.matchAll(/<h5>([^<]*)<\/h5><div class="code-wrap"><pre class="code">([^<]*)<\/pre>/g)].map(([, title, text]) => [title, text.replaceAll("&quot;", '"')]);
  assert.deepEqual(boxes, [["Verzoek", "GET https://example.com/api/orders/2"], ["Antwoord van de server", `HTTP 200\n${ORDER}`]]);
  assert.match(html, /The page names a guest list\./, "what the agent wrote about the second point is there as text");
  assert.doesNotMatch(html, /<pre class="code"><\/pre>/, "no empty box");
  assert.doesNotMatch(html, /agent-report/i);

  assert.match(html, /<meta name="color-scheme" content="only light">/);
  assert.doesNotMatch(html, /prefers-color-scheme|data-theme/, "no dark mode, and no button for it");

  // The report opens with its scroll intro (report-kit/story.mjs): one point is high, so that is its tone.
  assert.match(html, /<section class="story" data-story data-tone="hoog" data-level="1" aria-label="Samenvatting in beeld"/);
  assert.ok(html.indexOf("<!-- story:end -->") < html.indexOf('<header class="topbar">'), "the intro stands in front of the report");
  assert.match(html, /<span data-story-count="2">2<\/span>/, "with the number of points of the report under it");
  assert.deepEqual([...html.matchAll(/class="story__scene" data-scene="([a-z]+)"/g)].map((match) => match[1]), ["intro", "count", "verdict", "spotlight", "plan", "outro"], "no scene for repelled attacks: this scan has none");
  assert.ok(html.includes("@keyframes story-progress") && html.includes("function initStory"), "and its styles and script are inside the file");

  // The typesetter ran last (report-kit/pdf.mjs): the report carries its PDF document, named after the site.
  const pdf = embeddedPdf(html);
  assert.equal(pdf?.name, "hackmywebsite-example.com.pdf");
  assert.equal(Buffer.from(pdf.bytes.subarray(0, 5)).toString("latin1"), "%PDF-");
});

// --------------------------------------------------------------- the languages

/** A point with every field filled in. What a customer or a model would write starts with "Qx". */
const point = (severity, status, n) => ({
  source: { title: `Qx ${n}`, severity, status: "CONFIRMED", request: "GET /qx", response: "Qx", evidence: "Qx", impact: "Qx", rootCause: "Qx", fix: "Qx" },
  written: { src_n: [n], title: `Qx ${n}`, where: "/qx", sev: { critical: "kritiek", high: "hoog", medium: "middel", low: "laag", info: "info" }[severity], status, status_note: "Qx", ease: n, impact: n, lede: "Qx", risk: "Qx", fix: "Qx", cause: "Qx", solution: "Qx", note: "Qx" },
});

/** The report maker by itself, on a scan folder that already holds the texts of the model. */
function makeReport(dir, lang) {
  // --force: no audit, because what this report says is no real text.
  const built = spawnSync(process.execPath, [path.join(REPO_ROOT, "report_kit_build.mjs"), dir, "--lang", lang, "--force"], { cwd: REPO_ROOT, env: { ...process.env, ...offline(dir) }, encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  assert.match(built.stdout, /"story": true/, `the ${lang} report has its intro`);
  return fs.readFileSync(path.join(dir, `rapport.${lang}.src.html`), "utf8");
}

/** The fixed texts of a report in this language: what one reads or hears, without code and without "Qx". */
function fixedTexts(dir, lang) {
  const html = makeReport(dir, lang).replace(/<!--[\s\S]*?-->|<(script|style|pre|code)\b[\s\S]*?<\/\1>/g, "");
  assert.match(html, new RegExp(`<html lang="${lang}">[\\s\\S]*<section class="story" data-story `), "its words are among the fixed texts that are checked");
  return [...html.matchAll(/\b(?:aria-label|title|alt|content|data-label-open|data-label-closed|data-x-labels|data-y-labels)="([^"]*)"|>([^<>]+)</g)]
    .map(([, attribute, text]) => (attribute ?? text).replace(/\s+/g, " ").trim())
    .filter((text) => /\p{L}{2,}/u.test(text) && !/Qx|\/qx/.test(text));
}

test("every fixed text of a report is in the language of that report", (t) => {
  // Not in any language, or the same word in two of them.
  const same = new Set(["width=device-width,initial-scale=1", "only light", "noindex,nofollow", "hackmywebsite", ".ai", "hackmywebsite.ai", "example.com", "https://example.com",
    "Info", "info", "Scan", "Zones", "Alle", "Ernst", "Datum", "Date", "Sections"]);
  const points = [point("critical", "bevestigd", 1), point("high", "deels_bevestigd", 2), point("medium", "vermoedelijk", 3), point("low", "bevestigd", 4), point("info", "bevestigd", 5)];
  for (const chosen of [points, []]) {
    const job = { title: "Qx", text: "Qx", refs: [1], effort: "klein" };
    const written = {
      verdict_title: "Qx", verdict_lede: "Qx", alert_title: "", alert_text: "Qx", findings: chosen.map((entry) => entry.written),
      ...(chosen.length ? { plan: { vandaag: [job], week: [job], maand: [job] }, good: [{ title: "Qx", text: "Qx", proof: "Qx" }], limits: [{ title: "Qx", text: "Qx" }], glossary: [{ id: "qx", term: "Qx", def: "Qx" }], next_title: "Qx", next_text: "Qx" } : {}),
    };
    const dir = makeScanDir(t, {
      "scan.json": chosen.length ? { ...SCAN, status: "BUDGET_EXHAUSTED", spentUsd: 10 } : { ...SCAN, aggressive: true },
      "findings.json": { findings: chosen.map((entry) => entry.source), tested: [] },
      "verification.json": { phase: "copy", builtAt: new Date(SCAN.startedAt).toISOString(), summary: { supported: 1, partial: 1, unsupported: 1 }, findings: [] },
      ...Object.fromEntries(LANGS.flatMap(({ code }) => [
        [`content.${code}.json`, written],
        [`advice.${code}.json`, { headline: "Qx", summary: "Qx", limits: "Qx", model: "qx", items: [{ title: "Qx", what: "Qx", why: "Qx", expected: "Qx" }] }],
      ])),
    });
    const texts = new Map(LANGS.map(({ code }) => [code, fixedTexts(dir, code)]));
    assert.ok(texts.get("nl").length > 60, "the texts of the report were found");
    for (const { code } of LANGS) {
      for (const other of ["nl", "en"].filter((language) => language !== code)) {
        const left = texts.get(code).filter((text) => texts.get(other).includes(text) && !same.has(text));
        assert.deepEqual([...new Set(left)], [], `a text of the ${code} report is the one of the ${other} report`);
      }
    }
  }
});

test("a text of the report is translated once, as a whole, and what a site answered is not", () => {
  assert.equal(translateHtml('<a href="#inhoud">Naar de inhoud</a>', "fr"), '<a href="#inhoud">Aller au contenu</a>', "the Dutch 'Alle' in 'Aller' stays");
  assert.equal(translateHtml("<button>Alle <b>3</b></button>", "it"), "<button>Tutti <b>3</b></button>");
  assert.equal(translateHtml("<p>Alle pagine manca un controllo.</p>", "it"), "<p>Alle pagine manca un controllo.</p>", "an Italian sentence of the model");
  assert.equal(translateHtml('<pre class="code">Datum</pre><i data-sev="kritiek">Datum</i>', "fr"), '<pre class="code">Datum</pre><i data-sev="kritiek">Date</i>');
});

// -------------------------------------------------------------- the step plan

test("the step plan leads to the right point, also when the report merged findings", (t) => {
  // Five findings become three points: 4 went into 2, and 5 into 1. The plan of the model names the findings.
  const found = [point("medium", "bevestigd", 3), point("high", "bevestigd", 4), point("low", "bevestigd", 2), point("high", "bevestigd", 4), point("medium", "bevestigd", 3)];
  const written = [[1, 5], [2, 4], [3]].map((src_n) => ({ ...found[src_n[0] - 1].written, title: `Qx ${src_n.join(" and ")}`, src_n }));
  const job = (refs) => ({ title: "Qx", text: "Qx", refs, effort: "klein" });
  const dir = makeScanDir(t, {
    "scan.json": SCAN,
    "findings.json": { findings: found.map((entry) => entry.source), tested: [] },
    "content.nl.json": { verdict_title: "Qx", verdict_lede: "Qx", findings: written, plan: { vandaag: [job([2, 4])], week: [job([3, 5, "1", 5])], maand: [job([9]), job()] } },
  });
  const html = makeReport(dir, "nl");
  const points = [...html.matchAll(/<details class="finding" id="punt-\d+" data-finding data-n="(\d+)"[\s\S]*?<span class="finding__title">([^<]*)</g)].map(([, n, title]) => `${n}: ${title}`);
  assert.deepEqual(points, ["1: Qx 2 and 4", "2: Qx 1 and 5", "3: Qx 3"], "the points of the report, by urgency");

  const tasks = [...html.matchAll(/<p class="task__meta">([\s\S]*?)<\/p>/g)].map(([, line]) => ({
    solves: line.includes("Lost op"),
    points: [...line.matchAll(/data-open="(\d+)" aria-label="Bekijk punt (\d+)">(\d+)<\/button>/g)].map(([, opens, label, shown]) => new Set([opens, label, shown]).size === 1 ? Number(opens) : "not the same number"),
  }));
  assert.deepEqual(tasks, [
    { solves: true, points: [1] },
    { solves: true, points: [2, 3] },
    { solves: false, points: [] },
    { solves: false, points: [] },
  ], "every point once, and a number that is in no point leads nowhere");
});

// ------------------------------------------------------------ saying too much

test("a sentence that says more than was shown gets a word of doubt", () => {
  for (const [lang, text, softer] of [
    ["nl", "Een aanvaller kan van elk adres de gegevens ophalen. Dat is erg.", "Een aanvaller kan mogelijk van elk adres de gegevens ophalen. Dat is erg."],
    ["nl", "Dat is erg; de website toont klantgegevens.", "Dat is erg; mogelijk: de website toont klantgegevens."],
    ["nl", "API geeft klantgegevens terug.", "Mogelijk: API geeft klantgegevens terug."],
    ["en", "An attacker can read customer data.", "An attacker might be able to read customer data."],
    ["en", "The server returns data of other customers", "Possibly: the server returns data of other customers"],
  ]) {
    assert.ok(findOverclaim(text), text);
    assert.equal(withoutOverclaims(text, lang).toLowerCase(), softer.toLowerCase());
    assert.equal(findOverclaim(withoutOverclaims(text, lang)), undefined, softer);
  }
  for (const careful of ["Een aanvaller kan geen gegevens lezen.", "Een aanvaller kan mogelijk gegevens lezen.", "An attacker might read customer data.", "De pagina laadt traag.", ""]) {
    assert.equal(withoutOverclaims(careful, "nl"), careful);
  }
});
