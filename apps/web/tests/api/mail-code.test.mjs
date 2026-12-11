// The 6-digit code in the sign-in mail, typed on the login page instead of opening the link (owner
// decision of 10 December 2026). It works once, for 30 minutes, in the browser that asked for the mail.
// Five wrong codes stop the code for 15 minutes, never the link. Nothing tells whether an account exists.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import { waitForMail } from "../support/mail.mjs";
import { enterSignInCode, openSignInLink, requestSignInLink, signInCodeFrom, signInLinkFrom, wrongSignInCode } from "../support/mail-area.mjs";
import { actionFormFields, passSecondFactor, postActionForm } from "../support/staff-2fa.mjs";

const MINUTE = 60_000;
const SENT = /\/login\?sent=1$/;
const WRONG = /\/login\?sent=1&error=code$/;
const LOCKED = /\/login\?sent=1&error=codeLocked$/;
const CODE_FORM = "data-sign-in-code";
const AGAIN_FORM = "data-send-again";

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

async function sessionEmail(client) {
  return (await client.session())?.user?.email || null;
}

function textOf(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");
}

/** The text of a page, for this client. */
async function pageText(client, location) {
  const page = await client.get(location);
  return textOf(await page.text());
}

/** Ask for the sign-in mail in this browser and read it. */
async function askForMail(client, email) {
  const since = Date.now();
  const answer = await requestSignInLink(client, email);
  assert.equal(answer.status, 303);
  assert.match(answer.location, SENT);
  const message = await waitForMail({ to: email, subject: "sign-in link", since });
  const code = signInCodeFrom(message);
  assert.match(code ?? "", /^\d{6}$/, "the mail carries a code");
  return { message, code, link: signInLinkFrom(message), answer };
}

/** A copy of a browser, its cookies included. */
function copyOf(client) {
  const copy = new Client({ ip: client.ip });
  for (const [name, value] of client.cookies) copy.cookies.set(name, value);
  return copy;
}

const rowsOf = (email) => prisma.signInCode.findMany({ where: { email } });

test("a new customer signs in with the code from the mail, and the link in that mail is used up with it", async () => {
  const email = uniqueEmail("code");
  const client = new Client();
  assert.ok(!(await (await client.get("/login")).text()).includes(CODE_FORM), "nothing to type before a mail was asked for");

  const { message, code, link, answer } = await askForMail(client, email);
  assert.ok(!/\d{6}/.test(message.subject), "no code in the subject, which is kept and shown on a locked phone");
  assert.ok(message.html.includes(code), "the code is in both parts of the mail");

  // The browser holds a random id for the code, out of reach of scripts and of other pages.
  const cookie = answer.response.headers.getSetCookie().find((line) => line.startsWith("hmw_signin="));
  assert.ok(cookie, "the browser that asked is remembered");
  assert.match(cookie, /;\s*HttpOnly/i);
  assert.match(cookie, /;\s*SameSite=Lax/i);
  assert.match(cookie, /;\s*Path=\/login(;|$)/i);
  assert.match(cookie, /;\s*Max-Age=1800(;|$)/i);

  // Nothing readable is stored: not the code, not the id of the browser.
  const [row, ...more] = await rowsOf(email);
  assert.equal(more.length, 0);
  assert.match(row.codeHash, /^[a-f0-9]{64}$/);
  const kept = JSON.stringify([row, await prisma.emailOutbox.findMany({ where: { toAddress: email } })]);
  assert.ok(!kept.includes(`"${code}"`) && !kept.includes(client.cookies.get("hmw_signin")));
  const minutes = (row.expiresAt.getTime() - Date.now()) / MINUTE;
  assert.ok(minutes > 28 && minutes <= 30.1, `the code lasts as long as the link, got ${minutes.toFixed(1)}`);
  assert.equal(await prisma.user.count({ where: { email } }), 0, "asking for a code creates no account");

  const before = copyOf(client);
  const entered = await enterSignInCode(client, code);
  assert.equal(entered.status, 303);
  assert.match(entered.location, /\/dashboard$/);
  assert.equal(await sessionEmail(client), email);
  assert.match(await pageText(client, "/dashboard"), /Welcome back/);

  // The account is as complete as after the link, and the trail says how it came in.
  const user = await prisma.user.findUnique({ where: { email }, include: { wallet: true } });
  assert.ok(user.emailVerified, "the address counts as verified");
  assert.equal(user.role, "USER");
  assert.equal(user.name, email.split("@")[0]);
  assert.equal(user.wallet?.balanceCents, 0);
  const audit = await prisma.auditLog.findMany({ where: { action: "auth.sign_in", userId: user.id } });
  assert.equal(audit.length, 1);
  assert.deepEqual(audit[0].meta, { method: "mail_code", firstSignIn: true });
  assert.equal(audit[0].ip, client.ip);

  // Once: not the code again, and not the link of the same mail either.
  assert.equal(await prisma.verificationToken.count({ where: { identifier: email } }), 0);
  assert.equal((await rowsOf(email)).length, 0);
  const again = await enterSignInCode(before, code);
  assert.match(again.location, WRONG, "the code does not work twice");
  assert.equal(await sessionEmail(before), null);
  const opened = await new Client().fetch(link);
  assert.match(opened.headers.get("location") || "", /\/login\?error=Verification$/, "nor does the link");
});

test("using the link ends the code", async () => {
  const email = uniqueEmail("code");
  const client = new Client();
  const { code, link } = await askForMail(client, email);
  const phone = new Client();
  await openSignInLink(phone, link);
  assert.equal(await sessionEmail(phone), email);

  const entered = await enterSignInCode(client, code);
  assert.match(entered.location, WRONG);
  assert.equal(await sessionEmail(client), null);
});

test("a wrong code is explained, and the right one still works, with spaces if somebody types them", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("code") });
  const client = new Client();
  const { code } = await askForMail(client, user.email);
  for (const typed of [wrongSignInCode(code), "12345", "abcdef", ""]) {
    const refused = await enterSignInCode(client, typed);
    assert.equal(refused.status, 303);
    assert.match(refused.location, WRONG, JSON.stringify(typed));
  }
  assert.match(await pageText(client, "/login?sent=1&error=code"), /That code is wrong or no longer valid\. Check the newest mail, or ask for a new one below\./);
  assert.equal((await rowsOf(user.email))[0].wrongTries, 1, "what is not six digits is not counted as a guess");

  const entered = await enterSignInCode(client, `${code.slice(0, 3)} ${code.slice(3)}`);
  assert.match(entered.location, /\/dashboard$/);
  assert.equal(await sessionEmail(client), user.email);
  const audit = await prisma.auditLog.findFirst({ where: { action: "auth.sign_in", userId: user.id } });
  assert.deepEqual(audit.meta, { method: "mail_code", firstSignIn: false }, "the account was there already");
});

test("a newer mail replaces the code of the earlier one", async () => {
  const email = uniqueEmail("code");
  const client = new Client();
  const first = await askForMail(client, email);
  const second = await askForMail(client, email);
  if (first.code !== second.code) assert.match((await enterSignInCode(client, first.code)).location, WRONG, "the older code");
  assert.match((await enterSignInCode(client, second.code)).location, /\/dashboard$/, "the newest code");
});

test("the screen after the mail has one thing to do, and a new code comes with one press", async () => {
  const email = uniqueEmail("code");
  const client = new Client();
  assert.ok((await (await client.get("/login")).text()).includes('name="email"'));
  const first = await askForMail(client, email);

  // The address was the step before. The way back there, and the new mail, keep the page that was asked for.
  const page = "/login?sent=1&next=%2Fwallet";
  const html = await (await client.get(page)).text();
  assert.ok(!html.includes('name="email"'), "no second form to fill in");
  assert.match(html, /<a\b[^>]*href="\/login\?next=%2Fwallet"[^>]*>[\s\S]*?Back/);
  const since = Date.now();
  const asked = await client.submitActionForm(page, AGAIN_FORM);
  assert.equal(asked.status, 303);
  assert.match(asked.location, /\/login\?sent=again&next=%2Fwallet$/);
  const code = signInCodeFrom(await waitForMail({ to: email, subject: "sign-in link", since }));
  assert.match(code ?? "", /^\d{6}$/);
  assert.match(await pageText(client, asked.location), /Sign-in link on its way to .+New code sent/);

  if (first.code !== code) assert.match((await enterSignInCode(client, first.code)).location, WRONG, "the code of the first mail");
  assert.match((await enterSignInCode(client, code, asked.location.replace(/^https?:\/\/[^/]+/, ""))).location, /\/wallet$/);
  assert.equal(await sessionEmail(client), email);

  // A browser that typed no address, or typed it too long ago, has nothing to send again.
  const other = new Client();
  assert.ok(!(await (await other.get("/login?sent=1")).text()).includes(AGAIN_FORM));
  const late = uniqueEmail("code");
  await askForMail(other, late);
  const fields = actionFormFields(await (await other.get("/login?sent=1")).text(), AGAIN_FORM);
  other.cookies.delete("hmw_signin_to");
  const mails = await prisma.emailOutbox.count({ where: { toAddress: late } });
  const refused = await postActionForm(other, "/login?sent=1", fields, {});
  await refused.arrayBuffer().catch(() => undefined);
  assert.match(refused.headers.get("location") || "", /\/login$/);
  assert.equal(await prisma.emailOutbox.count({ where: { toAddress: late } }), mails, "no mail");
});

test("a code only works in the browser that asked for the mail, and nobody else can use up its tries", async () => {
  const email = uniqueEmail("code");
  const client = new Client();
  const { code } = await askForMail(client, email);

  // Somebody else knows the address and even the code. Their own browser asked for another mail.
  const stranger = new Client();
  await askForMail(stranger, uniqueEmail("code"));
  stranger.cookies.set("hmw_signin_to", client.cookies.get("hmw_signin_to"));
  for (let attempt = 0; attempt < 7; attempt++) assert.match((await enterSignInCode(stranger, code)).location, WRONG);
  assert.equal(await sessionEmail(stranger), null);

  // The same through the Auth.js endpoint, with no browser id and with a made-up one.
  for (const id of [null, "x", "A".repeat(43)]) {
    const raw = new Client();
    const { csrfToken } = await (await raw.fetch("/api/auth/csrf")).json();
    if (id) raw.cookies.set("hmw_signin", id);
    const response = await raw.fetch("/api/auth/callback/mail-code", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: raw.baseUrl },
      body: new URLSearchParams({ csrfToken, email, code, callbackUrl: `${raw.baseUrl}/dashboard` }),
    });
    await response.arrayBuffer().catch(() => undefined);
    assert.equal(response.status, 302);
    assert.match(response.headers.get("location") || "", /\/login\?error=CredentialsSignin&code=wrong$/);
    assert.equal(await sessionEmail(raw), null);
    assert.match(await pageText(raw, response.headers.get("location")), /That code is wrong or no longer valid/, "explained on our own page");
  }

  // The customer noticed nothing of it.
  assert.equal((await rowsOf(email)).find((row) => row.codeHash)?.wrongTries, 0);
  assert.match((await enterSignInCode(client, code)).location, /\/dashboard$/);
  assert.equal(await sessionEmail(client), email);
});

test("five wrong codes: no code for 15 minutes, an audit row, and the link keeps working", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("code") });
  const client = new Client();
  const { code, link } = await askForMail(client, user.email);
  for (let attempt = 1; attempt <= 4; attempt++) {
    assert.match((await enterSignInCode(client, wrongSignInCode(code, attempt))).location, WRONG, `wrong code ${attempt}`);
  }
  const lockedAt = Date.now();
  const fifth = await enterSignInCode(client, wrongSignInCode(code, 5));
  assert.match(fifth.location, LOCKED, "the fifth wrong code");
  assert.match(await pageText(client, fifth.location), /Too many wrong codes\. Use the link in the mail, or wait 15 minutes\./);

  const [row] = await rowsOf(user.email);
  const minutes = (row.lockedUntil.getTime() - lockedAt) / MINUTE;
  assert.ok(minutes > 14.9 && minutes <= 15.1, `15 minutes, got ${minutes.toFixed(2)}`);
  assert.equal(row.codeHash, null, "the code is dead");

  const audit = await prisma.auditLog.findMany({ where: { action: "auth.code.lock", target: `mailbox:${user.email}` } });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor, "system", "whoever typed them has proven nothing");
  assert.equal(audit[0].userId, user.id, "it shows on the account");
  assert.equal(audit[0].ip, client.ip);
  assert.equal(audit[0].meta.wrongCodes, 5);
  assert.equal(audit[0].meta.minutes, 15);
  assert.ok(!JSON.stringify(audit[0]).includes(code));

  // The right code during the wait, and the code of a new mail: not yet.
  assert.match((await enterSignInCode(client, code)).location, LOCKED);
  const newer = await askForMail(client, user.email);
  assert.match((await enterSignInCode(client, newer.code)).location, LOCKED, "a new mail buys no new tries");
  assert.equal(await sessionEmail(client), null);

  // The link is another door, and it stays open.
  const phone = new Client();
  await openSignInLink(phone, link);
  assert.equal(await sessionEmail(phone), user.email);

  // Fifteen minutes later (the clock is moved, not waited for) the code of the newest mail works.
  await prisma.signInCode.update({ where: { id: row.id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
  assert.match((await enterSignInCode(client, newer.code)).location, /\/dashboard$/);
  assert.equal(await sessionEmail(client), user.email);
  assert.equal(await prisma.auditLog.count({ where: { action: "auth.code.lock", target: `mailbox:${user.email}` } }), 1, "one lock, one row");
});

test("codes that arrive at the same moment are counted one by one, and the right one signs in once", async () => {
  // Ten guesses at once: five count, one lock, one audit row, and the right code among the rest is too late.
  const email = uniqueEmail("code");
  const client = new Client();
  const { code } = await askForMail(client, email);
  const page = "/login?sent=1";
  const fields = actionFormFields(await (await client.get(page)).text(), CODE_FORM);
  const enter = (browser, form, typed) =>
    postActionForm(browser, page, form, { code: typed }).then(async (response) => {
      await response.arrayBuffer().catch(() => undefined);
      return response.headers.get("location") || "";
    });
  const guesses = await Promise.all(Array.from({ length: 10 }, (_, index) => enter(copyOf(client), fields, wrongSignInCode(code, index + 1))));
  assert.equal(guesses.filter((location) => WRONG.test(location) || LOCKED.test(location)).length, 10, guesses.join(" "));
  assert.ok(guesses.filter((location) => LOCKED.test(location)).length >= 1, "locked");
  assert.match(await enter(copyOf(client), fields, code), LOCKED);
  assert.equal(await prisma.auditLog.count({ where: { action: "auth.code.lock", target: `mailbox:${email}` } }), 1);
  assert.equal(await prisma.user.count({ where: { email } }), 0, "no account came of it");

  // The right code from four windows at once: one of them is in.
  const other = uniqueEmail("code");
  const second = new Client();
  const mail = await askForMail(second, other);
  const form = actionFormFields(await (await second.get(page)).text(), CODE_FORM);
  const answers = await Promise.all(Array.from({ length: 4 }, () => enter(copyOf(second), form, mail.code)));
  assert.equal(answers.filter((location) => /\/dashboard$/.test(location)).length, 1, answers.join(" "));
  const user = await prisma.user.findUnique({ where: { email: other } });
  assert.equal(await prisma.auditLog.count({ where: { action: "auth.sign_in", userId: user.id } }), 1);
});

test("an account, no account, staff, and an address past its mail limit all get the same answers", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("code") });
  const staff = TEST.secondAdminEmail;
  // One fixed address: forget its earlier sign-in mails, so the per-address limit does not stop a rerun.
  await prisma.emailOutbox.deleteMany({ where: { toAddress: staff, kind: "sign_in" } });
  const limited = uniqueEmail("code");
  const elsewhere = new Client();
  for (let mail = 0; mail < 3; mail++) await askForMail(elsewhere, limited);

  const answers = [];
  for (const email of [user.email, uniqueEmail("code"), staff, limited]) {
    const client = new Client();
    const asked = await requestSignInLink(client, email);
    const seen = [asked.status, asked.location, asked.response.headers.getSetCookie().map((line) => line.split("=")[0]).sort().join()];
    seen.push((await pageText(client, "/login?sent=1")).replaceAll(email, "ADDRESS"));
    // 000000 is the right code once in a million runs.
    for (let attempt = 0; attempt < 6; attempt++) {
      const entered = await enterSignInCode(client, "000000");
      seen.push(entered.status, entered.location);
    }
    seen.push((await pageText(client, "/login?sent=1&error=codeLocked")).replaceAll(email, "ADDRESS"));
    answers.push(seen);
  }
  for (const other of answers.slice(1)) assert.deepEqual(other, answers[0]);
  assert.match(answers[0].join("\n"), /error=codeLocked/);
  await prisma.signInCode.deleteMany({ where: { email: staff } });
});

test("a request past the mail limit keeps the code of the mail that did arrive", async () => {
  const email = uniqueEmail("code");
  const client = new Client();
  let last;
  for (let mail = 0; mail < 3; mail++) last = await askForMail(client, email);
  const dropped = await requestSignInLink(client, email);
  assert.match(dropped.location, SENT, "the fourth mail is dropped, and the answer is the same");
  const pressed = await client.submitActionForm("/login?sent=1", AGAIN_FORM);
  assert.match(pressed.location, /\/login\?sent=again$/, "and so is the one asked for with the button");
  assert.match((await enterSignInCode(client, last.code)).location, /\/dashboard$/);
});

test("a code ends with its 30 minutes", async () => {
  const email = uniqueEmail("code");
  const client = new Client();
  const { code } = await askForMail(client, email);
  await prisma.signInCode.updateMany({ where: { email }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.match((await enterSignInCode(client, code)).location, WRONG);
  assert.equal(await sessionEmail(client), null);

  // What sign-ins leave behind is cleared by the mail job: old codes and sessions that are over, nothing else.
  const { user } = await createCustomer({ email: uniqueEmail("code") });
  const live = new Client();
  await live.loginAs(user.email);
  await prisma.session.create({ data: { sessionToken: `over-${user.id}`, userId: user.id, expires: new Date(Date.now() - 1000) } });
  await prisma.signInCode.updateMany({ where: { email }, data: { expiresAt: new Date(Date.now() - 46 * MINUTE) } });
  const fresh = uniqueEmail("code");
  await askForMail(new Client(), fresh);
  const job = await runJob("email");
  assert.equal(job.status, 200);
  assert.equal((await rowsOf(email)).length, 0, "the old code is gone");
  assert.equal((await rowsOf(fresh)).length, 1, "the fresh one is not");
  assert.equal(await prisma.session.count({ where: { userId: user.id } }), 1, "only the session that is over is gone");
  assert.equal(await sessionEmail(live), user.email);
});

test("one network address may type twenty codes in ten minutes, right or wrong", async () => {
  const client = new Client();
  for (let mailbox = 0; mailbox < 4; mailbox++) {
    const email = uniqueEmail("code");
    const { code } = await askForMail(client, email);
    for (let attempt = 1; attempt <= 5; attempt++) {
      const entered = await enterSignInCode(client, wrongSignInCode(code, attempt));
      assert.match(entered.location, attempt === 5 ? LOCKED : WRONG);
    }
  }
  const { code } = await askForMail(client, uniqueEmail("code"));
  const stopped = await enterSignInCode(client, code);
  assert.match(stopped.location, /\/login\?sent=1&error=codeRate$/, "the right code, one too late");
  assert.match(await pageText(client, stopped.location), /Too many sign-in requests from this network\. Wait 10 minutes/);
  assert.equal(await sessionEmail(client), null);
});

test("the page that was asked for comes after the code, and only a page of our own", async () => {
  const client = new Client();
  const email = uniqueEmail("code");
  const since = Date.now();
  const asked = await client.submitActionForm("/login?next=%2Fwallet", 'name="email"', { email });
  assert.match(asked.location, /\/login\?sent=1&next=%2Fwallet$/);
  const code = signInCodeFrom(await waitForMail({ to: email, since }));
  const entered = await enterSignInCode(client, code, "/login?sent=1&next=%2Fwallet");
  assert.match(entered.location, /^(http:\/\/localhost:\d+)?\/wallet$/);
  assert.equal((await client.get("/wallet")).status, 200);

  const other = new Client();
  const mail = await askForMail(other, uniqueEmail("code"));
  const elsewhere = await other.submitActionForm("/login?sent=1", CODE_FORM, { code: mail.code, next: "//evil.example/wallet" });
  assert.match(elsewhere.location, /^(http:\/\/localhost:\d+)?\/dashboard$/);
});

test("the login page keeps the code field for whoever comes back to it", async () => {
  const client = new Client();
  await askForMail(client, uniqueEmail("code"));
  const html = await (await client.get("/login")).text();
  assert.match(html, /<a\b[^>]*href="\/login\?sent=1"[^>]*>[\s\S]*?I have a code/);
  assert.ok(!(await (await new Client().get("/login")).text()).includes("I have a code"));
});

test("staff who sign in with the code still enter their second factor before the console opens", async () => {
  const email = TEST.secondAdminEmail;
  await prisma.emailOutbox.deleteMany({ where: { toAddress: email, kind: "sign_in" } });
  await prisma.signInCode.deleteMany({ where: { email } });
  const client = new Client();
  const { code, message } = await askForMail(client, email);
  assert.doesNotMatch(message.text, /lock|staff|second factor|authenticator/i, "the mail does not say that this is a staff address");
  assert.match((await enterSignInCode(client, code)).location, /\/dashboard$/);

  const console_ = await client.fetch("/admin");
  await console_.arrayBuffer().catch(() => undefined);
  assert.match(console_.headers.get("location") || "", /^\/login\/two-factor(\/setup)?\?next=%2Fadmin$/);
  await passSecondFactor(client, email);
  assert.equal((await client.get("/admin")).status, 200);
});
