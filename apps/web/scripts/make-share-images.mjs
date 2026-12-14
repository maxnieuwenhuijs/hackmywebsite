// Draws the picture a link to the site gets when it is shared (LinkedIn, WhatsApp, Slack):
// public/og/<language>.png, 1200 by 630, one per language of the site (src/lib/share-image.ts).
//
// The picture shows, in the house style: the logo, the headline of the homepage and the name of the
// service, and next to them a drawing of a test at work: the five agents by name, each with how far
// it is, and under them the findings by severity. The drawing has no words but the agents' names,
// which are never translated, so it is the same in every language. Its numbers are those of the
// sample report. It holds no price: a price changes, and a shared picture is kept by other sites.
//
// Run it by hand when the headline (home.hero.title) or the name of the service (home.hero.service)
// changes in messages/*.json, or when a language is added:
//
//   node scripts/make-share-images.mjs
//
// Options, for trying a change: --only nl,en (those languages only)   --out <folder> (not public/og)
//
// It uses the installed Chrome, like the browser tests, and the fonts of public/fonts. Languages
// those fonts do not cover (Japanese, Korean, Chinese, Hindi, Arabic) are drawn in a font of the
// computer the script runs on. tests/unit/site-assets.test.mjs checks that every language has a
// picture of the right size.

import { mkdir, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = path.join(ROOT, "public");
const MESSAGES_DIR = path.join(ROOT, "messages");
// An address that is never asked on the network: every request is answered from public/ below.
const ORIGIN = "http://share-image.invalid";
const SIZE = { width: 1200, height: 630 };

const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const OUT_DIR = path.resolve(option("out") ?? path.join(PUBLIC_DIR, "og"));
const ONLY = option("only")?.split(",").map((value) => value.trim()).filter(Boolean);

const RTL = new Set(["ar"]);
// Fonts of the computer, first the one made for that script.
const OWN_SCRIPT = {
  ja: '"Yu Gothic UI", "Meiryo UI"',
  ko: '"Malgun Gothic"',
  zh: '"Microsoft YaHei UI", "Microsoft YaHei"',
  hi: '"Nirmala UI"',
  ar: '"Segoe UI"',
};

// The drawing. The agents with their icon and colour, and how far each one is: the first two are
// done, the others at work. The names are the agents' names and stay as they are in every language.
const AGENTS = [
  { name: "Mapper", icon: "travel_explore", colour: "#10b981", done: 100 },
  { name: "Access", icon: "key", colour: "#0ea5e9", done: 100 },
  { name: "Injector", icon: "bug_report", colour: "#f59e0b", done: 68 },
  { name: "Impact", icon: "bolt", colour: "#8b5cf6", done: 42 },
  { name: "Overseer", icon: "verified_user", colour: "#2563eb", done: 18 },
];
// The findings of the sample report by severity (src/lib/sample-report.ts): critical, high, medium, low.
const FINDINGS = [
  { count: 3, colour: "#ef4444" },
  { count: 3, colour: "#f97316" },
  { count: 6, colour: "#facc15" },
  { count: 2, colour: "#38bdf8" },
];

const escape = (text) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/**
 * The headline with its short names kept whole: no line ends inside "KI-Agenten", between "AI" and
 * the word after it, or between "IA" and the word before it ("agents IA").
 */
function headline(locale, title) {
  // Chinese and Japanese are written without spaces: the first comma is where the sentence turns, so a new line starts there.
  const text = locale === "zh" || locale === "ja" ? escape(title).replace(/[，、]/, "$&<br>") : escape(title);
  return text
    .replace(/[^\s<>]+-[^\s<>]+/g, '<span class="keep">$&</span>')
    .replace(/(^|\s)(AI|KI|MI|DI) /g, "$1$2 ")
    .replace(/ (IA)(?=[\s,.]|$)/g, " $1");
}

function drawing() {
  const rows = AGENTS.map(
    (agent) => `
      <div class="agent">
        <span class="icon" style="color:${agent.colour}">${agent.icon}</span>
        <b>${agent.name}</b>
        <span class="meter"><i style="width:${agent.done}%;background:${agent.colour}"></i></span>
        <span class="icon state" style="color:${agent.done === 100 ? agent.colour : "#cbd5e1"}">${agent.done === 100 ? "check_circle" : "more_horiz"}</span>
      </div>`,
  ).join("");
  const bar = FINDINGS.map((finding) => `<i style="flex:${finding.count};background:${finding.colour}"></i>`).join("");
  const counts = FINDINGS.map((finding) => `<span><i style="background:${finding.colour}"></i>${finding.count}</span>`).join("");
  return `
    <div class="sheet"></div>
    <div class="card">
      <div class="address"><span class="icon">lock</span><span class="line"></span><span class="live"></span></div>
      ${rows}
      <div class="findings"><div class="bar">${bar}</div><div class="counts">${counts}</div></div>
    </div>`;
}

function page(locale, title, service) {
  const own = OWN_SCRIPT[locale] ? `${OWN_SCRIPT[locale]}, ` : "";
  return `<!doctype html>
<html lang="${locale}" dir="${RTL.has(locale) ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/fonts/v1/fonts.css">
<style>
  * { box-sizing: border-box; margin: 0; }
  html, body { width: ${SIZE.width}px; height: ${SIZE.height}px; }
  body {
    display: flex; align-items: stretch; justify-content: space-between; gap: 56px;
    padding: 60px 72px 56px;
    background: #ffffff;
    color: #0f172a;
    font-family: "Inter", ${own}"Segoe UI", sans-serif;
    border-bottom: 10px solid #2563eb;
    overflow: hidden;
  }
  /* The words: logo above, the name of the service below, the headline between them. */
  .words { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: space-between; position: relative; }
  .logo { display: flex; align-items: center; gap: 14px; direction: ltr; }
  /* In a language written from right to left the logo stands on the right, above the headline. */
  [dir="rtl"] .logo { justify-content: flex-end; }
  .logo svg { width: 40px; height: 40px; flex: none; }
  .logo span { font-family: "Fraunces", serif; font-size: 36px; letter-spacing: -0.02em; line-height: 1; white-space: nowrap; }
  .logo i { font-family: "Reddit Sans", sans-serif; font-style: italic; letter-spacing: 0; color: #2563eb; }
  h1 {
    font-family: "Fraunces", ${own}Georgia, serif; font-weight: 600; font-size: 64px;
    line-height: 1.12; letter-spacing: -0.02em; text-wrap: balance;
  }
  .keep { white-space: nowrap; }
  /* Japanese and Chinese have no spaces: break a line between phrases, not inside a word. Korean breaks at its spaces. */
  h1:lang(ja), h1:lang(zh) { word-break: auto-phrase; }
  h1:lang(ko) { word-break: keep-all; }
  /* Scripts with marks above and below the line need more room between lines. */
  h1:lang(hi), h1:lang(ar) { line-height: 1.34; }
  p { font-size: 26px; color: #475569; }

  /* The drawing: a test at work, on a soft blue field that runs off the edge of the picture. */
  .drawing { flex: none; width: 420px; position: relative; display: flex; align-items: center; }
  /* The field: from the gap next to the words to the edge of the picture, and down to the blue line. */
  .drawing::before {
    content: ""; position: absolute; inset-block: -60px -56px; inset-inline: -34px -72px;
    background: linear-gradient(160deg, #eff6ff 0%, #dbeafe 100%);
    border-inline-start: 1px solid #dbeafe;
  }
  .sheet, .card { position: relative; border: 1px solid #e2e8f0; border-radius: 6px; background: #ffffff; }
  .sheet { position: absolute; inset: 52px 14px 14px -16px; opacity: 0.75; transform: rotate(-3.5deg); }
  /* The agents' names are English in every language: the card reads from left to right. */
  .card { width: 100%; padding: 24px 26px 26px; direction: ltr; box-shadow: 0 28px 50px -28px rgba(30, 64, 175, 0.45), 0 2px 6px rgba(15, 23, 42, 0.05); }
  .icon { font-family: "Material Symbols Outlined"; font-size: 26px; line-height: 1; flex: none; white-space: nowrap; }
  .address { display: flex; align-items: center; gap: 10px; padding-bottom: 16px; border-bottom: 1px solid #e2e8f0; color: #64748b; }
  .address .icon { font-size: 22px; }
  .address .line { flex: 1; height: 10px; border-radius: 5px; background: #e2e8f0; }
  .address .live { width: 10px; height: 10px; border-radius: 50%; background: #10b981; box-shadow: 0 0 0 5px #d1fae5; margin: 0 5px; }
  .agent { display: flex; align-items: center; gap: 13px; padding: 14px 0; border-bottom: 1px solid #f1f5f9; }
  .agent b { width: 110px; font-size: 22px; font-weight: 600; letter-spacing: -0.01em; }
  .meter { flex: 1; height: 8px; border-radius: 4px; background: #f1f5f9; overflow: hidden; }
  .meter i { display: block; height: 100%; border-radius: 4px; }
  .agent .state { font-size: 24px; }
  .findings { padding-top: 20px; }
  .bar { display: flex; gap: 3px; height: 12px; }
  .bar i { display: block; border-radius: 2px; }
  .counts { display: flex; gap: 20px; margin-top: 12px; font-size: 19px; font-weight: 600; color: #334155; }
  .counts span { display: flex; align-items: center; gap: 7px; }
  .counts i { width: 9px; height: 9px; border-radius: 50%; }
</style>
</head>
<body>
  <div class="words">
    <div class="logo">
      <svg viewBox="0 0 24 24" fill="none" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4 7l6.5 5L4 17" stroke="#0f172a" /><path d="M13 17h7" stroke="#2563eb" />
      </svg>
      <span>hackmywebsite<i>.ai</i></span>
    </div>
    <h1>${headline(locale, title)}</h1>
    <p>${escape(service)}</p>
  </div>
  <div class="drawing">${drawing()}</div>
</body>
</html>`;
}

const TYPES = { ".css": "text/css", ".woff2": "font/woff2" };

const all = (await readdir(MESSAGES_DIR)).filter((name) => /^[a-z]{2}\.json$/.test(name)).map((name) => name.slice(0, 2)).sort();
const locales = ONLY ? all.filter((locale) => ONLY.includes(locale)) : all;
if (ONLY && locales.length !== ONLY.length) throw new Error(`--only names a language without a message file: ${ONLY.filter((locale) => !all.includes(locale)).join(", ")}`);
await mkdir(OUT_DIR, { recursive: true });

const browser = await chromium.launch({ channel: "chrome" });
try {
  const context = await browser.newContext({ viewport: SIZE, deviceScaleFactor: 1 });
  for (const locale of locales) {
    const messages = JSON.parse(await readFile(path.join(MESSAGES_DIR, `${locale}.json`), "utf8"));
    const title = messages.home?.hero?.title;
    const service = messages.home?.hero?.service;
    if (!title || !service) throw new Error(`${locale}.json has no home.hero.title or home.hero.service`);

    const tab = await context.newPage();
    await tab.route("**/*", async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/") return route.fulfill({ contentType: "text/html; charset=utf-8", body: page(locale, title, service) });
      const file = path.join(PUBLIC_DIR, ...pathname.split("/").filter(Boolean));
      const type = TYPES[path.extname(file)];
      if (!type || !file.startsWith(PUBLIC_DIR)) return route.abort();
      return route.fulfill({ contentType: type, body: await readFile(file) });
    });
    await tab.goto(`${ORIGIN}/`);
    // The icons are a font too: a picture taken before it arrives shows their names as words.
    await tab.evaluate(async () => {
      await document.fonts.load('26px "Material Symbols Outlined"');
      await document.fonts.ready;
    });
    // A long headline is set smaller until it fits between the logo and the last line.
    const fontSize = await tab.evaluate(() => {
      const headline = document.querySelector("h1");
      let size = 64;
      while (size > 34 && headline.getBoundingClientRect().height > 320) {
        size -= 2;
        headline.style.fontSize = `${size}px`;
      }
      return size;
    });
    await tab.evaluate(() => document.fonts.ready);
    await tab.screenshot({ path: path.join(OUT_DIR, `${locale}.png`), type: "png" });
    await tab.close();
    console.log(`${locale}: ${fontSize}px`);
  }
} finally {
  await browser.close();
}
