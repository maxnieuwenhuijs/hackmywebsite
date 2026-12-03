// What the customer sees after a run is settled: the wallet page and the run page must
// tell the same story about the same money. The runs are driven through the worker API,
// the browser only reads.

import { expect, test } from "@playwright/test";
import { signIn, trackPageErrors } from "../support/browser.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { cents, ledgerRows, statCard, walletFigures } from "../support/journey.mjs";
import { assertBooks } from "../support/money.mjs";
import { PRICE, cancelAsCustomer, claimRun, closeRuns, drainQueue, mustQueue, runCustomer, seededWorker, uploadReport } from "../support/runs.mjs";

const worker = seededWorker();
const created = [];

test.afterAll(async () => {
  await closeRuns(created);
  await disconnect();
});

const ledgerCard = (page) => page.getByRole("heading", { name: "Ledger", exact: true }).locator("xpath=../..");
const lotsCard = (page) => page.getByRole("heading", { name: "Credit lots" }).locator("xpath=../..");

/** The ledger rows on /wallet that link to one run, newest first, as [kind, text, cents, available after]. */
async function ledgerOfRun(page, runId) {
  const rows = ledgerCard(page).locator("xpath=./div[2]/div").filter({ has: page.locator(`a[href="/assessments/${runId}"]`) });
  const texts = await rows.allInnerTexts();
  return texts.map((text) => {
    const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
    return [lines[0], lines[1], cents(lines.at(-1)), cents(text.match(/available after (-?€[\d,.]+)/)[1])];
  });
}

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

test("after a normal completion of a Quick scan the wallet and the run page show the €249.00 price charged and €51.00 left", async ({ page, context }) => {
  const customer = await runCustomer({ prefix: "money-e2e-normal", balanceCents: 30_000 });
  const runId = await settle(customer, "normal");
  await signIn(context, customer.user.email);
  const errors = trackPageErrors(page);

  await page.goto("/wallet");
  expect(await walletFigures(page)).toEqual({ availableCents: 5_100, balanceCents: 5_100, heldCents: 0 });
  expect(await ledgerRows(page)).toEqual([
    { kind: "CHARGE", cents: -24_900 },
    { kind: "RELEASE", cents: 24_900 },
    { kind: "HOLD", cents: -24_900 },
    { kind: "TOPUP", cents: 30_000 },
  ]);
  expect(await ledgerOfRun(page, runId)).toEqual([
    ["CHARGE", "Charged for the run", -24_900, 5_100],
    ["RELEASE", "Hold released", 24_900, 30_000],
    ["HOLD", "Price held for a run", -24_900, 5_100],
  ]);
  await expect(ledgerCard(page)).toContainText("4 entries, newest first");
  await expect(ledgerCard(page)).toContainText(`run for ${customer.domain.hostname}`);
  await expect(ledgerCard(page)).toContainText("-€249.00");
  await expect(ledgerCard(page)).toContainText("available after €51.00");
  await expect(lotsCard(page)).toContainText("€51.00 left");
  await expect(lotsCard(page)).toContainText("from €300.00");

  await page.goto(`/assessments/${runId}`);
  await expect(statCard(page, "Price")).toContainText("€249.00");
  await expect(statCard(page, "Price")).toContainText("hold released");
  await expect(statCard(page, "Charged")).toContainText("€249.00");
  await expect(statCard(page, "Charged")).toContainText("final amount");
  await expect(page.getByRole("heading", { name: "Clean result" })).toHaveCount(0);
  await assertBooks(customer.user.id);
  expect(errors).toEqual([]);
});

test("after a clean completion of a Quick scan both pages show €15.00 kept and €234.00 credited back", async ({ page, context }) => {
  const customer = await runCustomer({ prefix: "money-e2e-clean", balanceCents: PRICE.RECON });
  const runId = await settle(customer, "clean");
  await signIn(context, customer.user.email);
  const errors = trackPageErrors(page);

  await page.goto("/wallet");
  expect(await walletFigures(page)).toEqual({ availableCents: 23_400, balanceCents: 23_400, heldCents: 0 });
  expect(await ledgerOfRun(page, runId)).toEqual([
    ["CLEAN_CREDIT", "Clean result: charge credited back", 23_400, 23_400],
    ["CHARGE", "Charged for the run", -24_900, 0],
    ["RELEASE", "Hold released", 24_900, 24_900],
    ["HOLD", "Price held for a run", -24_900, 0],
  ]);
  await expect(ledgerCard(page)).toContainText("5 entries, newest first");
  await expect(ledgerCard(page)).toContainText("+€234.00");
  await expect(ledgerCard(page)).toContainText("available after €234.00");
  await expect(lotsCard(page)).toContainText("€234.00 left");

  await page.goto(`/assessments/${runId}`);
  await expect(statCard(page, "Charged")).toContainText("€15.00");
  await expect(statCard(page, "Charged")).toContainText("final amount");
  await expect(page.getByRole("heading", { name: "Clean result" })).toBeVisible();
  await expect(page.getByText("We credited €234.00 back to your balance. This run cost you €15.00.")).toBeVisible();
  await assertBooks(customer.user.id);
  expect(errors).toEqual([]);
});

test("four runs with four endings: for each one the wallet's rows add up to what its run page says was charged", async ({ page, context }) => {
  const customer = await runCustomer({ prefix: "money-e2e-four", balanceCents: 4 * PRICE.RECON });
  const runs = {
    normal: await settle(customer, "normal"),
    clean: await settle(customer, "clean"),
    failed: await settle(customer, "failed"),
    cancelled: await settle(customer, "cancelled"),
  };
  const expected = { normal: PRICE.RECON, clean: 1500, failed: 0, cancelled: 2500 };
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
    const charged = await statCard(page, "Charged").locator("p").nth(1).innerText();
    expect(cents(charged), `${name}: the run page shows what the wallet shows`).toBe(inWallet[name]);
    await expect(statCard(page, "Charged")).toContainText("final amount");
    await expect(statCard(page, "Price")).toContainText("hold released");
  }
  await expect(page.getByText("The work done before the stop was charged and the rest of the hold is back on your balance.").first()).toBeVisible();

  const state = await assertBooks(customer.user.id);
  expect(state.heldCents).toBe(0);
  const rows = await prisma.run.findMany({ where: { id: { in: Object.values(runs) } }, select: { id: true, chargedCents: true } });
  expect(Object.fromEntries(rows.map((row) => [row.id, row.chargedCents]))).toEqual(Object.fromEntries(Object.entries(runs).map(([name, id]) => [id, expected[name]])));
});
