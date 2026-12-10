// The outbox as a background service: the mail job, the flush route, mails queued by
// older code, crash recovery, expiry and clean-up.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { unique, uniqueEmail } from "../support/factories.mjs";
import { waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import { expectNoMail, flushOutbox, inbox, waitForMail } from "../support/mail.mjs";
import { queueEmail } from "../support/mail-area.mjs";

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SCRUBBED = "[removed after sending]";

/** A row exactly as code written before queueEmail() inserts it: body rendered by the caller, no expiry, no key. */
function legacyRow(overrides = {}) {
  return prisma.emailOutbox.create({
    data: {
      kind: "legacy_test",
      toAddress: uniqueEmail("legacy"),
      subject: `Legacy ${unique("subject")}`,
      html: "<p>Your verification code is <strong>135790</strong>.</p>",
      text: "Your verification code is 135790.",
      ...overrides,
    },
  });
}

test("the mail job answers with what it did", async () => {
  const result = await runJob("email");
  assert.equal(result.status, 200);
  assert.equal(result.body.ran, true);
  for (const key of ["recovered", "expired", "due", "sent", "failed", "scrubbed", "tokensPurged", "codesPurged", "sessionsPurged", "purged"]) {
    assert.equal(typeof result.body.result[key], "number", `result.${key}`);
  }
});

test("the flush route needs the cron secret and only answers POST", async () => {
  const url = `${TEST.appUrl}/api/internal/email/flush`;
  assert.equal((await fetch(url, { method: "POST" })).status, 401);
  assert.equal((await fetch(url, { method: "POST", headers: { "x-cron-secret": "wrong-secret-wrong-secret" } })).status, 401);
  assert.equal((await fetch(url, { method: "POST", headers: { "x-cron-secret": `${TEST.cronSecret}x` } })).status, 401);
  assert.equal((await fetch(url)).status, 405);
  const ok = await flushOutbox();
  assert.equal(ok.status, 200);
  for (const key of ["pending", "sent", "failed"]) assert.equal(typeof ok.body[key], "number");
});

test("a mail queued by older code is still delivered, and its body is removed afterwards", async () => {
  const row = await legacyRow();
  const since = Date.now() - 1000;
  await flushOutbox();
  const message = await waitForMail({ to: row.toAddress, since });
  assert.equal(message.subject, row.subject);
  assert.match(message.text, /135790/);
  const after = await prisma.emailOutbox.findUnique({ where: { id: row.id } });
  assert.equal(after.status, "sent");
  assert.equal(after.html, "");
  assert.equal(after.text, SCRUBBED);
});

test("a work-email code queued by older code is not delivered after its 15 minutes", async () => {
  const row = await legacyRow({ kind: "domain_verification", createdAt: new Date(Date.now() - 16 * MINUTE) });
  const since = Date.now() - 1000;
  await flushOutbox();
  await expectNoMail({ to: row.toAddress, since, waitMs: 600 });
  let after = await prisma.emailOutbox.findUnique({ where: { id: row.id } });
  assert.equal(after.status, "expired");
  assert.equal(after.html, "");

  // The job expires such rows without anyone trying to send them.
  const second = await legacyRow({ kind: "domain_verification", createdAt: new Date(Date.now() - 20 * MINUTE), nextAttemptAt: new Date(Date.now() + 30 * MINUTE), attempts: 1 });
  await runJob("email");
  after = await prisma.emailOutbox.findUnique({ where: { id: second.id } });
  assert.equal(after.status, "expired");
  assert.ok(!after.text.includes("135790"));
});

test("a mail that was being sent when the server died is sent by the next job run, once", async () => {
  const row = await legacyRow({ status: "sending", attempts: 1, lockedAt: new Date(Date.now() - 10 * MINUTE) });
  const fresh = await legacyRow({ status: "sending", attempts: 1, lockedAt: new Date() });
  const since = Date.now() - 1000;
  const result = await runJob("email");
  assert.equal(result.status, 200);
  await waitForMail({ to: row.toAddress, since });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await inbox({ to: row.toAddress, since })).length, 1);
  const after = await prisma.emailOutbox.findUnique({ where: { id: row.id } });
  assert.equal(after.status, "sent");
  assert.equal(after.attempts, 2);

  // A claim that is only seconds old belongs to someone who is still sending: hands off.
  assert.equal((await inbox({ to: fresh.toAddress, since })).length, 0);
  assert.equal((await prisma.emailOutbox.findUnique({ where: { id: fresh.id } })).status, "sending");
  await prisma.emailOutbox.delete({ where: { id: fresh.id } });
});

test("an interrupted sign-in mail is closed, never sent without its link", async () => {
  const to = uniqueEmail("legacy");
  const row = await prisma.emailOutbox.create({
    data: { kind: "sign_in", toAddress: to, subject: "Your sign-in link for hackmywebsite.ai", html: "", text: SCRUBBED, status: "sending", attempts: 1, lockedAt: new Date(Date.now() - 10 * MINUTE) },
  });
  const since = Date.now() - 1000;
  await runJob("email");
  await expectNoMail({ to, since, waitMs: 500 });
  const after = await prisma.emailOutbox.findUnique({ where: { id: row.id } });
  assert.equal(after.status, "failed");
  assert.match(after.error, /Interrupted/);
});

test("a mail whose body is gone is closed instead of being sent empty", async () => {
  const row = await legacyRow({ html: "", text: SCRUBBED });
  const since = Date.now() - 1000;
  await flushOutbox();
  await expectNoMail({ to: row.toAddress, since, waitMs: 500 });
  const after = await prisma.emailOutbox.findUnique({ where: { id: row.id } });
  assert.equal(after.status, "failed");
  assert.match(after.error, /no longer stored/);
});

test("mails that were never tried go out before retries, oldest first", async () => {
  const stamp = unique("order");
  const base = Date.now() - 5000;
  const rows = [];
  for (let index = 0; index < 3; index++) {
    rows.push(await legacyRow({ subject: `Order ${stamp} ${index}`, createdAt: new Date(base + index * 1000) }));
  }
  const retry = await legacyRow({ subject: `Order ${stamp} retry`, createdAt: new Date(base - 60_000), attempts: 1, nextAttemptAt: new Date(Date.now() - 1000) });
  const since = Date.now() - 1000;
  await flushOutbox();
  await waitForMail({ to: retry.toAddress, since });
  const messages = (await inbox({ subject: `Order ${stamp}`, since })).sort((a, b) => a.at - b.at);
  assert.deepEqual(
    messages.map((message) => message.subject),
    [`Order ${stamp} 0`, `Order ${stamp} 1`, `Order ${stamp} 2`, `Order ${stamp} retry`],
  );
});

test("a mail that used up its attempts is marked failed by the job", async () => {
  const row = await legacyRow({ attempts: 5, error: "application_error 500: outage" });
  const since = Date.now() - 1000;
  await runJob("email");
  await expectNoMail({ to: row.toAddress, since, waitMs: 400 });
  assert.equal((await prisma.emailOutbox.findUnique({ where: { id: row.id } })).status, "failed");
});

test("the job removes sign-in tokens past their time, bodies that should not be at rest, and old log rows", async () => {
  const identifier = uniqueEmail("legacy");
  const expiredToken = randomBytes(32).toString("hex");
  const liveToken = randomBytes(32).toString("hex");
  await prisma.verificationToken.create({ data: { identifier, token: expiredToken, expires: new Date(Date.now() - MINUTE) } });
  await prisma.verificationToken.create({ data: { identifier, token: liveToken, expires: new Date(Date.now() + 20 * MINUTE) } });

  const sentWithBody = await legacyRow({ status: "sent", attempts: 1, sentAt: new Date(), providerId: "legacy-id" });
  const failedRecent = await legacyRow({ status: "failed", attempts: 5 });
  const failedOld = await legacyRow({ status: "failed", attempts: 5, createdAt: new Date(Date.now() - 8 * DAY) });
  const ancient = await legacyRow({ status: "sent", attempts: 1, html: "", text: SCRUBBED, createdAt: new Date(Date.now() - 200 * DAY) });
  const ancientPending = await legacyRow({ status: "pending", attempts: 1, nextAttemptAt: new Date(Date.now() + 60 * MINUTE), createdAt: new Date(Date.now() - 200 * DAY) });

  const result = await runJob("email");
  assert.equal(result.status, 200);

  assert.equal(await prisma.verificationToken.count({ where: { token: expiredToken } }), 0, "expired token purged");
  assert.equal(await prisma.verificationToken.count({ where: { token: liveToken } }), 1, "a live token is kept");
  await prisma.verificationToken.deleteMany({ where: { identifier } });

  assert.equal((await prisma.emailOutbox.findUnique({ where: { id: sentWithBody.id } })).html, "", "a sent mail keeps no body");
  assert.notEqual((await prisma.emailOutbox.findUnique({ where: { id: failedRecent.id } })).html, "", "a recently failed mail keeps its body for a retry");
  assert.equal((await prisma.emailOutbox.findUnique({ where: { id: failedOld.id } })).html, "", "after a week it does not");
  assert.equal(await prisma.emailOutbox.findUnique({ where: { id: ancient.id } }), null, "log rows older than the retention period are removed");
  assert.ok(await prisma.emailOutbox.findUnique({ where: { id: ancientPending.id } }), "a mail that is still waiting is never purged");
  await prisma.emailOutbox.delete({ where: { id: ancientPending.id } });
});

test("two job runs at the same moment do not send a mail twice", async () => {
  const stamp = unique("twin");
  const since = Date.now() - 1000;
  const queued = [];
  for (let index = 0; index < 6; index++) {
    queued.push(await queueEmail({ kind: "contract_test", to: `${stamp}-${index}@e2e.test`, subject: `Twin ${stamp}`, title: "Twin", paragraphs: ["x"], sendNow: false }));
  }
  // The scheduler refuses to overlap one job with itself; the flush route does not, so mix both.
  const runs = await Promise.all([runJob("email"), flushOutbox(), flushOutbox(), runJob("email")]);
  assert.ok(runs.every((run) => [200, 409].includes(run.status)), `statuses: ${runs.map((run) => run.status).join(",")}`);
  await flushOutbox();
  await new Promise((resolve) => setTimeout(resolve, 500));
  const messages = await inbox({ subject: `Twin ${stamp}`, since });
  assert.equal(messages.length, queued.length);
  assert.equal(new Set(messages.map((message) => message.to[0])).size, queued.length);
});
