// What a run needs before it may be queued and before it is handed to a worker
// (contract D4, D7, D8, D13): consent for every tier with a stored authorization
// record, a valid ownership proof, an active report key and a package that is sold.

import { createHash } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { createVerifiedDomain, uniqueHost } from "../support/factories.mjs";
import { waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import { waitForMail } from "../support/mail.mjs";
import {
  PRICE,
  adminClient,
  captureForm,
  claimRun,
  closeRuns,
  createFastKey,
  drainQueue,
  feed,
  mustQueue,
  postForm,
  queueRun,
  runCustomer,
  seededWorker,
  submitForHtml,
  textOf,
  waitFor,
} from "../support/runs.mjs";

const worker = seededWorker();
const created = [];
const DAY = 24 * 60 * 60 * 1000;

before(async () => {
  await waitForApp();
});

after(async () => {
  await prisma.abuseFlag.updateMany({ where: { status: "open", reason: { startsWith: "runs-gates " } }, data: { status: "released", clearedAt: new Date(), clearedBy: "test-cleanup" } });
  await prisma.auditLog.deleteMany({ where: { action: "run.blocked.report_key", target: { startsWith: "run:runs-gates-noise-" } } });
  await closeRuns(created);
  await disconnect();
});

const runsOf = (userId) => prisma.run.count({ where: { userId } });
const heldOf = async (userId) => (await prisma.wallet.findUniqueOrThrow({ where: { userId } })).heldCents;
const runRow = (id) => prisma.run.findUniqueOrThrow({ where: { id } });

test("consent is required for every tier, and Deep needs its own box (D7)", async () => {
  const customer = await runCustomer({ prefix: "runs-consent", balanceCents: PRICE.DEEP });
  const base = { domainId: customer.domain.id };

  for (const tier of ["RECON", "PENTEST", "DEEP"]) {
    const refused = await queueRun(customer.client, { ...base, tier, consent: false, consentDeep: true });
    assert.equal(refused.status, 303);
    assert.equal(refused.error, "consent", `${tier} without the authorization box`);
  }
  const noDeepBox = await queueRun(customer.client, { ...base, tier: "DEEP", consent: true, consentDeep: false });
  assert.equal(noDeepBox.error, "consent-deep", "Deep with only the standard box");
  const stale = await submitForHtml(customer.client, "/assessments/new", "data-new-test", {
    ...base,
    tier: "RECON",
    consent: true,
    statementVersion: "2020-01-01.0",
  });
  assert.equal(stale.error, "statement", "a form that shows older words is refused");
  assert.equal(await runsOf(customer.user.id), 0, "nothing was queued");
  assert.equal(await heldOf(customer.user.id), 0, "and nothing was held");

  const page = textOf(await (await customer.client.get("/assessments/new?error=consent-deep")).text());
  assert.match(page, /A Deep assessment needs your explicit consent for tests that change data/);

  await drainQueue();
  const deep = await mustQueue(customer.client, { ...base, tier: "DEEP", consent: true, consentDeep: true });
  created.push(deep);
  const record = await prisma.runAuthorization.findUniqueOrThrow({ where: { runId: deep } });
  assert.equal(record.aggressive, true);
  assert.equal(record.tier, "DEEP");
  assert.match(record.statement, /explicitly consent to tests that change data/);
  const claim = await claimRun(worker, deep);
  assert.equal(claim.run.aggressive, true, "the worker is told that state-changing tests are consented to");
  assert.equal(claim.authorization.aggressive, true);
  assert.equal((await worker.complete(deep, { status: "FAILED" })).status, 200);
});

test("every run has one authorization record: who, when, from where, which words, which scope (D7)", async () => {
  const customer = await runCustomer({ prefix: "runs-record" });
  await drainQueue();
  const before = Date.now();
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id, tier: "RECON" });
  created.push(runId);

  const records = await prisma.runAuthorization.findMany({ where: { runId } });
  assert.equal(records.length, 1);
  const record = records[0];
  assert.equal(record.userId, customer.user.id);
  assert.equal(record.accountEmail, customer.user.email);
  assert.equal(record.hostname, customer.domain.hostname);
  assert.equal(record.url, `https://${customer.domain.hostname}/`);
  assert.deepEqual([record.tier, record.mode, record.aggressive], ["RECON", "RECON", false]);
  assert.equal(record.ip, customer.client.ip, "the address the customer queued from");
  assert.ok(record.userAgent, "and the browser");
  assert.ok(Math.abs(record.acceptedAt.getTime() - before) < 60_000);
  assert.match(record.statementVersion, /^\d{4}-\d{2}-\d{2}\.\d+$/);
  assert.match(record.statement, /I authorize hackmywebsite\.ai to run this security assessment/);
  // The same words accept the agreement of /legal, by its version, and say the order is a business one.
  assert.match(record.statement, /I have read and I accept version \d+\.\d+ of the General terms and conditions/);
  assert.match(record.statement, /for a business or a profession, not as a consumer/);
  assert.match(record.statement, /I indemnify Nerd B\.V\. against claims of third parties/);
  assert.ok(!record.statement.includes("change data"), "no consent for state-changing tests in a Recon record");
  assert.equal(record.statementHash, createHash("sha256").update(record.statement, "utf8").digest("hex"), "the hash is the hash of the stored words");
  assert.equal(record.ownership.hostname, customer.domain.hostname);
  assert.equal(record.ownership.status, "VERIFIED");
  assert.ok(record.ownership.method && record.ownership.verifiedAt && record.ownership.validUntil, "a snapshot of the proof");
  assert.equal(record.recheckedAt, null, "not checked again until the run starts");

  // The page shows the customer exactly the words that were stored.
  const formHtml = await (await customer.client.get("/assessments/new")).text();
  const form = textOf(formHtml);
  assert.ok(form.includes(record.statement), "the form shows the stored statement, word for word");
  // And it links each of the four documents the words name, next to the box.
  for (const slug of ["terms", "testing-authorisation", "acceptable-use", "data-processing"]) {
    assert.ok(formHtml.includes(`href="/legal/${slug}"`), `the form links /legal/${slug}`);
  }

  const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.queue", target: `run:${runId}` } });
  assert.equal(audit.actor, `customer:${customer.user.email}`);
  assert.equal(audit.ip, customer.client.ip);
  assert.equal(audit.meta.statementHash, record.statementHash);

  // When the run starts, the proof is checked again and the result is kept with the record (D4).
  await claimRun(worker, runId);
  const after = await prisma.runAuthorization.findUniqueOrThrow({ where: { runId } });
  assert.ok(after.recheckedAt && after.recheckedAt.getTime() >= before);
  assert.equal(after.recheck.ok, true);
  assert.equal(after.statementHash, record.statementHash, "the record itself is not rewritten");
  assert.equal((await worker.complete(runId, { status: "FAILED" })).status, 200);
});

test("a customer who reads the site in Dutch accepts the statement in Dutch, and staff can read it in English (D7)", async () => {
  const customer = await runCustomer({ prefix: "runs-dutch" });
  customer.client.cookies.set("hmw-locale", "nl");
  await drainQueue();
  const odd = await submitForHtml(customer.client, "/assessments/new", "data-new-test", { domainId: customer.domain.id, tier: "RECON", consent: true, statementLocale: "xx" });
  assert.equal(odd.error, "statement", "a language the site does not have is refused: the words could not be stored");

  const formHtml = await (await customer.client.get("/assessments/new")).text();
  const form = textOf(formHtml);
  for (const title of ["Algemene voorwaarden", "Testmachtiging en spelregels", "Gebruiksregels", "Verwerkersovereenkomst"]) {
    assert.ok(form.includes(title), `the form links: ${title}`);
  }
  for (const english of ["I own the selected domain", "General terms and conditions", "For this Deep assessment"]) {
    assert.ok(!formHtml.includes(english), `no English left in the form: ${english}`);
  }

  const runId = await mustQueue(customer.client, { domainId: customer.domain.id, tier: "RECON" });
  created.push(runId);
  const record = await prisma.runAuthorization.findUniqueOrThrow({ where: { runId } });
  assert.match(record.statement, /^Ik ben eigenaar van het gekozen domein of ik ben gemachtigd/);
  assert.ok(form.includes(record.statement), "the words that were shown are the words that are stored");
  assert.equal(record.statementHash, createHash("sha256").update(record.statement, "utf8").digest("hex"));

  const admin = await adminClient();
  const dossier = textOf(await (await admin.get(`/admin/runs/${runId}`)).text());
  assert.ok(dossier.includes(record.statement), "staff see the words the customer accepted");
  assert.match(dossier, /The same statement in English I own the selected domain or I am authorized to act for its owner/);
  const { authorization } = JSON.parse(await (await admin.get(`/admin/runs/${runId}/export`)).text());
  assert.equal(authorization.statement, record.statement);
  assert.match(authorization.statementEnglish, /^I own the selected domain/);
});

test("a run without an authorization record is never handed to a worker, and does not block the line (D8)", async () => {
  await drainQueue();
  const first = await runCustomer({ prefix: "runs-norecord" });
  const second = await runCustomer({ prefix: "runs-behind" });
  const orphan = await mustQueue(first.client, { domainId: first.domain.id });
  const good = await mustQueue(second.client, { domainId: second.domain.id });
  created.push(orphan, good);
  await prisma.runAuthorization.delete({ where: { runId: orphan } });
  await drainQueue({ keepRunIds: [orphan, good] });

  const noted = () => prisma.auditLog.count({ where: { action: "run.blocked.no_authorization", target: `run:${orphan}` } });
  const claim = await worker.claim();
  assert.equal(claim.body.run?.id, good, "the worker gets the run behind it");
  assert.equal((await runRow(orphan)).status, "QUEUED");
  assert.equal(await noted(), 0, "a run that is seconds old may still be getting its record: nothing is reported yet");
  assert.equal((await worker.complete(good, { status: "FAILED" })).status, 200);

  // A minute later it still has none: now it is on record, once.
  await prisma.run.update({ where: { id: orphan }, data: { createdAt: new Date(Date.now() - 60_000) } });
  assert.deepEqual((await worker.claim()).body, { run: null }, "and never the run without a record");
  assert.deepEqual((await worker.claim()).body, { run: null });
  assert.equal((await runRow(orphan)).status, "QUEUED");
  assert.equal(await noted(), 1, "noted once, not on every poll");
});

test("no report key: the run cannot be queued, and a queued run waits for one (D8)", async () => {
  await drainQueue();
  const since = Date.now();
  const customer = await runCustomer({ prefix: "runs-nokey", key: false });
  // Without a key the form itself is replaced by the list of what is still needed.
  const page = textOf(await (await customer.client.get("/assessments/new")).text());
  assert.match(page, /Report passphrase/);
  assert.match(page, /Two things are needed before a test can start/);
  assert.ok(!/Pay €[\d,]+ and start|Start with €[\d,]+ from your balance/.test(page), "no button to start a test");

  // The action checks for itself: a form that was open before the key went away is refused.
  const early = await createFastKey(customer.user.id);
  const form = await captureForm(customer.client, "/assessments/new", "data-new-test");
  await prisma.userKey.update({ where: { id: early.id }, data: { revokedAt: new Date() } });
  const refused = await postForm(customer.client, form, { domainId: customer.domain.id, tier: "RECON", consent: true });
  assert.equal(refused.error, "key");
  assert.equal(await runsOf(customer.user.id), 0);
  assert.equal(await heldOf(customer.user.id), 0);

  // A key that disappears between queueing and the start of the run.
  const key = await createFastKey(customer.user.id);
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  await prisma.userKey.update({ where: { id: key.id }, data: { revokedAt: new Date() } });
  await drainQueue({ keepRunIds: [runId] });

  assert.deepEqual((await worker.claim()).body, { run: null });
  assert.deepEqual((await worker.claim()).body, { run: null });
  assert.equal((await runRow(runId)).status, "QUEUED", "it keeps its place");
  const notes = await prisma.notification.findMany({ where: { userId: customer.user.id, kind: "report_key_missing" } });
  assert.equal(notes.length, 1, "the customer is told once, not on every poll");
  assert.equal(notes[0].href, "/report-key");
  const mail = await waitForMail({ to: customer.user.email, subject: "Set a report passphrase to start your assessment", since });
  assert.match(mail.text, /cancelled after 7 days, at no charge/);

  // The run page says why nothing moves, instead of a place in the line and "usually within a minute".
  const blocked = await waitFor(
    async () => {
      const html = await (await customer.client.get(`/assessments/${runId}`)).text();
      return textOf(html).includes("This run cannot start yet: there is no report passphrase on your account") ? textOf(html) : null;
    },
    { what: "the run page to say the run is blocked", timeoutMs: 10_000 },
  );
  assert.ok(blocked.includes("Set a passphrase and the run starts by itself. Without one it is cancelled after 7 days, at no charge."));
  assert.ok(blocked.includes("Set a report passphrase"), "with the way to fix it");
  assert.ok(!/Position \d+ of \d+/.test(blocked), "a run that cannot start has no place in the line");
  assert.ok(!blocked.includes("usually within a minute"));
  assert.ok(textOf(await (await customer.client.get("/assessments")).text()).includes("set a report passphrase to start"));
  // And it is in nobody's way: the customer behind is first in line.
  const behind = await runCustomer({ prefix: "runs-nokey-behind" });
  const behindRun = await mustQueue(behind.client, { domainId: behind.domain.id });
  created.push(behindRun);
  await waitFor(async () => (await feed(behind.client, behindRun)).body.queue?.position === 1, { what: "the customer behind to be first in line", timeoutMs: 10_000 });
  assert.equal((await feed(behind.client, behindRun)).body.queue.total, 1);
  assert.equal((await feed(customer.client, runId)).body.queue.state, "blocked");
  assert.equal((await worker.claim()).body.run?.id, behindRun);
  assert.equal((await worker.complete(behindRun, { status: "FAILED" })).status, 200);

  // With a key again it starts by itself.
  const fresh = await createFastKey(customer.user.id);
  const claim = await worker.claim();
  assert.equal(claim.body.run?.id, runId);
  assert.equal(claim.body.reportKey.keyId, fresh.keyId, "sealed to the key that is active now");
  assert.equal((await worker.complete(runId, { status: "FAILED" })).status, 200);
});

test("seven days without a report key: the run is cancelled at €0", async () => {
  await drainQueue();
  const since = Date.now();
  const customer = await runCustomer({ prefix: "runs-keyweek" });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  await prisma.userKey.updateMany({ where: { userId: customer.user.id }, data: { revokedAt: new Date() } });
  await drainQueue({ keepRunIds: [runId] });
  assert.deepEqual((await worker.claim()).body, { run: null });

  assert.equal((await runJob("runs")).status, 200);
  assert.equal((await runRow(runId)).status, "QUEUED", "six days in: still waiting");
  // Seven days later: the run was queued, and noted as waiting for a key, more than a week ago.
  const weekAgo = new Date(Date.now() - 7 * DAY - 60_000);
  await prisma.run.update({ where: { id: runId }, data: { queuedAt: weekAgo } });
  await prisma.auditLog.updateMany({ where: { action: "run.blocked.report_key", target: `run:${runId}` }, data: { createdAt: weekAgo } });
  // More than two hundred older notes of the same kind, about runs that ended long ago, must not hide this one.
  const noise = Array.from({ length: 230 }, (_, index) => ({
    actor: "system",
    action: "run.blocked.report_key",
    target: `run:runs-gates-noise-${index}`,
    createdAt: new Date(Date.now() - 30 * DAY - index * 1000),
  }));
  await prisma.auditLog.createMany({ data: noise });
  const job = await runJob("runs");
  await prisma.auditLog.deleteMany({ where: { action: "run.blocked.report_key", target: { startsWith: "run:runs-gates-noise-" } } });
  assert.equal(job.status, 200);
  assert.ok(job.body.result.cancelled.includes(runId));
  const run = await runRow(runId);
  assert.deepEqual([run.status, run.chargedCents], ["CANCELLED", 0]);
  assert.equal(await heldOf(customer.user.id), 0);
  const mail = await waitForMail({ to: customer.user.email, subject: `Assessment cancelled for ${customer.domain.hostname}`, since });
  assert.match(mail.text, /No report passphrase was set within 7 days/);
});

test("the ownership proof is checked again when the run starts: an expired proof parks the run and the next customer is served (D4)", async () => {
  await drainQueue();
  const since = Date.now();
  const lapsed = await runCustomer({ prefix: "runs-lapsed" });
  const next = await runCustomer({ prefix: "runs-next" });
  const parked = await mustQueue(lapsed.client, { domainId: lapsed.domain.id });
  const good = await mustQueue(next.client, { domainId: next.domain.id });
  created.push(parked, good);
  const queuedAt = (await runRow(parked)).queuedAt;
  // The proof runs out while the run waits in line.
  await prisma.domain.update({ where: { id: lapsed.domain.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });
  await drainQueue({ keepRunIds: [parked, good] });

  const claim = await worker.claim();
  assert.equal(claim.body.run?.id, good, "the same claim serves the customer behind");
  let run = await runRow(parked);
  assert.equal(run.status, "PENDING_VERIFICATION");
  assert.equal(run.workerId, null);
  assert.equal(await heldOf(lapsed.user.id), PRICE.RECON, "the hold is kept while the run is parked");
  const record = await prisma.runAuthorization.findUniqueOrThrow({ where: { runId: parked } });
  assert.deepEqual([record.recheck.ok, record.recheck.transient, record.recheck.reason], [false, false, "expired"]);
  const mail = await waitForMail({ to: lapsed.user.email, subject: `Verify ${lapsed.domain.hostname} again to start your assessment`, since });
  assert.match(mail.text, /within 7 days and the run keeps its place in the queue/);
  assert.match(mail.text, /nothing is charged/);
  const live = await feed(lapsed.client, parked);
  assert.equal(live.body.status, "PENDING_VERIFICATION");
  assert.equal(live.body.queue.state, "parked");
  const page = textOf(await (await lapsed.client.get(`/assessments/${parked}`)).text());
  assert.match(page, /PENDING VERIFICATION/);
  assert.match(page, /This run waits for a new ownership proof of its domain/);
  assert.equal((await worker.complete(good, { status: "FAILED" })).status, 200);
  assert.deepEqual((await worker.claim()).body, { run: null }, "a parked run is not in the line");

  // The proof is valid again: the run is back, at its old place. (A verification job of another
  // suite may have marked the lapsed domain as expired in the meantime, so the status is set too.)
  await prisma.domain.update({ where: { id: lapsed.domain.id }, data: { status: "VERIFIED", expiresAt: new Date(Date.now() + 90 * DAY) } });
  const job = await runJob("runs");
  assert.ok(job.body.result.resumed.includes(parked));
  run = await runRow(parked);
  assert.equal(run.status, "QUEUED");
  assert.equal(run.queuedAt.getTime(), queuedAt.getTime(), "the original queue time is kept");
  const back = await claimRun(worker, parked);
  assert.equal(back.run.id, parked);
  assert.equal((await prisma.runAuthorization.findUniqueOrThrow({ where: { runId: parked } })).recheck.ok, true);
  assert.equal((await worker.complete(parked, { status: "FAILED" })).status, 200);
});

test("a revoked proof parks the run too, and after seven days it is cancelled at €0", async () => {
  await drainQueue();
  const since = Date.now();
  const customer = await runCustomer({ prefix: "runs-revoked" });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  await prisma.domain.update({ where: { id: customer.domain.id }, data: { status: "REVOKED" } });
  await drainQueue({ keepRunIds: [runId] });
  assert.deepEqual((await worker.claim()).body, { run: null });
  assert.equal((await runRow(runId)).status, "PENDING_VERIFICATION");
  assert.equal((await prisma.runAuthorization.findUniqueOrThrow({ where: { runId } })).recheck.reason, "revoked");

  await runJob("runs");
  assert.equal((await runRow(runId)).status, "PENDING_VERIFICATION", "inside the seven days nothing happens");
  // The seven days count from the moment the run was parked, which is kept in its start record.
  const parkedRecord = await prisma.runAuthorization.findUniqueOrThrow({ where: { runId } });
  assert.ok(Math.abs(Date.parse(parkedRecord.recheck.parkedAt) - Date.now()) < 60_000);
  await prisma.runAuthorization.update({
    where: { runId },
    data: { recheck: { ...parkedRecord.recheck, parkedAt: new Date(Date.now() - 7 * DAY - 60_000).toISOString() } },
  });
  const job = await runJob("runs");
  assert.ok(job.body.result.cancelled.includes(runId));
  const run = await runRow(runId);
  assert.deepEqual([run.status, run.chargedCents], ["CANCELLED", 0]);
  assert.equal(await heldOf(customer.user.id), 0, "the hold is released");
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: customer.user.id } });
  assert.equal(wallet.balanceCents, PRICE.RECON, "and nothing was charged");
  const mail = await waitForMail({ to: customer.user.email, subject: `Assessment cancelled for ${customer.domain.hostname}`, since });
  assert.match(mail.text, /not verified again within 7 days/);
});

test("an account or a domain under review cannot queue a new run, nothing is reserved, and what was queued before stays (D8)", async () => {
  await drainQueue();
  const admin = await adminClient();
  const customer = await runCustomer({ prefix: "runs-underhold", balanceCents: 2 * PRICE.RECON + PRICE.PENTEST });
  const second = await createVerifiedDomain(customer.user.id);
  const earlier = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(earlier);
  const ACCOUNT = "This account is being reviewed. You cannot queue a new assessment until the review is closed.";
  const DOMAIN = "This domain is being reviewed. You cannot queue a new assessment for it until the review is closed.";

  // Staff place a hold on the customer, from the file of the run that is already queued.
  const form = await captureForm(customer.client, "/assessments/new", "data-new-test");
  const placed = await submitForHtml(admin, `/admin/runs/${earlier}`, 'name="scope"', { scope: "customer", reason: "runs-gates review of the account" });
  assert.match(placed.location, /done=held$/);
  const accountHold = await prisma.abuseFlag.findFirstOrThrow({ where: { userId: customer.user.id, status: "open" } });

  // The form is gone and says why. Posting a form that was still open is refused the same way.
  const page = await customer.client.get("/assessments/new");
  const html = await page.text();
  assert.ok(textOf(html).includes(ACCOUNT));
  assert.ok(textOf(html).includes("Assessments you queued before keep their place in the queue and their hold while they wait"));
  assert.ok(!html.includes("data-new-test"), "no form to fill in");
  const refused = await postForm(customer.client, form, { domainId: second.id, tier: "RECON", consent: true });
  assert.equal(refused.status, 303);
  assert.equal(refused.error, "hold");
  assert.equal(await runsOf(customer.user.id), 1, "no run was queued");
  assert.equal(await heldOf(customer.user.id), PRICE.RECON, "and no balance was reserved for one");
  assert.equal(await prisma.ledgerEntry.count({ where: { userId: customer.user.id, kind: "HOLD" } }), 1);
  const note = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.queue.refused", target: `user:${customer.user.id}` } });
  assert.deepEqual([note.actor, note.meta.reason, note.meta.flagId, note.ip], [`customer:${customer.user.email}`, "account-hold", accountHold.id, customer.client.ip]);

  // The run that was queued before the hold stays queued and paused, as before.
  const earlierRun = await runRow(earlier);
  assert.equal(earlierRun.status, "QUEUED");
  assert.deepEqual((await worker.claim()).body, { run: null }, "no worker gets it while the hold is open");
  await waitFor(async () => (await feed(customer.client, earlier)).body.queue?.state === "held", { what: "the earlier run to show as paused", timeoutMs: 10_000 });

  // Released: the customer can queue again.
  const release = await submitForHtml(admin, `/admin/runs/${earlier}`, (formHtml) => formHtml.includes('name="flagId"') && formHtml.includes('value="release"'), {
    reason: "Review closed, the account is in order",
    confirm: true,
  });
  assert.match(release.location, /done=released$/);
  assert.ok((await (await customer.client.get("/assessments/new")).text()).includes("data-new-test"), "the form is back");

  // A hold on one host: that domain cannot be chosen, the other one can.
  const hostFlag = await prisma.abuseFlag.create({ data: { host: second.hostname, reason: "runs-gates review of the host", status: "open", createdBy: "admin:fixture" } });
  const listed = textOf(await (await customer.client.get("/assessments/new")).text());
  assert.ok(listed.includes("Under review. No new assessment for this domain until the review is closed."));
  assert.ok(!listed.includes(ACCOUNT), "the account itself is not under review");
  const hostRefused = await queueRun(customer.client, { domainId: second.id });
  assert.equal(hostRefused.error, "hold-domain");
  assert.ok(textOf(await (await customer.client.get("/assessments/new?error=hold-domain")).text()).includes(DOMAIN));
  assert.equal(await runsOf(customer.user.id), 1);
  assert.equal(await prisma.auditLog.count({ where: { action: "run.queue.refused", target: `user:${customer.user.id}` } }), 2, "both refusals are on record");
  // Another package for the same domain: the same package again within half a minute would be the same run.
  const other = await mustQueue(customer.client, { domainId: customer.domain.id, tier: "PENTEST" });
  created.push(other);
  assert.equal(await heldOf(customer.user.id), PRICE.RECON + PRICE.PENTEST);

  await prisma.abuseFlag.update({ where: { id: hostFlag.id }, data: { status: "released", clearedAt: new Date(), clearedBy: "admin:fixture" } });
  const freed = await mustQueue(customer.client, { domainId: second.id });
  created.push(freed);
  assert.equal(await runsOf(customer.user.id), 3);
});

test("a run can only be queued for a domain with a valid proof that is the customer's own", async () => {
  const customer = await runCustomer({ prefix: "runs-domains", balanceCents: PRICE.RECON });
  const other = await runCustomer({ prefix: "runs-otherowner" });
  const expired = await createVerifiedDomain(customer.user.id, uniqueHost("expired"), { expiresInDays: -1 });
  const pending = await prisma.domain.create({ data: { userId: customer.user.id, hostname: uniqueHost("pending"), status: "PENDING" } });

  assert.equal((await queueRun(customer.client, { domainId: expired.id })).error, "expired");
  assert.equal((await queueRun(customer.client, { domainId: pending.id })).error, "domain");
  assert.equal((await queueRun(customer.client, { domainId: other.domain.id })).error, "domain", "another customer's domain");
  assert.equal((await queueRun(customer.client, { domainId: "does-not-exist" })).error, "domain");
  assert.equal(await runsOf(customer.user.id), 0);
  assert.equal(await heldOf(customer.user.id), 0);

  const page = await (await customer.client.get("/assessments/new")).text();
  assert.ok(page.includes(customer.domain.hostname));
  assert.ok(!page.includes(expired.hostname), "an expired domain is not offered");
  assert.ok(!page.includes(pending.hostname), "nor one that was never verified");
});

test("only the three packages are sold, at their price: anything else is a friendly refusal, never an error page, and a posted budget changes nothing (D13)", async () => {
  const customer = await runCustomer({ prefix: "runs-package", balanceCents: PRICE.RECON });
  const base = { domainId: customer.domain.id };
  for (const [fields, expected] of [
    [{ tier: "NOPE" }, "tier"],
    [{ tier: "" }, "tier"],
    [{ tier: "recon" }, "tier"],
    [{ tier: "ON_REQUEST" }, "tier"],
  ]) {
    const answer = await queueRun(customer.client, { ...base, ...fields });
    assert.equal(answer.status, 303, `${JSON.stringify(fields)} answers with a redirect, not an error`);
    assert.equal(answer.error, expected, JSON.stringify(fields));
  }
  assert.equal(await runsOf(customer.user.id), 0);
  assert.equal(await heldOf(customer.user.id), 0);
  for (const code of ["balance", "tier", "expired", "key", "failed", "checkout", "payments", "something-unknown"]) {
    const response = await customer.client.get(`/assessments/new?error=${code}`);
    assert.equal(response.status, 200, `the form explains ${code}`);
    assert.match(await response.text(), /role="alert"/);
  }

  // A client that still posts a budget of its own gets the package price: the hold, the internal budget and the updates follow the package.
  await drainQueue();
  const runId = await mustQueue(customer.client, { ...base, tier: "RECON", fields: { budgetUsd: "50", budgetCents: "5000" } });
  created.push(runId);
  const run = await runRow(runId);
  assert.deepEqual([run.customerBudgetCents, run.internalCapCents], [PRICE.RECON, 1_992]);
  assert.deepEqual(run.briefingPlan, { thresholds: [50], version: 1 });
  assert.equal(await heldOf(customer.user.id), PRICE.RECON);
});
