// Sign-in by magic link, end to end (D26): our own sender, 30 minutes, once, limited per
// address and per network address, first sign-in bootstrap, and sign-out that really ends sessions.
// The code in the same mail is tested in mail-code.test.mjs, how long a sign-in lasts in session-length.test.mjs.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { encode } from "next-auth/jwt";
import { disconnect, prisma } from "../support/db.mjs";
import { APP_ENV, TEST } from "../support/env.mjs";
import { createCustomer, unique, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { expectNoMail, inbox, waitForMail } from "../support/mail.mjs";
import { inboxMatching, openSignInLink, requestSignInLink, signInLinkFrom, signInWithMagicLink } from "../support/mail-area.mjs";
import { passSecondFactor } from "../support/staff-2fa.mjs";

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

/** Like assert.match for a whole page, without printing the page when it fails. */
function expectHtml(html, pattern, message) {
  assert.ok(pattern.test(html), message || `the page should match ${pattern}`);
}

const SESSION_COOKIE = "authjs.session-token";
const HOUR = 60 * 60 * 1000;

async function sessionEmail(client) {
  const session = await client.session();
  return session?.user?.email || null;
}

/** POST straight to the Auth.js sign-in endpoint, the way a script would bypass the form. */
async function rawSignIn(client, email, headers = {}) {
  const { csrfToken } = await (await client.fetch("/api/auth/csrf")).json();
  const response = await client.fetch("/api/auth/signin/resend", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin: client.baseUrl, ...headers },
    body: new URLSearchParams({ csrfToken, email, callbackUrl: `${client.baseUrl}/dashboard` }),
  });
  await response.arrayBuffer().catch(() => undefined);
  return { status: response.status, location: response.headers.get("location") || "" };
}

test("a new customer signs in with the link from the mail and gets a complete account", async () => {
  const email = uniqueEmail("magic");
  const client = new Client();
  const since = Date.now();

  const requested = await requestSignInLink(client, email);
  assert.equal(requested.status, 303);
  assert.match(requested.location, /\/login\?sent=1$/);
  assert.equal(await prisma.user.count({ where: { email } }), 0, "asking for a link creates no account");

  const message = await waitForMail({ to: email, since });
  assert.equal(message.subject, "Your sign-in link for hackmywebsite.ai");
  assert.match(message.from, /hackmywebsite\.ai <no-reply@/);
  assert.match(message.text, /Works once, valid for 30 minutes\./);
  assert.match(message.text, /abuse@/);
  const link = signInLinkFrom(message);
  assert.ok(link, "the mail carries the sign-in link");
  assert.ok(link.startsWith(`${TEST.appUrl}/login/confirm?`), `the link points at this app, got ${link}`);

  // Only a hash of the token is stored, and the link is not kept in the outbox.
  const token = new URL(link).searchParams.get("token");
  const stored = await prisma.verificationToken.findFirst({ where: { identifier: email } });
  assert.ok(stored, "a verification token exists");
  assert.notEqual(stored.token, token);
  const minutes = (stored.expires.getTime() - Date.now()) / 60_000;
  assert.ok(minutes > 28 && minutes <= 30.1, `the link lasts 30 minutes, got ${minutes.toFixed(1)}`);
  const logged = await prisma.emailOutbox.findFirst({ where: { toAddress: email, kind: "sign_in" } });
  assert.equal(logged.status, "sent");
  assert.equal(logged.html, "");
  assert.ok(!JSON.stringify(logged).includes(token), "the token is not in the outbox row");

  const opened = await openSignInLink(client, link);
  assert.equal(opened.confirmed, true, "the confirmation page offers the sign-in button");
  assert.equal(opened.response.status, 200);
  expectHtml(opened.html, /Welcome back/);
  assert.equal(await sessionEmail(client), email);

  const user = await prisma.user.findUnique({ where: { email }, include: { wallet: true } });
  assert.ok(user.emailVerified, "the address counts as verified");
  assert.equal(user.role, "USER");
  assert.equal(user.name, email.split("@")[0], "a display name is set");
  assert.ok(user.wallet, "the wallet exists from the first sign-in");
  assert.equal(user.wallet.balanceCents, 0);
  assert.equal(await prisma.verificationToken.count({ where: { identifier: email } }), 0, "the token is gone after use");
});

test("an address in ADMIN_EMAILS is an admin from its very first sign-in", async () => {
  const email = TEST.secondAdminEmail;
  // This address is on the allowlist but not seeded. Other suites may have signed it in already and
  // may be using it right now, so the account is never deleted here: when it exists, its stored role is
  // put back to USER instead, which is exactly what a first sign-in starts from.
  const existed = await prisma.user.updateMany({ where: { email }, data: { role: "USER" } });
  // One fixed address: forget its earlier sign-in mails so the per-address limit does not stop a rerun.
  await prisma.emailOutbox.deleteMany({ where: { toAddress: email, kind: "sign_in" } });
  const client = new Client();
  const since = Date.now();
  await requestSignInLink(client, email);
  const link = signInLinkFrom(await waitForMail({ to: email, since }));

  // Press the button without following the redirect, so nothing but the sign-in itself has run.
  const page = await client.get(link);
  const action = (await page.text()).match(/<form\b[^>]*data-confirm-sign-in[^>]*>/i)[0].match(/\baction="([^"]*)"/i)[1].replaceAll("&amp;", "&");
  const posted = await client.fetch(action, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: client.baseUrl }, body: "" });
  assert.equal(posted.status, 302);
  assert.match(posted.headers.get("location"), /\/dashboard$/);

  const user = await prisma.user.findUnique({ where: { email }, include: { wallet: true } });
  assert.equal(user.role, "ADMIN", `the role is set by the sign-in itself (${existed.count ? "account existed as USER" : "brand new account"})`);
  assert.ok(user.wallet);
  // Staff enter a second factor before the console opens (S3c): the set-up when the account has
  // none yet, the challenge otherwise. tests/api/staff-2fa.test.mjs covers both pages.
  const first = await client.fetch("/admin");
  await first.arrayBuffer().catch(() => undefined);
  assert.ok([302, 303, 307].includes(first.status), `GET /admin answered ${first.status}`);
  assert.match(first.headers.get("location") || "", /^\/login\/two-factor(\/setup)?\?next=%2Fadmin$/, "the console asks for the second factor first");
  await passSecondFactor(client, email);
  const admin = await client.get("/admin");
  assert.equal(admin.status, 200, "the console opens once the second factor is entered");
});

test("the link works once, and only pressing the button uses it", async () => {
  const email = uniqueEmail("magic");
  const client = new Client();
  const since = Date.now();
  await requestSignInLink(client, email);
  const link = signInLinkFrom(await waitForMail({ to: email, since }));

  // A mail scanner fetches the link, twice. Nothing is used up.
  const scanner = new Client();
  for (let visit = 0; visit < 2; visit++) {
    const fetched = await scanner.get(link);
    assert.equal(fetched.status, 200);
    assert.match(await fetched.text(), /Confirm sign-in/);
  }
  assert.equal(await sessionEmail(scanner), null, "looking at the link signs nobody in");
  assert.equal(await prisma.verificationToken.count({ where: { identifier: email } }), 1);

  // The customer opens it in another browser than the one that asked: that browser is signed in.
  const phone = new Client();
  const opened = await openSignInLink(phone, link);
  expectHtml(opened.html, /Welcome back/);
  assert.equal(await sessionEmail(phone), email);
  assert.equal(await sessionEmail(client), null, "the browser that asked stays signed out");

  // Second use: the confirmation page already says so, and so does the callback itself.
  const again = new Client();
  const second = await again.fetch(link);
  assert.ok([302, 303, 307].includes(second.status));
  assert.match(second.headers.get("location"), /\/login\?error=Verification$/);
  const query = new URL(link).search;
  const replay = await again.fetch(`/api/auth/callback/resend${query}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: again.baseUrl }, body: "" });
  assert.equal(replay.status, 302);
  assert.match(replay.headers.get("location"), /\/login\?error=Verification$/);
  assert.equal(await sessionEmail(again), null);

  const explained = await again.get("/login?error=Verification");
  expectHtml(await explained.text(), /no longer valid\. A link works once and expires after 30 minutes/);
});

test("an expired or altered link signs nobody in", async () => {
  const email = uniqueEmail("magic");
  const other = uniqueEmail("magic");
  const client = new Client();
  const since = Date.now();
  await requestSignInLink(client, email);
  const link = new URL(signInLinkFrom(await waitForMail({ to: email, since })));

  // Altered token.
  const badToken = new URL(link);
  badToken.searchParams.set("token", link.searchParams.get("token").replace(/^./, (c) => (c === "a" ? "b" : "a")));
  let response = await client.fetch(badToken.toString());
  assert.match(response.headers.get("location") || "", /\/login\?error=Verification$/);

  // The right token with someone else's address.
  const badEmail = new URL(link);
  badEmail.searchParams.set("email", other);
  response = await client.fetch(badEmail.toString());
  assert.match(response.headers.get("location") || "", /\/login\?error=Verification$/);
  response = await client.fetch(`/api/auth/callback/resend${badEmail.search}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: client.baseUrl }, body: "" });
  assert.match(response.headers.get("location") || "", /\/login\?error=/);
  assert.equal(await prisma.user.count({ where: { email: other } }), 0);

  // The token row was consumed by the failed attempt above or is still there: either way, age a fresh one.
  const since2 = Date.now();
  const fresh = new Client();
  await requestSignInLink(fresh, email);
  const link2 = signInLinkFrom(await waitForMail({ to: email, since: since2 }));
  await prisma.verificationToken.updateMany({ where: { identifier: email }, data: { expires: new Date(Date.now() - 1000) } });
  response = await fresh.fetch(link2);
  assert.match(response.headers.get("location") || "", /\/login\?error=Verification$/, "the confirmation page refuses an expired link");
  response = await fresh.fetch(`/api/auth/callback/resend${new URL(link2).search}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: fresh.baseUrl }, body: "" });
  assert.match(response.headers.get("location") || "", /\/login\?error=Verification$/, "and so does the callback");
  assert.equal(await sessionEmail(fresh), null);
  assert.equal(await prisma.user.count({ where: { email } }), 0, "no account was created");
});

test("an address gets at most three sign-in mails in a quarter of an hour, and the answer never changes", async () => {
  const email = uniqueEmail("magic");
  const since = Date.now();
  const answers = [];
  for (let attempt = 0; attempt < 5; attempt++) {
    // A different network address every time: this is the per-mailbox limit, not the per-network one.
    answers.push(await requestSignInLink(new Client(), email));
  }
  for (const answer of answers) {
    assert.equal(answer.status, 303);
    assert.match(answer.location, /\/login\?sent=1$/, "every request gets the same answer");
  }
  // The straight Auth.js endpoint goes through the same sender and the same limit.
  const raw = await rawSignIn(new Client(), email);
  assert.equal(raw.status, 302);
  assert.match(raw.location, /verify-request|\/login\?/);
  assert.ok(!/error=/.test(raw.location));

  await new Promise((resolve) => setTimeout(resolve, 800));
  const messages = await inbox({ to: email, since });
  assert.equal(messages.length, 3, "three mails left, the rest were dropped silently");

  // The earlier links still work: the customer is not locked out by someone else's requests.
  const client = new Client();
  const opened = await openSignInLink(client, signInLinkFrom(messages[0]));
  expectHtml(opened.html, /Welcome back/);
});

test("one network address can ask for ten links in ten minutes, then it is told to wait", async () => {
  const client = new Client();
  const stamp = unique("net");
  const since = Date.now();
  for (let index = 0; index < 10; index++) {
    const answer = await requestSignInLink(client, `${stamp}-${index}@e2e.test`);
    assert.match(answer.location, /\/login\?sent=1$/, `request ${index + 1} is accepted`);
  }
  const blocked = await requestSignInLink(client, `${stamp}-10@e2e.test`);
  assert.equal(blocked.status, 303);
  assert.match(blocked.location, /\/login\?error=rate$/);
  const page = await client.get(blocked.location);
  expectHtml(await page.text(), /Too many sign-in requests from this network\. Wait 10 minutes/);

  // The same network address gets no further through the Auth.js endpoint.
  const raw = await rawSignIn(client, `${stamp}-11@e2e.test`);
  assert.match(raw.location, /\/login\?error=/);

  // Nor by claiming to be forwarded for someone else: only the entry our own proxy adds
  // (the right-hand end of x-forwarded-for) counts, and that is still this network address.
  for (const claimed of ["198.51.100.7", "198.51.100.8, 198.51.100.9"]) {
    const forged = await rawSignIn(client, `${stamp}-12@e2e.test`, { "x-forwarded-for": `${claimed}, ${client.ip}` });
    assert.match(forged.location, /\/login\?error=/, `a forged first hop (${claimed}) buys no new budget`);
  }

  await expectNoMail({ to: `${stamp}-10@e2e.test`, since, waitMs: 700 });
  assert.equal((await inbox({ to: `${stamp}-11@e2e.test`, since })).length, 0);
  assert.equal((await inbox({ to: `${stamp}-12@e2e.test`, since })).length, 0);
  assert.equal((await inboxMatching(stamp, since)).length, 10, "ten mails left, one per accepted request");
});

test("a known and an unknown address get the same answer", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("magic") });
  const unknown = uniqueEmail("magic");
  const since = Date.now();
  const known = await requestSignInLink(new Client(), user.email);
  const fresh = await requestSignInLink(new Client(), unknown);
  assert.equal(known.status, fresh.status);
  assert.equal(known.location, fresh.location);
  await waitForMail({ to: user.email, since });
  await waitForMail({ to: unknown, since });
});

test("the link is built from AUTH_URL, whatever host header the request claims", async () => {
  const email = uniqueEmail("magic");
  const since = Date.now();
  const raw = await rawSignIn(new Client(), email, { "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" });
  assert.ok(!/evil\.example/.test(raw.location));
  const link = signInLinkFrom(await waitForMail({ to: email, since }));
  assert.ok(link.startsWith(`${TEST.appUrl}/login/confirm?`), `got ${link}`);
  assert.ok(!link.includes("evil.example"));
});

test("an address that is not one plain mailbox is refused before anything is sent", async () => {
  const stamp = unique("bad");
  const since = Date.now();
  for (const email of [`${stamp}@nodot`, `a ${stamp}@e2e.test`, `"${stamp}"@e2e.test`, `${stamp}@e2e.test,second-${stamp}@e2e.test`, `${stamp}@@e2e.test`]) {
    const answer = await requestSignInLink(new Client(), email);
    assert.equal(answer.status, 303, `answered for ${email}`);
    assert.match(answer.location, /\/login\?error=email$/, `refused: ${email}`);
  }
  const page = await new Client().get("/login?error=email");
  expectHtml(await page.text(), /Enter a valid email address\./);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal((await inboxMatching(stamp, since)).length, 0, "nothing was sent to any part of those inputs");
});

test("when the mail cannot be sent the visitor is told, on our own page", async () => {
  const email = uniqueEmail("fail-500");
  const client = new Client();
  const answer = await requestSignInLink(client, email);
  assert.equal(answer.status, 303);
  assert.match(answer.location, /\/login\?error=send$/);
  const page = await client.get(answer.location);
  const html = await page.text();
  assert.equal(page.status, 200);
  expectHtml(html, /We could not send the sign-in mail just now/);
  assert.ok(!html.includes("Check your inbox"), "no false promise of a mail");
  const row = await prisma.emailOutbox.findFirst({ where: { toAddress: email, kind: "sign_in" } });
  assert.equal(row.status, "failed");
  assert.match(row.error, /application_error|500/);
  assert.equal(await sessionEmail(client), null);
});

test("an address that bounced before gets no link and an honest message", async () => {
  const email = uniqueEmail("magic");
  await prisma.emailSuppression.create({ data: { email, reason: "bounce", source: "test" } });
  const since = Date.now();
  const client = new Client();
  const answer = await requestSignInLink(client, email);
  assert.match(answer.location, /\/login\?error=undeliverable$/);
  // The message also covers a spam report, and says that another address means another, empty account.
  expectHtml(await (await client.get(answer.location)).text(), /We do not send mail to this address: earlier mail to it bounced or was reported as unwanted/);
  await expectNoMail({ to: email, since, waitMs: 600 });
});

test("signing out ends the session everywhere, also for a copied cookie", async () => {
  const email = uniqueEmail("magic");
  const client = new Client();
  await signInWithMagicLink(client, email, { waitForMail });
  assert.equal(await sessionEmail(client), email);

  const cookie = client.cookies.get(SESSION_COOKIE);
  assert.ok(cookie, "a session cookie is set");

  // Someone copied the cookie before the sign-out.
  const thief = new Client();
  thief.cookies.set(SESSION_COOKIE, cookie);
  assert.equal(await sessionEmail(thief), email, "the copy works while the session is alive");

  const out = await client.submitActionForm("/dashboard", (form) => form.includes("Sign out"));
  assert.equal(out.status, 303);
  assert.equal(await sessionEmail(client), null);

  assert.equal(await sessionEmail(thief), null, "the copied cookie is dead after sign-out");
  const dashboard = await thief.fetch("/dashboard");
  assert.ok([302, 303, 307].includes(dashboard.status));
  assert.match(dashboard.headers.get("location"), /\/login/);
  const user = await prisma.user.findUnique({ where: { email } });
  assert.ok(user.sessionsValidFrom, "the sign-out is stamped on the account");

  // Signing in again gives a working session.
  await new Promise((resolve) => setTimeout(resolve, 20));
  const again = new Client();
  await again.loginAs(email);
  assert.equal(await sessionEmail(again), email);
});

test("the session cookie lasts a day, and scripts and other sites stay away from it", async () => {
  const client = new Client();
  const since = Date.now();
  const email = uniqueEmail("magic");
  await requestSignInLink(client, email);
  const link = new URL(signInLinkFrom(await waitForMail({ to: email, since })));
  const posted = await client.fetch(`/api/auth/callback/resend${link.search}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: client.baseUrl }, body: "" });
  assert.equal(posted.status, 302);
  const cookie = posted.headers.getSetCookie().find((line) => line.startsWith(`${SESSION_COOKIE}=`));
  assert.ok(cookie, "the sign-in sets the session cookie");
  assert.match(cookie, /;\s*HttpOnly/i);
  assert.match(cookie, /;\s*SameSite=Lax/i);
  const hours = (Date.parse(/;\s*Expires=([^;]+)/i.exec(cookie)[1]) - Date.now()) / HOUR;
  assert.ok(hours > 23.9 && hours <= 24.1, `24 hours, got ${hours.toFixed(2)}`);
});

test("a session ends 24 hours after the sign-in and never outlives its account", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("magic") });
  const secret = APP_ENV.AUTH_SECRET;
  assert.ok(secret, "the test stack has an AUTH_SECRET");
  // A session names its row (src/lib/sessions.ts). This one is in use right now, whatever its age.
  const sid = unique("sid");
  await prisma.session.create({ data: { sessionToken: sid, userId: user.id, expires: new Date(Date.now() + 24 * HOUR) } });
  const forge = (signedInAt, id = user.id, email = user.email) =>
    encode({ token: { sub: id, id, email, name: "x", role: "ADMIN", signedInAt, sid }, secret, salt: SESSION_COOKIE, maxAge: 30 * 24 * 60 * 60 });

  // Control: a correctly signed, recent session is accepted. Its self-declared ADMIN role is not.
  const fresh = new Client();
  fresh.cookies.set(SESSION_COOKIE, await forge(Date.now() - 60_000));
  const session = await fresh.session();
  assert.equal(session?.user?.email, user.email);
  assert.equal(session.user.role, "USER", "the role comes from ADMIN_EMAILS, not from the cookie");
  assert.notEqual((await fresh.get("/admin")).status, 200);

  // Signed in 25 hours ago: over, even though the cookie itself is cryptographically valid for 30 days.
  const old = new Client();
  old.cookies.set(SESSION_COOKIE, await forge(Date.now() - 25 * HOUR));
  assert.equal(await sessionEmail(old), null);
  const dashboard = await old.fetch("/dashboard");
  assert.match(dashboard.headers.get("location") || "", /\/login/);

  // The account is gone: its sessions are gone.
  const ghost = new Client();
  ghost.cookies.set(SESSION_COOKIE, await forge(Date.now(), "user_that_does_not_exist", uniqueEmail("ghost")));
  assert.equal(await sessionEmail(ghost), null);

  // A cookie signed with another secret is nothing.
  const wrong = new Client();
  wrong.cookies.set(SESSION_COOKIE, await encode({ token: { sub: user.id, id: user.id, email: user.email, signedInAt: Date.now(), sid }, secret: "not-the-secret-of-this-app-0123456789", salt: SESSION_COOKIE }));
  assert.equal(await sessionEmail(wrong), null);
});

test("an account that already exists keeps its name and gets what was missing", async () => {
  const email = uniqueEmail("magic");
  const bare = await prisma.user.create({ data: { email, name: "Dana Example" } });
  const client = new Client();
  await signInWithMagicLink(client, email, { waitForMail });
  const user = await prisma.user.findUnique({ where: { id: bare.id }, include: { wallet: true } });
  assert.equal(user.name, "Dana Example");
  assert.ok(user.wallet, "the missing wallet was created");
  assert.ok(user.emailVerified);
});

test("the local dev sign-in builds the same account", async () => {
  const email = uniqueEmail("magic");
  const client = new Client();
  await client.loginAs(email);
  const user = await prisma.user.findUnique({ where: { email }, include: { wallet: true } });
  assert.ok(user.wallet);
  assert.equal(user.name, email.split("@")[0]);
  assert.equal(user.role, "USER");
});
