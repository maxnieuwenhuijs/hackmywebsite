// A free retest queued before that offer ended on 9 December 2026 (src/lib/retests.ts) stays what it was: free to
// the end, and linked to its test in the staff run file. Nothing in the app starts one any more, and no text
// offers one (tests/unit/runs-no-retest.test.mjs).

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { waitForApp } from "../support/http.mjs";
import { assertBooks } from "../support/money.mjs";
import { PRICE, adminClient, cancelAsCustomer, claimRun, closeRuns, drainQueue, queuedRetest, runCustomer, seededWorker, textOf, uploadReport } from "../support/runs.mjs";

const worker = seededWorker();
const created = [];

before(async () => {
  await waitForApp();
});

after(async () => {
  await closeRuns(created);
  await disconnect();
});

const ledgerOfRun = (runId) => prisma.ledgerEntry.findMany({ where: { runId } });
const walletOf = (userId) => prisma.wallet.findUniqueOrThrow({ where: { userId } });
const textAt = async (client, path) => textOf(await (await client.get(path)).text());

/** A completed Pentest of this customer, and its free retest waiting in the queue. */
async function oldRetest(customer) {
  const finishedAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  const original = await prisma.run.create({
    data: {
      userId: customer.user.id,
      domainId: customer.domain.id,
      url: `https://${customer.domain.hostname}/`,
      host: customer.domain.hostname,
      tier: "PENTEST",
      mode: "PENTEST",
      engine: "SWARM",
      status: "COMPLETE",
      customerBudgetCents: PRICE.PENTEST,
      internalCapCents: Math.floor(PRICE.PENTEST / 12.5),
      internalCostCents: 1_000,
      chargedCents: PRICE.PENTEST,
      startedAt: new Date(finishedAt.getTime() - 60 * 60 * 1000),
      finishedAt,
      briefingPlan: { thresholds: [33, 66], version: 1 },
    },
  });
  const retest = await queuedRetest(original);
  created.push(original.id, retest.id);
  return { original, retest };
}

test("a retest queued before the offer ended stays free to the end, and staff still see its links", async () => {
  await drainQueue();
  const customer = await runCustomer({ prefix: "retest-old", balanceCents: 5_000 });
  const { original, retest } = await oldRetest(customer);

  // The customer's page: free, nothing held, nothing charged.
  const waiting = await textAt(customer.client, `/assessments/${retest.id}`);
  assert.match(waiting, /Price sell Free nothing held/);
  assert.match(waiting, /Budget used payments €0\.00 nothing is charged for this run/);
  assert.ok(waiting.includes("This run has not started. Cancelling it costs nothing."));
  assert.ok(!waiting.includes("full hold"), "no hold to speak of");

  // The lists say Free.
  const row = (await (await customer.client.get("/assessments")).text()).split(/<tr\b/i).find((part) => part.includes(`href="/assessments/${retest.id}"`));
  assert.ok(textOf(`<tr${row}`).includes("Free"), "the list says it is free");
  assert.match(await textAt(customer.client, "/dashboard"), /Pentest · Free/);

  // Staff see the link both ways in the run file, and the list and the export say it is free.
  const admin = await adminClient();
  const retestFile = await textAt(admin, `/admin/runs/${retest.id}`);
  assert.ok(retestFile.includes(`Free retest of run ${original.id}`), "the staff file of the retest names its test");
  assert.ok(retestFile.includes("Free retest: nothing held or charged."));
  assert.ok((await textAt(admin, `/admin/runs/${original.id}`)).includes(`Its free retest is run ${retest.id}`), "the staff file of the test names its retest");
  assert.match(await textAt(admin, `/admin/runs?q=${retest.id}`), /free retest/);
  const exported = await (await admin.get(`/admin/runs/${retest.id}/export`)).json();
  assert.equal(exported.run.retestOf.runId, original.id);

  // The worker runs it at the depth of the test it retests. 3,000 cents of internal cost is a meter of 37%.
  const claim = await claimRun(worker, retest.id);
  assert.equal(claim.run.customerBudgetCents, PRICE.PENTEST);
  assert.equal(claim.run.internalCapCents, 7_920);
  const progress = await worker.progress(retest.id, { internalCostCents: 3_000 });
  assert.deepEqual([progress.status, progress.body.spentPct], [200, 37]);
  assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: retest.id } })).chargedCents, 0);
  const working = await textAt(customer.client, `/assessments/${retest.id}`);
  assert.match(working, /Budget used payments €0\.00 nothing is charged for this run/);
  assert.ok(working.includes("37% of cap"), "the bar follows its cost");
  assert.ok(working.includes("The worker stops within ten minutes. Stopping it costs nothing."));

  // Complete coverage and nothing found: for a paid Pentest this would charge and credit. Here nothing moves.
  assert.equal((await uploadReport(worker, retest.id, claim.reportKey)).status, 200);
  const done = await worker.complete(retest.id, { status: "COMPLETE", internalCostCents: 3_200, coverage: { complete: true }, findings: [] });
  assert.deepEqual([done.status, done.body.status, done.body.chargedCents], [200, "COMPLETE", 0]);
  const finished = await prisma.run.findUniqueOrThrow({ where: { id: retest.id } });
  assert.deepEqual([finished.status, finished.chargedCents, finished.cleanCert], ["COMPLETE", 0, true]);
  assert.deepEqual(await ledgerOfRun(retest.id), [], "no hold, no release, no charge, no credit");
  assert.equal(await prisma.refund.count({ where: { runId: retest.id } }), 0, "nothing to review");
  assert.equal(await prisma.notification.count({ where: { userId: customer.user.id, kind: { in: ["clean_credit", "clean_credit_review"] } } }), 0);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [5_000, 0]);
  await assertBooks(customer.user.id, "after the old retest");
  assert.ok((await textAt(customer.client, `/assessments/${retest.id}`)).includes("Nothing was charged for this run, so there was nothing to credit back."));
});

test("cancelling a retest queued before the offer ended costs nothing, while it waits and while it runs", async () => {
  await drainQueue();
  const customer = await runCustomer({ prefix: "retest-cancel", balanceCents: 5_000 });

  // While it waits: it ends at once and nothing moves.
  const { retest: waiting } = await oldRetest(customer);
  const cancelled = await cancelAsCustomer(customer.client, waiting.id);
  assert.match(cancelled.location || "", /\?cancel=done$/);
  const ended = await prisma.run.findUniqueOrThrow({ where: { id: waiting.id } });
  assert.deepEqual([ended.status, ended.chargedCents], ["CANCELLED", 0]);
  assert.deepEqual(await ledgerOfRun(ended.id), []);
  const page = await textAt(customer.client, `/assessments/${ended.id}?cancel=done`);
  assert.ok(page.includes("The assessment was cancelled before it started. Nothing was charged."));
  assert.ok(!page.includes("hold is back"), "no hold to give back");
  const notice = await prisma.notification.findFirstOrThrow({ where: { userId: customer.user.id, kind: "cancelled" }, orderBy: { createdAt: "desc" } });
  assert.ok(notice.body.startsWith("The run was cancelled. Nothing was charged."), notice.body);
  assert.doesNotMatch(notice.body, /hold|wallet/i, notice.body);

  // While it runs: the stop costs nothing.
  const { retest: running } = await oldRetest(customer);
  await claimRun(worker, running.id);
  assert.equal((await worker.progress(running.id, { internalCostCents: 2_000 })).status, 200);
  const stop = await cancelAsCustomer(customer.client, running.id);
  assert.match(stop.location || "", /\?cancel=(requested|stopped)$/);
  const confirmed = await worker.complete(running.id, { status: "CANCELLED", internalCostCents: 2_000 });
  assert.deepEqual([confirmed.status, confirmed.body.chargedCents], [200, 0]);
  assert.deepEqual(await ledgerOfRun(running.id), []);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [5_000, 0]);
  await assertBooks(customer.user.id, "after two cancelled retests");
});
