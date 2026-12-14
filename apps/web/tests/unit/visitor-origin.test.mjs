// Where a visitor came from (src/lib/visitor-origin.ts) and the one choice about cookies
// (src/lib/consent.ts): the rules, without the app. Which pages are counted and which are reported to
// Google Analytics is decided here, so the addresses that carry a secret are checked by name.

import { test } from "node:test";
import assert from "node:assert/strict";
import { CONSENT_COOKIE, CONSENT_DAYS, ORIGIN_COOKIE, ORIGIN_DAYS, consentFrom, measurementIdFrom, reportedAddress } from "../../src/lib/consent.ts";
import {
  ORIGIN_CHANNELS,
  ORIGIN_LIMITS,
  decodeOrigin,
  encodeOrigin,
  hasCampaignParams,
  isInternalReferrer,
  isVisitRequest,
  landingPage,
  measuredPage,
  originKey,
  originOf,
} from "../../src/lib/visitor-origin.ts";

const OWN = ["hackmywebsite.ai"];
const from = (query, referrer = null) => originOf({ params: new URLSearchParams(query), referrer, ownHosts: OWN });

test("an advertisement click of Google is Google Ads, with its campaign and search term", () => {
  // The click id Google adds is enough, also without a single utm parameter.
  assert.deepEqual(from("gclid=abc123"), { channel: "google_ads", source: "google", medium: "cpc", campaign: "", term: "" });
  assert.deepEqual(from("gbraid=x").channel, "google_ads");
  assert.deepEqual(from("utm_source=google&utm_medium=cpc&utm_campaign=NL-Search&utm_term=Pentest+Kosten&gclid=abc"), {
    channel: "google_ads",
    source: "google",
    medium: "cpc",
    campaign: "nl-search",
    term: "pentest kosten",
  });
  // The address wins over the page that sent the visitor: an advertisement click arrives from google.com too.
  assert.equal(from("utm_source=google&utm_medium=cpc", "https://www.google.com/").channel, "google_ads");
});

test("other advertisements, mail, social media and tagged links each have their channel", () => {
  assert.deepEqual(from("msclkid=1"), { channel: "paid", source: "bing", medium: "cpc", campaign: "", term: "" });
  assert.equal(from("utm_source=linkedin&utm_medium=paid-social").channel, "paid");
  assert.equal(from("utm_source=newsletter&utm_medium=email&utm_campaign=december").channel, "email");
  assert.equal(from("utm_source=linkedin&utm_medium=social").channel, "social");
  assert.equal(from("utm_source=facebook").channel, "social");
  assert.equal(from("utm_source=google&utm_medium=organic").channel, "google_organic");
  assert.equal(from("utm_source=partner-site&utm_medium=referral").channel, "referral");
  // A campaign name alone is still a tagged link.
  assert.deepEqual(from("utm_campaign=launch"), { channel: "referral", source: "(not set)", medium: "(not set)", campaign: "launch", term: "" });
});

test("without anything in the address, the page that sent the visitor decides", () => {
  for (const referrer of ["https://www.google.com/", "https://www.google.nl/search?q=pentest", "https://google.co.uk/", "android-app://com.google.android.googlequicksearchbox/"]) {
    assert.deepEqual(from("", referrer), { channel: "google_organic", source: "google", medium: "organic", campaign: "", term: "" }, referrer);
  }
  assert.deepEqual(from("", "https://www.bing.com/search?q=x"), { channel: "search", source: "bing", medium: "organic", campaign: "", term: "" });
  assert.equal(from("", "https://duckduckgo.com/").source, "duckduckgo");
  assert.deepEqual(from("", "https://chatgpt.com/"), { channel: "ai", source: "chatgpt", medium: "referral", campaign: "", term: "" });
  // An assistant or a mailbox of Google is not Google search.
  assert.equal(from("", "https://gemini.google.com/app").channel, "ai");
  assert.equal(from("", "https://mail.google.com/mail/u/0/").channel, "email");
  assert.equal(from("", "https://l.facebook.com/l.php").source, "facebook");
  assert.equal(from("", "https://www.linkedin.com/feed/").channel, "social");
  assert.deepEqual(from("", "https://www.tweakers.net/nieuws/1"), { channel: "referral", source: "tweakers.net", medium: "referral", campaign: "", term: "" });
});

test("no page before this one, or a page of our own, is a direct visit", () => {
  const direct = { channel: "direct", source: "(direct)", medium: "(none)", campaign: "", term: "" };
  assert.deepEqual(from(""), direct);
  assert.deepEqual(from("", "https://hackmywebsite.ai/guides"), direct);
  assert.deepEqual(from("", "https://www.hackmywebsite.ai/"), direct);
  assert.deepEqual(from("", "not an address"), direct);
  assert.deepEqual(from("", "javascript:alert(1)"), direct);
  assert.equal(isInternalReferrer("https://www.hackmywebsite.ai/nl?utm_source=google", OWN), true);
  assert.equal(isInternalReferrer("http://localhost:3124/guides", ["localhost:3124"]), true);
  assert.equal(isInternalReferrer("https://www.google.com/", OWN), false);
  assert.equal(isInternalReferrer(null, OWN), false);
});

test("what comes in is cut and cleaned: one line, lower case, no longer than its column", () => {
  const origin = from(`utm_source=${"S".repeat(200)}&utm_medium=cpc\nx&utm_campaign=Line%0Aone%09two&utm_term=${encodeURIComponent("  Web  Shop\u0000 Test ")}`);
  assert.equal(origin.source, "s".repeat(ORIGIN_LIMITS.source));
  assert.equal(origin.campaign, "line one two");
  assert.equal(origin.term, "web shop test");
  for (const value of Object.values(origin)) assert.doesNotMatch(value, /[\u0000-\u001f]/);
  assert.equal(hasCampaignParams(new URLSearchParams("utm_term=only")), false, "a search term alone says nothing about where from");
  assert.equal(hasCampaignParams(new URLSearchParams("gclid=1")), true);
  assert.equal(hasCampaignParams(new URLSearchParams("utm_source=+")), false);
});

test("a landing is counted under a public page, in its language, and under nothing else", () => {
  for (const [address, page] of [
    ["/", "/"],
    ["/nl", "/nl"],
    ["/nl/", "/nl"],
    ["/guides", "/guides"],
    ["/nl/guides/first-website-security-test", "/nl/guides/first-website-security-test"],
    ["/sample-report", "/sample-report"],
    ["/legal/cookies", "/legal/cookies"],
    ["/login", "/login"],
    ["/abuse", "/abuse"],
  ]) {
    assert.equal(landingPage(address), page, address);
  }
  // The portal, the console, and above all the addresses that carry a secret.
  for (const address of [
    "/dashboard",
    "/assessments/abc123",
    "/orders/abc123",
    "/admin",
    "/admin/origins",
    "/delivery/3f9c1a7e5b2d4c6f8a0b",
    "/login/confirm",
    "/login/two-factor",
    "/confirm-address",
    "/api/auth/callback/resend",
    "/nl/dashboard",
    "/guides/UPPER",
    "/guides/a/b",
    "/nothing-here",
    "",
    null,
    `/${"x".repeat(300)}`,
  ]) {
    assert.equal(landingPage(address), null, String(address));
  }
});

test("only the public pages are reported to Google Analytics, and never the sign-in page", () => {
  for (const address of ["/", "/nl", "/guides", "/nl/guides/first-website-security-test", "/sample-report", "/legal/privacy", "/abuse"]) {
    assert.equal(measuredPage(address), true, address);
  }
  for (const address of ["/login", "/nl/login", "/dashboard", "/wallet", "/admin", "/delivery/3f9c1a7e5b2d4c6f8a0b", "/login/confirm", "/confirm-address", "/assessments/new"]) {
    assert.equal(measuredPage(address), false, address);
  }
});

test("a visit is a person opening a document: not a program, and not a page fetched ahead", () => {
  const browser = {
    mode: "navigate",
    dest: "document",
    purpose: "",
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  };
  assert.equal(isVisitRequest(browser), true);
  assert.equal(isVisitRequest({ ...browser, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1" }), true);
  assert.equal(isVisitRequest({ ...browser, purpose: "prefetch;prerender" }), false);
  assert.equal(isVisitRequest({ ...browser, mode: "cors", dest: "empty" }), false, "a request of the site's own router, or of a script");
  assert.equal(isVisitRequest({ ...browser, mode: null, dest: null }), false, "a client that says nothing about itself");
  assert.equal(isVisitRequest({ ...browser, dest: "iframe" }), false);
  for (const agent of [
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "curl/8.5.0",
    "python-requests/2.32.0",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
    "facebookexternalhit/1.1",
    "",
    null,
  ]) {
    assert.equal(isVisitRequest({ ...browser, userAgent: agent }), false, String(agent));
  }
});

test("an origin travels as one short text and comes back checked", () => {
  const origin = from("utm_source=google&utm_medium=cpc&utm_campaign=nl-search&utm_term=pentest kosten&gclid=1");
  const text = encodeOrigin(origin, "/nl");
  assert.ok(text.length < 200, text);
  assert.deepEqual(decodeOrigin(text), { origin, landing: "/nl" });
  assert.deepEqual(decodeOrigin(encodeOrigin(from(""), null)), { origin: from(""), landing: "" });
  // What a browser sends back is input.
  assert.equal(decodeOrigin("c=bank_robbery&s=x&m=y"), null, "an unknown channel");
  assert.equal(decodeOrigin("c=direct"), null, "no source");
  assert.equal(decodeOrigin(""), null);
  assert.equal(decodeOrigin(undefined), null);
  assert.equal(decodeOrigin("x".repeat(2000)), null);
  const planted = decodeOrigin(`c=referral&s=${"A".repeat(500)}&m=referral&n=Camp%0Aaign&l=${encodeURIComponent("/delivery/secret-token")}`);
  assert.equal(planted.origin.source.length, ORIGIN_LIMITS.source);
  assert.equal(planted.origin.campaign, "camp aign");
  assert.equal(planted.landing, "", "a page that is not counted is not kept");
});

test("the same origin on the same page is one counter", () => {
  const a = originKey(from("utm_source=google&utm_medium=cpc&utm_campaign=A"), "/nl");
  assert.equal(a, originKey(from("utm_source=GOOGLE&utm_medium=CPC&utm_campaign=a"), "/nl"));
  assert.notEqual(a, originKey(from("utm_source=google&utm_medium=cpc&utm_campaign=b"), "/nl"));
  assert.notEqual(a, originKey(from("utm_source=google&utm_medium=cpc&utm_campaign=a"), "/"));
  assert.equal(new Set(ORIGIN_CHANNELS).size, ORIGIN_CHANNELS.length);
});

test("the answer about cookies is yes or no, and the measurement id is one of Google Analytics", () => {
  assert.equal(consentFrom("analytics"), "analytics");
  assert.equal(consentFrom("none"), "none");
  for (const value of ["", "yes", "ANALYTICS", undefined, null, 1]) assert.equal(consentFrom(value), null, String(value));
  assert.equal(measurementIdFrom("G-1H7L97MQE2"), "G-1H7L97MQE2");
  assert.equal(measurementIdFrom(" G-1H7L97MQE2 "), "G-1H7L97MQE2");
  for (const value of ["", undefined, "UA-12345-1", "GTM-M64SG545", "G-", "G-abc", "G-1H7L97MQE2\"><script>"]) assert.equal(measurementIdFrom(value), null, String(value));
  // The names and lifetimes the cookie statement gives.
  assert.deepEqual([CONSENT_COOKIE, CONSENT_DAYS, ORIGIN_COOKIE, ORIGIN_DAYS], ["hmw_consent", 180, "hmw_origin", 30]);
});

test("a reported address is the page and its campaign, and nothing else of its query", () => {
  const site = "https://hackmywebsite.ai";
  assert.equal(reportedAddress(site, "/nl", ""), `${site}/nl`);
  assert.equal(reportedAddress(site, "/nl", "?utm_source=google&utm_medium=cpc&gclid=abc"), `${site}/nl?utm_source=google&utm_medium=cpc&gclid=abc`);
  const reported = reportedAddress(site, "/guides", "?token=secret&email=a%40b.nl&utm_campaign=x&next=%2Fdashboard");
  assert.equal(reported, `${site}/guides?utm_campaign=x`);
  assert.doesNotMatch(reportedAddress(site, "/", `?utm_source=${"a".repeat(900)}`), /a{300}/);
});
