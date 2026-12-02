// A report is released only for a run that ended COMPLETE or PARTIAL (Q&A R28, S26).
// Whatever the scanner uploaded before a run failed, was cancelled, ended inconclusive
// or was stopped by staff with the charge waived is not a report: it cannot be
// unlocked, no code is issued for it by the owner or by staff, the delivery page does
// not offer it and the run page says that the run has no report.
//
// The runs here are fixtures: a finished run with a bundle and a working code, whose
// ending is then changed in the database, exactly the state a lingering bundle leaves.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { expectNoMail } from "../support/mail.mjs";
import { bundleFile, captureForm, customerWithReport, postForm, unlock, visitor } from "../support/sealed.mjs";

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

const reissueForm = (form) => form.includes('name="runId"') && form.includes("Email me a new code");
/** Server-rendered text as a person reads it: without the comment markers React puts between pieces of text. */
const visible = (html) => html.replaceAll("<!-- -->", "");

const ENDINGS = [
  { name: "failed", words: "as failed", data: { status: "FAILED", chargedCents: 0, error: "The scanner stopped answering." } },
  { name: "inconclusive", words: "as inconclusive", data: { status: "INCONCLUSIVE", chargedCents: 0 } },
  {
    name: "cancelled by the customer",
    words: "as cancelled",
    data: { status: "CANCELLED", chargedCents: 1200, stopRequestedAt: new Date(), stopReason: "[cancel] Cancelled by the customer", stopActor: "customer:fixture@e2e.test" },
  },
  {
    name: "stopped by staff with the charge waived",
    words: "as cancelled",
    data: {
      status: "CANCELLED",
      chargedCents: 0,
      stopRequestedAt: new Date(),
      stopReason: "[kill:waived] Abuse ticket AB-FIXTURE: the authorization was not valid",
      stopActor: `admin:${TEST.adminEmail}`,
    },
  },
];

for (const ending of ENDINGS) {
  test(`a run that ended ${ending.name} hands out no report, whatever was uploaded before it ended`, async () => {
    const report = await customerWithReport();
    const owner = new Client();
    await owner.loginAs(report.user.email);
    const admin = new Client();
    await admin.loginAs(TEST.adminEmail);

    // Tabs that were opened while the run still counted as finished: their buttons are still there.
    const ownerTab = await captureForm(owner, `/assessments/${report.run.id}`, reissueForm);
    const staffTab = await captureForm(admin, `/admin/customers/${report.user.id}`, (form) => form.includes(`value="${report.run.id}"`) && form.includes('name="confirm"'));

    await prisma.run.update({ where: { id: report.run.id }, data: ending.data });

    // The unlock: not with the right code, not for the owner, and a wrong code is not even counted.
    for (const client of [visitor(), owner]) {
      const answer = await unlock(client, report.token, report.code);
      assert.equal(answer.status, 410);
      assert.equal(answer.body.error, "This report is not available");
      assert.equal(answer.body.ciphertext, undefined);
      assert.equal(answer.body.key, undefined);
    }
    assert.equal((await unlock(visitor(), report.token, "WRNG-CODE-0001")).status, 410);
    const code = await prisma.deliveryCode.findUnique({ where: { id: report.delivery.id } });
    assert.deepEqual({ downloads: code.downloads, attempts: code.attempts, locked: code.lockedAt }, { downloads: 0, attempts: 0, locked: null });

    // The delivery page: no form, and nothing a stranger with the link could learn from it.
    const deliveryPage = visible(await (await visitor().get(`/delivery/${report.token}`)).text());
    assert.match(deliveryPage, /This delivery link is not available\./);
    assert.match(deliveryPage, /This link does not lead to a report\./);
    assert.ok(!deliveryPage.includes("48-hour delivery code"), "no form to type a code into");
    assert.ok(!deliveryPage.includes(report.domain.hostname), "the tested site is not named");

    // The run page: one sentence that there is no report and why, no button, no link, no hash.
    const runPage = visible(await (await owner.get(`/assessments/${report.run.id}`)).text());
    assert.match(runPage, /data-final-report-card="no-report"/);
    assert.ok(
      runPage.includes(
        "This run ended without a report. A report is released only for a run that ends with a complete or partial result, so there is nothing to open and no code to request.",
      ),
      `the card says that the run (${ending.words}) has no report and why nothing can be opened`,
    );
    assert.ok(!runPage.includes("Email me a new code"));
    assert.ok(!runPage.includes("Open sealed report"));
    assert.ok(!runPage.includes(report.bundle.sha256), "not even the hash of what was uploaded");

    // A new code: refused for the owner and for staff, also from a tab that still shows the button.
    const since = Date.now();
    const ownerAnswer = await postForm(owner, ownerTab);
    assert.equal(ownerAnswer.status, 303);
    assert.match(ownerAnswer.location, new RegExp(`/assessments/${report.run.id}\\?error=report$`));
    const staffAnswer = await postForm(admin, staffTab, { confirm: true });
    assert.equal(staffAnswer.status, 303);
    assert.match(staffAnswer.location, /error=reissue-missing/);
    assert.equal(await prisma.deliveryCode.count({ where: { bundleId: report.bundle.id } }), 1, "no new code was made");
    assert.equal(await prisma.auditLog.count({ where: { target: `run:${report.run.id}`, action: { in: ["delivery.reissue", "delivery.reissue.staff"] } } }), 0);
    await expectNoMail({ to: report.user.email, subject: "delivery code", since });
  });
}

test("a run that ended partial keeps its report", async () => {
  const report = await customerWithReport();
  await prisma.run.update({ where: { id: report.run.id }, data: { status: "PARTIAL" } });
  const answer = await unlock(visitor(), report.token, report.code);
  assert.equal(answer.status, 200);
  assert.equal(answer.body.sha256, report.bundle.sha256);
  const owner = new Client();
  await owner.loginAs(report.user.email);
  const runPage = visible(await (await owner.get(`/assessments/${report.run.id}`)).text());
  assert.match(runPage, /data-final-report-card="active"/);
  assert.ok(runPage.includes("Email me a new code"));
});

test("cancelling a run that already has an uploaded report withdraws it for good: codes, record and file, with an audit row", async () => {
  // A run that is still waiting although a bundle was uploaded for it. Cancelling it is a
  // real call of withdrawReportForRun(), made by the run lifecycle when a run ends without a report.
  const report = await customerWithReport();
  await prisma.run.update({ where: { id: report.run.id }, data: { status: "PENDING_VERIFICATION", finishedAt: null, chargedCents: 0 } });
  await prisma.deliveryEvent.create({ data: { deliveryId: report.delivery.id, kind: "unlock" } });
  const file = bundleFile(report.bundle);
  assert.ok((await fs.stat(file)).isFile());
  const owner = new Client();
  await owner.loginAs(report.user.email);

  // While the run is open nothing can be fetched either, and the card does not offer the upload.
  assert.equal((await unlock(visitor(), report.token, report.code)).status, 410);
  const before = visible(await (await owner.get(`/assessments/${report.run.id}`)).text());
  assert.match(before, /data-final-report-card="open"/);
  assert.ok(!before.includes("Email me a new code") && !before.includes(report.bundle.sha256));

  const since = Date.now();
  const cancelled = await owner.submitActionForm(`/assessments/${report.run.id}`, (form) => form.includes("Cancel assessment") && form.includes('name="confirm"'), { confirm: true });
  assert.equal(cancelled.status, 303);
  assert.equal((await prisma.run.findUnique({ where: { id: report.run.id } })).status, "CANCELLED");

  // Everything that made up the report is gone.
  assert.equal(await prisma.reportBundle.count({ where: { runId: report.run.id } }), 0, "the bundle record");
  assert.equal(await prisma.deliveryCode.count({ where: { userId: report.user.id } }), 0, "its delivery codes");
  assert.equal(await prisma.deliveryEvent.count({ where: { deliveryId: report.delivery.id } }), 0, "and their access events");
  await assert.rejects(fs.stat(file), /ENOENT/, "the stored file");

  // And it is on record why, in the same breath.
  const rows = await prisma.auditLog.findMany({ where: { action: "report.withdraw", target: `run:${report.run.id}` } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actor, `customer:${report.user.email}`);
  assert.equal(rows[0].userId, report.user.id);
  assert.match(rows[0].meta.reason, /CANCELLED/);
  assert.deepEqual(
    { runStatus: rows[0].meta.runStatus, bundleId: rows[0].meta.bundleId, sha256: rows[0].meta.sha256, bytes: rows[0].meta.bytes, deliveryCodes: rows[0].meta.deliveryCodes },
    { runStatus: "CANCELLED", bundleId: report.bundle.id, sha256: report.bundle.sha256, bytes: report.bundle.bytes, deliveryCodes: 1 },
  );

  // The old link leads nowhere, and the run page says that the run has no report.
  assert.equal((await unlock(visitor(), report.token, report.code)).status, 404);
  const deliveryPage = visible(await (await visitor().get(`/delivery/${report.token}`)).text());
  assert.match(deliveryPage, /This link does not lead to a report\./);
  const runPage = visible(await (await owner.get(`/assessments/${report.run.id}`)).text());
  assert.match(runPage, /data-final-report-card="no-report"/);
  assert.ok(runPage.includes("This run ended without a report. A report is released only for a run that ends with a complete or partial result"));
  await expectNoMail({ to: report.user.email, subject: "delivery code", since });
});

test("ending a run that has no uploaded report withdraws nothing and writes no withdrawal row", async () => {
  const report = await customerWithReport();
  const bare = await prisma.run.create({
    data: {
      userId: report.user.id,
      domainId: report.domain.id,
      url: `https://${report.domain.hostname}/`,
      host: report.domain.hostname,
      tier: "RECON",
      mode: "RECON",
      engine: "SWARM",
      status: "PENDING_VERIFICATION",
      customerBudgetCents: 5000,
      internalCapCents: 400,
    },
  });
  const owner = new Client();
  await owner.loginAs(report.user.email);
  const cancelled = await owner.submitActionForm(`/assessments/${bare.id}`, (form) => form.includes("Cancel assessment") && form.includes('name="confirm"'), { confirm: true });
  assert.equal(cancelled.status, 303);
  assert.equal((await prisma.run.findUnique({ where: { id: bare.id } })).status, "CANCELLED");
  assert.equal(await prisma.auditLog.count({ where: { action: "report.withdraw", target: `run:${bare.id}` } }), 0);
  // The customer's other report is not touched by it.
  assert.equal((await unlock(visitor(), report.token, report.code)).status, 200);
});

test("after staff withdrew the report of a finished run, the run page says so and nothing can be opened", async (t) => {
  // The staff action is built on the abuse ticket (Q&A S26) and calls withdrawReportForRun(),
  // which the test above exercises for real. Here the state it leaves behind for a COMPLETE
  // run is arranged directly (no codes, no bundle row, no file, one report.withdraw row),
  // to check what the customer then sees.
  const report = await customerWithReport();
  const file = bundleFile(report.bundle);
  await prisma.$transaction([
    prisma.deliveryCode.deleteMany({ where: { bundleId: report.bundle.id } }),
    prisma.reportBundle.delete({ where: { id: report.bundle.id } }),
    prisma.auditLog.create({
      data: {
        actor: `admin:${TEST.adminEmail}`,
        action: "report.withdraw",
        target: `run:${report.run.id}`,
        userId: report.user.id,
        meta: { reason: "Fixture: the authorization proved invalid", runStatus: "COMPLETE", bundleId: report.bundle.id },
      },
    }),
  ]);
  await fs.unlink(file);
  t.diagnostic("arranged as withdrawReportForRun leaves a run: no codes, no bundle row, no file, one report.withdraw row");

  const gone = await unlock(visitor(), report.token, report.code);
  assert.equal(gone.status, 404, "the link no longer exists");
  const deliveryPage = visible(await (await visitor().get(`/delivery/${report.token}`)).text());
  assert.match(deliveryPage, /This link does not lead to a report\./);
  assert.ok(!deliveryPage.includes(report.domain.hostname));

  const owner = new Client();
  await owner.loginAs(report.user.email);
  const runPage = visible(await (await owner.get(`/assessments/${report.run.id}`)).text());
  assert.match(runPage, /data-final-report-card="withdrawn"/);
  assert.match(runPage, /The report of this run was withdrawn on \d{1,2} \w+ \d{4}, \d{2}:\d{2} UTC\./);
  assert.ok(runPage.includes("The sealed file and its delivery codes are deleted, so it can no longer be opened."));
  assert.ok(!runPage.includes("Email me a new code"));
  assert.ok(!runPage.includes("Fixture: the authorization proved invalid"), "the staff reason is not shown to the customer");
});
