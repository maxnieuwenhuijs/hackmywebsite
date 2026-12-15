// Offline tests of the typesetter: report-kit/pdf.mjs and the code under report-kit/pdf/.
//
// The typesetter sets a finished report as a PDF document and puts that inside the report file. It
// writes no sentence of its own, so what is tested here is the document: that it is a whole PDF,
// that every finding of the report is in it, that the same report gives the same file, and that a
// report it cannot set is left exactly as it was. report-pipeline.test.mjs tests the step around it.
//   node --test worker/report-pdf.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { LANGS, translateHtml } from "../i18n.mjs";
import { MAX_REPORT_BYTES, PDF_BLOCK_ID, PDF_LANGS, PdfError, RULES, embedPdf, embeddedPdf, makePdf, pdfName, withoutPdf } from "../report-kit/pdf.mjs";
import { factsFromHtml, stripStory } from "../report-kit/story.mjs";
import { buildReportHtml } from "./report-pipeline.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const KIT = path.join(REPO_ROOT, "report-kit");
const CLI = path.join(KIT, "pdf.mjs");
const DATE = new Date(Date.UTC(2027, 0, 1, 10));
const example = fs.readFileSync(path.join(KIT, "voorbeeld.html"), "utf8");

/** The example report in another language, as report_kit_build.mjs makes it. */
const inLanguage = (code) => (code === "nl" ? example : translateHtml(example, code).replace('<html lang="nl">', `<html lang="${code}">`));
const same = (a, b) => Buffer.from(a).equals(Buffer.from(b));
/** Words without the spaces between them: a title may run over two lines of a page. */
const squash = (value) => String(value).replace(/\s+/g, "");
const wordsOf = (made) => squash(made.text.join(" "));
const refused = (code, message = /./) => (error) => error instanceof PdfError && error.code === code && message.test(error.message);

/**
 * What can be read from the file without a PDF reader. The writer puts every object in the clear
 * and packs only the streams, so the pages and the places links lead to can be counted.
 */
function shapeOf(bytes) {
  const file = Buffer.from(bytes).toString("latin1");
  const pageIds = [...file.matchAll(/(\d+) 0 obj\n<< \/Type \/Page \/Parent/g)].map((match) => Number(match[1]));
  const targets = [...file.matchAll(/\/Dest \[(\d+) 0 R \/XYZ/g)].map((match) => Number(match[1]));
  // every name in the file, outside the packed streams and outside the words of titles
  const bare = file.replace(/stream\n[\s\S]*?\nendstream/g, "").replace(/\((?:\\.|[^\\()])*\)/g, "()").replace(/<[0-9A-Fa-f]*>/g, "<>");
  const names = [...new Set([...bare.matchAll(/\/[^\s/<>[\]()]+/g)].map((match) => match[0]))].sort();
  return { file, pageIds, targets, names };
}

/**
 * Every name a document may hold: pages, fonts, drawings, bookmarks and links to its own pages. A PDF
 * can also hold an address, an action, a script, a form or an attached file, each under a name of its
 * own (URI, A, AA, OpenAction, JavaScript, Launch, AcroForm, EmbeddedFiles). None of those is here, so
 * a change that makes the writer write one fails this list first.
 */
const PLAIN_NAMES = new Set(
  ("Annot Annots Ascent Author BBox BaseFont Border CIDFontType2 CIDSystemInfo CIDToGIDMap CapHeight Catalog Contents Count CreationDate Creator DW "
    + "DescendantFonts Descent Dest DisplayDocTitle Encoding Filter First Flags FlateDecode Font FontBBox FontDescriptor FontFile2 FontName Form ID "
    + "Identity Identity-H Info ItalicAngle Kids Lang Last Length Length1 Link MediaBox ModDate Next Ordering Outlines Page Pages Parent Prev Producer "
    + "Rect Registry Resources Root Size StemV Subject Subtype Supplement Title ToUnicode Type Type0 ViewerPreferences W XHeight XObject XYZ").split(" "),
);
/** A name of the list, the number of a font or a drawing on a page, or the name of a font cut to the letters used. */
const isPlainName = (name) => PLAIN_NAMES.has(name.slice(1)) || /^\/[FX]\d+$/.test(name) || /^\/[A-Z]{6}\+[A-Za-z]+-[A-Za-z]+$/.test(name);
const actsIn = (bytes) => shapeOf(bytes).names.filter((name) => !isPlainName(name));

function tempDir(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hmw-report-pdf-${name}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ------------------------------------------------------------------ the document

test("the example report becomes a document in every language the fonts have", () => {
  assert.deepEqual(PDF_LANGS, LANGS.map((lang) => lang.code).filter((code) => code !== "zh"), "every report language but Chinese");
  const dash = String.fromCodePoint(0x2014);
  for (const code of PDF_LANGS) {
    const html = inLanguage(code);
    const made = makePdf(html, { date: DATE });
    const { file, pageIds, targets } = shapeOf(made.bytes);

    assert.ok(file.startsWith("%PDF-1.7\n") && file.endsWith("%%EOF\n"), `${code}: a whole PDF file`);
    assert.equal(pageIds.length, made.pages, `${code}: as many pages in the file as were set`);
    assert.ok(made.pages >= 6 && made.pages <= 12, `${code}: a short report is a short document (${made.pages} pages)`);
    assert.deepEqual([made.lang, made.host, made.findings, made.missing, made.shortened], [code, "webshop.example", 3, [], false], code);
    assert.ok(file.includes(`/Lang (${code})`), `${code}: the file names its language for a screen reader`);
    assert.ok(targets.length >= 10 && targets.every((id) => pageIds.includes(id)), `${code}: every link and bookmark leads to a page of the document`);
    assert.deepEqual(actsIn(made.bytes), [], `${code}: pages, fonts and places in the document, and nothing that acts`);

    // what the report says is in the document: the site, the verdict and every finding
    const facts = factsFromHtml(html);
    const words = wordsOf(made);
    assert.ok(squash(made.text[0]).includes("webshop.example") && squash(made.text[0]).includes(squash(facts.verdict.title)), `${code}: the cover names the site and the verdict`);
    for (const finding of facts.findings) assert.ok(words.includes(squash(finding.title)), `${code}: finding ${finding.n} is in the document`);
    assert.ok(!made.text.join("\n").includes(dash), `${code}: no em dash`);
    assert.doesNotMatch(made.text.join("\n"), /\p{Extended_Pictographic}/u, `${code}: no emoji`);
  }
});

test("the same report on the same date is the same file, byte for byte", () => {
  const one = makePdf(example, { date: DATE });
  assert.ok(same(one.bytes, makePdf(example, { date: DATE }).bytes));
  assert.ok(!same(one.bytes, makePdf(example, { date: new Date(DATE.getTime() + 86_400_000) }).bytes), "the date is written into the file");
  // the document is set from the report itself: its intro and a document already inside it change nothing
  assert.ok(same(one.bytes, makePdf(stripStory(example), { date: DATE }).bytes));
  assert.ok(same(one.bytes, makePdf(embedPdf(example, one.bytes, "x.pdf"), { date: DATE }).bytes));
});

test("a report the fonts cannot show, and a page that is no report, get no document", () => {
  assert.throws(() => makePdf(inLanguage("zh")), refused("unsupported", /"zh"/));
  // a report that says it is Dutch and is not: counted letter by letter
  assert.throws(() => makePdf(translateHtml(example, "zh")), refused("unsupported", /cannot be shown by the fonts/));
  assert.throws(() => makePdf("<!doctype html><html lang=\"nl\"><body><p>Hello</p></body></html>"), refused("input"));
  assert.throws(() => makePdf(""), refused("input"));
});

test("a letter the fonts lack shows as a box, and the evidence says what the box means", () => {
  const note = "staat voor een teken dat dit document niet kan tonen";
  assert.ok(!wordsOf(makePdf(example, { date: DATE })).includes(squash(note)), "no note when every letter is there");

  // what a site answered can be in any script: here three Greek letters in a request
  const greek = String.fromCodePoint(0x39a, 0x3b1, 0x3bb);
  const request = '<pre class="code">curl -s https://webshop.example/api/orders/10042';
  assert.equal(example.split(request).length, 2, "the example report has this request once");
  const made = makePdf(example.replace(request, `${request}?q=${greek}`), { date: DATE });
  assert.deepEqual(made.missing, [...greek]);
  assert.ok(wordsOf(made).includes(squash(note)), "the evidence box explains the sign");
  assert.ok(wordsOf(made).includes("orders/10042?q="), "and the rest of the request is as it was");
});

test("a link in a report leads to a place in the document, never out of it", () => {
  // A report holds words of the tested website. Should a link of that site ever get into a report,
  // the document shows its words and gives it nowhere to go.
  const lede = '<p class="hero__lede" data-enter style="--i:2">';
  assert.equal(example.split(lede).length, 2, "the example report has this paragraph once");
  const planted = [
    '<a href="https://evil.example/login">Log hier opnieuw in</a>',
    '<a href="//evil.example/x">tweede link</a>',
    '<a href="javascript:alert(1)">derde link</a>',
    '<a href="file:///C:/Windows/System32/calc.exe">vierde link</a>',
    '<a href="mailto:x@evil.example">vijfde link</a>',
    '<a href="#plan">naar het plan</a>',
  ];
  const plain = makePdf(example, { date: DATE });
  const made = makePdf(example.replace(lede, `${lede}${planted.join(" ")} `), { date: DATE });
  const { file, pageIds, targets, names } = shapeOf(made.bytes);
  assert.ok(squash(made.text[0]).includes(squash("Log hier opnieuw in tweede link derde link vierde link vijfde link naar het plan")), "the words are on the cover");
  assert.deepEqual(actsIn(made.bytes), []);
  assert.ok(!names.includes("/URI") && !names.includes("/A") && !file.includes("evil.example") && !file.includes("calc.exe"), "no address in the file");
  assert.ok(targets.length >= shapeOf(plain.bytes).targets.length && targets.every((id) => pageIds.includes(id)), "the links of the report itself still lead to its pages");

  // the check itself sees an address when there is one
  const withAddress = Buffer.concat([Buffer.from(made.bytes), Buffer.from("9999 0 obj\n<< /Type /Annot /Subtype /Link /A << /S /URI /URI (https://evil.example) >> >>\nendobj\n", "latin1")]);
  assert.deepEqual(actsIn(withAddress), ["/A", "/S", "/URI"]);
});

// ------------------------------------------------------------------ a long report

const SEV = { critical: "kritiek", high: "hoog", medium: "middel", low: "laag", info: "info" };
const LONG_ANSWER = Array.from({ length: 80 }, (_, i) => `line ${i + 1}: ${"data ".repeat(12)}`).join("\n");

/** A report with this many findings, made by the real builder and bundler from a made-up scan. */
function builtReport(t, count) {
  const root = tempDir(t, "built");
  fs.cpSync(KIT, path.join(root, "report-kit"), { recursive: true });
  const dir = path.join(root, "scans", "scan-test");
  fs.mkdirSync(dir, { recursive: true });
  const severities = ["high", "medium", "medium", "low", "low", "info"];
  const points = Array.from({ length: count }, (_, i) => ({
    source: { title: `Point ${i + 1}`, severity: severities[i % severities.length], status: "CONFIRMED", request: `GET /pad/${i + 1}`, response: `HTTP 200\n${LONG_ANSWER}`, evidence: "seen", impact: "i", rootCause: "r", fix: "f" },
    written: { src_n: [i + 1], title: `Zwakke plek nummer ${i + 1} in de winkel`, where: `/pad/${i + 1}`, sev: SEV[severities[i % severities.length]], status: "bevestigd", status_note: "", ease: 3, impact: 3, lede: "Uitleg.", risk: "Risico.", fix: "Oplossing.", cause: "Oorzaak.", solution: "Techniek.", note: "Beoordeling." },
  }));
  const job = (title, refs) => ({ title, text: "Doe dit eerst.", refs, effort: "klein" });
  const files = {
    "scan.json": { id: "scan-test", url: "https://example.com", host: "example.com", startedAt: Date.UTC(2026, 11, 10, 12), status: "COMPLETE", budgetUsd: 10, spentUsd: 2, steps: 5, mode: "pentest" },
    "findings.json": { findings: points.map((point) => point.source), tested: [] },
    "verification.json": { phase: "copy", builtAt: new Date(Date.UTC(2026, 11, 10, 13)).toISOString(), summary: { supported: count, partial: 0, unsupported: 0 }, findings: [] },
    "content.nl.json": {
      verdict_title: "Een paar punten vragen aandacht",
      verdict_lede: "We testten de site van buitenaf.",
      alert_title: "",
      alert_text: "",
      findings: points.map((point) => point.written),
      plan: { vandaag: [job("Sluit de bestellingen af", [1])], week: [job("Zet een rem op inloggen", [2])], maand: [job("Ruim kleine punten op", [3])] },
      good: [{ title: "Inlogformulier is beschermd", text: "Goed.", proof: "ok" }],
      limits: [{ title: "Alleen van buitenaf", text: "Niet ingelogd getest." }],
    },
    "advice.nl.json": { headline: "Advies", summary: "Samenvatting.", limits: "Grenzen.", model: "m", items: [] },
  };
  for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, DEEPSEEK_API_KEY: "", DEEPSEEK_BASE_URL: "http://127.0.0.1:9" };
  // --force: no audit, because what this report says is no real text.
  const built = spawnSync(process.execPath, [path.join(REPO_ROOT, "report_kit_build.mjs"), dir, "--lang", "nl", "--force"], { cwd: REPO_ROOT, env, encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const output = path.join(dir, "rapport.nl.html");
  const bundled = spawnSync(process.execPath, [path.join(KIT, "bundle.mjs"), path.join(dir, "rapport.nl.src.html"), output], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(bundled.status, 0, bundled.stderr);
  return fs.readFileSync(output, "utf8");
}

test("a long report keeps every finding, gets a contents page, and says where evidence was shortened", (t) => {
  const count = 30;
  const html = builtReport(t, count);
  const made = makePdf(html, { date: DATE });
  const { pageIds, targets } = shapeOf(made.bytes);

  assert.equal(made.findings, count);
  assert.deepEqual(made.missing, []);
  const words = wordsOf(made);
  for (const finding of factsFromHtml(html).findings) assert.ok(words.includes(squash(finding.title)), `finding ${finding.n} is in the document`);
  assert.ok(made.pages > count / 2 && made.pages < count * 2 + 15 && made.pages <= RULES.maxPages, `a document of a sane length (${made.pages} pages)`);
  assert.equal(pageIds.length, made.pages);
  assert.ok(targets.every((id) => pageIds.includes(id)), "every link and bookmark leads to a page of the document");
  assert.deepEqual(actsIn(made.bytes), [], "pages, fonts and places in the document, and nothing that acts");

  assert.ok(count >= RULES.contentsFrom);
  assert.match(made.text[1], /inhoud/i, "the second page is the contents");
  // eighty lines of answer do not fit the rule for a report of this length
  assert.equal(made.shortened, true);
  assert.ok(words.includes(squash("Ingekort. Het volledige bewijs staat in het interactieve rapport.")), "a shortened piece of evidence says so");
  assert.ok(words.includes("line1:") && !words.includes("line80:"), "the start of the answer is shown, not all of it");
});

// ------------------------------------------------------------------ inside the report

test("the document travels inside the report as data, and comes out as it went in", () => {
  const made = makePdf(example, { date: DATE });
  const name = pdfName(made.host);
  assert.equal(name, "hackmywebsite-webshop.example.pdf");

  const report = embedPdf(example, made.bytes, name);
  const open = `<script type="application/pdf" id="${PDF_BLOCK_ID}" data-name="${name}">`;
  assert.equal(report.split(open).length, 2, "one block");
  assert.match(report.slice(report.indexOf(open) + open.length), /^[A-Za-z0-9+/=]+<\/script>\n<\/body>\s*<\/html>\s*$/, "of base64, just before the end of the page");
  assert.equal(withoutPdf(report), example, "the report around it is untouched");

  const out = embeddedPdf(report);
  assert.equal(out.name, name);
  assert.ok(same(out.bytes, made.bytes));
  assert.equal(embedPdf(report, made.bytes, name), report, "putting it in again leaves one document");
  assert.equal(embeddedPdf(example), null);
  assert.equal(embeddedPdf(embedPdf(example, Buffer.from("<html>no pdf</html>"), name)), null, "data that is no PDF is not handed out");

  // a file name is plain, whatever a site is called
  for (const host of ['evil"><script>.example', "../../etc/passwd", "a b\nc", "", "x".repeat(300)]) {
    assert.match(pdfName(host), /^hackmywebsite-[a-z0-9][a-z0-9.-]{0,79}\.pdf$/, JSON.stringify(host));
    assert.match(embedPdf(example, made.bytes, `${host}.pdf`), /<script type="application\/pdf" id="hmw-pdf" data-name="[A-Za-z0-9._-]{1,120}">/);
  }

  // the portal takes a report up to a size: with its document inside, a report stays under it
  const portal = fs.readFileSync(path.join(REPO_ROOT, "apps", "web", "src", "lib", "report-delivery.ts"), "utf8");
  const limit = /export const MAX_BUNDLE_BYTES = (\d+) \* 1024 \* 1024;/.exec(portal);
  assert.ok(limit && MAX_REPORT_BYTES < Number(limit[1]) * 1024 * 1024, "MAX_REPORT_BYTES is under the portal's MAX_BUNDLE_BYTES");
});

test("the command line writes the document, puts it inside a report, and leaves a report alone when it cannot", (t) => {
  const dir = tempDir(t, "cli");
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: REPO_ROOT, encoding: "utf8" });
  const report = path.join(dir, "rapport.nl.html");
  fs.writeFileSync(report, example);

  const beside = run(report, path.join(dir, "out.pdf"));
  assert.equal(beside.status, 0, beside.stderr);
  assert.match(beside.stdout, /^pdf: \d+ pages, 3 findings, \d+ bytes\n$/);
  assert.ok(fs.readFileSync(path.join(dir, "out.pdf")).subarray(0, 8).toString("latin1").startsWith("%PDF-1.7"));
  assert.equal(fs.readFileSync(report, "utf8"), example, "the report itself is not touched");

  const inside = run("--embed", report);
  assert.equal(inside.status, 0, inside.stderr);
  assert.match(inside.stdout, /, inside the report\n$/);
  const after = fs.readFileSync(report, "utf8");
  assert.equal(withoutPdf(after), example);
  assert.equal(embeddedPdf(after).name, "hackmywebsite-webshop.example.pdf");
  assert.deepEqual(fs.readdirSync(dir).sort(), ["out.pdf", "rapport.nl.html"], "no half file is left behind");

  // exit 3: this report gets no document, and it stays as it was
  const chinese = path.join(dir, "rapport.zh.html");
  fs.writeFileSync(chinese, inLanguage("zh"));
  const unset = run("--embed", chinese);
  assert.equal(unset.status, 3);
  assert.match(unset.stderr, /cannot be set/);
  assert.equal(fs.readFileSync(chinese, "utf8"), inLanguage("zh"));

  // exit 1: something went wrong; exit 2: wrong use
  const page = path.join(dir, "page.html");
  fs.writeFileSync(page, "<html><body>hello</body></html>");
  assert.equal(run("--embed", page).status, 1);
  assert.equal(fs.readFileSync(page, "utf8"), "<html><body>hello</body></html>");
  assert.equal(run("--embed", path.join(dir, "nothing.html")).status, 1);
  assert.deepEqual([run().status, run("--embed").status, run(report).status], [2, 2, 2]);
});

test("the pipeline takes the document the typesetter really makes, and goes on without one", async (t) => {
  for (const [lang, html, withDocument] of [["nl", example, true], ["zh", inLanguage("zh"), false]]) {
    const scanDir = tempDir(t, `pipeline-${lang}`);
    fs.writeFileSync(path.join(scanDir, "verification.json"), JSON.stringify({ version: 1, phase: "copy", language: lang, copy: { languages: [lang], publishable: true, issues: [] }, findings: [], issues: [], publishable: true }));
    // the seven gated steps are stand-ins that leave this report; the typesetter is the real program
    const spawnImpl = (command, args, options) => {
      if (args[0] === CLI) {
        const done = spawnSync(command, args, { cwd: options.cwd, encoding: "utf8" });
        return { status: done.status, stdout: done.stdout, stderr: done.stderr };
      }
      if (path.basename(args[0]) === "bundle.mjs") fs.writeFileSync(args[2], html);
      return { status: 0, stdout: "", stderr: "" };
    };

    const result = await buildReportHtml({ scanDir, lang, spawnImpl, log: () => {} });

    assert.deepEqual([result.published, result.blocked, result.reasons], [true, false, []], lang);
    const step = result.steps.at(-1);
    assert.deepEqual([step.id, step.optional, step.ok], ["pdf", true, withDocument], lang);
    if (withDocument) {
      assert.equal(withoutPdf(result.html), html, "the report that passed the gate, word for word");
      assert.equal(embeddedPdf(result.html).name, "hackmywebsite-webshop.example.pdf");
    } else {
      assert.equal(result.html, html, "a report the typesetter cannot set goes out as it is");
      assert.match(step.skipped, /cannot be set/);
    }
  }
});

// ------------------------------------------------------------------ the house rules

test("the typesetter's own code has no em dash and no emoji, and every font comes with its licence", () => {
  const dash = String.fromCodePoint(0x2014);
  const sources = [CLI, ...fs.readdirSync(path.join(KIT, "pdf")).filter((name) => name.endsWith(".mjs")).map((name) => path.join(KIT, "pdf", name))];
  assert.ok(sources.length >= 8);
  for (const file of sources) {
    const source = fs.readFileSync(file, "utf8");
    assert.ok(!source.includes(dash), `${path.basename(file)}: no em dash`);
    assert.doesNotMatch(source, /\p{Extended_Pictographic}/u, `${path.basename(file)}: no emoji`);
  }
  const fonts = fs.readdirSync(path.join(KIT, "fonts", "pdf")).sort();
  assert.deepEqual(fonts.filter((name) => name.endsWith(".ttf")), ["fraunces-600-ext.ttf", "fraunces-600.ttf", "geist-mono-400-ext.ttf", "geist-mono-400.ttf", "inter-400-ext.ttf", "inter-400.ttf", "inter-600-ext.ttf", "inter-600.ttf"]);
  for (const family of ["fraunces", "geist-mono", "inter"]) {
    assert.match(fs.readFileSync(path.join(KIT, "fonts", "pdf", `LICENSE-${family}.txt`), "utf8"), /SIL Open Font License/i, `${family}: its licence is beside it`);
  }
});
