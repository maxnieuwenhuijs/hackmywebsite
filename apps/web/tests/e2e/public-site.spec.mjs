// The public site as a visitor uses it: the package of a price card travels to the sign-in form,
// the Elite switch changes the prices and the footnote, the film can be skipped, a page that does
// not exist answers in the visitor's language, and no page loads anything from another site.

import { expect, test } from "@playwright/test";
import { trackPageErrors, trackPolicy } from "../support/browser.mjs";

const PHONE = { width: 375, height: 812 };

test("a price card starts a test with its package, and the sign-in form is on the first screen of a phone", async ({ page }) => {
  const errors = trackPageErrors(page);
  await page.goto("/");
  // The hero leads to the packages, not to a sign-in form.
  await page.locator("[data-hero-packages]").click();
  await expect(page.locator("#pricing")).toBeInViewport();

  await page.locator('[data-start-package="PENTEST"]').click();
  await expect(page).toHaveURL(/\/login\?next=/);
  expect(new URL(page.url()).searchParams.get("next")).toBe("/assessments/new?tier=PENTEST");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Start your first test.");
  const picked = page.locator('[data-picked-package="PENTEST"]');
  await expect(picked).toContainText("Your package");
  await expect(picked).toContainText("Pentest");
  await expect(picked).toContainText("€990");
  // "Change" goes back to the prices.
  await expect(picked.getByRole("link", { name: "Change" })).toHaveAttribute("href", "/#pricing");

  // On a phone the package and the form come first: nobody scrolls past an explanation to find the field.
  await page.setViewportSize(PHONE);
  await page.reload();
  const field = page.locator('input[name="email"]');
  await expect(field).toBeVisible();
  const box = await field.boundingBox();
  expect(box.y + box.height).toBeLessThan(PHONE.height);
  expect((await page.locator('[data-picked-package="PENTEST"]').boundingBox()).y).toBeLessThan(box.y);
  expect(errors).toEqual([]);
});

test("the Elite switch changes the price cards, their Start buttons and the footnote together", async ({ page }) => {
  const errors = trackPageErrors(page);
  await page.goto("/#pricing");
  const note = page.locator("[data-clean-note]");
  const plain = page.locator('[data-start-package="PENTEST"]');
  const elite = page.locator('[data-start-package="PENTEST-elite"]');
  await expect(plain).toBeVisible();
  await expect(elite).toBeHidden();
  await expect(note.locator("span:visible")).toHaveText("* If we find nothing, you pay only: Quick scan €50 · Pentest €125 · Deep €275. The rest goes back to your balance.");

  await page.locator("#pricing-elite").check();
  await expect(plain).toBeHidden();
  await expect(elite).toBeVisible();
  await expect(elite).toHaveAttribute("href", "/start?package=pentest&premium=1");
  // The footnote names the amounts of the Elite agents, not those of the standard ones.
  await expect(note.locator("span:visible")).toHaveText("* If we find nothing, you pay only: Quick scan €100 · Pentest €170 · Deep €390. The rest goes back to your balance.");

  await elite.click();
  await expect(page).toHaveURL(/\/login\?next=/);
  expect(new URL(page.url()).searchParams.get("next")).toBe("/assessments/new?tier=PENTEST&premium=1");
  await expect(page.locator('[data-picked-package="PENTEST"]')).toContainText("Pentest Elite");
  expect(errors).toEqual([]);
});

for (const [name, viewport] of [["a desktop", { width: 1280, height: 800 }], ["a phone", PHONE]]) {
  test(`the film of the homepage can be skipped on ${name}`, async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.setViewportSize(viewport);
    await page.goto("/");
    // Scroll into the film: the button appears with it.
    await page.locator("#how").scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, window.innerHeight * 1.5));
    const skip = page.locator("[data-skip-film]");
    await expect(skip).toBeVisible();
    await expect(skip).toHaveText(/Skip/);
    await skip.click();
    // The section after the film starts at the top of the screen.
    await expect.poll(async () => page.evaluate(() => Math.round(document.getElementById("how").nextElementSibling.getBoundingClientRect().top)), { timeout: 10_000 }).toBeLessThanOrEqual(2);
    await expect.poll(async () => page.evaluate(() => Math.round(document.getElementById("how").nextElementSibling.getBoundingClientRect().top))).toBeGreaterThanOrEqual(-2);
    // The film and its buttons are behind the visitor now.
    await expect(skip).not.toBeInViewport();
    expect(errors).toEqual([]);
  });
}

test("a page that does not exist answers in the language of its address, with the menu and a way back", async ({ page }) => {
  const response = await page.goto("/nl/deze-pagina-bestaat-niet");
  expect(response.status()).toBe(404);
  await expect(page.locator("html")).toHaveAttribute("lang", "nl");
  await expect(page).toHaveTitle("Deze pagina is niet gevonden | hackmywebsite.ai");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Deze pagina is niet gevonden.");
  // The menu of the site is there, in Dutch, and the button under the message leads to the Dutch homepage.
  await expect(page.getByRole("navigation").getByRole("link", { name: "Prijzen" })).toHaveAttribute("href", "/nl#pricing");
  await expect(page.getByRole("link", { name: "Terug naar de site" })).toHaveAttribute("href", "/nl");

  // Without a language in the address the visitor's own language decides: English here.
  expect((await page.goto("/this-page-does-not-exist")).status()).toBe(404);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("This page could not be found.");
  await expect(page).toHaveTitle("This page could not be found | hackmywebsite.ai");
});

test("the public pages load nothing from another site and break no rule of the policy", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = trackPageErrors(page);
  const policy = trackPolicy(page);
  await policy.ready;

  // The homepage from top to bottom: the film, the 3D scene, the price cards, the guides.
  await page.goto("/nl");
  await page.waitForLoadState("networkidle");
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let top = 0; top < height; top += 1400) {
    await page.evaluate((y) => window.scrollTo(0, y), top);
    await page.waitForTimeout(250);
  }
  expect(await policy.found(), "the homepage").toEqual([]);

  // The language picker draws a flag per language, from this site.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator("header button[aria-haspopup]").first().click();
  const flags = page.locator("img[data-testid='circle-country-flag']");
  await expect.poll(async () => flags.count()).toBeGreaterThanOrEqual(31);
  await expect.poll(async () => flags.evaluateAll((images) => images.filter((image) => !image.complete || !image.naturalWidth).length)).toBe(0);
  for (const source of await flags.evaluateAll((images) => images.map((image) => image.getAttribute("src")))) expect(source).toMatch(/^\/flags\/v1\/[a-z]{2}\.svg$/);
  expect(await policy.found(), "the language picker").toEqual([]);

  // The fonts are the site's own files: the text font, the title font and the icons.
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...new Set([...document.fonts].filter((font) => font.status === "loaded").map((font) => font.family.replaceAll('"', "")))];
  });
  for (const family of ["Inter", "Fraunces", "Material Symbols Outlined"]) expect(fonts).toContain(family);

  for (const path of ["/", "/login", "/start?package=pentest", "/guides", "/sample-report", "/intel", "/referral", "/pricing", "/abuse", "/legal/terms", "/legal/privacy", "/legal/cookies", "/legal/referral-terms", "/ru", "/el", "/ar", "/ja", "/hi"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    expect(await policy.found(), path).toEqual([]);
  }
  expect(errors).toEqual([]);
});
