// The free retest included with a Pentest and a Deep test (phase 2 of the fixed packages, src/lib/retests.ts).
//
// A completed Pentest or Deep test can be tested once more, within 30 days after it completed: the same domain
// and the same package, started from the page of that test. The retest needs a valid ownership proof and a new
// authorization at that moment. Nothing is held and nothing is charged for it, whatever its result. One test has
// one retest: a second form, ten forms at the same moment and a retest of the retest get no second one. The
// retest and its test link to each other, on the customer's pages and in the staff run file.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { waitForApp } from "../support/http.mjs";
import { assertBooks } from "../support/money.mjs";
import {
  PRICE,
  adminClient,
  cancelAsCustomer,
  captureForm,
  claimRun,
  closeRuns,
  drainQueue,
  mustQueue,
  postForm,
  runCustomer,
  seededWorker,
  textOf,
  uploadReport,
} from "../support/runs.mjs";

const worker = seededWorker();
const created = [];
const flags = [];
const DAY = 24 * 60 * 60 * 1000;
const RETEST_LINE = "One free retest of the same domain, started within 30 days after the test completes";

before(async () => {
  await waitForApp();
});

after(async () => {
  await prisma.abuseFlag.deleteMany({ where: { id: { in: flags } } });
  await closeRuns(created);
  await disconnect();
});

const ledgerOfRun = (runId) => prisma.ledgerEntry.findMany({ where: { runId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const walletOf = (userId) => prisma.wallet.findUniqueOrThrow({ where: { userId } });
const retestsOf = (runId) => prisma.run.findMany({ where: { retestOfRunId: runId } });

async function view(client, path) {
  const response = await client.get(path);
  const html = await response.text();
  return { status: response.status, html, text: textOf(html) };
}

/** The retest card of a run page: its state (data-retest) and its HTML. */
function retestCard(html) {
  const card = html.match(/<section\b[^>]*data-retest="([^"]+)"[^>]*>[\s\S]*?<\/section>/i);
  return card ? { state: card[1], html: card[0], text: textOf(card[0]) } : null;
}

/** "2 January 2027 at 14:05 UTC", as the card names the last moment of the retest. */
function moment(date) {
  const day = date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
  return `${day} at ${time} UTC`;
}

/** A test that ended without the worker, to set the scene (the retest itself always goes through the app). */
async function finishedTest(customer, { tier = "PENTEST", status = "COMPLETE", finishedAt = new Date() } = {}) {
  const run = await prisma.run.create({
    data: {
      userId: customer.user.id,
      domainId: customer.domain.id,
      url: `https://${customer.domain.hostname}/`,
      host: customer.domain.hostname,
      tier,
      mode: tier === "RECON" ? "RECON" : "PENTEST",
      engine: "SWARM",
      status,
      customerBudgetCents: PRICE[tier],
      internalCapCents: Math.floor(PRICE[tier] / 12.5),
      internalCostCents: 1_000,
      chargedCents: PRICE[tier],
      startedAt: new Date(finishedAt.getTime() - 60 * 60 * 1000),
      finishedAt,
      briefingPlan: { thresholds: tier === "RECON" ? [50] : tier === "PENTEST" ? [33, 66] : [25, 50, 75], version: 1 },
      findings: [{ title: "Invoice of another account is readable", severity: "high", status: "confirmed", endpoint: "/api/invoices/7" }],
    },
  });
  created.push(run.id);
  return run;
}

/**
 * Submit the retest form on the page of `runId` as this customer. Returns { status, location, runId, error }:
 * runId is the run the answer leads to, error the ?retest= code when the retest was refused.
 */
async function startRetest(customer, runId, fields = { consent: true }) {
  const result = await customer.client.submitActionForm(`/assessments/${runId}`, "data-start-retest", fields);
  return answer(result);
}

function answer(result) {
  const location = result.location || "";
  const error = location.includes("retest=") ? new URL(location, TEST.appUrl).searchParams.get("retest") : null;
  const target = location.match(/\/assessments\/([a-z0-9]+)(?:$|[?#])/)?.[1] ?? null;
  return { status: result.status, location, runId: error ? null : target, error };
}

// ----------------------------------------------------------------- the offer

test("a completed Pentest offers one free retest for 30 days; a Quick scan, a test that ended early and a retest offer none", async () => {
  // The test completes through the worker API, as it would in production.
  await drainQueue();
  const customer = await runCustomer({ prefix: "retest-offer", balanceCents: PRICE.PENTEST });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id, tier: "PENTEST" });
  created.push(runId);
  const claim = await claimRun(worker, runId);
  assert.equal((await uploadReport(worker, runId, claim.reportKey)).status, 200);
  const done = await worker.complete(runId, {
    status: "COMPLETE",
    internalCostCents: 1_000,
    coverage: { complete: true },
    findings: [{ title: "Invoice of another account is readable", severity: "high", status: "confirmed", endpoint: "/api/invoices/7" }],
  });
  assert.deepEqual([done.status, done.body.status, done.body.chargedCents], [200, "COMPLETE", PRICE.PENTEST]);
  const run = await prisma.run.findUniqueOrThrow({ where: { id: runId } });

  const card = retestCard((await view(customer.client, `/assessments/${runId}`)).html);
  assert.equal(card?.state, "available", "the card offers the retest");
  assert.ok(card.text.includes("One free retest is included with this Pentest"), card.text);
  assert.ok(card.text.includes("Nothing is held and nothing is charged."));
  assert.ok(card.text.includes(`Start it before ${moment(new Date(run.finishedAt.getTime() + 30 * DAY))}.`), "the last moment is 30 days after completion");
  assert.ok(card.text.includes("It needs a valid ownership proof of the domain and your authorization again, and it is the one retest of this test."));
  assert.match(card.html, /<form\b[^>]*data-start-retest/);
  assert.match(card.html, /name="consent"/);
  assert.ok(!card.html.includes('name="consentDeep"'), "a Pentest retest has one consent box");
  assert.ok(card.text.includes("I authorize hackmywebsite.ai to run this free retest against that domain and its www host"));

  // Staff see the same offer in the run file.
  const admin = await adminClient();
  const file = textOf(await (await admin.get(`/admin/runs/${runId}`)).text());
  assert.ok(file.includes("Not used. The customer can start the free retest until"), "the staff run file says the retest is open");

  // No offer for a Quick scan, for a Pentest that ended early, or on a page of a run without a package retest.
  const quick = await finishedTest(customer, { tier: "RECON" });
  const partial = await finishedTest(customer, { tier: "PENTEST", status: "PARTIAL" });
  for (const other of [quick, partial]) {
    assert.equal(retestCard((await view(customer.client, `/assessments/${other.id}`)).html), null, `${other.tier} ${other.status}: no retest`);
  }
  await assertBooks(customer.user.id);
});

// ------------------------------------------------------------- starting one

test("starting the retest asks for the authorization again, holds nothing, charges nothing and links both ways", async () => {
  const customer = await runCustomer({ prefix: "retest-start", balanceCents: 5_000 });
  const original = await finishedTest(customer, { finishedAt: new Date(Date.now() - 2 * DAY) });
  const form = await captureForm(customer.client, `/assessments/${original.id}`, "data-start-retest");
  const version = form.html.match(/name="statementVersion" value="([^"]+)"/)?.[1];
  assert.match(version ?? "", /^\d{4}-\d{2}-\d{2}\.\d+$/);

  // Without the box nothing is queued, and the card says why.
  const refused = await startRetest(customer, original.id, {});
  assert.deepEqual([refused.status, refused.error], [303, "consent"]);
  assert.equal((await retestsOf(original.id)).length, 0);
  const told = retestCard((await view(customer.client, `/assessments/${original.id}?retest=consent`)).html);
  assert.ok(told.text.includes("Tick the authorization box to start the retest."));

  const since = new Date(Date.now() - 1000);
  const started = await startRetest(customer, original.id);
  assert.equal(started.status, 303);
  assert.ok(started.runId && started.runId !== original.id, `the answer leads to the retest (got ${started.location})`);
  created.push(started.runId);

  const retest = await prisma.run.findUniqueOrThrow({ where: { id: started.runId } });
  assert.deepEqual(
    [retest.retestOfRunId, retest.status, retest.tier, retest.mode, retest.host, retest.domainId, retest.customerBudgetCents, retest.internalCapCents, retest.chargedCents],
    [original.id, "QUEUED", "PENTEST", "PENTEST", original.host, original.domainId, PRICE.PENTEST, 7_920, 0],
    "the same domain and package, with the depth of the test it retests",
  );
  assert.deepEqual(retest.briefingPlan, { thresholds: [33, 66], version: 1 });

  // No money moves: no hold, no ledger row, the wallet as it was.
  assert.deepEqual(await ledgerOfRun(retest.id), []);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [5_000, 0]);
  await assertBooks(customer.user.id, "after the retest was queued");

  // A new authorization, with the retest's own words, given now.
  const authorization = await prisma.runAuthorization.findUniqueOrThrow({ where: { runId: retest.id } });
  assert.equal(authorization.statementVersion, version);
  assert.match(authorization.statement, /run this free retest against that domain/);
  assert.match(authorization.statement, /the retest costs nothing and nothing is held for it/);
  assert.match(authorization.statement, /it is the one retest included with that test/);
  assert.equal(authorization.aggressive, false);
  assert.ok(authorization.acceptedAt >= since, "accepted at the moment of the retest");
  assert.ok(authorization.ownershipProofId, "with the ownership proof of that moment");
  const queuedRow = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.queue", target: `run:${retest.id}` } });
  assert.equal(queuedRow.meta.retestOf, original.id);
  assert.equal(queuedRow.meta.budgetCents, 0);

  const notice = await prisma.notification.findFirstOrThrow({ where: { userId: customer.user.id, kind: "queued" }, orderBy: { createdAt: "desc" } });
  assert.equal(notice.title, "Retest queued");
  assert.ok(notice.body.startsWith(`Your free retest of ${original.host} is in the queue.`), notice.body);
  assert.ok(notice.body.includes("so nothing is held or charged"), notice.body);

  // The customer sees the link both ways.
  const used = retestCard((await view(customer.client, `/assessments/${original.id}`)).html);
  assert.equal(used.state, "used");
  assert.ok(used.html.includes(`href="/assessments/${retest.id}"`), "the test links to its retest");
  assert.ok(used.text.includes("The one free retest of this test was started on"));
  assert.ok(!used.html.includes("data-start-retest"), "no second form");

  const retestPage = await view(customer.client, `/assessments/${retest.id}`);
  const of = retestCard(retestPage.html);
  assert.equal(of.state, "of");
  assert.ok(of.html.includes(`href="/assessments/${original.id}"`), "the retest links to its test");
  assert.ok(of.text.includes(`This is the free retest of your Pentest of ${original.host}`));
  assert.ok(of.text.includes("Nothing is held or charged for it, also when it is cancelled or ends early"));
  assert.match(retestPage.text, /Price Free retest included with an earlier test/);
  assert.match(retestPage.text, /Charged €0\.00 nothing is charged for a retest/);
  assert.ok(retestPage.text.includes("This retest has not started. Cancelling it costs nothing, and it uses the one free retest of its test."));
  assert.ok(!retestPage.text.includes("full hold"), "a retest has no hold to speak of");

  // And in the lists.
  assert.match((await view(customer.client, "/assessments")).text, /free retest/);
  assert.match((await view(customer.client, "/dashboard")).text, /Pentest · free retest/);

  // Staff see the link both ways in the run file, and the list says it is free.
  const admin = await adminClient();
  const retestFile = textOf(await (await admin.get(`/admin/runs/${retest.id}`)).text());
  assert.ok(retestFile.includes(`Free retest of run ${original.id}`), "the staff file of the retest names its test");
  assert.ok(retestFile.includes("Free retest: nothing held or charged."));
  const originalFile = textOf(await (await admin.get(`/admin/runs/${original.id}`)).text());
  assert.ok(originalFile.includes(`Its free retest is run ${retest.id}`), "the staff file of the test names its retest");
  const list = textOf(await (await admin.get(`/admin/runs?q=${retest.id}`)).text());
  assert.match(list, /free retest/);
  const exported = await (await admin.get(`/admin/runs/${retest.id}/export`)).json();
  assert.equal(exported.run.retestOf.runId, original.id);
});

// --------------------------------------------------------- free to the end

test("a retest is free to the end: the meter runs on its cost, its charge stays at zero, and a clean result credits nothing", async () => {
  await drainQueue();
  const customer = await runCustomer({ prefix: "retest-free", balanceCents: 5_000 });
  const original = await finishedTest(customer);
  const started = await startRetest(customer, original.id);
  assert.ok(started.runId, started.location);
  created.push(started.runId);
  const runId = started.runId;

  const claim = await claimRun(worker, runId);
  assert.equal(claim.run.customerBudgetCents, PRICE.PENTEST, "the swarm gets the depth of the test it retests");
  assert.equal(claim.run.internalCapCents, 7_920);
  // 3,000 cents of internal cost is a meter of €375.00, 37% of the Pentest's price: the customer is charged nothing.
  const progress = await worker.progress(runId, { internalCostCents: 3_000 });
  assert.equal(progress.status, 200);
  assert.equal(progress.body.spentPct, 37);
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: runId } })).chargedCents, 0);
  const working = await view(customer.client, `/assessments/${runId}`);
  assert.match(working.text, /Charged €0\.00 nothing is charged for a retest/);
  assert.ok(working.text.includes("37% of cap"), "the bar follows the cost of the retest");
  assert.ok(working.text.includes("Stopping the retest costs nothing, and it uses the one free retest of its test."));

  assert.equal((await uploadReport(worker, runId, claim.reportKey)).status, 200);
  // Complete coverage and nothing found: for a paid Pentest this would charge €990.00 and send €975.00 to review.
  const done = await worker.complete(runId, { status: "COMPLETE", internalCostCents: 3_200, coverage: { complete: true }, findings: [] });
  assert.equal(done.status, 200);
  assert.deepEqual([done.body.status, done.body.chargedCents], ["COMPLETE", 0]);
  const finished = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
  assert.deepEqual([finished.status, finished.chargedCents, finished.internalCostCents, finished.cleanCert], ["COMPLETE", 0, 3_200, true]);
  assert.deepEqual(await ledgerOfRun(runId), [], "no hold, no release, no charge, no credit");
  assert.equal(await prisma.refund.count({ where: { runId } }), 0, "nothing to review");
  assert.equal(await prisma.notification.count({ where: { userId: customer.user.id, kind: { in: ["clean_credit", "clean_credit_review"] } } }), 0);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [5_000, 0]);
  await assertBooks(customer.user.id, "after the free retest");

  const page = await view(customer.client, `/assessments/${runId}`);
  assert.match(page.text, /Charged €0\.00 nothing is charged for a retest/);
  assert.ok(page.text.includes("Nothing was charged for this run, so there was nothing to credit back."), "the clean card does not speak of a credit");
  assert.equal(retestCard(page.html).state, "of", "a completed retest offers no retest of its own");
});

// --------------------------------------------------------- one per purchase

test("one test, one retest: ten forms at the same moment, a form sent again and a retest of the retest get no second one", async () => {
  const customer = await runCustomer({ prefix: "retest-once", balanceCents: 0 });
  const original = await finishedTest(customer);
  const form = await captureForm(customer.client, `/assessments/${original.id}`, "data-start-retest");

  // Ten presses at the same moment: one retest, and every answer leads to it.
  const answers = (await Promise.all(Array.from({ length: 10 }, () => postForm(customer.client, form, { consent: true })))).map(answer);
  const retests = await retestsOf(original.id);
  assert.equal(retests.length, 1, "exactly one retest for one test");
  created.push(retests[0].id);
  for (const one of answers) {
    assert.equal(one.status, 303, one.location);
    assert.equal(one.runId, retests[0].id, `every answer leads to the one retest (got ${one.location})`);
  }

  // The same form later, from a page that was still open: the retest that exists, not a new one.
  const again = answer(await postForm(customer.client, form, { consent: true }));
  assert.equal(again.runId, retests[0].id);
  assert.equal((await retestsOf(original.id)).length, 1);

  // The retest itself has no retest, also not when its id is posted with a forged form.
  await prisma.run.update({ where: { id: retests[0].id }, data: { status: "COMPLETE", finishedAt: new Date(), cleanCert: false } });
  assert.equal(retestCard((await view(customer.client, `/assessments/${retests[0].id}`)).html).state, "of");
  const ofRetest = answer(await postForm(customer.client, form, { consent: true, runId: retests[0].id }));
  assert.equal(ofRetest.error, "not-included");
  assert.equal((await retestsOf(retests[0].id)).length, 0);

  // Nor does a Quick scan.
  const quick = await finishedTest(customer, { tier: "RECON" });
  const ofQuick = answer(await postForm(customer.client, form, { consent: true, runId: quick.id }));
  assert.equal(ofQuick.error, "not-included");
  assert.equal((await retestsOf(quick.id)).length, 0);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [0, 0]);
});

// --------------------------------------------------- the 30 days and the proof

test("the retest can start within 30 days after completion, and only with a valid ownership proof of the domain", async () => {
  const customer = await runCustomer({ prefix: "retest-window", balanceCents: 0 });
  const open = await finishedTest(customer, { finishedAt: new Date(Date.now() - 29 * DAY) });
  const late = await finishedTest(customer, { finishedAt: new Date(Date.now() - 31 * DAY) });
  const form = await captureForm(customer.client, `/assessments/${open.id}`, "data-start-retest");

  const expired = retestCard((await view(customer.client, `/assessments/${late.id}`)).html);
  assert.equal(expired.state, "expired");
  assert.ok(expired.text.includes(`could be started until ${moment(new Date(late.finishedAt.getTime() + 30 * DAY))}`), expired.text);
  assert.ok(!expired.html.includes("data-start-retest"));
  const tooLate = answer(await postForm(customer.client, form, { consent: true, runId: late.id }));
  assert.equal(tooLate.error, "expired");
  assert.equal((await retestsOf(late.id)).length, 0);

  // The proof of the domain lapses: the card says what to do, and a form from before is refused.
  await prisma.domain.update({ where: { id: customer.domain.id }, data: { expiresAt: new Date(Date.now() - DAY) } });
  const lapsed = retestCard((await view(customer.client, `/assessments/${open.id}`)).html);
  assert.equal(lapsed.state, "available");
  assert.match(lapsed.html, /data-retest-blocked="domain"/);
  assert.ok(lapsed.text.includes(`Verify ${customer.domain.hostname} again to start the retest`));
  assert.ok(!lapsed.html.includes("data-start-retest"));
  const noProof = answer(await postForm(customer.client, form, { consent: true }));
  assert.equal(noProof.error, "domain-expired");
  assert.equal((await retestsOf(open.id)).length, 0);

  // Verified again, within the 30 days: the retest starts.
  await prisma.domain.update({ where: { id: customer.domain.id }, data: { expiresAt: new Date(Date.now() + 60 * DAY) } });
  const started = await startRetest(customer, open.id);
  assert.ok(started.runId, started.location);
  created.push(started.runId);
  assert.equal((await retestsOf(open.id)).length, 1);
});

test("under an open review no retest starts, as no test does", async () => {
  const customer = await runCustomer({ prefix: "retest-review", balanceCents: 0 });
  const original = await finishedTest(customer);
  const form = await captureForm(customer.client, `/assessments/${original.id}`, "data-start-retest");
  const flag = await prisma.abuseFlag.create({ data: { userId: customer.user.id, reason: "retest test review", status: "open", createdBy: "test" } });
  flags.push(flag.id);
  const card = retestCard((await view(customer.client, `/assessments/${original.id}`)).html);
  assert.match(card.html, /data-retest-blocked="review"/);
  assert.ok(card.text.includes("This account is being reviewed. You cannot start a retest until the review is closed."));
  const refused = answer(await postForm(customer.client, form, { consent: true }));
  assert.equal(refused.error, "hold");
  assert.equal((await retestsOf(original.id)).length, 0);
  assert.ok(await prisma.auditLog.findFirst({ where: { action: "run.queue.refused", target: `user:${customer.user.id}` } }), "the refusal is audited");
});

// ------------------------------------------------------------- Deep, cancel

test("a Deep retest asks for the consent for tests that change data again, and records it", async () => {
  const customer = await runCustomer({ prefix: "retest-deep", balanceCents: 0 });
  const original = await finishedTest(customer, { tier: "DEEP" });
  const card = retestCard((await view(customer.client, `/assessments/${original.id}`)).html);
  assert.equal(card.state, "available");
  assert.match(card.html, /name="consentDeep"/);
  assert.ok(card.text.includes("For this Deep assessment I explicitly consent to tests that change data."));

  const withoutDeep = await startRetest(customer, original.id, { consent: true });
  assert.equal(withoutDeep.error, "consent-deep");
  assert.equal((await retestsOf(original.id)).length, 0);

  const started = await startRetest(customer, original.id, { consent: true, consentDeep: true });
  assert.ok(started.runId, started.location);
  created.push(started.runId);
  const retest = await prisma.run.findUniqueOrThrow({ where: { id: started.runId } });
  assert.deepEqual([retest.tier, retest.mode, retest.customerBudgetCents, retest.internalCapCents], ["DEEP", "PENTEST", PRICE.DEEP, 19_920]);
  const authorization = await prisma.runAuthorization.findUniqueOrThrow({ where: { runId: retest.id } });
  assert.equal(authorization.aggressive, true);
  assert.match(authorization.statement, /run this free retest/);
  assert.match(authorization.statement, /explicitly consent to tests that change data/);
});

test("cancelling a retest costs nothing, while it waits and while it runs, and the retest stays used", async () => {
  await drainQueue();
  const customer = await runCustomer({ prefix: "retest-cancel", balanceCents: 5_000 });

  // While it waits: it ends at once, nothing moves, and the test keeps pointing at it.
  const first = await finishedTest(customer);
  const waiting = await startRetest(customer, first.id);
  assert.ok(waiting.runId, waiting.location);
  created.push(waiting.runId);
  const cancelled = await cancelAsCustomer(customer.client, waiting.runId);
  assert.match(cancelled.location || "", /\?cancel=done$/);
  const ended = await prisma.run.findUniqueOrThrow({ where: { id: waiting.runId } });
  assert.deepEqual([ended.status, ended.chargedCents], ["CANCELLED", 0]);
  assert.deepEqual(await ledgerOfRun(ended.id), []);
  const page = await view(customer.client, `/assessments/${ended.id}?cancel=done`);
  assert.ok(page.text.includes("The retest was cancelled before it started. Nothing was charged."));
  assert.ok(!page.text.includes("hold is back"), "no hold to give back");
  const mail = await prisma.notification.findFirstOrThrow({ where: { userId: customer.user.id, kind: "cancelled" }, orderBy: { createdAt: "desc" } });
  assert.ok(mail.body.startsWith("The run was cancelled. The retest was free, so nothing was charged, and it was the one retest of its test."), mail.body);
  assert.equal(retestCard((await view(customer.client, `/assessments/${first.id}`)).html).state, "used");
  const again = await captureForm(customer.client, `/assessments/${(await finishedTest(customer)).id}`, "data-start-retest");
  const second = answer(await postForm(customer.client, again, { consent: true, runId: first.id }));
  assert.equal(second.runId, waiting.runId, "a cancelled retest is still the one retest of its test");
  assert.equal((await retestsOf(first.id)).length, 1);

  // While it runs: the stop is confirmed with a cost, and still nothing is charged.
  const other = await finishedTest(customer);
  const running = await startRetest(customer, other.id);
  assert.ok(running.runId, running.location);
  created.push(running.runId);
  await claimRun(worker, running.runId);
  assert.equal((await worker.progress(running.runId, { internalCostCents: 2_000 })).status, 200);
  const stop = await cancelAsCustomer(customer.client, running.runId);
  assert.match(stop.location || "", /\?cancel=(requested|stopped)$/);
  const confirmed = await worker.complete(running.runId, { status: "CANCELLED", internalCostCents: 2_000 });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.chargedCents, 0);
  assert.deepEqual(await ledgerOfRun(running.runId), []);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [5_000, 0]);
  await assertBooks(customer.user.id, "after two cancelled retests");
});

// -------------------------------------------------------------------- copy

test("the package cards and the form say what the code does about the retest", async () => {
  const customer = await runCustomer({ prefix: "retest-copy", balanceCents: 0 });
  const html = await (await customer.client.get("/assessments/new")).text();
  const card = (tier) => textOf(html.match(new RegExp(`<label\\b[^>]*data-package="${tier}"[^>]*>[\\s\\S]*?</label>`, "i"))?.[0] ?? "");
  assert.ok(card("PENTEST").includes(RETEST_LINE), "the Pentest card names its retest");
  assert.ok(card("DEEP").includes(RETEST_LINE), "the Deep card names its retest");
  assert.ok(!card("RECON").includes("retest"), "a Quick scan has none");
  assert.ok(
    textOf(html).includes(
      "A Pentest and a Deep test include one free retest of the same domain in the same package, to start from the page of the completed test within 30 days after it completes. The retest holds nothing and costs nothing.",
    ),
  );
});
