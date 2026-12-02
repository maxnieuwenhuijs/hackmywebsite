// What Resend tells us after a mail left: POST /api/webhooks/resend.
// A bounce or complaint suppresses the recipient and tells the customer in the portal.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { createCustomer, unique, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { expectNoMail, waitForMail } from "../support/mail.mjs";
import { bounceEvent, postResendWebhook, queueEmail, requestSignInLink, signWebhook } from "../support/mail-area.mjs";

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

/** Send one real mail through the app and return its outbox row with the provider's id. */
async function sentMail({ to = uniqueEmail("hook"), userId = null, kind = "contract_test" } = {}) {
  const since = Date.now();
  const queued = await queueEmail({ kind, to, userId, subject: `Hook ${unique("mail")}`, title: "Hook", paragraphs: ["x"] });
  assert.equal(queued.status, "sent");
  const message = await waitForMail({ to, since });
  const row = await prisma.emailOutbox.findUnique({ where: { id: queued.id } });
  assert.equal(row.providerId, message.id);
  return row;
}

test("a webhook without a valid signature changes nothing", async () => {
  const row = await sentMail();
  const event = bounceEvent({ emailId: row.providerId, to: row.toAddress });
  const payload = JSON.stringify(event);

  assert.equal((await postResendWebhook(event, { sign: false })).status, 401, "unsigned");
  assert.equal((await postResendWebhook(event, { signOptions: { secret: "whsec_c29tZW9uZS1lbHNlcy1zZWNyZXQtMDEyMzQ1Njc4OQ==" } })).status, 401, "signed with another secret");
  assert.equal((await postResendWebhook(event, { signOptions: { timestamp: Math.floor(Date.now() / 1000) - 600 } })).status, 401, "a replay from ten minutes ago");
  // A signature for one body does not cover another.
  const headers = signWebhook(payload);
  const altered = JSON.stringify(bounceEvent({ emailId: row.providerId, to: uniqueEmail("victim") }));
  const response = await fetch(`${TEST.appUrl}/api/webhooks/resend`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: altered });
  assert.equal(response.status, 401, "altered body");

  assert.equal((await prisma.emailOutbox.findUnique({ where: { id: row.id } })).status, "sent");
  assert.equal(await prisma.emailSuppression.count({ where: { email: row.toAddress } }), 0);
  assert.equal((await fetch(`${TEST.appUrl}/api/webhooks/resend`)).status, 405, "POST only");
});

test("events we do not act on, and mails that are not ours, are acknowledged and ignored", async () => {
  const row = await sentMail();
  const delivered = await postResendWebhook({ type: "email.delivered", created_at: new Date().toISOString(), data: { email_id: row.providerId, to: [row.toAddress] } });
  assert.equal(delivered.status, 200);
  assert.equal(delivered.body.handled, false);
  assert.equal((await prisma.emailOutbox.findUnique({ where: { id: row.id } })).status, "sent");

  const stranger = uniqueEmail("stranger");
  const unknown = await postResendWebhook(bounceEvent({ emailId: "00000000-0000-4000-8000-000000000000", to: stranger }));
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.handled, false);
  assert.equal(await prisma.emailSuppression.count({ where: { email: stranger } }), 0, "only a recipient of our own mail can be suppressed");

  const garbage = await postResendWebhook("this is not json");
  assert.equal(garbage.status, 400);
});

test("a hard bounce suppresses the mailbox, tells the customer and leaves an audit row", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("hook") });
  const mailbox = `security@${unique("bounce")}.e2e.test`;
  const row = await sentMail({ to: mailbox, userId: user.id, kind: "domain_verification" });
  const waiting = await queueEmail({ kind: "contract_test", to: mailbox, userId: user.id, subject: "Waiting", title: "Waiting", paragraphs: ["x"], sendNow: false });

  const result = await postResendWebhook(bounceEvent({ emailId: row.providerId, to: mailbox, message: "550 5.1.1 The email account does not exist" }));
  assert.equal(result.status, 200);
  assert.equal(result.body.handled, "bounced");
  assert.equal(result.body.suppressed, true);

  const after = await prisma.emailOutbox.findUnique({ where: { id: row.id } });
  assert.equal(after.status, "bounced");
  assert.match(after.error, /Bounced: 550 5\.1\.1/);
  const suppression = await prisma.emailSuppression.findUnique({ where: { email: mailbox } });
  assert.equal(suppression.reason, "bounce");
  assert.equal(suppression.source, "resend");
  assert.equal((await prisma.emailOutbox.findUnique({ where: { id: waiting.id } })).status, "suppressed", "mail that was still waiting for that mailbox is stopped");

  const notices = await prisma.notification.findMany({ where: { userId: user.id, kind: "email_delivery" } });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].title, `Mail to ${mailbox} bounced`);
  assert.match(notices[0].body, /Choose another mailbox or another way to verify/);
  assert.equal(notices[0].href, "/domains");
  const trail = await prisma.auditLog.findFirst({ where: { action: "email.bounce", target: `user:${user.id}` } });
  assert.ok(trail, "audit row written");
  assert.equal(trail.actor, "system");
  assert.ok(!JSON.stringify(trail.meta).includes(mailbox), "the audit row names the mailbox only in masked form");

  // Resend delivers the same event again: nothing doubles.
  const again = await postResendWebhook(bounceEvent({ emailId: row.providerId, to: mailbox }));
  assert.equal(again.status, 200);
  assert.equal(await prisma.notification.count({ where: { userId: user.id, kind: "email_delivery" } }), 1);
  assert.equal(await prisma.auditLog.count({ where: { action: "email.bounce", target: `user:${user.id}` } }), 1);

  // From now on we do not mail that address.
  const since = Date.now();
  const next = await queueEmail({ kind: "contract_test", to: mailbox, userId: user.id, subject: "After the bounce", title: "x", paragraphs: ["x"] });
  assert.equal(next.status, "suppressed");
  await expectNoMail({ to: mailbox, since, waitMs: 500 });
});

test("a temporary bounce is recorded but does not block the mailbox", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("hook") });
  const mailbox = `admin@${unique("soft")}.e2e.test`;
  const row = await sentMail({ to: mailbox, userId: user.id });
  const result = await postResendWebhook(bounceEvent({ emailId: row.providerId, to: mailbox, bounceType: "Transient", message: "Mailbox full" }));
  assert.equal(result.status, 200);
  assert.equal(result.body.suppressed, false);
  assert.equal((await prisma.emailOutbox.findUnique({ where: { id: row.id } })).status, "bounced");
  assert.equal(await prisma.emailSuppression.count({ where: { email: mailbox } }), 0);
  const notice = await prisma.notification.findFirst({ where: { userId: user.id, kind: "email_delivery" } });
  assert.equal(notice.title, `Mail to ${mailbox} was not delivered`);
  const since = Date.now();
  assert.equal((await queueEmail({ kind: "contract_test", to: mailbox, subject: "Again", title: "x", paragraphs: ["x"] })).status, "sent");
  await waitForMail({ to: mailbox, since });
});

test("a spam complaint suppresses the address, and outranks an earlier bounce", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("hook") });
  const mailbox = `postmaster@${unique("spam")}.e2e.test`;
  const first = await sentMail({ to: mailbox, userId: user.id });
  const second = await sentMail({ to: mailbox, userId: user.id });
  await postResendWebhook(bounceEvent({ emailId: first.providerId, to: mailbox }));
  assert.equal((await prisma.emailSuppression.findUnique({ where: { email: mailbox } })).reason, "bounce");

  const result = await postResendWebhook(bounceEvent({ emailId: second.providerId, to: mailbox, type: "email.complained" }));
  assert.equal(result.status, 200);
  assert.equal(result.body.handled, "complained");
  assert.equal((await prisma.emailSuppression.findUnique({ where: { email: mailbox } })).reason, "complaint");
  assert.equal((await prisma.emailOutbox.findUnique({ where: { id: second.id } })).status, "complained");
  const notice = await prisma.notification.findFirst({ where: { userId: user.id, kind: "email_delivery" }, orderBy: { createdAt: "desc" } });
  assert.equal(notice.title, `${mailbox} reported our mail as unwanted`);
  assert.ok(await prisma.auditLog.findFirst({ where: { action: "email.complaint", target: `user:${user.id}` } }));
});

test("when a customer's own address bounces, sign-in says so instead of promising a mail", async () => {
  const email = uniqueEmail("hook");
  const { user } = await createCustomer({ email });
  const since = Date.now();
  await requestSignInLink(new Client(), email);
  const message = await waitForMail({ to: email, since });
  const row = await prisma.emailOutbox.findFirst({ where: { toAddress: email, kind: "sign_in" } });
  assert.equal(row.providerId, message.id);

  const result = await postResendWebhook(bounceEvent({ emailId: row.providerId, to: email }));
  assert.equal(result.body.handled, "bounced");
  const notice = await prisma.notification.findFirst({ where: { userId: user.id, kind: "email_delivery" } });
  assert.equal(notice.title, "Mail to your address bounced");
  assert.equal(notice.href, "/notifications");

  const client = new Client();
  const answer = await requestSignInLink(client, email);
  assert.match(answer.location, /\/login\?error=undeliverable$/);
});
