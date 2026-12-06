// What the customer sees on an open run page while the worker reports.
// The QUEUED to RUNNING update and the swarm notes are covered in step 7 of
// customer-journey.spec.mjs. These tests cover the updates after that.
// Both claim from the global run queue: they drain it first and finish their run.

import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { signIn } from "../support/browser.mjs";
import { sealForKey } from "../support/crypto.mjs";
import { disconnect } from "../support/db.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";
import { abandonRun, queueRunOverHttp, reportHtml, runStatusBadge, statCard } from "../support/journey.mjs";
import { drainQueue, runCustomer } from "../support/runs.mjs";
import { WorkerClient } from "../support/worker.mjs";

const worker = new WorkerClient();
const runIds = [];

test.afterAll(async () => {
  for (const runId of runIds) await abandonRun(runId, worker).catch(() => undefined);
  await disconnect();
});

test("14. a briefing the portal publishes at a budget threshold appears on the open run page", async ({ page, context }) => {
  const { user, domain } = await runCustomer({ prefix: "briefing", signIn: false });
  const runId = await queueRunOverHttp({ email: user.email, domainId: domain.id });
  runIds.push(runId);
  await drainQueue({ keepRunIds: [runId] });
  try {
    expect((await worker.claim()).body.run?.id).toBe(runId);
    await signIn(context, user.email);
    await page.goto(`/assessments/${runId}`);
    await expect(runStatusBadge(page)).toHaveText("RUNNING");
    await expect(page.getByText("No progress update yet.")).toBeVisible();
    await expect(statCard(page, "Progress updates")).toContainText("0 / 1");
    await expect(statCard(page, "Charged")).toContainText("€0.00");
    await page.evaluate(() => {
      window.__sameDocument = true;
    });

    // A Quick scan (€249) has one briefing, at 50% of its price. The worker does not publish it:
    // it reports where the run stands (contract D15) and the portal does the rest.
    // 995 cents of internal cost is €124.38 for the customer: just under the threshold.
    const before = await worker.progress(runId, {
      internalCostCents: 995,
      findings: [{ title: "Password reset reveals which accounts exist", severity: "medium", status: "confirmed", endpoint: "/api/reset" }],
    });
    expect(before.status).toBe(200);
    expect(before.body.briefingsCreated, "49.95% of the price: no briefing yet").toEqual([]);
    await expect(statCard(page, "Charged"), "the spend shows without a reload").toContainText("€124.38", { timeout: 20_000 });
    await expect(page.getByText("Password reset reveals which accounts exist"), "and so does the finding").toBeVisible();
    await expect(page.getByText("No progress update yet.")).toBeVisible();

    const summary = `Two findings so far on ${domain.hostname}. The swarm is still working.`;
    const published = await worker.progress(runId, {
      internalCostCents: 996,
      summary,
      findings: [
        { title: "Password reset reveals which accounts exist", severity: "medium", status: "confirmed", endpoint: "/api/reset" },
        { title: "Invoice of another account is readable", severity: "high", status: "confirmed", endpoint: "/api/invoices/1005" },
      ],
    });
    expect(published.status, "the worker API accepts the progress report").toBe(200);
    expect(published.body.briefingsCreated, "exactly half the budget: the briefing is published").toEqual([1]);

    await expect(page.getByText(summary), "the open page shows it without a reload").toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Update 1 of 1", { exact: true })).toBeVisible();
    await expect(page.getByText("Progress update 1 of 1", { exact: true })).toBeVisible();
    await expect(statCard(page, "Progress updates")).toContainText("1 / 1");
    await expect(statCard(page, "Charged")).toContainText("€124.50");
    await expect(page.getByText("50% of cap")).toBeVisible();
    expect(await page.evaluate(() => window.__sameDocument), "the page updated itself: it was not reloaded").toBe(true);

    // The same report again changes nothing: one threshold, one briefing.
    const again = await worker.progress(runId, { internalCostCents: 996, summary: "A second summary that must not replace the first." });
    expect(again.body.briefingsCreated).toEqual([]);
    expect(again.body.briefingsSent).toBe(1);

    await page.goto("/notifications");
    await expect(page.getByText(`Progress update 1 ready for ${domain.hostname}`)).toHaveCount(1);
  } finally {
    await abandonRun(runId, worker);
  }
});

test("8. the open run page follows the run from REPORTING to COMPLETE without a reload", async ({ page, context }) => {
  const { user, domain } = await createCustomer({
    email: uniqueEmail("live"),
    balanceCents: 24_900,
    verifiedDomain: true,
    reportKeyPassphrase: `live passphrase ${randomUUID()}`,
  });
  const runId = await queueRunOverHttp({ email: user.email, domainId: domain.id });
  runIds.push(runId);
  await drainQueue({ keepRunIds: [runId] });
  try {
    const claim = await worker.claim();
    expect(claim.body.run?.id).toBe(runId);
    await signIn(context, user.email);
    await page.goto(`/assessments/${runId}`);
    await expect(runStatusBadge(page)).toHaveText("RUNNING");
    await page.evaluate(() => {
      window.__sameDocument = true;
    });

    const sealed = await sealForKey({ ...claim.body.reportKey, plaintext: reportHtml({ host: domain.hostname, marker: randomUUID() }) });
    expect((await worker.upload(runId, sealed)).status).toBe(200);
    await expect(runStatusBadge(page)).toHaveText("REPORTING", { timeout: 20_000 });
    await expect(page.getByText("The scan is done. The findings are checked against the evidence and the report is written and sealed to your key.")).toBeVisible();

    // A completed Quick scan costs its price, €249.00, whatever its internal cost.
    const done = await worker.complete(runId, { status: "COMPLETE", internalCostCents: 240, findings: [] });
    expect(done.status).toBe(200);
    expect(done.body.chargedCents).toBe(24_900);
    await expect(runStatusBadge(page), "the page learns about the result by itself").toHaveText("COMPLETE", { timeout: 20_000 });
    const open = page.getByRole("link", { name: "Open sealed report" });
    await expect(open).toBeVisible({ timeout: 20_000 });
    await expect(open, "the link goes to the delivery page of this report, not back to this page").toHaveAttribute("href", /^\/delivery\/[A-Za-z0-9_-]+$/);
    await expect(statCard(page, "Charged")).toContainText("€249.00");
    expect(await page.evaluate(() => window.__sameDocument), "the page updated itself: it was not reloaded").toBe(true);
  } finally {
    await abandonRun(runId, worker);
  }
});
