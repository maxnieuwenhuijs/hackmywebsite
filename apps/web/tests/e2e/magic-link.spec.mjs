// The real sign-in: the login page mails a magic link and the customer opens it.
// Every other spec uses the dev credentials provider (signIn helper) instead.

import { expect, test } from "@playwright/test";
import { disconnect, prisma } from "../support/db.mjs";
import { uniqueEmail } from "../support/factories.mjs";
import { waitForMail } from "../support/mail.mjs";
import { ownNetworkAddress, signInLinkFrom } from "../support/mail-area.mjs";

test.afterAll(async () => {
  await disconnect();
});

// A button that submits a form waits for the server's answer. Several suites share this stack, so give
// those clicks the navigation timeout instead of the short default for actions.
const SUBMIT = { timeout: 60_000 };

test("1. sign in for real: the magic link from the mail opens the dashboard", async ({ page, browser }) => {
  // Sign-in requests are limited per network address. Give this run its own, as a proxy would.
  await ownNetworkAddress(page.context());
  const email = uniqueEmail("magic");
  const since = Date.now();

  await page.goto("/login");
  await page.getByLabel("Work email").fill(email);
  // With a mail provider configured the form always mails a link, also where the local shortcut is switched on.
  await page.getByRole("button", { name: "Send magic link" }).click(SUBMIT);
  await expect(page).toHaveURL(/\/login\?sent=1$/);
  await expect(page.getByText("A sign-in link is on its way", { exact: false })).toBeVisible();

  const message = await waitForMail({ to: email, since });
  const link = signInLinkFrom(message);
  expect(link, "the mail carries the sign-in link").toBeTruthy();

  // The link opens a confirmation page. Nothing is used up until the customer presses the button,
  // so a mail scanner that fetches the link first does not burn it.
  await page.goto(link);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Confirm sign-in");
  await expect(page.getByText(email)).toBeVisible();
  await page.getByRole("button", { name: "Sign in" }).click(SUBMIT);

  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Welcome back");
  await expect(page.getByText("0 of 3 done")).toBeVisible();
  const user = await prisma.user.findUnique({ where: { email }, include: { wallet: true } });
  expect(user?.emailVerified, "the address counts as verified").toBeTruthy();
  expect(user?.wallet, "the wallet exists from the first sign-in").toBeTruthy();

  // The link works once.
  const second = await browser.newContext();
  const other = await second.newPage();
  await other.goto(link);
  await expect(other).toHaveURL(/\/login\?error=Verification$/);
  await expect(other.getByText("That sign-in link is no longer valid.")).toBeVisible();
  await second.close();
});
