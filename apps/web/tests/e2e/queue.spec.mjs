// The waiting queue: several customers queue a run, a worker takes them in order,
// and every customer sees where they stand (contract D14).
// Both tests claim from the global run queue, so they drain it first and finish
// every run they create.

import { expect, test } from "@playwright/test";
import { signIn } from "../support/browser.mjs";
import { disconnect } from "../support/db.mjs";
import { abandonRun, queueAssessment, queueRunOverHttp, runStatusBadge } from "../support/journey.mjs";
import { drainQueue, runCustomer } from "../support/runs.mjs";
import { WorkerClient } from "../support/worker.mjs";

const worker = new WorkerClient();
const runIds = [];

test.afterAll(async () => {
  for (const runId of runIds) await abandonRun(runId, worker).catch(() => undefined);
  await disconnect();
});

test("13. three customers queue; each sees a waiting run; the worker gets them first in, first out", async ({ browser }) => {
  await drainQueue();
  const customers = [];
  for (const name of ["first", "second", "third"]) {
    const { user, domain } = await runCustomer({ prefix: `queue-${name}`, signIn: false });
    const context = await browser.newContext();
    await signIn(context, user.email);
    const page = await context.newPage();
    const runId = await queueAssessment(page, { host: domain.hostname });
    runIds.push(runId);
    customers.push({ user, domain, context, page, runId });
  }

  for (const [index, customer] of customers.entries()) {
    await expect(runStatusBadge(customer.page)).toHaveText("QUEUED");
    await expect(customer.page.getByText("Waiting for a worker. You will get a notification when it starts.")).toBeVisible();
    await expect(customer.page.getByText(`Position ${index + 1} of`, { exact: false }), "each customer sees their own place").toBeVisible();
  }

  for (const [index, customer] of customers.entries()) {
    const claim = await worker.claim();
    expect(claim.body.run?.id, `claim ${index + 1} is the run that was queued as number ${index + 1}`).toBe(customer.runId);
    await customer.page.reload();
    await expect(runStatusBadge(customer.page)).toHaveText("RUNNING");
    for (const waiting of customers.slice(index + 1)) {
      await waiting.page.reload();
      await expect(runStatusBadge(waiting.page), "the customers behind keep waiting").toHaveText("QUEUED");
    }
    const done = await worker.complete(customer.runId, { status: "FAILED", error: "Finished by the queue test" });
    expect(done.status).toBe(200);
  }
  expect((await worker.claim()).body, "nothing is left in the queue").toEqual({ run: null });
  for (const customer of customers) await customer.context.close();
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
