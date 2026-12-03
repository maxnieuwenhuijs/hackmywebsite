// Staff side of a run, in a real browser: the scanner fleet (a token is shown once),
// and the road from an abuse notice to a stopped run: search by source address,
// read the dossier, export it, stop the run.

import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { signIn, trackPageErrors } from "../support/browser.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { appErrors, hydrated, queueRunOverHttp } from "../support/journey.mjs";
import { PRICE, claimRun, closeRuns, createWorker, drainQueue, removeWorker, runCustomer } from "../support/runs.mjs";
import { WorkerClient } from "../support/worker.mjs";

const runIds = [];
const workers = [];

test.afterAll(async () => {
  await closeRuns(runIds);
  for (const worker of workers) await removeWorker(worker);
  await prisma.worker.deleteMany({ where: { name: { startsWith: "runs-t-" } } });
  await disconnect();
});

/** An authenticated call that changes nothing: 404 with a good token, 401 or 403 without. */
const knock = (token) => new WorkerClient({ token }).call("GET", "/api/worker/runs/none/control");

test("staff register a worker: its token is shown once, a new token replaces it, and it can be switched off and on", async ({ page, context }) => {
  const errors = trackPageErrors(page);
  const name = `runs-t-${randomBytes(4).toString("hex")}`;
  await signIn(context, TEST.adminEmail);
  await page.goto("/admin/workers");
  await expect(page.getByRole("heading", { name: "Scanner fleet." })).toBeVisible();

  const register = page.locator("form", { has: page.locator('input[name="name"]') });
  await hydrated(register.getByRole("button", { name: "Register worker" }));
  await register.locator('input[name="name"]').fill(name);
  await register.locator('input[name="egressIp"]').fill("198.51.100.8");
  await register.locator('input[name="egressRange"]').fill("203.0.113.0/28");
  await register.getByRole("button", { name: "Register worker" }).click();
  await expect(register.getByText("The source IP is not inside the range.")).toBeVisible();
  await expect(page.getByLabel(`Token for ${name}`, { exact: true })).toHaveCount(0);

  await register.locator('input[name="name"]').fill(name);
  await register.locator('input[name="egressIp"]').fill("203.0.113.8");
  await register.locator('input[name="egressRange"]').fill("203.0.113.0/28");
  await register.getByRole("button", { name: "Register worker" }).click();
  await expect(register.getByText(`Worker ${name} is registered.`)).toBeVisible();
  const shown = register.getByLabel(`Token for ${name}`, { exact: true });
  await expect(shown).toBeVisible();
  const token = await shown.inputValue();
  expect(token).toMatch(/^hmw_wk_[A-Za-z0-9_-]{40,}$/);
  await expect(register.getByText("It is shown once: only its hash is stored here.", { exact: false })).toBeVisible();

  // The fleet lists it at once. A reload no longer knows the token.
  const card = page.locator("section", { has: page.getByRole("heading", { name, exact: true }) });
  await expect(card).toContainText("offline");
  await expect(card).toContainText("never seen");
  await page.reload();
  await expect(page.getByLabel(`Token for ${name}`, { exact: true })).toHaveCount(0);
  expect(await page.content()).not.toContain(token);

  // The worker calls in with it and counts as live.
  expect((await knock(token)).status).toBe(404);
  await page.reload();
  await expect(card).toContainText("live");

  // A new token: shown once again, and the old one is dead.
  const rotate = card.getByRole("button", { name: `New token for ${name}` });
  await (await hydrated(rotate)).click();
  await expect(card.getByText(`The old token of ${name} stopped working. Put the new one on the worker.`)).toBeVisible();
  const newToken = await card.getByLabel(`Token for ${name}`, { exact: true }).inputValue();
  expect(newToken).toMatch(/^hmw_wk_[A-Za-z0-9_-]{40,}$/);
  expect(newToken).not.toBe(token);
  expect((await knock(token)).status).toBe(401);
  expect((await knock(newToken)).status).toBe(404);

  // Switched off: refused at once. Switched on: back in.
  await card.getByRole("button", { name: `Disable ${name}` }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/workers\\?done=disabled&worker=${name}&n=0$`));
  await expect(page.getByText(`Worker ${name} is switched off: its requests are refused from now on. It held no runs.`)).toBeVisible();
  await expect(card).toContainText("disabled");
  await expect(card).toContainText("Switched off: every request of this worker is refused.");
  const refused = await knock(newToken);
  expect([refused.status, refused.body.error]).toEqual([403, "worker_disabled"]);
  await card.getByRole("button", { name: `Enable ${name}` }).click();
  await expect(page.getByText(`Worker ${name} is switched on again. It counts as live when it calls in.`)).toBeVisible();
  expect((await knock(newToken)).status).toBe(404);

  const trail = await prisma.auditLog.findMany({ where: { target: `worker:${name}` }, orderBy: { createdAt: "asc" } });
  expect(trail.map((row) => row.action)).toEqual(["worker.register", "worker.rotate_token", "worker.disable", "worker.enable"]);
  expect(trail.every((row) => row.actor === `admin:${TEST.adminEmail}`)).toBe(true);
  expect(JSON.stringify(trail)).not.toContain(token);
  expect(JSON.stringify(trail)).not.toContain(newToken);
  expect(appErrors(errors)).toEqual([]);
});

test("from an abuse notice to a stopped run: found by source address and moment, dossier read and exported, run stopped at no charge (D18)", async ({ page, context }) => {
  const errors = trackPageErrors(page);
  await drainQueue();
  const { user, domain } = await runCustomer({ prefix: "runs-staff", signIn: false });
  const runId = await queueRunOverHttp({ email: user.email, domainId: domain.id });
  runIds.push(runId);
  const scanner = await createWorker({ egressIp: "203.0.113.9" });
  workers.push(scanner);
  await claimRun(scanner, runId);
  expect((await scanner.progress(runId, { internalCostCents: 120 })).status).toBe(200);

  // The notice says: traffic from this address at this time.
  await signIn(context, TEST.adminEmail);
  await page.goto("/admin/runs");
  await hydrated(page.getByRole("button", { name: "Search" }));
  await page.getByLabel("Source IP").fill("203.0.113.9");
  await page.getByLabel("Moment (UTC)").fill(new Date().toISOString().slice(0, 16).replace("T", " "));
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/\/admin\/runs\?.*ip=203\.0\.113\.9/);
  const row = page.locator("tr", { hasText: runId });
  await expect(row).toContainText(user.email);
  await expect(row).toContainText(scanner.name);
  await expect(row).toContainText("203.0.113.9");
  await expect(row).toContainText("RUNNING");
  await row.getByRole("link", { name: domain.hostname }).click();

  // The dossier: who authorized this traffic, and on which proof.
  await expect(page).toHaveURL(new RegExp(`/admin/runs/${runId}$`));
  await expect(page.getByRole("heading", { level: 1, name: domain.hostname })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Authorization record" })).toBeVisible();
  await expect(page.getByText("I own the selected domain or I am authorized to act for its owner.", { exact: false })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Proof of ownership" })).toBeVisible();
  await expect(page.getByText("No stop order was given for this run.")).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export JSON" }).click()]);
  expect(download.suggestedFilename()).toBe(`run-${runId}-dossier.json`);
  const exported = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
  expect([exported.run.id, exported.authorization.accountEmail, exported.egress.ip, exported.exportedBy]).toEqual([
    runId,
    user.email,
    "203.0.113.9",
    `admin:${TEST.adminEmail}`,
  ]);

  // The kill switch, with the reason, the ticket and no charge for the customer.
  const kill = page.locator("form", { hasText: "Stop for abuse" });
  await hydrated(kill.getByRole("button", { name: "Stop this run" }));
  await kill.getByLabel("Reason").fill("Notice from the target: they did not order this test");
  await kill.getByLabel("Ticket reference (optional)").fill("AB-2026-0001");
  await kill.getByRole("checkbox").check();
  await kill.getByRole("button", { name: "Stop this run" }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/runs/${runId}\\?done=killed$`));
  await expect(page.getByText("The run is stopped, or told to stop if a worker has it.")).toBeVisible();
  await expect(page.getByText("kill, no charge")).toBeVisible();
  await expect(page.getByText("Notice from the target: they did not order this test").first()).toBeVisible();
  await expect(page.getByText(/not yet, at the latest \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC/)).toBeVisible();
  await expect(page.locator("form", { hasText: "Stop for abuse" }), "the order stands, the controls stay for the rest").toHaveCount(1);

  // The worker is told on its next call and nothing it uploads is accepted any more.
  const control = await scanner.control(runId);
  expect([control.body.cancelRequested, control.body.stop.kind]).toEqual([true, "kill"]);
  const done = await scanner.complete(runId, { status: "COMPLETE", internalCostCents: 400 });
  expect(done.body).toEqual({ status: "CANCELLED", chargedCents: 0, bundleId: null });

  await page.goto(`/admin/runs/${runId}`);
  await expect(page.getByText("CANCELLED", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/^Run ended$/)).toBeVisible();
  await expect(page.locator("form", { hasText: "Stop for abuse" }), "a run that ended has no controls").toHaveCount(0);
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: user.id } });
  expect([wallet.balanceCents, wallet.heldCents], "the customer paid nothing").toEqual([PRICE.RECON, 0]);
  const trail = await prisma.auditLog.findMany({ where: { target: `run:${runId}`, actor: `admin:${TEST.adminEmail}` }, orderBy: { createdAt: "asc" } });
  expect(trail.map((entry) => entry.action)).toEqual(expect.arrayContaining(["run.export", "run.stop", "run.kill"]));
  expect(appErrors(errors)).toEqual([]);
});
