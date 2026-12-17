// The ZIP a customer downloads from an opened report (src/lib/report-zip.ts): its folders, and the page
// that explains them in every language of the site. No database, no server.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LANGUAGES, LOCALES, directionOf } from "../../src/i18n/config.ts";
import {
  README_TEXT_KEYS,
  ZIP_BROWSER_FOLDER,
  ZIP_DATA_FOLDER,
  ZIP_MANIFEST,
  ZIP_PDF_FOLDER,
  ZIP_README,
  readmeWithoutPdf,
  zipPaths,
  zipReadmeHtml,
} from "../../src/lib/report-zip.ts";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../messages");
const EMAIL = "info@hackmywebsite.ai";

/** The explanation as the app builds it (src/lib/report-zip-readme.ts), from the message files themselves. */
const languages = LANGUAGES.map(({ locale, name }) => {
  const own = JSON.parse(fs.readFileSync(path.join(dir, `${locale}.json`), "utf8")).reportZip ?? {};
  const texts = Object.fromEntries(README_TEXT_KEYS.map((key) => [key, String(own[key] ?? "").replaceAll("{email}", EMAIL)]));
  return { locale, name, dir: directionOf(locale), texts };
});
const readme = zipReadmeHtml(languages, EMAIL);

test("the archive has a page to start with and a folder for the browser, for the PDF and for the data", () => {
  assert.deepEqual(zipPaths({ html: "hackmywebsite-report.html", pdf: "hackmywebsite-example.com.pdf" }), {
    readme: "START HERE - what is in this folder.html",
    html: "1 - View in your browser (best experience, interactive)/hackmywebsite-report.html",
    pdf: "2 - Report (PDF)/hackmywebsite-example.com.pdf",
    manifest: "_data (this is your data, keep it safe)/manifest.json",
  });
  // A report without a PDF document has no folder for one.
  assert.equal(zipPaths({ html: "report.html", pdf: null }).pdf, null);
});

test("every name unpacks on every computer: plain ASCII, nothing Windows refuses, no dot or space at the end", () => {
  for (const name of [ZIP_README, ZIP_BROWSER_FOLDER, ZIP_PDF_FOLDER, ZIP_DATA_FOLDER, ZIP_MANIFEST]) {
    assert.match(name, /^[\x20-\x7e]+$/, name);
    assert.doesNotMatch(name, /[<>:"/\\|?*]/, name);
    assert.doesNotMatch(name, /[. ]$/, name);
    assert.ok(name.length <= 80, name);
  }
  assert.ok(ZIP_DATA_FOLDER.startsWith("_data"), "the data folder is called _data");
  assert.match(ZIP_DATA_FOLDER, /this is your data, keep it safe/);
  assert.match(ZIP_BROWSER_FOLDER, /View in your browser/);
  assert.match(ZIP_BROWSER_FOLDER, /best experience, interactive/);
});

test("the explanation is in every language of the site, each with all its texts", () => {
  assert.equal(languages.length, LOCALES.length);
  for (const language of languages) {
    for (const key of README_TEXT_KEYS) assert.ok(language.texts[key].trim().length > 0, `${language.locale}: ${key}`);
    const section = new RegExp(`<section lang="${language.locale}" dir="${language.dir}" data-lang="${language.locale}" hidden>`);
    assert.match(readme, section, language.locale);
    // The reader can pick the language by its own name.
    assert.ok(readme.includes(`<option value="${language.locale}">${language.name}</option>`), language.name);
  }
  assert.match(readme, /<section lang="ar" dir="rtl"/, "Arabic reads from right to left");
  assert.match(readme, /<html lang="en">/, "English is the page's own language and comes first");
  // Short: a few lines per language, not a manual.
  for (const language of languages) {
    const words = README_TEXT_KEYS.map((key) => language.texts[key]).join(" ").length;
    assert.ok(words < 900, `${language.locale}: ${words} characters`);
  }
});

test("the explanation names the folders exactly as they are in the archive, with a drawing for each", () => {
  for (const folder of [ZIP_BROWSER_FOLDER, ZIP_PDF_FOLDER, ZIP_DATA_FOLDER]) {
    const shown = readme.split(`<span>${folder}</span>`).length - 1;
    assert.equal(shown, languages.length, `${folder} is shown once per language`);
  }
  for (const drawing of ["folder", "browser", "pdf", "data", "lock", "shield", "mail", "globe", "star"]) {
    assert.ok(readme.includes(`<symbol id="i-${drawing}"`), `the drawing ${drawing} exists`);
    assert.ok(readme.includes(`href="#i-${drawing}"`), `the drawing ${drawing} is used`);
  }
  // The address of the last line can be pressed, once per language.
  assert.equal(readme.split(`<a href="mailto:${EMAIL}"`).length - 1, languages.length);
});

test("the explanation stands on its own: it fetches nothing and holds nothing of a customer", () => {
  // No file of ours or of anybody else: no link, picture, script or stylesheet with an address.
  assert.doesNotMatch(readme, /\b(?:src|href)="(?!#|mailto:)/);
  assert.doesNotMatch(readme, /https?:\/\//);
  assert.doesNotMatch(readme, /url\(/);
  assert.doesNotMatch(readme, /<(?:link|img|iframe|object|embed|form)\b/i);
  assert.equal(readme.split("<script>").length - 1, 1, "one script, the one that picks the language");
  assert.doesNotMatch(readme, /fetch\(|XMLHttpRequest|localStorage|sessionStorage|document\.cookie/);
  // Without scripts every language is shown.
  assert.match(readme, /<noscript><style>section\[hidden\]\{display:block!important\}section \+ section\{/);
  // No em dash and no emoji, like every other text of the site: the drawings are lines, not characters.
  assert.ok(!readme.includes(String.fromCharCode(0x2014)));
  assert.doesNotMatch(readme, /\p{Extended_Pictographic}/u);
});

test("what a text holds is written as text, never as markup", () => {
  const planted = languages.slice(0, 1).map((language) => ({ ...language, name: `<b>x</b>`, texts: { ...language.texts, title: `<img src=x onerror=alert(1)> & "quotes"` } }));
  const page = zipReadmeHtml(planted, EMAIL);
  assert.ok(page.includes("&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quotes&quot;"));
  assert.ok(!page.includes("<img"));
  assert.ok(page.includes("<option value=\"en\">&lt;b&gt;x&lt;/b&gt;</option>"));
  assert.throws(() => zipReadmeHtml([], EMAIL), /at least one language/);
});

test("a report without a PDF gets the same explanation without the PDF folder", () => {
  const plain = readmeWithoutPdf(readme);
  assert.ok(!plain.includes(ZIP_PDF_FOLDER));
  assert.ok(!plain.includes("<!--pdf-->") && !plain.includes("<!--/pdf-->"));
  assert.equal(plain.split(`<span>${ZIP_BROWSER_FOLDER}</span>`).length - 1, languages.length);
  assert.equal(plain.split(`<span>${ZIP_DATA_FOLDER}</span>`).length - 1, languages.length);
  assert.equal(plain.split('<li class="item').length - 1, languages.length * 2, "two folders per language are left");
  assert.equal(readme.split('<li class="item').length - 1, languages.length * 3);
  // A page without the marks comes back as it was.
  assert.equal(readmeWithoutPdf("<p>nothing to take out</p>"), "<p>nothing to take out</p>");
});
