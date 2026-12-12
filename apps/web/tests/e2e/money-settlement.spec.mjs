// What the customer sees after a run is settled: the wallet page and the run page must
// tell the same story about the same money. The runs are driven through the worker API,
// the browser only reads. One run at a time is in steps 11a and 11b of customer-journey.spec.mjs.

import { expect, test } from "@playwright/test";
import { signIn } from "../support/browser.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { cents, ledgerOfRun, statCard, walletFigures } from "../support/journey.mjs";
import { assertBooks } from "../support/money.mjs";
import { PRICE, cancelAsCustomer, claimRun, closeRuns, drainQueue, mustQueue, runCustomer, seededWorker, uploadReport } from "../support/runs.mjs";

const worker = seededWorker();
const created = [];

test.afterAll(async () => {
  await closeRuns(created);
  await disconnect();
});

const ledgerCard = (page) => page.getByRole("heading", { name: "Ledger", exact: true }).locator("xpath=../..");

/** One run of this customer, from the form to the end the test asks for. Returns the run id. */
async function settle(customer, how) {
  await drainQueue();
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id });
  created.push(runId);
  const claim = await claimRun(worker, runId);
  if (how === "cancelled") {
    await cancelAsCustomer(customer.client, runId);
    expect((await worker.complete(runId, { status: "CANCELLED", internalCostCents: 200 })).status).toBe(200);
    return runId;
  }
  if (how === "failed") {
    expect((await worker.complete(runId, { status: "FAILED", internalCostCents: 300, error: "The scanner crashed" })).status).toBe(200);
    return runId;
  }
  expect((await uploadReport(worker, runId, claim.reportKey)).status).toBe(200);
  const clean = how === "clean";
  const done = await worker.complete(runId, {
    status: "COMPLETE",
    internalCostCents: 240,
    coverage: { complete: clean },
    findings: clean ? [] : [{ title: "Invoice of another account is readable", severity: "high", status: "confirmed" }],
  });
  expect(done.status).toBe(200);
  return runId;
}

test("four runs with four endings: for each one the wallet's rows add up to what its run page says was charged", async ({ page, context }) => {
  const customer = await runCustomer({ prefix: "money-e2e-four", balanceCents: 4 * PRICE.RECON });
  const runs = {
    normal: await settle(customer, "normal"),
    clean: await settle(customer, "clean"),
    failed: await settle(customer, "failed"),
    cancelled: await settle(customer, "cancelled"),
  };
  const expected = { normal: PRICE.RECON, clean: 5000, failed: 0, cancelled: 2500 };
  await signIn(context, customer.user.email);

  await page.goto("/wallet");
  const spent = Object.values(expected).reduce((sum, value) => sum + value, 0);
  expect(await walletFigures(page)).toEqual({ availableCents: 4 * PRICE.RECON - spent, balanceCents: 4 * PRICE.RECON - spent, heldCents: 0 });
  // The top-up, then per run: hold and release, plus a charge (normal, cancelled), a charge and a credit (clean), or nothing (failed).
  await expect(ledgerCard(page)).toContainText("13 entries, newest first");

  const inWallet = {};
  for (const [name, runId] of Object.entries(runs)) {
    const rows = await ledgerOfRun(page, runId);
    expect(rows.map((row) => row[0]).reverse().slice(0, 2), `${name}: every run starts with a hold that is released`).toEqual(["HOLD", "RELEASE"]);
    // The hold and its release cancel out: what is left is what the run cost.
    inWallet[name] = rows.reduce((cost, row) => cost - row[2], 0);
  }
  expect(inWallet).toEqual(expected);
  expect(await ledgerOfRun(page, runs.cancelled)).toContainEqual(["CHARGE", "Charged for the work done before the run was stopped", -2500, 4 * PRICE.RECON - spent]);

  for (const [name, runId] of Object.entries(runs)) {
    await page.goto(`/assessments/${runId}`);
    const charged = await statCard(page, "Budget used").locator("p").nth(1).innerText();
    expect(cents(charged), `${name}: the run page shows what the wallet shows`).toBe(inWallet[name]);
    await expect(statCard(page, "Budget used")).toContainText("final amount");
    await expect(statCard(page, "Price")).toContainText("hold released");
  }
  await expect(page.getByText("The work done before the stop was charged and the rest of the hold is back on your balance.").first()).toBeVisible();

  const state = await assertBooks(customer.user.id);
  expect(state.heldCents).toBe(0);
  const rows = await prisma.run.findMany({ where: { id: { in: Object.values(runs) } }, select: { id: true, chargedCents: true } });
  expect(Object.fromEntries(rows.map((row) => [row.id, row.chargedCents]))).toEqual(Object.fromEntries(Object.entries(runs).map(([name, id]) => [id, expected[name]])));
});
