// /admin/email: what an operator sees and what the buttons do. Guarded, audited, and never
// showing or re-sending something it should not.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { createCustomer, unique, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { expectNoMail, inbox, waitForMail } from "../support/mail.mjs";
import { bounceEvent, holdBack, postResendWebhook, queueEmail, requestSignInLink } from "../support/mail-area.mjs";

let admin;

before(async () => {
  await waitForApp();
  // The seeded admin. Never signed out here: signing out ends every session of the account.
  admin = new Client();
  await admin.loginAs(TEST.adminEmail);
});

after(async () => {
  await disconnect();
});

/** Like assert.match for a whole page, without printing the page when it fails. */
function expectHtml(html, pattern, message) {
  assert.ok(pattern.test(html), message || `the page should match ${pattern}`);
}

const ACTOR = `admin:${TEST.adminEmail}`;

function formsOf(html) {
  return [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map((match) => match[0]);
}

/**
 * Post a server-action form of a page with chosen field values, as `client`.
 * Unlike Client.submitActionForm this can replace a hidden field, which is how a
 * tampered request (another mail's id, or another person's session) is made.
 */
async function postForm(client, pagePath, formHtml, overrides = {}) {
  const body = new FormData();
  for (const input of formHtml.matchAll(/<input\b[^>]*>/gi)) {
    const tag = input[0];
    const name = tag.match(/\bname="([^"]*)"/i)?.[1];
    if (!name || name in overrides) continue;
    if ((tag.match(/\btype="([^"]*)"/i)?.[1] || "").toLowerCase() === "hidden") body.append(name, (tag.match(/\bvalue="([^"]*)"/i)?.[1] ?? "").replaceAll("&amp;", "&"));
  }
  for (const [name, value] of Object.entries(overrides)) body.append(name, String(value));
  const response = await client.fetch(pagePath, { method: "POST", headers: { origin: client.baseUrl, accept: "text/html,application/xhtml+xml" }, body });
  await response.arrayBuffer().catch(() => undefined);
  return { status: response.status, location: response.headers.get("location") || "" };
}

/** A mail that failed its first attempt and waits for a retry: the provider stand-in refuses the first N sends. */
async function waitingMail({ prefix = "flaky-1", code, userId = null, dedupeKey } = {}) {
  const to = uniqueEmail(prefix);
  const queued = await queueEmail({
    kind: "contract_test",
    to,
    userId,
    subject: `Admin ${unique("mail")}`,
    title: "Admin test",
    paragraphs: ["x"],
    ...(code ? { code: { label: "Code", value: code } } : {}),
    ...(dedupeKey ? { dedupeKey } : {}),
  });
  assert.equal(queued.status, "pending");
  return { id: queued.id, to };
}

async function retryFormFor(id) {
  const page = await admin.get("/admin/email?status=waiting");
  assert.equal(page.status, 200);
  const html = await page.text();
  const form = formsOf(html).find((candidate) => candidate.includes(`value="${id}"`));
  return { html, form };
}

test("only staff reach the mail console, and only staff can press its buttons", async () => {
  const mail = await waitingMail();
  const { form } = await retryFormFor(mail.id);
  assert.ok(form, "the admin sees a Retry button for the waiting mail");

  const visitor = new Client();
  const signedOut = await visitor.fetch("/admin/email");
  assert.ok([302, 303, 307].includes(signedOut.status));
  assert.match(signedOut.headers.get("location"), /\/login/);

  const { user } = await createCustomer({ email: uniqueEmail("customer") });
  const customer = new Client();
  await customer.loginAs(user.email);
  const page = await customer.fetch("/admin/email");
  assert.equal(page.status, 404, "a customer is not told the console exists");
  assert.ok(!(await page.text()).includes(mail.to));

  // The same button, pressed with a customer's session and with no session at all.
  for (const client of [customer, visitor]) {
    const forged = await postForm(client, "/admin/email", form);
    assert.notEqual(forged.status, 200);
    assert.ok(!/ok=retry/.test(forged.location), `no retry for an outsider, got ${forged.status} ${forged.location}`);
  }
  const row = await prisma.emailOutbox.findUnique({ where: { id: mail.id } });
  assert.equal(row.status, "pending", "the mail was not touched");
  assert.equal(row.attempts, 1);
  assert.equal(await prisma.auditLog.count({ where: { action: "email.retry", target: `email:${mail.id}` } }), 0);
});

test("the console shows why a mail did not leave, never what was in it", async () => {
  const code = `SECRET-${unique("code")}`.toUpperCase();
  const mail = await waitingMail({ code });
  const sent = await queueEmail({ kind: "contract_test", to: uniqueEmail("admin-sent"), subject: `Admin ${unique("sent")}`, title: "Sent", paragraphs: ["x"] });
  const sentRow = await prisma.emailOutbox.findUnique({ where: { id: sent.id } });

  const waiting = await (await admin.get("/admin/email?status=waiting")).text();
  assert.ok(waiting.includes(mail.to));
  expectHtml(waiting, /application_error 500: Simulated outage/, "the provider's error is on the page");
  expectHtml(waiting, /1 of 5 attempts/);
  expectHtml(waiting, /Next attempt/);
  assert.ok(!waiting.includes(code), "the code in a waiting mail is not shown");

  const sentPage = await (await admin.get("/admin/email?status=sent")).text();
  assert.ok(sentPage.includes(sentRow.providerId), "the provider's id of a sent mail is shown");
  expectHtml(sentPage, /Provider: Resend/);
  const all = await (await admin.get("/admin/email")).text();
  assert.ok(!all.includes(code));
  assert.ok(!all.includes(String.fromCharCode(0x2014)), "no em dash in the console copy");
});

test("Retry sends the mail once, as a new attempt, and is audited", async () => {
  const code = `RETRY-${unique("code")}`.toUpperCase();
  const mail = await waitingMail({ code });
  const since = Date.now() - 1000;
  const { form } = await retryFormFor(mail.id);
  assert.ok(form);

  const result = await postForm(admin, "/admin/email?status=waiting", form);
  assert.equal(result.status, 303);
  assert.match(result.location, /\/admin\/email\?ok=retry-sent$/);
  const message = await waitForMail({ to: mail.to, since });
  assert.ok(message.text.includes(code), "the same mail, code included");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await inbox({ to: mail.to, since })).length, 1, "exactly one mail");

  const old = await prisma.emailOutbox.findUnique({ where: { id: mail.id } });
  assert.equal(old.status, "superseded");
  assert.equal(old.html, "");
  const trail = await prisma.auditLog.findFirst({ where: { action: "email.retry", target: `email:${mail.id}` } });
  assert.equal(trail.actor, ACTOR);
  assert.equal(trail.meta.outcome, "sent");
  const fresh = await prisma.emailOutbox.findUnique({ where: { id: trail.meta.retriedAs } });
  assert.equal(fresh.status, "sent");
  assert.equal(fresh.html, "", "and its body is gone again");
  assert.ok(!JSON.stringify(trail).includes(code), "no code in the audit trail");

  const notice = await (await admin.get(result.location)).text();
  expectHtml(notice, /The mail was sent again and has left\./);

  // Pressing the old button again does nothing: that mail is closed.
  const twice = await postForm(admin, "/admin/email?status=waiting", form);
  assert.match(twice.location, /error=retry-state$/);
  assert.equal((await inbox({ to: mail.to, since })).length, 1);
});

test("Retry is refused when sending the mail now would be wrong", async () => {
  const anchor = await waitingMail();
  const { form } = await retryFormFor(anchor.id);
  assert.ok(form);
  const press = (id) => postForm(admin, "/admin/email", form, { id });
  const since = Date.now() - 1000;

  // Already left.
  const sent = await queueEmail({ kind: "contract_test", to: uniqueEmail("admin-sent"), subject: "Left", title: "Left", paragraphs: ["x"] });
  assert.match((await press(sent.id)).location, /error=retry-state$/);

  // Its code has expired.
  const expiring = await queueEmail({ kind: "contract_test", to: uniqueEmail("admin-exp"), subject: "Short", title: "Short", paragraphs: ["x"], code: { label: "Code", value: "246802" }, expiresAt: new Date(Date.now() + 900).toISOString(), sendNow: false });
  await holdBack(expiring.id, 60_000);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.match((await press(expiring.id)).location, /error=retry-expired$/);

  // A newer mail replaced it.
  const dedupeKey = `admin:${unique("key")}`;
  const failed = await queueEmail({ kind: "contract_test", to: uniqueEmail("fail-422"), subject: "Old code", title: "Old", paragraphs: ["x"], dedupeKey });
  assert.equal((await prisma.emailOutbox.findUnique({ where: { id: failed.id } })).status, "failed");
  const newer = await queueEmail({ kind: "contract_test", to: uniqueEmail("admin-new"), subject: "New code", title: "New", paragraphs: ["x"], dedupeKey });
  assert.equal(newer.status, "sent");
  assert.match((await press(failed.id)).location, /error=retry-replaced$/);

  // The address is suppressed.
  const blocked = await waitingMail();
  await prisma.emailSuppression.create({ data: { email: blocked.to, reason: "complaint", source: "test" } });
  assert.match((await press(blocked.id)).location, /error=retry-suppressed$/);

  // No such mail.
  assert.match((await press("does-not-exist")).location, /error=retry-missing$/);

  await new Promise((resolve) => setTimeout(resolve, 400));
  for (const address of [blocked.to]) assert.equal((await inbox({ to: address, since })).length, 0);
  const expiredRow = await prisma.emailOutbox.findUnique({ where: { id: expiring.id } });
  assert.notEqual(expiredRow.status, "sent");
  const refusals = await prisma.auditLog.findMany({ where: { action: "email.retry", target: { in: [sent.id, expiring.id, failed.id, blocked.id].map((id) => `email:${id}`) } } });
  assert.equal(refusals.length, 4, "every refusal is on the audit trail too");
  assert.ok(refusals.every((row) => row.meta.outcome === "refused"));

  const page = await (await admin.get("/admin/email?error=retry-expired")).text();
  expectHtml(page, /what it carried has expired/);
});

test("the mail job can be run from the console", async () => {
  const to = uniqueEmail("admin-job");
  const since = Date.now() - 1000;
  const queued = await queueEmail({ kind: "contract_test", to, subject: "Job", title: "Job", paragraphs: ["x"], sendNow: false });
  const before = await prisma.auditLog.count({ where: { action: "email.flush", actor: ACTOR } });
  const result = await admin.submitActionForm("/admin/email", "Run the mail job now");
  assert.equal(result.status, 303);
  assert.match(result.location, /\/admin\/email\?ok=flushed$/);
  await waitForMail({ to, since });
  assert.equal((await prisma.emailOutbox.findUnique({ where: { id: queued.id } })).status, "sent");
  assert.equal(await prisma.auditLog.count({ where: { action: "email.flush", actor: ACTOR } }), before + 1);
});

test("an operator can take an address off the suppression list", async () => {
  const email = uniqueEmail("admin-supp");
  await prisma.emailSuppression.create({ data: { email, reason: "bounce", source: "resend" } });
  assert.equal((await queueEmail({ kind: "contract_test", to: email, subject: "Blocked", title: "x", paragraphs: ["x"] })).status, "suppressed");

  const page = await (await admin.get("/admin/email")).text();
  assert.ok(page.includes(email), "the list shows the address");
  const result = await admin.submitActionForm("/admin/email", `value="${email}"`);
  assert.equal(result.status, 303);
  assert.match(result.location, /ok=unsuppressed$/);
  assert.equal(await prisma.emailSuppression.count({ where: { email } }), 0);
  const trail = await prisma.auditLog.findFirst({ where: { action: "email.suppression.remove", target: `mailbox:${email}` } });
  assert.equal(trail.actor, ACTOR);

  const since = Date.now();
  assert.equal((await queueEmail({ kind: "contract_test", to: email, subject: "Welcome back", title: "x", paragraphs: ["x"] })).status, "sent");
  await waitForMail({ to: email, since });
});

test("the console finds mail and suppressed addresses by recipient", async () => {
  const marker = unique("find");
  const suppressed = `${marker}-b@e2e.test`;
  const suppressedElsewhere = uniqueEmail("supp-elsewhere");
  try {
    const mine = await queueEmail({ kind: "contract_test", to: `${marker}-a@e2e.test`, subject: `Search ${marker}`, title: "Search", paragraphs: ["x"] });
    // The subject names the marker, the address does not: the search is on the recipient.
    const elsewhere = await queueEmail({ kind: "contract_test", to: uniqueEmail("elsewhere"), subject: `Elsewhere ${marker}`, title: "Elsewhere", paragraphs: ["x"] });
    await prisma.emailSuppression.createMany({
      data: [
        { email: suppressed, reason: "bounce", source: "test" },
        { email: suppressedElsewhere, reason: "complaint", source: "test" },
      ],
    });

    const html = (await (await admin.get(`/admin/email?q=${encodeURIComponent(marker.toUpperCase())}`)).text()).replaceAll("<!-- -->", "");
    assert.ok(html.includes(`data-outbox-id="${mine.id}"`), "the mail to a matching address is listed");
    assert.ok(!html.includes(`data-outbox-id="${elsewhere.id}"`), "a mail to another address is not, whatever its subject");
    assert.ok(html.includes(`value="${suppressed}"`), "the matching address on the suppression list is listed");
    assert.ok(!html.includes(suppressedElsewhere), "another suppressed address is not");
    expectHtml(html.replaceAll("&quot;", '"'), new RegExp(`1 address on the list matches "${marker}"\\.`));
    expectHtml(html, /Searches the mail list and the suppression list below\./);
    assert.ok(html.includes(`href="/admin/email?status=waiting&amp;q=${encodeURIComponent(marker)}"`), "the state filters keep the search");

    // In a state the mail is not in: no row, and the page says why.
    const failed = (await (await admin.get(`/admin/email?status=failed&q=${encodeURIComponent(marker)}`)).text()).replaceAll("<!-- -->", "");
    assert.ok(!failed.includes(`data-outbox-id="${mine.id}"`));
    expectHtml(failed, /No mail to a matching address/);
  } finally {
    await prisma.emailSuppression.deleteMany({ where: { email: { in: [suppressed, suppressedElsewhere] } } });
  }
});

test("the console says whether the provider's reports can arrive, when one last did and when the mail job last ran, never the secret", async () => {
  // A mail that left bounces, and the provider reports it.
  const to = uniqueEmail("report");
  try {
    const sent = await queueEmail({ kind: "contract_test", to, subject: "Report", title: "Report", paragraphs: ["x"] });
    const row = await prisma.emailOutbox.findUnique({ where: { id: sent.id } });
    const posted = Date.now();
    assert.equal((await postResendWebhook(bounceEvent({ emailId: row.providerId, to }))).status, 200);
    // The job, run from the console.
    const flushed = await admin.submitActionForm("/admin/email", "Run the mail job now");
    assert.match(flushed.location, /\/admin\/email\?ok=flushed$/);

    const html = (await (await admin.get("/admin/email")).text()).replaceAll("<!-- -->", "");
    // The test stack has the signing secret: the page says so, never what it is.
    expectHtml(html, /data-webhook="configured"/);
    assert.ok(html.includes("The signing secret RESEND_WEBHOOK_SECRET is set, so the reports of the mail provider are accepted."));
    assert.ok(html.includes("Configured: yes"));
    for (const secret of [TEST.resendWebhookSecret, TEST.resendWebhookSecret.replace(/^whsec_/, "")]) assert.ok(!html.includes(secret), "never the value of the secret");
    // The last report is the bounce just posted, or one that arrived after it.
    const last = html.match(/data-last-report="([^"]+)"/)?.[1];
    assert.ok(last && last !== "none" && new Date(last).getTime() >= posted - 2000, `the last report is recent (${last})`);
    expectHtml(html, /The last report arrived \d{2} \w{3} \d{4}, \d{2}:\d{2} UTC: a (bounce|spam complaint|failed delivery)\./);

    // The job: the last run by a timer (in process or outside) and the last run from the console.
    // The test stack has no in-process timer, but tests run jobs through the outside route, so either
    // nothing is recorded yet or the last outside run is shown.
    expectHtml(html, /Last run by the timer: none recorded yet\.|Last run by an outside timer: \d{2} \w{3} \d{4}, \d{2}:\d{2} UTC, (it worked|it failed \(see the server log\))\./);
    const manual = html.match(/data-job-manual-run="([^"]+)"/)?.[1];
    assert.ok(manual && manual !== "none" && new Date(manual).getTime() >= posted - 2000, `the run from the console is shown (${manual})`);
    expectHtml(html, /Last run from this page: \d{2} \w{3} \d{4}, \d{2}:\d{2} UTC by admin:\S+ \(\d+ sent, \d+ failed\)\./);
    // The test stack runs without the timer (SCHEDULER_DISABLED=1).
    expectHtml(html, /data-mail-job="no-timer"/);
    expectHtml(html, /The timer is switched off on this server: mail that did not leave is retried, and old mail cleaned up, only when the job is run from this page or by an outside timer\./);
  } finally {
    await prisma.emailSuppression.deleteMany({ where: { email: to } });
  }
});

test("staff reset the sign-in limit of an address: with a reason and a tick, audited, and its owner gets a link at once", async () => {
  const email = uniqueEmail("limit");
  const since = Date.now();
  // Somebody asks four times, from four networks: three links leave, the fourth request is dropped.
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.match((await requestSignInLink(new Client(), email)).location || "", /\/login\?sent=1$/);
  }
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal((await inbox({ to: email, since })).length, 3, "the limit holds before the reset");

  const page = (await (await admin.get("/admin/email")).text()).replaceAll("<!-- -->", "");
  const form = formsOf(page).find((candidate) => candidate.includes("Reset the limit"));
  assert.ok(form, "the console has the reset");
  expectHtml(page, /One address gets at most 3 sign-in mails per 15 minutes and 10 per day\./, "the limits are named as the code has them");

  const reason = `The owner wrote to support ${unique("r")}`;
  const press = (client, fields) => postForm(client, "/admin/email", form, fields);
  assert.match((await press(admin, { email, reason })).location, /\/admin\/email\?error=confirm$/);
  assert.match((await press(admin, { email, reason: "short", confirm: "on" })).location, /\/admin\/email\?error=reason$/);
  assert.match((await press(admin, { email: "not an address", reason, confirm: "on" })).location, /\/admin\/email\?error=signin-address$/);
  // A customer and a visitor cannot press it.
  const { user } = await createCustomer({ email: uniqueEmail("customer") });
  const customer = new Client();
  await customer.loginAs(user.email);
  for (const client of [customer, new Client()]) {
    const forged = await press(client, { email, reason, confirm: "on" });
    assert.notEqual(forged.status, 200);
    assert.ok(!/ok=signin/.test(forged.location), `no reset for an outsider, got ${forged.status} ${forged.location}`);
  }
  assert.equal(await prisma.auditLog.count({ where: { action: "email.sign_in_limit.reset", target: `mailbox:${email}` } }), 0, "nothing was reset so far");

  const reset = await press(admin, { email: email.toUpperCase(), reason, confirm: "on" });
  assert.equal(reset.status, 303);
  assert.match(reset.location, /\/admin\/email\?ok=signin-reset&n=3$/);
  const trail = await prisma.auditLog.findFirst({ where: { action: "email.sign_in_limit.reset", target: `mailbox:${email}` } });
  assert.equal(trail.actor, ACTOR);
  assert.deepEqual([trail.meta.cleared, trail.meta.reason], [3, reason]);
  assert.equal(await prisma.emailOutbox.count({ where: { toAddress: email, kind: "sign_in", status: "sent" } }), 3, "the record of the three mails stays");
  const notice = (await (await admin.get(reset.location)).text()).replaceAll("<!-- -->", "");
  expectHtml(notice, /The sign-in limit of that address is reset: 3 sign-in mails of the last 24 hours no longer count\. Its owner can ask for a new link now\./);

  // The owner asks again and gets a link at once.
  const again = Date.now();
  assert.match((await requestSignInLink(new Client(), email)).location || "", /\/login\?sent=1$/);
  await waitForMail({ to: email, subject: "sign-in link", since: again });

  // An address that got no sign-in mail: nothing counted, and the reset is on record all the same.
  const quiet = uniqueEmail("quiet");
  assert.match((await press(admin, { email: quiet, reason, confirm: "on" })).location, /\/admin\/email\?ok=signin-reset-none&n=0$/);
  const quietTrail = await prisma.auditLog.findFirst({ where: { action: "email.sign_in_limit.reset", target: `mailbox:${quiet}` } });
  assert.equal(quietTrail.meta.cleared, 0);
});

test("an operator can mail a test to their own address", async () => {
  const since = Date.now() - 1000;
  const result = await admin.submitActionForm("/admin/email", "Send me a test mail");
  assert.equal(result.status, 303);
  assert.match(result.location, /ok=test-sent$/);
  const message = await waitForMail({ to: TEST.adminEmail, subject: "Test mail from hackmywebsite.ai", since });
  assert.match(message.text, /the mail provider and the sending domain are set up correctly/);
  assert.ok(await prisma.auditLog.findFirst({ where: { action: "email.test", actor: ACTOR, createdAt: { gt: new Date(since) } } }));
  await expectNoMail({ to: uniqueEmail("nobody"), since, waitMs: 100 });
});
