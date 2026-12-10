// A new test, the report key and the proof of a domain go step by step, one screen per step. This is about the
// steps themselves: Next and Back, the browser's own back button and a reload, the keyboard and a phone. What each
// step does is tested with its subject (runs-customer, sealed-delivery, verify-domains, customer-journey).

import { expect, test } from "@playwright/test";
import { signIn, trackPageErrors } from "../support/browser.mjs";
import { disconnect } from "../support/db.mjs";
import { createCustomer, createVerifiedDomain, unique, uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { backButton, hydrated, nextButton, stepHeading } from "../support/journey.mjs";
import { runCustomer } from "../support/runs.mjs";

test.afterAll(async () => {
  await disconnect();
});

// The dev server compiles a page on its first use.
test.describe.configure({ timeout: 180_000 });
const PATIENT = { timeout: 45_000 };

/** The screen in view: its question, and where it stands. */
async function onStep(page, heading, count) {
  await expect(stepHeading(page)).toHaveText(heading, PATIENT);
  await expect(page.locator("[data-step-count]")).toHaveText(count);
}

/** Next, once the page answers to it. */
async function next(page) {
  await hydrated(nextButton(page));
  await nextButton(page).click();
}

test("a new test: Back, the browser's back button and a reload keep what was chosen", async ({ page, context }) => {
  const { user } = await runCustomer({ prefix: "steps-new", signIn: false });
  const host = uniqueHost("steps");
  await createVerifiedDomain(user.id, host);
  await signIn(context, user.email);
  const errors = trackPageErrors(page);
  const site = page.getByRole("radio", { name: host });
  const deep = page.locator('[data-package="DEEP"] input');
  const consent = page.locator('input[name="consent"]');
  const language = page.locator('select[name="language"]');

  // Two sites, so none is chosen: without an answer there is no next step.
  await page.goto("/assessments/new");
  await onStep(page, "Which site do we test?", "Step 1 of 3");
  await next(page);
  expect(await site.evaluate((element) => element.validity.valueMissing)).toBe(true);
  await onStep(page, "Which site do we test?", "Step 1 of 3");
  await site.check();
  await next(page);

  await onStep(page, "Which package?", "Step 2 of 3");
  await expect(stepHeading(page), "a screen reader starts at the question").toBeFocused();
  await deep.check();
  await deep.press("Enter");

  await onStep(page, "Agree and start", "Step 3 of 3");
  await expect(page.locator("[data-summary]")).toContainText(host);
  await expect(page.locator('button[data-start="DEEP"]')).toBeVisible();
  await expect(language, "the report opens on the language of the site").toHaveValue("en");
  await language.selectOption("de");
  await consent.check();
  await page.reload();
  await onStep(page, "Agree and start", "Step 3 of 3");
  await expect(page.locator("[data-summary]")).toContainText(host);
  await expect(page.locator('button[data-start="DEEP"]')).toBeVisible();
  await expect(language).toHaveValue("de");
  await expect(consent, "an agreement is never filled in for the customer").not.toBeChecked();

  await page.goBack();
  await onStep(page, "Which package?", "Step 2 of 3");
  await expect(deep).toBeChecked();
  await page.goForward();
  await onStep(page, "Agree and start", "Step 3 of 3");
  await backButton(page).click();
  await onStep(page, "Which package?", "Step 2 of 3");
  await backButton(page).click();
  await onStep(page, "Which site do we test?", "Step 1 of 3");
  await expect(site).toBeChecked();

  // An address cannot skip a question.
  await page.goto("/assessments/new?step=3");
  await onStep(page, "Which site do we test?", "Step 1 of 3");
  expect(errors).toEqual([]);
});

test("the report key: the passphrase is in the page and nowhere else", async ({ page, context }) => {
  const passphrase = unique("lantern-orchard-velvet");
  await signIn(context, uniqueEmail("steps-key"));
  const errors = trackPageErrors(page);
  const sent = [];
  page.on("request", (request) => sent.push(`${request.method()} ${request.url()} ${request.postData() ?? ""}`));
  const addresses = [];
  page.on("framenavigated", (frame) => addresses.push(frame.url()));
  const first = page.getByLabel("Passphrase", { exact: true });
  const second = page.getByLabel("Repeat passphrase");

  await page.goto("/report-key");
  await onStep(page, "Create your report passphrase", "Step 1 of 3");
  await hydrated(nextButton(page));
  await first.fill(passphrase);
  await first.press("Enter");
  await onStep(page, "Repeat passphrase", "Step 2 of 3");
  await expect(stepHeading(page)).toBeFocused();

  // Back still has it. A reload does not: it was nowhere else.
  await page.goBack();
  await onStep(page, "Create your report passphrase", "Step 1 of 3");
  await expect(first).toHaveValue(passphrase);
  await next(page);
  await onStep(page, "Repeat passphrase", "Step 2 of 3");
  await page.reload();
  await onStep(page, "Create your report passphrase", "Step 1 of 3");
  await expect(first).toHaveValue("");

  await hydrated(nextButton(page));
  await first.fill(passphrase);
  await first.press("Enter");
  await onStep(page, "Repeat passphrase", "Step 2 of 3");
  await second.fill(passphrase);
  await second.press("Enter");

  // The key is there: no way back to making it, and the recovery kit is still to be saved after a reload.
  await onStep(page, "Save your recovery kit", "Step 3 of 3");
  await expect(backButton(page)).toHaveCount(0);
  await page.reload();
  await onStep(page, "Save your recovery kit", "Step 3 of 3");

  expect(sent.filter((line) => line.startsWith("POST") && line.includes("/api/report-key"))).toHaveLength(1);
  for (const line of sent) expect(line, "not in a request").not.toContain(passphrase);
  for (const address of addresses) expect(address, "not in an address").not.toContain(passphrase);
  const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state, document.cookie]));
  expect(kept, "not in the storage of the browser").not.toContain(passphrase);
  expect(errors).toEqual([]);
});

test("a domain: the list comes first, and every step has an address of its own", async ({ page, context }) => {
  const { user, domain } = await createCustomer({ email: uniqueEmail("steps-domain"), verifiedDomain: true });
  await signIn(context, user.email);
  const errors = trackPageErrors(page);
  const name = page.getByLabel("Domain or URL");
  const host = uniqueHost("steps");

  await page.goto("/domains");
  await expect(stepHeading(page)).toHaveText("Your domains.");
  await expect(page.getByRole("region", { name: "Domains in your account" })).toContainText(domain.hostname);
  await page.getByRole("link", { name: "Add domain" }).click();
  await onStep(page, "What is your domain?", "Step 1 of 3");

  // A refusal keeps what was typed.
  await hydrated(nextButton(page));
  await name.fill("10.0.0.1");
  await nextButton(page).click();
  await expect(page.locator("[data-flash]")).toContainText("IP addresses are not accepted.", PATIENT);
  await expect(name).toHaveValue("10.0.0.1");
  await name.fill(host);
  await nextButton(page).click();

  await onStep(page, "How do you prove it is yours?", "Step 2 of 3");
  await page.getByRole("link", { name: "DNS record" }).click();
  await onStep(page, "DNS record", "Step 3 of 3");
  await expect(stepHeading(page)).toBeFocused();
  await page.reload();
  await onStep(page, "DNS record", "Step 3 of 3");
  await page.goBack();
  await onStep(page, "How do you prove it is yours?", "Step 2 of 3");
  await page.goForward();
  await onStep(page, "DNS record", "Step 3 of 3");
  await backButton(page).click();
  await onStep(page, "How do you prove it is yours?", "Step 2 of 3");
  await backButton(page).click();
  await expect(stepHeading(page)).toHaveText("Your domains.", PATIENT);
  for (const hostname of [domain.hostname, host]) await expect(page.getByRole("region", { name: "Domains in your account" })).toContainText(hostname);
  expect(errors).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("the big button of a step is in view, and nothing scrolls sideways", async ({ page, context }) => {
    const { user } = await runCustomer({ prefix: "steps-phone", signIn: false });
    await signIn(context, user.email);
    const button = page.locator('[data-step-screen] button[type="submit"]').filter({ visible: true });
    const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

    await page.goto("/assessments/new");
    for (const [heading, count] of [
      ["Which site do we test?", "Step 1 of 3"],
      ["Which package?", "Step 2 of 3"],
      ["Agree and start", "Step 3 of 3"],
    ]) {
      await onStep(page, heading, count);
      await expect(button).toHaveCount(1);
      await expect(button).toBeInViewport({ ratio: 1 });
      expect(await sideways(), heading).toBeLessThanOrEqual(0);
      if (heading !== "Agree and start") await next(page);
    }
  });

  test("a tick box that was forgotten comes into view, above the big button", async ({ page, context }) => {
    const { user } = await runCustomer({ prefix: "steps-forgotten", signIn: false });
    await signIn(context, user.email);
    await page.goto("/assessments/new?tier=DEEP&step=3");
    await onStep(page, "Agree and start", "Step 3 of 3");
    const start = page.locator('button[data-start="DEEP"]');
    const forgotten = page.locator('input[name="consentDeep"]');
    await hydrated(start);
    await page.locator('input[name="consent"]').check();
    await start.click();
    await expect(forgotten).toBeFocused();
    const room = async () => (await start.boundingBox()).y - (await forgotten.boundingBox()).y;
    await expect.poll(room, "the button does not cover the box").toBeGreaterThan(20);
    await expect(forgotten).toBeInViewport({ ratio: 1 });
  });
});

test.describe("for a visitor who asked for less motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  test("a new step does not move in", async ({ page, context }) => {
    const { user } = await runCustomer({ prefix: "steps-still", signIn: false });
    await signIn(context, user.email);
    await page.goto("/assessments/new");
    await next(page);
    await onStep(page, "Which package?", "Step 2 of 3");
    const screen = page.locator('[data-step-screen="package"]');
    expect(await screen.evaluate((element) => getComputedStyle(element).animationName)).toBe("none");
  });
});
