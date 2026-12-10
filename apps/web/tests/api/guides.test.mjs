// The guides as a search engine and a visitor get them: every page of src/lib/guides.ts answers,
// says what it is in its head, carries structured data that parses, and is reachable from the
// homepage, the guides page and the sitemap. The words themselves are checked without a server
// in tests/unit/guides.test.mjs.

import { before, test } from "node:test";
import assert from "node:assert/strict";
import { TEST } from "../support/env.mjs";
import { waitForApp } from "../support/http.mjs";
import { GUIDES, guidePath } from "../../src/lib/guides.ts";

const SITE = "https://hackmywebsite.ai";

/** A page as a crawler asks for it: no cookie, no language preference, so English. */
async function page(path) {
  const response = await fetch(`${TEST.appUrl}${path}`, { redirect: "manual" });
  return { status: response.status, html: await response.text() };
}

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
  assert.match(text, /at most €50/);
  assert.doesNotMatch(text, /\$\d/, "no dollar amount");
});

test("the links inside every guide lead to a page", async () => {
  const seen = new Map();
  for (const guide of GUIDES) {
    const { html } = await page(guidePath(guide));
    for (const match of html.matchAll(/<a[^>]+href="(\/[^"#?]*)[^"]*"/g)) {
      if (!seen.has(match[1])) seen.set(match[1], guidePath(guide));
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
  const robots = await (await fetch(`${TEST.appUrl}/robots.txt`)).text();
  assert.match(robots, /^Sitemap: https:\/\/hackmywebsite\.ai\/sitemap\.xml$/m);
});

test("an address that is not a guide is not found", async () => {
  assert.equal((await page("/guides/no-such-guide")).status, 404);
});

test("a visitor who reads Dutch gets the homepage section in Dutch and the guide in English", async () => {
  const dutch = { headers: { "accept-language": "nl" } };
  const home = textOf(await (await fetch(`${TEST.appUrl}/`, dutch)).text());
  assert.match(home, /Gidsen en toepassingen\./);
  const guide = await (await fetch(`${TEST.appUrl}${guidePath(GUIDES[0])}`, dutch)).text();
  assert.match(guide, /<html lang="nl"/);
  assert.match(guide, /<article lang="en"/, "an untranslated guide is marked as English");
});
