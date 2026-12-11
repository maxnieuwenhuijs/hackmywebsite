// Domain ownership in the browser, as a customer and as staff see it, one screen per step:
// add a domain, come back to the same value, verify by DNS, upload a signed authorization
// and have it approved, find the way out of an expired proof, and remove a domain after
// confirming. The role mailbox and a run that waits for a lapsed proof are steps 4 and 12b
// of customer-journey.spec.mjs.

import { expect, test } from "@playwright/test";
import { signIn, trackPageErrors } from "../support/browser.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { hydrated, nextButton, stepHeading } from "../support/journey.mjs";
import { PDF_BYTES, SIGNER, networkReady, publishTxt, verifiedDomainFixture } from "../support/verify.mjs";

test.afterAll(async () => {
  await disconnect();
});

// The shared dev server recompiles whenever anyone saves a file, and several suites run at once.
// An action that normally answers in 200 ms can then take 20 seconds, so waiting for its result is patient.
test.describe.configure({ timeout: 300_000 });
const PATIENT = { timeout: 90_000 };

const flash = (page) => page.locator("[data-flash]");
/** The one-line message the page shows after an action. */
const flashed = (page, text) => expect(flash(page)).toContainText(text, PATIENT);
const panel = (page, host) => page.getByRole("region", { name: `Verification of ${host}` });
/** The screen in view, by its heading. */
const onScreen = (page, heading) => expect(stepHeading(page)).toHaveText(heading, PATIENT);
/** The status chip inside a container: a neutral chip with a coloured dot, marked with its state. */
const chip = (container, state) => container.locator(`[data-state="${state}"]`);

/** Step 1: the domain. Step 2, how to prove it, is in view after it. */
async function addDomain(page, host) {
  await page.goto("/domains?add=1");
  await onScreen(page, "What is your domain?");
  await page.getByLabel("Domain or URL").fill(host);
  await nextButton(page).click();
  await onScreen(page, "How do you prove it is yours?");
  await expect(panel(page, host)).toBeVisible();
}

/** Step 2: one of the five ways to prove it. */
async function chooseMethod(page, host, name) {
  await panel(page, host).getByRole("link", { name }).click();
}

test("a customer adds a domain, comes back later to the same value and verifies it with a DNS record", async ({ page, context }) => {
  const network = await networkReady();
  test.skip(!network.ready, network.reason);
  const errors = trackPageErrors(page);
  const host = uniqueHost("ui");
  await signIn(context, uniqueEmail("ui"));

  await addDomain(page, host);
  await expect(chip(panel(page, host), "pending")).toHaveText("Not verified");
  await chooseMethod(page, host, "DNS record");
  await expect(page.getByTestId("txt-name")).toHaveText(`_hackmywebsite.${host}`);
  const value = (await page.getByTestId("publish-value").innerText()).trim();
  expect(value).toMatch(/^hmw-verify=[0-9a-f]{40}$/);
  expect(page.url()).not.toContain("hmw-verify");

  // Nothing is published yet: the check fails with an explanation, and the value stays what it was.
  await page.getByRole("button", { name: "Check now" }).click();
  await flashed(page, "We found no TXT record at that name yet");
  await expect(page.getByTestId("publish-value")).toHaveText(value);

  // The customer leaves, the DNS change goes live, the customer returns through the list.
  await page.goto("/dashboard");
  await publishTxt(host, [value]);
  await page.goto("/domains");
  await onScreen(page, "Your domains.");
  await page.getByRole("link", { name: "Verify this domain" }).click();
  await onScreen(page, "How do you prove it is yours?");
  await chooseMethod(page, host, "DNS record");
  await expect(page.getByTestId("publish-value")).toHaveText(value);
  await expect(page.getByText("Checked 1 time.")).toBeVisible();
  await page.getByRole("button", { name: "Check now" }).click();

  await onScreen(page, host);
  await expect(chip(panel(page, host), "verified")).toHaveText("Verified");
  await panel(page, host).getByText("Proof on record").click();
  await expect(panel(page, host).getByText(`The TXT record _hackmywebsite.${host} carried your value.`)).toBeVisible();
  await page.goto("/domains");
  await expect(page.getByRole("link", { name: "Proof and renewal" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("a signed authorization is uploaded by the customer and approved by staff", async ({ page, context, browser }) => {
  const errors = trackPageErrors(page);
  const host = uniqueHost("ui");
  const email = uniqueEmail("ui");
  await signIn(context, email);
  await addDomain(page, host);

  await chooseMethod(page, host, "Signed authorization");
  await onScreen(page, "Have the statement signed");
  await expect(panel(page, host).getByRole("link", { name: "Download the statement" })).toBeVisible();
  await hydrated(nextButton(page));
  await nextButton(page).click();
  await onScreen(page, "Who signed it?");
  await page.getByLabel("Name of the signer").fill(SIGNER.signerName);
  await page.getByLabel("Job title").fill(SIGNER.signerTitle);
  await page.getByLabel("Organisation").fill(SIGNER.organisation);
  await page.getByLabel("Business email of the signer").fill(SIGNER.signerEmail);
  await page.getByLabel("Phone of the signer").fill(SIGNER.signerPhone);
  await nextButton(page).click();
  await onScreen(page, "Upload the signed statement");
  await page.getByLabel("Signed statement").setInputFiles({ name: "signed-statement.pdf", mimeType: "application/pdf", buffer: PDF_BYTES });
  await panel(page, host).getByRole("checkbox").check();
  await page.getByRole("button", { name: "Upload for review" }).click();

  await onScreen(page, "Waiting for review");
  await expect(chip(panel(page, host), "review")).toHaveText("In review");
  await expect(panel(page, host)).toContainText("signed-statement.pdf");

  // Staff, in their own browser session.
  const staff = await browser.newContext();
  await signIn(staff, TEST.adminEmail);
  const console_ = await staff.newPage();
  const staffErrors = trackPageErrors(console_);
  await console_.goto("/admin/verifications");
  const row = console_.getByRole("region", { name: "Waiting for review" }).getByRole("row").filter({ hasText: host });
  await expect(row).toContainText(SIGNER.signerName);
  await row.getByRole("link", { name: "Review" }).click();
  const review = console_.getByRole("region", { name: "Signed authorization review" });
  await expect(review).toContainText(email);
  await expect(review).toContainText(SIGNER.organisation);
  await review.getByLabel("How did you confirm the signer?").selectOption("phone");
  await review.getByLabel(/^Note:/).fill("Called the number on the company website and spoke to the signer, who confirmed the statement.");
  await review.getByRole("button", { name: "Approve for 90 days" }).click();
  await flashed(console_, "Signed authorization approved");
  await expect(console_.getByRole("region", { name: "Proof record" })).toContainText("Signed authorization");
  expect(staffErrors).toEqual([]);
  await staff.close();

  await page.reload();
  await expect(chip(panel(page, host), "verified")).toHaveText("Verified");
  await expect(panel(page, host)).toContainText(`Signed by ${SIGNER.signerName}`);
  expect(errors).toEqual([]);
});

test("an expired proof says so and offers the way back", async ({ page, context }) => {
  const errors = trackPageErrors(page);
  const host = uniqueHost("ui");
  const email = uniqueEmail("ui");
  await signIn(context, email);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  await verifiedDomainFixture(user, host, { expiresInDays: -2, verifiedDaysAgo: 92 });

  await page.goto("/domains");
  const card = page.getByRole("region", { name: "Domains in your account" });
  await expect(chip(card, "expired")).toHaveText("Expired");
  await card.getByRole("link", { name: "Verify again" }).click();
  await expect(panel(page, host)).toContainText("The verification expired");
  await expect(panel(page, host)).toContainText("New assessments for this domain cannot start until you verify it again");
  await panel(page, host).getByRole("link", { name: "Verify again" }).click();
  await onScreen(page, "How do you prove it is yours?");
  await chooseMethod(page, host, "DNS record");
  await expect(page.getByRole("button", { name: "Check now" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("a customer removes a domain after confirming, and can add it again", async ({ page, context }) => {
  const errors = trackPageErrors(page);
  const host = uniqueHost("ui");
  await signIn(context, uniqueEmail("ui"));
  await addDomain(page, host);

  // The first click only asks.
  await panel(page, host).getByRole("link", { name: "Remove domain" }).click();
  const question = panel(page, host).getByRole("form", { name: `Remove ${host}` });
  await onScreen(page, `Remove ${host} from your account?`);
  await expect(question).toContainText("We keep the ownership proofs and the authorization records of earlier assessments");

  // Changing one's mind changes nothing.
  await question.getByRole("link", { name: "Keep the domain" }).click();
  await expect(panel(page, host).getByRole("link", { name: "Remove domain" })).toBeVisible(PATIENT);
  await expect(panel(page, host).getByRole("form", { name: `Remove ${host}` })).toHaveCount(0);

  await panel(page, host).getByRole("link", { name: "Remove domain" }).click();
  await panel(page, host).getByRole("button", { name: `Remove ${host}` }).click();
  await flashed(page, "Domain removed. We keep its ownership proofs");
  await expect(panel(page, host)).toHaveCount(0);
  // It was the only one: the page starts again with the first step.
  await onScreen(page, "What is your domain?");

  // Added again: the same name comes back, not verified, ready for a new proof.
  await addDomain(page, host);
  await expect(chip(panel(page, host), "pending")).toHaveText("Not verified");
  expect(errors).toEqual([]);
});
