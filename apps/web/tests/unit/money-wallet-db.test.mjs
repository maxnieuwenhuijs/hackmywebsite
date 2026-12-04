// The wallet against the real test database (hmw_test): top-ups, holds, settlement,
// clean results, credit lots, expiry, refunds and adjustments, each also under
// concurrency. These tests call the app's own src/lib/wallet.ts in this process
// (see loadApp in tests/support/money.mjs), so they need the database but not the app.
//
// Every run these tests create is parked as PENDING_VERIFICATION in the same
// transaction that creates it: it is never in the worker queue.
// Every test ends with assertBooks(): ledger, lots and wallet agree.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { disconnect, prisma } from "../support/db.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";
import { PARKED, addLot, assertBooks, beforeRunUpdate, loadApp, noticesFor, unloadApp } from "../support/money.mjs";

const DAY = 24 * 60 * 60 * 1000;
let wallet;
/** The database client the wallet code itself uses (its own connections, not the test's). */
let appPrisma;

before(async () => {
  const app = await loadApp();
  wallet = app.wallet;
  appPrisma = app.db.prisma;
});

after(async () => {
  await unloadApp();
  await disconnect();
});

async function customer({ balanceCents = 0 } = {}) {
  const { user, domain } = await createCustomer({ email: uniqueEmail("money"), verifiedDomain: true });
  if (balanceCents) await topUp(user, balanceCents);
  return { user, domain };
}

function topUp(user, cents, providerId = `test-${randomUUID()}`) {
  return wallet.creditTopup({ userId: user.id, cents, provider: "test", providerId });
}

function hold(user, domain, cents, extra = {}) {
  return wallet.createRunWithHold({
    userId: user.id,
    domainId: domain.id,
    url: `https://${domain.hostname}/`,
    host: domain.hostname,
    tier: "RECON",
    mode: "RECON",
    aggressive: false,
    customerBudgetCents: cents,
    internalCapCents: Math.floor(cents / 12.5),
    ...PARKED,
    ...extra,
  });
}

function settle(run, input) {
  return wallet.settleRun({ runId: run.id, source: "worker", internalCostCents: 0, ...input });
}

const rejectedWith = (code) => (error) => error?.name === "WalletError" && error.code === code;

// ------------------------------------------------------------------- top-ups

test("a top-up adds the balance, a 42-day lot tied to the payment and one TOPUP row", async () => {
  const { user } = await customer();
  const before = Date.now();
  const payment = await topUp(user, 5000);
  assert.equal(payment.status, "PAID");

  const state = await assertBooks(user.id);
  assert.deepEqual({ balance: state.balanceCents, held: state.heldCents }, { balance: 5000, held: 0 });
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents, row.balanceAfterCents]), [["TOPUP", 5000, 5000]]);
  assert.equal(state.lots.length, 1);
  assert.deepEqual(
    { cents: state.lots[0].cents, left: state.lots[0].remainingCents, source: state.lots[0].source, paymentId: state.lots[0].paymentId },
    { cents: 5000, left: 5000, source: "test", paymentId: payment.id },
  );
  const lifetime = state.lots[0].expiresAt.getTime() - before;
  assert.ok(lifetime >= 42 * DAY - 5000 && lifetime <= 42 * DAY + 60_000, "the lot expires 42 days after the top-up");
});

test("the local dev provider writes the same rows as a real top-up, marked as dev", async () => {
  const { user } = await customer();
  const payment = await wallet.topUpDev(user.id, 5000);
  assert.deepEqual({ status: payment.status, provider: payment.provider, cents: payment.amountCents }, { status: "PAID", provider: "dev", cents: 5000 });
  assert.match(payment.providerId, /^dev-\d+-[a-z0-9]+$/);
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000);
  assert.deepEqual(state.lots.map((lot) => [lot.source, lot.paymentId]), [["dev", payment.id]]);
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.meta.provider]), [["TOPUP", "dev"]]);
});

test("the same payment is credited once, however often and however fast it is reported", async () => {
  const { user } = await customer();
  const providerId = `test-${randomUUID()}`;
  await topUp(user, 5000, providerId);
  await topUp(user, 5000, providerId);
  const again = await Promise.allSettled(Array.from({ length: 10 }, () => topUp(user, 5000, providerId)));
  assert.equal(again.filter((result) => result.status === "fulfilled").length, 10, "repeats are answered, not refused");

  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000);
  assert.equal(state.lots.length, 1);
  assert.deepEqual(state.kinds, ["TOPUP"]);
  assert.equal(state.payments.length, 1);
});

test("ten simultaneous credits of one pending payment credit it exactly once", async () => {
  const { user } = await customer();
  const payment = await prisma.payment.create({
    data: { userId: user.id, provider: "stripe", providerId: `cs_test_${randomUUID()}`, amountCents: 20_000, status: "PENDING" },
  });
  const results = await Promise.all(Array.from({ length: 10 }, () => wallet.creditPayment({ paymentId: payment.id })));
  assert.equal(results.filter((result) => result.credited).length, 1, "one caller credited it");

  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 20_000);
  assert.equal(state.lots.length, 1);
  assert.deepEqual(state.kinds, ["TOPUP"]);
  assert.equal(state.payments[0].status, "PAID");
});

test("a failed payment can never be credited", async () => {
  const { user } = await customer();
  const payment = await prisma.payment.create({
    data: { userId: user.id, provider: "stripe", providerId: `cs_test_${randomUUID()}`, amountCents: 5000, status: "PENDING" },
  });
  assert.deepEqual(await wallet.failPayment({ paymentId: payment.id, reason: "checkout_expired" }), { changed: true });
  assert.deepEqual(await wallet.failPayment({ paymentId: payment.id, reason: "checkout_expired" }), { changed: false });
  const late = await wallet.creditPayment({ paymentId: payment.id });
  assert.equal(late.credited, false);
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.equal(state.payments[0].status, "FAILED");
});

test("top-ups below €50, above €100,000 or for another account or amount are refused", async () => {
  const { user } = await customer();
  const other = await customer();
  await assert.rejects(topUp(user, 4999), rejectedWith("INVALID_AMOUNT"));
  await assert.rejects(topUp(user, 10_000_001), rejectedWith("INVALID_AMOUNT"));
  await assert.rejects(topUp(user, 5000.5), rejectedWith("INVALID_AMOUNT"));
  const providerId = `test-${randomUUID()}`;
  await topUp(user, 5000, providerId);
  await assert.rejects(topUp(other.user, 5000, providerId), rejectedWith("PAYMENT_MISMATCH"));
  await assert.rejects(topUp(user, 9000, providerId), rejectedWith("PAYMENT_MISMATCH"));
  assert.equal((await assertBooks(user.id)).balanceCents, 5000);
  assert.equal((await assertBooks(other.user.id)).balanceCents, 0);
});

// --------------------------------------------------------------------- holds

test("queueing a run holds its cap and writes a HOLD row", async () => {
  const { user, domain } = await customer({ balanceCents: 20_000 });
  const run = await hold(user, domain, 5000);
  assert.equal(run.customerBudgetCents, 5000);
  assert.equal(run.internalCapCents, 400);

  const state = await assertBooks(user.id);
  assert.deepEqual({ balance: state.balanceCents, held: state.heldCents, available: state.availableCents }, { balance: 20_000, held: 5000, available: 15_000 });
  assert.deepEqual(state.ledger.at(-1).kind, "HOLD");
  assert.deepEqual([state.ledger.at(-1).amountCents, state.ledger.at(-1).runId], [-5000, run.id]);
});

test("a hold needs the money: one cent short is refused and nothing changes", async () => {
  const { user, domain } = await customer({ balanceCents: 5000 });
  await assert.rejects(hold(user, domain, 5001), rejectedWith("INSUFFICIENT_BALANCE"));
  const state = await assertBooks(user.id);
  assert.equal(state.heldCents, 0);
  assert.equal(await prisma.run.count({ where: { userId: user.id } }), 0);
});

test("a budget outside €50 to €10,000 is refused with a reason, not a crash", async () => {
  const { user, domain } = await customer({ balanceCents: 20_000 });
  await assert.rejects(hold(user, domain, 4999), rejectedWith("BUDGET_OUT_OF_RANGE"));
  await assert.rejects(hold(user, domain, 1_000_001), rejectedWith("BUDGET_OUT_OF_RANGE"));
  await assert.rejects(hold(user, domain, Number.NaN), rejectedWith("BUDGET_OUT_OF_RANGE"));
  assert.equal((await assertBooks(user.id)).heldCents, 0);
});

test("eight simultaneous runs with money for one: exactly one is queued", async () => {
  const { user, domain } = await customer({ balanceCents: 10_000 });
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => hold(user, domain, 10_000)));
  const queued = results.filter((result) => result.status === "fulfilled");
  const refused = results.filter((result) => result.status === "rejected");
  assert.equal(queued.length, 1, "one run got the money");
  assert.equal(refused.length, 7);
  for (const result of refused) assert.ok(rejectedWith("INSUFFICIENT_BALANCE")(result.reason), String(result.reason));

  const state = await assertBooks(user.id);
  assert.deepEqual({ balance: state.balanceCents, held: state.heldCents }, { balance: 10_000, held: 10_000 });
  assert.equal(await prisma.run.count({ where: { userId: user.id } }), 1);
  assert.equal(state.kinds.filter((kind) => kind === "HOLD").length, 1);
});

test("what inTx writes is part of the hold: when it fails, nothing is held", async () => {
  const { user, domain } = await customer({ balanceCents: 5000 });
  await assert.rejects(
    hold(user, domain, 5000, {
      inTx: async () => {
        throw new Error("authorization could not be written");
      },
    }),
    /authorization could not be written/,
  );
  const state = await assertBooks(user.id);
  assert.equal(state.heldCents, 0);
  assert.equal(await prisma.run.count({ where: { userId: user.id } }), 0);
});

// ---------------------------------------------------------------- settlement

test("COMPLETE: the hold is released and the package price charged, whatever the run used, the lot used", async () => {
  const { user, domain } = await customer({ balanceCents: 30_000 });
  const run = await hold(user, domain, 24_900);
  const findings = [{ title: "Reset reveals accounts", severity: "medium", status: "confirmed" }];
  const result = await settle(run, { status: "COMPLETE", internalCostCents: 240, runData: { findings, coverage: { complete: true } } });

  assert.deepEqual(
    { settled: result.settled, charged: result.chargedCents, credit: result.cleanCreditCents, released: result.releasedCents, available: result.availableCents },
    { settled: true, charged: 24_900, credit: 0, released: 24_900, available: 5_100 },
  );
  assert.deepEqual(
    { status: result.run.status, charged: result.run.chargedCents, cost: result.run.internalCostCents, clean: result.run.cleanCert, lease: result.run.leaseExpiresAt },
    { status: "COMPLETE", charged: 24_900, cost: 240, clean: false, lease: null },
  );
  assert.ok(result.run.finishedAt instanceof Date);
  assert.deepEqual(result.run.findings, findings);
  assert.deepEqual(result.run.coverage, { complete: true });

  const state = await assertBooks(user.id);
  assert.deepEqual({ balance: state.balanceCents, held: state.heldCents }, { balance: 5_100, held: 0 });
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents]), [
    ["TOPUP", 30_000],
    ["HOLD", -24_900],
    ["RELEASE", 24_900],
    ["CHARGE", -24_900],
  ]);
  assert.equal(state.ledger.at(-1).runId, run.id);
  assert.equal(state.lots[0].remainingCents, 5_100, "the lot shows what is left");
  assert.equal(JSON.stringify(state.ledger.map((row) => row.meta)).includes("internalCost"), false, "no internal cost in the customer's ledger");
});

test("the charge never exceeds the cap, whatever the worker reports", async () => {
  const { user, domain } = await customer({ balanceCents: 5000 });
  const run = await hold(user, domain, 5000);
  const result = await settle(run, { status: "COMPLETE", internalCostCents: 999_999 });
  assert.equal(result.chargedCents, 5000);
  assert.equal((await assertBooks(user.id)).balanceCents, 0);
});

test("PARTIAL and CANCELLED are metered, FAILED and INCONCLUSIVE cost nothing", async () => {
  const expected = { PARTIAL: 3000, CANCELLED: 3000, FAILED: 0, INCONCLUSIVE: 0 };
  for (const [status, charge] of Object.entries(expected)) {
    const { user, domain } = await customer({ balanceCents: 5000 });
    const run = await hold(user, domain, 5000);
    const result = await settle(run, { status, internalCostCents: 240, runData: { error: status === "FAILED" ? "worker crashed" : null } });
    assert.deepEqual({ status: result.run.status, charged: result.chargedCents, released: result.releasedCents }, { status, charged: charge, released: 5000 }, status);
    assert.equal(result.run.cleanCert, null, `${status}: the clean rule is for COMPLETE only`);
    const state = await assertBooks(user.id, status);
    assert.equal(state.balanceCents, 5000 - charge, status);
    assert.equal(state.heldCents, 0, status);
    assert.deepEqual(state.kinds, charge ? ["TOPUP", "HOLD", "RELEASE", "CHARGE"] : ["TOPUP", "HOLD", "RELEASE"], `${status}: the release is in the ledger`);
    if (status === "FAILED") assert.equal(result.run.error, "worker crashed");
  }
});

test("a waived charge: a metered status settles at €0", async () => {
  const { user, domain } = await customer({ balanceCents: 5000 });
  const run = await hold(user, domain, 5000);
  const result = await settle(run, { status: "CANCELLED", internalCostCents: 400, waiveCharge: true, source: "admin" });
  assert.equal(result.chargedCents, 0);
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000);
  assert.deepEqual(state.kinds, ["TOPUP", "HOLD", "RELEASE"]);
});

test("a run is settled once: a repeat moves no money", async () => {
  const { user, domain } = await customer({ balanceCents: 5000 });
  const run = await hold(user, domain, 5000);
  const first = await settle(run, { status: "PARTIAL", internalCostCents: 240 });
  const second = await settle(run, { status: "FAILED", internalCostCents: 0 });
  assert.equal(first.settled, true);
  assert.deepEqual(
    { settled: second.settled, status: second.run.status, charged: second.chargedCents, released: second.releasedCents, credit: second.cleanCreditCents, available: second.availableCents },
    { settled: false, status: "PARTIAL", charged: 3000, released: 0, credit: 0, available: 2000 },
    "the repeat reports the settlement that stands",
  );
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 2000);
  assert.deepEqual(state.kinds, ["TOPUP", "HOLD", "RELEASE", "CHARGE"]);
});

test("ten simultaneous completions of one run: one settles, the money moves once", async () => {
  const { user, domain } = await customer({ balanceCents: 5000 });
  const run = await hold(user, domain, 5000);
  const results = await Promise.all(Array.from({ length: 10 }, () => settle(run, { status: "PARTIAL", internalCostCents: 240 })));
  assert.equal(results.filter((result) => result.settled).length, 1);
  const state = await assertBooks(user.id);
  assert.deepEqual({ balance: state.balanceCents, held: state.heldCents }, { balance: 2000, held: 0 });
  assert.deepEqual(state.kinds, ["TOPUP", "HOLD", "RELEASE", "CHARGE"]);
});

test("a cost that is not a number is refused and the run stays open", async () => {
  const { user, domain } = await customer({ balanceCents: 5000 });
  const run = await hold(user, domain, 5000);
  for (const cost of [Number.NaN, -5, Number.POSITIVE_INFINITY, "240"]) {
    await assert.rejects(settle(run, { status: "COMPLETE", internalCostCents: cost }), rejectedWith("INVALID_COST"), String(cost));
  }
  assert.equal((await prisma.run.findUnique({ where: { id: run.id } })).status, "PENDING_VERIFICATION");
  assert.equal((await assertBooks(user.id)).heldCents, 5000);
  await assert.rejects(wallet.settleRun({ runId: "no-such-run", status: "FAILED", internalCostCents: 0, source: "system" }), rejectedWith("RUN_NOT_FOUND"));
});

test("inTx is part of the settlement: when it fails, the run and the money stay as they were", async () => {
  const { user, domain } = await customer({ balanceCents: 5000 });
  const run = await hold(user, domain, 5000);
  await assert.rejects(
    settle(run, {
      status: "PARTIAL",
      internalCostCents: 240,
      inTx: async () => {
        throw new Error("egress release failed");
      },
    }),
    /egress release failed/,
  );
  assert.equal((await prisma.run.findUnique({ where: { id: run.id } })).status, "PENDING_VERIFICATION");
  assert.deepEqual((await assertBooks(user.id)).kinds, ["TOPUP", "HOLD"]);

  let seen = null;
  const result = await settle(run, {
    status: "PARTIAL",
    internalCostCents: 240,
    inTx: async (tx, settledRun) => {
      seen = { status: settledRun.status, charged: settledRun.chargedCents };
      await tx.run.update({ where: { id: settledRun.id }, data: { cancelRequested: true } });
    },
  });
  assert.deepEqual(seen, { status: "PARTIAL", charged: 3000 }, "inTx sees the settled run");
  assert.equal(result.settled, true);
  assert.equal((await prisma.run.findUnique({ where: { id: run.id } })).cancelRequested, true);
});

test("a completion, a top-up and a second run at the same moment all land", async () => {
  const { user, domain } = await customer({ balanceCents: 20_000 });
  const first = await hold(user, domain, 5000);
  const [settled, payment, second] = await Promise.all([
    settle(first, { status: "PARTIAL", internalCostCents: 240 }),
    topUp(user, 5000),
    hold(user, domain, 10_000),
  ]);
  assert.equal(settled.settled, true);
  assert.equal(payment.status, "PAID");
  assert.equal(second.customerBudgetCents, 10_000);

  const state = await assertBooks(user.id);
  assert.deepEqual(
    { balance: state.balanceCents, held: state.heldCents },
    { balance: 20_000 + 5000 - 3000, held: 10_000 },
    "the charge, the top-up and the new hold are all there",
  );
});

// ------------------------------------- a run row that others write to meanwhile
//
// A worker writes its heartbeat to the run row at any moment. On MariaDB the default
// isolation level (REPEATABLE READ with innodb_snapshot_isolation) refuses to update a
// row that another connection changed after the transaction read it: "Record has
// changed since last read". settleRun() reads the run and then updates it, so these
// tests put a heartbeat exactly in between, and all around it.

const RECORD_CHANGED = /Record has changed since last read/;

/** A heartbeat as a worker's request writes it: another connection, committed at once. */
const heartbeat = (runId) => prisma.run.update({ where: { id: runId }, data: { heartbeatAt: new Date() } });

test("control: at the database's default isolation level a heartbeat between read and update fails the transaction; READ COMMITTED does not", async (t) => {
  const settings = await prisma.$queryRawUnsafe("SELECT @@innodb_snapshot_isolation AS snapshot, @@session.transaction_isolation AS level").catch(() => null);
  if (!settings || Number(settings[0].snapshot) !== 1 || settings[0].level !== "REPEATABLE-READ") {
    t.skip("this database does not refuse a changed row at its default isolation level");
    return;
  }
  const { user, domain } = await customer({ balanceCents: 5000 });
  const run = await hold(user, domain, 5000);
  // What settleRun() does to the run row, without the wallet around it.
  const readThenUpdate = (options) =>
    prisma.$transaction(async (tx) => {
      await tx.run.findUnique({ where: { id: run.id } });
      await heartbeat(run.id);
      return tx.run.updateMany({ where: { id: run.id, status: { in: ["PENDING_VERIFICATION"] } }, data: { error: "written by the control test" } });
    }, options);

  await assert.rejects(readThenUpdate(undefined), RECORD_CHANGED, "the hazard is real on this database");
  assert.deepEqual(await readThenUpdate({ isolationLevel: "ReadCommitted" }), { count: 1 }, "and READ COMMITTED, which the wallet uses, is not affected");
  await settle(run, { status: "FAILED" });
  await assertBooks(user.id);
});

test("a heartbeat that lands between settleRun's read of the run and its update does not disturb the settlement", async () => {
  const { user, domain } = await customer({ balanceCents: 10_000 });
  const run = await hold(user, domain, 10_000);
  const beats = [];
  const remove = beforeRunUpdate(appPrisma, async (args) => {
    if (args?.where?.id !== run.id) return;
    // settleRun has read the run in its transaction and is about to update it.
    beats.push((await heartbeat(run.id)).heartbeatAt);
  });
  let result;
  try {
    result = await settle(run, { status: "COMPLETE", internalCostCents: 240, clean: true });
  } finally {
    remove();
  }
  assert.equal(beats.length, 1, "the row was changed by another connection after it was read and before it was updated");
  assert.deepEqual({ settled: result.settled, status: result.run.status, charged: result.chargedCents }, { settled: true, status: "COMPLETE", charged: 5000 });
  const state = await assertBooks(user.id);
  assert.deepEqual({ balance: state.balanceCents, held: state.heldCents }, { balance: 5000, held: 0 });
  assert.deepEqual(state.kinds, ["TOPUP", "HOLD", "RELEASE", "CHARGE", "CLEAN_CREDIT"]);
  assert.equal(noticesFor(user.id, "clean_credit").length, 1);
});

test("runs settle while another connection writes to their rows all the time", async () => {
  const { user, domain } = await customer({ balanceCents: 60_000 });
  const runs = [];
  for (let index = 0; index < 12; index++) runs.push(await hold(user, domain, 5000));
  const ids = runs.map((run) => run.id);

  let stop = false;
  let beats = 0;
  const refusedBeats = [];
  const hammer = async () => {
    while (!stop) {
      try {
        await prisma.run.updateMany({ where: { id: { in: ids } }, data: { heartbeatAt: new Date() } });
        beats += 1;
      } catch (error) {
        refusedBeats.push(error instanceof Error ? error.message : String(error));
      }
    }
  };
  const hammers = [hammer(), hammer()];
  const results = [];
  try {
    // Half of them one after the other, the rest all at once.
    for (const run of runs.slice(0, 6)) results.push(await settle(run, { status: "PARTIAL", internalCostCents: 240 }));
    results.push(...(await Promise.all(runs.slice(6).map((run) => settle(run, { status: "PARTIAL", internalCostCents: 240 })))));
  } finally {
    stop = true;
    await Promise.all(hammers);
  }
  assert.ok(beats >= 12, `the rows were written to throughout (${beats} rounds of heartbeats)`);
  assert.deepEqual(refusedBeats, [], "the heartbeats themselves were not refused either");
  assert.equal(results.filter((result) => result.settled).length, 12, "every run settled, none was refused by the database");
  const state = await assertBooks(user.id);
  assert.deepEqual({ balance: state.balanceCents, held: state.heldCents }, { balance: 60_000 - 12 * 3000, held: 0 });
  assert.equal(state.kinds.filter((kind) => kind === "CHARGE").length, 12);
  assert.equal(await prisma.run.count({ where: { id: { in: ids }, status: { in: ["COMPLETE", "PARTIAL"] }, chargedCents: 3000 } }), 12);
});

test("if the database does ask for a restart because a record changed, the settlement runs again and lands once", async () => {
  const { user, domain } = await customer({ balanceCents: 10_000 });
  const run = await hold(user, domain, 10_000);
  let attempts = 0;
  const remove = beforeRunUpdate(appPrisma, async (args) => {
    if (args?.where?.id !== run.id) return;
    attempts += 1;
    if (attempts === 1) throw new Error("Record has changed since last read in table 'Run'; try restarting transaction");
  });
  let result;
  try {
    result = await settle(run, { status: "COMPLETE", internalCostCents: 240, clean: true });
  } finally {
    remove();
  }
  assert.equal(attempts, 2, "the first attempt was refused, the second went through");
  assert.equal(result.settled, true);
  const state = await assertBooks(user.id);
  assert.deepEqual({ balance: state.balanceCents, held: state.heldCents }, { balance: 5000, held: 0 });
  assert.deepEqual(state.kinds, ["TOPUP", "HOLD", "RELEASE", "CHARGE", "CLEAN_CREDIT"], "nothing of the refused attempt stayed behind");
  assert.equal(noticesFor(user.id, "clean_credit").length, 1, "and the customer is told once");

  // A refusal that keeps coming back is not retried for ever.
  await topUp(user, 5000);
  const stubborn = await hold(user, domain, 5000);
  let tries = 0;
  const removeAgain = beforeRunUpdate(appPrisma, async (args) => {
    if (args?.where?.id !== stubborn.id) return;
    tries += 1;
    throw new Error("Record has changed since last read in table 'Run'; try restarting transaction");
  });
  try {
    await assert.rejects(settle(stubborn, { status: "COMPLETE", internalCostCents: 240 }), RECORD_CHANGED);
  } finally {
    removeAgain();
  }
  assert.equal(tries, 3);
  assert.equal((await prisma.run.findUnique({ where: { id: stubborn.id } })).status, "PENDING_VERIFICATION", "the run is still open and can be settled later");
  assert.equal((await settle(stubborn, { status: "FAILED" })).settled, true);
  await assertBooks(user.id);
});

// -------------------------------------------------------------- clean result

test("a clean result: we keep €50 and the rest of the price comes back at once", async () => {
  const { user, domain } = await customer({ balanceCents: 24_900 });
  const run = await hold(user, domain, 24_900);
  const result = await settle(run, { status: "COMPLETE", internalCostCents: 240, clean: true });
  assert.deepEqual(
    { charged: result.chargedCents, credit: result.cleanCreditCents, runCharged: result.run.chargedCents, clean: result.run.cleanCert },
    { charged: 5000, credit: 19_900, runCharged: 5000, clean: true },
  );
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 19_900);
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents]), [
    ["TOPUP", 24_900],
    ["HOLD", -24_900],
    ["RELEASE", 24_900],
    ["CHARGE", -24_900],
    ["CLEAN_CREDIT", 19_900],
  ]);
  assert.equal(state.lots[0].remainingCents, 19_900);
  assert.equal(state.refunds.length, 0, "nothing waits for review: €199.00 is not above €250");

  await settle(run, { status: "COMPLETE", internalCostCents: 240, clean: true });
  const told = noticesFor(user.id, "clean_credit");
  assert.deepEqual(
    told.map((notice) => [notice.title, notice.email, notice.href]),
    [["Clean result: €199.00 credited back", true, `/assessments/${run.id}`]],
    "the customer is told once, in the portal and by mail, also when the completion is reported twice",
  );
  assert.ok(told[0].body.endsWith("We kept €50.00 and credited €199.00 back to your balance."), told[0].body);
});

test("a clean result keeps €50 also when the run used next to nothing: the charge of a completed run is its price", async () => {
  const { user, domain } = await customer({ balanceCents: 10_000 });
  const run = await hold(user, domain, 10_000);
  const result = await settle(run, { status: "COMPLETE", internalCostCents: 80, clean: true });
  assert.deepEqual({ charged: result.chargedCents, credit: result.cleanCreditCents, clean: result.run.cleanCert }, { charged: 5000, credit: 5000, clean: true });
  assert.deepEqual((await assertBooks(user.id)).kinds, ["TOPUP", "HOLD", "RELEASE", "CHARGE", "CLEAN_CREDIT"]);
  assert.equal(noticesFor(user.id, "clean_credit").length, 1);
});

test("clean is honoured for COMPLETE only", async () => {
  const { user, domain } = await customer({ balanceCents: 5000 });
  const run = await hold(user, domain, 5000);
  const result = await settle(run, { status: "PARTIAL", internalCostCents: 240, clean: true });
  assert.deepEqual({ charged: result.chargedCents, credit: result.cleanCreditCents }, { charged: 3000, credit: 0 });
  await assertBooks(user.id);
});

test("staff cannot decide a clean credit on their own account, by id or by address", async () => {
  const { user, domain } = await customer({ balanceCents: 100_000 });
  const run = await hold(user, domain, 100_000);
  await settle(run, { status: "COMPLETE", internalCostCents: 8000, clean: true });
  const [review] = (await assertBooks(user.id)).refunds;
  assert.equal(review.status, "pending_review");
  // The same account, named by its id or by the address in the actor (in another case), is refused.
  await assert.rejects(wallet.decideCleanCredit({ refundId: review.id, approve: true, actor: "admin:other@e2e.test", actorUserId: user.id }), rejectedWith("OWN_ACCOUNT"));
  await assert.rejects(wallet.decideCleanCredit({ refundId: review.id, approve: false, actor: `admin:${user.email.toUpperCase()}`, note: "no" }), rejectedWith("OWN_ACCOUNT"));
  const state = await assertBooks(user.id);
  assert.equal(state.refunds[0].status, "pending_review", "nothing was decided");
  assert.equal(state.balanceCents, 0, "nothing was credited");
  // Another staff member can decide it.
  const decided = await wallet.decideCleanCredit({ refundId: review.id, approve: true, actor: "admin:test@e2e.test", actorUserId: null });
  assert.equal(decided.refund.status, "approved");
});

test("a clean credit above €250 waits for review: approve adds it, and only once", async () => {
  const { user, domain } = await customer({ balanceCents: 100_000 });
  const run = await hold(user, domain, 100_000);
  const result = await settle(run, { status: "COMPLETE", internalCostCents: 8000, clean: true });
  assert.deepEqual(
    { charged: result.chargedCents, credit: result.cleanCreditCents, clean: result.run.cleanCert },
    { charged: 100_000, credit: 0, clean: true },
    "the full charge stands until an admin decides",
  );
  let state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.equal(state.refunds.length, 1);
  const review = state.refunds[0];
  assert.deepEqual(
    { status: review.status, reason: review.reason, cents: review.amountCents, runId: review.runId },
    { status: "pending_review", reason: "clean_result", cents: 95_000, runId: run.id },
  );
  await settle(run, { status: "COMPLETE", internalCostCents: 8000, clean: true });
  const waiting = noticesFor(user.id, "clean_credit_review");
  assert.deepEqual(waiting.map((notice) => [notice.title, notice.email]), [["Clean result credit is being checked", true]], "told once that it waits");
  assert.ok(waiting[0].body.includes("The credit of €950.00 is above €250, so our team checks it before it is added."), waiting[0].body);
  assert.deepEqual(noticesFor(user.id, "clean_credit"), [], "nothing is called credited before it is");

  const decided = await wallet.decideCleanCredit({ refundId: review.id, approve: true, actor: "admin:test@e2e.test", note: "coverage checked" });
  assert.deepEqual({ status: decided.refund.status, credited: decided.creditedCents, available: decided.availableCents }, { status: "approved", credited: 95_000, available: 95_000 });
  await assert.rejects(wallet.decideCleanCredit({ refundId: review.id, approve: true, actor: "admin:test@e2e.test" }), rejectedWith("ALREADY_DECIDED"));
  await assert.rejects(wallet.decideCleanCredit({ refundId: review.id, approve: false, actor: "admin:test@e2e.test" }), rejectedWith("ALREADY_DECIDED"));

  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 95_000);
  assert.deepEqual(state.ledger.at(-1).kind, "CLEAN_CREDIT");
  assert.equal((await prisma.run.findUnique({ where: { id: run.id } })).chargedCents, 5000, "the run now shows what we kept");
  const audit = await prisma.auditLog.findFirst({ where: { target: `refund:${review.id}`, action: "clean_credit.approve" } });
  assert.equal(audit?.actor, "admin:test@e2e.test");
  const notice = await prisma.notification.findFirst({ where: { userId: user.id, title: "Clean result credit added" } });
  assert.ok(notice, "the customer is told");
  assert.deepEqual(
    noticesFor(user.id, "clean_credit").map((item) => [item.title, item.email, item.body]),
    [["Clean result credit added", true, "We checked the clean result of your assessment. €950.00 was credited back to your balance."]],
    "one notice for the decision, by mail too, and none for the refused repeats",
  );
});

test("a declined clean credit moves nothing", async () => {
  const { user, domain } = await customer({ balanceCents: 100_000 });
  const run = await hold(user, domain, 100_000);
  await settle(run, { status: "COMPLETE", internalCostCents: 8000, clean: true });
  const review = (await assertBooks(user.id)).refunds[0];
  const decided = await wallet.decideCleanCredit({ refundId: review.id, approve: false, actor: "admin:test@e2e.test", note: "coverage was not complete" });
  assert.deepEqual({ status: decided.refund.status, credited: decided.creditedCents }, { status: "declined", credited: 0 });
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.equal((await prisma.run.findUnique({ where: { id: run.id } })).chargedCents, 100_000);
  assert.ok(await prisma.auditLog.findFirst({ where: { target: `refund:${review.id}`, action: "clean_credit.decline" } }));
  const told = noticesFor(user.id, "clean_credit_declined");
  assert.deepEqual(told.map((notice) => [notice.title, notice.email]), [["Clean result credit not applied", true]]);
  assert.match(told[0].body, /did not apply the credit of €950\.00\. Email \S+@\S+ and we will go through it with you\.$/);
  assert.deepEqual(noticesFor(user.id, "clean_credit"), [], "a declined credit is never announced as added");
});

const reviewMarker = (refundId) => prisma.auditLog.findFirst({ where: { target: `refund:${refundId}`, action: "clean_credit.review_needed" } });

test("an approved clean credit is unused credit of the top-up that paid for the run, so a normal refund of that top-up can send it to the card", async () => {
  const { user, domain } = await customer();
  const payment = await topUp(user, 100_000);
  const run = await hold(user, domain, 100_000);
  await settle(run, { status: "COMPLETE", internalCostCents: 8000, clean: true });
  const review = (await assertBooks(user.id)).refunds[0];
  assert.deepEqual((await reviewMarker(review.id)).meta.paidFrom, [{ paymentId: payment.id, cents: 100_000 }], "the review remembers which top-up paid the charge");
  assert.equal(await wallet.refundableCents(payment.id), 0, "before the decision the whole top-up is spent");

  await wallet.decideCleanCredit({ refundId: review.id, approve: true, actor: "admin:test@e2e.test" });
  let state = await assertBooks(user.id);
  const credit = state.lots.find((lot) => lot.source === "clean_credit");
  assert.deepEqual([credit.cents, credit.remainingCents, credit.paymentId], [95_000, 95_000, payment.id], "the credit belongs to that top-up");
  const lifetime = credit.expiresAt.getTime() - Date.now();
  assert.ok(lifetime > 41.9 * DAY && lifetime <= 42 * DAY, "with a fresh 42 days");
  assert.equal(await wallet.refundableCents(payment.id), 95_000);

  // What staff do when the customer wants it on their card: an ordinary refund of the top-up.
  await assert.rejects(wallet.refundPayment({ paymentId: payment.id, amountCents: 98_501, reason: "One cent too many", actor: "admin:test@e2e.test" }), rejectedWith("REFUND_EXCEEDS"));
  const refunded = await wallet.refundPayment({ paymentId: payment.id, reason: "Customer wants the clean credit on the card", actor: "admin:test@e2e.test" });
  assert.equal(refunded.refund.amountCents, 95_000);
  state = await assertBooks(user.id);
  assert.deepEqual([state.balanceCents, state.lots.find((lot) => lot.id === credit.id).remainingCents], [0, 0]);
  assert.deepEqual(state.kinds, ["TOPUP", "HOLD", "RELEASE", "CHARGE", "CLEAN_CREDIT", "REFUND"]);
});

test("a charge paid from two top-ups: the approved credit goes back to them, the credit taken last first and never more than each paid", async () => {
  const { user, domain } = await customer();
  const first = await topUp(user, 60_000);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const second = await topUp(user, 40_000);
  const run = await hold(user, domain, 100_000);
  await settle(run, { status: "COMPLETE", internalCostCents: 8000, clean: true });
  const review = (await assertBooks(user.id)).refunds[0];
  assert.deepEqual((await reviewMarker(review.id)).meta.paidFrom, [
    { paymentId: first.id, cents: 60_000 },
    { paymentId: second.id, cents: 40_000 },
  ]);

  await wallet.decideCleanCredit({ refundId: review.id, approve: true, actor: "admin:test@e2e.test" });
  const state = await assertBooks(user.id);
  const credits = state.lots.filter((lot) => lot.source === "clean_credit").map((lot) => [lot.paymentId, lot.cents]);
  assert.deepEqual(credits.sort((a, b) => b[1] - a[1]), [
    [first.id, 55_000],
    [second.id, 40_000],
  ]);
  assert.deepEqual(state.ledger.filter((row) => row.kind === "CLEAN_CREDIT").map((row) => row.amountCents), [95_000], "one ledger row for the credit");
  assert.deepEqual([await wallet.refundableCents(first.id), await wallet.refundableCents(second.id)], [55_000, 40_000]);
});

test("an approved clean credit without a top-up to go back to is credit of its own", async () => {
  // A top-up that is no longer paid (here: reversed by the bank) takes no part, and a
  // review without the record of who paid (written before that record existed) neither.
  const reversed = await customer();
  const gone = await topUp(reversed.user, 100_000);
  const firstRun = await hold(reversed.user, reversed.domain, 100_000);
  await settle(firstRun, { status: "COMPLETE", internalCostCents: 8000, clean: true });
  await prisma.payment.update({ where: { id: gone.id }, data: { status: "REFUNDED" } });
  const firstReview = (await assertBooks(reversed.user.id)).refunds[0];
  await wallet.decideCleanCredit({ refundId: firstReview.id, approve: true, actor: "admin:test@e2e.test" });
  assert.deepEqual((await assertBooks(reversed.user.id)).lots.filter((lot) => lot.source === "clean_credit").map((lot) => [lot.paymentId, lot.cents]), [[null, 95_000]]);

  const older = await customer({ balanceCents: 100_000 });
  const secondRun = await hold(older.user, older.domain, 100_000);
  await settle(secondRun, { status: "COMPLETE", internalCostCents: 8000, clean: true });
  const secondReview = (await assertBooks(older.user.id)).refunds[0];
  await prisma.auditLog.deleteMany({ where: { target: `refund:${secondReview.id}`, action: "clean_credit.review_needed" } });
  await wallet.decideCleanCredit({ refundId: secondReview.id, approve: true, actor: "admin:test@e2e.test" });
  const state = await assertBooks(older.user.id);
  assert.deepEqual(state.lots.filter((lot) => lot.source === "clean_credit").map((lot) => [lot.paymentId, lot.cents]), [[null, 95_000]]);
  assert.equal(state.balanceCents, 95_000);
});

// --------------------------------------------------------------- credit lots

test("a charge uses the credit that expires first", async () => {
  const { user, domain } = await customer();
  const later = await addLot(user.id, 5000, { expiresInDays: 30 });
  const sooner = await addLot(user.id, 5000, { expiresInDays: 3 });
  const run = await hold(user, domain, 10_000);
  await settle(run, { status: "PARTIAL", internalCostCents: 560 }); // €70.00
  const state = await assertBooks(user.id);
  const left = Object.fromEntries(state.lots.map((lot) => [lot.id, lot.remainingCents]));
  assert.deepEqual(left, { [sooner.lot.id]: 0, [later.lot.id]: 3000 });
});

// -------------------------------------------------------------------- expiry

test("credit past its 42 days is removed with an EXPIRY row, and only once", async () => {
  const { user } = await customer();
  const old = await addLot(user.id, 5000, { expiresInDays: -1 });
  await addLot(user.id, 7000, { expiresInDays: 20 });

  assert.deepEqual(await wallet.expireCreditLotsForUser(user.id), { expiredCents: 5000, lots: 1 });
  assert.deepEqual(await wallet.expireCreditLotsForUser(user.id), { expiredCents: 0, lots: 0 });

  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 7000);
  assert.deepEqual(state.ledger.at(-1).kind, "EXPIRY");
  assert.equal(state.ledger.at(-1).amountCents, -5000);
  assert.equal(state.lots.find((lot) => lot.id === old.lot.id).remainingCents, 0);
  const audit = await prisma.auditLog.findFirst({ where: { target: `user:${user.id}`, action: "credit.expire" } });
  assert.equal(audit?.actor, "system");
  assert.ok(await prisma.notification.findFirst({ where: { userId: user.id, kind: "credit_expired" } }), "the customer is told");
  assert.deepEqual(
    noticesFor(user.id, "credit_expired").map((notice) => [notice.title, notice.email, notice.body]),
    [["Credit expired", true, "€50.00 of unused credit passed its 42 days and was removed from your balance."]],
    "once, in the portal and by mail",
  );
});

test("two expiry runs at the same moment remove the credit once", async () => {
  const { user } = await customer();
  await addLot(user.id, 5000, { expiresInDays: -2 });
  const results = await Promise.all([wallet.expireCreditLotsForUser(user.id), wallet.expireCreditLotsForUser(user.id), wallet.expireCreditLotsForUser(user.id)]);
  assert.equal(results.reduce((sum, result) => sum + result.expiredCents, 0), 5000);
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.equal(state.kinds.filter((kind) => kind === "EXPIRY").length, 1);
  assert.equal(noticesFor(user.id, "credit_expired").length, 1, "three sweeps at once tell the customer once");
});

const WEEK = 7 * DAY;
/** True when `date` is 7 days after "about now" (the moment the run was settled). */
const aWeekFromNow = (date) => Math.abs(date.getTime() - (Date.now() + WEEK)) < 60_000;
const keptMarks = (lotId) => prisma.auditLog.findMany({ where: { action: "credit.kept", target: `lot:${lotId}` }, orderBy: { createdAt: "asc" } });

test("credit held for a run does not expire, and what the run leaves over stays valid for 7 days after it ended", async () => {
  const { user, domain } = await customer();
  // Queued while the credit was valid, then the 42 days passed during the run.
  const { lot } = await addLot(user.id, 5000, { expiresInDays: 1 });
  const run = await hold(user, domain, 5000);
  await prisma.creditLot.update({ where: { id: lot.id }, data: { expiresAt: new Date(Date.now() - DAY) } });

  assert.deepEqual(await wallet.expireCreditLotsForUser(user.id), { expiredCents: 0, lots: 0 }, "held credit is safe");
  let state = await assertBooks(user.id);
  assert.deepEqual({ balance: state.balanceCents, held: state.heldCents }, { balance: 5000, held: 5000 });

  await settle(run, { status: "PARTIAL", internalCostCents: 240 });
  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 2000, "the run was paid from the expired lot");
  assert.deepEqual(state.lots.map((entry) => [entry.id, entry.remainingCents]), [[lot.id, 2000]], "what is left stays in its lot");
  assert.ok(aWeekFromNow(state.lots[0].expiresAt), `the €20.00 that came back is valid for 7 days from the release, not ${state.lots[0].expiresAt.toISOString()}`);

  // The next sweep leaves it alone, and so does every one after it within the week.
  assert.deepEqual(await wallet.expireCreditLotsForUser(user.id), { expiredCents: 0, lots: 0 });
  assert.deepEqual(await wallet.expireCreditLots({ userIds: [user.id] }).then((job) => [job.expiredCents, job.reminders]), [0, 0], "and no reminder: the customer was told the date");
  assert.deepEqual(state.kinds, ["TOPUP", "HOLD", "RELEASE", "CHARGE"]);
  const release = state.ledger.find((row) => row.kind === "RELEASE");
  assert.deepEqual({ cents: release.meta.graceCents, until: release.meta.graceUntil }, { cents: 2000, until: state.lots[0].expiresAt.toISOString() }, "the release row carries the new date");

  const marks = await keptMarks(lot.id);
  assert.deepEqual(marks.map((mark) => [mark.actor, mark.meta.runId, mark.meta.cents, mark.meta.until]), [["system", run.id, 2000, state.lots[0].expiresAt.toISOString()]]);
  const told = noticesFor(user.id, "credit_kept");
  const date = state.lots[0].expiresAt.toLocaleDateString("en-GB");
  assert.deepEqual(told.map((notice) => [notice.title, notice.email, notice.href]), [[`Released credit stays valid until ${date}`, true, "/wallet"]], "told once, with the real date");
  assert.equal(
    told[0].body,
    `€20.00 came back from the hold for your assessment of ${domain.hostname}. The 42 days of that credit were over or nearly over, so it stays valid for 7 more days, until ${date}. Queue an assessment before then to use it.`,
  );
  assert.deepEqual(noticesFor(user.id, "credit_expiring"), []);

  // A week later it is gone like any other credit.
  await prisma.creditLot.update({ where: { id: lot.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.deepEqual(await wallet.expireCreditLotsForUser(user.id), { expiredCents: 2000, lots: 1 });
  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.deepEqual(state.kinds, ["TOPUP", "HOLD", "RELEASE", "CHARGE", "EXPIRY"]);
  assert.equal(noticesFor(user.id, "credit_expired").length, 1);
});

test("a run that ends at €0 after the date gives the whole hold back, usable for 7 days", async () => {
  for (const status of ["FAILED", "CANCELLED", "INCONCLUSIVE"]) {
    const { user, domain } = await customer();
    const { lot } = await addLot(user.id, 5000, { expiresInDays: 1 });
    const run = await hold(user, domain, 5000);
    await prisma.creditLot.update({ where: { id: lot.id }, data: { expiresAt: new Date(Date.now() - 3 * DAY) } });

    const result = await settle(run, { status, internalCostCents: status === "CANCELLED" ? 0 : 300 });
    assert.deepEqual([result.settled, result.chargedCents, result.availableCents], [true, 0, 5000], status);
    assert.deepEqual(await wallet.expireCreditLotsForUser(user.id), { expiredCents: 0, lots: 0 }, `${status}: the hold did not come back only to expire`);
    const state = await assertBooks(user.id, status);
    assert.deepEqual([state.balanceCents, state.heldCents, state.kinds.join(" ")], [5000, 0, "TOPUP HOLD RELEASE"], status);
    assert.ok(aWeekFromNow(state.lots[0].expiresAt), status);
    assert.match(noticesFor(user.id, "credit_kept")[0].body, /^€50\.00 came back from the hold for your assessment of /, status);

    // It can pay for a new run within that week.
    const again = await hold(user, domain, 5000);
    assert.equal((await assertBooks(user.id)).heldCents, 5000, status);
    await settle(again, { status: "COMPLETE", internalCostCents: 400 });
    assert.equal((await assertBooks(user.id)).balanceCents, 0, status);
  }
});

test("only the credit that the hold gave back gets the 7 days: the rest of the lot keeps its date", async () => {
  const { user, domain } = await customer();
  // €100.00 with three days to go. A run holds €50.00 of it and fails.
  const { lot, payment } = await addLot(user.id, 10_000, { expiresInDays: 3 });
  const run = await hold(user, domain, 5000);
  await settle(run, { status: "FAILED" });

  let state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 10_000);
  assert.equal(state.lots.length, 2, "the part that came back has a lot of its own");
  const [rest, back] = state.lots;
  assert.deepEqual([rest.id, rest.remainingCents, Math.round((rest.expiresAt.getTime() - Date.now()) / DAY)], [lot.id, 5000, 3], "credit that was never held still expires in 3 days");
  assert.deepEqual([back.cents, back.remainingCents, back.source, back.paymentId], [5000, 5000, "test", payment.id], "the same top-up, as far as a refund is concerned");
  assert.ok(aWeekFromNow(back.expiresAt));
  assert.deepEqual((await keptMarks(back.id)).map((mark) => [mark.meta.cents, mark.meta.splitFrom]), [[5000, lot.id]]);
  assert.equal((await keptMarks(lot.id)).length, 0);
  assert.equal(await wallet.refundableCents(payment.id), 10_000);

  // Reminders: the 3-day lot gets its "4 days" reminder, the lot with the new date none.
  const job = await wallet.expireCreditLots({ userIds: [user.id] });
  assert.equal(job.reminders, 1);
  assert.deepEqual((await prisma.auditLog.findMany({ where: { action: { startsWith: "credit.reminder." }, target: { in: [`lot:${lot.id}`, `lot:${back.id}`] } } })).map((row) => row.target), [`lot:${lot.id}`]);

  // Three days later the unheld part expires; the part that came back stays until its own date.
  await prisma.creditLot.update({ where: { id: lot.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.deepEqual(await wallet.expireCreditLotsForUser(user.id), { expiredCents: 5000, lots: 1 });
  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000);
});

test("credit with more than 7 days left comes back as it was, and nothing is said about it", async () => {
  const { user, domain } = await customer();
  const { lot } = await addLot(user.id, 5000, { expiresInDays: 8 });
  const run = await hold(user, domain, 5000);
  await settle(run, { status: "FAILED" });
  const state = await assertBooks(user.id);
  assert.equal(state.lots.length, 1);
  assert.equal(Math.round((state.lots[0].expiresAt.getTime() - Date.now()) / DAY), 8, "its own date");
  assert.equal((await keptMarks(lot.id)).length, 0);
  assert.deepEqual(noticesFor(user.id, "credit_kept"), []);
  assert.equal(state.ledger.find((row) => row.kind === "RELEASE").meta.graceCents, undefined);
});

test("two runs hold credit that has passed its date: each release keeps its own part, the other part waits for its run", async () => {
  const { user, domain } = await customer();
  const { lot } = await addLot(user.id, 10_000, { expiresInDays: 1 });
  const first = await hold(user, domain, 5000);
  const second = await hold(user, domain, 5000);
  await prisma.creditLot.update({ where: { id: lot.id }, data: { expiresAt: new Date(Date.now() - DAY) } });

  await settle(first, { status: "FAILED" });
  let state = await assertBooks(user.id);
  assert.deepEqual([state.balanceCents, state.heldCents], [10_000, 5000]);
  assert.equal(state.lots.length, 2);
  const stillHeld = state.lots.find((entry) => entry.id === lot.id);
  const released = state.lots.find((entry) => entry.id !== lot.id);
  assert.ok(stillHeld.expiresAt.getTime() < Date.now() && stillHeld.remainingCents === 5000, "the other run's part keeps its old date and is still protected by its hold");
  assert.ok(aWeekFromNow(released.expiresAt) && released.remainingCents === 5000);
  assert.deepEqual(await wallet.expireCreditLotsForUser(user.id), { expiredCents: 0, lots: 0 });

  await settle(second, { status: "PARTIAL", internalCostCents: 240 });
  state = await assertBooks(user.id);
  assert.deepEqual([state.balanceCents, state.heldCents], [7000, 0]);
  const after = state.lots.find((entry) => entry.id === lot.id);
  assert.ok(aWeekFromNow(after.expiresAt) && after.remainingCents === 2000, "the second run was paid from the old lot and what it left over is kept as well");
  assert.deepEqual(await wallet.expireCreditLotsForUser(user.id), { expiredCents: 0, lots: 0 });
  assert.equal(noticesFor(user.id, "credit_kept").length, 2, "one notice per release");
});

test("expired credit cannot pay for a new run", async () => {
  const { user, domain } = await customer();
  await addLot(user.id, 5000, { expiresInDays: -1 });
  await addLot(user.id, 5000, { expiresInDays: 10 });
  await assert.rejects(hold(user, domain, 10_000), rejectedWith("INSUFFICIENT_BALANCE"));
  // The refusal rolled back, so the expired credit is still on the books until the next sweep.
  assert.equal((await assertBooks(user.id)).balanceCents, 10_000);
  assert.deepEqual(noticesFor(user.id), [], "nothing expired yet, so nothing is announced");

  const run = await hold(user, domain, 5000);
  const state = await assertBooks(user.id);
  assert.deepEqual({ balance: state.balanceCents, held: state.heldCents }, { balance: 5000, held: 5000 }, "the expired €50 went before the hold was placed");
  assert.deepEqual(state.kinds.slice(-2), ["EXPIRY", "HOLD"]);
  assert.equal(run.customerBudgetCents, 5000);
  assert.deepEqual(
    noticesFor(user.id).map((notice) => [notice.kind, notice.email, notice.body]),
    [["credit_expired", true, "€50.00 of unused credit passed its 42 days and was removed from your balance."]],
    "credit that expired while a run was queued is announced like any other",
  );
});

test("the credits job sends each reminder once, also when two jobs run at once", async () => {
  const { user } = await customer();
  const { lot } = await addLot(user.id, 5000, { expiresInDays: 11.5 });
  const reminders = () => prisma.notification.findMany({ where: { userId: user.id, kind: "credit_expiring" }, orderBy: { createdAt: "asc" } });
  // The job, for this customer only: a run for everyone would also send the reminders
  // of customers that other tests are looking at, from here, where no mail is sent.
  const job = () => wallet.expireCreditLots({ userIds: [user.id] });

  const [one, other] = await Promise.all([job(), job()]);
  assert.equal(one.reminders + other.reminders, 1, "two jobs at once: one of them sent it");
  let sent = await reminders();
  assert.equal(sent.length, 1, "day 30 reminder, once");
  assert.equal(sent[0].title, "Credit expires in 12 days");
  assert.match(sent[0].body, /^€50\.00 of your prepaid credit expires on \d{2}\/\d{2}\/\d{4}\./);
  assert.equal((await job()).reminders, 0);
  assert.equal((await reminders()).length, 1, "not again on the next run");

  await prisma.creditLot.update({ where: { id: lot.id }, data: { expiresAt: new Date(Date.now() + 3.5 * DAY) } });
  await Promise.all([job(), job()]);
  sent = await reminders();
  assert.deepEqual(sent.map((notice) => notice.title), ["Credit expires in 12 days", "Credit expires in 4 days"]);
  const markers = await prisma.auditLog.findMany({ where: { target: `lot:${lot.id}` }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(markers.map((row) => row.action), ["credit.reminder.30", "credit.reminder.38"]);
  // By mail too. (When the running app's own credits job, started by another test at this
  // very moment, was first for one of them, that one is not in this list.)
  const fromHere = noticesFor(user.id, "credit_expiring");
  assert.ok(fromHere.length >= 1 && fromHere.length <= 2, `reminders sent from this process: ${fromHere.length}`);
  for (const notice of fromHere) assert.deepEqual([notice.email, notice.href], [true, "/wallet"], notice.title);
  await assertBooks(user.id);
});

test("a credits run for some customers leaves everyone else's credit alone", async () => {
  const mine = await customer();
  const theirs = await customer();
  await addLot(mine.user.id, 5000, { expiresInDays: -1 });
  await addLot(mine.user.id, 5000, { expiresInDays: 3.5 });
  await addLot(theirs.user.id, 5000, { expiresInDays: -1 });
  await addLot(theirs.user.id, 5000, { expiresInDays: 3.5 });

  const result = await wallet.expireCreditLots({ userIds: [mine.user.id] });
  assert.deepEqual(
    { customers: result.customers, expiredCents: result.expiredCents, reminders: result.reminders, stale: result.stalePayments.checked, errors: result.errors },
    { customers: 1, expiredCents: 5000, reminders: 1, stale: 0, errors: 0 },
  );
  assert.equal((await assertBooks(mine.user.id)).balanceCents, 5000);
  assert.deepEqual(noticesFor(mine.user.id).map((notice) => notice.kind).sort(), ["credit_expired", "credit_expiring"]);
  // Nothing was done to the other customer from here. (Their balance is not asserted: the
  // running app's own job, started by another test, is free to get to them.)
  assert.deepEqual(noticesFor(theirs.user.id), []);
  assert.deepEqual(await wallet.expireCreditLots({ userIds: [] }).then((run) => [run.customers, run.reminders]), [0, 0], "an empty list means nobody");
  await assertBooks(theirs.user.id);
});

test("no reminder for credit that is already used up or far from expiry", async () => {
  const { user, domain } = await customer();
  await addLot(user.id, 5000, { expiresInDays: 3 });
  const run = await hold(user, domain, 5000);
  await settle(run, { status: "PARTIAL", internalCostCents: 400 });
  const fresh = await customer({ balanceCents: 5000 });
  const result = await wallet.expireCreditLots({ userIds: [user.id, fresh.user.id] });
  assert.equal(result.reminders, 0);
  assert.equal(await prisma.notification.count({ where: { userId: user.id, kind: "credit_expiring" } }), 0);
  assert.equal(await prisma.notification.count({ where: { userId: fresh.user.id, kind: "credit_expiring" } }), 0);
});

// ------------------------------------------------------------------- refunds

test("refunding a top-up takes its unused credit out of the wallet and records it", async () => {
  const { user } = await customer();
  const payment = await topUp(user, 20_000);
  assert.equal(await wallet.refundableCents(payment.id), 20_000);

  const result = await wallet.refundPayment({ paymentId: payment.id, amountCents: 8000, reason: "Customer asked for it", actor: "admin:test@e2e.test" });
  assert.deepEqual(
    { status: result.refund.status, cents: result.refund.amountCents, needsProvider: result.needsProvider, payment: result.payment.status, available: result.availableCents },
    { status: "succeeded", cents: 8000, needsProvider: false, payment: "PAID", available: 12_000 },
  );
  assert.equal(await wallet.refundableCents(payment.id), 12_000);

  const rest = await wallet.refundPayment({ paymentId: payment.id, reason: "The rest as well", actor: "admin:test@e2e.test" });
  assert.deepEqual({ cents: rest.refund.amountCents, payment: rest.payment.status }, { cents: 12_000, payment: "REFUNDED" }, "no amount means everything that is left");

  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents]), [
    ["TOPUP", 20_000],
    ["REFUND", -8000],
    ["REFUND", -12_000],
  ]);
  assert.equal(state.lots[0].remainingCents, 0);
  const audits = await prisma.auditLog.findMany({ where: { target: `payment:${payment.id}`, action: "payment.refund" } });
  assert.equal(audits.length, 2);
  assert.equal(audits[0].actor, "admin:test@e2e.test");
});

test("a refund cannot exceed what is unused, cannot touch held money and needs a reason", async () => {
  const { user, domain } = await customer();
  const payment = await topUp(user, 20_000);
  const run = await hold(user, domain, 15_000);
  assert.equal(await wallet.refundableCents(payment.id), 5000, "held money is not refundable");
  const refund = (cents) => wallet.refundPayment({ paymentId: payment.id, amountCents: cents, reason: "Customer asked for it", actor: "admin:test@e2e.test" });
  await assert.rejects(refund(5001), rejectedWith("REFUND_EXCEEDS"));
  await assert.rejects(refund(0), rejectedWith("REFUND_EXCEEDS"));
  await assert.rejects(refund(-100), rejectedWith("REFUND_EXCEEDS"));
  await assert.rejects(refund(10.5), rejectedWith("REFUND_EXCEEDS"));
  await assert.rejects(wallet.refundPayment({ paymentId: payment.id, amountCents: 100, reason: " ", actor: "admin:test@e2e.test" }), rejectedWith("REASON_REQUIRED"));
  await assert.rejects(wallet.refundPayment({ paymentId: "nope", reason: "Customer asked", actor: "admin:test@e2e.test" }), rejectedWith("PAYMENT_NOT_FOUND"));

  await settle(run, { status: "PARTIAL", internalCostCents: 1200 }); // €150 charged
  assert.equal(await wallet.refundableCents(payment.id), 5000, "what the run used is gone for good");
  await refund(5000);
  await assert.rejects(refund(1), rejectedWith("REFUND_EXCEEDS"));
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.equal(state.payments[0].status, "PAID", "only part of the payment went back");
});

test("credit that passed its 42 days cannot be refunded, also before the hourly sweep has removed it", async () => {
  const { user } = await customer();
  const old = await addLot(user.id, 5000, { expiresInDays: -1 });
  const fresh = await addLot(user.id, 7000, { expiresInDays: 20 });
  const refund = (payment, cents) => wallet.refundPayment({ paymentId: payment.id, amountCents: cents, reason: "Customer asked for it", actor: "admin:test@e2e.test" });

  await assert.rejects(refund(old.payment, 5000), rejectedWith("REFUND_EXCEEDS"));
  let state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 7000, "the expired credit is off the books, although the refund was refused");
  assert.deepEqual(state.kinds, ["TOPUP", "TOPUP", "EXPIRY"]);
  assert.equal(state.refunds.length, 0);
  assert.equal(noticesFor(user.id, "credit_expired").length, 1, "and the customer is told about the expiry, once");

  await refund(fresh.payment, 7000);
  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.deepEqual(state.kinds, ["TOPUP", "TOPUP", "EXPIRY", "REFUND"]);
  assert.equal(noticesFor(user.id, "credit_expired").length, 1);
});

test("eight simultaneous refunds of the same top-up refund it once", async () => {
  const { user } = await customer();
  const payment = await topUp(user, 5000);
  const results = await Promise.allSettled(
    Array.from({ length: 8 }, () => wallet.refundPayment({ paymentId: payment.id, amountCents: 5000, reason: "Customer asked for it", actor: "admin:test@e2e.test" })),
  );
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.equal(state.refunds.length, 1);
});

test("a card refund stays pending until the provider answers: success closes it, failure gives the credit back", async () => {
  const { user } = await customer();
  const paid = async () => {
    const payment = await prisma.payment.create({
      data: { userId: user.id, provider: "stripe", providerId: `cs_test_${randomUUID()}`, amountCents: 5000, status: "PENDING" },
    });
    await wallet.creditPayment({ paymentId: payment.id, paymentIntentId: `pi_test_${randomUUID()}` });
    return payment;
  };

  const first = await paid();
  const taken = await wallet.refundPayment({ paymentId: first.id, reason: "Customer asked for it", actor: "admin:test@e2e.test" });
  assert.deepEqual({ status: taken.refund.status, needsProvider: taken.needsProvider, payment: taken.payment.status }, { status: "pending", needsProvider: true, payment: "PAID" });
  assert.equal((await assertBooks(user.id)).balanceCents, 0, "the credit left the wallet before the card refund is sent");

  const failed = await wallet.settleRefund({ refundId: taken.refund.id, outcome: "failed", detail: "card closed", actor: "admin:test@e2e.test" });
  assert.deepEqual({ status: failed.refund.status, changed: failed.changed }, { status: "not_sent", changed: true });
  let state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000, "the credit is back");
  assert.deepEqual(state.kinds, ["TOPUP", "REFUND", "ADJUSTMENT"]);
  assert.equal(state.lots[0].remainingCents, 5000);
  assert.equal(state.lots.length, 1, "back in the lot it came out of, with the expiry it had");
  assert.deepEqual(await wallet.settleRefund({ refundId: taken.refund.id, outcome: "succeeded", actor: "admin:test@e2e.test" }).then((r) => r.changed), false, "a settled refund is not settled again");
  assert.deepEqual(await wallet.settleRefund({ refundId: taken.refund.id, outcome: "failed", actor: "admin:test@e2e.test" }).then((r) => r.changed), false);
  const refused = noticesFor(user.id, "refund_failed");
  assert.deepEqual(refused.map((notice) => [notice.title, notice.email]), [["Refund could not be sent", true]], "the customer is told once that it did not go");
  assert.match(refused[0].body, /^€50\.00 could not be returned to your card\. €50\.00 is back in your balance\. Email \S+@\S+ and we will arrange another way\.$/);

  const again = await wallet.refundPayment({ paymentId: first.id, reason: "Second try", actor: "admin:test@e2e.test" });
  const done = await wallet.settleRefund({ refundId: again.refund.id, outcome: "succeeded", providerRefundId: "re_test_1", actor: "admin:test@e2e.test" });
  assert.deepEqual({ status: done.refund.status, changed: done.changed }, { status: "succeeded", changed: true });
  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.equal(state.payments[0].status, "REFUNDED");
  assert.ok(await prisma.notification.findFirst({ where: { userId: user.id, title: "Refund sent" } }));
  assert.deepEqual(noticesFor(user.id, "refund").map((notice) => [notice.title, notice.email]), [["Refund sent", true]]);
  assert.ok(await prisma.auditLog.findFirst({ where: { target: `payment:${first.id}`, action: "payment.refund.settled" } }));
  assert.ok(await prisma.auditLog.findFirst({ where: { target: `payment:${first.id}`, action: "payment.refund.not_sent" } }));
});

// A paid card top-up, as the Stripe webhook leaves it.
async function cardTopUp(user, cents) {
  const payment = await prisma.payment.create({
    data: { userId: user.id, provider: "stripe", providerId: `cs_test_${randomUUID()}`, amountCents: cents, status: "PENDING" },
  });
  await wallet.creditPayment({ paymentId: payment.id, paymentIntentId: `pi_test_${randomUUID()}` });
  return payment;
}

test("a card refund that fails after the provider took it: the credit comes back once, with a fresh 42 days", async () => {
  const { user } = await customer();
  const payment = await cardTopUp(user, 5000);
  const taken = await wallet.refundPayment({ paymentId: payment.id, reason: "Customer asked for it", actor: "admin:test@e2e.test" });
  await wallet.settleRefund({ refundId: taken.refund.id, outcome: "succeeded", providerRefundId: "re_test_late", actor: "admin:test@e2e.test" });
  let state = await assertBooks(user.id);
  assert.deepEqual({ balance: state.balanceCents, payment: state.payments[0].status }, { balance: 0, payment: "REFUNDED" });

  const report = { paymentId: payment.id, refundId: taken.refund.id, amountCents: 5000, providerRefundId: "re_test_late", detail: "expired_or_canceled_card" };
  const before = Date.now();
  const failed = await wallet.failRefund(report);
  assert.deepEqual(failed, { changed: true, matched: true, refundId: taken.refund.id, restoredCents: 5000 });

  // The same report again, also eight at once: nothing more happens.
  assert.deepEqual(await wallet.failRefund(report), { changed: false, matched: true, refundId: taken.refund.id, restoredCents: 0 });
  const repeats = await Promise.all(Array.from({ length: 8 }, () => wallet.failRefund(report)));
  assert.equal(repeats.filter((result) => result.changed).length, 0);

  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000, "the credit is back");
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents]), [
    ["TOPUP", 5000],
    ["REFUND", -5000],
    ["ADJUSTMENT", 5000],
  ]);
  assert.deepEqual(state.ledger.at(-1).meta, { paymentId: payment.id, refundId: taken.refund.id, reason: "refund_failed" });
  assert.equal(state.refunds[0].status, "failed");
  assert.equal(state.payments[0].status, "PAID", "the payment is no longer refunded");
  const returned = state.lots.find((lot) => lot.source === "refund_reversal");
  assert.deepEqual({ cents: returned?.cents, left: returned?.remainingCents, paymentId: returned?.paymentId }, { cents: 5000, left: 5000, paymentId: payment.id });
  const lifetime = returned.expiresAt.getTime() - before;
  assert.ok(lifetime >= 42 * DAY - 5000 && lifetime <= 42 * DAY + 60_000, "the returned credit has 42 days from now");

  const audits = await prisma.auditLog.findMany({ where: { target: `payment:${payment.id}`, action: "payment.refund.failed" } });
  assert.equal(audits.length, 1, "one audit row, whatever the number of reports");
  assert.equal(audits[0].actor, "system");
  assert.deepEqual(audits[0].meta, { refundId: taken.refund.id, cents: 5000, restoredCents: 5000, providerRefundId: "re_test_late", detail: "expired_or_canceled_card" });

  assert.deepEqual(noticesFor(user.id).map((notice) => [notice.title, notice.email]), [
    ["Refund sent", true],
    ["Refund could not be sent", true],
  ]);
  assert.match(noticesFor(user.id, "refund_failed")[0].body, /^€50\.00 could not be returned to your card\. €50\.00 is back in your balance\./);
});

test("after a failed card refund no second one is sent to that card, and staff close it with a note", async () => {
  const { user } = await customer();
  const payment = await cardTopUp(user, 5000);
  const other = await cardTopUp(user, 5000);
  const taken = await wallet.refundPayment({ paymentId: payment.id, amountCents: 2000, reason: "Customer asked for it", actor: "admin:test@e2e.test" });
  await wallet.settleRefund({ refundId: taken.refund.id, outcome: "succeeded", actor: "admin:test@e2e.test" });
  await wallet.failRefund({ paymentId: payment.id, refundId: taken.refund.id, amountCents: 2000, providerRefundId: "re_test_block" });

  assert.equal(await wallet.refundableCents(payment.id), 0);
  const again = () => wallet.refundPayment({ paymentId: payment.id, amountCents: 1000, reason: "Second try", actor: "admin:test@e2e.test" });
  await assert.rejects(again(), rejectedWith("REFUND_FAILED_BEFORE"));
  assert.equal(await wallet.refundableCents(other.id), 5000, "another top-up of the same customer is not affected");

  const handled = await wallet.acknowledgeFailedRefund({ refundId: taken.refund.id, actor: "admin:test@e2e.test", note: "Paid back by bank transfer" });
  assert.equal(handled.refund.status, "failed_handled");
  await assert.rejects(wallet.acknowledgeFailedRefund({ refundId: taken.refund.id, actor: "admin:test@e2e.test", note: "Again" }), rejectedWith("ALREADY_DECIDED"));
  await assert.rejects(wallet.acknowledgeFailedRefund({ refundId: "nope", actor: "admin:test@e2e.test" }), rejectedWith("REFUND_NOT_FOUND"));
  await assert.rejects(again(), rejectedWith("REFUND_FAILED_BEFORE"), "handled or not, that card is not tried again");

  const audit = await prisma.auditLog.findMany({ where: { target: `payment:${payment.id}`, action: "payment.refund.handled" } });
  assert.deepEqual(audit.map((row) => [row.actor, row.meta.refundId, row.meta.note]), [["admin:test@e2e.test", taken.refund.id, "Paid back by bank transfer"]]);
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 10_000, "marking it handled moves no money");
});

test("a failure that is reported while our refund is still pending closes it: the credit comes back once", async () => {
  const { user } = await customer();
  const payment = await cardTopUp(user, 5000);
  const taken = await wallet.refundPayment({ paymentId: payment.id, amountCents: 3000, reason: "Customer asked for it", actor: "admin:test@e2e.test" });
  const failed = await wallet.failRefund({ paymentId: payment.id, refundId: taken.refund.id, amountCents: 3000, providerRefundId: "re_test_early" });
  assert.deepEqual({ changed: failed.changed, restored: failed.restoredCents }, { changed: true, restored: 3000 });
  // Our own bookkeeping of the provider's first answer arrives afterwards and adds nothing.
  assert.equal((await wallet.settleRefund({ refundId: taken.refund.id, outcome: "succeeded", actor: "admin:test@e2e.test" })).changed, false);
  assert.equal((await wallet.settleRefund({ refundId: taken.refund.id, outcome: "failed", actor: "admin:test@e2e.test" })).changed, false);
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000);
  assert.equal(state.refunds[0].status, "failed");
  assert.deepEqual(noticesFor(user.id).map((notice) => notice.title), ["Refund could not be sent"], "never announced as sent");
});

test("a failed refund that was made at the provider gives back what it took; one we never saw moves nothing", async () => {
  const { user, domain } = await customer();
  const payment = await cardTopUp(user, 10_000);
  const run = await hold(user, domain, 5000);
  await settle(run, { status: "PARTIAL", internalCostCents: 400 }); // €50 spent, €50 left
  // €70 refunded in the provider's dashboard: only the €50 that is left can be taken back.
  assert.deepEqual(await wallet.applyProviderRefund({ paymentId: payment.id, cumulativeRefundedCents: 7000 }), { appliedCents: 7000, clawedBackCents: 5000 });
  assert.equal((await assertBooks(user.id)).balanceCents, 0);

  const failed = await wallet.failRefund({ paymentId: payment.id, amountCents: 7000, providerRefundId: "re_test_dashboard", detail: "declined" });
  assert.deepEqual({ changed: failed.changed, matched: failed.matched, restored: failed.restoredCents }, { changed: true, matched: true, restored: 5000 });
  assert.deepEqual(await wallet.failRefund({ paymentId: payment.id, amountCents: 7000, providerRefundId: "re_test_dashboard" }).then((r) => r.changed), false);
  let state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000, "exactly what the refund had taken is back");
  assert.match(noticesFor(user.id, "refund_failed")[0].body, /^€70\.00 could not be returned to your card\. €50\.00 is back in your balance\./);

  // Another failed refund on the same payment, one we have no record of.
  const unknown = await wallet.failRefund({ paymentId: payment.id, amountCents: 1500, providerRefundId: "re_test_unknown", detail: "unknown" });
  assert.deepEqual({ changed: unknown.changed, matched: unknown.matched, restored: unknown.restoredCents }, { changed: true, matched: false, restored: 0 });
  assert.deepEqual(await wallet.failRefund({ paymentId: payment.id, amountCents: 1500, providerRefundId: "re_test_unknown" }).then((r) => r.changed), false);
  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000, "no money moves for a refund we never recorded");
  const row = state.refunds.find((refund) => refund.id === unknown.refundId);
  assert.deepEqual(
    { status: row.status, cents: row.amountCents, reason: row.reason },
    { status: "failed", cents: 1500, reason: "Failed at the payment provider, not in our records (re_test_unknown)" },
    "it is on record for staff",
  );
  assert.equal(state.refunds.filter((refund) => refund.reason.startsWith(wallet.UNRECORDED_REFUND_FAILURE)).length, 1, "once");
  assert.equal(noticesFor(user.id, "refund_failed").length, 1, "the customer is not told about a refund that moved nothing of theirs");
});

test("two refunds of the same amount made at the provider: a repeated failure report of one never touches the other", async () => {
  const { user } = await customer();
  const payment = await cardTopUp(user, 10_000);
  await wallet.applyProviderRefund({ paymentId: payment.id, cumulativeRefundedCents: 2000 });
  await wallet.applyProviderRefund({ paymentId: payment.id, cumulativeRefundedCents: 4000 });
  assert.equal((await assertBooks(user.id)).balanceCents, 6000);

  const first = { paymentId: payment.id, amountCents: 2000, providerRefundId: "re_test_first" };
  assert.deepEqual(await wallet.failRefund(first).then((result) => [result.changed, result.restoredCents]), [true, 2000]);
  const repeats = await Promise.all(Array.from({ length: 6 }, () => wallet.failRefund(first)));
  assert.equal(repeats.filter((result) => result.changed).length, 0, "the same provider refund is handled once");
  let state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 8000, "one refund came back, the other one stands");
  assert.deepEqual(state.refunds.map((refund) => refund.status).sort(), ["failed", "succeeded"]);

  assert.deepEqual(await wallet.failRefund({ ...first, providerRefundId: "re_test_second" }).then((result) => [result.changed, result.restoredCents]), [true, 2000]);
  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 10_000);
  assert.deepEqual(state.refunds.map((refund) => refund.status), ["failed", "failed"]);
  assert.equal(noticesFor(user.id, "refund_failed").length, 2, "one notice per refund that failed");
});

test("a refund reported by the provider is taken back once, as far as the credit is still there", async () => {
  const { user, domain } = await customer();
  const payment = await prisma.payment.create({
    data: { userId: user.id, provider: "stripe", providerId: `cs_test_${randomUUID()}`, amountCents: 10_000, status: "PENDING" },
  });
  await wallet.creditPayment({ paymentId: payment.id });
  const run = await hold(user, domain, 5000);
  await settle(run, { status: "PARTIAL", internalCostCents: 400 }); // €50 spent, €50 left

  assert.deepEqual(await wallet.applyProviderRefund({ paymentId: payment.id, cumulativeRefundedCents: 3000 }), { appliedCents: 3000, clawedBackCents: 3000 });
  assert.deepEqual(await wallet.applyProviderRefund({ paymentId: payment.id, cumulativeRefundedCents: 3000 }), { appliedCents: 0, clawedBackCents: 0 }, "the same report again");
  let state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 2000);
  assert.equal(state.payments[0].status, "PAID");

  // The whole payment is refunded at the provider, but only €20 of it is still unused.
  assert.deepEqual(await wallet.applyProviderRefund({ paymentId: payment.id, cumulativeRefundedCents: 10_000 }), { appliedCents: 7000, clawedBackCents: 2000 });
  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0, "never below zero");
  assert.equal(state.payments[0].status, "REFUNDED");
  const audit = await prisma.auditLog.findMany({ where: { target: `payment:${payment.id}`, action: "payment.refund.provider" }, orderBy: { createdAt: "asc" } });
  assert.equal(audit.length, 2);
  assert.equal(audit[1].meta.shortfallCents, 5000, "what could not be taken back is on record");
});

test("our own card refund and the provider's report of it count once", async () => {
  const { user } = await customer();
  const payment = await prisma.payment.create({
    data: { userId: user.id, provider: "stripe", providerId: `cs_test_${randomUUID()}`, amountCents: 5000, status: "PENDING" },
  });
  await wallet.creditPayment({ paymentId: payment.id });
  const taken = await wallet.refundPayment({ paymentId: payment.id, amountCents: 2000, reason: "Customer asked for it", actor: "admin:test@e2e.test" });
  // The webhook arrives before we recorded the provider's answer.
  assert.deepEqual(await wallet.applyProviderRefund({ paymentId: payment.id, cumulativeRefundedCents: 2000 }), { appliedCents: 0, clawedBackCents: 0 });
  const refund = await prisma.refund.findUnique({ where: { id: taken.refund.id } });
  assert.equal(refund.status, "succeeded", "the report confirmed our pending refund");
  const settled = await prisma.auditLog.findMany({ where: { target: `payment:${payment.id}`, action: "payment.refund.settled" } });
  assert.deepEqual(settled.map((row) => [row.actor, row.meta.refundId]), [["system", taken.refund.id]], "the confirmation is on record");
  assert.equal(await prisma.notification.count({ where: { userId: user.id, title: "Refund sent" } }), 1, "the customer is told");

  // Our own bookkeeping of the provider's answer comes last and adds nothing.
  const late = await wallet.settleRefund({ refundId: taken.refund.id, outcome: "succeeded", providerRefundId: "re_test_1", actor: "admin:test@e2e.test" });
  assert.equal(late.changed, false);
  assert.equal(await prisma.notification.count({ where: { userId: user.id, title: "Refund sent" } }), 1);
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 3000);
  assert.equal(state.refunds.length, 1);
});

test("a refund or dispute reported for a payment that was never credited takes nothing from the wallet", async () => {
  const { user } = await customer({ balanceCents: 5000 });
  const never = await prisma.payment.create({
    data: { userId: user.id, provider: "stripe", providerId: `cs_test_${randomUUID()}`, amountCents: 5000, status: "PENDING" },
  });
  assert.deepEqual(await wallet.applyProviderRefund({ paymentId: never.id, cumulativeRefundedCents: 5000 }), { appliedCents: 0, clawedBackCents: 0 });
  assert.deepEqual(await wallet.applyDispute({ paymentId: never.id, amountCents: 5000, outcome: "opened" }), { changed: false, cents: 0 });
  const row = await prisma.payment.findUnique({ where: { id: never.id } });
  assert.equal(row.status, "FAILED", "a payment that was refunded before it was credited is closed");
  assert.equal((await wallet.creditPayment({ paymentId: never.id })).credited, false, "and can never be credited");
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000, "the customer's other credit is untouched");
  assert.equal(state.refunds.length, 0);
});

test("a card dispute takes the credit out; winning it brings the credit back", async () => {
  const won = await customer();
  const lost = await customer();
  for (const [who, outcome] of [[won, "won"], [lost, "lost"]]) {
    const payment = await prisma.payment.create({
      data: { userId: who.user.id, provider: "stripe", providerId: `cs_test_${randomUUID()}`, amountCents: 5000, status: "PENDING" },
    });
    await wallet.creditPayment({ paymentId: payment.id });
    assert.deepEqual(await wallet.applyDispute({ paymentId: payment.id, amountCents: 5000, outcome: "opened", disputeId: "dp_1" }), { changed: true, cents: 5000 });
    assert.deepEqual(await wallet.applyDispute({ paymentId: payment.id, amountCents: 5000, outcome: "opened", disputeId: "dp_1" }), { changed: false, cents: 0 });
    assert.equal((await assertBooks(who.user.id)).balanceCents, 0);

    const closed = await wallet.applyDispute({ paymentId: payment.id, amountCents: 5000, outcome, disputeId: "dp_1" });
    assert.deepEqual(closed, { changed: true, cents: outcome === "won" ? 5000 : 0 });
    assert.deepEqual(await wallet.applyDispute({ paymentId: payment.id, amountCents: 5000, outcome, disputeId: "dp_1" }), { changed: false, cents: 0 });
    const state = await assertBooks(who.user.id, outcome);
    assert.equal(state.balanceCents, outcome === "won" ? 5000 : 0, outcome);
    assert.equal(state.refunds[0].status, outcome === "won" ? "dispute_won" : "dispute_lost");
    assert.equal(state.payments[0].status, outcome === "won" ? "PAID" : "REFUNDED");

    // Each step is told once, in the portal and by mail, whatever the number of reports.
    const told = noticesFor(who.user.id, "dispute");
    assert.deepEqual(told.map((notice) => [notice.title, notice.email]), [
      ["Card dispute opened", true],
      ["Card dispute closed", true],
    ]);
    assert.match(told[0].body, /^Your bank opened a dispute for your top-up of €50\.00\. €50\.00 of unused credit was taken off your balance until the bank decides\./);
    assert.match(
      told[1].body,
      outcome === "won" ? /the payment stands\. €50\.00 is back in your balance\.$/ : /your bank reversed the payment\. Credit that was taken off your balance for this dispute is not returned\.$/,
    );
  }
});

// --------------------------------------------------------------- adjustments

test("a manual adjustment adds credit with its own 42-day lot, or removes available credit", async () => {
  const { user, domain } = await customer({ balanceCents: 5000 });
  const added = await wallet.adjustWallet({ userId: user.id, amountCents: 2500, reason: "Goodwill for a delayed run", actor: "admin:test@e2e.test" });
  assert.deepEqual(added, { availableCents: 7500, amountCents: 2500 });
  await hold(user, domain, 5000);
  await assert.rejects(wallet.adjustWallet({ userId: user.id, amountCents: -2501, reason: "Too much", actor: "admin:test@e2e.test" }), rejectedWith("ADJUSTMENT_EXCEEDS"));
  const removed = await wallet.adjustWallet({ userId: user.id, amountCents: -2500, reason: "Correction of a double credit", actor: "admin:test@e2e.test" });
  assert.equal(removed.availableCents, 0);

  const state = await assertBooks(user.id);
  assert.deepEqual({ balance: state.balanceCents, held: state.heldCents }, { balance: 5000, held: 5000 });
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents]), [
    ["TOPUP", 5000],
    ["ADJUSTMENT", 2500],
    ["HOLD", -5000],
    ["ADJUSTMENT", -2500],
  ]);
  assert.equal(state.ledger[1].meta.reason, "Goodwill for a delayed run");
  assert.ok(state.lots.some((lot) => lot.source === "adjustment" && lot.cents === 2500));
  const audits = await prisma.auditLog.findMany({ where: { target: `user:${user.id}`, action: "wallet.adjust" }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(audits.map((row) => row.meta.cents), [2500, -2500]);

  // The customer is told about each one, in the portal and by mail, with the reason staff gave. Not about the refused one.
  assert.deepEqual(
    noticesFor(user.id, "adjustment").map((notice) => [notice.title, notice.body, notice.email, notice.href]),
    [
      [
        "Support added €25.00 to your balance",
        "Our support team added €25.00 to your balance. It can be used for 42 days. The reason given: Goodwill for a delayed run.",
        true,
        "/wallet",
      ],
      [
        "Support removed €25.00 from your balance",
        "Our support team removed €25.00 from your balance. The reason given: Correction of a double credit.",
        true,
        "/wallet",
      ],
    ],
  );

  // A reason that already ends a sentence is not given a second full stop.
  await wallet.adjustWallet({ userId: user.id, amountCents: 1000, reason: "Sorry for the wait!", actor: "admin:test@e2e.test" });
  assert.equal(noticesFor(user.id, "adjustment").at(-1).body, "Our support team added €10.00 to your balance. It can be used for 42 days. The reason given: Sorry for the wait!");
});

test("a staff member cannot adjust their own balance, whichever way the account is recognised", async () => {
  const { user } = await customer({ balanceCents: 5000 });
  const own = { userId: user.id, amountCents: 10_000, reason: "A gift to myself" };
  await assert.rejects(wallet.adjustWallet({ ...own, actor: `admin:${user.email}` }), rejectedWith("OWN_ACCOUNT"), "the address in the actor is their own");
  await assert.rejects(wallet.adjustWallet({ ...own, actor: `admin:${user.email.toUpperCase()}` }), rejectedWith("OWN_ACCOUNT"), "in any spelling");
  await assert.rejects(wallet.adjustWallet({ ...own, actor: "admin:somebody-else@e2e.test", actorUserId: user.id }), rejectedWith("OWN_ACCOUNT"), "the signed-in account is the target");
  await assert.rejects(wallet.adjustWallet({ ...own, amountCents: -1000, actor: `admin:${user.email}` }), rejectedWith("OWN_ACCOUNT"), "removing is refused as well");

  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000, "nothing moved");
  assert.equal(await prisma.auditLog.count({ where: { target: `user:${user.id}`, action: "wallet.adjust" } }), 0);
  assert.deepEqual(noticesFor(user.id, "adjustment"), []);

  // A colleague can.
  const other = await customer();
  const done = await wallet.adjustWallet({ ...own, actor: `admin:${other.user.email}`, actorUserId: other.user.id });
  assert.equal(done.availableCents, 15_000);
});

test("an adjustment needs a reason, a real amount and a real account", async () => {
  const { user } = await customer({ balanceCents: 5000 });
  const adjust = (input) => wallet.adjustWallet({ userId: user.id, amountCents: 100, reason: "A real reason", actor: "admin:test@e2e.test", ...input });
  await assert.rejects(adjust({ reason: "" }), rejectedWith("REASON_REQUIRED"));
  await assert.rejects(adjust({ amountCents: 0 }), rejectedWith("INVALID_AMOUNT"));
  await assert.rejects(adjust({ amountCents: 10.5 }), rejectedWith("INVALID_AMOUNT"));
  await assert.rejects(adjust({ amountCents: 10_000_001 }), rejectedWith("INVALID_AMOUNT"));
  await assert.rejects(adjust({ userId: "no-such-user" }), rejectedWith("USER_NOT_FOUND"));
  assert.equal((await assertBooks(user.id)).balanceCents, 5000);
});

// ------------------------------------------------------- the wallet for a page

test("walletForDisplay takes expired credit off first and returns the wallet every page should show", async () => {
  const { user } = await customer();
  await addLot(user.id, 5000, { expiresInDays: -1 });
  await addLot(user.id, 7000, { expiresInDays: 20 });
  assert.equal((await prisma.wallet.findUnique({ where: { userId: user.id } })).balanceCents, 12_000, "the row still counts the expired credit");

  const shown = await wallet.walletForDisplay(user.id);
  assert.deepEqual([shown.userId, shown.balanceCents, shown.heldCents], [user.id, 7000, 0]);
  assert.deepEqual((await assertBooks(user.id)).kinds, ["TOPUP", "TOPUP", "EXPIRY"]);
  const [again, twice] = await Promise.all([wallet.walletForDisplay(user.id), wallet.walletForDisplay(user.id)]);
  assert.deepEqual([again.balanceCents, twice.balanceCents], [7000, 7000]);
  assert.equal((await assertBooks(user.id)).kinds.filter((kind) => kind === "EXPIRY").length, 1, "looking again removes nothing more");
  assert.equal(noticesFor(user.id, "credit_expired").length, 1);

  // An account that has no wallet row yet gets an empty one.
  const fresh = await prisma.user.create({ data: { email: uniqueEmail("money-nowallet"), emailVerified: new Date() } });
  const empty = await wallet.walletForDisplay(fresh.id);
  assert.deepEqual([empty.userId, empty.balanceCents, empty.heldCents], [fresh.id, 0, 0]);
  await assert.rejects(wallet.walletForDisplay("no-such-user"), rejectedWith("USER_NOT_FOUND"));
});

// ----------------------------------------------------- one checkout per press

test("a second press for the same amount gets the payment that is already open, within the time given", async () => {
  const { user } = await customer();
  const open = (cents, reuseWithinMs = 10 * 60 * 1000) => wallet.openTopupPayment({ userId: user.id, cents, provider: "stripe", reuseWithinMs });

  const first = await open(5000);
  assert.deepEqual([first.reused, first.payment.status, first.payment.amountCents, first.payment.provider], [false, "PENDING", 5000, "stripe"]);
  assert.match(first.payment.providerId, /^pending_/);
  const second = await open(5000);
  assert.deepEqual([second.reused, second.payment.id], [true, first.payment.id]);

  // Eight presses at the same moment: still that one payment.
  const many = await Promise.all(Array.from({ length: 8 }, () => open(5000)));
  assert.deepEqual([...new Set(many.map((entry) => entry.payment.id))], [first.payment.id]);

  const otherAmount = await open(20_000);
  assert.deepEqual([otherAmount.reused, otherAmount.payment.id === first.payment.id], [false, false], "another amount is another checkout");
  assert.equal((await open(5000, 0)).reused, false, "a caller that wants a new one gets a new one");

  // Older than the window, paid or closed: not offered again.
  await prisma.payment.updateMany({ where: { userId: user.id, amountCents: 5000 }, data: { createdAt: new Date(Date.now() - 11 * 60 * 1000) } });
  const later = await open(5000);
  assert.equal(later.reused, false, "after ten minutes a new checkout starts");
  await wallet.failPayment({ paymentId: later.payment.id, reason: "cancelled_by_customer" });
  assert.equal((await open(5000)).reused, false, "a cancelled checkout is not offered again");
  const eight = await Promise.all(Array.from({ length: 8 }, () => wallet.openTopupPayment({ userId: user.id, cents: 7500, provider: "stripe", reuseWithinMs: 600_000 })));
  assert.equal(new Set(eight.map((entry) => entry.payment.id)).size, 1, "eight first presses at once open one payment");
  assert.equal(eight.filter((entry) => !entry.reused).length, 1);

  await assert.rejects(open(4999), rejectedWith("INVALID_AMOUNT"));
  await assert.rejects(open(10_000_001), rejectedWith("INVALID_AMOUNT"));
  assert.equal((await assertBooks(user.id)).balanceCents, 0, "opening a checkout credits nothing");
});

// ------------------------------------------------------------ reconciliation

test("the books check lists a wallet that does not add up, and not one that does", async () => {
  const good = await customer({ balanceCents: 5000 });
  const bad = await customer({ balanceCents: 5000 });
  await prisma.wallet.update({ where: { userId: bad.user.id }, data: { balanceCents: 4000 } });
  const report = await wallet.walletBooks(200);
  const listed = report.differences.map((row) => row.userId);
  assert.ok(report.wallets >= 2);
  assert.equal(listed.includes(good.user.id), false);
  const row = report.differences.find((entry) => entry.userId === bad.user.id);
  assert.deepEqual(
    { balance: row?.balanceCents, ledger: row?.ledgerCents, lots: row?.lotCents },
    { balance: 4000, ledger: 5000, lots: 5000 },
  );
  // Leave the test database consistent again.
  await prisma.wallet.update({ where: { userId: bad.user.id }, data: { balanceCents: 5000 } });
});
