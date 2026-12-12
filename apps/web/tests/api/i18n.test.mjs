// The language of the customer-facing site: the hmw-locale cookie, Accept-Language, the
// html lang/dir attributes and the fallback to English for a missing key.

import { before, test } from "node:test";
import assert from "node:assert/strict";
import { TEST } from "../support/env.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { uniqueEmail } from "../support/factories.mjs";

const htmlTag = (html) => html.match(/<html[^>]*>/)?.[0] || "";

async function home(headers = {}) {
  const response = await fetch(`${TEST.appUrl}/`, { headers });
  assert.equal(response.status, 200);
  return response.text();
}

before(() => waitForApp());

test("without a cookie or matching browser language the site is English", async () => {
  const tag = htmlTag(await home());
  assert.match(tag, /lang="en"/);
  assert.match(tag, /dir="ltr"/);
});

test("the hmw-locale cookie sets the language of the homepage and the dashboard", async () => {
  assert.match(htmlTag(await home({ cookie: "hmw-locale=de" })), /lang="de"/);
  assert.match(htmlTag(await home({ cookie: "hmw-locale=ja" })), /lang="ja"/);
  const client = new Client();
  await client.loginAs(uniqueEmail("i18n"));
  client.cookies.set("hmw-locale", "de");
  const dashboard = await client.get("/dashboard");
  assert.equal(dashboard.status, 200);
  assert.match(htmlTag(await dashboard.text()), /lang="de"/);
});

test("Arabic is right to left", async () => {
  assert.match(htmlTag(await home({ cookie: "hmw-locale=ar" })), /lang="ar" dir="rtl"/);
});

test("an unknown cookie value falls back to English; Accept-Language is used when there is no cookie", async () => {
  assert.match(htmlTag(await home({ cookie: "hmw-locale=xx" })), /lang="en"/);
  assert.match(htmlTag(await home({ "accept-language": "fr-CH, fr;q=0.9, en;q=0.8" })), /lang="fr"/);
  assert.match(htmlTag(await home({ "accept-language": "sw, xx;q=0.5" })), /lang="en"/);
});

test("every key renders as text in another locale, none as a raw key path", async () => {
  // The locale files fall back to English per key (tests/unit/i18n-translator.test.mjs checks
  // that rule on the translator itself, without rewriting files under the running app).
  const html = await home({ cookie: "hmw-locale=de" });
  // The footer and the title of the tab are translated; the name of the site stays as it is.
  assert.match(html, /Nur autorisierte Prüfungen\. Das Eigentum wird vor dem Start eines Laufs geprüft\./);
  assert.match(html, /<title>Sicherheitstest für Ihre Website durch KI-Agenten \| hackmywebsite\.ai<\/title>/);
  assert.doesNotMatch(html, />s*(footer|siteHeader|home).[a-zA-Z.]+s*</);
});
