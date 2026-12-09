// The expert review of a Deep test (phase 3 of the fixed packages, src/lib/deep-review.ts).
//
// The report of a Deep test does not reach the customer until a member of staff with the Ops or Admin role has
// reviewed its findings and released it ("run.review" in src/lib/staff-roles.ts). While the review is open the
// customer reads that an expert from our team reviews the findings and that a message follows on
// release, without a promised duration; no delivery code exists and none can be asked for, by the customer or by
// staff. The staff on the Ops and Admin lists get a mail, and the waiting reviews are on the console overview and in
// the list of runs. Releasing needs a note and a tick, is audited once, and sends the code and a release mail with
// "Plan a call about this report", a mail link to the support address whose subject names the host. The run page
// shows the same link. Nobody releases the review of a test on their own account, and a report withdrawn while its
// review waits leaves nothing to release. A Quick scan or a Pentest is delivered at once, as before. A free retest of
// a Deep test that was queued before that offer ended on 9 December 2026 (src/lib/retests.ts) is reviewed too.

import { promises as fs } from "node:fs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { opsClient, supportClient } from "../support/admin.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { addBalance, createSealedReport, unique } from "../support/factories.mjs";
import { waitForApp } from "../support/http.mjs";
import { expectNoMail, waitForMail } from "../support/mail.mjs";
import {
  PRICE,
  adminClient,
  captureForm,
  claimRun,
  closeRuns,
  drainQueue,
  mustQueue,
  postForm,
  queuedRetest,
  runCustomer,
  seededWorker,
  textOf,
  uploadReport,
} from "../support/runs.mjs";

const worker = seededWorker();
const created = [];
const arranged = [];
const tickets = [];

before(async () => {
  await waitForApp();
});

after(async () => {
  await prisma.abuseTicket.deleteMany({ where: { id: { in: tickets } } }).catch(() => undefined);
  for (const run of arranged) {
    await prisma.run.deleteMany({ where: { id: run.id } }).catch(() => undefined);
    await prisma.notification.deleteMany({ where: { userId: run.userId, href: `/assessments/${run.id}` } }).catch(() => undefined);
    if (run.storageKey) await fs.rm(run.storageKey, { force: true }).catch(() => undefined);
  }
  await closeRuns(created);
  // The reviews this file leaves waiting would stay on the console overview of the shared test database.
  await prisma.runReview.deleteMany({ where: { runId: { in: created }, status: "waiting" } }).catch(() => undefined);
  await disconnect();
});

const codesOf = (bundleId) => prisma.deliveryCode.count({ where: { bundleId } });
const reviewOf = (runId) => prisma.runReview.findUnique({ where: { runId } });
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function view(client, path) {
  const response = await client.get(path);
  const html = await response.text();
  return { status: response.status, html, text: textOf(html) };
}

/** The "Expert review" card of a run page: its state (data-review) and its text. */
function reviewCard(html) {
  const card = html.match(/<section\b[^>]*data-review="([^"]+)"[^>]*>[\s\S]*?<\/section>/i);
  return card ? { state: card[1], html: card[0], text: textOf(card[0]) } : null;
}

/** The finding every Deep test of this file reports: its title must never be mailed. */
function findingFor(prefix) {
  return { title: `Order of another account is readable ${unique(prefix)}`, severity: "high", status: "confirmed", endpoint: "/api/orders/7" };
}

/** A Deep test that completes through the worker API with one high finding. */
async function deepReport(prefix) {
  await drainQueue();
  const customer = await runCustomer({ prefix, balanceCents: PRICE.DEEP });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id, tier: "DEEP", consentDeep: true });
  created.push(runId);
  const claim = await claimRun(worker, runId);
  const upload = await uploadReport(worker, runId, claim.reportKey);
  assert.equal(upload.status, 200);
  const finding = findingFor(prefix);
  const since = Date.now();
  const done = await worker.complete(runId, { status: "COMPLETE", internalCostCents: 1_000, coverage: { complete: true }, findings: [finding] });
  assert.equal(done.status, 200);
  return { ...customer, runId, host: customer.domain.hostname, bundleId: upload.body.bundleId, finding, since, done };
}

// ------------------------------------------------------------------- waiting

test("a Deep test that ends with a report waits for its expert review: no code, no delivery mail, and both the customer and staff are told", async () => {
  const deep = await deepReport("deep-wait");
  const { client, user, runId, host, bundleId, finding, since } = deep;
  // The money is settled when the run ends, as for every test: the review does not change it.
  assert.deepEqual([deep.done.body.status, deep.done.body.chargedCents], ["COMPLETE", PRICE.DEEP]);
  assert.equal((await reviewOf(runId))?.status, "waiting");
  assert.equal(await codesOf(bundleId), 0, "no delivery code exists for the report");
  assert.ok(await prisma.auditLog.findFirst({ where: { action: "run.review.open", target: `run:${runId}` } }), "the review is opened in the audit trail");

  const told = await waitForMail({ to: user.email, subject: `Expert review of ${host} started`, since });
  assert.ok(told.text.includes(`Your Deep test of ${host} is finished and its report is sealed to your report key.`), told.text);
  assert.ok(told.text.includes("An expert from our team is now reviewing its findings before the report is released to you."));
  assert.ok(!told.text.includes(finding.title), "no finding in a mail");
  await expectNoMail({ to: user.email, subject: `Sealed report ready for ${host}`, since });
  assert.equal(await prisma.notification.count({ where: { userId: user.id, kind: "complete" } }), 0, "no 'code could not be sent' notice either");

  // The staff who may release it: the Ops and the Admin list.
  for (const to of [TEST.opsEmail, TEST.adminEmail, TEST.secondAdminEmail]) {
    const mail = await waitForMail({ to, subject: `Deep test waiting for review: ${host}`, since });
    assert.ok(mail.text.includes(`The Deep test of ${host} is complete, with 1 finding.`), mail.text);
    assert.ok(mail.text.includes("Its report is held until a member of staff with the Ops or Admin role has reviewed the findings and released it."));
    assert.ok(mail.text.includes(`/admin/runs/${runId}#review`), "the mail leads to the review");
    assert.ok(!mail.text.includes(finding.title), "no finding in a staff mail");
  }
  await expectNoMail({ to: TEST.supportEmail, subject: `Deep test waiting for review: ${host}`, since, waitMs: 500 });

  // The customer's run page says it plainly, and promises no duration.
  const page = await view(client, `/assessments/${runId}`);
  const card = reviewCard(page.html);
  assert.equal(card?.state, "waiting");
  assert.ok(
    card.text.includes("An expert from our team is reviewing the findings of this Deep test before the report is released to you. You get a message when the report is released, with the code to open it."),
    card.text,
  );
  assert.doesNotMatch(card.text, /\b(hours?|days?|weeks?|within|soon)\b/i, "no duration is promised");
  assert.ok(page.text.includes("The final report is sealed. An expert from our team is reviewing the findings before the report is released to you, and you get a message when it is released."));
  assert.ok(!page.text.includes("A code and a link to open it were sent to you by email"));
  const finalCard = textOf(page.html.match(/<div\b[^>]*data-final-report-card="review"[^>]*>[\s\S]*?<\/div>/i)?.[0] ?? "");
  assert.ok(finalCard.includes("In expert review"), finalCard);
  assert.doesNotMatch(finalCard, /\b(hours?|days?|weeks?|within|soon)\b/i, "nor does the report card");
  assert.ok(!page.text.includes("Email me a new code"), "no code can be asked for");
  assert.ok(page.text.includes(finding.title), "the live findings stay on the page, as for every run");

  // Staff see the waiting review where they work.
  const admin = await adminClient();
  const overview = await view(admin, "/admin");
  assert.match(overview.text, /Deep tests? waits? for an expert review/);
  assert.ok(overview.html.includes('href="/admin/runs?review=waiting"'));
  const list = await view(admin, `/admin/runs?review=waiting&q=${runId}`);
  assert.ok(list.html.includes(`href="/admin/runs/${runId}"`), "the run is in the list of waiting reviews");
  assert.ok(list.text.includes("expert review waiting"));
  assert.match(list.html, /data-filter="review-waiting"/);
});

test("before the release neither the customer nor staff can get a code for a Deep report, while a Quick scan is delivered at once", async () => {
  const deep = await deepReport("deep-locked");
  const { client, user, runId, bundleId } = deep;

  // A Quick scan of the same customer is delivered at once, without a review.
  await addBalance(user.id, PRICE.RECON);
  const quickId = await mustQueue(client, { domainId: deep.domain.id, tier: "RECON" });
  created.push(quickId);
  const claim = await claimRun(worker, quickId);
  const quickUpload = await uploadReport(worker, quickId, claim.reportKey);
  const done = await worker.complete(quickId, { status: "COMPLETE", internalCostCents: 500, coverage: { complete: false }, findings: [] });
  assert.equal(done.status, 200);
  assert.equal(await reviewOf(quickId), null, "a Quick scan has no review");
  assert.equal(await codesOf(quickUpload.body.bundleId), 1, "and its code exists at once");

  // "Email me a new code", with the form of the Quick scan pointed at the Deep test: refused, no code.
  const ownerForm = await captureForm(client, `/assessments/${quickId}`, "Email me a new code");
  const owner = await postForm(client, ownerForm, { runId });
  assert.match(owner.location || "", new RegExp(`/assessments/${runId}\\?error=report$`));
  assert.equal(await codesOf(bundleId), 0);

  // Staff "Send a new code": the customer page says why there is none, and a form pointed at it is refused.
  const ops = await opsClient();
  const customerPage = await view(ops, `/admin/customers/${user.id}`);
  assert.ok(customerPage.html.includes(`data-report-in-review="${runId}"`));
  assert.ok(customerPage.text.includes("This Deep report waits for its expert review, so no code can be sent yet."));
  const staffForm = await captureForm(ops, `/admin/customers/${user.id}`, (html) => html.includes(`value="${quickId}"`) && html.includes('name="confirm"'));
  const staff = await postForm(ops, staffForm, { runId, confirm: true });
  assert.match(staff.location || "", /\?error=reissue-review&/);
  assert.equal(await codesOf(bundleId), 0);
  assert.equal((await reviewOf(runId))?.status, "waiting");
});

// ------------------------------------------------------------------- release

test("only Ops or Admin release a review, with a note and a tick; the release is audited once and sends the code and the call link", async () => {
  const deep = await deepReport("deep-release");
  const { client, user, runId, host, bundleId, finding } = deep;
  const path = `/admin/runs/${runId}`;
  const note = `Reproduced the high finding on /api/orders/7 against the request log ${unique("note")}`;

  // Support reads the run file but sees no finding titles and no form; a form sent anyway is refused by role.
  const support = await supportClient();
  const supportView = await view(support, path);
  assert.match(supportView.html, /data-review="waiting"/);
  assert.ok(supportView.text.includes("Reviewing and releasing need the Ops role or higher."));
  assert.ok(!supportView.html.includes(finding.title), "Support sees no finding titles");
  assert.ok(!supportView.html.includes("data-review-release"));

  // Ops sees every finding and the form.
  const ops = await opsClient();
  const opsView = await view(ops, path);
  assert.ok(opsView.html.includes(finding.title), "the reviewer sees the findings");
  assert.match(opsView.html, /data-review-finding/);
  const form = await captureForm(ops, path, "data-review-release");
  const forged = await postForm(support, form, { note, confirm: true });
  assert.match(forged.location || "", /\/admin\/not-allowed\?action=run\.review/);
  assert.equal((await reviewOf(runId)).status, "waiting");

  // Without the tick, or without a real note, nothing is released.
  assert.match((await postForm(ops, form, { note })).location || "", /done=review-confirm$/);
  assert.match((await postForm(ops, form, { note: "ok", confirm: true })).location || "", /done=review-note$/);
  assert.equal((await reviewOf(runId)).status, "waiting");
  assert.equal(await codesOf(bundleId), 0);

  const since = Date.now();
  const released = await postForm(ops, form, { note, confirm: true });
  assert.match(released.location || "", /done=review-released$/);
  const review = await reviewOf(runId);
  assert.deepEqual([review.status, review.releasedBy, review.note], ["released", `admin:${TEST.opsEmail}`, note]);
  assert.ok(review.releasedAt);
  const rows = await prisma.auditLog.findMany({ where: { action: "run.review.release", target: `run:${runId}` } });
  assert.equal(rows.length, 1, "one audited release");
  assert.equal(rows[0].actor, `admin:${TEST.opsEmail}`);
  assert.deepEqual([rows[0].meta.note, rows[0].meta.findings, rows[0].meta.bySeverity], [note, 1, { high: 1 }]);
  assert.equal(await codesOf(bundleId), 1, "the code exists now");

  // The code comes as for every report, and the release mail carries the call link, without findings or the note.
  const delivery = await waitForMail({ to: user.email, subject: `Sealed report ready for ${host}`, since });
  assert.ok(delivery.text.includes(host));
  const mail = await waitForMail({ to: user.email, subject: `Report released after review: ${host}`, since });
  const call = mail.text.match(/Plan a call about this report: (mailto:[^\s]+)/)?.[1];
  assert.ok(call, mail.text);
  assert.match(call, new RegExp(`^mailto:[^@\\s?]+@[^@\\s?]+\\?subject=Call%20about%20the%20report%20for%20${escape(host)}$`), "a mail link to the support address that names the host");
  assert.ok(mail.html.includes(`href="${call}"`), "the button is the same mail link");
  assert.ok(mail.text.includes(`An expert from our team has reviewed the findings of your Deep test of ${host}, and the sealed report is now released to you.`));
  for (const secret of [finding.title, note]) assert.ok(!`${mail.text}${mail.html}`.includes(secret), "no finding and no reviewer note in the release mail");

  // The run page: the review is released, the same call link, and the code card as for every report.
  const page = await view(client, `/assessments/${runId}`);
  const card = reviewCard(page.html);
  assert.equal(card?.state, "released");
  assert.ok(card.html.includes(`href="${call}"`), "the run page has the same call link");
  assert.match(card.html, /data-call-link/);
  assert.ok(card.text.includes("Plan a call about this report"));
  assert.match(page.html, /data-final-report-card="active"/);
  assert.ok(page.text.includes("The final report is sealed. A code and a link to open it were sent to you by email."));
  const notice = await prisma.notification.findFirstOrThrow({ where: { userId: user.id, kind: "deep_review_released" } });
  assert.equal(notice.title, `Report released after review: ${host}`);

  // A second release changes nothing.
  assert.match((await postForm(ops, form, { note: `${note} again`, confirm: true })).location || "", /done=review-already$/);
  assert.equal((await prisma.auditLog.count({ where: { action: "run.review.release", target: `run:${runId}` } })), 1);
  assert.equal(await codesOf(bundleId), 1);

  // The run file keeps who released it and the note; its export keeps the note out.
  const file = await view(ops, path);
  assert.match(file.html, /data-review="released"/);
  assert.ok(file.text.includes(`admin:${TEST.opsEmail}`) && file.text.includes(note));
  const exported = await (await ops.get(`${path}/export`)).json();
  assert.equal(exported.run.review.status, "released");
  assert.equal(exported.run.review.releasedBy, `admin:${TEST.opsEmail}`);
  assert.ok(!JSON.stringify(exported).includes(note), "the export holds no reviewer note");
  assert.ok(!JSON.stringify(exported).includes(finding.title), "and no finding title");
});

test("nobody releases the review of a test on their own account: another member of staff does", async () => {
  // A Deep report on the Ops member's own account, set straight in the database.
  const ops = await opsClient();
  const opsUser = await prisma.user.findUniqueOrThrow({ where: { email: TEST.opsEmail } });
  const someone = await runCustomer({ prefix: "deep-own", balanceCents: 0, signIn: false });
  const sealed = await createSealedReport({ user: opsUser, domain: someone.domain, key: someone.key, code: "OWNR-C0DE-TEST", budgetCents: PRICE.DEEP, chargedCents: PRICE.DEEP });
  arranged.push({ id: sealed.run.id, userId: opsUser.id, storageKey: sealed.bundle.storageKey });
  await prisma.deliveryCode.deleteMany({ where: { bundleId: sealed.bundle.id } });
  await prisma.run.update({ where: { id: sealed.run.id }, data: { tier: "DEEP", mode: "PENTEST" } });
  await prisma.runReview.create({ data: { runId: sealed.run.id } });
  const path = `/admin/runs/${sealed.run.id}`;

  const form = await captureForm(ops, path, "data-review-release");
  const own = await postForm(ops, form, { note: "Checked the findings of my own test", confirm: true });
  assert.match(own.location || "", /done=review-own-account$/);
  assert.equal((await reviewOf(sealed.run.id)).status, "waiting");
  assert.equal(await prisma.auditLog.count({ where: { action: "run.review.release", target: `run:${sealed.run.id}` } }), 0);

  const admin = await adminClient();
  const adminForm = await captureForm(admin, path, "data-review-release");
  const released = await postForm(admin, adminForm, { note: "Checked by a second person, not the owner of the test", confirm: true });
  assert.match(released.location || "", /done=review-released$/);
  assert.equal((await reviewOf(sealed.run.id)).releasedBy, `admin:${TEST.adminEmail}`);
});

test("a report withdrawn while its review waits closes the review: nothing is left to release, and no page says it is being reviewed", async () => {
  const customer = await runCustomer({ prefix: "deep-withdrawn", balanceCents: 0 });
  const sealed = await createSealedReport({ user: customer.user, domain: customer.domain, key: customer.key, code: "WDRV-C0DE-TEST", budgetCents: PRICE.DEEP, chargedCents: PRICE.DEEP });
  arranged.push({ id: sealed.run.id, userId: customer.user.id, storageKey: sealed.bundle.storageKey });
  await prisma.deliveryCode.deleteMany({ where: { bundleId: sealed.bundle.id } });
  await prisma.run.update({ where: { id: sealed.run.id }, data: { tier: "DEEP", mode: "PENTEST" } });
  await prisma.runReview.create({ data: { runId: sealed.run.id } });
  const path = `/admin/runs/${sealed.run.id}`;
  assert.equal(reviewCard((await view(customer.client, `/assessments/${sealed.run.id}`)).html)?.state, "waiting");

  // The abuse desk withdraws the report from a ticket on the run (Q&A S26) while the review waits.
  const ops = await opsClient();
  const release = await captureForm(ops, path, "data-review-release");
  const ticket = await prisma.abuseTicket.create({
    data: {
      reference: `AB-R-${unique("t")}`.toUpperCase(),
      receivedAt: new Date(),
      channel: "email",
      sender: "soc@reporter.e2e.test",
      deadlineAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      nature: "scan",
      createdBy: "admin:fixture",
      runId: sealed.run.id,
      userId: customer.user.id,
      target: customer.domain.hostname,
    },
  });
  tickets.push(ticket.id);
  const withdraw = await captureForm(ops, `/admin/abuse/${ticket.id}`, "Withdraw the report");
  const done = await postForm(ops, withdraw, { reason: "The owner of the site did not authorize this assessment", confirm: true });
  assert.match(done.location || "", /\?ok=report-withdrawn/);
  assert.equal((await reviewOf(sealed.run.id)).status, "withdrawn");

  // Nothing to release; the run file and the customer's page say what happened; the overview no longer counts it.
  assert.match((await postForm(ops, release, { note: "Checked every finding of this test", confirm: true })).location || "", /done=review-no-report$/);
  assert.equal(await prisma.auditLog.count({ where: { action: "run.review.release", target: `run:${sealed.run.id}` } }), 0);
  const file = await view(ops, path);
  assert.match(file.html, /data-review="withdrawn"/);
  assert.ok(!file.html.includes("data-review-release"));
  const page = await view(customer.client, `/assessments/${sealed.run.id}`);
  assert.equal(reviewCard(page.html), null, "no card says that a review is going on");
  assert.match(page.html, /data-final-report-card="withdrawn"/);
  assert.equal(await prisma.runReview.count({ where: { runId: sealed.run.id, status: "waiting" } }), 0);
});

// -------------------------------------------------------------------- retest

test("a free retest of a Deep test, queued before that offer ended, goes through the review too", async () => {
  await drainQueue();
  const customer = await runCustomer({ prefix: "deep-retest", balanceCents: 0 });
  const original = await prisma.run.create({
    data: {
      userId: customer.user.id,
      domainId: customer.domain.id,
      url: `https://${customer.domain.hostname}/`,
      host: customer.domain.hostname,
      tier: "DEEP",
      mode: "PENTEST",
      engine: "SWARM",
      status: "COMPLETE",
      customerBudgetCents: PRICE.DEEP,
      internalCapCents: Math.floor(PRICE.DEEP / 12.5),
      chargedCents: PRICE.DEEP,
      startedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      finishedAt: new Date(Date.now() - 60 * 60 * 1000),
      briefingPlan: { thresholds: [25, 50, 75], version: 1 },
    },
  });
  created.push(original.id);
  // Nothing in the app starts a retest any more (src/lib/retests.ts): this one was queued before the offer ended.
  const retest = await queuedRetest(original);
  const retestId = retest.id;
  created.push(retestId);
  assert.match(reviewCard((await view(customer.client, `/assessments/${retestId}`)).html)?.html ?? "", /data-review="ahead"/, "the retest page says a review follows");

  const claim = await claimRun(worker, retestId);
  assert.equal(claim.authorization.aggressive, true, "with the consent for tests that change data");
  const upload = await uploadReport(worker, retestId, claim.reportKey);
  const since = Date.now();
  const done = await worker.complete(retestId, { status: "COMPLETE", internalCostCents: 900, coverage: { complete: true }, findings: [findingFor("deep-retest")] });
  assert.deepEqual([done.status, done.body.chargedCents], [200, 0], "the retest is free");
  assert.equal((await reviewOf(retestId))?.status, "waiting");
  assert.equal(await codesOf(upload.body.bundleId), 0);
  const told = await waitForMail({ to: customer.user.email, subject: `Expert review of ${customer.domain.hostname} started`, since });
  assert.ok(told.text.includes(`Your Deep test of ${customer.domain.hostname} is finished`), told.text);
  assert.ok(told.text.includes("An expert from our team is now reviewing its findings"), told.text);
  assert.doesNotMatch(told.text, /retest/i, "the customer mail offers no retest");
  const staff = await waitForMail({ to: TEST.opsEmail, subject: `Deep test waiting for review: ${customer.domain.hostname}`, since });
  assert.ok(staff.text.includes(`The free retest of a Deep test of ${customer.domain.hostname} is complete`), "staff see what it is");

  const ops = await opsClient();
  const form = await captureForm(ops, `/admin/runs/${retestId}`, "data-review-release");
  assert.match((await postForm(ops, form, { note: "Reviewed every finding of the retest", confirm: true })).location || "", /done=review-released$/);
  assert.equal(await codesOf(upload.body.bundleId), 1);
  await waitForMail({ to: customer.user.email, subject: `Report released after review: ${customer.domain.hostname}`, since });
});

// ---------------------------------------------------------------------- copy

test("the Deep card states the review and the call, and no other card does", async () => {
  const customer = await runCustomer({ prefix: "deep-copy", balanceCents: 0 });
  const html = await (await customer.client.get("/assessments/new")).text();
  const card = (tier) => textOf(html.match(new RegExp(`<label\\b[^>]*data-package="${tier}"[^>]*>[\\s\\S]*?</label>`, "i"))?.[0] ?? "");
  assert.ok(card("DEEP").includes("An expert from our team reviews every finding before the report is released to you"));
  assert.doesNotMatch(card("DEEP"), /retest/i, "the Deep card offers no retest");
  assert.ok(card("DEEP").includes("With the released report, a link to plan a call with us about it"));
  for (const tier of ["RECON", "PENTEST"]) {
    assert.doesNotMatch(card(tier), /reviews every finding|plan a call/i, `${tier} promises no review and no call`);
  }
});
