// The customer journey from A to Z, as one real customer in a real browser:
// sign-up by magic link, a top-up through Checkout, a domain verified through its
// role mailbox, the report key and its recovery kit, a Quick scan paid at Checkout
// and queued, a worker that does the run (played by this test through the real
// worker API), the sealed report opened signed in and on another device, the rules
// of the delivery code, the money afterwards, a second test that starts from the
// balance and ends clean, and the unhappy paths a customer can hit on the way.
//
// Mail is read from the fake Resend server, payments go through the fake Stripe
// server. Nothing about this customer is arranged in the database except the
// passing of time (a delivery code that expires, an ownership proof that lapses).
// The one other customer in this file, the stranger of step 10b, comes from a factory.
//
// The steps run in one serial chain with one customer: a failure shows exactly
// where the journey breaks and the steps after it are skipped. The numbers in the
// titles are the steps of the journey.

import { createHash, createPublicKey, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect as baseExpect, test } from "@playwright/test";
import { signIn, trackPageErrors } from "../support/browser.mjs";
import { sealForKey } from "../support/crypto.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { createCustomer, uniqueEmail, uniqueHost } from "../support/factories.mjs";
import {
  abandonRun,
  appErrors,
  chooseTest,
  deliveryFromMail,
  domainChip,
  domainFlash,
  domainPanel,
  escapeRegExp,
  fillDeliveryForm,
  finalReportCard,
  gettingStarted,
  hydrated,
  impossibleCode,
  ledgerOfRun,
  ledgerRows,
  nextButton,
  patientWorker,
  queueAssessment,
  openReportDownloads,
  reportFrame,
  reportHtml,
  requestNewDeliveryCode,
  requirementCard,
  runIdFromUrl,
  runStatusBadge,
  sessionCookies,
  statCard,
  stepHeading,
  submitDeliveryForm,
  swarmPanel,
  visitFromAnotherAddress,
  walletFigures,
  watchUnlocks,
} from "../support/journey.mjs";
import { inbox, waitForMail } from "../support/mail.mjs";
import { ownNetworkAddress, signInLinkFrom } from "../support/mail-area.mjs";
import { assertBooks, payFakeCheckout } from "../support/money.mjs";
import { claimRun, drainQueue } from "../support/runs.mjs";
import { kitFile, tablesHolding } from "../support/sealed.mjs";
import { codeFromMail, otherCode } from "../support/verify.mjs";

const worker = patientWorker();
const cleanup = { runIds: [] };

test.afterAll(async () => {
  for (const runId of cleanup.runIds) await abandonRun(runId, worker).catch(() => undefined);
  await disconnect();
});

// The stack is one dev server that other suites use at the same time, and it compiles a route on its first
// use: an answer that normally takes 200 ms can take 15 seconds. Every wait in this file is patient. A wait
// that is met returns at once, so patience costs nothing while things work.
const expect = baseExpect.configure({ timeout: 45_000 });
const SUBMIT = { timeout: 60_000 };
const mailFor = (options) => waitForMail({ timeoutMs: 60_000, ...options });
const DAY = 24 * 60 * 60 * 1000;
const ROLE_MAILBOXES = ["admin", "administrator", "hostmaster", "postmaster", "webmaster", "security", "abuse"];
const CODE_SHAPE = /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/;
const NOT_AVAILABLE = "This delivery link is not available.";

const ledgerCard = (page) => page.getByRole("heading", { name: "Ledger", exact: true }).locator("xpath=../..");
const lotsCard = (page) => page.getByRole("heading", { name: "Credit lots" }).locator("xpath=../..");
const paymentsCard = (page) => page.getByRole("heading", { name: "Payment history" }).locator("xpath=..");
const findingsCard = (page) => page.getByRole("heading", { name: "Live findings" }).locator("xpath=../../..");
const briefingsCard = (page) => page.getByRole("heading", { name: "Progress updates", exact: true }).locator("xpath=../..");
const signedInAs = (page) => page.evaluate(async () => (await (await fetch("/api/auth/session")).json())?.user?.email ?? null);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

test.describe("customer journey", () => {
  test.describe.configure({ mode: "serial", timeout: 300_000 });

  const customer = {
    email: uniqueEmail("journey"),
    host: uniqueHost("journey"),
    passphrase: `journey passphrase ${randomUUID()}`,
  };
  const mailbox = `security@${customer.host}`;
  // What only the sealed report may ever show: the worker sends it with every finding.
  const evidence = `JOURNEY-EVIDENCE-${randomUUID()}`;
  const withEvidence = (finding) => ({
    ...finding,
    evidence: `${evidence}: GET ${finding.endpoint} answered 200 with data of another account`,
    request: `GET ${finding.endpoint} HTTP/1.1 (${evidence})`,
    response: { status: 200, body: evidence },
  });
  const findings = [
    { title: "Password reset reveals which accounts exist", severity: "medium", status: "confirmed", endpoint: "/api/reset" },
    { title: "Invoice of another account is readable", severity: "high", status: "confirmed", endpoint: "/api/invoices/1005" },
    { title: "Missing security headers", severity: "low", status: "confirmed", endpoint: "/" },
  ];
  const thoughts = [
    { agent: "mapper", tag: "surface", important: false, text: "Mapped the public surface: login, password reset and the invoice routes." },
    { agent: "authz", tag: "access", important: false, text: "The reset form answers differently for a known email. Checking what the session validates." },
    { agent: "chain", tag: "warning", important: true, text: "Predictable invoice ids plus a missing owner check compose into a real chain." },
  ];
  /** Filled as the journey goes: cookies, userId, keyId, kit, runId, claim, marker, sealed, completedAt, delivery. */
  const state = {};

  /** The session of the journey's customer, as the magic link started it in step 1. */
  async function asCustomer(context) {
    await context.addCookies(state.cookies);
  }

  /** The newest delivery code row of the journey's first report. */
  async function latestCode() {
    return prisma.deliveryCode.findFirstOrThrow({ where: { bundle: { runId: state.runId } }, orderBy: { createdAt: "desc" } });
  }

  test("1. sign up: the magic link from the mail opens the portal, and the first sign-in creates the account", async ({ page, context }) => {
    const errors = trackPageErrors(page);
    // Sign-in requests are limited per network address. Give this customer an address of their own, as a proxy would.
    await ownNetworkAddress(context);

    await page.goto("/dashboard");
    await expect(page, "a signed-out visitor is sent to the login page").toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { level: 2, name: "Sign in" })).toBeVisible();

    const since = Date.now();
    await page.getByLabel("Work email").fill(customer.email);
    await page.getByRole("button", { name: "Send magic link" }).click(SUBMIT);
    await expect(page).toHaveURL(/\/login\?sent=1$/);
    await expect(page.getByRole("status")).toContainText("Sign-in link on its way");

    const message = await mailFor({ to: customer.email, since });
    expect(message.subject).toBe("Your sign-in link for hackmywebsite.ai");
    const link = signInLinkFrom(message);
    expect(link, "the mail carries a link to the confirmation page").toMatch(new RegExp(`^${escapeRegExp(TEST.appUrl)}/login/confirm\\?`));

    // The link opens a confirmation page. Nothing happens until the customer presses the button there.
    await page.goto(link);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Confirm sign-in");
    await expect(page.getByText("You are about to sign in as")).toBeVisible();
    await expect(page.getByText(customer.email, { exact: true })).toBeVisible();
    expect(await signedInAs(page), "opening the link does not start a session").toBeNull();
    expect(await prisma.user.findUnique({ where: { email: customer.email } }), "and there is no account yet").toBeNull();

    await page.getByRole("button", { name: "Sign in" }).click(SUBMIT);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Welcome back.");
    expect(await signedInAs(page)).toBe(customer.email);

    const user = await prisma.user.findUnique({ where: { email: customer.email }, include: { wallet: true } });
    expect(user, "the first sign-in created the account").toBeTruthy();
    expect(user.role).toBe("USER");
    expect(user.emailVerified, "the address counts as verified").toBeTruthy();
    expect(user.wallet?.balanceCents, "with an empty wallet").toBe(0);
    state.userId = user.id;
    state.cookies = await sessionCookies(context);
    expect(state.cookies.some((cookie) => cookie.name.includes("session-token")), "the browser holds a session cookie").toBe(true);
    expect(errors).toEqual([]);
  });

  test("2. dashboard: the checklist starts empty, and a test cannot start before the domain and the passphrase are there", async ({ page, context }) => {
    await asCustomer(context);
    const errors = trackPageErrors(page);
    await page.goto("/dashboard");

    // No balance is needed before the first test: a test is paid for when it starts.
    const checklist = gettingStarted(page);
    await expect(checklist.progress).toHaveText("0 of 3 done");
    await expect(checklist.section.getByRole("listitem")).toHaveCount(3);
    await expect(checklist.stepLabel(1)).toHaveText("Step 1 · next");
    for (const number of [2, 3]) await expect(checklist.stepLabel(number)).toHaveText(`Step ${number}`);
    await expect(checklist.step(1)).toContainText("Verify a domain");
    await expect(checklist.step(2)).toContainText("Set your report passphrase");
    await expect(checklist.step(3)).toContainText("Start an assessment");

    await expect(statCard(page, "Available balance")).toContainText("€0.00");
    await expect(statCard(page, "Available balance")).toContainText("No active hold");
    await expect(statCard(page, "Verified domains")).toContainText(/^Verified domains\D*0\D/);
    await expect(statCard(page, "Completed runs")).toContainText(/^Completed runs\D*0\D/);
    await expect(statCard(page, "Active assessments")).toContainText(/^Active assessments\D*0\D/);
    await expect(page.getByText("No assessments yet")).toBeVisible();
    await expect(page.getByText("Nothing yet.", { exact: true })).toBeVisible();

    // The form for a new assessment names what is missing instead of offering a button. A balance is not
    // one of those things: a package the balance does not cover is paid at checkout.
    await page.goto("/assessments/new");
    await expect(page.getByText("Two things are needed before a test can start.", { exact: false })).toBeVisible();
    await expect(page.locator("button[data-start]")).toHaveCount(0);
    await expect(requirementCard(page, "Balance")).toHaveCount(0);
    await expect(requirementCard(page, "Verified domain")).toContainText("needed");
    await expect(requirementCard(page, "Verified domain").getByRole("link", { name: "Verify a domain" })).toHaveAttribute("href", "/domains");
    await expect(requirementCard(page, "Report passphrase")).toContainText("needed");
    await expect(requirementCard(page, "Report passphrase").getByRole("link", { name: "Set a passphrase" })).toHaveAttribute("href", "/report-key");

    await page.goto("/dashboard");
    await expect(checklist.callToAction, "exactly one step is the next one").toHaveCount(1);
    await expect(checklist.step(1).getByRole("link", { name: "Do this now" })).toHaveAttribute("href", "/domains");
    await checklist.callToAction.click();
    await expect(page).toHaveURL(/\/domains$/);
    await expect(stepHeading(page), "without a domain the page opens with the first step").toHaveText("What is your domain?");
    expect(errors).toEqual([]);
  });

  test("3. wallet: a €50 top-up through Checkout arrives as balance, credit lot, ledger row and mail", async ({ page, context }) => {
    await asCustomer(context);
    const errors = trackPageErrors(page);
    await page.goto("/wallet");
    await expect(page.getByText("Secure checkout by Stripe.")).toBeVisible();
    expect(await walletFigures(page)).toEqual({ availableCents: 0, balanceCents: 0, heldCents: 0 });
    await expect(page.getByText("No transactions yet.")).toBeVisible();

    const since = Date.now();
    await page.getByRole("button", { name: "Add €50.00", exact: true }).click(SUBMIT);
    await page.waitForURL(/\/pay\/cs_test_/);
    await expect(page.getByTestId("amount")).toHaveText("€50.00");
    await expect(page.getByTestId("email")).toHaveText(customer.email);
    expect((await prisma.wallet.findUnique({ where: { userId: state.userId } })).balanceCents, "nothing is credited while the customer is on the payment page").toBe(0);

    await payFakeCheckout(page);
    await expect(page).toHaveURL(/\/wallet\?topup=success&payment=[a-z0-9]+$/);
    await expect(page.getByRole("status")).toContainText("Balance added. You can start an assessment now.");
    expect(await walletFigures(page)).toEqual({ availableCents: 5000, balanceCents: 5000, heldCents: 0 });
    expect(await ledgerRows(page)).toEqual([{ kind: "TOPUP", cents: 5000 }]);
    await expect(ledgerCard(page)).toContainText("1 entry, newest first");
    await expect(ledgerCard(page)).toContainText("Top-up");
    await expect(ledgerCard(page)).toContainText("available after €50.00");
    await expect(lotsCard(page)).toContainText("€50.00 left");
    await expect(lotsCard(page)).toContainText("from €50.00 · Card payment");
    await expect(lotsCard(page)).toContainText(/expires \d{2}\/\d{2}\/\d{4}/);
    await expect(paymentsCard(page)).toContainText("€50.00");
    await expect(paymentsCard(page)).toContainText("Paid");
    await expect(paymentsCard(page).getByRole("link", { name: "Receipt" })).toHaveAttribute("href", /\/receipts\/cs_test_/);
    await expect(page.getByRole("link", { name: "€50.00", exact: true }), "the balance in the top bar").toBeVisible();

    const mail = await mailFor({ to: customer.email, subject: "Balance added", since });
    expect(mail.text).toContain("€50.00 was added to your balance.");
    await assertBooks(state.userId, "after the top-up");

    // A top-up is not a step of the checklist: the domain is still the next one.
    await page.goto("/dashboard");
    const checklist = gettingStarted(page);
    await expect(checklist.progress).toHaveText("0 of 3 done");
    await expect(checklist.stepLabel(1)).toHaveText("Step 1 · next");
    await expect(checklist.callToAction).toHaveAttribute("href", "/domains");
    await expect(page.getByText("Balance added", { exact: true }), "the top-up notification").toBeVisible();

    // Money alone is not enough: no domain of this account is verified yet.
    await page.goto("/assessments/new");
    await expect(requirementCard(page, "Verified domain")).toContainText("needed");
    await expect(page.locator("button[data-start]")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("4. domains: the code goes to the role mailbox only, a wrong code is refused and the right one verifies the domain", async ({ page, context }) => {
    await asCustomer(context);
    const errors = trackPageErrors(page);
    const addresses = [];
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) addresses.push(frame.url());
    });

    // Step 1: which domain. Step 2: how to prove it.
    await page.goto("/domains");
    await expect(stepHeading(page)).toHaveText("What is your domain?");
    await page.getByLabel("Domain or URL").fill(customer.host);
    await nextButton(page).click(SUBMIT);
    await expect(stepHeading(page)).toHaveText("How do you prove it is yours?");
    const panel = domainPanel(page, customer.host);
    await expect(panel).toBeVisible();
    await expect(domainChip(panel, "pending")).toHaveText("Not verified");

    // Step 3: which mailbox. The seven role mailboxes are the only answers.
    await panel.getByRole("link", { name: "Role mailbox" }).click();
    await expect(stepHeading(page)).toHaveText("Where do we mail the code?");
    const security = page.getByRole("radio", { name: "security@" });
    await expect(security).toBeChecked();
    await expect(security).toHaveValue(mailbox);
    await expect(panel, "the mail will name the account that asked").toContainText(customer.email);
    await expect(page.getByRole("radio")).toHaveCount(ROLE_MAILBOXES.length);
    for (const name of ROLE_MAILBOXES) await expect(page.getByRole("radio", { name: `${name}@`, exact: true })).toBeVisible();

    // A mailbox outside the seven role names gets no code, also when the form is tampered with.
    const started = Date.now();
    await security.evaluate((radio, address) => {
      radio.value = address;
    }, `ceo@${customer.host}`);
    await page.getByRole("button", { name: "Send code" }).click(SUBMIT);
    await expect(domainFlash(page)).toContainText("The code can only go to a role mailbox: admin, administrator, hostmaster, postmaster, webmaster, security or abuse.");

    const since = Date.now();
    await page.reload();
    await expect(security).toHaveValue(mailbox);
    await page.getByRole("button", { name: "Send code" }).click(SUBMIT);
    await expect(stepHeading(page)).toHaveText("Enter the code");
    const message = await mailFor({ to: mailbox, since });
    const code = codeFromMail(message);
    expect(message.to, "one recipient: the role mailbox").toEqual([mailbox]);
    expect(message.text, "the mail names the account").toContain(customer.email);
    expect(message.text).toContain(customer.host);
    await expect(page.locator("body"), "the code is not on the page").not.toContainText(code);
    await expect(panel).toContainText(`A code went to ${mailbox}`);
    expect(await inbox({ to: `ceo@${customer.host}` }), "nothing was mailed to the refused mailbox").toEqual([]);
    const toCustomer = await inbox({ to: customer.email, since: started });
    expect(toCustomer.filter((mail) => `${mail.text}${mail.html}`.includes(code)), "and the customer's own inbox does not get the code").toEqual([]);

    await page.getByLabel("Code from the mail").fill(otherCode(code));
    await page.getByRole("button", { name: "Verify", exact: true }).click(SUBMIT);
    await expect(domainFlash(page)).toContainText("That code is not correct");
    await expect(panel).toContainText("1 of 5 tries used");
    expect((await prisma.domain.findFirstOrThrow({ where: { userId: state.userId, hostname: customer.host } })).status).toBe("PENDING");

    await page.getByLabel("Code from the mail").fill(code);
    await page.getByRole("button", { name: "Verify", exact: true }).click(SUBMIT);
    await expect(stepHeading(page)).toHaveText(customer.host);
    await expect(domainChip(panel, "verified")).toHaveText("Verified");
    await expect(panel.getByRole("link", { name: "Set a passphrase" }), "the next thing to do").toHaveAttribute("href", "/report-key");
    await panel.getByText("Proof on record").click();
    await expect(panel.getByText(`The code we mailed to ${mailbox} was entered.`)).toBeVisible();
    for (const address of addresses) {
      expect(address, "no code in any address of this step").not.toContain(code);
      expect(address, "and no token either").not.toMatch(/[?&](token|code)=/);
    }

    const domain = await prisma.domain.findFirstOrThrow({ where: { userId: state.userId, hostname: customer.host } });
    expect({ status: domain.status, method: domain.verifiedMethod }).toEqual({ status: "VERIFIED", method: "email" });
    const days = Math.round((domain.expiresAt.getTime() - Date.now()) / DAY);
    expect(days, "a verification lasts 90 days").toBe(90);
    expect(await prisma.ownershipProof.count({ where: { domainId: domain.id, method: "email", revokedAt: null } }), "one proof on record").toBe(1);
    state.domainId = domain.id;

    await page.goto("/dashboard");
    await expect(gettingStarted(page).progress).toHaveText("1 of 3 done");
    await expect(gettingStarted(page).callToAction).toHaveAttribute("href", "/report-key");
    expect(errors).toEqual([]);
  });

  test("5. report key: without one the form sends the customer to the key page, where the key is made and the recovery kit saved", async ({ page, context }) => {
    await asCustomer(context);
    const errors = trackPageErrors(page);

    // The domain is there. The only thing left is the passphrase, and the form says where to set it.
    await page.goto("/assessments/new");
    await expect(requirementCard(page, "Verified domain")).toContainText("ready");
    await expect(requirementCard(page, "Report passphrase")).toContainText("needed");
    await expect(page.locator("button[data-start]")).toHaveCount(0);
    await requirementCard(page, "Report passphrase").getByRole("link", { name: "Set a passphrase" }).click();
    await expect(page).toHaveURL(/\/report-key$/);

    // Step 1: a passphrase.
    await expect(stepHeading(page)).toHaveText("Create your report passphrase");
    await hydrated(nextButton(page));
    await page.getByLabel("Passphrase", { exact: true }).fill("too short");
    await nextButton(page).click();
    await expect(page.locator('p[role="alert"]')).toHaveText("Use at least 12 characters. A longer phrase is better.");
    await page.getByLabel("Passphrase", { exact: true }).fill(customer.passphrase);
    await nextButton(page).click();

    // Step 2: the same one again, and the key is made.
    await expect(stepHeading(page)).toHaveText("Repeat passphrase");
    await page.getByLabel("Repeat passphrase").fill(customer.passphrase);
    const saving = page.waitForRequest((request) => request.url().endsWith("/api/report-key") && request.method() === "POST");
    await page.getByRole("button", { name: "Create report key" }).click();
    const saved = await saving;
    expect(saved.postData(), "the passphrase never leaves the browser").not.toContain(customer.passphrase);
    expect(saved.postDataJSON().kdfIters).toBe(600_000);

    // Step 3: the recovery kit.
    await expect(stepHeading(page)).toHaveText("Save your recovery kit", { timeout: 60_000 });
    const key = await prisma.userKey.findFirstOrThrow({ where: { userId: state.userId, revokedAt: null } });
    const modulus = createPublicKey({ key: Buffer.from(key.publicKeySpki, "base64"), format: "der", type: "spki" }).asymmetricKeyDetails.modulusLength;
    expect(modulus, "a new key is RSA 3072").toBe(3072);
    state.keyId = key.keyId;

    // The recovery kit: the customer keeps it, to open a report on a device that is not signed in.
    const kitButton = page.getByRole("button", { name: "Download recovery kit" });
    await hydrated(kitButton);
    const [download] = await Promise.all([page.waitForEvent("download"), kitButton.click()]);
    expect(download.suggestedFilename()).toBe(`hackmywebsite-report-key-${key.keyId}.json`);
    const kitText = fs.readFileSync(await download.path(), "utf8");
    expect(JSON.parse(kitText)).toMatchObject({
      format: "hackmywebsite-ai-report-key",
      version: 1,
      keyId: key.keyId,
      kdf: { name: "PBKDF2", hash: "SHA-256", iterations: 600_000 },
    });
    expect(kitText, "the kit does not contain the passphrase").not.toContain(customer.passphrase);
    state.kit = { name: download.suggestedFilename(), mimeType: "application/json", buffer: Buffer.from(kitText) };
    // The same locked key the portal stores (the kit made right after creation carries the browser's own timestamp).
    const { createdAt: madeAt, ...fromPage } = JSON.parse(kitText);
    const { createdAt: storedAt, ...fromRow } = JSON.parse(kitFile(key).buffer.toString());
    expect(fromPage, "the kit from the page is the kit of the stored key").toEqual(fromRow);
    expect(Math.abs(new Date(madeAt).getTime() - new Date(storedAt).getTime())).toBeLessThan(60_000);

    await expect(stepHeading(page)).toHaveText("Report key is ready");
    await expect(page.getByText(`key id ${key.keyId}`)).toBeVisible();
    await expect(page.getByText("0 reports sealed to it", { exact: false })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Report key is ready" })).toBeVisible();
    await page.goto("/dashboard");
    await expect(gettingStarted(page).progress).toHaveText("2 of 3 done");
    await expect(gettingStarted(page).callToAction).toHaveAttribute("href", "/assessments/new");
    expect(errors).toEqual([]);
  });

  test("6. new test: a Quick scan is paid at checkout, needs the consent box, is queued once the payment is in, holds its price and shows position and estimate", async ({ page, context }) => {
    // An empty line and a scanner that is polling: that is what makes an estimate possible.
    await drainQueue();
    expect((await worker.claim()).body.run).toBeNull();

    await asCustomer(context);
    const errors = trackPageErrors(page);
    // Step 1: the site. The only verified one is chosen already.
    await page.goto("/assessments/new");
    await expect(stepHeading(page)).toHaveText("Which site do we test?");
    await expect(page.getByRole("radio", { name: new RegExp(escapeRegExp(customer.host)) })).toBeChecked();
    await hydrated(nextButton(page));
    await nextButton(page).click();

    // Step 2: the package.
    await expect(stepHeading(page)).toHaveText("Which package?");
    await page.locator('label[data-package="RECON"]').click();
    await expect(page.locator('input[name="tier"][value="RECON"]')).toBeChecked();
    await nextButton(page).click();

    // Step 3: the price and the authorization, on one screen, before anything is paid. One button per package, and only
    // the one of the chosen package shows. The €50 balance does not cover a Quick scan, so its button pays at checkout.
    await expect(stepHeading(page)).toHaveText("Agree and start");
    const submit = page.locator('button[data-start="RECON"]');
    const consent = page.locator('input[name="consent"]');
    const summary = page.locator("[data-summary]");
    await expect(summary).toContainText(customer.host);
    await expect(summary).toContainText("Quick scan");
    await expect(summary.getByText("€249", { exact: true }).filter({ visible: true })).toHaveCount(1);
    await expect(page.getByText("Your balance: €50.00 available")).toBeVisible();
    await expect(submit).toHaveText(/Pay €249 and start/);
    await expect(page.getByText("I own the selected domain or I am authorized to act for its owner.", { exact: false })).toBeVisible();
    await expect(page.getByRole("checkbox"), "a Quick scan has one consent box").toHaveCount(1);
    await expect(consent, "the customer ticks it").not.toBeChecked();

    // Without the box nothing is sent.
    await submit.click();
    expect(await consent.evaluate((element) => element.validity.valueMissing), "the authorization box is required").toBe(true);
    await expect(stepHeading(page)).toHaveText("Agree and start");
    expect(new URL(page.url()).pathname).toBe("/assessments/new");
    expect(await prisma.run.count({ where: { userId: state.userId } })).toBe(0);

    // With the box: Checkout for exactly the price, with the test named on the line.
    await consent.check();
    const since = Date.now();
    await submit.click(SUBMIT);
    await page.waitForURL(/\/pay\/cs_test_/);
    await expect(page.getByTestId("amount")).toHaveText("€249.00");
    await expect(page.getByTestId("product")).toHaveText(`Quick scan of ${customer.host}`);
    await expect(page.getByTestId("email")).toHaveText(customer.email);
    expect(await prisma.run.count({ where: { userId: state.userId } }), "nothing is queued while the customer is on the payment page").toBe(0);

    // Paid: the payment queues the run, once, and the return page takes the customer to it.
    await payFakeCheckout(page);
    await page.waitForURL(/\/assessments\/(?!new$)[a-z0-9]+$/);
    state.runId = runIdFromUrl(page.url());
    cleanup.runIds.push(state.runId);

    await expect(page.getByRole("heading", { level: 1 })).toHaveText(customer.host);
    await expect(runStatusBadge(page)).toHaveText("QUEUED");
    await expect(page.getByText("Waiting for a worker. You will get a notification when it starts.")).toBeVisible();
    await expect(statCard(page, "Package")).toContainText("Quick scan");
    await expect(statCard(page, "Price")).toContainText("€249.00");
    await expect(statCard(page, "Price")).toContainText("held while the run is open");
    await expect(statCard(page, "Budget used")).toContainText("€0.00");
    await expect(statCard(page, "Budget used")).toContainText("nothing yet");
    await expect(statCard(page, "Progress updates")).toContainText("0 / 1");
    await expect(statCard(page, "Progress updates")).toContainText("50%");
    await expect(page.getByText("Position 1 of 1")).toBeVisible();
    await expect(page.getByText("Estimated start: as soon as the worker picks it up, usually within a minute.")).toBeVisible();
    await expect(page.getByText(/Authorized by you on \d\d\/\d\d\/\d{4}\. We keep this record with the run\./)).toBeVisible();
    // A run that is still open has no report yet: the card says it will be sealed after the run.
    await expect(finalReportCard(page)).toHaveAttribute("data-final-report-card", "open");

    const run = await prisma.run.findUniqueOrThrow({ where: { id: state.runId } });
    expect({ status: run.status, tier: run.tier, mode: run.mode, budget: run.customerBudgetCents, host: run.host }).toEqual({
      status: "QUEUED",
      tier: "RECON",
      mode: "RECON",
      budget: 24_900,
      host: customer.host,
    });
    const order = await prisma.testOrder.findFirstOrThrow({ where: { userId: state.userId } });
    expect([order.status, order.runId, order.tier, order.priceCents], "the paid order points at its one run").toEqual(["queued", state.runId, "RECON", 24_900]);
    const record = await prisma.runAuthorization.findUniqueOrThrow({ where: { runId: state.runId } });
    expect([record.accountEmail, record.hostname, record.tier, record.aggressive]).toEqual([customer.email, customer.host, "RECON", false]);
    expect(record.statement).toContain("I own the selected domain or I am authorized to act for its owner.");

    const queued = await mailFor({ to: customer.email, subject: "Assessment queued", since });
    expect(queued.text).toContain(`Your payment of €249.00 is in. ${customer.host} is in the queue. Position 1 of 1 in the queue.`);
    expect(queued.text).toContain("Estimated start: as soon as the worker picks it up, usually within a minute.");

    await page.goto("/wallet");
    expect(await walletFigures(page), "the payment is on the balance and the price is held").toEqual({ availableCents: 5_000, balanceCents: 29_900, heldCents: 24_900 });
    expect(await ledgerOfRun(page, state.runId)).toEqual([["HOLD", "Price held for a run", -24_900, 5_000]]);
    await expect(ledgerCard(page)).toContainText(`run for ${customer.host}`);
    await expect(ledgerCard(page)).toContainText(`Payment for Quick scan of ${customer.host}`);
    await expect(paymentsCard(page).locator(`[data-payment-for="Quick scan of ${customer.host}"]`)).toContainText("€249.00");
    await expect(lotsCard(page)).toContainText("from €249.00 · Card payment");
    await assertBooks(state.userId, "while the price is held");

    await page.goto("/assessments");
    await expect(page.getByText("position 1 of 1 · next to start")).toBeVisible();
    await page.goto("/notifications");
    await expect(page.getByText("Assessment queued", { exact: true })).toBeVisible();

    // The checklist is complete.
    await page.goto("/dashboard");
    await expect(gettingStarted(page).progress).toHaveText("3 of 3 done");
    await expect(gettingStarted(page).callToAction).toHaveCount(0);
    await expect(statCard(page, "Available balance")).toContainText("€50.00");
    await expect(statCard(page, "Available balance")).toContainText("€249.00 held");
    await expect(statCard(page, "Active assessments")).toContainText(/^Active assessments\D*1\D/);
    expect(errors).toEqual([]);
  });

  test("7. worker claims: started mail, live notes, spend and findings, and a briefing at half the budget, all without a reload", async ({ page, context }) => {
    await drainQueue({ keepRunIds: [state.runId] });
    await asCustomer(context);
    const errors = trackPageErrors(page);
    await page.goto(`/assessments/${state.runId}`);
    const swarm = swarmPanel(page);
    await expect(runStatusBadge(page)).toHaveText("QUEUED");
    await expect(swarm).toContainText("0 notes");
    await expect(swarm).toContainText("Waiting for the first notes from the swarm.");
    await page.evaluate(() => {
      window.__sameDocument = true;
    });

    const since = Date.now();
    const claim = await worker.claim();
    expect(claim.status).toBe(200);
    expect(claim.body.run?.id, "the worker gets this run, the oldest one in the queue").toBe(state.runId);
    expect(claim.body.run).toMatchObject({
      host: customer.host,
      url: `https://${customer.host}/`,
      tier: "RECON",
      mode: "RECON",
      status: "RUNNING",
      attempt: 1,
      aggressive: false,
      customerBudgetCents: 24_900,
      briefingPlan: { thresholds: [50], version: 1 },
    });
    expect(claim.body.domain.hostname).toBe(customer.host);
    const key = await prisma.userKey.findUniqueOrThrow({ where: { keyId: state.keyId } });
    expect(claim.body.reportKey, "the claim carries the customer's public key").toEqual({ keyId: key.keyId, publicKeySpki: key.publicKeySpki });
    state.claim = claim.body;

    const started = await mailFor({ to: customer.email, subject: "Your assessment started", since });
    expect(started.text).toContain(`The swarm is now working on ${customer.host}. You get a progress update at 50% of the budget.`);

    const beat = await worker.heartbeat(state.runId, { version: "e2e-worker-1.0", ...(claim.body.egress ? { egressIp: claim.body.egress.ip } : {}) });
    expect(beat.status).toBe(200);
    expect(beat.body).toMatchObject({ status: "RUNNING", cancelRequested: false });
    const firstSeq = claim.body.nextEventSeq;
    const posted = await worker.events(state.runId, thoughts.map((payload, index) => ({ seq: firstSeq + index, type: "thought", payload })));
    expect(posted).toEqual({ status: 200, body: { accepted: 3 } });
    expect((await worker.control(state.runId)).body).toEqual({ cancelRequested: false });

    await expect(runStatusBadge(page)).toHaveText("RUNNING", { timeout: 60_000 });
    await expect(page.getByText("The swarm is running. Progress updates appear below as the test goes on.")).toBeVisible();
    await expect(swarm).toContainText("3 notes", { timeout: 60_000 });
    await expect(swarm, "the collapsed panel previews the latest note").toContainText(thoughts[2].text);
    await (await hydrated(swarm.getByRole("button", { name: "Expand" }))).click();
    for (const thought of thoughts) await expect(swarm.getByText(thought.text)).toBeVisible();
    await expect(swarm.locator("article").filter({ hasText: thoughts[2].text })).toContainText("warning");

    // A quarter of the price: the spend and the first finding show, no update yet.
    // 498 cents of internal cost is €62.25 for the customer, a quarter of the €249 price.
    const quarter = await worker.progress(state.runId, { internalCostCents: 498, findings: [withEvidence(findings[0])] });
    expect(quarter.status).toBe(200);
    expect(quarter.body.briefingsCreated).toEqual([]);
    await expect(statCard(page, "Budget used")).toContainText("€62.25", { timeout: 60_000 });
    await expect(statCard(page, "Budget used")).toContainText("used so far");
    await expect(page.getByText("25% of cap")).toBeVisible();
    await expect(findingsCard(page)).toContainText("1 found");
    await expect(findingsCard(page).getByText(findings[0].title, { exact: true })).toBeVisible();
    await expect(briefingsCard(page)).toContainText("No progress update yet.");

    // Half the price: the portal publishes the one progress update of a Quick scan from the progress report.
    const sinceBriefing = Date.now();
    const summary = `Two findings so far on ${customer.host}. The swarm is still working.`;
    const half = await worker.progress(state.runId, { internalCostCents: 996, summary, findings: [withEvidence(findings[0]), withEvidence(findings[1])] });
    expect(half.body.briefingsCreated, "exactly half the price: the update is published").toEqual([1]);
    await expect(briefingsCard(page).getByText(summary), "the open page shows it").toBeVisible({ timeout: 60_000 });
    await expect(briefingsCard(page).getByText("Update 1 of 1", { exact: true })).toBeVisible();
    await expect(statCard(page, "Progress updates")).toContainText("1 / 1");
    await expect(statCard(page, "Budget used")).toContainText("€124.50");
    await expect(page.getByText("50% of cap")).toBeVisible();
    await expect(findingsCard(page)).toContainText("2 found");
    for (const finding of findings.slice(0, 2)) await expect(findingsCard(page).getByText(finding.title, { exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.__sameDocument), "the page updated itself: it was not reloaded").toBe(true);

    const briefing = await mailFor({ to: customer.email, subject: `Progress update 1 ready for ${customer.host}`, since: sinceBriefing });
    expect(briefing.text).toContain("2 findings so far at 50% of the budget.");

    // Titles are shown. The evidence the worker sent along is not: not on the page, not in a mail, not in the database.
    expect(await page.content(), "no evidence in the run page").not.toContain(evidence);
    const stored = await prisma.run.findUniqueOrThrow({ where: { id: state.runId }, include: { briefings: true, events: true } });
    expect(JSON.stringify(stored), "no evidence stored with the run, its briefings or its notes").not.toContain(evidence);
    for (const mail of await inbox({ to: customer.email, since })) {
      const body = `${mail.subject}\n${mail.text}\n${mail.html}`;
      expect(body, `no evidence in the mail "${mail.subject}"`).not.toContain(evidence);
      for (const finding of findings) expect(body, `no finding title in the mail "${mail.subject}"`).not.toContain(finding.title);
    }

    expect(await inbox({ to: customer.email, subject: "Your assessment started" }), "one start mail").toHaveLength(1);
    await page.goto("/notifications");
    await expect(page.getByText("Your assessment started", { exact: true })).toHaveCount(1);
    await expect(page.getByText(`Progress update 1 ready for ${customer.host}`, { exact: true })).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("8. worker uploads the sealed report and completes: one mail with the code, one notification, and the card on the run page", async ({ page, context }) => {
    const { reportKey } = state.claim;
    state.marker = `JOURNEY-MARKER-${randomUUID()}`;
    const plaintext = reportHtml({ host: customer.host, marker: state.marker });
    const sealed = await sealForKey({ keyId: reportKey.keyId, publicKeySpki: reportKey.publicKeySpki, plaintext });
    state.sealed = { sha256: sealed.sha256, plaintext };

    // A run cannot be completed before its sealed report is in: the customer never pays for a report that does not exist.
    const early = await worker.complete(state.runId, { status: "COMPLETE", internalCostCents: 1_200, findings: findings.map(withEvidence) });
    expect(early.status, "COMPLETE without an uploaded report is refused").toBe(409);
    expect((await prisma.run.findUniqueOrThrow({ where: { id: state.runId } })).status).toBe("RUNNING");

    const upload = await worker.upload(state.runId, sealed);
    expect(upload.status).toBe(200);
    expect(upload.body).toEqual({ bundleId: expect.stringMatching(/^report_/), bytes: Buffer.byteLength(plaintext) });
    const bundle = await prisma.reportBundle.findUniqueOrThrow({ where: { runId: state.runId } });
    const onDisk = fs.readFileSync(path.join(TEST.reportStorageDir, path.basename(bundle.storageKey)));
    expect(sha256(onDisk), "the server stored the ciphertext it was sent").toBe(sealed.sha256);
    expect(onDisk.includes(state.marker), "no plaintext on the server").toBe(false);

    // The worker reports its cost. The price is the portal's: a completed Quick scan costs €249.00, whatever cost or charge the worker names.
    state.completedAt = Date.now();
    const done = await worker.complete(state.runId, {
      status: "COMPLETE",
      chargedCents: 1,
      internalCostCents: 1_200,
      coverage: { routesProbed: 12 },
      findings: findings.map(withEvidence),
    });
    expect(done).toEqual({ status: 200, body: { status: "COMPLETE", chargedCents: 24_900, bundleId: upload.body.bundleId } });
    expect((await worker.claim()).body.run, "the queue is empty again").toBeNull();

    // One mail, with the code and the link, and nothing of the report in it.
    const message = await mailFor({ to: customer.email, subject: `Sealed report ready for ${customer.host}`, since: state.completedAt });
    const delivery = deliveryFromMail(message);
    expect(delivery.code, "the mail carries the 48-hour code").toMatch(CODE_SHAPE);
    expect(delivery.link, "and the delivery link").toMatch(new RegExp(`^${escapeRegExp(TEST.appUrl)}/delivery/[A-Za-z0-9_-]{40,}$`));
    expect(delivery.link, "the code is not part of the link").not.toContain(delivery.code);
    expect(message.text).toContain("report passphrase");
    const mailBody = `${message.subject}\n${message.text}\n${message.html}`;
    expect(mailBody, "no report content in the mail").not.toContain(state.marker);
    expect(mailBody).not.toContain(evidence);
    for (const finding of findings) expect(mailBody).not.toContain(finding.title);
    state.delivery = delivery;
    expect(await inbox({ to: customer.email, subject: "Sealed report ready" }), "exactly one mail announces the report").toHaveLength(1);
    expect(await inbox({ to: customer.email, subject: "Run finished" })).toEqual([]);
    // Neither the code nor the link token stays behind in the database once the mail has left.
    await expect.poll(() => tablesHolding(state.userId, delivery.code), { message: "the code is nowhere at rest" }).toEqual([]);
    await expect.poll(() => tablesHolding(state.userId, delivery.token), { message: "and neither is the link token" }).toEqual([]);

    // One notification, and it leads to the run page.
    await asCustomer(context);
    const errors = trackPageErrors(page);
    await page.goto("/notifications");
    const ready = page.getByRole("link", { name: new RegExp(`Sealed report ready for ${escapeRegExp(customer.host)}`) });
    await expect(ready).toHaveCount(1);
    await expect(ready).toHaveAttribute("href", `/assessments/${state.runId}`);
    await expect(page.getByText(`Run finished for ${customer.host}`)).toHaveCount(0);

    // The run page: the result, the findings without their evidence, and the card of the final report.
    await ready.click();
    await expect(page).toHaveURL(new RegExp(`/assessments/${state.runId}$`));
    await expect(runStatusBadge(page)).toHaveText("COMPLETE");
    await expect(page.getByText("The final report is sealed. A code and a link to open it were sent to you by email.")).toBeVisible();
    // A completed test is charged its price: the bar is full.
    await expect(page.getByText("100% of cap")).toBeVisible();
    await expect(findingsCard(page)).toContainText("3 found");
    for (const finding of findings) await expect(findingsCard(page).getByText(finding.title, { exact: true })).toBeVisible();
    expect(await page.content(), "no evidence in the run page").not.toContain(evidence);
    await expect(swarmPanel(page)).toContainText("3 notes");
    await expect(swarmPanel(page)).toContainText("archive");

    const card = finalReportCard(page);
    await expect(card).toHaveAttribute("data-final-report-card", "active");
    await expect(card.getByText("Code active", { exact: true })).toBeVisible();
    await expect(card.getByText("5 of 5 downloads left", { exact: false })).toBeVisible();
    await expect(card.getByRole("link", { name: "Open sealed report" }), "the card offers the link the mail carries").toHaveAttribute("href", new URL(delivery.link).pathname);
    await expect(card.locator("[data-mail-status]")).toHaveAttribute("data-mail-status", "sent");
    await expect(card.getByText(/^The code was mailed to \S+@e2e\.test\.$/), "the card says where the code went, with the address masked").toBeVisible();
    await expect(card).not.toContainText(customer.email);
    await expect(card.getByTestId("bundle-sha256")).toHaveText(sealed.sha256);
    // How it is sealed is behind a toggle.
    await card.locator("details > summary").last().click();
    await expect(card.getByText(state.keyId)).toBeVisible();
    await expect(card.getByRole("button", { name: "Email me a new code" })).toBeVisible();
    await expect(card, "the code itself is never shown").not.toContainText(delivery.code);
    expect(errors).toEqual([]);
  });

  test("9. the report: the signed-in owner opens it without a kit, and on another device the kit opens it", async ({ page, context, browser }) => {
    await asCustomer(context);
    const errors = trackPageErrors(page);
    await page.goto(`/assessments/${state.runId}`);
    await finalReportCard(page).getByRole("link", { name: "Open sealed report" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Open your report.");
    await expect(page.getByText(`The report for ${customer.host} is sealed to your report key.`, { exact: false })).toBeVisible();
    await expect(page.getByText("You are signed in as the account owner", { exact: false })).toBeVisible();
    await expect(page.getByLabel("Recovery kit file"), "the owner needs no kit").toHaveCount(0);
    await expect(page.getByText(/5 downloads left/)).toBeVisible();

    const unlock = await submitDeliveryForm(page, { code: state.delivery.code, passphrase: customer.passphrase });
    expect(unlock.status).toBe(200);
    expect(unlock.request.postDataJSON(), "only the code goes to the server, never the passphrase").toEqual({ code: state.delivery.code });
    expect(unlock.body.key?.keyId, "the signed-in owner gets their locked key with the ciphertext").toBe(state.keyId);
    await expect(page.getByText(`Report decrypted for ${customer.host}`)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/1 of 5 downloads used/)).toBeVisible();
    await expect(reportFrame(page).getByText(state.marker), "the decrypted report shows the worker's marker").toBeVisible();
    await expect(reportFrame(page).getByRole("heading", { level: 1 })).toHaveText(`Assessment report for ${customer.host}`);
    const preview = page.locator('iframe[title^="Sealed report for"]');
    await expect(preview, "the preview runs only the report's own scripts, in an origin of its own").toHaveAttribute("sandbox", "allow-scripts allow-modals");
    expect(await preview.getAttribute("srcdoc")).toMatch(/^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'/);

    // The downloads and the hash of the sealed bundle sit behind the Download button of the bar.
    await openReportDownloads(page);
    await expect(page.getByTestId("bundle-sha256")).toHaveText(state.sealed.sha256);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "HTML", exact: true }).click()]);
    expect(download.suggestedFilename()).toBe("hackmywebsite-report.html");
    expect(fs.readFileSync(await download.path(), "utf8"), "the download is the report exactly as the worker sealed it").toBe(state.sealed.plaintext);
    expect(appErrors(errors)).toEqual([]);

    // Another device: not signed in, only the link, the code, the passphrase and the kit from step 5.
    const elsewhere = await browser.newContext();
    const device = await elsewhere.newPage();
    const deviceErrors = trackPageErrors(device);
    const unlocks = watchUnlocks(device);
    await device.goto(state.delivery.link);
    await expect(device.getByLabel("Recovery kit file")).toBeVisible();
    await expect(device.getByRole("link", { name: "Sign in as the account owner" })).toHaveAttribute("href", "/login");
    await expect(device.getByText(/4 downloads left/)).toBeVisible();

    // Without the kit the code is not even sent.
    const open = await fillDeliveryForm(device, { code: state.delivery.code, passphrase: customer.passphrase });
    await open.click();
    await expect(device.getByText("Load your recovery kit file first", { exact: false })).toBeVisible();
    expect(unlocks).toEqual([]);

    const answer = await submitDeliveryForm(device, { code: state.delivery.code, passphrase: customer.passphrase, kit: state.kit });
    expect(answer.status).toBe(200);
    expect(answer.body.key, "link plus code returns ciphertext only: no key for a visitor").toBeNull();
    await expect(device.getByText(`Report decrypted for ${customer.host}`)).toBeVisible({ timeout: 60_000 });
    await expect(device.getByText(/2 of 5 downloads used/)).toBeVisible();
    await expect(reportFrame(device).getByText(state.marker)).toBeVisible();
    expect(unlocks.length, "one opened report is one unlock").toBe(1);
    expect(appErrors(deviceErrors)).toEqual([]);
    await elsewhere.close();
  });

  test("10a. delivery rules: a wrong passphrase is caught in the browser, sends nothing and costs nothing", async ({ browser }) => {
    const elsewhere = await browser.newContext();
    const device = await elsewhere.newPage();
    const unlocks = watchUnlocks(device);
    await device.goto(state.delivery.link);
    await expect(device.getByText(/3 downloads left/), "two of the five were used in step 9").toBeVisible();

    for (const typo of ["this is not my passphrase", `${customer.passphrase} `, customer.passphrase.toUpperCase()]) {
      const open = await fillDeliveryForm(device, { code: state.delivery.code, passphrase: typo, kit: state.kit });
      await open.click();
      await expect(device.getByText("Wrong passphrase. The report was not decrypted. Your code was not used.")).toBeVisible({ timeout: 60_000 });
      await expect(device.locator("iframe")).toHaveCount(0);
      await device.getByLabel("Report passphrase").fill("");
    }
    expect(unlocks, "three typos, nothing sent").toEqual([]);
    expect((await latestCode()).downloads, "and nothing used up").toBe(2);
    await device.reload();
    await expect(device.getByText(/3 downloads left/)).toBeVisible();

    const answer = await submitDeliveryForm(device, { code: state.delivery.code, passphrase: customer.passphrase, kit: state.kit });
    expect(answer.status).toBe(200);
    await expect(device.getByText(/3 of 5 downloads used/)).toBeVisible({ timeout: 60_000 });
    await expect(reportFrame(device).getByText(state.marker)).toBeVisible();
    expect(unlocks.length).toBe(1);
    await elsewhere.close();
  });

  test("10b. delivery rules: another customer who has the link and the code gets ciphertext and no way to open it", async ({ browser }) => {
    const strangerPassphrase = `stranger passphrase ${randomUUID()}`;
    const stranger = await createCustomer({ email: uniqueEmail("journey-stranger"), reportKeyPassphrase: strangerPassphrase });
    const theirs = await browser.newContext();
    await signIn(theirs, stranger.user.email);
    const page = await theirs.newPage();
    const unlocks = watchUnlocks(page);
    await page.goto(state.delivery.link);
    await expect(page.getByText("You are signed in to an account that does not own this report.", { exact: false })).toBeVisible();
    await expect(page.getByLabel("Recovery kit file")).toBeVisible();
    const ownersKey = await prisma.userKey.findUniqueOrThrow({ where: { keyId: state.keyId } });
    expect(await page.content(), "the owner's locked key is not in the page").not.toContain(JSON.parse(ownersKey.encryptedPrivateKey).ciphertext.slice(0, 40));

    // Their own kit and their own passphrase do not fit this report: nothing is even sent.
    await page.getByLabel("Recovery kit file").setInputFiles(kitFile(stranger.key));
    await expect(page.getByText(`This recovery kit is for key ${stranger.key.keyId}. This report is sealed to key ${state.keyId}.`, { exact: false })).toBeVisible();
    await page.getByLabel("48-hour delivery code").fill(state.delivery.code);
    await page.getByLabel("Report passphrase").fill(strangerPassphrase);
    await page.getByRole("button", { name: "Open sealed report" }).click();
    await expect(page.getByText("Load your recovery kit file first", { exact: false })).toBeVisible();
    expect(unlocks).toEqual([]);

    // Asking the server directly, signed in as the other customer: the sealed file, and no key to open it.
    const direct = await page.request.post(`/api/delivery/${state.delivery.token}`, { data: { code: state.delivery.code } });
    expect(direct.status()).toBe(200);
    const body = await direct.json();
    expect(body.key, "the locked key is for the signed-in owner only").toBeNull();
    expect(body.keyId).toBe(state.keyId);
    expect(Buffer.from(body.ciphertext, "base64").includes(state.marker), "what they get is ciphertext").toBe(false);
    expect((await latestCode()).downloads).toBe(4);
    await theirs.close();
  });

  test("10c. delivery rules: a new code from the run page replaces the old one", async ({ page, context, browser }) => {
    const old = state.delivery;
    const elsewhere = await browser.newContext();
    const staleTab = await elsewhere.newPage();
    const errors = trackPageErrors(staleTab);
    await staleTab.goto(old.link);
    await expect(staleTab.getByText(/1 download left/), "the old code was used four times and is still valid").toBeVisible();

    await asCustomer(context);
    const fresh = await requestNewDeliveryCode(page, { runId: state.runId, email: customer.email });
    expect(fresh.message.subject).toBe(`New delivery code for ${customer.host}`);
    expect(fresh.code).toMatch(CODE_SHAPE);
    expect(fresh.code).not.toBe(old.code);
    expect(fresh.link).not.toBe(old.link);
    const card = finalReportCard(page);
    await expect(card.getByRole("link", { name: "Open sealed report" })).toHaveAttribute("href", new URL(fresh.link).pathname);
    await expect(card.getByText("5 of 5 downloads left", { exact: false })).toBeVisible();

    // The old code, in a tab that was still open, and the old link opened again.
    const refused = await submitDeliveryForm(staleTab, { code: old.code, passphrase: customer.passphrase, kit: state.kit });
    expect(refused.status).toBe(423);
    await expect(staleTab.getByText("A newer code was issued for this report, so this code and its link no longer work.")).toBeVisible();
    await staleTab.goto(old.link);
    await expect(staleTab.getByRole("heading", { level: 1 })).toHaveText(NOT_AVAILABLE);

    // The old code does not open the new link. The new code does.
    const tab = await elsewhere.newPage();
    await tab.goto(fresh.link);
    const wrong = await submitDeliveryForm(tab, { code: old.code, passphrase: customer.passphrase, kit: state.kit });
    expect(wrong.status).toBe(401);
    await expect(tab.getByText("That code is not correct.")).toBeVisible();
    const right = await submitDeliveryForm(tab, { code: fresh.code, passphrase: customer.passphrase, kit: state.kit });
    expect(right.status).toBe(200);
    await expect(tab.getByText(/1 of 5 downloads used/)).toBeVisible({ timeout: 60_000 });
    await expect(reportFrame(tab).getByText(state.marker)).toBeVisible();
    expect(await prisma.deliveryCode.count({ where: { bundle: { runId: state.runId }, lockedAt: null } }), "one working code at a time").toBe(1);
    expect(appErrors(errors, { allowStatus: [423] })).toEqual([]);
    state.delivery = fresh;
    await elsewhere.close();
  });

  test("10d. delivery rules: an expired code opens nothing, a visitor is told to sign in and the owner is sent to the run page", async ({ page, context, browser }) => {
    const elsewhere = await browser.newContext();
    const device = await elsewhere.newPage();
    await device.goto(state.delivery.link);
    await expect(device.getByText(/4 downloads left/)).toBeVisible();

    // 48 hours pass.
    const row = await latestCode();
    await prisma.deliveryCode.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });

    const late = await submitDeliveryForm(device, { code: state.delivery.code, passphrase: customer.passphrase, kit: state.kit });
    expect(late.status).toBe(410);
    await expect(device.getByText("This delivery code has expired")).toBeVisible();
    await expect(device.locator("iframe")).toHaveCount(0);
    await device.reload();
    await expect(device.getByRole("heading", { level: 1 })).toHaveText(NOT_AVAILABLE);
    // Each problem has its own honest text now; the page names no host, run or owner to a visitor.
    await expect(device.getByText("This delivery code has expired. A code is valid for 48 hours.", { exact: false })).toBeVisible();
    await expect(device.getByRole("link", { name: "Sign in to reissue" }), "a visitor who is not signed in").toHaveAttribute("href", "/login");
    await elsewhere.close();

    await asCustomer(context);
    await page.goto(state.delivery.link);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(NOT_AVAILABLE);
    const again = page.getByRole("link", { name: "Request a new code" });
    await expect(again, "the signed-in owner").toHaveAttribute("href", `/assessments/${state.runId}`);
    await again.click();
    const card = finalReportCard(page);
    await expect(card).toHaveAttribute("data-final-report-card", "expired");
    await expect(card.getByText("Code expired", { exact: true })).toBeVisible();
    await expect(card.getByRole("link", { name: "Open sealed report" })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Email me a new code" })).toBeVisible();
    expect((await latestCode()).downloads, "the expired code was not used").toBe(1);
  });

  test("10e. delivery rules: one code opens the report exactly five times", async ({ page, context, browser }) => {
    await asCustomer(context);
    const delivery = await requestNewDeliveryCode(page, { runId: state.runId, email: customer.email });
    const elsewhere = await browser.newContext();
    const tab = await elsewhere.newPage();
    const openEarlier = await elsewhere.newPage();

    for (let use = 1; use <= 5; use++) {
      await tab.goto(delivery.link);
      await expect(tab.getByText(new RegExp(`\\b${6 - use} downloads? left`))).toBeVisible();
      if (use === 5) await openEarlier.goto(delivery.link);
      const unlock = await submitDeliveryForm(tab, { code: delivery.code, passphrase: customer.passphrase, kit: state.kit });
      expect(unlock.status, `unlock ${use} of 5`).toBe(200);
      await expect(tab.getByText(new RegExp(`${use} of 5 downloads used`))).toBeVisible({ timeout: 60_000 });
      await expect(reportFrame(tab).getByText(state.marker)).toBeVisible();
    }

    // A sixth use, in a tab that loaded the form while one download was left.
    const sixth = await submitDeliveryForm(openEarlier, { code: delivery.code, passphrase: customer.passphrase, kit: state.kit });
    expect(sixth.status).toBe(410);
    await expect(openEarlier.getByText("This delivery code has been used 5 times, which is its limit.")).toBeVisible();
    await expect(openEarlier.locator("iframe")).toHaveCount(0);
    // A sixth use, opening the link again.
    await tab.goto(delivery.link);
    await expect(tab.getByRole("heading", { level: 1 })).toHaveText(NOT_AVAILABLE);
    await expect(tab.getByRole("link", { name: "Sign in to reissue" })).toHaveAttribute("href", "/login");

    const row = await latestCode();
    expect({ downloads: row.downloads, max: row.maxDownloads, locked: row.lockedAt }).toEqual({ downloads: 5, max: 5, locked: null });
    await page.goto(`/assessments/${state.runId}`);
    await expect(finalReportCard(page)).toHaveAttribute("data-final-report-card", "used");
    await expect(finalReportCard(page).getByText("Code used up", { exact: true })).toBeVisible();
    await elsewhere.close();
  });

  test("10f. delivery rules: wrong codes are refused, the tenth locks the code, and a new code opens the report again", async ({ page, context, browser }) => {
    await asCustomer(context);
    const delivery = await requestNewDeliveryCode(page, { runId: state.runId, email: customer.email });
    const first = await browser.newContext();
    const tab = await first.newPage();
    await tab.goto(delivery.link);

    for (let attempt = 1; attempt <= 3; attempt++) {
      const answer = await submitDeliveryForm(tab, { code: impossibleCode(attempt), passphrase: customer.passphrase, kit: state.kit });
      expect(answer.status, `wrong code ${attempt}`).toBe(401);
      await expect(tab.getByText("That code is not correct.")).toBeVisible();
    }
    const stillGood = await submitDeliveryForm(tab, { code: delivery.code, passphrase: customer.passphrase, kit: state.kit });
    expect(stillGood.status, "three wrong codes do not block the right one").toBe(200);
    await expect(tab.getByText(/1 of 5 downloads used/)).toBeVisible({ timeout: 60_000 });

    await tab.goto(delivery.link);
    for (let attempt = 4; attempt <= 7; attempt++) {
      const answer = await submitDeliveryForm(tab, { code: impossibleCode(attempt), passphrase: customer.passphrase, kit: state.kit });
      expect(answer.status, `wrong code ${attempt}`).toBe(401);
    }
    // That was the eighth request from this visitor for this link within ten minutes.
    const limited = await submitDeliveryForm(tab, { code: delivery.code, passphrase: customer.passphrase, kit: state.kit });
    expect(limited.status, "the ninth request from one address is rate limited, the right code included").toBe(429);
    await expect(tab.getByText("Too many requests. Try again in a while.")).toBeVisible();
    expect((await latestCode()).attempts, "a rate-limited request is not counted as a wrong code").toBe(7);

    // Wrong codes count across visitors: the tenth locks the code for everybody.
    const second = await browser.newContext();
    await visitFromAnotherAddress(second);
    const other = await second.newPage();
    await other.goto(delivery.link);
    for (let attempt = 8; attempt <= 10; attempt++) {
      const answer = await submitDeliveryForm(other, { code: impossibleCode(attempt), passphrase: customer.passphrase, kit: state.kit });
      expect(answer.status, `wrong code ${attempt}`).toBe(401);
    }
    const locked = await latestCode();
    expect({ attempts: locked.attempts, locked: Boolean(locked.lockedAt) }).toEqual({ attempts: 10, locked: true });
    const afterLock = await submitDeliveryForm(other, { code: delivery.code, passphrase: customer.passphrase, kit: state.kit });
    expect(afterLock.status, "the right code after the lock").toBe(423);
    await expect(other.getByText("This delivery code was locked after too many wrong codes and no longer works.")).toBeVisible();
    await other.goto(delivery.link);
    await expect(other.getByRole("heading", { level: 1 })).toHaveText(NOT_AVAILABLE);

    // The owner hears about it, sees why on the run page, and is never locked out for good.
    await page.goto("/notifications");
    await expect(page.getByText(`Delivery code locked for ${customer.host}`, { exact: true })).toHaveCount(1);
    await page.goto(`/assessments/${state.runId}`);
    await expect(finalReportCard(page)).toHaveAttribute("data-final-report-card", "locked");
    await expect(finalReportCard(page).getByText("after 10 wrong attempts", { exact: false })).toBeVisible();
    const fresh = await requestNewDeliveryCode(page, { runId: state.runId, email: customer.email });
    await other.goto(fresh.link);
    expect((await submitDeliveryForm(other, { code: fresh.code, passphrase: customer.passphrase, kit: state.kit })).status).toBe(200);
    await expect(reportFrame(other).getByText(state.marker)).toBeVisible({ timeout: 60_000 });
    state.delivery = fresh;
    await first.close();
    await second.close();
  });

  test("11a. money after the run: the €249.00 price charged, the hold released, and the wallet and the run page agree", async ({ page, context }) => {
    await asCustomer(context);
    const errors = trackPageErrors(page);
    await page.goto("/wallet");
    expect(await walletFigures(page)).toEqual({ availableCents: 5_000, balanceCents: 5_000, heldCents: 0 });
    await expect(page.getByRole("link", { name: "€50.00", exact: true }), "the balance in the top bar").toBeVisible();
    expect(await ledgerRows(page)).toEqual([
      { kind: "CHARGE", cents: -24_900 },
      { kind: "RELEASE", cents: 24_900 },
      { kind: "HOLD", cents: -24_900 },
      { kind: "TOPUP", cents: 24_900 },
      { kind: "TOPUP", cents: 5_000 },
    ]);
    expect(await ledgerOfRun(page, state.runId)).toEqual([
      ["CHARGE", "Charged for the run", -24_900, 5_000],
      ["RELEASE", "Hold released", 24_900, 29_900],
      ["HOLD", "Price held for a run", -24_900, 5_000],
    ]);
    await expect(ledgerCard(page)).toContainText("5 entries, newest first");
    await expect(ledgerCard(page)).toContainText("-€249.00");
    // The charge is taken from the credit of the payment for this test: the top-up of step 3 is untouched.
    await expect(lotsCard(page)).toContainText("€50.00 left");
    await expect(lotsCard(page)).toContainText("from €50.00 · Card payment");
    await expect(lotsCard(page)).not.toContainText("from €249.00");
    await assertBooks(state.userId, "after the first run");

    await page.goto(`/assessments/${state.runId}`);
    await expect(statCard(page, "Price")).toContainText("€249.00");
    await expect(statCard(page, "Price")).toContainText("hold released");
    await expect(statCard(page, "Budget used")).toContainText("€249.00");
    await expect(statCard(page, "Budget used")).toContainText("final amount");
    await expect(page.getByRole("heading", { name: "Clean result" }), "a run with a high finding is not a clean result").toHaveCount(0);
    const run = await prisma.run.findUniqueOrThrow({ where: { id: state.runId } });
    expect({ status: run.status, charged: run.chargedCents, cost: run.internalCostCents }).toEqual({ status: "COMPLETE", charged: 24_900, cost: 1_200 });

    await page.goto("/dashboard");
    await expect(statCard(page, "Available balance")).toContainText("€50.00");
    await expect(statCard(page, "Available balance")).toContainText("No active hold");
    await expect(statCard(page, "Completed runs")).toContainText(/^Completed runs\D*1\D/);
    await expect(statCard(page, "Active assessments")).toContainText(/^Active assessments\D*0\D/);
    await expect(gettingStarted(page).progress).toHaveText("3 of 3 done");

    // €50.00 does not cover another Quick scan: nothing is missing, and the form offers to pay for it at checkout.
    await chooseTest(page, { host: customer.host });
    await expect(page.getByText("Two things are needed before a test can start.", { exact: false })).toHaveCount(0);
    await expect(page.getByText("Your balance: €50.00 available")).toBeVisible();
    await expect(page.locator('button[data-start="RECON"]')).toHaveText(/Pay €249 and start/);
    expect(errors).toEqual([]);
  });

  test("11b. a second test starts from the balance and ends clean: it keeps €50.00, credits the rest back and says so by mail", async ({ page, context }) => {
    await asCustomer(context);
    const errors = trackPageErrors(page);
    await page.goto("/wallet");
    await page.getByRole("button", { name: "Add €500.00", exact: true }).click(SUBMIT);
    await payFakeCheckout(page);
    await expect(page.getByRole("status")).toContainText("Balance added. You can start an assessment now.");
    expect(await walletFigures(page)).toEqual({ availableCents: 55_000, balanceCents: 55_000, heldCents: 0 });

    // The balance covers a Quick scan now: the test starts from it, without a payment.
    await drainQueue();
    await chooseTest(page, { host: customer.host });
    await expect(page.locator('button[data-start="RECON"]')).toHaveText(/Start with €249 from your balance/);
    const payments = await prisma.payment.count({ where: { userId: state.userId } });
    const runId = await queueAssessment(page, { host: customer.host });
    cleanup.runIds.push(runId);
    expect(await prisma.payment.count({ where: { userId: state.userId } }), "no payment for a test the balance covers").toBe(payments);
    const claim = await claimRun(worker, runId);
    const sealed = await sealForKey({ ...claim.reportKey, plaintext: reportHtml({ host: customer.host, marker: randomUUID() }) });
    expect((await worker.upload(runId, sealed)).status).toBe(200);
    const since = Date.now();
    // Everything was covered and nothing worth more than a note was found.
    const done = await worker.complete(runId, {
      status: "COMPLETE",
      internalCostCents: 240,
      coverage: { routesProbed: 38, complete: true },
      findings: [{ title: "Server banner shows a version", severity: "low", status: "confirmed", endpoint: "/" }],
    });
    expect(done.status).toBe(200);
    expect(done.body, "the €249.00 price of which €50.00 is kept").toMatchObject({ status: "COMPLETE", chargedCents: 5000 });

    const credited = await mailFor({ to: customer.email, subject: "Clean result: €199.00 credited back", since });
    expect(credited.text).toContain(`The assessment of ${customer.host} came back clean`);
    expect(credited.text).toContain("We kept €50.00 and credited €199.00 back to your balance.");
    await mailFor({ to: customer.email, subject: `Sealed report ready for ${customer.host}`, since });

    await page.goto(`/assessments/${runId}`);
    await expect(runStatusBadge(page)).toHaveText("COMPLETE");
    const result = page.locator("[data-clean-result]");
    await expect(result).toHaveAttribute("data-clean-result", "credited");
    await expect(page.getByRole("heading", { name: "Clean result" })).toBeVisible();
    await expect(result).toContainText("Coverage was complete and nothing of medium severity or higher was confirmed.");
    await expect(result).toContainText("We credited €199.00 back to your balance. This run cost you €50.00.");
    await expect(statCard(page, "Budget used")).toContainText("€50.00");
    await expect(statCard(page, "Budget used")).toContainText("final amount");
    await expect(finalReportCard(page)).toHaveAttribute("data-final-report-card", "active");

    await page.goto("/wallet");
    expect(await walletFigures(page)).toEqual({ availableCents: 50_000, balanceCents: 50_000, heldCents: 0 });
    expect(await ledgerOfRun(page, runId)).toEqual([
      ["CLEAN_CREDIT", "Clean result: charge credited back", 19_900, 50_000],
      ["CHARGE", "Charged for the run", -24_900, 30_100],
      ["RELEASE", "Hold released", 24_900, 55_000],
      ["HOLD", "Price held for a run", -24_900, 30_100],
    ]);
    await expect(ledgerCard(page)).toContainText("10 entries, newest first");
    await expect(ledgerCard(page)).toContainText("+€199.00");
    await assertBooks(state.userId, "after the clean run");
    await page.goto("/notifications");
    await expect(page.getByText("Clean result: €199.00 credited back", { exact: true })).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("12a. on the way: a run that still waits is cancelled with one tick, and costs nothing", async ({ page, context }) => {
    await asCustomer(context);
    const errors = trackPageErrors(page);
    await drainQueue();
    const since = Date.now();
    const runId = await queueAssessment(page, { host: customer.host });
    cleanup.runIds.push(runId);
    await expect(runStatusBadge(page)).toHaveText("QUEUED");
    await expect(page.getByRole("heading", { name: "Need to stop?" })).toBeVisible();
    await expect(page.getByText("This run has not started. Cancelling it costs nothing and the full hold goes back to your balance.")).toBeVisible();

    const confirm = page.locator('input[name="confirm"]');
    await page.getByRole("button", { name: "Cancel assessment" }).click();
    expect(await confirm.evaluate((element) => element.validity.valueMissing), "the tick is required").toBe(true);
    await expect(runStatusBadge(page)).toHaveText("QUEUED");
    await confirm.check();
    await page.getByRole("button", { name: "Cancel assessment" }).click(SUBMIT);
    await expect(page).toHaveURL(new RegExp(`/assessments/${runId}\\?cancel=done$`));
    await expect(page.getByText("The assessment was cancelled before it started. Nothing was charged and the hold is back on your balance.")).toBeVisible();
    await expect(runStatusBadge(page)).toHaveText("CANCELLED");
    await expect(statCard(page, "Budget used")).toContainText("€0.00");
    await expect(statCard(page, "Price")).toContainText("hold released");
    await expect(page.getByRole("heading", { name: "Need to stop?" })).toHaveCount(0);
    expect((await worker.claim()).body.run, "a cancelled run is never handed to a worker").toBeNull();

    await mailFor({ to: customer.email, subject: `Assessment cancelled for ${customer.host}`, since });
    await page.goto("/notifications");
    await expect(page.getByText(`Assessment cancelled for ${customer.host}`, { exact: true })).toHaveCount(1);
    await page.goto("/wallet");
    expect(await walletFigures(page), "the whole hold is back").toEqual({ availableCents: 50_000, balanceCents: 50_000, heldCents: 0 });
    expect((await ledgerOfRun(page, runId)).map((row) => [row[0], row[2], row[3]])).toEqual([
      ["RELEASE", 24_900, 50_000],
      ["HOLD", -24_900, 25_100],
    ]);
    await assertBooks(state.userId, "after the cancelled run");
    expect(errors).toEqual([]);
  });

  test("12b. on the way: the proof of the domain lapses while a run waits, the run is parked, and verifying again puts it back in line", async ({ page, context }) => {
    await asCustomer(context);
    const errors = trackPageErrors(page);
    await drainQueue();
    const runId = await queueAssessment(page, { host: customer.host });
    cleanup.runIds.push(runId);
    await expect(runStatusBadge(page)).toHaveText("QUEUED");

    // Three months pass: the 90 days of the ownership proof are over before a worker gets to the run.
    const lapsed = new Date(Date.now() - DAY);
    await prisma.domain.update({ where: { id: state.domainId }, data: { expiresAt: lapsed } });
    await prisma.ownershipProof.updateMany({ where: { domainId: state.domainId }, data: { validUntil: lapsed } });

    const since = Date.now();
    await drainQueue({ keepRunIds: [runId] });
    expect((await worker.claim()).body.run, "the proof is checked again at the start: the run is not handed out").toBeNull();
    expect((await prisma.run.findUniqueOrThrow({ where: { id: runId } })).status).toBe("PENDING_VERIFICATION");
    const needed = await mailFor({ to: customer.email, subject: `Verify ${customer.host} again to start your assessment`, since });
    expect(needed.text).toContain(`The ownership proof for ${customer.host} has expired.`);
    expect(needed.text).toContain("Verify the domain again within 7 days and the run keeps its place in the queue.");
    await page.goto("/notifications");
    await expect(page.getByRole("link", { name: new RegExp(`Verify ${escapeRegExp(customer.host)} again to start your assessment`) })).toHaveAttribute("href", "/domains");

    await page.goto(`/assessments/${runId}`);
    await expect(runStatusBadge(page)).toHaveText("PENDING VERIFICATION");
    await expect(page.getByText("This run waits for a new ownership proof of its domain. Verify the domain again and it takes its place in the queue back.")).toBeVisible();
    await expect(statCard(page, "Price"), "the hold is kept while it waits").toContainText("held while the run is open");
    await expect(statCard(page, "Budget used")).toContainText("€0.00");

    // An expired domain cannot be chosen for a new run either.
    await page.goto("/assessments/new");
    await expect(page.locator("button[data-start]")).toHaveCount(0);
    await expect(requirementCard(page, "Verified domain")).toContainText("needed");
    await expect(requirementCard(page, "Verified domain").getByRole("link", { name: "Verify a domain" })).toHaveAttribute("href", "/domains");

    // The way back, from the run page.
    await page.goto(`/assessments/${runId}`);
    await page.getByRole("link", { name: "Verify the domain again" }).click();
    await expect(page).toHaveURL(/\/domains$/);
    const list = page.getByRole("region", { name: "Domains in your account" });
    await expect(domainChip(list, "expired")).toHaveText("Expired");
    await expect(list).toContainText("1 assessment waits for this domain to be verified again.");
    await list.getByRole("link", { name: "Verify again" }).click();
    const panel = domainPanel(page, customer.host);
    await expect(panel).toContainText("The verification expired");
    await expect(panel).toContainText("New assessments for this domain cannot start until you verify it again");
    const waiting = panel.locator('[data-runs="parked"]');
    await expect(waiting).toContainText("1 assessment for this domain waits for a valid proof.");
    await expect(waiting.getByRole("link", { name: "Open the assessment" })).toHaveAttribute("href", `/assessments/${runId}`);

    await panel.getByRole("link", { name: "Verify again" }).click();
    await panel.getByRole("link", { name: "Role mailbox" }).click();
    const sinceCode = Date.now();
    await page.getByRole("button", { name: "Send code" }).click(SUBMIT);
    const code = codeFromMail(await mailFor({ to: mailbox, since: sinceCode }));
    await page.getByLabel("Code from the mail").fill(code);
    await page.getByRole("button", { name: "Verify", exact: true }).click(SUBMIT);
    await expect(domainChip(panel, "verified")).toHaveText("Verified");
    await expect(panel.locator('[data-runs="resumed"]')).toContainText("1 assessment that waited for this proof is back in the queue, in its old place.");
    await expect(panel.locator('[data-runs="parked"]')).toHaveCount(0);

    // Back in line, and this time the worker gets it.
    await page.goto(`/assessments/${runId}`);
    await expect(runStatusBadge(page)).toHaveText("QUEUED");
    await expect(page.getByText("Position 1 of 1")).toBeVisible();
    await page.evaluate(() => {
      window.__sameDocument = true;
    });
    const claim = await claimRun(worker, runId);
    expect(claim.run.id).toBe(runId);
    await expect(runStatusBadge(page)).toHaveText("RUNNING", { timeout: 60_000 });
    // The journey ends here for this run: the worker reports a failure, which costs the customer nothing.
    expect((await worker.complete(runId, { status: "FAILED", error: "The journey test ends this run" })).status).toBe(200);
    await expect(runStatusBadge(page)).toHaveText("FAILED", { timeout: 60_000 });
    await expect(page.getByText("The run ended before a report could be sealed. Nothing was charged and the hold is back on your balance.")).toBeVisible();
    expect(await page.evaluate(() => window.__sameDocument), "the page followed the run by itself").toBe(true);
    await mailFor({ to: customer.email, subject: `Assessment failed for ${customer.host}`, since });
    await page.goto("/notifications");
    await expect(page.getByText(`Your assessment of ${customer.host} is back in the queue`, { exact: true })).toHaveCount(1);
    await expect(page.getByText(`Assessment failed for ${customer.host}`, { exact: true })).toHaveCount(1);
    await page.goto("/wallet");
    expect(await walletFigures(page)).toEqual({ availableCents: 50_000, balanceCents: 50_000, heldCents: 0 });
    await assertBooks(state.userId, "after the parked run");
    expect(errors).toEqual([]);
  });

  test("12c. on the way out: signing out ends the session in this browser and in every other one", async ({ page, context, browser }) => {
    await asCustomer(context);
    // A second browser holds the same session (a shared computer, or a copied cookie).
    const copy = await browser.newContext();
    await copy.addCookies(state.cookies);
    const elsewhere = await copy.newPage();
    await elsewhere.goto("/dashboard");
    await expect(elsewhere.getByRole("heading", { level: 1 })).toContainText("Welcome back");

    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Welcome back");
    await page.getByRole("button", { name: "Sign out" }).click(SUBMIT);
    await expect(page).toHaveURL(new RegExp(`^${escapeRegExp(TEST.appUrl)}/$`));
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login$/);
    await elsewhere.goto("/dashboard");
    await expect(elsewhere, "the copied session is dead as well").toHaveURL(/\/login$/);

    // The delivery link no longer knows this browser as the owner: it asks for the kit like any visitor.
    await elsewhere.goto(state.delivery.link);
    await expect(elsewhere.getByLabel("Recovery kit file")).toBeVisible();
    const user = await prisma.user.findUniqueOrThrow({ where: { email: customer.email } });
    expect(user.sessionsValidFrom, "the account records from when sessions are valid").toBeTruthy();
    await copy.close();
  });
});
