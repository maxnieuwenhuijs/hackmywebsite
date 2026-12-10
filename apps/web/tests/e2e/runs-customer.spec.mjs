// The customer's side of a run, in a real browser: the steps that queue it (consent for
// every depth, a second consent for Deep), stopping it, and the live notes on its page.
// The tests that claim from the global run queue drain it first and finish their run.

import { expect, test } from "@playwright/test";
import { signIn, trackPageErrors } from "../support/browser.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { appErrors, backButton, chooseTest, hydrated, nextButton, queueAssessment, queueRunOverHttp, runIdFromUrl, runStatusBadge, statCard, stepHeading, swarmPanel } from "../support/journey.mjs";
import { PRICE, claimRun, closeRuns, runCustomer, seededWorker, uploadReport } from "../support/runs.mjs";

const worker = seededWorker();
const runIds = [];

test.afterAll(async () => {
  await closeRuns(runIds);
  await disconnect();
});

const DEEP_WORDS = "For this Deep assessment I explicitly consent to tests that change data.";

test("the form asks for the authorization for every package and for a second consent only for Deep (D7, D13)", async ({ page, context }) => {
  const errors = trackPageErrors(page);
  const { user, domain } = await runCustomer({ prefix: "runs-form", balanceCents: PRICE.DEEP, signIn: false });
  await signIn(context, user.email);

  const tier = (id) => page.locator(`input[name="tier"][value="${id}"]`);
  const consent = page.locator('input[name="consent"]');
  const deepConsent = page.locator('input[name="consentDeep"]');
  // One button per package; only the button of the chosen package shows, with its price.
  const submit = (id) => page.locator(`button[data-start="${id}"]`);
  /** From the last step back to the packages, another one, and on again. */
  const chooseAgain = async (id) => {
    await backButton(page).click();
    await expect(stepHeading(page)).toHaveText("Which package?");
    await tier(id).check();
    await nextButton(page).click();
    await expect(stepHeading(page)).toHaveText("Agree and start");
  };

  // Step 1, the site: the only one is chosen already. Step 2, the package: the Pentest, unless the customer says otherwise.
  await page.goto("/assessments/new");
  await hydrated(nextButton(page));
  await nextButton(page).click();
  await expect(stepHeading(page)).toHaveText("Which package?");
  await expect(tier("PENTEST")).toBeChecked();
  // What is in a package shows for the one that is chosen.
  await expect(page.getByText("Usually 12 to 24 hours once it starts")).toBeVisible();
  await expect(page.getByText("Usually 2 to 6 hours once it starts")).toBeHidden();
  await nextButton(page).click();

  // Step 3: the price and the authorization, on one screen.
  await expect(stepHeading(page)).toHaveText("Agree and start");
  await expect(page.getByText("I own the selected domain or I am authorized to act for its owner.", { exact: false })).toBeVisible();
  await expect(page.getByText("Your balance: €2,490.00 available")).toBeVisible();
  await expect(submit("PENTEST")).toBeVisible();
  await expect(submit("PENTEST")).toHaveText(/Start with €990 from your balance/);
  await expect(submit("RECON")).toBeHidden();

  // The second consent is there for Deep only.
  for (const id of ["RECON", "PENTEST"]) {
    await chooseAgain(id);
    await expect(deepConsent, `${id} has one consent box`).toBeHidden();
    await expect(page.getByRole("checkbox")).toHaveCount(1);
  }
  await chooseAgain("DEEP");
  await expect(deepConsent).toBeVisible();
  await expect(page.getByText(DEEP_WORDS, { exact: false })).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(2);
  await chooseAgain("PENTEST");
  await expect(deepConsent).toBeHidden();

  // The browser stops the obvious mistake before anything is sent.
  await submit("PENTEST").click();
  expect(await consent.evaluate((element) => element.validity.valueMissing), "the authorization box is required").toBe(true);
  await chooseAgain("DEEP");
  await consent.check();
  await expect(submit("DEEP")).toHaveText(/Start with €2,490 from your balance/);
  await submit("DEEP").click();
  expect(await deepConsent.evaluate((element) => element.validity.valueMissing), "and so is the second box, for Deep").toBe(true);
  await expect(stepHeading(page)).toHaveText("Agree and start");

  // What the browser lets through, the server refuses with a sentence, and nothing is held.
  await deepConsent.evaluate((element) => element.removeAttribute("required"));
  await submit("DEEP").click();
  await expect(page).toHaveURL(/\/assessments\/new\?(.*&)?error=consent-deep(&|$)/);
  await expect(page.getByText("A Deep assessment needs your explicit consent for tests that change data. Tick the second box as well.")).toBeVisible();
  await expect(stepHeading(page), "on the step it is about").toHaveText("Agree and start");
  expect(await prisma.run.count({ where: { userId: user.id } }), "no run was queued by a refused form").toBe(0);
  expect((await prisma.wallet.findUniqueOrThrow({ where: { userId: user.id } })).heldCents).toBe(0);

  // Both boxes: the run is queued from the balance and the record holds both statements.
  await expect(tier("DEEP"), "the choice is kept").toBeChecked();
  await consent.check();
  await deepConsent.check();
  await submit("DEEP").click();
  await page.waitForURL(/\/assessments\/(?!new)[a-z0-9]+$/);
  const runId = runIdFromUrl(page.url());
  runIds.push(runId);
  await expect(runStatusBadge(page)).toHaveText("QUEUED");
  await expect(statCard(page, "Package")).toContainText("Deep");
  await expect(statCard(page, "Price")).toContainText("€2,490.00");
  await expect(statCard(page, "Progress updates")).toContainText("0 / 3");
  await expect(page.getByText(/Authorized by you on \d\d\/\d\d\/\d{4}, including tests that change data\. We keep this record with the run\./)).toBeVisible();
  const record = await prisma.runAuthorization.findUniqueOrThrow({ where: { runId } });
  expect([record.aggressive, record.hostname, record.tier, record.accountEmail]).toEqual([true, domain.hostname, "DEEP", user.email]);
  expect(record.statement).toContain("I own the selected domain or I am authorized to act for its owner.");
  expect(record.statement).toContain(DEEP_WORDS);
  expect((await prisma.wallet.findUniqueOrThrow({ where: { userId: user.id } })).heldCents).toBe(PRICE.DEEP);
  expect(appErrors(errors)).toEqual([]);
});

test("what is missing before a run can be queued is named, with the way to fix it", async ({ browser }) => {
  const noKey = await runCustomer({ prefix: "runs-nokey", key: false, signIn: false });
  const first = await browser.newContext();
  await signIn(first, noKey.user.email);
  const page = await first.newPage();
  await page.goto("/assessments/new");
  await expect(page.getByText("Two things are needed before a test can start.", { exact: false })).toBeVisible();
  await expect(page.locator("button[data-start]")).toHaveCount(0);
  const card = (title) => page.locator("p", { hasText: new RegExp(`^${title}$`) }).locator("xpath=..");
  await expect(card("Balance"), "a balance is not needed: a test can be paid at checkout").toHaveCount(0);
  await expect(card("Verified domain")).toContainText("ready");
  await expect(card("Report passphrase")).toContainText("needed");
  await expect(card("Report passphrase").getByRole("link", { name: "Set a passphrase" })).toHaveAttribute("href", "/report-key");
  await first.close();

  // A small balance is no obstacle: the form is there, and the chosen package is paid at checkout.
  const poor = await runCustomer({ prefix: "runs-poor", balanceCents: 4_000, signIn: false });
  const second = await browser.newContext();
  await signIn(second, poor.user.email);
  const other = await second.newPage();
  await chooseTest(other, { host: poor.domain.hostname, tier: "PENTEST" });
  await expect(other.getByText("Your balance: €40.00 available")).toBeVisible();
  await expect(other.locator('button[data-start="PENTEST"]')).toHaveText(/Pay €990 and start/);
  await expect(other.getByText("Two things are needed before a test can start.", { exact: false })).toHaveCount(0);
  await second.close();
});

test("a customer cancels a run that waits: one tick, one click, nothing charged (D17)", async ({ page, context }) => {
  const errors = trackPageErrors(page);
  const { user, domain } = await runCustomer({ prefix: "runs-cancel-q", signIn: false });
  await signIn(context, user.email);
  const runId = await queueAssessment(page, { host: domain.hostname });
  runIds.push(runId);

  await expect(page.getByRole("heading", { name: "Need to stop?" })).toBeVisible();
  await expect(page.getByText("This run has not started. Cancelling it costs nothing and the full hold goes back to your balance.")).toBeVisible();
  const confirm = page.locator('input[name="confirm"]');
  await page.getByRole("button", { name: "Cancel assessment" }).click();
  expect(await confirm.evaluate((element) => element.validity.valueMissing), "the tick is required").toBe(true);
  await expect(runStatusBadge(page)).toHaveText("QUEUED");

  await confirm.check();
  await page.getByRole("button", { name: "Cancel assessment" }).click();
  await expect(page).toHaveURL(new RegExp(`/assessments/${runId}\\?cancel=done$`));
  await expect(page.getByText("The assessment was cancelled before it started. Nothing was charged and the hold is back on your balance.")).toBeVisible();
  await expect(runStatusBadge(page)).toHaveText("CANCELLED");
  await expect(statCard(page, "Charged")).toContainText("€0.00");
  await expect(statCard(page, "Price")).toContainText("hold released");
  await expect(page.getByRole("heading", { name: "Need to stop?" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Run again?" })).toBeVisible();
  await expect(swarmPanel(page)).toContainText("archive");

  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: user.id } });
  expect([wallet.balanceCents, wallet.heldCents]).toEqual([PRICE.RECON, 0]);
  await page.goto("/notifications");
  await expect(page.getByText(`Assessment cancelled for ${domain.hostname}`)).toHaveCount(1);
  expect(appErrors(errors)).toEqual([]);
});

test("a customer stops a run that is being worked on: the page follows the stop to its end and shows what was charged (D17, D18)", async ({ page, context }) => {
  const errors = trackPageErrors(page);
  const { user, domain } = await runCustomer({ prefix: "runs-cancel-r", signIn: false });
  const runId = await queueRunOverHttp({ email: user.email, domainId: domain.id });
  runIds.push(runId);
  await claimRun(worker, runId);
  // 80 cents of internal cost is €10.00 for the customer.
  expect((await worker.progress(runId, { internalCostCents: 80 })).status).toBe(200);

  await signIn(context, user.email);
  await page.goto(`/assessments/${runId}`);
  await expect(runStatusBadge(page)).toHaveText("RUNNING");
  await expect(page.getByText("The worker stops within ten minutes. The work done so far is charged (€10.00 at this moment) and the rest of the hold is released.")).toBeVisible();
  await page.locator('input[name="confirm"]').check();
  await page.getByRole("button", { name: "Stop assessment" }).click();
  await expect(page).toHaveURL(new RegExp(`/assessments/${runId}\\?cancel=requested$`));
  await expect(page.getByText("The stop is on its way to the worker. The run ends as soon as it confirms, at the latest in ten minutes.")).toBeVisible();
  await expect(page.getByText("A stop was requested. The worker is told to stop and the run ends within ten minutes.")).toBeVisible();
  await expect(page.getByText(/A stop was requested at \d\d:\d\d\. It ends as soon as the worker\s+confirms, at the latest at \d\d:\d\d\./)).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop assessment" }), "the order is given once").toHaveCount(0);
  await expect(runStatusBadge(page)).toHaveText("RUNNING");
  await page.evaluate(() => {
    window.__sameDocument = true;
  });

  // The worker reads the order on its next heartbeat, wraps up and reports what it used.
  const beat = await worker.heartbeat(runId);
  expect(beat.body.cancelRequested).toBe(true);
  expect(beat.body.stop.kind).toBe("cancel");
  const done = await worker.complete(runId, { status: "CANCELLED", internalCostCents: 100 });
  expect(done.body).toEqual({ status: "CANCELLED", chargedCents: 1250, bundleId: null });

  await expect(runStatusBadge(page), "the open page learns that the run ended").toHaveText("CANCELLED", { timeout: 20_000 });
  await expect(statCard(page, "Charged")).toContainText("€12.50");
  await expect(statCard(page, "Charged")).toContainText("final amount");
  await expect(page.getByText("The run was cancelled. The work done before the stop was charged and the rest of the hold is back on your balance.")).toBeVisible();
  expect(await page.evaluate(() => window.__sameDocument), "without a reload").toBe(true);
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: user.id } });
  expect([wallet.balanceCents, wallet.heldCents]).toEqual([PRICE.RECON - 1250, 0]);
  expect(appErrors(errors)).toEqual([]);
});

test("the live notes keep coming, also past the first hundreds, and the page stays light", async ({ page, context }) => {
  test.setTimeout(180_000);
  const errors = trackPageErrors(page);
  const { user, domain } = await runCustomer({ prefix: "runs-notes", signIn: false });
  const runId = await queueRunOverHttp({ email: user.email, domainId: domain.id });
  runIds.push(runId);
  await claimRun(worker, runId);
  const notes = (from, to) =>
    Array.from({ length: to - from + 1 }, (_, index) => ({
      seq: from + index,
      type: "thought",
      payload: { agent: ["mapper", "authz", "injector"][(from + index) % 3], text: `Note number ${from + index} about ${domain.hostname}.` },
    }));
  const send = async (from, to) => {
    for (let start = from; start <= to; start += 200) {
      const batch = notes(start, Math.min(to, start + 199));
      expect((await worker.events(runId, batch)).body).toEqual({ accepted: batch.length });
    }
  };

  await signIn(context, user.email);
  await page.goto(`/assessments/${runId}`);
  const panel = swarmPanel(page);
  await expect(panel).toContainText("0 notes");
  await (await hydrated(panel.getByRole("button", { name: "Expand" }))).click();
  await expect(panel.getByText("Waiting for the first notes from the swarm.")).toBeVisible();
  await page.evaluate(() => {
    window.__sameDocument = true;
  });

  await send(1, 120);
  await expect(panel).toContainText("120 notes", { timeout: 20_000 });
  await expect(panel.getByText(`Note number 120 about ${domain.hostname}.`)).toBeVisible();
  await expect(panel.locator("article")).toHaveCount(120);

  // Past 250, where the feed used to stop.
  await send(121, 270);
  await expect(panel).toContainText("270 notes", { timeout: 20_000 });
  await expect(panel.getByText(`Note number 270 about ${domain.hostname}.`)).toBeVisible({ timeout: 20_000 });
  await expect(panel.locator("article")).toHaveCount(270);
  await expect(panel.getByText(`Note number 1 about ${domain.hostname}.`)).toHaveCount(1);

  // A long run: the page keeps the newest 400 and says so.
  await send(271, 670);
  await expect(panel).toContainText("670 notes", { timeout: 30_000 });
  await expect(panel.getByText(`Note number 670 about ${domain.hostname}.`)).toBeVisible({ timeout: 30_000 });
  await expect(panel.locator("article")).toHaveCount(400);
  await expect(panel.getByText("Showing the latest 400 of 670 notes.")).toBeVisible();
  await expect(panel.getByText(`Note number 270 about ${domain.hostname}.`)).toHaveCount(0);
  await expect(panel.getByText(`Note number 271 about ${domain.hostname}.`)).toHaveCount(1);
  expect(await page.evaluate(() => window.__sameDocument), "all of it without a reload").toBe(true);

  // A fresh visit starts with the newest hundred and goes on from there.
  await page.reload();
  await (await hydrated(swarmPanel(page).getByRole("button", { name: "Expand" }))).click();
  await expect(swarmPanel(page).locator("article")).toHaveCount(100);
  await expect(swarmPanel(page).getByText("Showing the latest 100 of 670 notes.")).toBeVisible();
  await expect(swarmPanel(page).getByText(`Note number 670 about ${domain.hostname}.`)).toBeVisible();
  await send(671, 675);
  await expect(swarmPanel(page)).toContainText("675 notes", { timeout: 20_000 });
  await expect(swarmPanel(page).locator("article")).toHaveCount(105);

  expect((await worker.complete(runId, { status: "FAILED", error: "notes fixture" })).status).toBe(200);
  await expect(runStatusBadge(page)).toHaveText("FAILED", { timeout: 20_000 });
  await expect(swarmPanel(page)).toContainText("archive");
  expect(appErrors(errors)).toEqual([]);
});

test("a clean result: the open run page shows what was kept and what was credited back, without a reload (D9)", async ({ page, context }) => {
  const errors = trackPageErrors(page);
  const { user, domain } = await runCustomer({ prefix: "runs-clean-ui", signIn: false });
  const runId = await queueRunOverHttp({ email: user.email, domainId: domain.id });
  runIds.push(runId);
  const claim = await claimRun(worker, runId);

  await signIn(context, user.email);
  await page.goto(`/assessments/${runId}`);
  await expect(runStatusBadge(page)).toHaveText("RUNNING");
  await expect(page.locator("[data-clean-result]")).toHaveCount(0);
  await page.evaluate(() => {
    window.__sameDocument = true;
  });

  // The worker hands in its report and says: everything was covered, nothing worth more than a note.
  expect((await uploadReport(worker, runId, claim.reportKey)).status).toBe(200);
  const done = await worker.complete(runId, {
    status: "COMPLETE",
    internalCostCents: 240,
    coverage: { routesProbed: 38, complete: true },
    findings: [{ title: "Server banner shows a version", severity: "low", status: "confirmed", endpoint: "/" }],
  });
  expect(done.body, "the €249.00 price of which €50.00 is kept").toEqual({ status: "COMPLETE", chargedCents: 5000, bundleId: done.body.bundleId });

  await expect(runStatusBadge(page)).toHaveText("COMPLETE", { timeout: 20_000 });
  const card = page.locator("[data-clean-result]");
  await expect(card).toHaveAttribute("data-clean-result", "credited", { timeout: 20_000 });
  await expect(card).toContainText("Coverage was complete and nothing of medium severity or higher was confirmed.");
  await expect(card).toContainText("We credited €199.00 back to your balance. This run cost you €50.00.");
  await expect(statCard(page, "Charged")).toContainText("€50.00");
  await expect(page.getByRole("link", { name: "Open sealed report" })).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => window.__sameDocument), "the page updated itself").toBe(true);

  await page.goto("/notifications");
  await expect(page.getByText("Clean result: €199.00 credited back")).toHaveCount(1);
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: user.id } });
  expect([wallet.balanceCents, wallet.heldCents]).toEqual([19_900, 0]);
  expect(appErrors(errors)).toEqual([]);
});
