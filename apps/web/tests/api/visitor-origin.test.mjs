// Where visitors come from, end to end (owner request of 14 December 2026): a landing is counted under its
// origin without a cookie and without a visitor, a program or an inner page is not, a new account gets the
// origin its browser showed, and staff read the figures on /admin/origins and /admin/analytics.
// The rules themselves are checked without the app in tests/unit/visitor-origin.test.mjs.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { adminClient, customerClient } from "../support/admin.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { unique, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { waitForMail } from "../support/mail.mjs";
import { signInWithMagicLink } from "../support/mail-area.mjs";

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

/** What a browser sends when a person opens a page. fetch() of Node says "cors" about itself, so this goes by hand. */
const BROWSER = {
  "sec-fetch-mode": "navigate",
  "sec-fetch-dest": "document",
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  accept: "text/html,application/xhtml+xml",
};

function open(path, headers = BROWSER) {
  return new Promise((resolve, reject) => {
    const request = http.request(new URL(path, TEST.appUrl), { method: "GET", headers }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, html: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
    request.end();
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const visitsIn = (rows) => rows.reduce((sum, row) => sum + row.visits, 0);

/** A count is written after the page was sent: wait until the counters that match hold `count` visits. */
async function counted(where, count, timeoutMs = 15_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const rows = await prisma.visitDay.findMany({ where });
    if (visitsIn(rows) >= count || Date.now() > until) return rows;
    await sleep(200);
  }
}

const today = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
};

/** One campaign for the whole file: the advertisement the visits and the new account come from. */
const campaign = unique("ads");
const adAddress = `/nl?utm_source=google&utm_medium=cpc&utm_campaign=${campaign}&utm_term=pentest+kosten&gclid=test-click`;
let newAccount = null;

test("a click on a Google advertisement is counted under its campaign and search term, without a cookie", async () => {
  const first = await open(adAddress, { ...BROWSER, referer: "https://www.google.com/" });
  assert.equal(first.status, 200);
  await open(adAddress, { ...BROWSER, referer: "https://www.google.com/" });

  const rows = await counted({ campaign }, 2);
  assert.equal(rows.length, 1, "one counter for one origin on one page");
  const [row] = rows;
  assert.deepEqual(
    { channel: row.channel, source: row.source, medium: row.medium, term: row.term, landing: row.landing, visits: row.visits },
    { channel: "google_ads", source: "google", medium: "cpc", term: "pentest kosten", landing: "/nl", visits: 2 },
  );
  assert.equal(row.day.getTime(), today().getTime());

  // Counting needs nothing in the browser: the page sets no cookie for it, and without a measurement id
  // there is no question about cookies and nothing of Google in the page.
  const cookies = [first.headers["set-cookie"] ?? []].flat().join("; ");
  assert.doesNotMatch(cookies, /hmw_origin|hmw_consent|_ga/);
  assert.doesNotMatch(first.html, /googletagmanager|google-analytics|data-consent/);
});

test("a program, a page fetched ahead, an inner page and a page that is not public are not counted", async () => {
  const tag = unique("skip");
  const address = `/guides?utm_source=newsletter&utm_medium=email&utm_campaign=${tag}`;
  await open(address, { ...BROWSER, "user-agent": "curl/8.5.0" });
  await open(address, { ...BROWSER, "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" });
  await open(address, { ...BROWSER, "sec-purpose": "prefetch" });
  // The router of the site, or any script: a browser marks what fetch() asks for as "cors" and "empty".
  await open(address, { ...BROWSER, "sec-fetch-mode": "cors", "sec-fetch-dest": "empty", rsc: "1" });
  await open(address, { accept: "text/html", "user-agent": BROWSER["user-agent"] });
  // Opened from a page of our own: this is not where the visit began.
  await open(address, { ...BROWSER, referer: `${TEST.appUrl}/` });
  // The portal and an address with a secret in it are never stored, whatever they carry.
  await open(`/dashboard?utm_source=newsletter&utm_medium=email&utm_campaign=${tag}`);
  await open(`/delivery/not-a-real-token?utm_source=newsletter&utm_medium=email&utm_campaign=${tag}`);
  await open(`/nothing-here?utm_source=newsletter&utm_medium=email&utm_campaign=${tag}`);

  // One real visit after all of them: when its count is in, the others would have been too.
  await open(address);
  const rows = await counted({ campaign: tag }, 1);
  await sleep(500);
  const settled = await prisma.visitDay.findMany({ where: { campaign: tag } });
  assert.equal(rows.length, 1);
  assert.deepEqual(
    settled.map((row) => [row.channel, row.source, row.landing, row.visits]),
    [["email", "newsletter", "/guides", 1]],
  );
});

test("a visitor from Google search is counted under Google search and the page they landed on", async () => {
  const where = { day: today(), channel: "google_organic", landing: "/sample-report" };
  const before = visitsIn(await prisma.visitDay.findMany({ where }));
  await open("/sample-report", { ...BROWSER, referer: "https://www.google.nl/" });
  const rows = await counted(where, before + 1);
  assert.equal(visitsIn(rows), before + 1);
  assert.deepEqual([rows[0].source, rows[0].medium, rows[0].campaign, rows[0].term], ["google", "organic", "", ""]);
});

test("the sign-in page takes the origin from the address of the page that led to it, and nothing from an inner page", async () => {
  const field = (html) => /<input[^>]*name="origin"[^>]*value="([^"]*)"/.exec(html)?.[1].replaceAll("&amp;", "&") ?? null;
  const fromAd = await open("/login", { ...BROWSER, referer: `${TEST.appUrl}${adAddress}` });
  assert.deepEqual(Object.fromEntries(new URLSearchParams(field(fromAd.html))), { c: "google_ads", s: "google", m: "cpc", n: campaign, t: "pentest kosten", l: "/nl" });
  // A visitor who walked around the site first: where the visit began is not known any more.
  assert.equal(field((await open("/login", { ...BROWSER, referer: `${TEST.appUrl}/guides` })).html), null);
  // No page before this one is a direct visit; another site that led straight here is that site.
  assert.equal(new URLSearchParams(field((await open("/login")).html)).get("c"), "direct");
  assert.equal(new URLSearchParams(field((await open("/login", { ...BROWSER, referer: "https://www.bing.com/" })).html)).get("s"), "bing");
});

test("a new account gets the origin its browser showed; a second sign-in changes nothing", async () => {
  const email = uniqueEmail("origin");
  const client = new Client();
  // A visitor who agreed to the cookies for statistics, and came through the advertisement.
  client.cookies.set("hmw_consent", "analytics");
  client.cookies.set("hmw_origin", encodeURIComponent(`c=google_ads&s=google&m=cpc&n=${campaign}&t=pentest kosten&l=/nl`));
  const waitingBefore = await prisma.signupOrigin.count();
  const { opened } = await signInWithMagicLink(client, email, { waitForMail });
  assert.ok(opened, "the sign-in link opens");

  const user = await prisma.user.findUnique({ where: { email }, include: { origin: true } });
  assert.ok(user, "the account exists");
  assert.ok(user.origin, "the account has an origin");
  const { channel, source, medium, term, landing } = user.origin;
  assert.deepEqual({ channel, source, medium, campaign: user.origin.campaign, term, landing }, { channel: "google_ads", source: "google", medium: "cpc", campaign, term: "pentest kosten", landing: "/nl" });
  assert.equal(await prisma.signupOrigin.count(), waitingBefore, "nothing is left waiting for this address");
  newAccount = { id: user.id, email };

  // The same person signs in again later, from another site: the account keeps where it first came from,
  // and nothing waits for an address that already has an account.
  const again = new Client();
  again.cookies.set("hmw_consent", "analytics");
  again.cookies.set("hmw_origin", encodeURIComponent("c=referral&s=example.com&m=referral&l=/"));
  await signInWithMagicLink(again, email, { waitForMail });
  assert.equal((await prisma.userOrigin.findUnique({ where: { userId: user.id } })).source, "google");
  assert.equal(await prisma.signupOrigin.count(), waitingBefore);
});

test("without a yes to the cookies the origin cookie is ignored, and the account has the origin the page showed", async () => {
  const email = uniqueEmail("no-consent");
  const client = new Client();
  client.cookies.set("hmw_consent", "none");
  client.cookies.set("hmw_origin", encodeURIComponent(`c=google_ads&s=google&m=cpc&n=${campaign}&l=/nl`));
  await signInWithMagicLink(client, email, { waitForMail });
  const user = await prisma.user.findUnique({ where: { email }, include: { origin: true } });
  // The test client came straight to the sign-in page: a direct visit, not the advertisement of the cookie.
  assert.equal(user.origin?.channel, "direct");
});

test("staff read the visits and the new account on the origin page and on the Google page", async () => {
  assert.ok(newAccount, "the account of the earlier test");
  const admin = await adminClient();
  const row = (html, attribute, value) => new RegExp(`<tr[^>]*${attribute}="${value}"[^>]*>`).exec(html)?.[0] ?? null;

  const origins = await admin.get("/admin/origins?days=7");
  assert.equal(origins.status, 200);
  const originsHtml = await origins.text();
  assert.match(originsHtml, /Where visitors come from\./);
  const source = row(originsHtml, "data-campaign", campaign);
  assert.ok(source, "the campaign has a row");
  assert.match(source, /data-source="google"/);
  assert.match(source, /data-visits="2"/);
  const channel = row(originsHtml, "data-channel", "google_ads");
  assert.ok(Number(/data-visits="(\d+)"/.exec(channel)[1]) >= 2);
  assert.ok(Number(/data-accounts="(\d+)"/.exec(channel)[1]) >= 1);
  assert.ok(originsHtml.includes(newAccount.email), "the new account is among the latest");
  assert.ok(originsHtml.includes(`/admin/customers/${newAccount.id}`));
  // Every day of the period has a column, and the same figures are there as a table.
  assert.match(originsHtml, /data-day-columns="7"/);
  assert.match(originsHtml, /data-day-table/);

  const google = await admin.get("/admin/analytics?days=7");
  assert.equal(google.status, 200);
  const googleHtml = await google.text();
  assert.match(googleHtml, /What Google sends us\./);
  const campaignRow = row(googleHtml, "data-campaign", campaign);
  assert.match(campaignRow, /data-visits="2"/);
  assert.match(campaignRow, /data-accounts="1"/);
  const term = row(googleHtml, "data-term", "pentest kosten");
  assert.ok(term, "the search term of the advertisement has a row");
  // The stack has no measurement id: the page says the tag of Google Analytics is off.
  assert.match(googleHtml, /data-analytics-tag="off"/);
  assert.match(googleHtml, /GA_MEASUREMENT_ID/);

  // A period that is not offered is the default one.
  assert.match(await (await admin.get("/admin/origins?days=5000")).text(), /data-period="30"/);
});

test("a customer cannot open either page", async () => {
  const customer = await customerClient();
  for (const path of ["/admin/origins", "/admin/analytics"]) {
    assert.equal((await customer.get(path)).status, 404, path);
  }
});
