// The free retest ended on 9 December 2026, by decision of the owner (src/lib/retests.ts).
//
// A completed Pentest or Deep test used to include one free retest. Now no package includes one, no page offers
// one, and there is no form or server action that starts one: a form from a page opened before the change is
// refused and queues nothing. A retest queued before the offer ended stays what it was: free to the end, linked
// to its test in the staff run file, with texts that do not offer a new one.

import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { assertBooks } from "../support/money.mjs";
import {
  PRICE,
  adminClient,
  cancelAsCustomer,
  claimRun,
  closeRuns,
  drainQueue,
  mustQueue,
  queuedRetest,
  runCustomer,
  seededWorker,
  textOf,
  uploadReport,
} from "../support/runs.mjs";

const worker = seededWorker();
const created = [];
const DAY = 24 * 60 * 60 * 1000;
const FINDING = { title: "Invoice of another account is readable", severity: "high", status: "confirmed", endpoint: "/api/invoices/7" };

before(async () => {
  await waitForApp();
});

after(async () => {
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

/** The table row of a run in a list, as text. */
function rowOf(html, runId) {
  const row = html.split(/<tr\b/i).find((part) => part.includes(`href="/assessments/${runId}"`));
  return row ? textOf(`<tr${row}`) : "";
}

/** A test that ended without the worker, to set the scene. */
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
      findings: [FINDING],
    },
  });
  created.push(run.id);
  return run;
}

/** A retest as it was queued before the offer ended (tests/support/runs.mjs). */
async function oldRetest(original) {
  const retest = await queuedRetest(original);
  created.push(retest.id);
  return retest;
}

// ----------------------------------------------------------------- no offer

test("a completed Pentest offers no retest: no card, no form and no word of one, for the customer or for staff", async () => {
  // The test completes through the worker API, as it would in production.
  await drainQueue();
  const customer = await runCustomer({ prefix: "retest-gone", balanceCents: PRICE.PENTEST });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id, tier: "PENTEST" });
  created.push(runId);
  const claim = await claimRun(worker, runId);
  assert.equal((await uploadReport(worker, runId, claim.reportKey)).status, 200);
  const done = await worker.complete(runId, { status: "COMPLETE", internalCostCents: 1_000, coverage: { complete: true }, findings: [FINDING] });
  assert.deepEqual([done.status, done.body.status, done.body.chargedCents], [200, "COMPLETE", PRICE.PENTEST]);

  const page = await view(customer.client, `/assessments/${runId}`);
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.html, /data-retest|data-start-retest|name="statementVersion"/, "no retest card and no retest form");
  assert.doesNotMatch(page.text, /retest/i, "the page names no retest");

  // A Deep test completed long ago shows none either.
  const deep = await finishedTest(customer, { tier: "DEEP", finishedAt: new Date(Date.now() - 2 * DAY) });
  const deepPage = await view(customer.client, `/assessments/${deep.id}`);
  assert.doesNotMatch(deepPage.html, /data-retest|data-start-retest/);
  assert.doesNotMatch(deepPage.text, /retest/i);

  // The staff run file has no retest row for a run without one.
  const admin = await adminClient();
  const file = await view(admin, `/admin/runs/${runId}`);
  assert.equal(file.status, 200);
  assert.doesNotMatch(file.text, /retest/i, "the run file says nothing of a retest");
  const exported = await (await admin.get(`/admin/runs/${runId}/export`)).json();
  assert.equal(exported.run.retestOf, null);
  assert.equal(exported.run.retest, null);
  assert.ok(!("retestUntil" in exported.run), "the export has no retest deadline");
  await assertBooks(customer.user.id);
});

test("the package cards, the new-test page and the home page name no retest", async () => {
  const customer = await runCustomer({ prefix: "retest-copy", balanceCents: 0 });
  const html = await (await customer.client.get("/assessments/new")).text();
  const card = (tier) => textOf(html.match(new RegExp(`<label\\b[^>]*data-package="${tier}"[^>]*>[\\s\\S]*?</label>`, "i"))?.[0] ?? "");
  for (const tier of ["RECON", "PENTEST", "DEEP"]) {
    assert.ok(card(tier), `the ${tier} card is on the page`);
    assert.doesNotMatch(card(tier), /retest|30 days/i, `the ${tier} card offers no retest`);
  }
  assert.ok(card("PENTEST").includes("Sealed final report"), "the Pentest card keeps what it includes");
  assert.doesNotMatch(textOf(html), /retest/i, "nor does the rest of the page");

  const home = await view(new Client(), "/");
  assert.equal(home.status, 200);
  assert.doesNotMatch(home.text, /retest/i, "the home page names no retest");
  assert.ok(home.text.includes("One fixed price per test, excluding VAT. A test never costs more than its price."));
  assert.ok(home.text.includes("One fixed price per test, excluding VAT:"), "the FAQ answer about the cost");
});

// --------------------------------------------------- a form from before

test("a retest form from a page opened before the change is refused and queues nothing", async () => {
  const customer = await runCustomer({ prefix: "retest-stale", balanceCents: 0 });
  const original = await finishedTest(customer, { finishedAt: new Date(Date.now() - 2 * DAY) });
  const runsBefore = await prisma.run.count({ where: { userId: customer.user.id } });
  const since = new Date(Date.now() - 1000);
  // The action of the old retest form is not in this build: an id like the one that page carried.
  const goneAction = `7f${randomBytes(20).toString("hex")}`;
  const fields = () => {
    const body = new FormData();
    body.append("runId", original.id);
    body.append("statementVersion", "2026-12-03.2");
    body.append("consent", "on");
    return body;
  };

  // Without JavaScript: the form posts its action id as a field.
  const plain = fields();
  plain.append(`$ACTION_ID_${goneAction}`, "");
  const withoutJs = await customer.client.fetch(`/assessments/${original.id}`, {
    method: "POST",
    headers: { origin: customer.client.baseUrl, accept: "text/html,application/xhtml+xml" },
    body: plain,
  });
  await withoutJs.arrayBuffer().catch(() => undefined);
  assert.ok(withoutJs.status >= 400, `refused without JavaScript (got ${withoutJs.status})`);
  assert.equal(withoutJs.headers.get("location"), null, "no redirect to a new run");

  // With JavaScript: the page names its action in the Next-Action header.
  const withJs = await customer.client.fetch(`/assessments/${original.id}`, {
    method: "POST",
    headers: { origin: customer.client.baseUrl, accept: "text/x-component", "next-action": goneAction },
    body: fields(),
  });
  await withJs.arrayBuffer().catch(() => undefined);
  assert.ok(withJs.status >= 400, `refused with JavaScript (got ${withJs.status})`);
  assert.equal(withJs.headers.get("location"), null);

  // Nothing was queued, held or put on record as queued.
  assert.deepEqual(await retestsOf(original.id), []);
  assert.equal(await prisma.run.count({ where: { userId: customer.user.id } }), runsBefore, "no new run");
  assert.equal(await prisma.auditLog.count({ where: { action: "run.queue", userId: customer.user.id, createdAt: { gte: since } } }), 0);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [0, 0]);

  // The page itself still opens, without a retest form.
  const page = await view(customer.client, `/assessments/${original.id}`);
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.html, /data-start-retest/);
});

// ------------------------------------------------ a retest queued before

test("a retest queued before the offer ended stays free to the end, and staff still see its links", async () => {
  await drainQueue();
  const customer = await runCustomer({ prefix: "retest-old", balanceCents: 5_000 });
  const original = await finishedTest(customer, { finishedAt: new Date(Date.now() - 2 * DAY) });
  const retest = await oldRetest(original);

  // The customer's page: free, nothing held, nothing charged, and no word of a retest.
  const waiting = await view(customer.client, `/assessments/${retest.id}`);
  assert.equal(waiting.status, 200);
  assert.match(waiting.text, /Price Free nothing held/);
  assert.match(waiting.text, /Charged €0\.00 nothing is charged for this run/);
  assert.ok(waiting.text.includes("This run has not started. Cancelling it costs nothing."));
  assert.ok(!waiting.text.includes("full hold"), "no hold to speak of");
  assert.doesNotMatch(waiting.text, /retest/i);

  // The lists say Free.
  assert.ok(rowOf((await view(customer.client, "/assessments")).html, retest.id).includes("Free"), "the list says it is free");
  assert.match((await view(customer.client, "/dashboard")).text, /Pentest · Free/);

  // Staff see the link both ways in the run file, and the list and the export say it is free.
  const admin = await adminClient();
  const retestFile = textOf(await (await admin.get(`/admin/runs/${retest.id}`)).text());
  assert.ok(retestFile.includes(`Free retest of run ${original.id}`), "the staff file of the retest names its test");
  assert.ok(retestFile.includes("Free retest: nothing held or charged."));
  const originalFile = textOf(await (await admin.get(`/admin/runs/${original.id}`)).text());
  assert.ok(originalFile.includes(`Its free retest is run ${retest.id}`), "the staff file of the test names its retest");
  assert.match(textOf(await (await admin.get(`/admin/runs?q=${retest.id}`)).text()), /free retest/);
  const exported = await (await admin.get(`/admin/runs/${retest.id}/export`)).json();
  assert.equal(exported.run.retestOf.runId, original.id);

  // The worker runs it at the depth of the test it retests. 3,000 cents of internal cost is a meter of 37%.
  const claim = await claimRun(worker, retest.id);
  assert.equal(claim.run.customerBudgetCents, PRICE.PENTEST);
  assert.equal(claim.run.internalCapCents, 7_920);
  const progress = await worker.progress(retest.id, { internalCostCents: 3_000 });
  assert.equal(progress.status, 200);
  assert.equal(progress.body.spentPct, 37);
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: retest.id } })).chargedCents, 0);
  const working = await view(customer.client, `/assessments/${retest.id}`);
  assert.match(working.text, /Charged €0\.00 nothing is charged for this run/);
  assert.ok(working.text.includes("37% of cap"), "the bar follows its cost");
  assert.ok(working.text.includes("The worker stops within ten minutes. Stopping it costs nothing."));
  assert.doesNotMatch(working.text, /retest/i);

  // Complete coverage and nothing found: for a paid Pentest this would charge and credit. Here nothing moves.
  assert.equal((await uploadReport(worker, retest.id, claim.reportKey)).status, 200);
  const done = await worker.complete(retest.id, { status: "COMPLETE", internalCostCents: 3_200, coverage: { complete: true }, findings: [] });
  assert.equal(done.status, 200);
  assert.deepEqual([done.body.status, done.body.chargedCents], ["COMPLETE", 0]);
  const finished = await prisma.run.findUniqueOrThrow({ where: { id: retest.id } });
  assert.deepEqual([finished.status, finished.chargedCents, finished.cleanCert], ["COMPLETE", 0, true]);
  assert.deepEqual(await ledgerOfRun(retest.id), [], "no hold, no release, no charge, no credit");
  assert.equal(await prisma.refund.count({ where: { runId: retest.id } }), 0, "nothing to review");
  assert.equal(await prisma.notification.count({ where: { userId: customer.user.id, kind: { in: ["clean_credit", "clean_credit_review"] } } }), 0);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [5_000, 0]);
  await assertBooks(customer.user.id, "after the old retest");

  const page = await view(customer.client, `/assessments/${retest.id}`);
  assert.ok(page.text.includes("Nothing was charged for this run, so there was nothing to credit back."));
  assert.doesNotMatch(page.html, /data-retest|data-start-retest/, "a finished retest offers no retest of its own");
  assert.doesNotMatch(page.text, /retest/i);
  assert.equal((await retestsOf(retest.id)).length, 0);
});

test("cancelling a retest queued before the offer ended costs nothing, while it waits and while it runs", async () => {
  await drainQueue();
  const customer = await runCustomer({ prefix: "retest-cancel", balanceCents: 5_000 });

  // While it waits: it ends at once and nothing moves.
  const waiting = await oldRetest(await finishedTest(customer));
  const cancelled = await cancelAsCustomer(customer.client, waiting.id);
  assert.match(cancelled.location || "", /\?cancel=done$/);
  const ended = await prisma.run.findUniqueOrThrow({ where: { id: waiting.id } });
  assert.deepEqual([ended.status, ended.chargedCents], ["CANCELLED", 0]);
  assert.deepEqual(await ledgerOfRun(ended.id), []);
  const page = await view(customer.client, `/assessments/${ended.id}?cancel=done`);
  assert.ok(page.text.includes("The assessment was cancelled before it started. Nothing was charged."));
  assert.ok(!page.text.includes("hold is back"), "no hold to give back");
  assert.doesNotMatch(page.text, /retest/i);
  const notice = await prisma.notification.findFirstOrThrow({ where: { userId: customer.user.id, kind: "cancelled" }, orderBy: { createdAt: "desc" } });
  assert.ok(notice.body.startsWith("The run was cancelled. Nothing was charged."), notice.body);
  assert.doesNotMatch(notice.body, /retest|hold|wallet/i, notice.body);

  // While it runs: the stop costs nothing.
  const running = await oldRetest(await finishedTest(customer));
  await claimRun(worker, running.id);
  assert.equal((await worker.progress(running.id, { internalCostCents: 2_000 })).status, 200);
  const stop = await cancelAsCustomer(customer.client, running.id);
  assert.match(stop.location || "", /\?cancel=(requested|stopped)$/);
  const confirmed = await worker.complete(running.id, { status: "CANCELLED", internalCostCents: 2_000 });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.chargedCents, 0);
  assert.deepEqual(await ledgerOfRun(running.id), []);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [5_000, 0]);
  await assertBooks(customer.user.id, "after two cancelled retests");
});
