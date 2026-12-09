// Containment in a real browser (docs/ABUSE-RESPONSE.md step 5): staff stop the run of a
// ticket with a reason and a tick, see what happened and who pays where they are looking,
// place a hold and release it on the holds page. Plus the one thing staff can do with a
// sealed report: have a new delivery code mailed to its owner, without seeing it.
//
// No worker claims anything: runs are fixtures. A scenario whose fixture run was swept
// out of the global queue by another suite is arranged again.

import path from "node:path";
import { expect, test } from "@playwright/test";
import { createFixturePool, createOpenRun, undisturbed } from "../support/admin.mjs";
import { signIn, trackPageErrors } from "../support/browser.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { createCustomer, createSealedReport, createUserKey, unique } from "../support/factories.mjs";
import { appErrors } from "../support/journey.mjs";

const tag = unique("e2e-contain");
const cleanup = [];
let pool;

// Set ADMIN_SHOTS_DIR to keep screenshots for a design review: a full page, or one part of it.
const SHOTS = process.env.ADMIN_SHOTS_DIR || "";
async function shot(target, name) {
  if (!SHOTS) return;
  const file = path.join(SHOTS, `${name}.png`);
  if (typeof target.goto === "function") await target.screenshot({ path: file, fullPage: true });
  else await target.screenshot({ path: file });
}

const address = (n) => pool.cidr.split("/")[0].replace(/\d+$/, (last) => String(Number(last) + n));

async function arrangeTicket(data) {
  return prisma.abuseTicket.create({
    data: {
      reference: `AB-E-${unique("t")}`.toUpperCase(),
      receivedAt: new Date(),
      channel: "email",
      sender: `soc-${tag}@reporter.e2e.test`,
      deadlineAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      nature: "scan",
      createdBy: "admin:fixture",
      ...data,
    },
  });
}

/** A customer with a finished run and its sealed report. */
async function sealedCustomer() {
  const customer = await createCustomer({ verifiedDomain: true });
  const key = await createUserKey(customer.user.id, `fixture-pass-${tag}`);
  const sealed = await createSealedReport({ user: customer.user, domain: customer.domain, key, code: "0LDC-0DE0-E2E0" });
  cleanup.push(async () => {
    await prisma.auditLog.deleteMany({ where: { OR: [{ userId: customer.user.id }, { target: `run:${sealed.run.id}` }] } });
    await prisma.run.deleteMany({ where: { userId: customer.user.id } });
    await prisma.ownershipProof.deleteMany({ where: { userId: customer.user.id } });
    await prisma.user.deleteMany({ where: { id: customer.user.id } });
  });
  return { customer, sealed };
}

test.beforeAll(async () => {
  pool = await createFixturePool({ prefix: 29, status: "OFFLINE" });
});

test.afterAll(async () => {
  for (const task of cleanup.reverse()) await task().catch((error) => console.error("cleanup failed", error));
  const tickets = await prisma.abuseTicket.findMany({ where: { sender: { contains: tag } }, select: { id: true, reference: true } });
  const flags = await prisma.abuseFlag.findMany({ where: { OR: [{ ticketId: { in: tickets.map((ticket) => ticket.id) } }, { reason: { contains: tag } }] }, select: { id: true } });
  await prisma.auditLog.deleteMany({
    where: { OR: [{ target: { in: tickets.map((ticket) => `abuse:${ticket.reference}`) } }, { target: { in: Array.from({ length: 8 }, (_, n) => `ip:${address(n)}`) } }] },
  });
  await prisma.abuseFlag.deleteMany({ where: { id: { in: flags.map((flag) => flag.id) } } });
  await prisma.abuseTicket.deleteMany({ where: { id: { in: tickets.map((ticket) => ticket.id) } } });
  await prisma.egressPool.deleteMany({ where: { id: pool.id } });
  await disconnect();
});

test("a ticket stops its run and places a hold, and the holds page releases it", async ({ page, context }) => {
  const errors = trackPageErrors(page);
  await signIn(context, TEST.adminEmail);

  await undisturbed(async (track) => {
    const ip = address(1);
    const fixture = track(await createOpenRun({ status: "RUNNING", pool, ip, authorize: false }));
    const { customer, run, host } = fixture;
    const ticket = await arrangeTicket({ runId: run.id, userId: customer.user.id, target: host, sourceIp: ip });

    await page.goto(`/admin/abuse/${ticket.id}`);
    const contain = page.locator("#contain");
    await expect(contain.locator('[data-charge="waived"]')).toContainText("No valid authorization is on file for this run right now, so the stop costs the customer nothing.");
    await expect(contain.locator(`[data-address-run="${run.id}"]`)).toContainText(host);

    // Stop this run. The form opens on a click, and the browser itself refuses it without a reason and a tick.
    await contain.locator("summary", { hasText: "Stop this run" }).click();
    const stop = contain.locator("form", { has: page.getByRole("button", { name: "Stop this run" }) });
    await stop.getByRole("button", { name: "Stop this run" }).click();
    await expect(page).not.toHaveURL(/[?&](ok|error)=/);
    await stop.locator('textarea[name="reason"]').fill("The owner of the target did not order this test");
    await shot(contain, "contain-stop-form");
    await stop.locator('input[name="confirm"]').check();
    await stop.getByRole("button", { name: "Stop this run" }).click();

    // What happened and who pays is said in the step the page lands on.
    await expect(page).toHaveURL(/ok=stop-stop-requested&charge=waived&step=contain#contain$/);
    // The text of the notice, without its icon.
    const notice = contain.locator('[data-notice="ok"] p');
    await expect(notice).toBeInViewport();
    await expect(notice).toHaveText(
      "The worker is told to stop. It has ten minutes, then the portal ends the run itself. No valid authorization is on file for it, so the customer is not charged.",
    );
    await expect(page.getByText(/^Stop ordered \d{2} \w{3} \d{4}/)).toBeVisible();
    await expect(contain.locator('[data-stop-order="kill"]')).toContainText(`by admin:${TEST.adminEmail}: a stop by our team.`);
    await expect(contain.getByRole("button", { name: "Stop this run" })).toHaveCount(0);
    await expect(contain.locator("[data-action-taken]")).toContainText(`stop for run ${run.id} (${host}). The worker is told to stop.`);
    await shot(page, "contain-stop-ordered");

    // Place a hold on the customer from the same ticket.
    await contain.locator("summary", { hasText: "Place a hold" }).click();
    const place = contain.locator("form", { has: page.locator('select[name="scope"]') });
    await place.locator('select[name="scope"]').selectOption("customer");
    await expect(place.locator('select[name="scope"] option:checked')).toHaveText(`Every run of ${customer.user.email}`);
    await place.locator('textarea[name="reason"]').fill(`Waiting for the answer of the target owner ${tag}`);
    await place.locator('input[name="confirm"]').check();
    await place.getByRole("button", { name: "Place hold" }).click();
    await expect(page).toHaveURL(/ok=hold-placed&step=contain#contain$/);
    await expect(contain.locator('[data-notice="ok"] p')).toHaveText("The hold is placed. Runs under it do not start until it is released.");
    const hold = contain.locator("[data-hold]");
    await expect(hold).toHaveCount(1);
    await expect(hold).toContainText(`Every run of ${customer.user.email}`);
    await expect(hold).toContainText("Waiting for the answer of the target owner");
    await expect(page.getByText("1 open hold", { exact: true })).toBeVisible();
    await contain.locator("summary", { hasText: "Release the hold" }).click();
    await shot(contain, "contain-hold-placed");
    await contain.locator("summary", { hasText: "Release the hold" }).click();
    const flag = await prisma.abuseFlag.findFirstOrThrow({ where: { ticketId: ticket.id } });

    // The customer is marked wherever staff meet the account.
    await page.goto(`/admin/customers/${customer.user.id}`);
    await expect(page.locator('[data-under-hold="account"]')).toContainText("Every run of this account is on hold");
    await expect(page.locator('[data-under-hold="account"]').getByRole("link", { name: `Ticket ${ticket.reference}` })).toBeVisible();
    await expect(page.getByText("Under hold", { exact: true }).first()).toBeVisible();
    await shot(page, "customer-under-hold");
    await page.goto(`/admin/customers?q=${encodeURIComponent(customer.user.email)}`);
    await expect(page.locator(`[data-under-hold="${customer.user.id}"]`)).toBeVisible();

    // The holds page: what it covers, who placed it and why, and the way to decide.
    await page.goto("/admin/abuse");
    await page.getByRole("link", { name: "Holds", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/abuse\/holds$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Holds");
    const row = page.locator(`li[data-hold="${flag.id}"]`);
    await expect(row).toContainText(`Every run of ${customer.user.email}`);
    await expect(row).toContainText(`by admin:${TEST.adminEmail}`);
    await expect(row.getByRole("link", { name: `Ticket ${ticket.reference}` })).toBeVisible();
    await shot(page, "holds");
    await row.locator("summary", { hasText: "Release the hold" }).click();
    const release = row.locator("form", { has: page.locator('input[name="decision"][value="release"]') });
    await release.locator('textarea[name="reason"]').fill("The owner confirmed the test by phone");
    await release.locator('input[name="confirm"]').check();
    await release.getByRole("button", { name: "Release", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/abuse\/holds\?ok=hold-released&n=\d+$/);
    await expect(page.getByRole("status")).toContainText("The hold is lifted.");
    await expect(page.locator(`li[data-hold="${flag.id}"]`)).toHaveCount(0);
    await expect(page.locator('[data-hold-decided="released"]').first()).toBeVisible();

    // Each step is on the ticket's timeline, and the account is free again.
    await page.goto(`/admin/abuse/${ticket.id}`);
    for (const step of ["stop_run", "place_hold", "release_hold"]) {
      await expect(page.locator(`[data-timeline="abuse.ticket.${step}"]`)).toHaveCount(1);
    }
    await page.goto(`/admin/customers/${customer.user.id}`);
    await expect(page.locator("[data-under-hold]")).toHaveCount(0);
  });

  expect(appErrors(errors)).toEqual([]);
});

test("the customer page sends the owner a new delivery code and shows neither the code nor the link", async ({ page, context }) => {
  const errors = trackPageErrors(page);
  const { customer, sealed } = await sealedCustomer();
  await signIn(context, TEST.adminEmail);
  await page.goto(`/admin/customers/${customer.user.id}`);

  const cell = page.locator(`[data-reissue="${sealed.run.id}"]`);
  await expect(cell).toContainText("It goes to the account address only. You never see the code or the link.");
  await cell.locator("summary").click();
  // The browser refuses the form without the tick.
  await cell.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page).not.toHaveURL(/[?&](ok|error)=/);
  await expect(cell.locator("form")).toContainText(`Mail a new code for ${customer.domain.hostname} to ${customer.user.email}. The current code stops working.`);
  await cell.locator('input[name="confirm"]').check();
  await shot(page, "customer-reissue");
  await cell.getByRole("button", { name: "Send", exact: true }).click();

  await expect(page).toHaveURL(/ok=reissue-(sent|pending)&run=[a-z0-9]+#runs$/);
  const notice = page.locator('#runs [data-notice="ok"]');
  await expect(notice).toBeInViewport();
  await expect(notice).toContainText(`A new code for the report of ${customer.domain.hostname}`);
  await expect(notice).toContainText("The old code no longer works.");
  await shot(page, "customer-reissued");

  // Nothing on the page is a delivery code or a delivery link.
  const visible = await page.locator("body").innerText();
  expect(visible).not.toMatch(/\b[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}\b/);
  const source = await page.content();
  expect(source).not.toContain(sealed.token);
  expect(source).not.toContain("/delivery/");
  expect(await prisma.deliveryCode.count({ where: { bundleId: sealed.bundle.id } })).toBe(2);

  expect(appErrors(errors)).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the ticket with its containment forms, the holds page and a customer page do not scroll sideways", async ({ page, context }) => {
    const { customer, sealed } = await sealedCustomer();
    const host = customer.domain.hostname;
    const ticket = await arrangeTicket({ runId: sealed.run.id, userId: customer.user.id, target: host, sourceIp: address(2) });
    // A hold with a long reason, on a host with a long name: the worst case for a narrow screen.
    const flag = await prisma.abuseFlag.create({
      data: {
        host,
        reason: `The hoster of this target asked us in writing to wait until their own incident review is finished ${tag}`,
        note: `Placed from abuse ticket ${ticket.reference}.`,
        status: "open",
        ticketId: ticket.id,
        createdBy: `admin:${TEST.adminEmail}`,
      },
    });
    await signIn(context, TEST.adminEmail);

    const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

    await page.goto(`/admin/abuse/${ticket.id}`);
    const contain = page.locator("#contain");
    await expect(contain.locator(`[data-hold="${flag.id}"]`)).toBeVisible();
    for (const label of ["Place a hold", "Release the hold", "Reject and stop the runs"]) await contain.locator("summary", { hasText: label }).click();
    expect(await sideways(), "the ticket with every containment form open").toBeLessThanOrEqual(1);
    await shot(page, "phone-ticket-contain");

    await page.goto("/admin/abuse/holds");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Holds");
    await page.locator(`li[data-hold="${flag.id}"]`).locator("summary", { hasText: "Release the hold" }).click();
    expect(await sideways(), "the holds page").toBeLessThanOrEqual(1);
    await shot(page, "phone-holds");

    await page.goto(`/admin/customers/${customer.user.id}`);
    await expect(page.locator('[data-under-hold="partly"]')).toBeVisible();
    expect(await sideways(), "the customer page").toBeLessThanOrEqual(1);
    await shot(page, "phone-customer");
  });
});
