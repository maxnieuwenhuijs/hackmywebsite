// Draws the picture a link to the site gets when it is shared (LinkedIn, WhatsApp, Slack):
// public/og/<language>.png, 1200 by 630, one per language of the site (src/lib/share-image.ts).
//
// The picture shows the logo, the headline of the homepage and the name of the service, in the
// house style. It holds no price: a price changes, and a shared picture is kept by other sites.
//
// Run it by hand when the headline (home.hero.title) or the name of the service (home.hero.service)
// changes in messages/*.json, or when a language is added:
//
//   node scripts/make-share-images.mjs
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
const OUT_DIR = path.join(PUBLIC_DIR, "og");
const MESSAGES_DIR = path.join(ROOT, "messages");
// An address that is never asked on the network: every request is answered from public/ below.
const ORIGIN = "http://share-image.invalid";
const SIZE = { width: 1200, height: 630 };

const RTL = new Set(["ar"]);
// Fonts of the computer, first the one made for that script.
const OWN_SCRIPT = {
  ja: '"Yu Gothic UI", "Meiryo UI"',
  ko: '"Malgun Gothic"',
  zh: '"Microsoft YaHei UI", "Microsoft YaHei"',
  hi: '"Nirmala UI"',
  ar: '"Segoe UI"',
};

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
    .replace(/(^|\s)(AI|KI|MI|DI) /g, "$1$2\u00A0")
    .replace(/ (IA)(?=[\s,.]|$)/g, "\u00A0$1");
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
    display: flex; flex-direction: column; justify-content: space-between;
    padding: 64px 76px 60px;
    background: linear-gradient(135deg, #ffffff 0%, #ffffff 55%, #eff6ff 100%);
    color: #0f172a;
    font-family: "Inter", ${own}"Segoe UI", sans-serif;
    border-bottom: 10px solid #2563eb;
  }
  .logo { display: flex; align-items: center; gap: 14px; direction: ltr; }
  .logo svg { width: 40px; height: 40px; flex: none; }
  .logo span { font-family: "Fraunces", serif; font-size: 36px; letter-spacing: -0.02em; line-height: 1; white-space: nowrap; }
  .logo i { font-family: "Reddit Sans", sans-serif; font-style: italic; letter-spacing: 0; color: #2563eb; }
  h1 {
    max-width: 1010px;
    font-family: "Fraunces", ${own}Georgia, serif; font-weight: 600; font-size: 76px;
    line-height: 1.12; letter-spacing: -0.02em; text-wrap: balance;
  }
  .keep { white-space: nowrap; }
  /* Japanese and Chinese have no spaces: break a line between phrases, not inside a word. Korean breaks at its spaces. */
  h1:lang(ja), h1:lang(zh) { word-break: auto-phrase; }
  h1:lang(ko) { word-break: keep-all; }
  /* Scripts with marks above and below the line need more room between lines. */
  h1:lang(hi), h1:lang(ar) { line-height: 1.34; }
  p { font-size: 28px; color: #475569; }
</style>
</head>
<body>
  <div class="logo">
    <svg viewBox="0 0 24 24" fill="none" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
      <path d="M4 7l6.5 5L4 17" stroke="#0f172a" /><path d="M13 17h7" stroke="#2563eb" />
    </svg>
    <span>hackmywebsite<i>.ai</i></span>
  </div>
  <h1>${headline(locale, title)}</h1>
  <p>${escape(service)}</p>
</body>
</html>`;
}

const TYPES = { ".css": "text/css", ".woff2": "font/woff2" };

const locales = (await readdir(MESSAGES_DIR)).filter((name) => /^[a-z]{2}\.json$/.test(name)).map((name) => name.slice(0, 2)).sort();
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
    await tab.evaluate(() => document.fonts.ready);
    // A long headline is set smaller until it fits between the logo and the last line.
    const fontSize = await tab.evaluate(() => {
      const headline = document.querySelector("h1");
      let size = 76;
      while (size > 40 && headline.getBoundingClientRect().height > 330) {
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
