// The site serves its own fonts and flags, and tells the browser to load from nowhere else.
// No database, no server.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LANGUAGES, LOCALES } from "../../src/i18n/config.ts";
import { CONSENT_COOKIE, CONSENT_DAYS, ORIGIN_COOKIE, ORIGIN_DAYS } from "../../src/lib/consent.ts";
import { cookiesEn } from "../../src/lib/legal/cookies.en.ts";
import { cookiesNl } from "../../src/lib/legal/cookies.nl.ts";
import { PACKAGE_CHOICE_COOKIE, PACKAGE_CHOICE_DAYS } from "../../src/lib/packages.ts";
import { SHARE_IMAGE_SIZE, shareImagePath } from "../../src/lib/share-image.ts";
import { FIRST_FONTS, FLAGS_URL, FONTS_URL } from "../../src/lib/site-assets.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PUBLIC_DIR = path.join(ROOT, "public");
const inPublic = (address) => path.join(PUBLIC_DIR, ...address.split("/").filter(Boolean));

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx|css)$/.test(entry.name) ? [full] : [];
  });
}

test("the stylesheet of the fonts names only files that are there, and no other site", () => {
  const css = fs.readFileSync(inPublic(`${FONTS_URL}/fonts.css`), "utf8");
  const files = [...css.matchAll(/url\(([^)]+)\)/g)].map(([, address]) => address);
  assert.ok(files.length > 30, `${files.length} font files`);
  for (const address of files) {
    assert.ok(address.startsWith(`${FONTS_URL}/`) && address.endsWith(".woff2"), address);
    // "wOF2": a font file, not an error page saved under that name.
    assert.equal(fs.readFileSync(inPublic(address)).subarray(0, 4).toString("latin1"), "wOF2", address);
  }
  assert.doesNotMatch(css, /https?:|\/\/fonts\./);
  for (const family of ["Inter", "Fraunces", "Reddit Sans", "Fira Sans", "Material Symbols Outlined"]) assert.ok(css.includes(`font-family: "${family}"`), family);
  assert.match(css, /\.material-symbols-outlined \{[^}]*font-feature-settings: "liga"/);
  for (const file of FIRST_FONTS) assert.ok(files.includes(`${FONTS_URL}/${file}`), file);
});

test("every font and every flag comes with its licence", () => {
  const licences = fs.readdirSync(inPublic(FONTS_URL)).filter((name) => name.startsWith("LICENSE-"));
  assert.deepEqual(licences.sort(), ["LICENSE-fira-sans.txt", "LICENSE-fraunces.txt", "LICENSE-inter.txt", "LICENSE-material-symbols.txt", "LICENSE-reddit-sans.txt"]);
  for (const name of licences) assert.match(fs.readFileSync(inPublic(`${FONTS_URL}/${name}`), "utf8"), /SIL Open Font License|Apache License/);
  assert.match(fs.readFileSync(inPublic(`${FLAGS_URL}LICENSE.txt`), "utf8"), /MIT License/);
});

test("every language of the picker has its flag, a plain picture", () => {
  assert.equal(LANGUAGES.length, LOCALES.length);
  for (const { flag } of LANGUAGES) {
    const svg = fs.readFileSync(inPublic(`${FLAGS_URL}${flag}.svg`), "utf8");
    assert.match(svg, /^\s*<svg[\s>]/, flag);
    assert.doesNotMatch(svg, /<script|\son[a-z]+\s*=|href\s*=\s*["']\s*(?:https?:|\/\/|javascript:)/i, flag);
  }
  const flags = fs.readdirSync(inPublic(FLAGS_URL)).filter((name) => name.endsWith(".svg"));
  assert.deepEqual(flags.sort(), LANGUAGES.map(({ flag }) => `${flag}.svg`).sort(), "no flag without a language");
});

test("no page asks another party for a font or a flag", () => {
  for (const file of sourceFiles(path.join(ROOT, "src"))) {
    const text = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(text, /fonts\.googleapis\.com|fonts\.gstatic\.com|react-circle-flags\.pages\.dev|hatscripts\.github\.io/i, path.relative(ROOT, file));
  }
  const picker = fs.readFileSync(path.join(ROOT, "src", "components", "language-picker.tsx"), "utf8");
  const drawn = picker.match(/<CircleFlag\b[^>]*>/g) ?? [];
  assert.ok(drawn.length >= 2);
  for (const tag of drawn) assert.ok(tag.includes("cdnUrl={FLAGS_URL}"), tag);
});

test("every language has a picture for a shared link, 1200 by 630", () => {
  assert.deepEqual(SHARE_IMAGE_SIZE, { width: 1200, height: 630 });
  for (const locale of LOCALES) {
    const png = fs.readFileSync(inPublic(shareImagePath(locale)));
    assert.equal(png.subarray(1, 4).toString("latin1"), "PNG", locale);
    // The size is in the first chunk of a PNG: width at byte 16, height at byte 20.
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630], locale);
    assert.ok(png.length < 300_000, `${locale}: ${png.length} bytes`);
  }
  assert.deepEqual(fs.readdirSync(inPublic("/og")).sort(), LOCALES.map((locale) => `${locale}.png`).sort());
});

test("the cookie statement names the cookie of the chosen package, the cookies for statistics, and no font or flag of another party", () => {
  for (const text of [cookiesNl, cookiesEn]) {
    const all = JSON.stringify(text);
    assert.ok(all.includes(PACKAGE_CHOICE_COOKIE));
    assert.ok(all.includes(`${PACKAGE_CHOICE_DAYS} `), "how long the cookie lasts");
    // The answer about cookies for statistics, and the cookies a yes allows (owner decision of 14 December 2026).
    for (const cookie of [CONSENT_COOKIE, ORIGIN_COOKIE, "_ga"]) assert.ok(all.includes(cookie), cookie);
    assert.ok(all.includes(`${ORIGIN_DAYS} `), "how long the origin cookie lasts");
    assert.equal(CONSENT_DAYS, 180, "the statement says six months");
    assert.match(all, /Google Analytics/);
    // The two hosts the site no longer asks for a file.
    assert.doesNotMatch(all, /Google Fonts|googleapis|gstatic|pages\.dev/);
  }
});

// The policy of a build, not of `next dev`: the config reads NODE_ENV when it is loaded.
process.env.NODE_ENV = "production";
delete process.env.STRIPE_API_BASE;
const { default: nextConfig } = await import("../../next.config.ts");
const rules = await nextConfig.headers();
const headerOf = (source, key) => rules.find((rule) => rule.source === source)?.headers.find((header) => header.key === key)?.value;

test("the content security policy lets a page load from this site, and from Google Analytics for a visitor who agreed", () => {
  const policy = headerOf("/:path*", "Content-Security-Policy");
  assert.ok(policy);
  const directives = new Map(policy.split("; ").map((part) => [part.split(" ")[0], part.split(" ").slice(1)]));
  assert.deepEqual(directives.get("default-src"), ["'self'"]);
  // The tag of Google Analytics is the one script of another host (owner decision of 14 December 2026). It is
  // loaded only after a yes to the cookies for statistics (src/components/consent.tsx).
  assert.deepEqual(directives.get("script-src"), ["'self'", "'unsafe-inline'", "https://*.googletagmanager.com"], "no eval in a build, and no other host than the tag");
  assert.deepEqual(directives.get("connect-src"), ["'self'", "blob:", "https://*.google-analytics.com", "https://*.analytics.google.com", "https://*.googletagmanager.com"]);
  assert.deepEqual(directives.get("img-src"), ["'self'", "data:", "blob:", "https://*.google-analytics.com", "https://*.googletagmanager.com"]);
  assert.deepEqual(directives.get("font-src"), ["'self'", "data:"]);
  assert.deepEqual(directives.get("style-src"), ["'self'", "'unsafe-inline'"]);
  assert.deepEqual(directives.get("frame-src"), ["'self'"]);
  assert.deepEqual(directives.get("object-src"), ["'none'"]);
  assert.deepEqual(directives.get("base-uri"), ["'self'"]);
  assert.deepEqual(directives.get("frame-ancestors"), ["'none'"]);
  // Paying is a form that ends on Stripe's checkout page.
  assert.deepEqual(directives.get("form-action"), ["'self'", "https://checkout.stripe.com"]);
  // Every other host in the whole policy: Stripe's checkout and the three of Google Analytics, nothing more.
  const hosts = new Set([...directives.values()].flat().filter((source) => /^[a-z]+:\/\/|\./.test(source)));
  assert.deepEqual([...hosts].sort(), ["https://*.analytics.google.com", "https://*.google-analytics.com", "https://*.googletagmanager.com", "https://checkout.stripe.com"]);
  assert.ok(![...directives.values()].flat().includes("*"));
});

test("the fonts and the flags may be kept for a year: their folder carries a version", () => {
  assert.match(FONTS_URL, /^\/fonts\/v\d+$/);
  assert.match(FLAGS_URL, /^\/flags\/v\d+\/$/);
  for (const source of ["/fonts/:path*", "/flags/:path*"]) assert.equal(headerOf(source, "Cache-Control"), "public, max-age=31536000, immutable");
});
