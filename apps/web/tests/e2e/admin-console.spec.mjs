// The operations console in a real browser: an admin reaches every page, a customer
// reaches none, the way out is in reach on a phone, and the abuse desk and the egress
// controls work with a mouse and a keyboard the way the runbook describes.

import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { createAuthorizedRun, createFixturePool, listConsolePages } from "../support/admin.mjs";
import { signIn, trackPageErrors } from "../support/browser.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { unique, uniqueEmail } from "../support/factories.mjs";
import { appErrors } from "../support/journey.mjs";

const tag = unique("e2e-admin");
const cleanup = [];

// Set ADMIN_SHOTS_DIR to keep a full-page screenshot of every console page for a design review.
const SHOTS = process.env.ADMIN_SHOTS_DIR || "";
async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

test.afterAll(async () => {
  for (const task of cleanup.reverse()) await task().catch((error) => console.error("cleanup failed", error));
  const tickets = await prisma.abuseTicket.findMany({ where: { sender: { contains: tag } }, select: { id: true, reference: true } });
  await prisma.auditLog.deleteMany({ where: { target: { in: tickets.map((ticket) => `abuse:${ticket.reference}`) } } });
  await prisma.abuseTicket.deleteMany({ where: { id: { in: tickets.map((ticket) => ticket.id) } } });
  await disconnect();
});

// The pages of the console are read from the filesystem and the names of the menu from the
// messages, so a page that is added is walked here too, without a list in this file to keep up.
const PAGES = listConsolePages();
const LABELS = Object.values(JSON.parse(fs.readFileSync(new URL("../../messages/en.json", import.meta.url), "utf8")).admin.shell.nav);
// The console pages that other areas built: runs, verifications, money, mail and the scanners.
const OTHER_AREAS = new Set(["/admin/runs", "/admin/verifications", "/admin/payments", "/admin/costs", "/admin/email", "/admin/workers"]);

test("an admin reaches every page of the console from the menu", async ({ page, context }) => {
  await signIn(context, TEST.adminEmail);
  await page.goto("/admin");
  const nav = page.getByRole("navigation", { name: "Operations" });
  await expect(page.locator("[data-dev-banner]")).toContainText("ALLOW_DEV_LOGIN");

  // Every name of the menu is one link, and together they lead to every page of the console and nowhere else.
  const menu = [];
  for (const label of LABELS) {
    const link = nav.getByRole("link", { name: label, exact: true });
    await expect(link, `the menu has one link called "${label}"`).toHaveCount(1);
    menu.push([label, await link.getAttribute("href")]);
  }
  expect(menu.map(([, url]) => url).sort(), "the menu leads to every page under src/app/admin, and only there").toEqual([...PAGES].sort());
  await expect(nav.getByRole("link"), "no link in the menu without a name from the messages").toHaveCount(menu.length);

  const foreign = [];
  for (const [label, url] of menu) {
    const errors = trackPageErrors(page);
    await nav.getByRole("link", { name: label, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${url}$`));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(nav.getByRole("link", { name: label, exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByText("Staff only.")).toBeVisible();
    await page.waitForLoadState("networkidle");
    const problems = appErrors(errors);
    // Pages of the other areas are opened here too. Their console errors are reported, not judged.
    if (!OTHER_AREAS.has(url)) expect(problems, `${url} logs no errors`).toEqual([]);
    else if (problems.length) foreign.push(`${url}: ${problems[0]}`);
    await shot(page, `page-${label.toLowerCase().replaceAll(" ", "-")}`);
    page.removeAllListeners("console");
    page.removeAllListeners("pageerror");
  }
  if (foreign.length) test.info().annotations.push({ type: "console errors on pages of other areas", description: foreign.join(" | ") });
});

test("a customer has no link to the console and gets a plain 404 for every way in", async ({ page, context, browser }) => {
  await signIn(context, uniqueEmail("no-admin"));
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator('a[href^="/admin"]')).toHaveCount(0);

  for (const url of ["/admin", "/admin/customers", "/admin/abuse", "/admin/egress/pools/new"]) {
    const response = await page.goto(url);
    expect(response.status(), url).toBe(404);
    await expect(page.getByText("Staff only.")).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Operations" })).toHaveCount(0);
  }
  // The export is a download, not a page: ask for it with the customer's cookies.
  const download = await context.request.get("/admin/abuse/export?format=csv", { maxRedirects: 0 });
  expect(download.status(), "the abuse log export").toBe(404);
  expect(await download.text()).not.toContain("ticket_id");

  // The same through the client router, the way a link inside the app would navigate.
  // Wait until the page is hydrated: a push before that is dropped by React.
  await page.goto("/dashboard");
  await page.waitForLoadState("networkidle");
  const pushed = await page.evaluate(() => {
    const router = window.next?.router;
    if (!router?.push) return false;
    router.push("/admin/customers");
    return true;
  });
  if (pushed) {
    await expect(page).toHaveURL(/\/admin\/customers$/);
    await expect(page.getByRole("heading", { name: "This page could not be found." })).toBeVisible();
    await expect(page.getByText("Every account.")).toHaveCount(0);
  }

  // Signed out: to the login page.
  const anonymous = await browser.newContext();
  const visitor = await anonymous.newPage();
  await visitor.goto("/admin/audit");
  // The login page remembers the page that was asked for (src/proxy.ts).
  await expect(visitor).toHaveURL(/\/login\?next=%2Fadmin%2Faudit$/);
  await anonymous.close();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the admin sees who is signed in, can sign out, and no page scrolls sideways", async ({ page, context }) => {
    // The second admin, so signing out here never touches the sessions of other suites.
    await signIn(context, TEST.secondAdminEmail);
    await page.goto("/admin");
    const signOut = page.locator('button[aria-label="Sign out"]');
    await expect(signOut).toBeVisible();
    const box = await signOut.boundingBox();
    expect(box.y + box.height, "the sign-out button is on the first screen").toBeLessThan(200);
    await expect(page.getByText(TEST.secondAdminEmail).first()).toBeVisible();

    for (const url of ["/admin", "/admin/abuse", "/admin/customers", "/admin/egress", "/admin/audit", "/admin/abuse/new"]) {
      await page.goto(url);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${url} does not scroll sideways`).toBeLessThanOrEqual(1);
      await shot(page, `phone-${url.replaceAll("/", "-").slice(1)}`);
    }

    await page.goto("/admin");
    await signOut.click();
    await expect(page).toHaveURL(new RegExp(`${TEST.appUrl}/?$`));
    await page.goto("/admin");
    // The login page remembers where the visitor wanted to go (src/proxy.ts).
    await expect(page).toHaveURL(/\/login\?next=%2Fadmin$/);
  });
});

test("the abuse desk: log a notice, find the run, link it, acknowledge, close, print and export", async ({ page, context }) => {
  const errors = trackPageErrors(page);
  const pool = await createFixturePool({ prefix: 30, status: "OFFLINE" });
  cleanup.push(() => prisma.egressPool.deleteMany({ where: { id: pool.id } }));
  const ip = pool.cidr.split("/")[0].replace(/\d+$/, (last) => String(Number(last) + 1));
  const from = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const arranged = await createAuthorizedRun({ pool, ip, from, to: new Date(from.getTime() + 60 * 60 * 1000) });
  cleanup.push(arranged.cleanup);
  const sender = `soc-${tag}@reporter.e2e.test`;

  await signIn(context, TEST.adminEmail);
  await page.goto("/admin/abuse");
  await page.getByRole("link", { name: "Log a notice" }).first().click();
  await expect(page).toHaveURL(/\/admin\/abuse\/new$/);

  // 1. Log the notice.
  await page.locator('input[name="sender"]').fill(sender);
  await page.locator('input[name="providerNoticeId"]').fill(`LSW-${tag}`);
  await page.locator('input[name="sourceIp"]').fill(ip);
  await page.locator('input[name="occurredAt"]').fill(new Date(from.getTime() + 20 * 60 * 1000).toISOString().slice(0, 16));
  await page.locator('textarea[name="rawMessage"]').fill(`We see scan traffic from ${ip}.\nPlease respond within 24 hours.`);
  await shot(page, "abuse-new");
  await page.getByRole("button", { name: "Open the ticket" }).click();
  await expect(page).toHaveURL(/\/admin\/abuse\/[a-z0-9]+\?ok=created$/);
  const reference = (await page.getByRole("heading", { level: 1 }).textContent()).trim();
  expect(reference).toMatch(/^AB-\d{8}-[2-9A-HJ-NP-Z]{4}$/);
  // Received a moment ago and no deadline in the notice: 24 hours from receipt.
  await expect(page.locator("[data-deadline-clock]")).toContainText(/Answer due in (23 h 5\d|24 h 0) min/);
  await expect(page.getByText("Not acknowledged yet")).toBeVisible();

  // 2. The source address and the time lead to the run.
  const candidate = page.locator(`[data-candidate="${arranged.run.id}"]`);
  await expect(candidate).toBeVisible();
  await expect(candidate).toContainText(arranged.host);
  await expect(candidate).toContainText("was assigned to this run");
  await candidate.getByRole("button", { name: "Link this run" }).click();

  // 3. The authorization record is frozen on the ticket.
  await expect(page).toHaveURL(/ok=linked/);
  await expect(page.locator('[data-record-complete="true"]')).toBeVisible();
  await expect(page.getByText("Record complete")).toBeVisible();
  await expect(page.locator("#record")).toContainText("Code sent to a mailbox at the domain");
  await expect(page.locator('[data-draft="authorized"] textarea')).toHaveValue(new RegExp(`run id ${arranged.run.id}`));
  await shot(page, "abuse-ticket-linked");

  // 5. Acknowledge.
  await page.getByRole("button", { name: "I sent the acknowledgement" }).click();
  await expect(page).toHaveURL(/ok=acknowledged/);
  await expect(page.getByText(/^Acknowledged \d{2} \w{3} \d{4}/).first()).toBeVisible();

  // The printable record hides the console around it when printed.
  await page.getByRole("link", { name: "Printable record", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Authorization record");
  await expect(page.getByText(arranged.customer.user.email).first()).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("navigation", { name: "Operations" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Print or save as PDF" })).toBeHidden();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await shot(page, "abuse-record-print");
  await page.emulateMedia({ media: "screen" });
  await page.getByRole("link", { name: "Hide the customer's details" }).click();
  await expect(page.getByText(arranged.customer.user.email)).toHaveCount(0);
  await page.getByRole("link", { name: new RegExp(`Ticket ${reference}`) }).click();

  // The ticket as a JSON file for the provider.
  const [ticketFile] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "JSON", exact: true }).click()]);
  expect(ticketFile.suggestedFilename()).toBe(`abuse-ticket-${reference}.json`);

  // 6. Close.
  const close = page.locator("#close");
  await close.locator('select[name="resolution"]').selectOption("authorized");
  await close.locator('input[name="providerConfirmed"]').check();
  await close.locator('textarea[name="note"]').fill("Sent the authorization record. The provider confirmed and closed the notice.");
  await close.locator('input[name="confirm"]').check();
  await close.getByRole("button", { name: "Close the ticket" }).click();
  await expect(page).toHaveURL(/ok=closed/);
  await expect(page.getByText(/^Closed \d{2} \w{3} \d{4}/).first()).toBeVisible();
  await expect(close).toContainText("Authorized assessment");
  // Logged, desk alerted by mail, linked, acknowledged, record opened twice, exported, closed.
  await expect(page.locator("#timeline li")).toHaveCount(8);
  await shot(page, "abuse-ticket-closed");

  // The desk lists it under closed, and the whole log downloads as CSV.
  await page.goto(`/admin/abuse?status=closed&q=${encodeURIComponent(reference)}`);
  await expect(page.locator(`[data-ticket="${reference}"]`)).toBeVisible();
  await shot(page, "abuse-list");
  const [logFile] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "CSV" }).click()]);
  expect(logFile.suggestedFilename()).toMatch(/^abuse-log-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/);

  expect(appErrors(errors)).toEqual([]);
});

test("egress: an address is quarantined with a reason and a tick, and released the same way", async ({ page, context }) => {
  const errors = trackPageErrors(page);
  const pool = await createFixturePool({ prefix: 30, status: "ACTIVE" });
  const ip = pool.cidr.split("/")[0].replace(/\d+$/, (last) => String(Number(last) + 2));
  cleanup.push(() => prisma.auditLog.deleteMany({ where: { target: `ip:${ip}` } }));
  cleanup.push(() => prisma.egressIpState.deleteMany({ where: { ip } }));
  cleanup.push(() => prisma.egressPool.deleteMany({ where: { id: pool.id } }));

  await signIn(context, TEST.adminEmail);
  await page.goto("/admin/egress");
  const range = page.locator(`[data-pool="${pool.cidr}"]`);
  await expect(range).toContainText("Active");
  await expect(range).toContainText("Documentation range, not published");
  await range.locator("tr", { hasText: ip }).getByRole("link", { name: "Quarantine" }).click();

  const form = page.locator("#quarantine");
  await expect(form.locator('input[name="ip"]')).toHaveValue(ip);
  // Without the tick the browser itself refuses to send the form.
  await form.locator('textarea[name="reason"]').fill("Listed on a blocklist this morning");
  await form.locator('input[name="confirm"]').check();
  await form.getByRole("button", { name: "Quarantine", exact: true }).click();
  await expect(page).toHaveURL(/ok=ip-quarantined/);
  await expect(page.getByRole("status")).toContainText("The address is quarantined: a worker on it is given no new run.");
  const entry = page.locator(`[data-quarantined-ip="${ip}"]`);
  await expect(entry).toContainText("Listed on a blocklist this morning");
  await expect(entry).toContainText(`admin:${TEST.adminEmail}`);
  await expect(range.locator("tr", { hasText: ip })).toContainText("Quarantined");
  await shot(page, "egress-quarantined");

  await entry.getByText("Release this address").click();
  await entry.locator('textarea[name="reason"]').fill("Delisted, checked against the blocklist again");
  await entry.locator('input[name="confirm"]').check();
  await entry.getByRole("button", { name: "Release", exact: true }).click();
  await expect(page).toHaveURL(/ok=ip-released/);
  await expect(page.getByRole("status")).toContainText("The address is active again.");
  await expect(page.locator(`[data-quarantined-ip="${ip}"]`)).toHaveCount(0);

  // Both steps are in the audit log, with who did it.
  await page.goto(`/admin/audit?target=${encodeURIComponent(`ip:${ip}`)}`);
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await expect(page.locator("tbody")).toContainText("egress.ip.quarantine");
  await expect(page.locator("tbody")).toContainText("egress.ip.release");
  await expect(page.locator("tbody")).toContainText(`admin:${TEST.adminEmail}`);
  await shot(page, "audit-filtered");

  expect(appErrors(errors)).toEqual([]);
});
