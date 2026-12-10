// Makes the screens the guides show: public/guide-screens/<language>/<name>.webp and <name>-mobile.webp,
// with their sizes in src/lib/guide-figures.json.
//
// It runs one whole test as a customer in the local test stack (tests/README.md): sign in, add
// example.com, prove control with a DNS record that the stack's DNS server really serves, set a
// report passphrase, pay for a Pentest at the stack's checkout, follow the run and open the sealed
// report. Every page in the screens is the real portal. The scanner is played by this script
// through the real worker API, the way the browser tests do it: the stack has no scan engine, so the
// agents' notes and the findings are the example ones below, not the result of a scan.
//
// One browser (always in English) does the clicking. For each language two more look at the same
// account, one as wide as a laptop and one as wide as a phone, and take the pictures. Run it once
// per change to a page the guides show:
//
//   cd apps/web
//   npm run test:db                                   (once)
//   TEST_APP_PORT=3134 node tests/support/stack.mjs   (leave it running)
//   TEST_APP_PORT=3134 node scripts/capture-guide-screens.mjs
//
// Options: --locales en,nl (default: both)   --out <folder> (default: public/guide-screens)
//          --sizes <file> (default: src/lib/guide-figures.json)
//          --whole (whole pages instead of the crops, to choose a crop from)
//
// A run renames the account and the domain of the run before it, so it can be repeated.

import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { signIn } from "../tests/support/browser.mjs";
import { sealForKey } from "../tests/support/crypto.mjs";
import { disconnect, prisma } from "../tests/support/db.mjs";
import { TEST, WEB_ROOT } from "../tests/support/env.mjs";
import { waitForApp } from "../tests/support/http.mjs";
import { deliveryFromMail, hydrated, patientWorker } from "../tests/support/journey.mjs";
import { inbox } from "../tests/support/mail.mjs";
import { payFakeCheckout } from "../tests/support/money.mjs";
import { drainQueue } from "../tests/support/queue.mjs";
import { publishTxt, publishValueFor } from "../tests/support/verify.mjs";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const LOCALES = option("locales", "en,nl").split(",").map((value) => value.trim()).filter(Boolean);
const OUT = path.resolve(option("out", path.join(WEB_ROOT, "public", "guide-screens")));
const WHOLE = args.includes("--whole");
const MANIFEST = path.resolve(option("sizes", path.join(WEB_ROOT, "src", "lib", "guide-figures.json")));

// The site of the examples in the guides (RFC 2606), and its owner.
const HOST = "example.com";
const EMAIL = "owner@example.com";
const PASSPHRASE = "correct horse battery staple example";
const TIER = "PENTEST";
const PRICE_CENTS = 99_000;
// What the scanner may spend of a price: tests/README.md, "the swarm gets the price divided by 12.5".
const INTERNAL_CAP = Math.round(PRICE_CENTS / 12.5);

// A laptop window whose content column is as wide as the text column of a guide, and a phone.
// `sharp` is how many picture pixels one page pixel gets: enough for a sharp screen, small enough to load fast.
const VIEWS = {
  desktop: { sharp: 1.5, context: { viewport: { width: 1072, height: 860 }, deviceScaleFactor: 2 } },
  mobile: { sharp: 2, context: { viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } },
};

// The example run. The portal shows notes and finding titles as the scanner sends them, in the
// language of the account; evidence never reaches the portal outside the sealed report.
const RUN = {
  en: {
    thoughts: [
      { agent: "mapper", tag: "surface", important: false, text: "I mapped the public surface first: login, password reset, upload and the invoice routes. The reset flow returned a different response for a known email, so I am keeping that thread." },
      { agent: "authz", tag: "access", important: false, text: "The login form behaves differently when the email exists. That is a useful oracle, but not enough on its own. I am checking what the session token actually validates." },
      { agent: "injector", tag: "input", important: false, text: "The avatar endpoint accepts a full URL. I am testing whether it will fetch an internal address instead of an image." },
      { agent: "chain", tag: "chain", important: true, text: "There is a pattern here: predictable invoice numbers and no owner check on the invoice route. I am going to test whether those two compose into a real chain." },
      { agent: "injector", tag: "warning", important: true, text: "The download filter can be bypassed with a doubled slash. I am reading one test file of my own to confirm it, nothing else." },
      { agent: "exploiter", tag: "warning", important: true, text: "With my own test account I can read an invoice of my second test account. I am stopping at read access and recording the exact request and response." },
      { agent: "overseer", tag: "proof", important: false, text: "Three findings have a recorded request and response. The avatar fetch stays suspected until an internal address answers." },
      { agent: "exploiter", tag: "safety", important: false, text: "Proof was captured on my own test objects. No customer data was read or changed and nothing was left behind." },
      { agent: "reporter", tag: "report", important: false, text: "Sealing the evidence and handing the findings to the final report." },
    ],
    findings: [
      { title: "Invoice of another account is readable", severity: "critical", status: "confirmed", endpoint: "/api/invoices/1042" },
      { title: "Restricted download path is bypassable", severity: "high", status: "confirmed", endpoint: "/download?file=" },
      { title: "Password reset reveals which accounts exist", severity: "medium", status: "confirmed", endpoint: "/api/reset" },
      { title: "Internal fetch through the avatar URL", severity: "medium", status: "suspected", endpoint: "/api/avatar?url=" },
      { title: "Missing security headers and cookie flags", severity: "low", status: "confirmed", endpoint: "/" },
    ],
    summary: (count, host) => `${count} findings so far on ${host}. The most serious one is confirmed with a request and its response. The agents are still working.`,
    report: {
      title: `Security report for ${HOST}`,
      eyebrow: "Pentest · sealed report",
      verdict: "Exposed. Fix the first finding today.",
      lede: "A signed-in customer can open the invoices of other customers by changing the number in the address. Four more findings follow, in the order to fix them.",
      findings: "Findings",
      confirmed: "confirmed",
      suspected: "suspected",
      severity: { critical: "Critical", high: "High", medium: "Medium", low: "Low" },
    },
  },
  nl: {
    thoughts: [
      { agent: "mapper", tag: "surface", important: false, text: "Ik heb eerst het publieke deel in kaart gebracht: inloggen, wachtwoord herstellen, uploaden en de factuurroutes. Het herstelformulier antwoordt anders bij een bekend e-mailadres, dus dat spoor houd ik vast." },
      { agent: "authz", tag: "access", important: false, text: "Het inlogformulier gedraagt zich anders als het e-mailadres bestaat. Dat is een bruikbare aanwijzing, maar op zichzelf niet genoeg. Ik controleer wat het sessietoken werkelijk valideert." },
      { agent: "injector", tag: "input", important: false, text: "Het avatar-endpoint accepteert een volledige URL. Ik test of het een intern adres ophaalt in plaats van een afbeelding." },
      { agent: "chain", tag: "chain", important: true, text: "Hier zit een patroon: voorspelbare factuurnummers en geen eigenaarscontrole op de factuurroute. Ik ga testen of die twee samen een echte keten vormen." },
      { agent: "injector", tag: "warning", important: true, text: "Het downloadfilter is te omzeilen met een dubbele slash. Ik lees één testbestand van mezelf om het te bevestigen, verder niets." },
      { agent: "exploiter", tag: "warning", important: true, text: "Met mijn eigen testaccount kan ik een factuur van mijn tweede testaccount lezen. Ik stop bij leestoegang en leg het exacte verzoek en antwoord vast." },
      { agent: "overseer", tag: "proof", important: false, text: "Drie bevindingen hebben een vastgelegd verzoek en antwoord. Het ophalen via de avatar blijft een vermoeden tot een intern adres antwoordt." },
      { agent: "exploiter", tag: "safety", important: false, text: "Het bewijs is vastgelegd op mijn eigen testobjecten. Er zijn geen klantgegevens gelezen of gewijzigd en er is niets achtergelaten." },
      { agent: "reporter", tag: "report", important: false, text: "Ik verzegel het bewijs en geef de bevindingen door aan het eindrapport." },
    ],
    findings: [
      { title: "Factuur van een ander account is leesbaar", severity: "critical", status: "confirmed", endpoint: "/api/invoices/1042" },
      { title: "Afgeschermd downloadpad is te omzeilen", severity: "high", status: "confirmed", endpoint: "/download?file=" },
      { title: "Wachtwoordherstel verraadt welke accounts bestaan", severity: "medium", status: "confirmed", endpoint: "/api/reset" },
      { title: "Intern ophalen via de avatar-URL", severity: "medium", status: "suspected", endpoint: "/api/avatar?url=" },
      { title: "Ontbrekende beveiligingsheaders en cookievlaggen", severity: "low", status: "confirmed", endpoint: "/" },
    ],
    summary: (count, host) => `Tot nu toe ${count} bevindingen op ${host}. De ernstigste is bevestigd met een verzoek en het antwoord daarop. De agents zijn nog bezig.`,
    report: {
      title: `Beveiligingsrapport voor ${HOST}`,
      eyebrow: "Pentest · verzegeld rapport",
      verdict: "Kwetsbaar. Los de eerste bevinding vandaag op.",
      lede: "Een ingelogde klant kan de facturen van andere klanten openen door het nummer in het adres te veranderen. Daarna volgen nog vier bevindingen, in de volgorde waarin je ze oplost.",
      findings: "Bevindingen",
      confirmed: "bevestigd",
      suspected: "vermoed",
      severity: { critical: "Kritiek", high: "Hoog", medium: "Middel", low: "Laag" },
    },
  },
};

/** The report the example run seals: small, in the customer's language, with the same findings as the run page. */
function reportHtml(locale) {
  const { report, findings } = RUN[locale];
  const colour = { critical: "#b91c1c", high: "#c2410c", medium: "#a16207", low: "#475569" };
  const rows = findings
    .map(
      (finding, index) =>
        `<li><span class="sev" style="color:${colour[finding.severity]}">${report.severity[finding.severity]}</span>` +
        `<strong>F-${String(index + 1).padStart(2, "0")} ${finding.title}</strong>` +
        `<span class="where">${finding.endpoint} · ${report[finding.status]}</span></li>`,
    )
    .join("");
  return [
    "<!doctype html>",
    `<html lang="${locale}"><head><meta charset="utf-8"><title>${report.title}</title><style>`,
    "body{margin:0;font:15px/1.6 system-ui,-apple-system,'Segoe UI',sans-serif;color:#0f172a;background:#fff}",
    "main{max-width:720px;margin:0 auto;padding:36px 28px}",
    ".eyebrow{font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:#1d4ed8;margin:0}",
    "h1{font-size:26px;line-height:1.2;margin:10px 0 0}",
    ".verdict{margin:22px 0 0;padding:16px 18px;border:1px solid #fecaca;background:#fef2f2;border-radius:2px}",
    ".verdict strong{display:block;font-size:17px}.verdict p{margin:6px 0 0;color:#475569}",
    "h2{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#64748b;margin:30px 0 0}",
    "ul{list-style:none;margin:12px 0 0;padding:0;border-top:1px solid #e2e8f0}",
    "li{display:grid;grid-template-columns:92px 1fr;gap:2px 14px;padding:12px 0;border-bottom:1px solid #e2e8f0}",
    ".sev{font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;grid-row:span 2}",
    ".where{font:12px ui-monospace,Consolas,monospace;color:#64748b}",
    "</style></head><body><main>",
    `<p class="eyebrow">${report.eyebrow}</p><h1>${report.title}</h1>`,
    `<div class="verdict"><strong>${report.verdict}</strong><p>${report.lede}</p></div>`,
    `<h2>${report.findings}</h2><ul>${rows}</ul>`,
    "</main></body></html>",
  ].join("\n");
}

// ------------------------------------------------------------------ pictures

/** Width and height of a WebP file, from its header. */
function webpSize(buffer) {
  const kind = buffer.toString("ascii", 12, 16);
  if (kind === "VP8X") return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
  if (kind === "VP8 ") return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
  if (kind === "VP8L") {
    const bits = buffer.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  throw new Error(`Not a WebP file (${kind})`);
}

/** Fonts loaded, images decoded, nothing moving, and no development badge in the corner. */
async function settle(page) {
  await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => undefined);
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}" }).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready).catch(() => undefined);
  await page.waitForTimeout(350);
}

/**
 * The fonts of the site come from Google Fonts and the page shows its words before they arrive. A
 * picture taken in that moment has every icon written out as its name ("download", "folder_zip").
 * Returns the fonts this page still misses.
 */
async function missingFonts(page) {
  return page.evaluate(async () => {
    const wanted = { "Material Symbols Outlined": '24px "Material Symbols Outlined"', Inter: "16px Inter" };
    await Promise.all(Object.values(wanted).map((font) => document.fonts.load(font).catch(() => [])));
    await document.fonts.ready;
    const loaded = new Set([...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family.replace(/["']/g, "")));
    return Object.keys(wanted).filter((family) => !loaded.has(family));
  });
}

/** An icon of the portal by its name: the same in every language. */
const icon = (name) => `span.material-symbols-outlined:text-is("${name}")`;

/**
 * The part of the page a picture shows, in page coordinates: around its anchors, with some room,
 * never wider than the window. An anchor is a selector, a function that returns a locator, or
 * { card: selector } for the bordered card that selector sits in. Options: `pad` (a number, or
 * { x, top, bottom }), `before` (an anchor the picture ends above), `tall` (the most height),
 * `fromTop` and `fullWidth` (start at the top or the left edge of the page).
 */
async function clipOf(page, spec) {
  const size = await page.evaluate(() => ({ width: document.documentElement.clientWidth, height: document.documentElement.scrollHeight }));
  if (WHOLE || !spec) return { x: 0, y: 0, width: size.width, height: size.height };
  const locate = (anchor) => (typeof anchor === "function" ? anchor(page) : page.locator(typeof anchor === "string" ? anchor : anchor.card).first());
  const rectOf = async (anchor) => {
    const locator = locate(anchor);
    await locator.waitFor({ state: "visible", timeout: 30_000 });
    // Parts of the public pages fade in when they are scrolled to.
    await locator.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    return locator.evaluate((element, card) => {
      let node = element;
      if (card) {
        const least = window.innerWidth * (window.innerWidth >= 700 ? 0.55 : 0.8);
        for (let up = element.parentElement; up && up !== document.body; up = up.parentElement) {
          // A card has a border all round; a line between two parts of a card has one on one side only.
          const style = getComputedStyle(up);
          if (parseFloat(style.borderTopWidth) > 0 && parseFloat(style.borderLeftWidth) > 0 && up.getBoundingClientRect().width >= least) {
            node = up;
            break;
          }
        }
      }
      const rect = node.getBoundingClientRect();
      return { left: rect.left + window.scrollX, top: rect.top + window.scrollY, right: rect.right + window.scrollX, bottom: rect.bottom + window.scrollY };
    }, typeof anchor === "object" && Boolean(anchor.card));
  };
  const rects = [];
  for (const anchor of spec.around) rects.push(await rectOf(anchor));
  const pad = typeof spec.pad === "object" ? spec.pad : { x: spec.pad ?? 16, top: spec.pad ?? 16, bottom: spec.pad ?? 16 };
  const left = spec.fullWidth ? 0 : Math.max(0, Math.floor(Math.min(...rects.map((rect) => rect.left)) - pad.x));
  const right = spec.fullWidth ? size.width : Math.min(size.width, Math.ceil(Math.max(...rects.map((rect) => rect.right)) + pad.x));
  const top = spec.fromTop ? 0 : Math.max(0, Math.floor(Math.min(...rects.map((rect) => rect.top)) - pad.top));
  let bottom = Math.min(size.height, Math.ceil(Math.max(...rects.map((rect) => rect.bottom)) + pad.bottom));
  if (spec.before) bottom = Math.floor((await rectOf(spec.before)).top - 10);
  if (spec.tall) bottom = Math.min(bottom, top + spec.tall);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

const manifest = {};

/** One screen: both windows look at the same address and each saves its part of the page. */
async function capture(views, locale, name, { url, prepare, clip, css } = {}) {
  for (const view of views) {
    const { page, kind } = view;
    if (url) await page.goto(url, { waitUntil: "load" });
    // No picture without the fonts: ask for the page again when they did not arrive, and stop when they still do not.
    let missing = await missingFonts(page);
    for (let attempt = 0; url && missing.length && attempt < 3; attempt++) {
      await page.waitForTimeout(2_000);
      await page.goto(url, { waitUntil: "load" });
      missing = await missingFonts(page);
    }
    if (missing.length) throw new Error(`${name} (${kind}): the fonts ${missing.join(" and ")} did not load, so the picture would be wrong`);
    if (css) await page.addStyleTag({ content: css });
    await settle(page);
    if (prepare) {
      await prepare(page, kind);
      await settle(page);
    }
    const area = await clipOf(page, typeof clip === "function" ? clip(kind) : clip);
    const cdp = await page.context().newCDPSession(page);
    const { data } = await cdp.send("Page.captureScreenshot", { format: "webp", quality: 84, captureBeyondViewport: true, clip: { ...area, scale: WHOLE ? 1 : VIEWS[kind].sharp } });
    await cdp.detach();
    const buffer = Buffer.from(data, "base64");
    const file = `${name}${kind === "mobile" ? "-mobile" : ""}.webp`;
    fs.mkdirSync(path.join(OUT, locale), { recursive: true });
    fs.writeFileSync(path.join(OUT, locale, file), buffer);
    const { width, height } = webpSize(buffer);
    manifest[locale] ??= {};
    manifest[locale][name] ??= {};
    manifest[locale][name][kind] = { width, height };
    console.log(`  ${locale}/${file}  ${width}x${height}  ${Math.round(buffer.length / 1024)} kB`);
  }
}

// ------------------------------------------------------------------ the test

async function until(check, what, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

/** The account and the domain of an earlier run step aside, so this run starts as a new customer. */
async function setAside() {
  const stamp = Date.now().toString(36);
  const earlier = await prisma.user.findUnique({ where: { email: EMAIL } });
  if (earlier) {
    await prisma.domain.updateMany({ where: { userId: earlier.id }, data: { hostname: `earlier-${stamp}.${HOST}` } });
    await prisma.ownershipProof.updateMany({ where: { userId: earlier.id }, data: { hostname: `earlier-${stamp}.${HOST}` } });
    await prisma.session.deleteMany({ where: { userId: earlier.id } });
    await prisma.user.update({ where: { id: earlier.id }, data: { email: `earlier-${stamp}-${EMAIL}` } });
  }
}

async function run(browser, locale) {
  console.log(`\n== ${locale}`);
  const text = RUN[locale];
  const { hostname } = new URL(TEST.appUrl);
  const languageCookie = (value) => ({ name: "hmw-locale", value, domain: hostname, path: "/" });
  await setAside();

  // The browser that does the clicking, in English.
  const driver = await browser.newContext({ baseURL: TEST.appUrl, locale: "en-GB", timezoneId: "Europe/Amsterdam", viewport: { width: 1280, height: 900 } });
  await driver.addCookies([languageCookie("en")]);
  await signIn(driver, EMAIL);
  const user = await prisma.user.update({ where: { email: EMAIL }, data: { locale, name: "Owner" } });
  const page = await driver.newPage();

  // The two that look, in the language of the guide.
  const session = (await driver.cookies()).filter((cookie) => cookie.name !== "hmw-locale");
  const views = [];
  for (const kind of Object.keys(VIEWS)) {
    const context = await browser.newContext({ baseURL: TEST.appUrl, locale: locale === "nl" ? "nl-NL" : "en-GB", timezoneId: "Europe/Amsterdam", ...VIEWS[kind].context });
    await context.addCookies([...session, languageCookie(locale)]);
    views.push({ kind, context, page: await context.newPage() });
  }
  const shot = (name, options) => capture(views, locale, name, options);

  // The parts of the pages the pictures show.
  const room = { x: 16, top: 16, bottom: 16 };
  const domainHead = (target) => target.locator("[data-method]").locator("xpath=ancestor::section[1]/div[1]");
  const domainProof = (target) => target.locator("[data-method]").locator("xpath=ancestor::section[1]/div[./dl]");
  const method = { around: [domainHead, "[data-method]"], pad: { ...room, bottom: 12 } };
  const status = (target) => target.locator("h1").locator("xpath=../following-sibling::span[1]");
  const notes = (target) => target.locator(icon("psychology")).first().locator("xpath=ancestor::section[1]");
  const findingsCard = (target) => target.locator(icon("bug_report")).first().locator('xpath=ancestor::div[contains(@class,"rounded")][1]');
  const underEyebrow = { ...room, top: 48 };
  const numbers = (target) => target.locator(icon("checklist")).first().locator("xpath=ancestor::section[1]/following-sibling::section[1]");

  // 1. A new account: the checklist of the dashboard.
  await shot("dashboard", {
    url: "/dashboard",
    // On a laptop the whole window, menu included, down to the four numbers under the checklist.
    clip: (kind) =>
      kind === "desktop"
        ? { around: [{ card: icon("checklist") }, numbers], fromTop: true, fullWidth: true, pad: { x: 0, top: 0, bottom: 28 } }
        : { around: [{ card: icon("checklist") }] },
  });

  // 2. The domain, and the DNS record that proves control of it.
  await page.goto("/domains");
  await page.locator("#hostname").fill(HOST);
  await page.locator("form:has(#hostname) button").click();
  const domain = await until(() => prisma.domain.findFirst({ where: { userId: user.id, hostname: HOST } }), "the domain row");
  const panel = `/domains?domain=${domain.id}`;
  await shot("domain-dns", { url: `${panel}&method=dns`, clip: method });
  await shot("domain-file", { url: `${panel}&method=file`, clip: method });
  await shot("domain-meta", { url: `${panel}&method=meta`, clip: method });
  await shot("domain-mailbox", { url: `${panel}&method=email`, clip: method });

  await publishTxt(HOST, publishValueFor(domain));
  await page.goto(`${panel}&method=dns`);
  await page.locator('form:has(input[name="method"][value="dns"]) button').first().click();
  await until(async () => (await prisma.domain.findUnique({ where: { id: domain.id } })).status === "VERIFIED", "the DNS check to verify the domain");
  await shot("domain-verified", { url: panel, clip: { around: [domainHead, domainProof], pad: { ...room, bottom: 0 } } });

  // 3. The report passphrase, and the recovery kit that comes with the key.
  await shot("report-key", { url: "/report-key", clip: { around: [{ card: 'input[type="password"]' }] } });
  await page.goto("/report-key");
  const create = page.getByRole("button", { name: "Create report key" });
  await hydrated(create);
  await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await page.getByLabel("Repeat passphrase").fill(PASSPHRASE);
  await create.click();
  await page.getByRole("heading", { name: "Report key is ready" }).waitFor({ timeout: 120_000 });
  await shot("report-key-ready", { url: "/report-key", clip: { around: [{ card: icon("download") }] } });

  // 4. The package and the authorization. An empty queue and a scanner that asks for work give the run page an estimate.
  const worker = patientWorker();
  await drainQueue();
  await worker.claim();
  const choose = async (target) => {
    await target.locator('input[name="domainId"]').first().check({ force: true });
    await target.locator(`label[data-package="${TIER}"]`).click();
    await target.locator(`button[data-start="${TIER}"]`).waitFor({ state: "visible", timeout: 30_000 });
    await target.locator('input[name="consent"]').check({ force: true });
  };
  await shot("choose-package", {
    url: "/assessments/new",
    prepare: choose,
    clip: (kind) =>
      kind === "desktop"
        ? { around: ['label[data-package="RECON"]', '[data-package="on-request"]'], pad: { x: 26, top: 102, bottom: 12 } }
        : { around: ['label[data-package="RECON"]', 'label[data-package="PENTEST"]'], pad: { x: 22, top: 110, bottom: 14 } },
  });
  await shot("authorize-start", { clip: { around: [{ card: 'input[name="consent"]' }, `button[data-start="${TIER}"]`] } });
  await page.goto("/assessments/new");
  await choose(page);
  await hydrated(page.locator(`button[data-start="${TIER}"]`));
  const queuedSince = Date.now();
  await page.locator(`button[data-start="${TIER}"]`).click();
  await payFakeCheckout(page);
  await page.waitForURL(/\/assessments\/(?!new$)[a-z0-9]+$/, { timeout: 90_000 });
  const runId = new URL(page.url()).pathname.split("/").pop();
  const runPage = `/assessments/${runId}`;

  // 5. The scanner takes the run: notes, findings and the first progress update of the package.
  const claim = await worker.claim();
  if (claim.body?.run?.id !== runId) throw new Error(`The scanner got ${claim.body?.run?.id ?? "nothing"} instead of ${runId} (status ${claim.status})`);
  await worker.heartbeat(runId, { version: "guide-screens", ...(claim.body.egress ? { egressIp: claim.body.egress.ip } : {}) });
  const firstSeq = claim.body.nextEventSeq;
  const during = text.thoughts.slice(0, 6);
  await worker.events(runId, during.map((payload, index) => ({ seq: firstSeq + index, type: "thought", payload })));
  const spent = (percent) => Math.ceil((INTERNAL_CAP * percent) / 100);
  const thresholds = claim.body.run.briefingPlan?.thresholds ?? [];
  for (const percent of thresholds.filter((value) => value <= 50)) {
    await worker.progress(runId, { internalCostCents: spent(percent), summary: text.summary(2, HOST), findings: text.findings.slice(0, 2) });
  }
  await worker.progress(runId, { internalCostCents: spent(58), findings: text.findings.slice(0, 4) });
  await shot("test-running", { url: runPage, clip: { around: ["h1", status], before: findingsCard } });
  await shot("test-findings", { clip: { around: [findingsCard] } });
  await shot("test-notes", {
    prepare: async (target) => {
      const expand = notes(target).locator('button[aria-expanded="false"]').first();
      await hydrated(expand);
      await expand.click();
    },
    clip: { around: [notes] },
  });

  // 6. The rest of the run, the sealed report and the end.
  await worker.events(runId, text.thoughts.slice(6).map((payload, index) => ({ seq: firstSeq + during.length + index, type: "thought", payload })));
  for (const percent of thresholds.filter((value) => value > 50)) {
    await worker.progress(runId, { internalCostCents: spent(percent), summary: text.summary(text.findings.length, HOST), findings: text.findings });
  }
  const { reportKey } = claim.body;
  const sealed = await sealForKey({ keyId: reportKey.keyId, publicKeySpki: reportKey.publicKeySpki, plaintext: reportHtml(locale) });
  const upload = await worker.upload(runId, sealed);
  if (upload.status !== 200) throw new Error(`Upload refused: ${upload.status} ${JSON.stringify(upload.body)}`);
  const done = await worker.complete(runId, { status: "COMPLETE", internalCostCents: spent(80), coverage: { routesProbed: 214, complete: true }, findings: text.findings });
  if (done.status !== 200) throw new Error(`Completion refused: ${done.status} ${JSON.stringify(done.body)}`);
  await shot("test-complete", { url: runPage, clip: { around: ["h1", status, "[data-final-report-card]"] } });

  // 7. The mail with the link and the code, and the report opened with the passphrase.
  const delivery = await until(async () => {
    const mails = await inbox({ to: EMAIL, since: queuedSince });
    return mails.map(deliveryFromMail).find((entry) => entry.link && entry.code) ?? null;
  }, "the mail with the delivery link");
  await shot("report-open", { url: new URL(delivery.link).pathname, clip: { around: ["h1", { card: 'input[autocomplete="one-time-code"]' }], pad: underEyebrow } });
  await shot("report-opened", {
    prepare: async (target) => {
      const code = target.locator('input[autocomplete="one-time-code"]');
      await hydrated(code);
      await code.fill(delivery.code);
      await target.locator('input[type="password"]').fill(PASSPHRASE);
      await target.locator('input[type="password"]').locator("xpath=following::button[1]").click();
      await target.locator("iframe[sandbox]").waitFor({ state: "visible", timeout: 120_000 });
    },
    clip: { around: [{ card: '[data-testid="bundle-sha256"]' }, "iframe[sandbox]"] },
  });

  // 8. The public sample report, for the guide about reading a report. Its header stays at the top of the window: leave it out.
  const sample = { url: locale === "en" ? "/sample-report" : `/${locale}/sample-report`, css: "header.fixed{display:none!important}" };
  await shot("report-verdict", { ...sample, clip: { around: ["main > section:nth-of-type(2) .card-lift"] } });
  await shot("report-finding", { clip: { around: ["main > section:nth-of-type(3) details"] } });
  await shot("report-plan", { clip: (kind) => ({ around: ["main > section:nth-of-type(4) > div"], pad: { x: 0, top: 28, bottom: 28 }, ...(kind === "mobile" ? { tall: 980 } : {}) }) });

  for (const view of views) await view.context.close();
  await driver.close();
}


await waitForApp();
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const locale of LOCALES) {
    if (!RUN[locale]) throw new Error(`No example run in "${locale}"`);
    await run(browser, locale);
  }
  if (!WHOLE) {
    const known = fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, "utf8")) : {};
    fs.writeFileSync(MANIFEST, `${JSON.stringify({ ...known, ...manifest }, null, 2)}\n`);
    console.log(`\nSizes written to ${path.relative(WEB_ROOT, MANIFEST)}`);
  }
} finally {
  await browser.close();
  await disconnect();
}
