// What the customer sees on an open run page while the worker reports.
// The updates up to the progress report at half the price are in step 7 of customer-journey.spec.mjs.
// This test covers what comes after that. It claims from the global run queue: it drains it first and finishes its run.

import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { signIn } from "../support/browser.mjs";
import { sealForKey } from "../support/crypto.mjs";
import { disconnect } from "../support/db.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";
import { abandonRun, queueRunOverHttp, reportHtml, runStatusBadge, statCard } from "../support/journey.mjs";
import { drainQueue } from "../support/runs.mjs";
import { WorkerClient } from "../support/worker.mjs";

const worker = new WorkerClient();
const runIds = [];

test.afterAll(async () => {
  for (const runId of runIds) await abandonRun(runId, worker).catch(() => undefined);
  await disconnect();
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
    await expect(statCard(page, "Budget used")).toContainText("€249.00");
    expect(await page.evaluate(() => window.__sameDocument), "the page updated itself: it was not reloaded").toBe(true);
  } finally {
    await abandonRun(runId, worker);
  }
});
