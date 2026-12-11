// The waiting queue on the open run page (contract D14). Who gets the next run, and that nobody jumps
// the line, is checked in tests/api/runs-queue.test.mjs.
// The test claims from the global run queue, so it drains it first and finishes every run it creates.

import { expect, test } from "@playwright/test";
import { signIn } from "../support/browser.mjs";
import { disconnect } from "../support/db.mjs";
import { abandonRun, queueRunOverHttp, runStatusBadge } from "../support/journey.mjs";
import { drainQueue, runCustomer } from "../support/runs.mjs";
import { WorkerClient } from "../support/worker.mjs";

const worker = new WorkerClient();
const runIds = [];

test.afterAll(async () => {
  for (const runId of runIds) await abandonRun(runId, worker).catch(() => undefined);
  await disconnect();
});

test("13. a queued run shows its position in the queue and an ETA, and moves up without a reload", async ({ page, context }) => {
  await drainQueue();
  // A worker that polls is what makes an estimate possible: without one the page says the scanner is offline.
  expect((await worker.claim()).body).toEqual({ run: null });
  const queued = [];
  try {
    for (const name of ["first", "second", "third"]) {
      const { user, domain } = await runCustomer({ prefix: `position-${name}`, signIn: false });
      const runId = await queueRunOverHttp({ email: user.email, domainId: domain.id });
      runIds.push(runId);
      queued.push({ user, runId });
    }
    const third = queued[2];
    await signIn(context, third.user.email);
    await page.goto(`/assessments/${third.runId}`);
    await expect(runStatusBadge(page)).toHaveText("QUEUED");
    const content = page.locator("body");
    await expect(content, "the third customer in line sees position 3").toContainText(
      /(position|place)\D{0,20}3\b|#3\b|\b3(rd)?\s+in\s+(the\s+)?(queue|line)/i,
      { useInnerText: true },
    );
    await expect(content, "and an estimate of when the run starts").toContainText(/\bETA\b|estimated|expected to start/i, { useInnerText: true });
    await expect(page.getByText("Position 3 of 3")).toBeVisible();
    await expect(page.getByText(/^Estimated start: in .+ (minutes|hours?|days?)\.$/), "two runs in front: a window, not a guess").toBeVisible();

    // The list of assessments says the same.
    await page.goto("/assessments");
    await expect(page.getByText(/position 3 of 3 · starts in about /)).toBeVisible();

    // The worker takes the first run: the third customer moves up on the open page.
    await page.goto(`/assessments/${third.runId}`);
    await page.evaluate(() => {
      window.__sameDocument = true;
    });
    const claim = await worker.claim();
    expect(claim.body.run?.id).toBe(queued[0].runId);
    await expect(page.getByText("Position 2 of 2"), "one run left the line").toBeVisible({ timeout: 20_000 });
    expect(await page.evaluate(() => window.__sameDocument), "the page updated itself").toBe(true);

    // The first run ends, the second starts: now the third is next.
    expect((await worker.complete(queued[0].runId, { status: "FAILED", error: "Finished by the queue test" })).status).toBe(200);
    expect((await worker.claim()).body.run?.id).toBe(queued[1].runId);
    await expect(page.getByText("Position 1 of 1")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/^Estimated start: in /), "one run is still being worked on in front of it").toBeVisible();
    expect((await worker.complete(queued[1].runId, { status: "FAILED", error: "Finished by the queue test" })).status).toBe(200);
    await expect(page.getByText("Estimated start: as soon as the worker picks it up, usually within a minute.")).toBeVisible({ timeout: 20_000 });
  } finally {
    for (const item of queued) await abandonRun(item.runId, worker);
  }
});
