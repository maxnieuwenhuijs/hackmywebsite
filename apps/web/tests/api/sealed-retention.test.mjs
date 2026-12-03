// The retention job (scheduler name "retention"): what is deleted, and what never is.
// Old delivery codes and their access events go after 90 days, and old notification
// links are cleaned (mail bodies are the mail job's business). A report is never
// deleted: files without a row and rows without a file are reported for a person to look at.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import { bundleFile, customerWithReport, sha256Hex, unlock, visitor } from "../support/sealed.mjs";

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days) => new Date(Date.now() - days * DAY);
const leftovers = [];

before(async () => {
  await waitForApp();
});

after(async () => {
  for (const file of leftovers) await fs.unlink(file).catch(() => undefined);
  await disconnect();
});

/** Run the job; when another run of it is in flight (409), wait for that one and run again. */
async function retention() {
  for (let attempt = 0; attempt < 10; attempt++) {
    const answer = await runJob("retention");
    if (answer.status !== 409) return answer;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("The retention job stayed busy");
}

async function extraCode(report, data) {
  const token = randomBytes(32).toString("base64url");
  const row = await prisma.deliveryCode.create({
    data: { bundleId: report.bundle.id, userId: report.user.id, codeHmac: sha256Hex(randomUUID()), tokenHash: sha256Hex(token), expiresAt: daysAgo(-2), ...data },
  });
  await prisma.deliveryEvent.createMany({ data: [{ deliveryId: row.id, kind: "unlock" }, { deliveryId: row.id, kind: "wrong_code" }] });
  return row;
}

test("the job runs through the scheduler and reports what it did", async () => {
  const answer = await retention();
  assert.equal(answer.status, 200);
  assert.equal(answer.body.job, "retention");
  assert.equal(answer.body.ran, true);
  // purgedRequestLogs: the request logs of runs, whose full file goes after 90 days (S2, src/lib/request-log.ts).
  assert.deepEqual(Object.keys(answer.body.result).sort(), ["fixedNotifications", "missingFiles", "orphanFiles", "purgedCodes", "purgedRequestLogs"]);
  assert.equal((await fetch(`${TEST.appUrl}/api/internal/jobs/retention`, { method: "POST" })).status, 401, "not without the cron secret");
});

test("codes that expired or were locked more than 90 days ago are purged with their events, nothing newer is", async () => {
  const report = await customerWithReport();
  const expiredLongAgo = await extraCode(report, { expiresAt: daysAgo(100), createdAt: daysAgo(102) });
  const lockedLongAgo = await extraCode(report, { expiresAt: daysAgo(93), lockedAt: daysAgo(95), createdAt: daysAgo(96) });
  const expiredRecently = await extraCode(report, { expiresAt: daysAgo(10), createdAt: daysAgo(12) });
  const lockedRecently = await extraCode(report, { expiresAt: daysAgo(60), lockedAt: daysAgo(61), createdAt: daysAgo(62) });
  const justInside = await extraCode(report, { expiresAt: daysAgo(89), createdAt: daysAgo(91) });

  const answer = await retention();
  assert.equal(answer.status, 200);
  assert.ok(answer.body.result.purgedCodes >= 2);

  const left = (await prisma.deliveryCode.findMany({ where: { bundleId: report.bundle.id }, select: { id: true } })).map((row) => row.id).sort();
  assert.deepEqual(left, [report.delivery.id, expiredRecently.id, lockedRecently.id, justInside.id].sort());
  assert.equal(await prisma.deliveryEvent.count({ where: { deliveryId: { in: [expiredLongAgo.id, lockedLongAgo.id] } } }), 0, "their access events are gone too");
  assert.equal(await prisma.deliveryEvent.count({ where: { deliveryId: expiredRecently.id } }), 2, "events of a newer code stay");

  // The report itself is untouched and still opens with its working code.
  assert.ok(await prisma.reportBundle.findUnique({ where: { id: report.bundle.id } }));
  assert.equal(sha256Hex(await fs.readFile(bundleFile(report.bundle))), report.bundle.sha256);
  assert.equal((await unlock(visitor(), report.token, report.code)).status, 200);
});

test("a bundle file without a row is reported and left alone", async () => {
  const report = await customerWithReport();
  // Sorts in front of every real bundle, so it is inside the sample the job returns.
  const orphan = path.join(TEST.reportStorageDir, `report_00000000-orphan-${randomBytes(6).toString("hex")}.bin`);
  const young = path.join(TEST.reportStorageDir, `report_00000000-upload-in-flight-${randomBytes(6).toString("hex")}.bin`);
  leftovers.push(orphan, young);
  await fs.writeFile(orphan, randomBytes(64));
  await fs.utimes(orphan, daysAgo(1), daysAgo(1));
  await fs.writeFile(young, randomBytes(64));

  const answer = await retention();
  assert.equal(answer.status, 200);
  const { orphanFiles } = answer.body.result;
  assert.ok(orphanFiles.count >= 1);
  assert.ok(orphanFiles.sample.includes(path.basename(orphan)), `the orphan is named: ${orphanFiles.sample.join(", ")}`);
  assert.ok(!orphanFiles.sample.includes(path.basename(young)), "a file written in the last hour may be an upload in flight");
  assert.ok(!orphanFiles.sample.includes(path.basename(bundleFile(report.bundle))), "a file with a row is not an orphan");
  assert.ok((await fs.stat(orphan)).isFile(), "the orphan file was not deleted");
  assert.ok((await fs.stat(bundleFile(report.bundle))).isFile());

  const audit = await prisma.auditLog.findFirst({ where: { action: "retention.report" }, orderBy: { createdAt: "desc" } });
  assert.ok(audit, "staff can see the finding in the audit log");
  assert.equal(audit.actor, "system");
  assert.ok(audit.meta.orphanFiles >= 1);
});

test("a bundle row whose file is gone is reported and kept", async () => {
  const report = await customerWithReport();
  const file = bundleFile(report.bundle);
  const original = await fs.readFile(file);
  await fs.unlink(file);
  try {
    const answer = await retention();
    assert.equal(answer.status, 200);
    assert.ok(answer.body.result.missingFiles.count >= 1);
    const audit = await prisma.auditLog.findFirst({ where: { action: "retention.report" }, orderBy: { createdAt: "desc" } });
    assert.ok(audit.meta.missingFiles >= 1);
    assert.ok(await prisma.reportBundle.findUnique({ where: { id: report.bundle.id } }), "the row is not deleted");
  } finally {
    await fs.writeFile(file, original);
  }
});

test("a notification from before the change stops holding the delivery link", async () => {
  const report = await customerWithReport();
  const old = await prisma.notification.create({
    data: {
      userId: report.user.id,
      kind: "report_ready",
      title: `Sealed report ready for ${report.domain.hostname}`,
      body: `Run ${report.run.id} is sealed. Use the 48-hour code sent by email, then decrypt with your report passphrase.`,
      href: `/delivery/${report.token}`,
    },
  });
  const unrelated = await prisma.notification.create({
    data: { userId: report.user.id, kind: "report_ready", title: "Odd one", body: "No run id in this text.", href: "/delivery/another-old-token" },
  });
  const answer = await retention();
  assert.equal(answer.status, 200);
  assert.ok(answer.body.result.fixedNotifications >= 2);
  assert.equal((await prisma.notification.findUnique({ where: { id: old.id } })).href, `/assessments/${report.run.id}`);
  assert.equal((await prisma.notification.findUnique({ where: { id: unrelated.id } })).href, "/assessments");
  assert.equal(await prisma.notification.count({ where: { href: { startsWith: "/delivery/" } } }), 0, "no delivery link is left in any notification");
});

test("running the job twice at the same moment is harmless", async () => {
  const report = await customerWithReport();
  await extraCode(report, { expiresAt: daysAgo(120), createdAt: daysAgo(122) });
  const answers = await Promise.all([runJob("retention"), runJob("retention")]);
  for (const answer of answers) assert.ok([200, 409].includes(answer.status), `status ${answer.status}`);
  assert.ok(answers.some((answer) => answer.status === 200));
  assert.equal(await prisma.deliveryCode.count({ where: { bundleId: report.bundle.id } }), 1);
});
