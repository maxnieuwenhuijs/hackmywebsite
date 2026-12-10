// Every checkbox on the site is larger than the browser's own and answers a tick with a short
// movement, so nobody gives a consent without noticing (src/app/globals.css). Looked at on the
// public home page and on the order page, where the consent to a test is given.

import { expect, test } from "@playwright/test";
import { signIn, trackPageErrors } from "../support/browser.mjs";
import { disconnect } from "../support/db.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";
import { chooseTest } from "../support/journey.mjs";

test.afterAll(async () => {
  await disconnect();
});

const BLUE = "rgb(37, 99, 235)";
const WHITE = "rgb(255, 255, 255)";
/** The tick is the ::after of the box: scaled away at rest, at full size once ticked. */
const tickScale = (box) => box.evaluate((element) => new DOMMatrixReadOnly(getComputedStyle(element, "::after").transform).a);

async function looksUnticked(box) {
  await expect(box).toHaveCSS("width", "20px");
  await expect(box).toHaveCSS("height", "20px");
  await expect(box).toHaveCSS("background-color", WHITE);
  expect(await tickScale(box)).toBe(0);
}

async function looksTicked(box) {
  await expect(box).toBeChecked();
  await expect(box).toHaveCSS("background-color", BLUE);
  await expect.poll(() => tickScale(box), "the tick settles at its full size").toBe(1);
}

test("the checkbox on the home page is 20 pixels, fills blue when ticked and moves while it does", async ({ page }) => {
  const errors = trackPageErrors(page);
  await page.goto("/");
  const box = page.locator("#pricing-elite");
  await box.scrollIntoViewIfNeeded();
  await looksUnticked(box);
  // The movement: the tick springs in and a ring fades out around the box.
  expect(await box.evaluate((element) => getComputedStyle(element, "::after").transitionProperty)).toBe("transform");
  await box.check();
  expect(await box.evaluate((element) => getComputedStyle(element).transitionProperty)).toContain("box-shadow");
  await looksTicked(box);
  await box.uncheck();
  await expect(box).toHaveCSS("background-color", WHITE);
  expect(errors).toEqual([]);
});

test("the consent boxes on the order page are the same, and stay still for people who asked for less motion", async ({ page, context }) => {
  const customer = await createCustomer({ email: uniqueEmail("tick"), balanceCents: 50_000, verifiedDomain: true, reportKeyPassphrase: "correct horse battery staple" });
  await signIn(context, customer.user.email);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await chooseTest(page, { host: customer.domain.hostname });
  const consent = page.locator('input[name="consent"]');
  await looksUnticked(consent);
  expect(await consent.evaluate((element) => getComputedStyle(element).transitionDuration)).toBe("0s");
  await consent.check();
  await looksTicked(consent);
  // A label that is clicked ticks the box too, and the browser still asks for a required one.
  await consent.uncheck();
  await page.getByText("I own the selected domain or I am authorized to act for its owner.", { exact: false }).click();
  await expect(consent).toBeChecked();
  expect(await consent.evaluate((element) => element.required && element.validity.valid)).toBe(true);
});
