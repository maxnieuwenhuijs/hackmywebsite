// The package a visitor picks on a price card of the homepage travels with them: through /start to the
// order page, onto the sign-in page for someone who is not signed in yet, and in a cookie for a new
// customer who first has to prove a domain (src/app/start/route.ts, src/lib/packages.ts).
// The helpers themselves are checked without a server in tests/unit/package-choice.test.mjs.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect } from "../support/db.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { PRICE, closeRuns, queueRun, runCustomer, textOf } from "../support/runs.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";

const COOKIE = "hmw_package";
const WEEK_SECONDS = 7 * 24 * 60 * 60;
const created = [];

before(async () => {
  await waitForApp();
});

after(async () => {
  await closeRuns(created);
  await disconnect();
});

/** One request to /start as a fresh visitor: where it sends them and the cookie it sets, if any. */
async function start(query, headers = {}) {
  const client = new Client();
  const response = await client.fetch(`/start${query}`, { headers });
  const cookie = (response.headers.getSetCookie?.() ?? []).find((line) => line.startsWith(`${COOKIE}=`)) ?? null;
  return { client, status: response.status, location: response.headers.get("location"), cookie, cache: response.headers.get("cache-control") };
}

test("a Start button with a package leads to the order page with that package", async () => {
  const pentest = await start("?package=pentest&premium=1");
  assert.equal(pentest.status, 307);
  assert.equal(pentest.location, "/assessments/new?tier=PENTEST&premium=1");
  assert.match(pentest.cookie, /^hmw_package=PENTEST\.elite;/);
  // A cookie a script cannot read, sent only to this site, gone after a week.
  assert.match(pentest.cookie, /;\s*HttpOnly/i);
  assert.match(pentest.cookie, /;\s*SameSite=lax/i);
  assert.match(pentest.cookie, /;\s*Path=\//i);
  assert.match(pentest.cookie, new RegExp(`;\\s*Max-Age=${WEEK_SECONDS}(;|$)`, "i"));
  // An answer with one visitor's cookie is never kept by a cache between the site and the next visitor.
  assert.equal(pentest.cache, "no-store");

  // The Dutch word in the address works too, and so does the name of the tier.
  assert.equal((await start("?pakket=deep")).location, "/assessments/new?tier=DEEP");
  assert.equal((await start("?package=quick-scan")).location, "/assessments/new?tier=RECON");
  assert.equal((await start("?package=RECON")).location, "/assessments/new?tier=RECON");
  assert.equal((await start("?premium=1")).location, "/assessments/new?premium=1");
});

test("a Start button without a package, or with a made-up one, asks nothing and keeps nothing", async () => {
  for (const query of ["", "?package=", "?package=gold", "?package=../admin", "?premium=yes", "?next=https://evil.example"]) {
    const plain = await start(query);
    assert.equal(plain.status, 307, query);
    assert.equal(plain.location, "/assessments/new", query);
    assert.equal(plain.cookie, null, query);
  }
});

test("a link that is fetched before anybody clicks it sets no cookie", async () => {
  // A browser that loads a link ahead says so. The request is sent on like any other, and keeps nothing.
  for (const headers of [{ "sec-purpose": "prefetch" }, { "sec-purpose": "prefetch;prerender" }, { purpose: "prefetch" }, { "x-moz": "prefetch" }, { "next-router-prefetch": "1" }]) {
    const ahead = await start("?package=pentest&premium=1", headers);
    assert.equal(ahead.status, 307, JSON.stringify(headers));
    assert.equal(ahead.location, "/assessments/new?tier=PENTEST&premium=1", JSON.stringify(headers));
    assert.equal(ahead.cookie, null, JSON.stringify(headers));
    assert.equal(ahead.cache, "no-store");
  }
  // The click itself, also when the router of the site makes the request, does.
  assert.match((await start("?package=pentest", { rsc: "1" })).cookie, /^hmw_package=PENTEST;/);
});

test("a visitor who is not signed in sees the package and its price next to the sign-in form", async () => {
  const client = new Client();
  const page = await client.get("/start?package=pentest");
  assert.equal(page.status, 200);
  assert.match(new URL(page.url).pathname, /^\/login$/);
  assert.equal(new URL(page.url).searchParams.get("next"), "/assessments/new?tier=PENTEST");
  const html = await page.text();
  const text = textOf(html);
  // The page starts a test, it does not ask a stranger to "sign in".
  assert.match(html, /data-sign-in-title="start"/);
  assert.match(text, /Start your first test\./);
  assert.match(html, /data-picked-package="PENTEST"/);
  assert.match(text, /Your package\s+Change\s+Pentest\s+€990/);
  // The form comes before the explanation in the page, so a phone shows it first.
  assert.ok(html.indexOf('name="email"') > html.indexOf("data-picked-package"), "the package is above the form");

  // With the Elite agents the name and the price say so.
  const elite = textOf(await (await new Client().get("/start?package=quick-scan&premium=1")).text());
  assert.match(elite, /Quick scan Elite/);

  // A plain sign-in is still a sign-in: no package, the old heading.
  const plain = await (await new Client().get("/login")).text();
  assert.match(plain, /data-sign-in-title="portal"/);
  assert.doesNotMatch(plain, /data-picked-package/);
  assert.doesNotMatch(textOf(plain), /Start your first test\./);
});

test("the sign-in page shows the package in the visitor's language", async () => {
  const client = new Client();
  client.cookies.set("hmw-locale", "nl");
  const text = textOf(await (await client.get("/start?package=quick-scan")).text());
  assert.match(text, /Start je eerste test\./);
  assert.match(text, /Je pakket\s+Wijzig\s+Snelle scan\s+€\s?249/);
});

test("a new customer who first proves a domain still has the package when they come back", async () => {
  // No domain and no report key yet: the order page asks for those two, and names the package that waits.
  const customer = await createCustomer({ email: uniqueEmail("start-new"), balanceCents: 0, verifiedDomain: false });
  const client = new Client();
  await client.loginAs(customer.user.email);
  assert.equal((await client.fetch("/start?package=deep")).status, 307);
  assert.equal(client.cookies.get(COOKIE), "DEEP");
  // Days later, from the menu: the address names no package, the cookie does.
  const html = await (await client.get("/assessments/new")).text();
  assert.match(html, /data-picked-package="DEEP"/);
  assert.match(textOf(html), /Your package\s+Deep\s+[Ff]rom €2,490/);
  // An address that names a package wins over the cookie.
  assert.match(await (await client.get("/assessments/new?tier=RECON")).text(), /data-picked-package="RECON"/);
});

test("the order form opens on the package of the cookie, and ordering the test removes the cookie", async () => {
  const customer = await runCustomer({ prefix: "start-order", balanceCents: PRICE.PENTEST });
  const { client } = customer;
  await client.fetch("/start?package=pentest");
  assert.equal(client.cookies.get(COOKIE), "PENTEST");

  const html = await (await client.get("/assessments/new")).text();
  const radio = (tier) => html.match(new RegExp(`<input[^>]*name="tier"[^>]*value="${tier}"[^>]*>|<input[^>]*value="${tier}"[^>]*name="tier"[^>]*>`))?.[0] ?? "";
  assert.match(radio("PENTEST"), /\bchecked\b/, "the Pentest is ticked");
  assert.doesNotMatch(radio("RECON"), /\bchecked\b/);
  assert.doesNotMatch(radio("DEEP"), /\bchecked\b/);

  const queued = await queueRun(client, { domainId: customer.domain.id, tier: "PENTEST" });
  assert.ok(queued.runId, `the test is queued (${queued.status} ${queued.location})`);
  created.push(queued.runId);
  assert.equal(client.cookies.has(COOKIE), false, "the cookie has done its work");
});

test("a cookie with anything else in it is no choice", async () => {
  const customer = await createCustomer({ email: uniqueEmail("start-odd"), balanceCents: 0, verifiedDomain: false });
  const client = new Client();
  await client.loginAs(customer.user.email);
  for (const value of ["ADMIN", "PENTEST.gold", "<script>", "DEEP.elite.x"]) {
    client.cookies.set(COOKIE, value);
    const page = await client.get("/assessments/new");
    assert.equal(page.status, 200, value);
    assert.doesNotMatch(await page.text(), /data-picked-package/, value);
  }
});
