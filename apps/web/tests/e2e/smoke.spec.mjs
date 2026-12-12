// Proves the browser layer of the test stack works: Chrome starts, public pages
// render without console errors, and an injected session reaches the portal.

import { expect, test } from "@playwright/test";
import { signIn, trackPageErrors } from "../support/browser.mjs";
import { uniqueEmail } from "../support/factories.mjs";

test("the homepage renders and the agent cards respond to a click", async ({ page }) => {
  const errors = trackPageErrors(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Have your website tested by AI agents");
  await page.getByRole("button", { name: "Injector" }).click();
  await expect(page.getByRole("button", { name: "Injector" })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("region", { name: "Injector" })).toContainText("The stress tester");
  expect(errors).toEqual([]);
});

test("the sample report renders", async ({ page }) => {
  const errors = trackPageErrors(page);
  await page.goto("/sample-report");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("PixelDrop");
  expect(errors).toEqual([]);
});

test("a signed-in customer sees the dashboard", async ({ page, context }) => {
  const errors = trackPageErrors(page);
  await signIn(context, uniqueEmail("smoke"));
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Welcome back");
  await expect(page.getByText("Getting started")).toBeVisible();
  expect(errors).toEqual([]);
});
