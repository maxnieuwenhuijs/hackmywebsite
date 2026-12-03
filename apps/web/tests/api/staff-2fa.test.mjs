// S3c in docs/SIMULATION-OPEN-DECISIONS.md: a second factor is mandatory for staff.
//
// Every address on ADMIN_EMAILS enters a 6-digit code from an authenticator app (TOTP,
// RFC 6238) before the console opens. Ten single-use recovery codes stand in for a lost
// phone. Five wrong codes lock the account for 15 minutes. Nobody can switch off their own
// second factor: another admin resets it, or the break-glass script on the server does when
// no admin can get in. Customers never see any of it.
//
// The seeded admin signs in through the shared helper, which enters the code of the known
// test key (tests/support/staff-2fa.mjs). The second admin is the staff member of this file:
// it is enrolled through the real pages with a key the app makes, challenged after a magic
// link, locked, let in with a recovery code and reset. after() gives it the known test key
// back, so the other suites can sign it in. The tests run in order and share `state`.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { forgedGet, forgedTrees, formsIn, found, getPage, headings, pickForm, replayForm } from "../support/admin.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { APP_ENV, TEST, WEB_ROOT } from "../support/env.mjs";
import { uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { waitForMail } from "../support/mail.mjs";
import { openSignInLink, signInLinkFrom } from "../support/mail-area.mjs";
import { actionFormFields, codeForStep, ensureStaffFactor, postActionForm, stepAt, unusedCode, wrongCode } from "../support/staff-2fa.mjs";

const STAFF = TEST.secondAdminEmail;
const REDIRECT = [302, 303, 307, 308];
const CHALLENGE_TEXT = "Enter the 6-digit code from your authenticator app.";
const SETUP_FOR_CONSOLE = "/login/two-factor/setup?next=%2Fadmin";
const CHALLENGE_FOR_CONSOLE = "/login/two-factor?next=%2Fadmin";
const CODE_FORM = 'name="code"';

/** Filled as the file goes: the staff member's id, its authenticator key and recovery codes. */
const state = {};

let adminClient = null;
/** The seeded admin, past its second factor through the shared helper. */
async function admin() {
  if (!adminClient) {
    adminClient = new Client();
    await adminClient.loginAs(TEST.adminEmail);
  }
  return adminClient;
}

/** A fresh sign-in of the staff member that has not passed the second factor. */
async function staffSession() {
  const client = new Client();
  await client.loginAs(STAFF, { secondFactor: false });
  return client;
}

/** Status and location of one request, without following it. */
async function hop(client, pagePath, init) {
  const response = await client.fetch(pagePath, init);
  await response.arrayBuffer().catch(() => undefined);
  return { status: response.status, location: response.headers.get("location") || "" };
}

/** The query of a location as a plain object. */
function queryOf(location) {
  return Object.fromEntries(new URL(location, TEST.appUrl).searchParams);
}

function pathOf(location) {
  return new URL(location, TEST.appUrl).pathname;
}

function textOf(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");
}

/** The code form of the challenge page, captured once and posted as often as needed. */
async function challengeForm(client, query = "next=%2Fadmin") {
  const pagePath = `/login/two-factor?${query}`;
  const page = await client.get(pagePath);
  const html = await page.text();
  assert.equal(page.status, 200, `GET ${pagePath}`);
  const fields = actionFormFields(html, CODE_FORM);
  assert.ok(fields, `${pagePath} offers a code form`);
  return {
    html,
    async enter(code) {
      const response = await postActionForm(client, pagePath, fields, { code });
      await response.arrayBuffer().catch(() => undefined);
      return { status: response.status, location: response.headers.get("location") || "", setCookies: response.headers.getSetCookie?.() || [] };
    },
  };
}

/** Text of the page a location leads to, for the same client. */
async function pageText(client, location) {
  const page = await client.get(location);
  return { status: page.status, text: textOf(await page.text()) };
}

const factorOf = (userId) => prisma.staffTwoFactor.findUnique({ where: { userId } });

/**
 * Enroll a signed-in staff session through the real setup pages, the way a person with a phone
 * does: start, read the key, enter a wrong and then the right code, save the recovery codes.
 * Returns { secret, codes }.
 */
async function enrollThroughPages(client, next = "/admin") {
  const setup = `/login/two-factor/setup?next=${encodeURIComponent(next)}`;
  const intro = await client.get(setup);
  const introHtml = await intro.text();
  assert.equal(intro.status, 200, `GET ${setup}`);
  assert.match(textOf(introHtml), /Set up your second factor/);
  const start = actionFormFields(introHtml, "data-start-setup");
  assert.ok(start, "the setup page starts with a button");
  const started = await postActionForm(client, setup, start);
  await started.arrayBuffer().catch(() => undefined);
  assert.equal(started.status, 303, "start setup");

  const pending = await client.get(setup);
  const html = await pending.text();
  const text = textOf(html);
  assert.ok(text.includes(CHALLENGE_TEXT), "the setup page asks for the code from the app");
  const grouped = html.match(/data-setup-key="[^"]*"[^>]*>([A-Z2-7 ]+)</)?.[1];
  assert.ok(grouped, "the key is shown for typing it in by hand");
  assert.match(grouped, /^[A-Z2-7]{4}( [A-Z2-7]{4}){7}$/, "160 bits of base32, in groups of four");
  const secret = grouped.replaceAll(" ", "");
  const link = html.match(/<a\b[^>]*data-setup-link[^>]*>/)?.[0]?.match(/\bhref="([^"]*)"/)?.[1]?.replaceAll("&amp;", "&");
  assert.ok(link, "the setup link is offered");
  const uri = new URL(link);
  assert.equal(uri.protocol, "otpauth:");
  assert.equal(uri.host, "totp");
  assert.equal(uri.searchParams.get("secret"), secret);
  assert.equal(uri.searchParams.get("issuer"), "hackmywebsite.ai");
  assert.equal(uri.searchParams.get("digits"), "6");
  assert.equal(uri.searchParams.get("period"), "30");
  assert.equal(uri.searchParams.get("algorithm"), "SHA1");
  assert.match(decodeURIComponent(uri.pathname), /^\/?hackmywebsite\.ai:/);

  const confirm = actionFormFields(html, "data-confirm-setup");
  assert.ok(confirm, "the setup page has a form for the code");
  const user = await prisma.user.findUniqueOrThrow({ where: { email: STAFF } });

  // A wrong code turns nothing on.
  const refused = await postActionForm(client, setup, confirm, { code: wrongCode(secret) });
  await refused.arrayBuffer().catch(() => undefined);
  assert.equal(refused.status, 303);
  assert.equal(queryOf(refused.headers.get("location")).error, "wrong", "a wrong code is refused");
  assert.equal(await factorOf(user.id), null, "nothing is turned on by a wrong code");

  // The right one does, and the ten recovery codes are shown.
  const accepted = await postActionForm(client, setup, confirm, { code: codeForStep(secret, stepAt()) });
  await accepted.arrayBuffer().catch(() => undefined);
  assert.equal(accepted.status, 303, "the right code is accepted");
  assert.equal(pathOf(accepted.headers.get("location")), "/login/two-factor/setup");
  const shown = await client.get(setup);
  const shownHtml = await shown.text();
  const codes = [...shownHtml.matchAll(/data-recovery-code="[^"]*"[^>]*>([^<]+)</g)].map((match) => match[1].trim());
  assert.equal(codes.length, 10, "ten recovery codes");
  for (const code of codes) assert.match(code, /^[a-z2-9]{5}-[a-z2-9]{5}$/);
  assert.equal(new Set(codes).size, 10, "all different");

  const finish = actionFormFields(shownHtml, "data-finish-setup");
  assert.ok(finish, "the codes page ends with a button");
  const finished = await postActionForm(client, setup, finish);
  await finished.arrayBuffer().catch(() => undefined);
  assert.equal(finished.status, 303);
  assert.equal(finished.headers.get("location"), next, "and the page that was asked for comes next");
  return { secret, codes };
}

before(async () => {
  await waitForApp();
  // The staff member exists (a sign-in creates it) and starts without a second factor.
  await staffSession();
  const user = await prisma.user.findUniqueOrThrow({ where: { email: STAFF } });
  state.staffId = user.id;
  await prisma.staffRecoveryCode?.deleteMany({ where: { userId: user.id } });
  await prisma.staffTwoFactor?.deleteMany({ where: { userId: user.id } });
  // One fixed address: forget its earlier sign-in mails, so the per-address limit does not stop a rerun.
  await prisma.emailOutbox.deleteMany({ where: { toAddress: STAFF, kind: "sign_in" } });
});

after(async () => {
  // The other suites sign this account in with the known test key.
  await ensureStaffFactor(STAFF).catch((error) => console.error("could not give the second admin its test key back", error));
  await disconnect();
});

test("a staff account without a second factor is sent to set one up from every console page, and the page it asked for is kept", async () => {
  const staff = await staffSession();

  const home = await hop(staff, "/admin");
  assert.ok(REDIRECT.includes(home.status), `GET /admin answered ${home.status}`);
  assert.equal(home.location, SETUP_FOR_CONSOLE);
  const deep = await hop(staff, "/admin/customers?q=example");
  assert.equal(deep.location, "/login/two-factor/setup?next=%2Fadmin%2Fcustomers%3Fq%3Dexample", "the page and its query are remembered");

  // A partial-render request that claims to have the admin layout already gets nothing either.
  for (const tree of forgedTrees("/admin/customers")) {
    const forged = await forgedGet(staff, "/admin/customers", tree);
    assert.deepEqual(found(forged.body, { heading: "Every account." }), [], `${tree.label}: no console content`);
    assert.deepEqual(headings(forged.body), [], `${tree.label}: no page was rendered`);
  }

  // A download of the console is refused the way it is refused to a customer.
  const download = await staff.fetch("/admin/abuse/export?format=csv");
  const body = await download.text();
  assert.equal(download.status, 404, "the abuse log export");
  assert.ok(!body.includes("ticket_id"));

  // The account itself still works: the customer portal opens.
  assert.equal((await staff.get("/dashboard")).status, 200);

  // The setup page asks for nothing yet, and the challenge page sends to the setup page.
  const challenge = await hop(staff, CHALLENGE_FOR_CONSOLE);
  assert.equal(challenge.location, SETUP_FOR_CONSOLE);
});

test("set-up: the key and the setup link are shown, a wrong code turns nothing on, the right code turns it on and shows ten recovery codes once", async () => {
  const staff = await staffSession();
  const since = new Date(Date.now() - 1000);
  const { secret, codes } = await enrollThroughPages(staff);
  state.secret = secret;
  state.codes = codes;

  // The code that turned it on also counts as this session's second factor.
  assert.equal((await staff.get("/admin")).status, 200, "the console opens");

  // Stored as a secret: the key encrypted, the recovery codes as hashes only.
  const factor = await factorOf(state.staffId);
  assert.ok(factor, "the second factor is on");
  assert.ok(!factor.secret.includes(secret), "the key is not stored readable");
  assert.ok(factor.lastUsedStep >= stepAt() - 1, "the code that turned it on is used up");
  const stored = await prisma.staffRecoveryCode.findMany({ where: { userId: state.staffId } });
  assert.equal(stored.length, 10);
  const rows = JSON.stringify(stored);
  for (const code of codes) assert.ok(!rows.includes(code) && !rows.includes(code.replace("-", "")), "no recovery code is stored readable");

  // Shown once: the page does not show them again.
  const again = await staff.get("/login/two-factor/setup?next=%2Fadmin");
  const againHtml = await again.text();
  assert.ok(!codes.some((code) => againHtml.includes(code)), "the codes are not shown a second time");

  // Audited, with who and for which account.
  const row = await prisma.auditLog.findFirst({ where: { action: "staff.2fa.enroll", target: `user:${state.staffId}`, createdAt: { gte: since } } });
  assert.ok(row, "the set-up is in the audit log");
  assert.equal(row.actor, `admin:${STAFF}`);
  assert.equal(row.userId, state.staffId);
  assert.ok(!JSON.stringify(row).includes(secret), "the key is not in the audit row");
});

test("a sign-in by magic link is challenged with the 6-digit code, the right code opens the console, and a code works only once", async () => {
  // Ask for the link on the login page that remembers the console.
  const client = new Client();
  const since = Date.now();
  const asked = await client.submitActionForm("/login?next=%2Fadmin", 'name="email"', { email: STAFF });
  assert.equal(asked.status, 303);
  const link = signInLinkFrom(await waitForMail({ to: STAFF, since }));
  const opened = await openSignInLink(client, link);
  assert.equal(opened.confirmed, true);
  assert.equal(opened.response.status, 200);
  assert.ok(textOf(opened.html).includes(CHALLENGE_TEXT), "the sign-in ends on the challenge");
  assert.equal(pathOf(opened.response.url), "/login/two-factor");

  // Before the code: no page of the console and no download.
  assert.equal((await hop(client, "/admin/audit")).location, "/login/two-factor?next=%2Fadmin%2Faudit");
  assert.equal((await hop(client, "/admin/abuse/export?format=csv")).status, 404);

  const form = await challengeForm(client);
  const code = await unusedCode(state.staffId, state.secret);
  const passed = await form.enter(code);
  assert.equal(passed.status, 303);
  assert.equal(passed.location, "/admin", "the right code leads to the console");
  const cookie = passed.setCookies.find((line) => line.startsWith("hmw_2fa="));
  assert.ok(cookie, "the passed challenge is kept in a cookie");
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /Path=\//i);
  const expires = Date.parse(cookie.match(/Expires=([^;]+)/i)?.[1] || "");
  assert.ok(expires > Date.now() && expires <= Date.now() + 12 * 60 * 60 * 1000 + 60_000, "for at most 12 hours");
  assert.equal((await client.get("/admin")).status, 200);
  const verified = await prisma.auditLog.findFirst({ where: { action: "staff.2fa.verify", target: `user:${state.staffId}` }, orderBy: { createdAt: "desc" } });
  assert.equal(verified?.meta?.method, "totp");

  // The same code in another session is refused: a code works once.
  const other = await staffSession();
  const replay = await (await challengeForm(other)).enter(code);
  assert.equal(replay.status, 303);
  assert.equal(queryOf(replay.location).error, "used");
  assert.match((await pageText(other, replay.location)).text, /That code was used already/);
  assert.equal(pathOf((await hop(other, "/admin")).location), "/login/two-factor", "still challenged");

  // The cookie of the passed session does not carry over to another sign-in.
  const thief = await staffSession();
  thief.cookies.set("hmw_2fa", client.cookies.get("hmw_2fa"));
  assert.equal(pathOf((await hop(thief, "/admin")).location), "/login/two-factor", "a copied pass is worth nothing in another session");
});

test("five wrong codes lock the account for 15 minutes with an audit row, and nothing on the sign-in page tells a stranger the address is staff", async () => {
  const staff = await staffSession();
  const form = await challengeForm(staff);
  const recoveryPage = "/login/two-factor?next=%2Fadmin&method=recovery";
  const recoveryFields = actionFormFields(await (await staff.get(recoveryPage)).text(), CODE_FORM);
  assert.ok(recoveryFields, "the recovery form, taken before the lock");
  for (let attempt = 1; attempt <= 4; attempt++) {
    const answer = await form.enter(wrongCode(state.secret));
    assert.equal(queryOf(answer.location).error, "wrong", `wrong code ${attempt}`);
    if (attempt === 1) assert.match((await pageText(staff, answer.location)).text, /That code is not right\. 4 more tries before the console locks for 15 minutes\./);
  }
  const lockedAt = Date.now();
  const fifth = await form.enter(wrongCode(state.secret));
  assert.equal(queryOf(fifth.location).error, "locked", "the fifth wrong code locks");
  const factor = await factorOf(state.staffId);
  const minutes = (factor.lockedUntil.getTime() - lockedAt) / 60_000;
  assert.ok(minutes > 14 && minutes <= 15.1, `locked for 15 minutes, got ${minutes.toFixed(2)}`);
  const locked = await pageText(staff, fifth.location);
  assert.match(locked.text, /Too many wrong codes\. The console is locked for this account until \d{2}:\d{2} UTC\./);
  assert.ok(!locked.text.includes(CHALLENGE_TEXT), "no code form while locked");
  const row = await prisma.auditLog.findFirst({ where: { action: "staff.2fa.lock", target: `user:${state.staffId}` }, orderBy: { createdAt: "desc" } });
  assert.ok(row && row.createdAt.getTime() >= lockedAt - 1000, "the lock is in the audit log");
  assert.equal(row.actor, `admin:${STAFF}`);

  // While locked, the right code and a recovery code are refused too, and nothing is used up.
  const right = await form.enter(await unusedCode(state.staffId, state.secret));
  assert.equal(queryOf(right.location).error, "locked", "the right code during the lock");
  const recovery = await postActionForm(staff, recoveryPage, recoveryFields, { code: state.codes[0] });
  await recovery.arrayBuffer().catch(() => undefined);
  assert.equal(queryOf(recovery.headers.get("location")).error, "locked", "a recovery code during the lock");
  assert.equal(await prisma.staffRecoveryCode.count({ where: { userId: state.staffId, usedAt: null } }), 10, "no recovery code was used");
  // The lock is on the account, not on the session.
  const other = await staffSession();
  const elsewhere = await pageText(other, CHALLENGE_FOR_CONSOLE);
  assert.match(elsewhere.text, /Too many wrong codes/);

  // A stranger who asks for sign-in links learns nothing: a locked staff address and an unknown
  // address get the same answer and the same mail.
  const stranger = uniqueEmail("stranger");
  const since = Date.now();
  const forStaff = await new Client().submitActionForm("/login", 'name="email"', { email: STAFF });
  const forStranger = await new Client().submitActionForm("/login", 'name="email"', { email: stranger });
  assert.deepEqual([forStaff.status, forStaff.location], [forStranger.status, forStranger.location]);
  const staffMail = await waitForMail({ to: STAFF, since });
  const strangerMail = await waitForMail({ to: stranger, since });
  assert.equal(staffMail.subject, strangerMail.subject);
  assert.doesNotMatch(staffMail.text, /lock|staff|second factor|authenticator/i);

  // 15 minutes later (the clock is moved, not waited for) the right code works again.
  await prisma.staffTwoFactor.update({ where: { userId: state.staffId }, data: { lockedUntil: new Date(Date.now() - 1000) } });
  const later = await (await challengeForm(staff)).enter(await unusedCode(state.staffId, state.secret));
  assert.equal(later.location, "/admin", "after the lock the right code works");
});

test("a recovery code works once: it opens the console, says how many are left, and is used up", async () => {
  const staff = await staffSession();
  const page = await staff.get("/login/two-factor?next=%2Fadmin&method=recovery");
  const html = await page.text();
  assert.match(textOf(html), /recovery code/i);
  const fields = actionFormFields(html, CODE_FORM);
  assert.ok(fields, "the recovery page has a form");
  const [first, second] = state.codes;

  const used = await postActionForm(staff, "/login/two-factor?next=%2Fadmin&method=recovery", fields, { code: first.toUpperCase().replace("-", " ") });
  await used.arrayBuffer().catch(() => undefined);
  assert.equal(used.status, 303);
  const location = used.headers.get("location");
  assert.equal(queryOf(location).used, "recovery");
  const warning = await pageText(staff, location);
  assert.match(warning.text, /You are in with a recovery code\. That code cannot be used again\. 9 recovery codes are left\./);
  assert.equal((await staff.get("/admin")).status, 200, "the console opens");
  state.recoverySession = staff;

  const row = await prisma.staffRecoveryCode.findMany({ where: { userId: state.staffId, usedAt: { not: null } } });
  assert.equal(row.length, 1, "exactly one code is used up");
  const audit = await prisma.auditLog.findFirst({ where: { action: "staff.2fa.verify", target: `user:${state.staffId}` }, orderBy: { createdAt: "desc" } });
  assert.deepEqual([audit.meta.method, audit.meta.recoveryCodesLeft], ["recovery_code", 9]);
  assert.ok(!JSON.stringify(audit).includes(first), "the code is not in the audit row");

  // The same code again, in another session: refused, and counted as a wrong code.
  const other = await staffSession();
  const otherPage = await other.get("/login/two-factor?next=%2Fadmin&method=recovery");
  const otherFields = actionFormFields(await otherPage.text(), CODE_FORM);
  const again = await postActionForm(other, "/login/two-factor?next=%2Fadmin&method=recovery", otherFields, { code: first });
  await again.arrayBuffer().catch(() => undefined);
  assert.equal(queryOf(again.headers.get("location")).error, "wrong");
  assert.match((await pageText(other, again.headers.get("location"))).text, /That recovery code did not work\. Each code works once\./);
  assert.equal((await factorOf(state.staffId)).failedAttempts, 1);

  // Another unused code still works.
  const next = await postActionForm(other, "/login/two-factor?next=%2Fadmin&method=recovery", otherFields, { code: second });
  await next.arrayBuffer().catch(() => undefined);
  assert.match((await pageText(other, next.headers.get("location"))).text, /8 recovery codes are left/);
  assert.equal((await factorOf(state.staffId)).failedAttempts, 0, "a code that works clears the count");
});

test("nobody can reset their own second factor; another admin can, every session of that account ends, and the new set-up is audited too", async () => {
  const seeded = await admin();
  const me = await prisma.user.findUniqueOrThrow({ where: { email: TEST.adminEmail } });
  const staffPage = `/admin/customers/${state.staffId}`;

  // The staff member's page shows the second factor and a reset form.
  const page = await getPage(seeded, staffPage);
  assert.equal(page.status, 200);
  assert.match(page.html, /data-second-factor="on"/);
  assert.match(page.html, /data-recovery-left="8"/);
  const reset = pickForm(formsIn(page.html, staffPage), (form) => form.isAction && form.html.includes('name="reason"'));

  // My own page has no reset form.
  const ownPage = `/admin/customers/${me.id}`;
  const own = await getPage(seeded, ownPage);
  assert.match(textOf(own.html), /only another admin can reset/i);
  assert.equal(formsIn(own.html, ownPage).filter((form) => form.html.includes('name="reason"')).length, 0, "no reset form for my own account");

  // A reset of my own account, with a doctored form, is refused and changes nothing.
  const sinceSelf = new Date(Date.now() - 1000);
  const self = await replayForm(seeded, reset, { userId: me.id, reason: "I would like to switch it off myself", confirm: true });
  assert.equal(self.status, 303);
  assert.equal(queryOf(self.location).error, "2fa-self");
  assert.ok(await factorOf(me.id), "my second factor is still on");
  assert.equal((await seeded.get("/admin")).status, 200, "my session still works");
  assert.equal(await prisma.auditLog.count({ where: { action: "staff.2fa.reset", target: `user:${me.id}`, createdAt: { gte: sinceSelf } } }), 0);
  // The staff member cannot reset itself either.
  const itself = await replayForm(state.recoverySession, reset, { reason: "Switching it off for myself, please", confirm: true });
  assert.equal(queryOf(itself.location).error, "2fa-self");

  // Without a reason, or without the tick: nothing happens.
  const noReason = await replayForm(seeded, reset, { reason: "short", confirm: true });
  assert.equal(queryOf(noReason.location).error, "2fa-reason");
  const noTick = await replayForm(seeded, reset, { reason: "Lost the phone, confirmed by a call", confirm: null });
  assert.equal(queryOf(noTick.location).error, "2fa-confirm");
  assert.ok(await factorOf(state.staffId), "still on");

  // Another admin resets it.
  const since = new Date(Date.now() - 1000);
  const done = await replayForm(seeded, reset, { reason: "Lost the phone, confirmed by a call to the staff member", confirm: true });
  assert.equal(done.status, 303);
  assert.equal(queryOf(done.location).ok, "2fa-reset");
  assert.match(textOf(await (await seeded.get(done.location)).text()), new RegExp(`The second factor of ${STAFF.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is reset and every session of that account has ended\\.`));
  assert.equal(await factorOf(state.staffId), null, "the second factor is gone");
  assert.equal(await prisma.staffRecoveryCode.count({ where: { userId: state.staffId } }), 0, "and its recovery codes");
  const resetRow = await prisma.auditLog.findFirst({ where: { action: "staff.2fa.reset", target: `user:${state.staffId}`, createdAt: { gte: since } } });
  assert.ok(resetRow, "the reset is in the audit log");
  assert.equal(resetRow.actor, `admin:${TEST.adminEmail}`);
  assert.equal(resetRow.meta.reason, "Lost the phone, confirmed by a call to the staff member");

  // Every session of the staff member has ended, the one that passed its second factor too.
  const dead = await hop(state.recoverySession, "/admin");
  assert.ok(REDIRECT.includes(dead.status));
  assert.equal(dead.location, "/login?next=%2Fadmin", "signed out");

  // Signed in again, without a second factor: every page and form sends it to set one up, and a form does nothing.
  const fresh = await staffSession();
  assert.equal((await hop(fresh, "/admin")).location, SETUP_FOR_CONSOLE);
  const replayed = await replayForm(fresh, reset, { userId: me.id, reason: "A form posted before the set-up", confirm: true });
  assert.ok(REDIRECT.includes(replayed.status));
  assert.equal(replayed.location, `/login/two-factor/setup?next=${encodeURIComponent(staffPage)}`);
  assert.ok(await factorOf(me.id), "the form did nothing");

  // It sets up a new authenticator app, and that is audited as well.
  const { secret, codes } = await enrollThroughPages(fresh);
  state.secret = secret;
  state.codes = codes;
  const enrolled = await prisma.auditLog.findFirst({ where: { action: "staff.2fa.enroll", target: `user:${state.staffId}`, createdAt: { gte: since } } });
  assert.ok(enrolled, "the new set-up is in the audit log");
  assert.equal(enrolled.actor, `admin:${STAFF}`);
  assert.ok(enrolled.createdAt >= resetRow.createdAt);
  assert.equal((await fresh.get("/admin")).status, 200);
});

test("customers never see any of this: no challenge, no set-up page, no cookie, and the console stays a plain 404", async () => {
  const email = uniqueEmail("no-staff");
  const customer = new Client();
  await customer.loginAs(email);
  assert.equal((await customer.get("/dashboard")).status, 200, "the portal works as before");
  for (const pagePath of ["/login/two-factor", CHALLENGE_FOR_CONSOLE, "/login/two-factor?method=recovery", SETUP_FOR_CONSOLE]) {
    const response = await customer.fetch(pagePath);
    const body = await response.text();
    assert.equal(response.status, 404, pagePath);
    assert.ok(!body.includes(CHALLENGE_TEXT), `${pagePath} shows no challenge`);
  }
  assert.equal((await customer.fetch("/admin")).status, 404);

  // The challenge form, posted with a customer's cookies, does nothing.
  const staff = await staffSession();
  const form = await challengeForm(staff);
  const fields = actionFormFields(form.html, CODE_FORM);
  const posted = await postActionForm(customer, CHALLENGE_FOR_CONSOLE, fields, { code: "123456" });
  await posted.arrayBuffer().catch(() => undefined);
  assert.equal(posted.status, 404);
  assert.deepEqual([...customer.cookies.keys()].filter((name) => name.startsWith("hmw_2fa")), [], "no second-factor cookie");
  const account = await prisma.user.findUniqueOrThrow({ where: { email }, include: { staffTwoFactor: true } });
  assert.equal(account.staffTwoFactor, null);
  assert.equal(account.role, "USER");

  // Signed out: to the sign-in page, with the console remembered.
  const visitor = await hop(new Client(), CHALLENGE_FOR_CONSOLE);
  assert.ok(REDIRECT.includes(visitor.status));
  assert.equal(visitor.location, "/login?next=%2Fadmin");
});

test("break-glass: when no admin can get in, a script on the server resets one staff account and writes an audit row with actor cli", async () => {
  const script = path.join(WEB_ROOT, "scripts", "reset-staff-2fa.mjs");
  const env = { ...process.env, DATABASE_URL: TEST.databaseUrl, ADMIN_EMAILS: APP_ENV.ADMIN_EMAILS };
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: WEB_ROOT, env, encoding: "utf8", timeout: 60_000 });
  const signedIn = await staffSession();

  // Refused without a reason, and for an address without an account: nothing changes.
  const noReason = run("--email", STAFF);
  assert.notEqual(noReason.status, 0, "a reason is required");
  const unknown = run("--email", uniqueEmail("nobody"), "--reason", "Testing an address without an account");
  assert.notEqual(unknown.status, 0, "an unknown address is refused");
  assert.ok(await factorOf(state.staffId), "still on after the refused calls");

  const since = new Date(Date.now() - 1000);
  const done = run("--email", STAFF.toUpperCase(), "--reason", "Every admin lost their phone on the same trip");
  assert.equal(done.status, 0, `the script failed: ${done.stderr}`);
  assert.match(done.stdout, /reset/i);
  assert.ok(!/mysql:\/\//.test(`${done.stdout}${done.stderr}`), "the database address is not printed");
  assert.equal(await factorOf(state.staffId), null, "the second factor is gone");
  assert.equal(await prisma.staffRecoveryCode.count({ where: { userId: state.staffId } }), 0);
  const row = await prisma.auditLog.findFirst({ where: { action: "staff.2fa.reset", target: `user:${state.staffId}`, createdAt: { gte: since } } });
  assert.ok(row, "the reset is in the audit log");
  assert.equal(row.actor, "cli");
  assert.equal(row.meta.reason, "Every admin lost their phone on the same trip");

  // Sessions ended, and the next sign-in sets up again.
  const ended = await hop(signedIn, "/admin");
  assert.equal(ended.location, "/login?next=%2Fadmin");
  assert.equal((await hop(await staffSession(), "/admin")).location, SETUP_FOR_CONSOLE);
});
