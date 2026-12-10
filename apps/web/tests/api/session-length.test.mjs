// How long a sign-in lasts (owner decision of 10 December 2026, src/lib/session-core.ts): a customer is
// signed out after 60 minutes without activity and after 24 hours at the latest, staff after 30 minutes
// and 12 hours. Activity moves the first clock on, never the second. The clocks are moved here, not waited for.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { decode, encode } from "next-auth/jwt";
import { disconnect, prisma } from "../support/db.mjs";
import { APP_ENV, TEST } from "../support/env.mjs";
import { createCustomer, unique, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";

const COOKIE = "authjs.session-token";
const SECRET = APP_ENV.AUTH_SECRET;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const REDIRECT = [302, 303, 307];
/** A request that a page makes by itself, the way a browser marks it. */
const BACKGROUND = { headers: { "sec-fetch-dest": "empty" } };

before(async () => {
  await waitForApp();
  assert.ok(SECRET, "the test stack has an AUTH_SECRET");
});

after(async () => {
  await disconnect();
});

function textOf(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");
}

const loginText = async (client, path = "/login") => textOf(await (await client.get(path)).text());

async function sessionEmail(client) {
  return (await client.session())?.user?.email || null;
}

/** Status and location of one request, without following it. */
async function hop(client, path, init) {
  const response = await client.fetch(path, init);
  await response.arrayBuffer().catch(() => undefined);
  return { status: response.status, location: response.headers.get("location") || "" };
}

async function signedIn(email) {
  const client = new Client();
  await client.loginAs(email);
  const claims = await decode({ token: client.cookies.get(COOKIE), secret: SECRET, salt: COOKIE });
  assert.ok(claims.sid, "the cookie names its row");
  return { client, sid: claims.sid, claims };
}

const rowOf = (sid) => prisma.session.findUnique({ where: { sessionToken: sid } });
const lastSeen = (sid, ago) => prisma.session.update({ where: { sessionToken: sid }, data: { lastSeenAt: new Date(Date.now() - ago) } });

/** Roughly now: within a few seconds of it. */
function isNow(date) {
  const off = Math.abs(Date.now() - date.getTime());
  assert.ok(off < 15_000, `expected about now, got ${Math.round(off / 1000)} s off`);
}

/** A browser whose sign-in was `signedInAgo` ago, with its row: a cookie this server would have made back then. */
async function signedInAgo(user, signedInAgo, seenAgo = 0) {
  const sid = unique("sid");
  const signedInAt = Date.now() - signedInAgo;
  await prisma.session.create({ data: { sessionToken: sid, userId: user.id, lastSeenAt: new Date(Date.now() - seenAgo), expires: new Date(signedInAt + 24 * HOUR) } });
  const client = new Client();
  const token = { sub: user.id, id: user.id, email: user.email, name: "x", role: "ADMIN", signedInAt, sid };
  client.cookies.set(COOKIE, await encode({ token, secret: SECRET, salt: COOKIE, maxAge: 30 * 24 * 60 * 60 }));
  return { client, sid };
}

test("a customer is signed out after 60 minutes without activity, and the login page says why", async () => {
  const email = uniqueEmail("idle");
  const { client, sid } = await signedIn(email);

  await lastSeen(sid, 59 * MINUTE);
  assert.equal((await client.get("/dashboard")).status, 200, "after 59 minutes the page opens");
  isNow((await rowOf(sid)).lastSeenAt);

  await lastSeen(sid, 60 * MINUTE);
  const refused = await hop(client, "/wallet");
  assert.ok(REDIRECT.includes(refused.status), `answered ${refused.status}`);
  assert.equal(refused.location, "/login?next=%2Fwallet", "after 60 it goes to the login page, and the page is remembered");
  const text = await loginText(client, refused.location);
  assert.match(text, /You were signed out after 60 minutes without activity\./);
  assert.match(text, /After signing in you continue to the page you asked for\./);
  assert.equal(await sessionEmail(client), null);

  // Not at a visitor who was not signed in, and not next to newer news.
  assert.doesNotMatch(await loginText(new Client()), /You were signed out/);
  const other = await signedIn(uniqueEmail("idle"));
  await lastSeen(other.sid, 2 * HOUR);
  assert.match(await loginText(other.client), /You were signed out after 60 minutes/);
  assert.doesNotMatch(await loginText(other.client, "/login?sent=1"), /You were signed out/);
  assert.doesNotMatch(await loginText(other.client, "/login?error=Verification"), /You were signed out/);

  // Signing in again is a new sign-in, with new clocks.
  await other.client.loginAs(other.claims.email);
  assert.equal((await other.client.get("/dashboard")).status, 200);
});

test("staff are signed out after 30 minutes, everywhere, and the console asks for a new sign-in", async () => {
  const { client, sid } = await signedIn(TEST.secondAdminEmail);
  await lastSeen(sid, 29 * MINUTE);
  assert.equal((await client.get("/admin")).status, 200, "after 29 minutes the console opens");
  isNow((await rowOf(sid)).lastSeenAt);

  await lastSeen(sid, 30 * MINUTE);
  const refused = await hop(client, "/admin/customers");
  assert.equal(refused.location, "/login?next=%2Fadmin%2Fcustomers");
  assert.match(await loginText(client, refused.location), /You were signed out after 30 minutes without activity\./);
  assert.equal((await hop(client, "/dashboard")).location, "/login", "the portal as well");
  assert.match((await hop(client, "/admin/abuse/export?format=csv")).location, /^(http:\/\/localhost:\d+)?\/login(\?|$)/, "and a download of the console");

  // The second factor that was passed before does not carry over to the next sign-in.
  await client.loginAs(TEST.secondAdminEmail, { secondFactor: false });
  assert.match((await hop(client, "/admin")).location, /^\/login\/two-factor\?next=%2Fadmin$/);
});

test("however busy, a customer signs in again after 24 hours and staff after 12", async () => {
  const { user: customer } = await createCustomer({ email: uniqueEmail("idle") });
  const staff = await prisma.user.findUniqueOrThrow({ where: { email: TEST.secondAdminEmail } });
  // Another suite may have ended every session of this shared account today, which would end these too.
  await prisma.user.update({ where: { id: staff.id }, data: { sessionsValidFrom: null } });
  for (const [user, hours] of [[customer, 24], [staff, 12]]) {
    const within = await signedInAgo(user, hours * HOUR - 2 * MINUTE);
    assert.equal(await sessionEmail(within.client), user.email, `just within ${hours} hours`);

    const past = await signedInAgo(user, hours * HOUR + 1000);
    assert.equal(await sessionEmail(past.client), null, `just past ${hours} hours`);
    const again = await signedInAgo(user, hours * HOUR + 1000);
    assert.match(await loginText(again.client), new RegExp(`You were signed out: a sign-in lasts ${hours} hours at most\\.`));
  }
});

test("what an open page does by itself does not keep somebody signed in, what a person does is", async () => {
  const { client, sid, claims } = await signedIn(uniqueEmail("idle"));
  const ago = 10 * MINUTE;

  // A page that refreshes itself, the session endpoint of Auth.js, and the question how long it still lasts.
  await lastSeen(sid, ago);
  const before = (await rowOf(sid)).lastSeenAt.getTime();
  assert.equal((await hop(client, "/dashboard", BACKGROUND)).status, 200);
  assert.equal((await hop(client, "/dashboard", { headers: { ...BACKGROUND.headers, rsc: "1" } })).status, 200);
  assert.equal((await hop(client, "/api/auth/session", BACKGROUND)).status, 200);
  const asked = await client.fetch("/api/session");
  assert.equal(asked.status, 200);
  assert.equal(asked.headers.get("cache-control"), "no-store");
  const answer = await asked.json();
  assert.equal(answer.active, true);
  assert.ok(Math.abs(answer.endsInMs - 50 * MINUTE) < 30_000, `50 minutes left, got ${Math.round(answer.endsInMs / MINUTE)}`);
  assert.equal((await rowOf(sid)).lastSeenAt.getTime(), before, "none of that is activity");

  // Somebody opens a page.
  await client.get("/dashboard");
  isNow((await rowOf(sid)).lastSeenAt);

  // Somebody types or scrolls on an open page: the page says so.
  await lastSeen(sid, ago);
  const kept = await (await client.fetch("/api/session", { method: "POST", ...BACKGROUND })).json();
  assert.ok(kept.active && kept.endsInMs > 59 * MINUTE, "the hour starts again");
  isNow((await rowOf(sid)).lastSeenAt);

  // Somebody sends a form: a browser marks it as a background request, but it names its action.
  const notice = await prisma.notification.create({ data: { userId: claims.id, kind: "test", title: "Something to mark as read" } });
  const forms = (await (await client.get("/notifications")).text()).match(/<form\b[^>]*>[\s\S]*?<\/form>/g) ?? [];
  const action = /\$ACTION_ID_([0-9a-f]+)/.exec(forms.find((form) => form.includes("Mark all read")) ?? "")?.[1];
  assert.ok(action, "the notifications page has its form");
  await lastSeen(sid, ago);
  const body = new FormData();
  body.append("0", '["$K1"]');
  await hop(client, "/notifications", { method: "POST", headers: { ...BACKGROUND.headers, "next-action": action, origin: client.baseUrl, accept: "text/x-component" }, body });
  assert.ok((await prisma.notification.findUnique({ where: { id: notice.id } })).readAt, "the form was sent");
  isNow((await rowOf(sid)).lastSeenAt);

  // Written down at most once a minute.
  await lastSeen(sid, 30_000);
  const recent = (await rowOf(sid)).lastSeenAt.getTime();
  await client.get("/dashboard");
  assert.equal((await rowOf(sid)).lastSeenAt.getTime(), recent);
});

test("activity cannot bring back a session that is over", async () => {
  const { client, sid } = await signedIn(uniqueEmail("idle"));
  await lastSeen(sid, 61 * MINUTE);
  const before = (await rowOf(sid)).lastSeenAt.getTime();
  assert.deepEqual(await (await client.fetch("/api/session", { method: "POST" })).json(), { active: false });
  assert.deepEqual(await (await client.fetch("/api/session")).json(), { active: false });
  assert.ok(REDIRECT.includes((await hop(client, "/dashboard")).status));
  assert.equal((await rowOf(sid)).lastSeenAt.getTime(), before);

  // Nothing there: the same answer, and no error.
  const nobody = await new Client().fetch("/api/session", { method: "POST" });
  assert.equal(nobody.status, 200);
  assert.deepEqual(await nobody.json(), { active: false });
});

test("two sign-ins of one account have their own clocks, and signing out ends both", async () => {
  const email = uniqueEmail("idle");
  const laptop = await signedIn(email);
  const phone = await signedIn(email);
  assert.notEqual(laptop.sid, phone.sid);
  await lastSeen(laptop.sid, 61 * MINUTE);
  assert.equal(await sessionEmail(phone.client), email);
  assert.equal(await sessionEmail(laptop.client), null);

  const again = await signedIn(email);
  const out = await phone.client.submitActionForm("/dashboard", (form) => form.includes("Sign out"));
  assert.equal(out.status, 303);
  assert.equal(await sessionEmail(again.client), null);
  assert.equal(await prisma.session.count({ where: { userId: again.claims.id } }), 0);
  // Somebody who signed out knows why they are out.
  assert.doesNotMatch(await loginText(again.client), /You were signed out/);
});

test("a cookie from before sessions had a row, or one that names the row of somebody else, is no session", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("idle") });
  const { user: other } = await createCustomer({ email: uniqueEmail("idle") });
  const theirs = await signedInAgo(other, MINUTE);
  assert.equal(await sessionEmail(theirs.client), other.email, "control");

  const now = Date.now();
  for (const [what, claims] of Object.entries({
    "no row": { id: user.id, sub: user.id, email: user.email, signedInAt: now },
    "a row that does not exist": { id: user.id, sub: user.id, email: user.email, signedInAt: now, sid: unique("sid") },
    "the row of somebody else": { id: user.id, sub: user.id, email: user.email, signedInAt: now, sid: theirs.sid },
    "no sign-in time": { id: other.id, sub: other.id, email: other.email, sid: theirs.sid },
  })) {
    const client = new Client();
    client.cookies.set(COOKIE, await encode({ token: claims, secret: SECRET, salt: COOKIE, maxAge: 60 * 60 }));
    assert.equal(await sessionEmail(client), null, what);
    const fresh = new Client();
    fresh.cookies.set(COOKIE, await encode({ token: claims, secret: SECRET, salt: COOKIE, maxAge: 60 * 60 }));
    assert.equal((await hop(fresh, "/dashboard")).location, "/login", what);
    assert.doesNotMatch(await loginText(fresh), /You were signed out/, `${what}: nothing to explain`);
  }
});
