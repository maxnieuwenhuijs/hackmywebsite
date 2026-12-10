// Where the run lifecycle meets the wallet: every run is settled by settleRun() of the
// money area, the clean-result rule decides on what the worker itself reported, a
// credit under review is shown as such, and a heartbeat that lands in the middle of a
// settlement breaks nothing. Contract D9 and section 5.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { waitForApp } from "../support/http.mjs";
import { inbox, waitForMail } from "../support/mail.mjs";
import { PRICE, claimRun, closeRuns, drainQueue, mustQueue, runCustomer, seededWorker, sleep, textOf, uploadReport } from "../support/runs.mjs";

const worker = seededWorker();
const created = [];

before(async () => {
  await waitForApp();
});

after(async () => {
  await closeRuns(created);
  await disconnect();
});

const runRow = (id) => prisma.run.findUniqueOrThrow({ where: { id } });
const walletOf = (userId) => prisma.wallet.findUniqueOrThrow({ where: { userId } });
const ledgerOf = (runId) => prisma.ledgerEntry.findMany({ where: { runId }, orderBy: { createdAt: "asc" } });
const kinds = (rows) => rows.map((row) => [row.kind, row.amountCents]);

/** Queue a package from a balance of exactly its price (a Quick scan unless told otherwise), claim and seal it, ready to be completed. */
async function sealed(prefix, { tier = "RECON", balanceCents = PRICE[tier] } = {}) {
  const customer = await runCustomer({ prefix, balanceCents });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id, tier });
  created.push(runId);
  const claim = await claimRun(worker, runId);
  const upload = await uploadReport(worker, runId, claim.reportKey);
  assert.equal(upload.status, 200);
  return { ...customer, runId, claim, upload };
}

async function runPage(customer) {
  const response = await customer.client.get(`/assessments/${customer.runId}`);
  assert.equal(response.status, 200);
  return textOf(await response.text());
}

test("a clean result: the customer pays what we keep, the rest is credited back at once, and the run page says so", async () => {
  await drainQueue();
  const since = Date.now();
  const customer = await sealed("runs-clean");

  // A completed Quick scan is charged its price, €249.00. Clean: we keep €50.00 and €199.00 comes back.
  const done = await worker.complete(customer.runId, {
    status: "COMPLETE",
    internalCostCents: 240,
    coverage: { routesProbed: 41, complete: true },
    findings: [
      { title: "Server banner shows a version", severity: "low", status: "confirmed", endpoint: "/" },
      { title: "Possible open redirect", severity: "medium", status: "suspected", endpoint: "/go" },
      { title: "Reported by a scanner, not real", severity: "critical", status: "false-positive", endpoint: "/x" },
    ],
  });
  assert.deepEqual(done.body, { status: "COMPLETE", chargedCents: 5000, bundleId: customer.upload.body.bundleId }, "chargedCents is what the customer pays after the credit");

  const run = await runRow(customer.runId);
  assert.deepEqual([run.status, run.chargedCents, run.internalCostCents, run.cleanCert], ["COMPLETE", 5000, 240, true]);
  assert.equal(run.findings.length, 3, "the short form of the findings is kept");
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [19_900, 0]);
  assert.deepEqual(kinds(await ledgerOf(customer.runId)), [["HOLD", -24_900], ["RELEASE", 24_900], ["CHARGE", -24_900], ["CLEAN_CREDIT", 19_900]]);

  const page = await runPage(customer);
  assert.ok(page.includes("Clean result"), "the run page names the clean result");
  assert.ok(page.includes("Credited back"));
  assert.ok(page.includes("We credited €199.00 back to your balance. This run cost you €50.00."));
  assert.ok(!page.includes("under review"));
  const credit = await waitForMail({ to: customer.user.email, subject: "Clean result: €199.00 credited back", since });
  assert.match(credit.text, /credited €199\.00 back to your balance/);
  const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.finish", target: `run:${customer.runId}` } });
  assert.deepEqual([audit.meta.status, audit.meta.chargedCents, audit.meta.clean], ["COMPLETE", 5000, true]);
});

test("a result is clean only when the worker said so in its completion: complete coverage and its own list of findings", async () => {
  // Each of these is a finished Quick scan with a sealed report: its €249.00 price unless it is clean, then €50.00.
  const cases = [
    ["coverage that is not complete", { coverage: { routesProbed: 12, complete: false }, findings: [] }, false],
    ["no coverage at all", { findings: [] }, false],
    ["coverage that says complete as a word, not as a fact", { coverage: { complete: "true" }, findings: [] }, false],
    ["no findings list in the completion", { coverage: { complete: true } }, false],
    ["a confirmed medium finding", { coverage: { complete: true }, findings: [{ title: "Stored XSS in the profile", severity: "medium", status: "confirmed" }] }, false],
    ["a suspected high finding", { coverage: { complete: true }, findings: [{ title: "Maybe SQL injection", severity: "high", status: "suspected" }] }, false],
    ["a finding with a severity nobody knows", { coverage: { complete: true }, findings: [{ title: "Odd one", severity: "spicy" }] }, false],
    ["a finding without a title or severity", { coverage: { complete: true }, findings: [{ endpoint: "/somewhere" }] }, false],
    ["something in the list that is not a finding", { coverage: { complete: true }, findings: ["text"] }, false],
    ["an empty list and complete coverage", { coverage: { complete: true }, findings: [] }, true],
  ];
  for (const [what, body, clean] of cases) {
    await drainQueue();
    const customer = await sealed("runs-cleanrule");
    // An earlier progress report with an empty list must not make a later completion clean by itself.
    assert.equal((await worker.progress(customer.runId, { internalCostCents: 100, findings: [], coverage: { complete: true } })).status, 200);
    const done = await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 240, ...body });
    assert.equal(done.status, 200, what);
    assert.equal(done.body.chargedCents, clean ? 5000 : PRICE.RECON, what);
    const run = await runRow(customer.runId);
    assert.equal(run.cleanCert, clean, `${what}: the clean mark on the run`);
    const page = await runPage(customer);
    assert.equal(page.includes("Credited back"), clean, `${what}: the run page`);
    assert.equal((await walletOf(customer.user.id)).balanceCents, clean ? 19_900 : 0, what);
  }
});

test("a PARTIAL result is never clean: the clean mark and the credit exist for COMPLETE only", async () => {
  await drainQueue();
  const partial = await sealed("runs-partial-clean");
  const done = await worker.complete(partial.runId, { status: "PARTIAL", internalCostCents: 240, coverage: { complete: true }, findings: [] });
  assert.deepEqual([done.body.status, done.body.chargedCents], ["PARTIAL", 3000]);
  assert.equal((await runRow(partial.runId)).cleanCert, null, "the clean mark exists for COMPLETE only");
  assert.ok(!(await runPage(partial)).includes("Clean result"));
});

test("a clean credit above €250 waits for staff, the full charge stands until then, and the run page says the credit is under review", async () => {
  await drainQueue();
  const since = Date.now();
  const customer = await sealed("runs-review", { tier: "PENTEST" });

  // A completed Pentest is charged its price, €990.00. Clean would keep its €100.00 clean fee and credit €890.00: above €250.
  const done = await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 3200, coverage: { complete: true }, findings: [] });
  assert.deepEqual(done.body, { status: "COMPLETE", chargedCents: 99_000, bundleId: customer.upload.body.bundleId });
  const run = await runRow(customer.runId);
  assert.deepEqual([run.status, run.chargedCents, run.cleanCert], ["COMPLETE", 99_000, true]);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [0, 0]);
  const review = await prisma.refund.findFirstOrThrow({ where: { runId: customer.runId, reason: "clean_result" } });
  assert.deepEqual([review.status, review.amountCents], ["pending_review", 89_000]);
  assert.deepEqual(kinds(await ledgerOf(customer.runId)), [["HOLD", -99_000], ["RELEASE", 99_000], ["CHARGE", -99_000]]);

  const page = await runPage(customer);
  assert.ok(page.includes("Credit under review"), "the chip");
  assert.ok(page.includes("The credit of €890.00 is under review: a credit above €250.00 is checked by our team before it is added."));
  assert.ok(page.includes("Until that is decided the charge of €990.00 stands."));
  assert.ok(!page.includes("Credited back"));
  const mail = await waitForMail({ to: customer.user.email, subject: "Clean result credit is being checked", since });
  assert.match(mail.text, /€890\.00/);
});

test("the moment the report is ready, the customer gets exactly one mail and one notice: the delivery mail with the code", async () => {
  await drainQueue();
  const customer = await sealed("runs-onemail");
  // Everything before the completion (queued, started) is out of the picture.
  await waitForMail({ to: customer.user.email, subject: "Your assessment started" });
  await sleep(1200);
  const since = Date.now();

  const done = await worker.complete(customer.runId, {
    status: "COMPLETE",
    internalCostCents: 240,
    coverage: { complete: false },
    findings: [{ title: "Invoice of another account is readable", severity: "high", status: "confirmed", endpoint: "/api/invoices/1005" }],
  });
  assert.deepEqual([done.body.status, done.body.chargedCents], ["COMPLETE", PRICE.RECON]);

  const delivery = await waitForMail({ to: customer.user.email, subject: `Sealed report ready for ${customer.domain.hostname}`, since });
  assert.match(delivery.text, /\b\d{3}[- ]?\d{3}\b|code/i, "the mail carries the delivery code");
  // Give a second mail every chance to arrive, then count.
  await sleep(4000);
  const mails = await inbox({ to: customer.user.email, since });
  assert.deepEqual(mails.map((mail) => mail.subject), [`Sealed report ready for ${customer.domain.hostname}`], "one mail, not one per notification");

  // In the portal it is one notice too, the same one, and it leads to the run.
  const notices = await prisma.notification.findMany({ where: { userId: customer.user.id, createdAt: { gte: new Date(since) } }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(
    notices.map((notice) => [notice.kind, notice.title, notice.href]),
    [["report_ready", `Sealed report ready for ${customer.domain.hostname}`, `/assessments/${customer.runId}`]],
    "one notice, not a second one that says the run finished",
  );
  assert.equal(await prisma.emailOutbox.count({ where: { userId: customer.user.id, createdAt: { gte: new Date(since) } } }), 1, "one row in the outbox");
});

test("heartbeats and progress reports that land in the middle of a settlement break nothing: the run is settled once and the worker is answered", async () => {
  // The money area settles in a READ COMMITTED transaction with the wallet row locked first.
  // A worker writes its run row all the time, so this is the race to try: many writes on the
  // run row while complete is being settled.
  const rounds = 6;
  for (let round = 1; round <= rounds; round++) {
    await drainQueue();
    const customer = await sealed(`runs-race-${round}`);
    const noise = [];
    for (let index = 0; index < 14; index++) {
      noise.push(worker.heartbeat(customer.runId, { version: `race-${index}` }));
      if (index % 2 === 0) noise.push(worker.progress(customer.runId, { internalCostCents: 200 + index, findings: [{ title: `Finding ${index}`, severity: "high" }] }));
      if (index % 3 === 0) noise.push(worker.events(customer.runId, [{ seq: 1000 + index, type: "thought", payload: { text: `note ${index}` } }]));
    }
    const [done, ...answers] = await Promise.all([
      worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 240, coverage: { complete: false }, findings: [{ title: "Real one", severity: "high" }] }),
      ...noise,
    ]);

    assert.equal(done.status, 200, `round ${round}: complete is answered, got ${done.status} ${JSON.stringify(done.body)}`);
    assert.deepEqual([done.body.status, done.body.chargedCents], ["COMPLETE", PRICE.RECON], `round ${round}`);
    const statuses = answers.map((answer) => answer.status);
    assert.ok(statuses.every((status) => status === 200 || status === 409), `round ${round}: no call fails, statuses ${[...new Set(statuses)].join(", ")}`);

    const run = await runRow(customer.runId);
    assert.deepEqual([run.status, run.chargedCents, run.internalCostCents, run.leaseExpiresAt], ["COMPLETE", PRICE.RECON, 240, null], `round ${round}: the run row is the settled one`);
    assert.deepEqual(run.findings.map((finding) => finding.title), ["Real one"], `round ${round}: a late progress report does not overwrite the final findings`);
    const wallet = await walletOf(customer.user.id);
    assert.deepEqual([wallet.balanceCents, wallet.heldCents], [0, 0], `round ${round}: charged once`);
    assert.deepEqual(kinds(await ledgerOf(customer.runId)), [["HOLD", -24_900], ["RELEASE", 24_900], ["CHARGE", -24_900]], `round ${round}: one settlement in the ledger`);
    assert.equal(await prisma.auditLog.count({ where: { action: "run.finish", target: `run:${customer.runId}` } }), 1, `round ${round}`);

    // And a second completion moves nothing.
    const again = await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 400 });
    assert.equal(again.status, 409);
    assert.equal((await walletOf(customer.user.id)).balanceCents, 0);
  }
});

test("a cost the portal cannot read is refused with 400 and settles nothing", async () => {
  await drainQueue();
  const customer = await sealed("runs-badcost");
  for (const cost of [-1, 12.5, "240", Number.MAX_SAFE_INTEGER, null]) {
    const answer = await worker.complete(customer.runId, { status: "COMPLETE", ...(cost === null ? {} : { internalCostCents: cost }) });
    if (cost === null) {
      // No cost in the completion: a completed run costs its package price whatever it used.
      assert.equal(answer.status, 200);
      assert.equal(answer.body.chargedCents, PRICE.RECON);
    } else {
      assert.equal(answer.status, 400, `cost ${String(cost)}`);
      assert.equal((await runRow(customer.runId)).status, "REPORTING", "nothing was settled");
    }
  }
  assert.deepEqual([(await walletOf(customer.user.id)).balanceCents, (await walletOf(customer.user.id)).heldCents], [0, 0]);
});
