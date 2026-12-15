// The staff journey from A to Z, as one member of staff in a real browser: the
// counterpart of the customer journey. A second admin signs in by magic link for the
// first time, sets up its second factor on the real set-up page, passes the challenge
// page in a second browser, and then does a day's work on one customer: finds the account, reviews
// two signed authorizations, refunds and corrects money, asks for a clean-result credit above €100
// that the seeded admin approves as the second approver (S3d), registers a scanner, reads a
// run's dossier, handles an abuse complaint from notice to closed ticket, quarantines
// an address, withdraws a verification, has a delivery code sent again, looks after
// the mail queue, and finds every one of those actions back in the audit log.
//
// Mail is read from the fake Resend server, payments go through the fake Stripe
// server, and the scanner is played by this test through the real worker API, with
// the token staff were shown once. The customer acts through the portal's own pages
// and forms. The one thing arranged in the database is the clean result above €300
// that waits for a decision (the money area's fixture).
//
// The steps run in one serial chain: a failure shows exactly where the journey breaks
// and the steps after it are skipped. Steps 6 to 9 hand runs to a worker, so they need
// the run queue to themselves (the queue is one line for every suite).

import fs from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { expect as baseExpect, test } from "@playwright/test";
import { captureForms, checkOverview, freeFixtureCidr, listConsolePages, pickForm, replayForm } from "../support/admin.mjs";
import { signIn, trackPageErrors } from "../support/browser.mjs";
import { sealForKey } from "../support/crypto.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { unique, uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { Client } from "../support/http.mjs";
import {
  abandonRun,
  appErrors,
  deliveryFromMail,
  domainChip,
  domainPanel,
  escapeRegExp,
  hydrated,
  patientWorker,
  queueRunOverHttp,
  reportHtml,
  sessionCookies,
} from "../support/journey.mjs";
import { waitForMail } from "../support/mail.mjs";
import { bounceEvent, ownNetworkAddress, postResendWebhook, queueEmail, signInLinkFrom } from "../support/mail-area.mjs";
import { SKIP_NO_CHECKOUT, assertBooks, cleanCreditAwaitingReview, fakeStripe, payFakeCheckout } from "../support/money.mjs";
import { claimRun, createFastKey, drainQueue } from "../support/runs.mjs";
import { totpCode, unusedCode } from "../support/staff-2fa.mjs";
import { PDF_BYTES, SIGNER, addDomain, uploadAuthorization } from "../support/verify.mjs";

// The dev server compiles a route on its first use and restarts itself now and then when it
// runs low on memory: every wait in this story is patient.
const expect = baseExpect.configure({ timeout: 45_000 });
// A button that submits a form waits for the server's answer.
const SUBMIT = { timeout: 60_000 };
const MINUTE = 60_000;
const STAMP = String.raw`\d{2} \w{3} \d{4}, \d{2}:\d{2} UTC`;
const CODE_SHAPE = /\b[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}\b/;

const tag = unique("staff");
const staff = { email: TEST.secondAdminEmail, actor: `admin:${TEST.secondAdminEmail}` };
const customer = {
  email: uniqueEmail("staff-story"),
  // The domain whose signed authorization is approved, and the one that is rejected.
  host: uniqueHost("staff-story"),
  refusedHost: uniqueHost("staff-story-refused"),
};
/** What the scanner calls itself on the wire. A provider finds our requests in its logs by this. */
const SCANNER_AGENT = `hmw-scanner/2.4 (+https://hackmywebsite.ai/abuse; ${tag})`;

/** Filled as the journey goes. */
const state = { runIds: [] };
/** Every staff action of the story that must be in the audit log: [action, target]. Checked in step 12. */
const audited = [];
const didAs = (action, target) => audited.push([action, target]);
/** The scanner staff register in step 6, played with the token they were shown once. */
let scanner = null;

const utcMinute = (date) => date.toISOString().slice(0, 16);
const walletOf = () => prisma.wallet.findUniqueOrThrow({ where: { userId: state.userId } });
const runRow = (id) => prisma.run.findUniqueOrThrow({ where: { id } });
const section = (page, heading) => page.locator("section", { has: page.getByRole("heading", { name: heading, exact: true }) });

/** The staff session the magic link started in step 1. */
async function asStaff(context) {
  await context.addCookies(state.staffCookies);
}

/** The customer in a browser of their own. Returns { context, page }: close the context when done. */
async function customerBrowser(browser) {
  const context = await browser.newContext();
  await signIn(context, customer.email);
  return { context, page: await context.newPage() };
}

/** The customer without a browser, for the portal's forms and its upload route. */
async function customerClient() {
  const client = new Client();
  await client.loginAs(customer.email);
  return client;
}

/**
 * Ask for work as the story's scanner and expect to be given none, with every run but
 * `keep` out of the way. A run another suite queued in that split second is handed back
 * as failed and the question is asked again. Returns the claim that handed out nothing,
 * or the claim that handed out one of `keep` (which the caller then reports).
 */
async function claimExpectingNothing(keep) {
  let claim = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    await drainQueue({ keepRunIds: keep });
    claim = await scanner.claim();
    const stray = claim.body?.run?.id;
    if (claim.status !== 200 || !stray || keep.includes(stray)) return claim;
    await scanner.complete(stray, { status: "FAILED", error: "Claimed by the staff journey by accident" });
  }
  return claim;
}

test.beforeAll(async () => {
  // A second less than now: the database keeps times to the millisecond, this clock may run a little ahead of it.
  state.startedAt = new Date(Date.now() - 1000);
  // The second admin has no account before this story: the first sign-in creates it.
  await prisma.user.deleteMany({ where: { email: staff.email } });
  // One fixed address: an address gets three sign-in links per 15 minutes and ten per day, and above
  // that the app answers "sent" and sends nothing. Its earlier links are forgotten, so a rerun gets its mail.
  await prisma.emailOutbox.deleteMany({ where: { toAddress: staff.email, kind: "sign_in" } });
  await prisma.verificationToken.deleteMany({ where: { identifier: staff.email } });
});

test.afterAll(async () => {
  for (const runId of state.runIds) await abandonRun(runId, scanner ?? undefined).catch(() => undefined);
  // Whatever a broken run of the story left standing in the way of other suites.
  await prisma.abuseFlag.updateMany({ where: { status: "open", reason: { contains: tag } }, data: { status: "released", clearedAt: new Date(), clearedBy: "test cleanup" } });
  await prisma.abuseTicket.deleteMany({ where: { sender: { contains: tag } } });
  if (state.worker) {
    const row = await prisma.worker.findUnique({ where: { name: state.worker.name } });
    if (row) {
      await prisma.run.updateMany({ where: { workerId: row.id }, data: { workerId: null } });
      await prisma.egressAssignment.updateMany({ where: { workerId: row.id }, data: { workerId: null } });
      await prisma.worker.deleteMany({ where: { id: row.id } });
    }
    await prisma.egressIpState.deleteMany({ where: { ip: state.worker.ip } });
    await prisma.egressPool.deleteMany({ where: { cidr: state.worker.cidr } });
  }
  await prisma.emailOutbox.deleteMany({ where: { toAddress: { contains: tag } } });
  await prisma.emailSuppression.deleteMany({ where: { email: { contains: tag } } });
  await disconnect();
});

test.describe("staff journey", () => {
  test.describe.configure({ mode: "serial", timeout: 300_000 });
  test.skip(Boolean(SKIP_NO_CHECKOUT), String(SKIP_NO_CHECKOUT));

  test("1. a customer cannot open the console, and the second admin signs in by magic link for the first time and lands as staff", async ({ page, context, browser }) => {
    // The story's customer: an ordinary account. Every door of the console is a plain 404 for it.
    const visitor = await customerBrowser(browser);
    for (const url of ["/admin", "/admin/customers", "/admin/abuse/holds", "/admin/payments"]) {
      const response = await visitor.page.goto(url);
      expect(response.status(), `${url} as a customer`).toBe(404);
      await expect(visitor.page.getByText("Staff only.")).toHaveCount(0);
      await expect(visitor.page.getByRole("navigation", { name: "Operations" })).toHaveCount(0);
    }
    await visitor.page.goto("/dashboard");
    await expect(visitor.page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(visitor.page.locator('a[href^="/admin"]'), "the portal offers a customer no way in").toHaveCount(0);
    await visitor.context.close();
    const account = await prisma.user.findUniqueOrThrow({ where: { email: customer.email } });
    expect(account.role).toBe("USER");
    state.userId = account.id;

    // Staff: not signed in, the console sends to the login page.
    const errors = trackPageErrors(page);
    await ownNetworkAddress(context);
    expect(await prisma.user.findUnique({ where: { email: staff.email } }), "the second admin has no account yet").toBeNull();
    await page.goto("/admin");
    // The login page remembers where the visitor wanted to go (src/proxy.ts).
    await expect(page).toHaveURL(/\/login\?next=%2Fadmin$/);

    const since = Date.now();
    await page.getByLabel("Work email").fill(staff.email);
    await page.getByRole("button", { name: "Send magic link" }).click(SUBMIT);
    await expect(page).toHaveURL(/\/login\?sent=1&next=%2Fadmin$/);
    const message = await waitForMail({ to: staff.email, since });
    expect(message.subject).toBe("Your sign-in link for hackmywebsite.ai");
    const link = signInLinkFrom(message);
    expect(link).toMatch(new RegExp(`^${escapeRegExp(TEST.appUrl)}/login/confirm\\?`));

    await page.goto(link);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Confirm sign-in");
    await expect(page.getByText(staff.email, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Sign in" }).click(SUBMIT);

    // Staff need a second factor before the console opens (S3c). A new member of staff has none
    // yet, so the sign-in ends on the set-up, with the console remembered as the page to go to.
    await expect(page).toHaveURL(/\/login\/two-factor\/setup\?next=%2Fadmin$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Set up your second factor");
    await page.getByRole("button", { name: "Start setup" }).click(SUBMIT);
    // The key for the authenticator app, in groups of four, and the setup link for a phone.
    const key = (await page.locator("[data-setup-key]").innerText()).replace(/\s+/g, "");
    expect(key).toMatch(/^[A-Z2-7]{32}$/);
    const setupLink = new URL(await page.locator("[data-setup-link]").getAttribute("href"));
    expect([setupLink.protocol, setupLink.searchParams.get("secret"), setupLink.searchParams.get("issuer")]).toEqual(["otpauth:", key, "hackmywebsite.ai"]);
    await expect(page.getByText("Enter the 6-digit code from your authenticator app.")).toBeVisible();
    // What the phone shows now: the second factor is on only after this code.
    await page.getByLabel("6-digit code").fill(totpCode(key));
    await page.getByRole("button", { name: "Turn on" }).click(SUBMIT);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Save your recovery codes");
    const recoveryCodes = await page.locator("[data-recovery-code]").allInnerTexts();
    expect(recoveryCodes).toHaveLength(10);
    await page.getByRole("button", { name: "I have saved these codes" }).click(SUBMIT);
    // The page asked for before the sign-in (the console) is where the staff member lands (A11).
    await expect(page).toHaveURL(/\/admin$/);

    // The first sign-in created the account, and the address on ADMIN_EMAILS made it staff (D24, D26).
    const created = await prisma.user.findUniqueOrThrow({ where: { email: staff.email }, include: { wallet: true } });
    expect(created.role).toBe("ADMIN");
    expect(created.wallet, "with a wallet, like every account").toBeTruthy();
    state.staffId = created.id;
    const enrolled = await prisma.auditLog.findFirst({ where: { action: "staff.2fa.enroll", target: `user:${created.id}`, createdAt: { gte: state.startedAt } } });
    expect(enrolled?.actor, "the set-up is in the audit log").toBe(staff.actor);

    // A second sign-in, in another browser, is challenged for the code from the app before the console opens.
    const otherBrowser = await browser.newContext();
    await ownNetworkAddress(otherBrowser);
    const other = await otherBrowser.newPage();
    const sinceOther = Date.now();
    await other.goto("/login?next=%2Fadmin");
    await other.getByLabel("Work email").fill(staff.email);
    await other.getByRole("button", { name: "Send magic link" }).click(SUBMIT);
    await expect(other).toHaveURL(/\/login\?sent=1&next=%2Fadmin$/);
    await other.goto(signInLinkFrom(await waitForMail({ to: staff.email, since: sinceOther })));
    await other.getByRole("button", { name: "Sign in" }).click(SUBMIT);
    await expect(other).toHaveURL(/\/login\/two-factor\?next=%2Fadmin$/);
    await expect(other.getByText("Enter the 6-digit code from your authenticator app.")).toBeVisible();
    // A code works once: the one that turned the second factor on is used up, so this is a newer one.
    await other.getByLabel("6-digit code").fill(await unusedCode(created.id, key));
    await other.getByRole("button", { name: "Continue" }).click(SUBMIT);
    await expect(other).toHaveURL(/\/admin$/);
    await expect(other.getByRole("heading", { level: 1 })).toHaveText("What needs you now.");
    await otherBrowser.close();

    // The portal shows staff the way into the console as well.
    await page.goto("/dashboard");
    await page.getByRole("link", { name: "Admin", exact: true }).click();
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("What needs you now.");
    await expect(page.getByText("Staff only.")).toBeVisible();
    // Who is signed in is shown once (the shell has a second copy for a phone, hidden at this width).
    await expect(page.getByText("Signed in as")).toBeVisible();
    await expect(page.getByText(staff.email, { exact: true }).filter({ visible: true })).toHaveCount(1);
    // The whole menu: every role reads every page of the console, the forms follow the role.
    await expect(page.getByRole("navigation", { name: "Operations" }).getByRole("link")).toHaveCount(listConsolePages().length);
    state.staffCookies = await sessionCookies(context);
    expect(state.staffCookies.some((cookie) => cookie.name.includes("session-token"))).toBe(true);

    // The seeded admin was not touched by any of this.
    const seeded = new Client();
    await seeded.loginAs(TEST.adminEmail);
    expect((await seeded.get("/admin")).status).toBe(200);
    expect(appErrors(errors)).toEqual([]);
  });

  test("2. overview: the figures are the database's, the story's customer and top-up are in them, and every line that needs attention links to its page", async ({ page, context, browser }) => {
    // The customer pays €200 into the wallet through Checkout.
    const shopper = await customerBrowser(browser);
    await shopper.page.goto("/wallet");
    await shopper.page.getByRole("button", { name: "Add €200.00", exact: true }).click(SUBMIT);
    await payFakeCheckout(shopper.page);
    await expect(shopper.page).toHaveURL(/\/wallet\?topup=success&payment=[a-z0-9]+$/);
    await expect(shopper.page.getByRole("status")).toContainText("Balance added.");
    state.paymentId = new URL(shopper.page.url()).searchParams.get("payment");
    await shopper.context.close();
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: state.paymentId } });
    expect([payment.status, payment.amountCents, payment.provider, payment.userId]).toEqual(["PAID", 20_000, "stripe", state.userId]);

    await asStaff(context);
    const errors = trackPageErrors(page);
    const overview = await checkOverview(page);
    expect(overview.problems, "every figure on the overview is what the database holds").toEqual([]);
    // What the story has created so far is part of those figures: two accounts and one paid top-up.
    expect(overview.truth.accounts).toBeGreaterThanOrEqual(2);
    expect(overview.truth.paidCount).toBeGreaterThanOrEqual(1);
    expect(overview.truth.paidCents).toBeGreaterThanOrEqual(20_000);
    expect(overview.shown.links).toEqual({ accounts: "/admin/customers", paid: "/admin/payments", runs: "/admin/runs", domains: "/admin/verifications" });
    if (Object.keys(overview.shown.attention).length === 0) await expect(page.getByText("Nothing is waiting for staff.")).toBeVisible();

    // A figure is a way in: the card takes staff to the page behind it.
    await page.locator('[data-stat="Payments"]').click();
    await expect(page).toHaveURL(/\/admin\/payments$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Money in and out.");
    expect(appErrors(errors)).toEqual([]);
  });

  test("3. customers: the account is found by search, and its page shows wallet, domains, runs and what the portal told the customer", async ({ page, context }) => {
    // The customer adds two domains and has not verified either of them yet.
    const client = await customerClient();
    const added = await addDomain(client, customer.host);
    const addedRefused = await addDomain(client, customer.refusedHost);
    expect([added.notice, addedRefused.notice]).toEqual(["added", "added"]);
    state.domain = added.row;
    state.refusedDomain = addedRefused.row;

    await asStaff(context);
    const errors = trackPageErrors(page);
    await page.goto("/admin/customers");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Every account.");
    // Part of the address is enough.
    await page.locator('input[name="q"]').fill(customer.email.split("@")[0]);
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page).toHaveURL(/\/admin\/customers\?q=/);
    const row = page.getByRole("row").filter({ hasText: customer.email });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Customer");
    await expect(row).toContainText("€200.00");
    // And so is one of its domains.
    await page.goto(`/admin/customers?q=${encodeURIComponent(customer.host)}`);
    await expect(page.getByRole("row").filter({ hasText: customer.email })).toHaveCount(1);
    await page.getByRole("link", { name: customer.email, exact: true }).click();

    await expect(page).toHaveURL(new RegExp(`/admin/customers/${state.userId}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(customer.email);
    // Wallet.
    await expect(page.locator('[data-stat="Available"] [data-stat-value]')).toHaveText("€200.00");
    await expect(page.locator('[data-stat="Available"] [data-stat-note]')).toHaveText("Balance €200.00, held €0.00");
    await expect(section(page, "Payments")).toContainText("€200.00");
    await expect(section(page, "Payments")).toContainText("stripe");
    await expect(section(page, "Payments")).toContainText("Paid");
    await expect(section(page, "Ledger")).toContainText("Top-up");
    await expect(section(page, "Ledger")).toContainText("+€200.00");
    await expect(section(page, "Credit")).toContainText("€200.00 left");
    // Domains: both added, neither proven.
    const domains = section(page, "Domains");
    for (const host of [customer.host, customer.refusedHost]) {
      await expect(domains.getByRole("row").filter({ hasText: host })).toContainText("Pending");
      await expect(domains.getByRole("row").filter({ hasText: host })).toContainText("not verified");
    }
    // Runs, the report key and holds.
    await expect(page.locator('[data-stat="Runs"] [data-stat-value]')).toHaveText("0");
    await expect(section(page, "Runs")).toContainText("No assessment yet.");
    await expect(page.locator('[data-stat="Report key"] [data-stat-value]')).toHaveText("Not set");
    await expect(page.locator('[data-stat="Holds"] [data-stat-value]')).toHaveText("0");
    await expect(page.locator("[data-under-hold]")).toHaveCount(0);
    // What the portal told the customer, and whether it was read. The top-up notice is there and unread.
    const told = await prisma.notification.count({ where: { userId: state.userId } });
    const unread = await prisma.notification.count({ where: { userId: state.userId, readAt: null } });
    expect(told).toBeGreaterThanOrEqual(1);
    const notifications = page.locator("#notifications");
    await expect(notifications).toContainText(`${told} in total, ${unread} unread`);
    const notice = notifications.locator("[data-notice-kind]").filter({ hasText: "Balance added" });
    await expect(notice).toHaveCount(1);
    await expect(notice).toContainText("Unread");
    // Nothing on this page opens a report.
    await expect(page.getByText("This page shows no findings and no report content.", { exact: false })).toBeVisible();
    expect(appErrors(errors)).toEqual([]);
  });

  test("4. verifications: one signed authorization is read and approved, the customer is told and the domain is verified, and a second one is rejected with a reason", async ({ page, context, browser }) => {
    // The customer uploads a signed statement for each domain.
    const client = await customerClient();
    for (const domain of [state.domain, state.refusedDomain]) {
      const uploaded = await uploadAuthorization(client, domain.id, { file: { name: "signed-statement.pdf", bytes: PDF_BYTES, type: "application/pdf" } });
      expect([uploaded.status, uploaded.notice], JSON.stringify(uploaded)).toEqual([303, "submitted"]);
    }

    await asStaff(context);
    const errors = trackPageErrors(page);
    await page.goto("/admin/verifications");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Verifications");
    const waiting = page.getByRole("region", { name: "Waiting for review" });
    await expect(waiting.getByRole("row").filter({ hasText: customer.refusedHost })).toContainText(customer.email);
    const row = waiting.getByRole("row").filter({ hasText: customer.host });
    await expect(row).toContainText(`${SIGNER.signerName}, ${SIGNER.organisation}`);
    await row.getByRole("link", { name: "Review" }).click();

    // The request, the signer and the document.
    const review = page.getByRole("region", { name: "Signed authorization review" });
    await expect(review).toContainText(`Requested by ${customer.email}`);
    await expect(review).toContainText(SIGNER.signerEmail);
    await expect(review).toContainText(SIGNER.signerPhone);
    const [document] = await Promise.all([page.waitForEvent("download"), review.getByRole("link", { name: "signed-statement.pdf" }).click()]);
    expect(document.suggestedFilename()).toBe("signed-statement.pdf");
    expect(fs.readFileSync(await document.path()).equals(PDF_BYTES), "staff read the very file the customer uploaded").toBe(true);
    didAs("domain.authorization.download", `domain:${state.domain.id}`);

    // Approve: how the signer was confirmed, and a note.
    const sinceApproved = Date.now();
    await review.getByLabel("How did you confirm the signer?").selectOption("phone");
    await review.getByLabel(/^Note:/).fill("Called the number on the company website and spoke to the signer, who confirmed the statement.");
    await review.getByRole("button", { name: "Approve for 90 days" }).click(SUBMIT);
    await expect(page).toHaveURL(new RegExp(`/admin/verifications\\?domain=${state.domain.id}&done=approved$`));
    await expect(page.locator("[data-flash]")).toContainText("Signed authorization approved. The domain is verified");
    const proofRecord = page.getByRole("region", { name: "Proof record" });
    await expect(proofRecord).toContainText(customer.host);
    await expect(proofRecord).toContainText("Signed authorization");
    await expect(proofRecord.locator("[data-proof]")).toHaveCount(1);
    didAs("domain.approve", `domain:${state.domain.id}`);

    const verified = await prisma.domain.findUniqueOrThrow({ where: { id: state.domain.id } });
    expect([verified.status, verified.verifiedMethod]).toEqual(["VERIFIED", "manual"]);
    const approvedMail = await waitForMail({ to: customer.email, subject: `Signed authorization for ${customer.host} approved`, since: sinceApproved });
    expect(`${approvedMail.subject}\n${approvedMail.text}`).toContain(customer.host);
    const owner = await customerBrowser(browser);
    await owner.page.goto(`/domains?domain=${state.domain.id}`);
    await expect(domainChip(domainPanel(owner.page, customer.host), "verified"), "the customer sees the domain as verified").toHaveText("Verified");
    await owner.context.close();

    // The second domain: rejected, with a reason the customer reads.
    const reason = "The statement names another company than the one that owns this domain. Please upload one signed by the owner.";
    await page.goto("/admin/verifications");
    await page.getByRole("region", { name: "Waiting for review" }).getByRole("row").filter({ hasText: customer.refusedHost }).getByRole("link", { name: "Review" }).click();
    const second = page.getByRole("region", { name: "Signed authorization review" });
    await expect(second).toContainText(customer.refusedHost);
    const sinceRejected = Date.now();
    await second.getByLabel("How did you check this request?").selectOption("none");
    await second.getByLabel("Reason. The customer reads this text.").fill(reason);
    await second.getByRole("button", { name: "Reject", exact: true }).click(SUBMIT);
    await expect(page).toHaveURL(new RegExp(`/admin/verifications\\?domain=${state.refusedDomain.id}&done=rejected$`));
    await expect(page.locator("[data-flash]")).toContainText("Signed authorization rejected. The customer was told why.");
    didAs("domain.reject", `domain:${state.refusedDomain.id}`);
    const refused = await prisma.domain.findUniqueOrThrow({ where: { id: state.refusedDomain.id } });
    expect(refused.status, "a rejected request verifies nothing").not.toBe("VERIFIED");
    const rejectedMail = await waitForMail({ to: customer.email, subject: `Signed authorization for ${customer.refusedHost} was not accepted`, since: sinceRejected });
    expect(rejectedMail.text).toContain(reason);
    await page.goto("/admin/verifications");
    await expect(page.getByRole("region", { name: "Waiting for review" }).getByRole("row").filter({ hasText: customer.email }), "nothing of this customer waits any more").toHaveCount(0);
    expect(appErrors(errors)).toEqual([]);
  });

  test("5. payments: the top-up is listed, part of it goes back to the card, a correction with a reason is applied, the books add up, and a clean result above €300 is approved by a second admin", async ({ page, context, browser }) => {
    await asStaff(context);
    const errors = trackPageErrors(page);
    const filtered = `/admin/payments?q=${encodeURIComponent(customer.email)}`;
    await page.goto(filtered);
    const row = page.getByRole("row").filter({ hasText: customer.email });
    await expect(row).toContainText("stripe");
    await expect(row).toContainText("€200.00");
    await expect(row).toContainText("Paid");

    // €30 back to the card, through the payment provider.
    const refund = page.locator("details").filter({ has: page.getByLabel(`Refund amount for ${customer.email}`) });
    await refund.getByText("Refund unused credit", { exact: true }).click();
    await expect(refund).toContainText("The credit leaves the wallet first, then Stripe returns the money to the card.");
    await refund.getByLabel(`Refund amount for ${customer.email}`).fill("30");
    await refund.getByLabel("Reason").fill(`Customer asked for part of it back ${tag}`);
    await refund.getByRole("button", { name: "Send back to card" }).click(SUBMIT);
    await expect(page).toHaveURL(/\/admin\/payments\?ok=refunded$/);
    await expect(page.getByRole("status")).toContainText("Refund done.");
    didAs("payment.refund", `payment:${state.paymentId}`);
    await expect.poll(async () => (await fakeStripe("/__state")).refunds.find((entry) => entry.metadata?.paymentId === state.paymentId)?.amount, { timeout: 20_000 }).toBe(3_000);
    expect((await walletOf()).balanceCents).toBe(17_000);
    await page.goto(filtered);
    await expect(page.getByRole("row").filter({ hasText: customer.email })).toContainText("€30.00");
    await expect(page.getByRole("row").filter({ hasText: customer.email })).toContainText("€170.00");

    // A manual correction: the reason is shown to the customer.
    const goodwill = `Goodwill for the slow review ${tag}`;
    const adjust = page.getByRole("region", { name: "Manual adjustment" });
    await adjust.getByLabel("Customer email").fill(customer.email);
    await adjust.getByLabel("Amount in EUR (a minus removes credit)").fill("25");
    await adjust.getByLabel("Reason, shown to the customer").fill(goodwill);
    await adjust.getByRole("button", { name: "Apply adjustment" }).click(SUBMIT);
    await expect(page).toHaveURL(/\/admin\/payments\?ok=adjusted$/);
    await expect(page.getByRole("status")).toContainText("Adjustment applied. The customer sees it in their ledger with your reason.");
    didAs("wallet.adjust", `user:${state.userId}`);
    expect((await walletOf()).balanceCents).toBe(19_500);
    const adjustment = await prisma.ledgerEntry.findFirstOrThrow({ where: { userId: state.userId, kind: "ADJUSTMENT" } });
    expect(adjustment.amountCents).toBe(2_500);
    expect(JSON.stringify(adjustment.meta)).toContain(goodwill);

    // The books of this customer add up, on the page and in the database.
    await page.goto(filtered);
    await expect(page.getByRole("region", { name: "Books check" })).toContainText("These wallets add up");
    await assertBooks(state.userId, "after the refund and the correction");

    // A clean result whose credit is above €300 waits for a decision (arranged with the money area's fixture).
    const waitingCredit = await cleanCreditAwaitingReview({ userId: state.userId, domain: state.domain });
    expect(waitingCredit.creditCents).toBe(72_500);
    await page.goto(filtered);
    const reviews = page.getByRole("region", { name: "Clean results waiting for a decision" });
    const review = reviews.getByRole("listitem").filter({ hasText: customer.email });
    await expect(review).toContainText(`€725.00 credit for ${customer.host}`);
    await expect(review).toContainText("charged €1,000.00");
    expect((await walletOf()).balanceCents, "nothing is credited before the decision").toBe(19_500);
    await review.getByRole("button", { name: "Approve credit" }).click(SUBMIT);
    // €725 is above €100: the staff member of the story asks, and a second person with the Admin role approves (S3d).
    await expect(page).toHaveURL(/\/admin\/payments\?ok=approval-requested$/);
    await expect(page.locator('[data-notice="ok"] p')).toHaveText("Waiting for a second approver.");
    expect((await walletOf()).balanceCents, "nothing is credited before the second approver").toBe(19_500);
    const approval = await prisma.moneyApproval.findFirstOrThrow({ where: { refundId: waitingCredit.refund.id, status: "pending" } });
    expect([approval.kind, approval.amountCents, approval.requestedBy]).toEqual(["clean_credit", 72_500, staff.actor]);
    didAs("money.approval.request", `approval:${approval.id}`);
    await page.goto(filtered);
    const approvals = (on) => on.getByRole("region", { name: "Money actions waiting for a second approver" }).getByRole("listitem").filter({ hasText: customer.email });
    await expect(approvals(page)).toContainText("Waiting for a second approver.");
    await expect(approvals(page)).toContainText("You asked for this. A different person with the Admin role approves it.");
    await expect(approvals(page).getByRole("button", { name: "Approve" }), "nobody approves their own request").toHaveCount(0);

    // The seeded admin approves it, in a browser of their own: only now does the credit move.
    const approverContext = await browser.newContext();
    await signIn(approverContext, TEST.adminEmail);
    const approver = await approverContext.newPage();
    const approverErrors = trackPageErrors(approver);
    await approver.goto(filtered);
    await approvals(approver).getByRole("button", { name: "Approve" }).click(SUBMIT);
    await expect(approver).toHaveURL(/\/admin\/payments\?ok=credit-approved$/);
    await expect(approver.getByRole("status")).toContainText("Clean result credit approved and added to the wallet. The customer was notified.");
    expect(appErrors(approverErrors)).toEqual([]);
    await approverContext.close();
    const approvedRow = await prisma.auditLog.findFirstOrThrow({ where: { action: "clean_credit.approve", target: `refund:${waitingCredit.refund.id}` } });
    expect([approvedRow.actor, approvedRow.meta.requestedBy, approvedRow.meta.approvedBy], "both names are in the audit row").toEqual([
      `admin:${TEST.adminEmail}`,
      staff.actor,
      `admin:${TEST.adminEmail}`,
    ]);
    expect((await walletOf()).balanceCents).toBe(19_500 + 72_500);
    expect(await prisma.notification.count({ where: { userId: state.userId, title: "Clean result credit added" } })).toBe(1);
    await page.goto(filtered);
    await expect(page.getByRole("region", { name: "Clean results waiting for a decision" }).getByRole("listitem").filter({ hasText: customer.email })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Books check" })).toContainText("These wallets add up");
    await assertBooks(state.userId, "after the clean result credit");
    expect(appErrors(errors)).toEqual([]);
  });

  test("6. workers: staff add a range and register a scanner on it, its token is shown once, it goes live when it calls in, and switched off its calls are refused", async ({ page, context }) => {
    await asStaff(context);
    const errors = trackPageErrors(page);

    // A scanner needs a source address of its own inside an active range.
    let cidr = null;
    for (let attempt = 0; attempt < 3 && !cidr; attempt++) {
      const candidate = await freeFixtureCidr(29);
      await page.goto("/admin/egress");
      await page.getByRole("link", { name: "Add a range" }).first().click();
      await expect(page).toHaveURL(/\/admin\/egress\/pools\/new$/);
      await page.locator('input[name="cidr"]').fill(candidate);
      await page.locator('select[name="status"]').selectOption("ACTIVE");
      await page.locator('input[name="provider"]').fill(`Staff journey ${tag}`);
      await page.locator('input[name="region"]').fill("TEST");
      await page.getByRole("button", { name: "Add the range" }).click(SUBMIT);
      await page.waitForURL(/\/admin\/egress(\/pools\/new)?\?(ok|error)=/);
      // Another suite took the same documentation block in that moment: choose again.
      if (!/error=overlap/.test(page.url())) cidr = candidate;
    }
    await expect(page).toHaveURL(/\/admin\/egress\?ok=pool-created#pool-/);
    await expect(page.locator(`[data-pool="${cidr}"]`)).toContainText("Active");
    await expect(page.locator(`[data-pool="${cidr}"]`)).toContainText("Documentation range, not published");
    didAs("egress.pool.create", `pool:${cidr}`);
    const ip = cidr.split("/")[0].replace(/\d+$/, (last) => String(Number(last) + 1));
    const name = `staff-story-${randomBytes(4).toString("hex")}`;
    state.worker = { name, ip, cidr };

    await page.goto("/admin/workers");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Scanner fleet.");
    const register = page.locator("form", { has: page.locator('input[name="name"]') });
    await hydrated(register.getByRole("button", { name: "Register worker" }));
    await register.locator('input[name="name"]').fill(name);
    await register.locator('input[name="egressIp"]').fill(ip);
    await register.locator('input[name="egressRange"]').fill(cidr);
    await register.getByRole("button", { name: "Register worker" }).click();
    await expect(register.getByText(`Worker ${name} is registered.`)).toBeVisible(SUBMIT);
    const token = await register.getByLabel(`Token for ${name}`, { exact: true }).inputValue();
    expect(token).toMatch(/^hmw_wk_[A-Za-z0-9_-]{40,}$/);
    await expect(register.getByText("It is shown once: only its hash is stored here.", { exact: false })).toBeVisible();
    didAs("worker.register", `worker:${name}`);

    // Shown once, never again.
    const card = section(page, name);
    await expect(card).toContainText("offline");
    await expect(card).toContainText("never seen");
    await page.reload();
    await expect(page.getByLabel(`Token for ${name}`, { exact: true })).toHaveCount(0);
    expect(await page.content(), "the token is not on the page any more").not.toContain(token);
    const stored = await prisma.worker.findUniqueOrThrow({ where: { name } });
    expect(JSON.stringify(stored), "and it is not in the database, only its hash").not.toContain(token);

    // The scanner calls in with that token and counts as live.
    scanner = patientWorker({ token });
    scanner.claim = () => scanner.call("POST", "/api/worker/claim", { scannerUserAgent: SCANNER_AGENT });
    const knock = () => scanner.call("GET", "/api/worker/runs/none/control");
    expect((await knock()).status, "an authenticated call about a run that does not exist").toBe(404);
    await page.reload();
    await expect(card).toContainText("live");
    await expect(card.getByText(/given no runs/), "nothing stands between this scanner and a run").toHaveCount(0);

    // Revoked: switched off, every call is refused at once.
    await card.getByRole("button", { name: `Disable ${name}` }).click(SUBMIT);
    await expect(page).toHaveURL(new RegExp(`/admin/workers\\?done=disabled&worker=${name}&n=0$`));
    await expect(page.getByText(`Worker ${name} is switched off: its requests are refused from now on. It held no runs.`)).toBeVisible();
    await expect(card).toContainText("disabled");
    await expect(card).toContainText("Switched off: every request of this worker is refused.");
    const refused = await knock();
    expect([refused.status, refused.body.error]).toEqual([403, "worker_disabled"]);
    const refusedClaim = await scanner.claim();
    expect([refusedClaim.status, refusedClaim.body.error], "a scanner that is switched off cannot even ask for work").toEqual([403, "worker_disabled"]);
    didAs("worker.disable", `worker:${name}`);

    // Back in service for the work ahead.
    await card.getByRole("button", { name: `Enable ${name}` }).click(SUBMIT);
    await expect(page.getByText(`Worker ${name} is switched on again. It counts as live when it calls in.`)).toBeVisible();
    expect((await knock()).status).toBe(404);
    didAs("worker.enable", `worker:${name}`);
    expect(appErrors(errors)).toEqual([]);
  });

  test("7. runs: the customer's run is in the list, and its dossier shows the authorization record, the proof, the scanner's user agent and what happened, and downloads", async ({ page, context }) => {
    // The customer sets a report key and queues a run. The scanner does it and uploads the sealed report.
    await createFastKey(state.userId);
    const runId = await queueRunOverHttp({ email: customer.email, domainId: state.domain.id });
    state.runIds.push(runId);
    state.finishedRun = runId;
    const claim = await claimRun(scanner, runId);
    expect(claim.egress.ip, "the run leaves from the scanner's own address").toBe(state.worker.ip);
    expect((await scanner.heartbeat(runId, { version: "staff-story-scanner-1.0", egressIp: claim.egress.ip })).status).toBe(200);
    const notes = [{ agent: "mapper", tag: "surface", important: false, text: "Mapped the public surface of the site." }];
    expect((await scanner.events(runId, notes.map((payload, index) => ({ seq: claim.nextEventSeq + index, type: "thought", payload })))).status).toBe(200);
    const finding = { title: `Staff story finding ${tag}`, severity: "high", status: "confirmed", endpoint: "/api/invoices/1005" };
    expect((await scanner.progress(runId, { internalCostCents: 120, findings: [finding] })).status).toBe(200);
    const sealed = await sealForKey({ ...claim.reportKey, plaintext: reportHtml({ host: customer.host, marker: randomUUID() }) });
    expect((await scanner.upload(runId, sealed)).status).toBe(200);
    const done = await scanner.complete(runId, { status: "COMPLETE", internalCostCents: 240, coverage: { complete: false }, findings: [finding] });
    // A completed Quick scan with a finding costs its price.
    expect([done.status, done.body.status, done.body.chargedCents]).toEqual([200, "COMPLETE", 24_900]);

    await asStaff(context);
    const errors = trackPageErrors(page);
    await page.goto("/admin/runs");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Queue, workers and stops.");
    await hydrated(page.getByRole("button", { name: "Search" }));
    await page.getByLabel("Run id, host or customer").fill(customer.email);
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page).toHaveURL(/\/admin\/runs\?.*q=/);
    const row = page.locator("tr", { hasText: runId });
    await expect(row).toContainText(customer.email);
    await expect(row).toContainText("COMPLETE");
    await expect(row).toContainText("€249.00");
    await expect(row).toContainText(state.worker.name);
    await expect(row).toContainText(state.worker.ip);
    await row.getByRole("link", { name: customer.host }).click();

    // The dossier.
    await expect(page).toHaveURL(new RegExp(`/admin/runs/${runId}$`));
    await expect(page.getByRole("heading", { level: 1, name: customer.host })).toBeVisible();
    const record = section(page, "Authorization record");
    await expect(record).toContainText(customer.email);
    await expect(record).toContainText("I own the selected domain or I am authorized to act for its owner.");
    await expect(record).toContainText(`${customer.host} and www.${customer.host}`);
    const proof = section(page, "Proof of ownership");
    await expect(proof).toContainText("manual");
    await expect(proof).toContainText("VERIFIED by manual");
    const stored = await prisma.ownershipProof.findFirstOrThrow({ where: { domainId: state.domain.id } });
    await expect(proof, "the proof that the approval in step 4 wrote").toContainText(`${stored.id} (manual, evidence hash ${stored.evidenceHash})`);
    const source = section(page, "Worker and source address");
    await expect(source).toContainText(state.worker.name);
    await expect(source).toContainText(state.worker.ip);
    await expect(source).toContainText(state.worker.cidr);
    await expect(source).toContainText(SCANNER_AGENT);
    await expect(section(page, "Stops and holds")).toContainText("No stop order was given for this run.");
    const report = section(page, "Sealed report");
    await expect(report).toContainText(sealed.sha256);
    await expect(report).toContainText("Ciphertext only. Nobody at our end can open it.");
    // What happened, from the run's own log and from the audit trail.
    const timeline = section(page, "Timeline");
    for (const event of ["claimed", "run.claim", "finished", "run.finish"]) await expect(timeline.getByText(event, { exact: true }).first()).toBeVisible();
    await expect(timeline).toContainText(`worker:${state.worker.name}`);
    // Metadata only: the title of a finding is not staff's to read.
    expect(await page.content()).not.toContain(finding.title);

    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export JSON" }).click()]);
    expect(download.suggestedFilename()).toBe(`run-${runId}-dossier.json`);
    const exported = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
    expect([exported.run.id, exported.authorization.accountEmail, exported.egress.ip, exported.scanner.userAgent, exported.exportedBy]).toEqual([
      runId,
      customer.email,
      state.worker.ip,
      SCANNER_AGENT,
      staff.actor,
    ]);
    expect(JSON.stringify(exported)).not.toContain(finding.title);
    didAs("run.export", `run:${runId}`);
    expect(appErrors(errors)).toEqual([]);
  });

  test("8. abuse desk: a complaint about the scanner's address becomes a ticket, the run is found, linked, stopped and charged as the record says, the customer is put on hold and cannot queue a new run while a run queued before waits, the answer is drafted, the ticket is closed and exported, and the hold is released", async ({ page, context, browser }) => {
    // A second run of the customer is being worked on when the complaint arrives.
    const runId = await queueRunOverHttp({ email: customer.email, domainId: state.domain.id });
    state.runIds.push(runId);
    state.stoppedRun = runId;
    await claimRun(scanner, runId, { keep: [] });
    expect((await scanner.progress(runId, { internalCostCents: 120 })).status).toBe(200);
    const balanceBefore = (await walletOf()).balanceCents;

    await asStaff(context);
    const errors = trackPageErrors(page);

    // 1. Log the notice: traffic from this address at this time.
    const sender = `abuse-${tag}@provider.e2e.test`;
    const notice = `LSW-${tag}`;
    await page.goto("/admin/abuse");
    await page.getByRole("link", { name: "Log a notice" }).first().click();
    await expect(page).toHaveURL(/\/admin\/abuse\/new$/);
    await page.locator('input[name="sender"]').fill(sender);
    await page.locator('input[name="providerNoticeId"]').fill(notice);
    await page.locator('input[name="sourceIp"]').fill(state.worker.ip);
    await page.locator('input[name="occurredAt"]').fill(utcMinute(new Date()));
    await page.locator('textarea[name="rawMessage"]').fill(`We see scan traffic from ${state.worker.ip} to one of our customers.\nPlease respond within 24 hours.`);
    await page.getByRole("button", { name: "Open the ticket" }).click(SUBMIT);
    await expect(page).toHaveURL(/\/admin\/abuse\/[a-z0-9]+\?ok=created$/);
    const ticketPath = new URL(page.url()).pathname;
    const reference = (await page.getByRole("heading", { level: 1 }).textContent()).trim();
    expect(reference).toMatch(/^AB-\d{8}-[2-9A-HJ-NP-Z]{4}$/);
    const ticketId = ticketPath.split("/").pop();
    state.ticket = { id: ticketId, reference, path: ticketPath };
    const on = (action) => didAs(action, `abuse:${reference}`);
    on("abuse.ticket.create");
    await expect(page.locator("[data-deadline-clock]")).toContainText(/Answer due in (23 h 5\d|24 h 0) min/);

    // 2. The address and the time lead to the run that is being worked on.
    const candidate = page.locator(`[data-candidate="${runId}"]`);
    await expect(candidate).toContainText(customer.host);
    await expect(candidate).toContainText(customer.email);
    await expect(candidate).toContainText(`${state.worker.ip} was assigned to this run`);
    await expect(candidate).toContainText("Running");
    await candidate.getByRole("button", { name: "Link this run" }).click(SUBMIT);

    // 3. The authorization and the proof behind it are frozen on the ticket.
    await expect(page).toHaveURL(/ok=linked&step=record#record$/);
    const record = page.locator("#record");
    await expect(record.locator('[data-record-complete="true"]')).toBeVisible();
    await expect(page.getByText("Record complete", { exact: true })).toBeVisible();
    await expect(record).toContainText("Signed authorization");
    await expect(record).toContainText("I own the selected domain or I am authorized to act for its owner.");
    await expect(record).toContainText(SCANNER_AGENT);
    on("abuse.ticket.link_run");
    const linked = await prisma.abuseTicket.findUniqueOrThrow({ where: { id: ticketId } });
    expect([linked.runId, linked.userId, linked.authorizationType, linked.authorization.complete]).toEqual([runId, state.userId, "manual", true]);
    const stored = await prisma.ownershipProof.findFirstOrThrow({ where: { domainId: state.domain.id } });
    expect([linked.authorization.ownership.id, linked.authorization.authorization.accountEmail]).toEqual([stored.id, customer.email]);

    // 4. Acknowledge, well before the deadline.
    await page.getByRole("button", { name: "I sent the acknowledgement" }).click(SUBMIT);
    await expect(page).toHaveURL(/ok=acknowledged&step=respond#respond$/);
    await expect(page.getByText(new RegExp(`^Acknowledged ${STAMP}`)).first()).toBeVisible();
    on("abuse.ticket.acknowledge");
    const acknowledged = await prisma.abuseTicket.findUniqueOrThrow({ where: { id: ticketId } });
    expect(acknowledged.firstResponseAt.getTime(), "the first response is on record before the deadline").toBeLessThan(acknowledged.deadlineAt.getTime());

    // 5. Stop the run. The page says before the click who pays: this run has a valid authorization.
    const contain = page.locator("#contain");
    await expect(contain.locator('[data-charge="metered"]')).toContainText(
      "A valid authorization is on file, so the customer pays for the work done until the stop and the rest of the hold on the balance is released.",
    );
    await contain.locator("summary", { hasText: "Stop this run" }).click();
    const stop = contain.locator("form", { has: page.getByRole("button", { name: "Stop this run" }) });
    await stop.locator('textarea[name="reason"]').fill(`The provider asks us to stop this traffic ${tag}`);
    await stop.locator('input[name="confirm"]').check();
    await stop.getByRole("button", { name: "Stop this run" }).click(SUBMIT);
    await expect(page).toHaveURL(/ok=stop-stop-requested&charge=metered&step=contain#contain$/);
    await expect(contain.locator('[data-notice="ok"] p')).toHaveText(
      "The worker is told to stop. It has ten minutes, then the portal ends the run itself. Its authorization is on file, so the work done until the stop is charged and the rest of the hold is released.",
    );
    await expect(page.getByText(new RegExp(`^Stop ordered ${STAMP}`))).toBeVisible();
    on("abuse.ticket.stop_run");
    didAs("run.kill", `run:${runId}`);

    // The scanner reads the order at its next call and ends the run.
    const control = await scanner.control(runId);
    expect([control.body.cancelRequested, control.body.stop?.kind]).toEqual([true, "kill"]);
    const ended = await scanner.complete(runId, { status: "CANCELLED", internalCostCents: 120 });
    expect([ended.status, ended.body.status, ended.body.chargedCents], "the work done until the stop is charged: €1.20 of cost is €15.00").toEqual([200, "CANCELLED", 1_500]);
    const afterStop = await walletOf();
    expect([afterStop.balanceCents, afterStop.heldCents]).toEqual([balanceBefore - 1_500, 0]);
    await page.goto(ticketPath);
    await expect(page.getByText(new RegExp(`^Run stopped ${STAMP}`))).toBeVisible();
    await expect(contain).toContainText("The run has ended. There is nothing left to stop.");
    await expect(contain.getByRole("button", { name: "Stop this run" })).toHaveCount(0);
    await expect(contain.locator("[data-action-taken]")).toContainText(`stop for run ${runId} (${customer.host}). The worker is told to stop.`);

    // 6. Before the hold, the customer queued another run, and has the form for one more open in a tab.
    const waitingRun = await queueRunOverHttp({ email: customer.email, domainId: state.domain.id });
    state.runIds.push(waitingRun);
    state.waitingRun = waitingRun;
    expect((await runRow(waitingRun)).status).toBe("QUEUED");
    const tab = await customerClient();
    const newRunForm = pickForm(await captureForms(tab, "/assessments/new"), (form) => form.isAction && form.html.includes("data-new-test"));

    // A hold on the customer, from the same ticket.
    await contain.locator("summary", { hasText: "Place a hold" }).click();
    const place = contain.locator("form", { has: page.locator('select[name="scope"]') });
    await place.locator('select[name="scope"]').selectOption("customer");
    await expect(place.locator('select[name="scope"] option:checked')).toHaveText(`Every run of ${customer.email}`);
    await place.locator('textarea[name="reason"]').fill(`Waiting for the answer of the provider ${tag}`);
    await place.locator('input[name="confirm"]').check();
    await place.getByRole("button", { name: "Place hold" }).click(SUBMIT);
    await expect(page).toHaveURL(/ok=hold-placed&step=contain#contain$/);
    await expect(contain.locator('[data-notice="ok"] p')).toHaveText("The hold is placed. Runs under it do not start until it is released.");
    on("abuse.ticket.place_hold");
    const flag = await prisma.abuseFlag.findFirstOrThrow({ where: { ticketId, status: "open" } });
    expect([flag.userId, flag.createdBy]).toEqual([state.userId, staff.actor]);
    state.flagId = flag.id;
    didAs("run.hold.place", `user:${state.userId}`);

    // Contract D8: a customer under a hold cannot queue a new run. The form from the open tab is
    // refused with the sentence the portal shows, no run row is written and no money is held for it.
    const walletBeforeAttempt = await walletOf();
    const runsOf = () => prisma.run.count({ where: { userId: state.userId } });
    const moneyHoldsOf = () => prisma.ledgerEntry.count({ where: { userId: state.userId, kind: "HOLD" } });
    const [runsBeforeAttempt, moneyHoldsBeforeAttempt] = [await runsOf(), await moneyHoldsOf()];
    const attempt = await replayForm(tab, newRunForm, { domainId: state.domain.id, tier: "RECON", consent: true });
    expect(attempt.status, "the attempt is sent back to the form").toBe(303);
    expect(attempt.location).toMatch(/\/assessments\/new\?error=hold(&|$)/);
    expect(await runsOf(), "no run is queued").toBe(runsBeforeAttempt);
    expect(await moneyHoldsOf(), "no money is held").toBe(moneyHoldsBeforeAttempt);
    const walletAfterAttempt = await walletOf();
    expect([walletAfterAttempt.balanceCents, walletAfterAttempt.heldCents], "the wallet is untouched").toEqual([walletBeforeAttempt.balanceCents, walletBeforeAttempt.heldCents]);
    const owner = await customerBrowser(browser);
    await owner.page.goto(attempt.location);
    await expect(owner.page.getByText("This account is being reviewed. You cannot queue a new assessment until the review is closed.").first()).toBeVisible();
    await expect(owner.page.locator("form[data-new-test]"), "the form is not offered while the review is open").toHaveCount(0);

    // The run that was queued before the hold keeps its place and its money hold, and waits. The customer is told, and no worker is handed it.
    await owner.page.goto(`/assessments/${waitingRun}`);
    // Said twice on the run page: under the progress bar and in the queue card.
    await expect(owner.page.getByText("This run is paused for a review by our abuse desk. It keeps its hold and is not charged while it waits.").first()).toBeVisible();
    await expect(owner.page.getByText(/^Position \d+ of \d+$/), "a held run is given no place in the line").toHaveCount(0);
    await owner.context.close();
    const none = await claimExpectingNothing([waitingRun]);
    expect([none.status, none.body.run], "a scanner that asks for work is not given the held run").toEqual([200, null]);
    expect((await runRow(waitingRun)).status).toBe("QUEUED");
    await page.goto(ticketPath);
    await expect(contain.locator(`[data-hold="${flag.id}"]`)).toContainText(`Every run of ${customer.email}`);
    await expect(contain.locator(`[data-hold="${flag.id}"]`)).toContainText("1 run under it right now.");
    await expect(page.getByText("1 open hold", { exact: true })).toBeVisible();
    await page.goto(`/admin/runs?q=${encodeURIComponent(waitingRun)}`);
    await expect(page.locator("tr", { hasText: waitingRun })).toContainText("on hold");
    await page.goto(`/admin/customers/${state.userId}`);
    await expect(page.locator('[data-under-hold="account"]')).toContainText("Every run of this account is on hold");
    await expect(page.locator(`[data-run-held="${waitingRun}"]`)).toBeVisible();
    // The overview knows about the open notice and the open hold, and sends staff to the right pages.
    const overview = await checkOverview(page);
    expect(overview.problems).toEqual([]);
    expect(Object.keys(overview.shown.attention)).toEqual(expect.arrayContaining(["holds"]));
    expect(overview.shown.attention.holds.href).toBe("/admin/abuse/holds");
    const openNotice = overview.shown.attention.tickets ?? overview.shown.attention.overdue;
    expect(openNotice?.href, "the story's open notice is one of the notices the overview counts").toBe("/admin/abuse");
    // The run that waits is among the latest runs, unless eight newer ones pushed it off the list.
    const latest = await prisma.run.findMany({ orderBy: { createdAt: "desc" }, take: 8, select: { id: true } });
    if (latest.some((run) => run.id === waitingRun)) {
      await expect(page.getByRole("row").filter({ hasText: customer.host }).first(), "the story's run is among the latest").toContainText(customer.email);
    }

    // 7. The answer for the provider is drafted from the record: who authorized, how, with which scanner.
    await page.goto(ticketPath);
    const draft = page.locator('[data-draft="authorized"] textarea');
    await expect(draft).toHaveValue(new RegExp(`run id ${runId}`));
    const answer = await draft.inputValue();
    expect(answer).toContain(`We have identified the traffic as part of an authorized security assessment for the owner of ${customer.host}.`);
    expect(answer).toContain(`- Source IP: ${state.worker.ip}, run id ${runId}, scan window `);
    expect(answer).toContain(`, user agent ${SCANNER_AGENT}.`);
    expect(answer).toContain("- Authorization: Signed authorization from the target owner, recorded ");
    expect(answer).toContain(`- Scope: ${customer.host} only (plus www), recon tier, no tests that change data.`);
    expect(answer).toMatch(new RegExp(`- Action: the run was stopped at ${STAMP}\\.`));
    expect(answer).not.toContain("[user agent]");
    await expect(page.locator('[data-draft="acknowledgement"] textarea')).toHaveValue(new RegExp(`Re: abuse notice|We have opened ticket ${reference}`));

    // 8. Close the ticket.
    const close = page.locator("#close");
    await close.locator('select[name="resolution"]').selectOption("authorized");
    await close.locator('input[name="providerConfirmed"]').check();
    await close.locator('textarea[name="note"]').fill("Sent the authorization record and the stop time. The provider confirmed and closed the notice.");
    await close.locator('input[name="confirm"]').check();
    await close.getByRole("button", { name: "Close the ticket" }).click(SUBMIT);
    await expect(page).toHaveURL(/ok=closed$/);
    await expect(page.getByText(new RegExp(`^Closed ${STAMP}`)).first()).toBeVisible();
    await expect(close).toContainText("Authorized assessment");
    on("abuse.ticket.close");

    // 9. The printable record, the ticket as a file, and the log for the provider.
    await page.getByRole("link", { name: "Printable record", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Authorization record");
    for (const fact of [reference, notice, runId, customer.host, customer.email, SCANNER_AGENT, "Signed authorization", "I own the selected domain or I am authorized to act for its owner."]) {
      await expect(page.getByText(fact, { exact: false }).first(), `the record shows ${fact}`).toBeVisible();
    }
    on("abuse.ticket.view_record");
    await page.getByRole("link", { name: new RegExp(`Ticket ${reference}`) }).click();
    const [ticketFile] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "JSON", exact: true }).click()]);
    expect(ticketFile.suggestedFilename()).toBe(`abuse-ticket-${reference}.json`);
    const ticketJson = JSON.parse(fs.readFileSync(await ticketFile.path(), "utf8"));
    expect([ticketJson.reference, ticketJson.log.run_id, ticketJson.log.resolution, ticketJson.authorizationRecord.run.scannerUserAgent]).toEqual([reference, runId, "authorized", SCANNER_AGENT]);
    expect(ticketJson.log.run_stopped_at, "the stop time is in the log for the provider").toBeTruthy();
    on("abuse.ticket.export");
    await page.goto(`/admin/abuse?status=closed&q=${encodeURIComponent(reference)}`);
    await expect(page.locator(`[data-ticket="${reference}"]`)).toBeVisible();
    const [csvFile] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "CSV" }).click()]);
    expect(csvFile.suggestedFilename()).toMatch(/^abuse-log-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/);
    const csv = fs.readFileSync(await csvFile.path(), "utf8");
    expect(csv.split("\r\n").find((line) => line.startsWith(`${reference},`)), "one line for this ticket").toContain(`,${state.worker.ip},`);
    const [logFile] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "JSON" }).click()]);
    const log = JSON.parse(fs.readFileSync(await logFile.path(), "utf8"));
    expect(log.exportedBy).toBe(staff.email);
    expect(log.tickets.find((entry) => entry.ticket_id === reference)?.run_id).toBe(runId);
    didAs("abuse.export", "abuse:log");

    // 10. The provider is satisfied: the hold is released on the holds page, and the run is in the line again.
    await page.goto("/admin/abuse");
    await page.getByRole("link", { name: "Holds", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/abuse\/holds$/);
    const hold = page.locator(`li[data-hold="${flag.id}"]`);
    await expect(hold).toContainText(`Every run of ${customer.email}`);
    await expect(hold).toContainText(`by ${staff.actor}`);
    await expect(hold).toContainText("1 run under it");
    await expect(hold.getByRole("link", { name: `Ticket ${reference}` })).toBeVisible();
    await hold.locator("summary", { hasText: "Release the hold" }).click();
    const release = hold.locator("form", { has: page.locator('input[name="decision"][value="release"]') });
    await release.locator('textarea[name="reason"]').fill("The provider closed the notice and the record is complete");
    await release.locator('input[name="confirm"]').check();
    await release.getByRole("button", { name: "Release", exact: true }).click(SUBMIT);
    await expect(page).toHaveURL(/\/admin\/abuse\/holds\?ok=hold-released&n=1$/);
    await expect(page.getByRole("status")).toContainText("The hold is lifted. 1 run went back in line.");
    await expect(page.locator(`li[data-hold="${flag.id}"]`)).toHaveCount(0);
    on("abuse.ticket.release_hold");
    didAs("run.hold.release", `user:${state.userId}`);
    expect((await runRow(waitingRun)).status).toBe("QUEUED");
    const again = await customerBrowser(browser);
    await again.page.goto(`/assessments/${waitingRun}`);
    await expect(again.page.getByText(/^Position \d+ of \d+$/)).toBeVisible();
    await expect(again.page.getByText("This run is paused for a review by our abuse desk.", { exact: false })).toHaveCount(0);
    // The review is closed, so the new-assessment page no longer turns the customer away.
    await again.page.goto("/assessments/new");
    await expect(again.page.getByRole("heading", { level: 1 })).toHaveText("Which site do we test?");
    await expect(again.page.locator("[data-under-review]")).toHaveCount(0);
    await again.context.close();
    await page.goto(ticketPath);
    for (const step of ["create", "link_run", "acknowledge", "stop_run", "place_hold", "close", "view_record", "export", "release_hold"]) {
      await expect(page.locator(`[data-timeline="abuse.ticket.${step}"]`).first(), `the ticket's timeline has ${step}`).toBeVisible();
    }
    expect(appErrors(errors)).toEqual([]);
  });

  test("9. egress: the scanner's address is quarantined and the scanner is given no run although one is first in line, then the quarantine is lifted", async ({ page, context }) => {
    await asStaff(context);
    const errors = trackPageErrors(page);
    const { ip, name } = state.worker;

    await page.goto("/admin/egress");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Where every scan leaves from.");
    // Each rule of quarantine is a line of its own.
    await expect(page.locator("#quarantine")).toContainText("A worker on a quarantined address is given no new run.");
    await expect(page.locator("#quarantine")).toContainText("A run that is already using the address goes on");
    const form = page.locator("#quarantine");
    await form.locator('input[name="ip"]').fill(ip);
    await form.locator('input[name="ticket"]').fill(state.ticket.reference);
    await form.locator('textarea[name="reason"]').fill(`Listed on a blocklist after the notice ${tag}`);
    await form.locator('input[name="confirm"]').check();
    await form.getByRole("button", { name: "Quarantine", exact: true }).click(SUBMIT);
    await expect(page).toHaveURL(/ok=ip-quarantined/);
    await expect(page.getByRole("status")).toContainText("The address is quarantined: a worker on it is given no new run.");
    const entry = page.locator(`[data-quarantined-ip="${ip}"]`);
    await expect(entry).toContainText(`Listed on a blocklist after the notice ${tag}`);
    await expect(entry).toContainText(staff.actor);
    await expect(entry.getByRole("link", { name: state.ticket.reference })).toBeVisible();
    didAs("egress.ip.quarantine", `ip:${ip}`);

    // A run is first in line, and the scanner on the quarantined address does not get it.
    const refused = await claimExpectingNothing([state.waitingRun]);
    expect([refused.status, refused.body.run, refused.body.reason]).toEqual([200, null, "egress_quarantined"]);
    expect((await runRow(state.waitingRun)).status, "the run stays in the line").toBe("QUEUED");
    await page.goto("/admin/workers");
    await expect(section(page, name)).toContainText("Its source IP is quarantined: this worker is given no runs.");
    const overview = await checkOverview(page);
    expect(overview.problems).toEqual([]);
    expect(overview.shown.attention.egress?.href, "the overview counts the quarantined address").toBe("/admin/egress");

    // Delisted: the address is released, with a reason.
    await page.goto("/admin/egress");
    await entry.getByText("Release this address").click();
    await entry.locator('textarea[name="reason"]').fill("Delisted, checked against the blocklist again");
    await entry.locator('input[name="confirm"]').check();
    await entry.getByRole("button", { name: "Release", exact: true }).click(SUBMIT);
    await expect(page).toHaveURL(/ok=ip-released/);
    await expect(page.getByRole("status")).toContainText("The address is active again.");
    await expect(page.locator(`[data-quarantined-ip="${ip}"]`)).toHaveCount(0);
    didAs("egress.ip.release", `ip:${ip}`);
    await page.goto("/admin/workers");
    await expect(section(page, name).getByText(/given no runs/), "nothing stands between the scanner and a run any more").toHaveCount(0);
    expect(appErrors(errors)).toEqual([]);
  });

  test("4b. later in the story: staff withdraw the verification, and the run that waited in line is cancelled at no charge", async ({ page, context, browser }) => {
    const before = await walletOf();
    expect(before.heldCents, "the waiting run holds the price of its package").toBe(24_900);

    await asStaff(context);
    const errors = trackPageErrors(page);
    await page.goto("/admin/verifications");
    await page.getByLabel("Search domains").fill(customer.host);
    // The search is the first thing on the page; its results show right under it.
    await page.getByRole("search", { name: "Find a domain" }).getByRole("button", { name: "Search" }).click();
    const row = page.getByRole("region", { name: "Domains" }).getByRole("row").filter({ hasText: customer.host });
    await expect(row).toContainText("Signed authorization");
    await row.getByRole("link", { name: "Evidence" }).click();
    const proofRecord = page.getByRole("region", { name: "Proof record" });
    await expect(proofRecord).toContainText(customer.host);

    const since = Date.now();
    const reason = "The signer left the company and the owner withdrew the statement.";
    await proofRecord.locator('textarea[name="reason"]').fill(reason);
    await proofRecord.getByRole("button", { name: "Withdraw" }).click(SUBMIT);
    await expect(page).toHaveURL(new RegExp(`/admin/verifications\\?domain=${state.domain.id}&done=revoked$`));
    await expect(page.locator("[data-flash]")).toContainText("Verification withdrawn. The proof stays on record as revoked.");
    await expect(page.getByTestId("cancelled-runs")).toContainText(state.waitingRun);
    await expect(proofRecord.locator("[data-proof]").first()).toContainText("revoked");
    await expect(proofRecord.locator("[data-proof]").first()).toContainText(`by ${staff.actor}: ${reason}`);
    didAs("domain.revoke", `domain:${state.domain.id}`);

    // The queued run is cancelled at €0 (D6), and the customer is told about both.
    const cancelled = await runRow(state.waitingRun);
    expect([cancelled.status, cancelled.chargedCents]).toEqual(["CANCELLED", 0]);
    const after = await walletOf();
    expect([after.balanceCents, after.heldCents], "the hold is back and nothing was charged").toEqual([before.balanceCents, 0]);
    expect((await prisma.domain.findUniqueOrThrow({ where: { id: state.domain.id } })).status).toBe("REVOKED");
    const withdrawn = await waitForMail({ to: customer.email, subject: `Verification of ${customer.host} was withdrawn`, since });
    expect(withdrawn.text).toContain(reason);
    await waitForMail({ to: customer.email, subject: `Assessment cancelled for ${customer.host}`, since });
    const owner = await customerBrowser(browser);
    await owner.page.goto(`/assessments/${state.waitingRun}`);
    await expect(owner.page.getByText("CANCELLED", { exact: true }).first()).toBeVisible();
    await owner.context.close();
    await assertBooks(state.userId, "after the withdrawal");
    expect(appErrors(errors)).toEqual([]);
  });

  test("10. reports: staff have a new delivery code sent for the finished run, the customer gets it by mail, and staff see neither the code nor the link", async ({ page, context }) => {
    await asStaff(context);
    const errors = trackPageErrors(page);
    await page.goto(`/admin/customers/${state.userId}`);
    const cell = page.locator(`[data-reissue="${state.finishedRun}"]`);
    await expect(cell).toContainText("It goes to the account address only. You never see the code or the link.");
    await expect(page.locator("[data-reissue]"), "only the run with a sealed report has the button").toHaveCount(1);
    const before = await prisma.deliveryCode.findMany({ where: { bundle: { runId: state.finishedRun } } });
    expect(before).toHaveLength(1);

    await cell.locator("summary").click();
    await expect(cell.locator("form")).toContainText(`Mail a new code for ${customer.host} to ${customer.email}. The current code stops working.`);
    await cell.locator('input[name="confirm"]').check();
    const since = Date.now();
    await cell.getByRole("button", { name: "Send", exact: true }).click(SUBMIT);
    await expect(page).toHaveURL(new RegExp(`ok=reissue-(sent|pending)&run=${state.finishedRun}#runs$`));
    const told = page.locator('#runs [data-notice="ok"]');
    await expect(told).toContainText(`A new code for the report of ${customer.host}`);
    await expect(told).toContainText("The old code no longer works.");
    didAs("delivery.reissue.staff", `run:${state.finishedRun}`);

    // The customer has the new code and the link. The old code is dead.
    const mail = await waitForMail({ to: customer.email, subject: `New delivery code for ${customer.host}`, since });
    const delivery = deliveryFromMail(mail);
    expect(delivery.code, "the mail carries a code").toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(delivery.token, "and the link").toBeTruthy();
    state.delivery = delivery;
    const codes = await prisma.deliveryCode.findMany({ where: { bundle: { runId: state.finishedRun } }, orderBy: { createdAt: "asc" } });
    expect(codes).toHaveLength(2);
    expect([Boolean(codes[0].lockedAt), codes[1].lockedAt]).toEqual([true, null]);

    // Staff saw none of it: not on the page, not in the address, not in the audit row.
    const visible = await page.locator("body").innerText();
    expect(visible).not.toMatch(CODE_SHAPE);
    const source = await page.content();
    for (const secret of [delivery.code, delivery.token]) expect(source.includes(secret), "the customer page shows no code and no link").toBe(false);
    expect(source).not.toContain("/delivery/");
    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "delivery.reissue.staff", target: `run:${state.finishedRun}` } });
    expect([row.actor, row.userId]).toEqual([staff.actor, state.userId]);
    for (const secret of [delivery.code, delivery.token]) expect(JSON.stringify(row).includes(secret)).toBe(false);
    await expect(section(page, "Recent activity")).toContainText("delivery.reissue.staff");
    expect(appErrors(errors)).toEqual([]);
  });

  test("11. mail console: the story's mails are listed without their content, a mail that did not leave is retried, and a suppressed address is taken off the list", async ({ page, context }) => {
    // A mail the provider refuses (the fake server answers 500 for this recipient), and a mailbox that bounced.
    const failing = `fail-500-${tag}@e2e.test`;
    const stuck = await queueEmail({ kind: "contract_test", to: failing, subject: `Staff story ${tag}`, title: "A mail that cannot leave", paragraphs: ["The provider is down for this recipient."] });
    expect(stuck.status, "the first attempt failed and the mail waits for another").toBe("pending");
    const bounced = `bounced-${tag}@e2e.test`;
    const left = await queueEmail({ kind: "contract_test", to: bounced, subject: `Staff story bounce ${tag}`, title: "A mail that bounces", paragraphs: ["x"] });
    expect(left.status).toBe("sent");
    const leftRow = await prisma.emailOutbox.findUniqueOrThrow({ where: { id: left.id } });
    const hook = await postResendWebhook(bounceEvent({ emailId: leftRow.providerId, to: bounced }));
    expect(hook.status).toBe(200);
    expect(await prisma.emailSuppression.count({ where: { email: bounced } }), "a hard bounce puts the address on the list").toBe(1);

    await asStaff(context);
    const errors = trackPageErrors(page);
    await page.goto("/admin/email");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("What we mailed, and what did not arrive.");
    // The story's mails to the customer, newest first: what they were, never what was in them.
    for (const subject of [`New delivery code for ${customer.host}`, `Verification of ${customer.host} was withdrawn`]) {
      const sent = page.locator("tr[data-outbox-id]").filter({ hasText: subject }).filter({ hasText: customer.email });
      await expect(sent.first(), `the mail "${subject}" is in the list`).toContainText("Sent");
    }
    const consoleHtml = await page.content();
    for (const secret of [state.delivery.code, state.delivery.token]) expect(consoleHtml.includes(secret), "no delivery code and no delivery link on the mail console").toBe(false);
    expect(consoleHtml).not.toContain("/delivery/");

    // The mail that did not leave: why, and a retry.
    await page.getByRole("navigation", { name: "Filter by state" }).getByRole("link", { name: "Waiting" }).click();
    await expect(page).toHaveURL(/\/admin\/email\?status=waiting$/);
    const waiting = page.locator(`tr[data-outbox-id="${stuck.id}"]`);
    await expect(waiting).toContainText(failing);
    await expect(waiting).toContainText("application_error 500: Simulated provider outage");
    await expect(waiting).toContainText("1 of 5 attempts");
    await waiting.getByRole("button", { name: "Retry" }).click(SUBMIT);
    await expect(page).toHaveURL(/\/admin\/email\?ok=retry-pending$/);
    await expect(page.getByRole("status")).toContainText("The mail was queued again. It did not leave on the first attempt and will be retried.");
    didAs("email.retry", `email:${stuck.id}`);
    const retried = await prisma.auditLog.findFirstOrThrow({ where: { action: "email.retry", target: `email:${stuck.id}` } });
    expect([retried.actor, retried.meta.outcome]).toEqual([staff.actor, "pending"]);
    expect((await prisma.emailOutbox.findUniqueOrThrow({ where: { id: retried.meta.retriedAs } })).toAddress, "the retry is a new attempt for the same recipient").toBe(failing);

    // The mailbox works again: off the suppression list.
    await page.goto("/admin/email");
    // (The address is on the page twice: in the outbox as a bounced mail, and on the suppression list.)
    const suppressed = page.locator("tr", { has: page.locator(`input[name="email"][value="${bounced}"]`) });
    await expect(suppressed).toHaveCount(1);
    await expect(suppressed).toContainText("Bounce");
    await expect(page.locator("tr[data-outbox-id]").filter({ hasText: bounced })).toContainText("Bounced");
    await suppressed.getByRole("button", { name: "Remove" }).click(SUBMIT);
    await expect(page).toHaveURL(/\/admin\/email\?ok=unsuppressed$/);
    await expect(page.getByRole("status")).toContainText("The address is off the suppression list and can get mail again.");
    await expect(page.locator(`input[name="email"][value="${bounced}"]`)).toHaveCount(0);
    expect(await prisma.emailSuppression.count({ where: { email: bounced } })).toBe(0);
    didAs("email.suppression.remove", `mailbox:${bounced}`);
    expect(appErrors(errors)).toEqual([]);
  });

  test("12. audit log: every staff action of this story has a row with its actor and its target, and filters and search find them", async ({ page, context }) => {
    // In the database: one row per action, written by this member of staff during this story.
    const rows = await prisma.auditLog.findMany({ where: { actor: staff.actor, createdAt: { gte: state.startedAt } }, orderBy: { createdAt: "asc" } });
    const missing = audited.filter(([action, target]) => !rows.some((row) => row.action === action && row.target === target));
    expect(missing, "staff actions of this story without an audit row").toEqual([]);
    expect(audited.length, "the story took thirty audited actions").toBe(30);
    // Nothing secret went into the trail: not the scanner's token, not the delivery code, not the delivery link.
    const trail = JSON.stringify(rows);
    for (const secret of [scanner.token, state.delivery.code, state.delivery.token]) expect(trail.includes(secret), "no secret in the audit rows").toBe(false);

    await asStaff(context);
    const errors = trackPageErrors(page);
    const filter = async (fields) => {
      await page.goto("/admin/audit");
      for (const [name, value] of Object.entries(fields)) await page.locator(`input[name="${name}"]`).fill(value);
      await page.getByRole("button", { name: "Filter" }).click();
      await expect(page).toHaveURL(/\/admin\/audit\?/);
    };
    const shown = () => page.locator("tbody tr");

    // By actor: everything this member of staff ever did, and nobody else's rows.
    const everything = await prisma.auditLog.count({ where: { actor: staff.actor } });
    await filter({ actor: staff.actor });
    await expect(page.getByRole("navigation", { name: "Pages" })).toContainText(`of ${everything} rows`);
    for (const text of await shown().locator("td:nth-child(2)").allInnerTexts()) expect(text.trim()).toBe(staff.actor);

    // By target: the whole abuse ticket, oldest step last.
    await filter({ target: `abuse:${state.ticket.reference}` });
    const ticketActions = audited.filter(([, target]) => target === `abuse:${state.ticket.reference}`).map(([action]) => action);
    await expect(shown()).toHaveCount(await prisma.auditLog.count({ where: { target: `abuse:${state.ticket.reference}` } }));
    for (const action of ticketActions) await expect(shown().filter({ hasText: action }).first(), `the audit page lists ${action}`).toBeVisible();
    await expect(shown().last()).toContainText("abuse.ticket.create");
    await expect(shown().last()).toContainText(staff.actor);
    await expect(shown().last().getByRole("link", { name: "Open" })).toHaveAttribute("href", new RegExp(`/admin/abuse\\?q=${state.ticket.reference}`));

    // By actor, action and target together: what was done to the scanner.
    await filter({ actor: staff.email, action: "worker.", target: `worker:${state.worker.name}` });
    await expect(shown()).toHaveCount(3);
    for (const action of ["worker.register", "worker.disable", "worker.enable"]) await expect(shown().filter({ hasText: action })).toHaveCount(1);

    // Search on part of a target, within the days of this story, finds the stopped run with the ticket it was stopped for.
    const day = (date) => date.toISOString().slice(0, 10);
    await filter({ target: state.stoppedRun.slice(-12), from: day(state.startedAt), to: day(new Date()) });
    const killed = shown().filter({ hasText: "run.kill" });
    await expect(killed).toHaveCount(1);
    await expect(killed).toContainText(staff.actor);
    await expect(killed).toContainText(`run:${state.stoppedRun}`);
    await expect(killed).toContainText("ticketId");
    await expect(killed).toContainText(state.ticket.id);
    // The same search for a day in the future finds nothing.
    const tomorrow = day(new Date(Date.now() + 24 * 60 * MINUTE));
    await filter({ actor: staff.email, from: tomorrow, to: tomorrow });
    await expect(page.getByText("No rows match these filters")).toBeVisible();
    await expect(shown()).toHaveCount(0);

    // A row leads on: its target is a filter itself, and shows everything that happened to that run.
    await filter({ actor: staff.email, action: "delivery.reissue.staff" });
    const reissued = shown().filter({ hasText: state.finishedRun });
    await expect(reissued).toHaveCount(1);
    await reissued.getByRole("link", { name: `run:${state.finishedRun}` }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/audit\\?target=run%3A${state.finishedRun}$`));
    await expect(shown().filter({ hasText: "run.export" }).filter({ hasText: staff.actor })).toHaveCount(1);
    await expect(shown().filter({ hasText: "run.claim" }).filter({ hasText: `worker:${state.worker.name}` })).toHaveCount(1);
    expect(appErrors(errors)).toEqual([]);
  });
});
