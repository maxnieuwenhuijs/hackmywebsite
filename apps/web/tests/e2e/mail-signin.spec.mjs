// Sign-in and sign-out in a real browser: what the customer sees on the login page, on the
// confirmation page, when something goes wrong, and after signing out.

import { expect, test } from "@playwright/test";
import { signIn, trackPageErrors } from "../support/browser.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";
import { Client } from "../support/http.mjs";
import { waitForMail } from "../support/mail.mjs";
import { ownNetworkAddress, signInCodeFrom, signInLinkFrom, wrongSignInCode } from "../support/mail-area.mjs";

test.afterAll(async () => {
  await disconnect();
});

// A button that submits a form waits for the server's answer. Several suites share this stack, so give
// those clicks the navigation timeout instead of the short default for actions.
const SUBMIT = { timeout: 60_000 };

// Sign-in requests are limited per network address. Every test gets its own, as a proxy would give it.
test.beforeEach(async ({ page }) => {
  await ownNetworkAddress(page.context());
});

/** Ask for a link on the login page and return it from the captured mail. */
async function requestLink(page, email) {
  const since = Date.now();
  await page.goto("/login");
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Send magic link" }).click(SUBMIT);
  await expect(page).toHaveURL(/\/login\?sent=1$/);
  return signInLinkFrom(await waitForMail({ to: email, since }));
}

async function signInWithLink(page, email) {
  const link = await requestLink(page, email);
  await page.goto(link);
  await page.getByRole("button", { name: "Sign in" }).click(SUBMIT);
  await expect(page).toHaveURL(/\/dashboard$/);
  return link;
}

test("the login page mails a link and says how long it lasts", async ({ page }) => {
  const errors = trackPageErrors(page);
  await page.goto("/login");
  await expect(page.getByRole("heading", { level: 2, name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send magic link" })).toBeVisible();
  // The test stack keeps the local shortcut switched on for other suites. The page must not pretend to use it.
  await expect(page.getByText("local mode")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Enter local portal" })).toHaveCount(0);
  await expect(page.getByText("We mail you a link and a code")).toBeVisible();
  await expect(page.getByText("Works once, valid for 30 minutes")).toBeVisible();

  const email = uniqueEmail("browser");
  const since = Date.now();
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Send magic link" }).click(SUBMIT);
  await expect(page.getByRole("status")).toContainText(`Sign-in link on its way to ${email}`);
  // One thing to do per screen: the address was the step before.
  await expect(page.getByLabel("Work email")).toHaveCount(0);

  const message = await waitForMail({ to: email, since });
  expect(message.subject).toBe("Your sign-in link for hackmywebsite.ai");
  expect(message.html).toContain("Sign in to hackmywebsite.ai");
  expect(errors).toEqual([]);
});

test("the confirmation page names the account, and a scanner that fetched the link did not use it up", async ({ page }) => {
  const errors = trackPageErrors(page);
  const email = uniqueEmail("browser");
  const link = await requestLink(page, email);

  // A mail security gateway fetches every link before the customer sees the mail.
  const scanner = new Client();
  expect((await scanner.get(link)).status).toBe(200);
  expect((await scanner.session())?.user ?? null).toBeNull();

  const opened = await page.goto(link);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Confirm sign-in");
  await expect(page.getByText("You are about to sign in as")).toBeVisible();
  await expect(page.getByText(email, { exact: true })).toBeVisible();
  await expect(page.getByText("nothing happens until the button is pressed")).toBeVisible();
  // The address of this page holds the one-time token: it must not leak to other sites.
  // Said twice on purpose: in the response header and in the page itself.
  expect(opened.headers()["referrer-policy"]).toBe("no-referrer");
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");

  await page.getByRole("button", { name: "Sign in" }).click(SUBMIT);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Welcome back");
  expect(errors).toEqual([]);

  // Opening the link again, already signed in as that account, just goes to the dashboard.
  await page.goto(link);
  await expect(page).toHaveURL(/\/dashboard$/);
});

test("the code from the mail signs in on the login page, without opening the link", async ({ page }) => {
  const errors = trackPageErrors(page);
  const email = uniqueEmail("browser");
  await page.goto("/login");
  await expect(page.getByLabel("Or type the code from the mail")).toHaveCount(0);
  const since = Date.now();
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Send magic link" }).click(SUBMIT);

  // The field is there at once, ready to type in, and a phone offers its digits and the code from a message.
  const field = page.getByLabel("Or type the code from the mail");
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute("autocomplete", "one-time-code");
  await expect(field).toHaveAttribute("inputmode", "numeric");
  const code = signInCodeFrom(await waitForMail({ to: email, since }));

  // A typing error in the address: one step back, where it still stands and can be corrected.
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("Work email")).toHaveValue(email);
  await expect(field).toHaveCount(0);

  // Somebody reads their mail first and comes back to the login page: the field is one click away.
  await page.goto("/login");
  await page.getByRole("link", { name: "I have a code" }).click();
  await expect(page).toHaveURL(/\/login\?sent=1$/);

  await field.fill(wrongSignInCode(code));
  await field.press("Enter");
  await expect(page).toHaveURL(/\/login\?sent=1&error=code$/, SUBMIT);
  await expect(page.getByText("That code is wrong or no longer valid. Check the newest mail, or ask for a new one below.")).toBeVisible();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");

  await field.fill(code);
  await page.getByRole("button", { name: "Sign in" }).click(SUBMIT);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Welcome back");
  // The address that was typed is not needed any more.
  expect((await page.context().cookies()).map((cookie) => cookie.name)).not.toContain("hmw_signin_to");
  expect(errors).toEqual([]);
});

test("a new code comes with one press, on the same screen", async ({ page }) => {
  const errors = trackPageErrors(page);
  const email = uniqueEmail("browser");
  await requestLink(page, email);
  const field = page.getByLabel("Or type the code from the mail");
  await field.fill("123");

  const since = Date.now();
  await page.getByRole("button", { name: "Send a new code" }).click(SUBMIT);
  await expect(page).toHaveURL(/\/login\?sent=again$/, SUBMIT);
  await expect(page.getByText("New code sent")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send a new code" })).toHaveCount(0);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");

  await field.fill(signInCodeFrom(await waitForMail({ to: email, since })));
  await page.getByRole("button", { name: "Sign in" }).click(SUBMIT);
  await expect(page).toHaveURL(/\/dashboard$/);
  expect(errors).toEqual([]);
});

test("a page left open goes to the login page by itself, says why, and comes back after signing in", async ({ page }) => {
  const { user } = await createCustomer({ email: uniqueEmail("browser") });
  await signIn(page.context(), user.email);
  const sessions = { where: { userId: user.id } };
  await page.goto("/wallet");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  // Five seconds of the 60 minutes are left. The page looks again when somebody comes back to it, and does not
  // need a click after that. It asks how long is left, which is no activity by itself.
  const seen = new Date(Date.now() - 60 * 60_000 + 5_000);
  await prisma.session.updateMany({ ...sessions, data: { lastSeenAt: seen } });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page).toHaveURL(/\/login\?next=%2Fwallet$/, SUBMIT);
  await expect(page.getByRole("status")).toContainText("You were signed out after 60 minutes without activity.");
  expect((await prisma.session.findFirst(sessions)).lastSeenAt.getTime()).toBe(seen.getTime());

  const since = Date.now();
  await page.getByLabel("Work email").fill(user.email);
  await page.getByRole("button", { name: "Send magic link" }).click(SUBMIT);
  await expect(page.getByText("You were signed out")).toHaveCount(0);
  await page.getByLabel("Or type the code from the mail").fill(signInCodeFrom(await waitForMail({ to: user.email, since })));
  await page.getByRole("button", { name: "Sign in" }).click(SUBMIT);
  await expect(page).toHaveURL(/\/wallet$/);
});

test("somebody who types or scrolls on one page is not signed out", async ({ page }) => {
  const { user } = await createCustomer({ email: uniqueEmail("browser") });
  await signIn(page.context(), user.email);
  await page.clock.install();
  await page.goto("/wallet");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const where = { userId: user.id };
  const lastSeen = async () => (await prisma.session.findFirst({ where })).lastSeenAt.getTime();
  const longAgo = async () => prisma.session.updateMany({ where, data: { lastSeenAt: new Date(Date.now() - 50 * 60_000) } });

  // Within a minute of opening the page there is nothing to report.
  await longAgo();
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(1_000);
  expect(await lastSeen()).toBeLessThan(Date.now() - 49 * 60_000);

  for (const act of [() => page.mouse.wheel(0, 200), () => page.keyboard.press("Tab")]) {
    await longAgo();
    await page.clock.fastForward(61_000);
    await act();
    await expect.poll(lastSeen).toBeGreaterThan(Date.now() - 60_000);
  }
});

test("a used link is explained and a new one can be requested from the same page", async ({ page, browser }) => {
  const email = uniqueEmail("browser");
  const link = await signInWithLink(page, email);

  const context = await browser.newContext();
  await ownNetworkAddress(context);
  const other = await context.newPage();
  await other.goto(link);
  await expect(other).toHaveURL(/\/login\?error=Verification$/);
  await expect(other.getByText("That sign-in link is no longer valid. A link works once and expires after 30 minutes. Ask for a new one below.")).toBeVisible();

  const since = Date.now();
  await other.getByLabel("Work email").fill(email);
  await other.getByRole("button", { name: "Send magic link" }).click(SUBMIT);
  await expect(other.getByRole("status")).toContainText("Sign-in link on its way");
  const fresh = signInLinkFrom(await waitForMail({ to: email, since }));
  expect(fresh).not.toBe(link);
  await other.goto(fresh);
  await other.getByRole("button", { name: "Sign in" }).click(SUBMIT);
  await expect(other).toHaveURL(/\/dashboard$/);
  await context.close();
});

test("opening a link for another account says which account this browser switches to", async ({ page }) => {
  const first = uniqueEmail("browser");
  const second = uniqueEmail("browser");
  await signInWithLink(page, first);

  // The second link is requested elsewhere (another device) and opened in this browser.
  const elsewhere = new Client();
  const since = Date.now();
  await elsewhere.submitActionForm("/login", 'name="email"', { email: second });
  const link = signInLinkFrom(await waitForMail({ to: second, since }));

  await page.goto(link);
  await expect(page.getByText(second, { exact: true })).toBeVisible();
  await expect(page.getByText(`This browser is signed in as ${first} right now.`)).toBeVisible();
  await page.getByRole("button", { name: "Sign in" }).click(SUBMIT);
  await expect(page).toHaveURL(/\/dashboard$/);
  const session = await page.evaluate(async () => (await fetch("/api/auth/session")).json());
  expect(session.user.email).toBe(second);
});

test("an address that is not a mailbox, and a mail that cannot be sent, are answered on the login page", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Work email").fill("someone@nodot");
  await page.getByRole("button", { name: "Send magic link" }).click(SUBMIT);
  await expect(page).toHaveURL(/\/login\?error=email$/);
  await expect(page.getByText("Enter a valid email address.")).toBeVisible();

  // The provider stand-in refuses mail for this recipient with a server error.
  await page.getByLabel("Work email").fill(uniqueEmail("fail-500"));
  await page.getByRole("button", { name: "Send magic link" }).click(SUBMIT);
  await expect(page).toHaveURL(/\/login\?error=send$/);
  await expect(page.getByText("We could not send the sign-in mail just now. Try again in a minute.")).toBeVisible();
  await expect(page.getByText("Sign-in link on its way", { exact: false })).toHaveCount(0);
  await expect(page.getByLabel("Work email")).toBeVisible();
});

test("signing out ends the session here and in every other browser", async ({ page, browser }) => {
  const email = uniqueEmail("browser");
  await signInWithLink(page, email);

  // A second browser holds a copy of the session cookie (a shared computer, or a stolen cookie).
  const copy = await browser.newContext();
  await copy.addCookies(await page.context().cookies());
  const copyPage = await copy.newPage();
  await copyPage.goto("/dashboard");
  await expect(copyPage.getByRole("heading", { level: 1 })).toContainText("Welcome back");

  await page.getByRole("button", { name: "Sign out" }).click(SUBMIT);
  await expect(page).toHaveURL(new RegExp(`^${TEST.appUrl}/$`));
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login$/);

  await copyPage.goto("/dashboard");
  await expect(copyPage, "the copied session is dead as well").toHaveURL(/\/login$/);
  await copy.close();

  const user = await prisma.user.findUnique({ where: { email } });
  expect(user?.sessionsValidFrom).toBeTruthy();
});

test("on a phone the customer can sign out too", async ({ browser }) => {
  const { user } = await createCustomer({ email: uniqueEmail("browser") });
  const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
  await signIn(context, user.email);
  const page = await context.newPage();
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Welcome back");
  await page.getByRole("button", { name: "Sign out" }).click(SUBMIT);
  await expect(page).toHaveURL(new RegExp(`^${TEST.appUrl}/$`));
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login$/);
  await context.close();
});

test("the mail console opens for staff without errors and keeps mail content out of sight", async ({ browser }) => {
  const context = await browser.newContext();
  // The seeded admin. Do not sign out here: that would end every session of that account.
  await signIn(context, TEST.adminEmail);
  const page = await context.newPage();
  const errors = trackPageErrors(page);
  await page.goto("/admin/email");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("What we mailed, and what did not arrive.");
  await expect(page.getByText("Provider: Resend")).toBeVisible();
  await expect(page.getByRole("button", { name: "Run the mail job now" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Addresses we do not mail." })).toBeVisible();
  await page.getByRole("link", { name: "Failed", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/email\?status=failed$/);
  expect(errors).toEqual([]);
  await context.close();
});
