// The guides as a search engine and a visitor get them: every page of src/lib/guides.ts answers,
// says what it is in its head, carries structured data that parses, and is reachable from the
// homepage, the guides page and the sitemap. The same for the language addresses of the public
// pages ("/nl/guides/<slug>", see "Language addresses" in src/i18n/config.ts): each address shows
// one language, names the others, and exists only where that language has its own text.
// The words themselves are checked without a server in tests/unit/guides.test.mjs.

import { before, test } from "node:test";
import assert from "node:assert/strict";
import { TEST } from "../support/env.mjs";
import { waitForApp } from "../support/http.mjs";
import { GUIDES, figuresOf, guidePath, screenPath } from "../../src/lib/guides.ts";

const SITE = "https://hackmywebsite.ai";
const DUTCH = "/nl";
const PUBLIC_PAGES = ["/", "/sample-report", "/guides", ...GUIDES.map((guide) => guidePath(guide))];
// The languages the homepage and the sample report are translated into: all of them.
const LANGUAGES = ["en", "de", "fr", "nl", "es", "it", "pt", "pl", "bg", "cs", "da", "el", "et", "fi", "hr", "hu", "lv", "lt", "nb", "ro", "sk", "sl", "sv", "uk", "tr", "ru", "ja", "ko", "zh", "hi", "ar"];

/** A page as a crawler asks for it: no cookie, no language preference, so English unless the address names a language. */
async function page(path, headers = {}) {
  const response = await fetch(`${TEST.appUrl}${path}`, { redirect: "manual", headers });
  return { status: response.status, location: response.headers.get("location"), html: await response.text() };
}

/** "/guides/x" in Dutch is "/nl/guides/x", and "/" is "/nl". */
const dutch = (path) => (path === "/" ? DUTCH : `${DUTCH}${path}`);

/** Where a redirect leads, as a path on our own site. */
const target = (location) => {
  const url = new URL(location, TEST.appUrl);
  return `${url.pathname}${url.search}`;
};

/** The hreflang alternates in the head of a page: { en: "https://...", nl: "https://...", "x-default": "https://..." }. */
const alternates = (html) =>
  Object.fromEntries([...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]*)"/gi)].map((match) => [match[1], match[2]]));

/** The address of the homepage as the head writes it: without the closing slash. */
const absolute = (path) => (path === "/" ? SITE : `${SITE}${path}`);

function textOf(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");
}

const head = (html, pattern) => (html.match(pattern) || [])[1];
const structured = (html) =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap((match) => {
    const data = JSON.parse(match[1]);
    return data["@graph"] || [data];
  });

before(async () => {
  await waitForApp();
});

test("every guide is a page with one title, a description and its own address", async () => {
  const titles = new Set();
  for (const guide of GUIDES) {
    const path = guidePath(guide);
    const { status, html } = await page(path);
    assert.equal(status, 200, path);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, `${path}: one h1`);
    const title = head(html, /<title>([^<]*)<\/title>/);
    assert.match(title, / \| hackmywebsite\.ai$/, `${path}: title`);
    assert.ok(!titles.has(title), `${path}: a title of its own`);
    titles.add(title);
    const description = head(html, /<meta name="description" content="([^"]*)"/);
    assert.ok(description && description.length >= 110, `${path}: description`);
    assert.equal(head(html, /<link rel="canonical" href="([^"]*)"/), `${SITE}${path}`, `${path}: canonical`);
    assert.equal(head(html, /<meta property="og:type" content="([^"]*)"/), "article", `${path}: og:type`);
    assert.match(html, /<html lang="en"/, `${path}: English at the address without a language`);
    assert.match(html, /<article lang="en"/, `${path}: the article says its language`);
  }
});

test("every guide carries structured data that parses", async () => {
  for (const guide of GUIDES) {
    const path = guidePath(guide);
    const nodes = structured((await page(path)).html);
    const types = nodes.map((node) => node["@type"]);
    const article = nodes.find((node) => node["@type"] === "Article" || node["@type"] === "TechArticle");
    assert.ok(article, `${path}: an article`);
    assert.equal(article.mainEntityOfPage, `${SITE}${path}`);
    assert.equal(article.dateModified, guide.updated);
    assert.equal(article.inLanguage, "en");
    assert.ok(types.includes("BreadcrumbList"), `${path}: breadcrumbs`);
    const faq = nodes.find((node) => node["@type"] === "FAQPage");
    assert.ok(faq && faq.mainEntity.length >= 3, `${path}: questions`);
    for (const question of faq.mainEntity) {
      assert.doesNotMatch(`${question.name} ${question.acceptedAnswer.text}`, /[`{}]|\]\(/, `${path}: plain text in the structured data`);
    }
    assert.equal(types.includes("HowTo"), guide.howToSection !== undefined, `${path}: how-to steps`);
  }
});

test("a guide shows its screens in the language of the page, described, sized, and with a picture that loads", async () => {
  const sitemap = await (await fetch(`${TEST.appUrl}/sitemap.xml`)).text();
  const pictures = new Set();
  let shown = 0;
  for (const guide of GUIDES) {
    const names = [...new Set(figuresOf(guide).map((figure) => figure.name))];
    for (const [language, path] of [["en", guidePath(guide)], ["nl", dutch(guidePath(guide))]]) {
      const { html } = await page(path);
      // A screen is a figure with a picture in it; a code sample is a figure without one.
      const drawn = html.match(/<figure[^>]*><picture>/g) || [];
      assert.equal(drawn.length, figuresOf(guide).length, `${path}: every screen of the guide is on the page`);
      const article = structured(html).find((node) => node["@type"] === "Article" || node["@type"] === "TechArticle");
      assert.deepEqual(article.image ?? [], names.map((name) => `${SITE}${screenPath(language, name)}`), `${path}: the screens in the structured data`);
      const entry = sitemap.split("<url>").find((part) => part.trimStart().startsWith(`<loc>${SITE}${path}</loc>`));
      assert.ok(entry, `${path} is in the sitemap`);
      for (const name of names) {
        const wide = screenPath(language, name);
        const narrow = screenPath(language, name, true);
        const image = html.match(new RegExp(`<img[^>]*src="${wide}"[^>]*>`));
        assert.ok(image, `${path}: ${wide} is on the page`);
        assert.match(image[0], /alt="[^"]{60,}"/, `${path}: ${name} is described for a reader who cannot see it`);
        assert.match(image[0], /width="[0-9]{3,4}"/, `${path}: ${name} states its width`);
        assert.match(image[0], /height="[0-9]{3,4}"/, `${path}: ${name} states its height`);
        assert.match(image[0], /loading="lazy"/, `${path}: ${name} loads when the reader gets near`);
        assert.match(html, new RegExp(`<source[^>]*media="[(]max-width: 639px[)]"[^>]*srcset="${narrow}"`, "i"), `${path}: ${name} has a picture for a narrow window`);
        assert.ok(entry.includes(`<image:loc>${SITE}${wide}</image:loc>`), `${path}: ${wide} is in the sitemap`);
        pictures.add(wide);
        pictures.add(narrow);
        shown += 1;
      }
    }
  }
  assert.ok(shown >= 40, "the guides show screens in English and in Dutch");
  for (const picture of pictures) {
    const response = await fetch(`${TEST.appUrl}${picture}`);
    assert.equal(response.status, 200, picture);
    assert.equal(response.headers.get("content-type"), "image/webp", picture);
  }
});

test("a guide shows no unfilled placeholder, no message key, no em dash and no emoji", async () => {
  for (const path of ["/guides", ...GUIDES.map((guide) => guidePath(guide))]) {
    const text = textOf((await page(path)).html);
    assert.doesNotMatch(text, /\{[a-zA-Z]+\}/, `${path}: an unfilled placeholder`);
    assert.doesNotMatch(text, /\b(items|sections|kinds)\.[a-zA-Z0-9]+\./, `${path}: a message key`);
    assert.ok(!text.includes("—"), `em dash on ${path}`);
    assert.doesNotMatch(text, /\p{Extended_Pictographic}/u, `emoji on ${path}`);
  }
});

test("the prices in a guide are the prices the portal sells", async () => {
  const text = textOf((await page("/guides/quick-scan-vs-pentest-vs-deep")).html);
  for (const price of ["€249", "€990", "from €2,490"]) assert.ok(text.includes(price), `${price} on the package guide`);
  // The guides quote the highest clean-result fee of the packages, the one of Deep (guideValues in src/lib/guide-content.ts).
  assert.match(text, /at most €200\b/);
  assert.doesNotMatch(text, /\$\d/, "no dollar amount");
});

test("the links inside every guide lead to a page, in English and in Dutch", async () => {
  const seen = new Map();
  for (const guide of GUIDES) {
    for (const path of [guidePath(guide), dutch(guidePath(guide))]) {
      const { html } = await page(path);
      for (const match of html.matchAll(/<a[^>]+href="(\/[^"#?]*)[^"]*"/g)) {
        if (!seen.has(match[1])) seen.set(match[1], path);
      }
    }
  }
  for (const [path, from] of seen) {
    const { status } = await page(path);
    assert.ok([200, 307, 308].includes(status), `${path} (linked from ${from}) answered ${status}`);
  }
});

test("the homepage and the guides page link to every guide", async () => {
  const home = (await page("/")).html;
  const hub = await page("/guides");
  assert.equal(hub.status, 200);
  assert.equal(head(hub.html, /<link rel="canonical" href="([^"]*)"/), `${SITE}/guides`);
  assert.equal(head(home, /<link rel="canonical" href="([^"]*)"/), SITE);
  for (const guide of GUIDES) {
    assert.ok(home.includes(`href="${guidePath(guide)}"`), `the homepage links to ${guide.slug}`);
    assert.ok(hub.html.includes(`href="${guidePath(guide)}"`), `the guides page links to ${guide.slug}`);
  }
  assert.ok(home.includes('href="/guides"'), "the homepage links to the guides page");
});

test("the sitemap lists the public pages and nothing of the portal", async () => {
  const response = await fetch(`${TEST.appUrl}/sitemap.xml`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /xml/);
  const urls = [...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
  for (const path of ["/", "/sample-report", "/guides", ...GUIDES.map((guide) => guidePath(guide))]) {
    assert.ok(urls.includes(`${SITE}${path}`), `${path} is in the sitemap`);
  }
  for (const url of urls) {
    assert.doesNotMatch(url, /\/(admin|api|dashboard|assessments|domains|wallet|delivery|report-key|login|start)(\/|$)/, `${url} does not belong in the sitemap`);
  }
  assert.equal(new Set(urls).size, urls.length, "no address twice");
  const robots = await (await fetch(`${TEST.appUrl}/robots.txt`)).text();
  assert.match(robots, /^Sitemap: https:\/\/hackmywebsite\.ai\/sitemap\.xml$/m);
});

test("an address that is not a guide is not found", async () => {
  assert.equal((await page("/guides/no-such-guide")).status, 404);
  assert.equal((await page(`${DUTCH}/guides/no-such-guide`)).status, 404);
});

// ------------------------------------------------------------ language addresses

test("every guide has a Dutch page at its own address, with Dutch text", async () => {
  const titles = new Set();
  for (const guide of GUIDES) {
    const english = await page(guidePath(guide));
    const path = dutch(guidePath(guide));
    const { status, html } = await page(path);
    assert.equal(status, 200, path);
    assert.match(html, /<html lang="nl"/, `${path}: the page says it is Dutch`);
    assert.match(html, /<article lang="nl"/, `${path}: the article says it is Dutch`);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, `${path}: one h1`);
    const title = head(html, /<title>([^<]*)<\/title>/);
    assert.match(title, / \| hackmywebsite\.ai$/, `${path}: title`);
    assert.notEqual(title, head(english.html, /<title>([^<]*)<\/title>/), `${path}: a Dutch title`);
    assert.ok(!titles.has(title), `${path}: a title of its own`);
    titles.add(title);
    const description = head(html, /<meta name="description" content="([^"]*)"/);
    assert.ok(description && description.length >= 110, `${path}: description`);
    assert.notEqual(description, head(english.html, /<meta name="description" content="([^"]*)"/), `${path}: a Dutch description`);
    assert.equal(head(html, /<link rel="canonical" href="([^"]*)"/), `${SITE}${path}`, `${path}: its own canonical`);
    assert.equal(head(html, /<meta property="og:url" content="([^"]*)"/), `${SITE}${path}`, `${path}: og:url`);
    const article = structured(html).find((node) => node["@type"] === "Article" || node["@type"] === "TechArticle");
    assert.equal(article.inLanguage, "nl", `${path}: structured data in Dutch`);
    assert.equal(article.mainEntityOfPage, `${SITE}${path}`);
  }
});

test("a guide names its English and its Dutch address, and x-default, in both languages", async () => {
  for (const guide of GUIDES) {
    const path = guidePath(guide);
    const expected = { en: `${SITE}${path}`, nl: `${SITE}${dutch(path)}`, "x-default": `${SITE}${path}` };
    assert.deepEqual(alternates((await page(path)).html), expected, `${path}: alternates`);
    assert.deepEqual(alternates((await page(dutch(path))).html), expected, `${dutch(path)}: alternates`);
  }
  const hub = { en: `${SITE}/guides`, nl: `${SITE}/nl/guides`, "x-default": `${SITE}/guides` };
  assert.deepEqual(alternates((await page("/guides")).html), hub);
  const dutchHub = await page("/nl/guides");
  assert.equal(dutchHub.status, 200);
  assert.deepEqual(alternates(dutchHub.html), hub);
  assert.equal(head(dutchHub.html, /<link rel="canonical" href="([^"]*)"/), `${SITE}/nl/guides`);
});

test("the homepage and the sample report have an address in every language", async () => {
  for (const path of ["/", "/sample-report"]) {
    const expected = Object.fromEntries(LANGUAGES.map((locale) => [locale, locale === "en" ? absolute(path) : `${SITE}/${locale}${path === "/" ? "" : path}`]));
    expected["x-default"] = absolute(path);
    assert.deepEqual(alternates((await page(path)).html), expected, `${path}: alternates`);
    for (const locale of ["nl", "de", "ja", "ar"]) {
      const address = `/${locale}${path === "/" ? "" : path}`;
      const { status, html } = await page(address);
      assert.equal(status, 200, address);
      assert.match(html, new RegExp(`<html lang="${locale}"`), `${address}: language`);
      assert.equal(head(html, /<link rel="canonical" href="([^"]*)"/), `${SITE}${address}`, `${address}: canonical`);
      assert.deepEqual(alternates(html), expected, `${address}: alternates`);
    }
  }
  assert.match((await page("/ar")).html, /<html lang="ar" dir="rtl"/);
  assert.match(textOf((await page("/nl")).html), /Gidsen en toepassingen\./);
  // The line the site is named after stays English in every language; the headline under it is translated.
  assert.match(textOf((await page("/nl")).html), /You gotta hack yourself before they wreck yourself\./);
  assert.match(textOf((await page("/nl")).html), /Laat je website testen door AI-agents, voordat een hacker het doet\./);
});

test("a Dutch page links to Dutch pages", async () => {
  const pages = ["/nl", "/nl/guides", "/nl/sample-report", dutch(guidePath(GUIDES[0])), dutch(guidePath(GUIDES[5]))];
  for (const path of pages) {
    const { html } = await page(path);
    for (const match of html.matchAll(/<a[^>]+href="(\/[^"#?]*)[^"]*"/g)) {
      assert.ok(!PUBLIC_PAGES.includes(match[1]), `${path} links to the English address ${match[1]}`);
    }
  }
  const home = (await page("/nl")).html;
  const hub = (await page("/nl/guides")).html;
  for (const guide of GUIDES) {
    assert.ok(home.includes(`href="${dutch(guidePath(guide))}"`), `the Dutch homepage links to ${guide.slug}`);
    assert.ok(hub.includes(`href="${dutch(guidePath(guide))}"`), `the Dutch guides page links to ${guide.slug}`);
  }
  for (const href of ["/nl/guides", "/nl/sample-report", "/nl#pricing"]) assert.ok(home.includes(`href="${href}"`), `the Dutch homepage links to ${href}`);
  // Pages without a language address keep theirs.
  for (const href of ["/start", "/login", "/abuse"]) assert.ok(home.includes(`href="${href}"`), `the Dutch homepage links to ${href}`);
});

test("a Dutch guide shows no unfilled placeholder, no message key, no em dash, and the portal's prices", async () => {
  for (const path of ["/nl/guides", ...GUIDES.map((guide) => dutch(guidePath(guide)))]) {
    const text = textOf((await page(path)).html);
    assert.doesNotMatch(text, /\{[a-zA-Z]+\}/, `${path}: an unfilled placeholder`);
    assert.doesNotMatch(text, /\b(items|sections|kinds)\.[a-zA-Z0-9]+\./, `${path}: a message key`);
    assert.ok(!text.includes("—"), `em dash on ${path}`);
    assert.doesNotMatch(text, /\p{Extended_Pictographic}/u, `emoji on ${path}`);
  }
  const text = textOf((await page("/nl/guides/quick-scan-vs-pentest-vs-deep")).html);
  for (const price of [/€\s249\b/, /€\s990\b/, /vanaf €\s2\.490\b/, /maximaal €\s200\b/]) assert.match(text, price, `${price} on the Dutch package guide`);
  assert.doesNotMatch(text, /\$\d/, "no dollar amount");
});

test("English has no prefix: /en leads to the address without it, for good", async () => {
  for (const path of ["/", "/guides", "/sample-report", guidePath(GUIDES[0])]) {
    const { status, location } = await page(`/en${path === "/" ? "" : path}`);
    assert.equal(status, 308, `/en${path}`);
    assert.equal(target(location), path);
  }
  const withQuery = await page(`/en${guidePath(GUIDES[0])}?utm_source=x`);
  assert.equal(target(withQuery.location), `${guidePath(GUIDES[0])}?utm_source=x`, "the query stays");
});

test("a language without its own text for a page has no address for it", async () => {
  // German has the homepage and the sample report, and no guides: its guide addresses lead to English.
  for (const path of ["/guides", guidePath(GUIDES[0]), guidePath(GUIDES[7])]) {
    const { status, location } = await page(`/de${path}`);
    assert.equal(status, 307, `/de${path}: a temporary redirect, the text may come later`);
    assert.equal(target(location), path);
    assert.equal(alternates((await page(path)).html).de, undefined, `${path} does not offer German`);
  }
  // On the German homepage the links to the guides therefore lead to the English addresses.
  const home = (await page("/de")).html;
  assert.ok(home.includes(`href="${guidePath(GUIDES[0])}"`));
  assert.ok(home.includes('href="/guides"'));
  assert.ok(home.includes('href="/de/sample-report"'));
});

test("a language code in front of any other page is not an address", async () => {
  for (const path of ["/nl/login", "/nl/start", "/nl/abuse", "/nl/dashboard", "/nl/admin", "/nl/pricing", "/xx/guides", "/nl/nl/guides", "/NL/guides"]) {
    assert.equal((await page(path)).status, 404, path);
  }
  // The pages themselves are where they always were (/start sends a visitor on to the order page).
  for (const path of ["/login", "/abuse"]) assert.equal((await page(path)).status, 200, path);
  assert.equal((await page("/start")).status, 307, "/start");
});

test("the address decides the language, before the cookie and the browser", async () => {
  const path = guidePath(GUIDES[1]);
  const german = { cookie: "hmw-locale=de", "accept-language": "fr" };
  assert.match((await page(dutch(path), german)).html, /<html lang="nl"/);
  assert.match((await page("/nl", german)).html, /<html lang="nl"/);
  // Only the proxy may say which language an address names.
  const planted = await page(path, { "x-hmw-locale": "nl" });
  assert.match(planted.html, /<html lang="en"/, "a client cannot plant the language header");
  assert.match((await page("/dashboard", { "x-hmw-locale": "nl" })).location || "", /\/login/, "the portal is not affected");
});

test("without a language in the address, the cookie and the browser language still choose", async () => {
  const path = guidePath(GUIDES[0]);
  for (const headers of [{ cookie: "hmw-locale=nl" }, { "accept-language": "nl-NL, nl;q=0.9, en;q=0.8" }]) {
    const { status, html } = await page(path, headers);
    assert.equal(status, 200, "no redirect: the address stays");
    assert.match(html, /<html lang="nl"/);
    assert.match(html, /<article lang="nl"/);
    // The page shown is the Dutch one, so it names the Dutch address as the one that counts.
    assert.equal(head(html, /<link rel="canonical" href="([^"]*)"/), `${SITE}${dutch(path)}`);
    assert.ok(html.includes(`href="${dutch(guidePath(GUIDES[1]))}"`), "its links lead to Dutch addresses");
  }
  const home = await page("/", { "accept-language": "nl" });
  assert.equal(home.status, 200);
  assert.match(textOf(home.html), /Gidsen en toepassingen\./);
  assert.equal(head(home.html, /<link rel="canonical" href="([^"]*)"/), `${SITE}/nl`);
  // The cookie wins over the browser, as before.
  assert.match((await page("/", { cookie: "hmw-locale=en", "accept-language": "nl" })).html, /<html lang="en"/);
});

test("a visitor who reads German gets the homepage in German and the guide in English, marked as English", async () => {
  const german = { cookie: "hmw-locale=de" };
  const path = guidePath(GUIDES[0]);
  const guide = await page(path, german);
  assert.equal(guide.status, 200);
  assert.match(guide.html, /<html lang="de"/);
  assert.match(guide.html, /<article lang="en"/, "an untranslated guide is marked as English");
  assert.equal(head(guide.html, /<link rel="canonical" href="([^"]*)"/), `${SITE}${path}`, "and keeps the English address as its own");
  assert.equal(structured(guide.html).find((node) => node["@type"] === "Article" || node["@type"] === "TechArticle").inLanguage, "en");
  assert.equal(head((await page("/", german)).html, /<link rel="canonical" href="([^"]*)"/), `${SITE}/de`);
});

test("/pricing leads to the pricing section in the visitor's language", async () => {
  assert.equal(target((await page("/pricing")).location), "/");
  assert.equal(new URL((await page("/pricing")).location, TEST.appUrl).hash, "#pricing");
  assert.equal(new URL((await page("/pricing", { cookie: "hmw-locale=nl" })).location, TEST.appUrl).pathname, "/nl");
});

test("the sitemap lists every language version, each with all its alternates", async () => {
  const xml = await (await fetch(`${TEST.appUrl}/sitemap.xml`)).text();
  const entries = new Map(
    [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((match) => [
      (match[1].match(/<loc>([^<]+)<\/loc>/) || [])[1],
      Object.fromEntries([...match[1].matchAll(/<xhtml:link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g)].map((link) => [link[1], link[2]])),
    ]),
  );
  // A guide: English and Dutch, and nothing else.
  for (const guide of GUIDES) {
    const path = guidePath(guide);
    const expected = { en: `${SITE}${path}`, nl: `${SITE}${dutch(path)}`, "x-default": `${SITE}${path}` };
    assert.deepEqual(entries.get(`${SITE}${path}`), expected, `${path} in the sitemap`);
    assert.deepEqual(entries.get(`${SITE}${dutch(path)}`), expected, `${dutch(path)} in the sitemap`);
  }
  assert.deepEqual(Object.keys(entries.get(`${SITE}/nl/guides`)).sort(), ["en", "nl", "x-default"]);
  // The homepage and the sample report: every language.
  for (const path of ["/", "/sample-report"]) {
    const own = entries.get(`${SITE}${path}`);
    assert.deepEqual(Object.keys(own).sort(), [...LANGUAGES, "x-default"].sort(), `${path}: every language`);
    for (const locale of LANGUAGES.filter((entry) => entry !== "en")) {
      const address = `${SITE}/${locale}${path === "/" ? "" : path}`;
      assert.equal(own[locale], address);
      assert.deepEqual(entries.get(address), own, `${address} names the same alternates`);
    }
  }
  // Every alternate is itself listed, and an English fallback is never offered as a translation.
  for (const [url, languages] of entries) {
    for (const address of Object.values(languages)) assert.ok(entries.has(address), `${address} (alternate of ${url}) is listed`);
  }
  for (const url of entries.keys()) assert.doesNotMatch(url, /\/(de|fr|es|ja)\/guides/, `${url} is not a translation`);
  assert.deepEqual(entries.get(`${SITE}/abuse`), {}, "/abuse has one address");
});
