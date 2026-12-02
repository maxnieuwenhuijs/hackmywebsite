// The mail contract every other area builds on: queueEmail() and notify({ email: true }).
// The app is called through the test-stack-only contract route; the mail is read from the fake Resend inbox.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { createCustomer, unique, uniqueEmail } from "../support/factories.mjs";
import { waitForApp } from "../support/http.mjs";
import { expectNoMail, flushOutbox, inbox, linkFrom, waitForMail } from "../support/mail.mjs";
import { holdBack, inboxMatching, makeDue, notify, queueEmail } from "../support/mail-area.mjs";

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

const SCRUBBED = "[removed after sending]";

test("queueEmail sends a house-style mail at once and removes the body afterwards", async () => {
  const to = uniqueEmail("queue");
  const code = "K7QM-3XPD-9RTA";
  const since = Date.now();
  const result = await queueEmail({
    kind: "contract_test",
    to,
    subject: "Your code for site.example",
    title: "Open your <report>",
    paragraphs: ["First line with <b>markup</b> & an ampersand.", "Second line."],
    code: { label: "48-hour code", value: code },
    cta: { label: "Open the delivery page", href: "/delivery/abc?x=1&y=2" },
  });
  assert.equal(result.status, "sent");
  assert.ok(result.id);

  const message = await waitForMail({ to, since });
  assert.equal(message.subject, "Your code for site.example");
  assert.match(message.from, /hackmywebsite\.ai <no-reply@/);
  assert.ok(message.replyTo, "replies go to a mailbox someone reads");
  assert.ok(String(message.replyTo).includes("@"), "reply-to is an address");
  assert.ok(message.idempotencyKey, "the provider call carries an idempotency key");

  // Text part: the code comes first.
  assert.ok(message.text.startsWith(`48-hour code: ${code}`), `text starts with the code, got: ${message.text.slice(0, 60)}`);
  assert.ok(message.text.includes("Open your <report>"));
  assert.ok(message.text.includes(`Open the delivery page: ${TEST.appUrl}/delivery/abc?x=1&y=2`));
  assert.equal(linkFrom(message), `${TEST.appUrl}/delivery/abc?x=1&y=2`, "the first link in the mail is the call to action");

  // HTML part: everything the caller passed is escaped.
  assert.ok(message.html.includes("Open your &lt;report&gt;"));
  assert.ok(message.html.includes("First line with &lt;b&gt;markup&lt;/b&gt; &amp; an ampersand."));
  assert.ok(!message.html.includes("<b>markup</b>"));
  assert.ok(message.html.includes(`href="${TEST.appUrl}/delivery/abc?x=1&amp;y=2"`));
  assert.ok(message.html.includes(code));

  // Footer: support address and the public abuse contact, in both parts.
  for (const part of [message.text, message.html]) {
    assert.match(part, /hello@hackmywebsite\.ai/);
    assert.match(part, /abuse@/);
    assert.ok(part.includes(`${TEST.appUrl}/abuse`));
  }
  const emDash = String.fromCharCode(0x2014);
  assert.ok(!message.text.includes(emDash) && !message.html.includes(emDash), "no em dash in the mail");

  const row = await prisma.emailOutbox.findUnique({ where: { id: result.id } });
  assert.equal(row.status, "sent");
  assert.equal(row.providerId, message.id, "the provider's id is kept for bounce handling");
  assert.equal(row.attempts, 1);
  assert.ok(row.sentAt);
  assert.equal(row.html, "", "no body at rest after sending");
  assert.equal(row.text, SCRUBBED);
  assert.ok(!JSON.stringify(row).includes(code), "the code is nowhere in the stored row");
});

test("an absolute link is kept, a scripted link is dropped", async () => {
  const to = uniqueEmail("queue");
  const since = Date.now();
  await queueEmail({ kind: "contract_test", to, subject: "Absolute", title: "Absolute", paragraphs: ["x"], cta: { label: "Read", href: "https://docs.example.org/page?a=1" } });
  const first = await waitForMail({ to, subject: "Absolute", since });
  assert.equal(linkFrom(first), "https://docs.example.org/page?a=1");

  await queueEmail({ kind: "contract_test", to, subject: "Scripted", title: "Scripted", paragraphs: ["x"], cta: { label: "Read", href: "javascript:alert(1)" } });
  const second = await waitForMail({ to, subject: "Scripted", since });
  assert.ok(!second.html.includes("javascript:"));
  assert.ok(!second.text.includes("javascript:"));
});

test("sendNow false queues without sending until the outbox is flushed", async () => {
  const to = uniqueEmail("queue");
  const since = Date.now();
  const result = await queueEmail({ kind: "contract_test", to, subject: "Later", title: "Later", paragraphs: ["Queued."], sendNow: false });
  assert.equal(result.status, "pending");
  const row = await prisma.emailOutbox.findUnique({ where: { id: result.id } });
  assert.equal(row.status, "pending");
  assert.equal(row.attempts, 0, "queueEmail itself made no attempt");
  assert.equal(row.providerId, null);

  const flushed = await flushOutbox();
  assert.equal(flushed.status, 200);
  await waitForMail({ to, since });
  assert.equal((await prisma.emailOutbox.findUnique({ where: { id: result.id } })).status, "sent");
});

test("a mail is never sent after expiresAt", async () => {
  const to = uniqueEmail("queue");
  const since = Date.now();
  const result = await queueEmail({
    kind: "contract_test",
    to,
    subject: "Short lived",
    title: "Short lived",
    paragraphs: ["x"],
    code: { label: "Code", value: "482913" },
    expiresAt: new Date(Date.now() + 1200).toISOString(),
    sendNow: false,
  });
  // Nobody flushes it before its time is up; after that, the flush below finds it due and expired.
  await holdBack(result.id, 1300);
  await new Promise((resolve) => setTimeout(resolve, 1600));
  await flushOutbox();
  await expectNoMail({ to, since, waitMs: 600 });
  const row = await prisma.emailOutbox.findUnique({ where: { id: result.id } });
  assert.equal(row.status, "expired");
  assert.equal(row.html, "", "an expired code is not kept");
  assert.ok(!row.text.includes("482913"));
});

test("a newer mail with the same dedupeKey replaces an older unsent one", async () => {
  const to = uniqueEmail("queue");
  const dedupeKey = `contract:${unique("key")}`;
  const since = Date.now();
  const older = await queueEmail({ kind: "contract_test", to, subject: "Code", title: "Code", paragraphs: ["x"], code: { label: "Code", value: "111111" }, dedupeKey, sendNow: false });
  await holdBack(older.id, 60_000);
  const newer = await queueEmail({ kind: "contract_test", to, subject: "Code", title: "Code", paragraphs: ["x"], code: { label: "Code", value: "222222" }, dedupeKey, sendNow: false });
  await flushOutbox();
  await waitForMail({ to, since });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const messages = await inbox({ to, since });
  assert.equal(messages.length, 1, "only the newest mail leaves");
  assert.ok(messages[0].text.includes("222222"));

  const olderRow = await prisma.emailOutbox.findUnique({ where: { id: older.id } });
  assert.equal(olderRow.status, "superseded");
  assert.ok(!olderRow.text.includes("111111"), "the replaced code is removed");
  assert.equal((await prisma.emailOutbox.findUnique({ where: { id: newer.id } })).status, "sent");
});

test("a suppressed address gets no mail and nothing is stored for it", async () => {
  const to = uniqueEmail("queue");
  await prisma.emailSuppression.create({ data: { email: to, reason: "bounce", source: "test" } });
  const since = Date.now();
  const result = await queueEmail({ kind: "contract_test", to, subject: "Blocked", title: "Blocked", paragraphs: ["x"], code: { label: "Code", value: "909090" } });
  assert.equal(result.status, "suppressed");
  await expectNoMail({ to, since, waitMs: 600 });
  const row = await prisma.emailOutbox.findUnique({ where: { id: result.id } });
  assert.equal(row.status, "suppressed");
  assert.ok(!JSON.stringify(row).includes("909090"));
});

test("a recipient that is not one plain mailbox is refused", async () => {
  const stamp = unique("multi");
  const since = Date.now();
  for (const to of [`a-${stamp}@e2e.test, b-${stamp}@e2e.test`, `"x" <c-${stamp}@e2e.test>`, `d-${stamp}@e2e.test\nbcc: e-${stamp}@e2e.test`, "not-an-address"]) {
    const result = await queueEmail({ kind: "contract_test", to, subject: "Refused", title: "Refused", paragraphs: ["x"] });
    assert.equal(result.status, "suppressed", `refused: ${JSON.stringify(to)}`);
    assert.equal((await prisma.emailOutbox.findUnique({ where: { id: result.id } })).status, "failed");
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal((await inboxMatching(stamp, since)).length, 0, "nothing was sent to any of them");
});

test("a provider outage leaves the mail pending with backoff, and a later run delivers it once", async () => {
  const to = uniqueEmail("flaky-2");
  const since = Date.now();
  const result = await queueEmail({ kind: "contract_test", to, subject: "Retry me", title: "Retry me", paragraphs: ["x"] });
  assert.equal(result.status, "pending");
  let row = await prisma.emailOutbox.findUnique({ where: { id: result.id } });
  assert.equal(row.status, "pending");
  assert.equal(row.attempts, 1);
  assert.match(row.error, /application_error|500/);
  assert.ok(row.nextAttemptAt > new Date(), "the next attempt is scheduled in the future");
  assert.notEqual(row.html, "", "the body is kept while a retry is still coming");

  // Not due yet: a flush right away does not burn another attempt.
  await flushOutbox();
  row = await prisma.emailOutbox.findUnique({ where: { id: result.id } });
  assert.equal(row.attempts, 1);

  await makeDue({ id: result.id });
  await flushOutbox();
  row = await prisma.emailOutbox.findUnique({ where: { id: result.id } });
  assert.equal(row.attempts, 2, "second attempt failed as well");
  assert.equal(row.status, "pending");

  await makeDue({ id: result.id });
  await flushOutbox();
  await waitForMail({ to, since });
  row = await prisma.emailOutbox.findUnique({ where: { id: result.id } });
  assert.equal(row.status, "sent");
  assert.equal(row.attempts, 3);
  assert.equal(row.error, null);
  assert.equal((await inbox({ to, since })).length, 1, "delivered exactly once");
});

test("a mail the provider refuses outright fails at once, a lasting outage fails after five attempts", async () => {
  const refused = uniqueEmail("fail-422");
  const first = await queueEmail({ kind: "contract_test", to: refused, subject: "Refused", title: "Refused", paragraphs: ["x"] });
  assert.equal(first.status, "pending");
  let row = await prisma.emailOutbox.findUnique({ where: { id: first.id } });
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 1);
  assert.match(row.error, /validation_error/);

  const down = uniqueEmail("fail-500");
  const second = await queueEmail({ kind: "contract_test", to: down, subject: "Down", title: "Down", paragraphs: ["x"] });
  for (let round = 0; round < 6; round++) {
    await makeDue({ id: second.id });
    await flushOutbox();
  }
  row = await prisma.emailOutbox.findUnique({ where: { id: second.id } });
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 5, "never more than five attempts");
});

test("several flushes at the same time send every mail exactly once", async () => {
  const stamp = unique("burst");
  const since = Date.now();
  const recipients = Array.from({ length: 8 }, (_, index) => `${stamp}-${index}@e2e.test`);
  const queued = [];
  for (const to of recipients) queued.push(await queueEmail({ kind: "contract_test", to, subject: `Burst ${stamp}`, title: "Burst", paragraphs: ["x"], sendNow: false }));

  const flushes = await Promise.all(Array.from({ length: 5 }, () => flushOutbox()));
  assert.ok(flushes.every((flush) => flush.status === 200));
  await flushOutbox();
  await new Promise((resolve) => setTimeout(resolve, 600));

  const messages = await inbox({ subject: `Burst ${stamp}`, since });
  assert.equal(messages.length, recipients.length, "one mail per recipient, no duplicates");
  assert.equal(new Set(messages.map((message) => message.to[0])).size, recipients.length);
  assert.equal(new Set(messages.map((message) => message.idempotencyKey)).size, recipients.length);
  const rows = await prisma.emailOutbox.findMany({ where: { id: { in: queued.map((item) => item.id) } } });
  assert.ok(rows.every((row) => row.status === "sent" && row.attempts === 1), "each row was claimed by one sender");
});

test("notify with email: true also mails the account address", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("notify") });
  const since = Date.now();
  const created = await notify({
    userId: user.id,
    kind: "failed",
    title: "Run ended for shop.example",
    body: "The run ended before a report was sealed. The hold was released.",
    href: "/assessments/run_123",
    email: true,
  });
  assert.ok(created.id);

  const notification = await prisma.notification.findUnique({ where: { id: created.id } });
  assert.equal(notification.userId, user.id);
  assert.equal(notification.title, "Run ended for shop.example");
  assert.equal(notification.href, "/assessments/run_123");

  const message = await waitForMail({ to: user.email, since });
  assert.equal(message.subject, "Run ended for shop.example");
  assert.ok(message.text.includes("The run ended before a report was sealed. The hold was released."));
  assert.equal(linkFrom(message), `${TEST.appUrl}/assessments/run_123`);
  assert.ok(message.text.includes("Open the assessment:"));

  const row = await prisma.emailOutbox.findFirst({ where: { userId: user.id, kind: "failed" } });
  assert.ok(row, "the mail is in the outbox under the notification kind");
});

test("notify without email stays in the portal", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("notify") });
  const since = Date.now();
  await notify({ userId: user.id, kind: "queued", title: "Assessment queued", body: "In the queue.", href: "/assessments" });
  await expectNoMail({ to: user.email, since, waitMs: 900 });
  assert.equal(await prisma.notification.count({ where: { userId: user.id } }), 1);
  assert.equal(await prisma.emailOutbox.count({ where: { userId: user.id } }), 0);
});

test("a notification with a title or link too long for its column is stored, not thrown", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("notify") });
  const created = await notify({ userId: user.id, kind: "verification", title: `${"very-long-label.".repeat(20)}example verified`, href: `/domains?x=${"y".repeat(300)}` });
  const notification = await prisma.notification.findUnique({ where: { id: created.id } });
  assert.ok(notification.title.length <= 190);
  assert.equal(notification.href, null, "a link that cannot be stored whole is left out");
});

test("the contract route needs the cron secret and knows queueEmail and notify only", async () => {
  const url = `${TEST.appUrl}/api/internal/email/contract`;
  const unsigned = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(unsigned.status, 401);
  // The old emailShell wrapper is gone, and so is its entry here.
  for (const op of ["emailShell", "anything-else"]) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-cron-secret": TEST.cronSecret },
      body: JSON.stringify({ op, input: { title: "x", body: "y" } }),
    });
    assert.equal(response.status, 400, `op ${op} is refused`);
  }
  assert.equal((await fetch(url)).status, 405, "POST only");
});
