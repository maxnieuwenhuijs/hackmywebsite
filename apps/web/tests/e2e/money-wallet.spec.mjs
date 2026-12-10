// The wallet in a real browser: topping up through Checkout (the fake Stripe server's
// hosted page), coming back before the webhook, cancelling, the paged ledger, a refund
// by staff that the customer then sees, and a card refund that fails at the bank later.

import { expect, test } from "@playwright/test";
import { signIn, trackPageErrors } from "../support/browser.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";
import { ledgerRows, walletFigures } from "../support/journey.mjs";
import { SKIP_NO_CHECKOUT, addLot, assertBooks, fakeSessionFor, fakeStripe, payFakeCheckout, postStripeWebhook, stripeEvent } from "../support/money.mjs";

test.afterAll(async () => {
  await disconnect();
});

async function newCustomer(context, prefix = "money-e2e") {
  const email = uniqueEmail(prefix);
  await signIn(context, email);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  return { email, user };
}

const lotsCard = (page) => page.getByRole("heading", { name: "Credit lots" }).locator("xpath=../..");
const paymentsCard = (page) => page.getByRole("heading", { name: "Payment history" }).locator("xpath=..");

test.describe("wallet: Checkout", () => {
  test.skip(Boolean(SKIP_NO_CHECKOUT), String(SKIP_NO_CHECKOUT));

  test("a top-up goes through the payment page and comes back with the balance", async ({ page, context }) => {
    const { user, email } = await newCustomer(context);
    const errors = trackPageErrors(page);
    await page.goto("/wallet");
    await expect(page.getByText("Secure checkout by Stripe.")).toBeVisible();
    expect(await walletFigures(page)).toEqual({ availableCents: 0, balanceCents: 0, heldCents: 0 });

    await page.getByRole("button", { name: "Add €50.00", exact: true }).click();
    await page.waitForURL(/\/pay\/cs_test_/);
    await expect(page.getByTestId("amount")).toHaveText("€50.00");
    await expect(page.getByTestId("product")).toHaveText("hackmywebsite.ai account balance");
    await expect(page.getByTestId("email")).toHaveText(email);
    expect((await assertBooks(user.id)).balanceCents, "nothing is credited while the customer is on the payment page").toBe(0);

    await payFakeCheckout(page);
    await expect(page).toHaveURL(/\/wallet\?topup=success&payment=[a-z0-9]+$/);
    await expect(page.getByRole("status")).toContainText("Balance added. You can start an assessment now.");
    expect(await walletFigures(page)).toEqual({ availableCents: 5000, balanceCents: 5000, heldCents: 0 });
    expect(await ledgerRows(page)).toEqual([{ kind: "TOPUP", cents: 5000 }]);
    await expect(lotsCard(page)).toContainText("€50.00 left");
    await expect(lotsCard(page)).toContainText("from €50.00 · Card payment");
    await expect(lotsCard(page)).toContainText(/expires \d{2}\/\d{2}\/\d{4}/);
    await expect(paymentsCard(page)).toContainText("€50.00");
    await expect(paymentsCard(page)).toContainText("Paid");
    await expect(paymentsCard(page).getByRole("link", { name: "Receipt" })).toHaveAttribute("href", /\/receipts\/cs_test_/);

    await page.goto("/wallet");
    await expect(page.getByText("Balance added. You can start an assessment now.")).toHaveCount(0);
    expect(await walletFigures(page)).toEqual({ availableCents: 5000, balanceCents: 5000, heldCents: 0 });
    await assertBooks(user.id);
    expect(errors).toEqual([]);
  });

  test("back before the webhook: the balance is there at once and the late webhook adds nothing", async ({ page, context }) => {
    const { user } = await newCustomer(context);
    await page.goto("/wallet");
    await page.getByRole("button", { name: "Add €200.00", exact: true }).click();
    await payFakeCheckout(page, "Pay, webhook late");

    await expect(page.getByRole("status")).toContainText("Balance added. You can start an assessment now.");
    expect(await walletFigures(page)).toEqual({ availableCents: 20_000, balanceCents: 20_000, heldCents: 0 });

    // The webhook arrives about three seconds after the customer is back.
    const payment = await prisma.payment.findFirstOrThrow({ where: { userId: user.id } });
    await expect
      .poll(async () => (await fakeStripe("/__state")).deliveries.filter((delivery) => delivery.body?.paymentId === payment.id && delivery.type === "checkout.session.completed").length, { timeout: 15_000 })
      .toBe(1);
    await page.goto("/wallet");
    expect(await ledgerRows(page)).toEqual([{ kind: "TOPUP", cents: 20_000 }]);
    const state = await assertBooks(user.id);
    expect(state.balanceCents).toBe(20_000);
    expect(state.lots).toHaveLength(1);
  });

  test("while the payment is not confirmed the page says so, refreshes itself and then shows the balance", async ({ page, context }) => {
    const { user } = await newCustomer(context);
    await page.goto("/wallet");
    await page.getByRole("button", { name: "Add €50.00", exact: true }).click();
    await page.waitForURL(/\/pay\/cs_test_/);
    const payment = await prisma.payment.findFirstOrThrow({ where: { userId: user.id } });

    // The customer opens the return address although nothing was paid yet.
    await page.goto(`/wallet?topup=success&payment=${payment.id}`);
    await expect(page.getByRole("status")).toContainText("Confirming your payment with the payment provider. This page refreshes by itself.");
    await expect(page.getByText("Balance added")).toHaveCount(0);
    expect(await walletFigures(page)).toEqual({ availableCents: 0, balanceCents: 0, heldCents: 0 });
    await expect(paymentsCard(page)).toContainText("Not paid yet");
    await page.waitForURL(/attempt=2$/, { timeout: 15_000 });

    // Now the payment succeeds at Stripe. The customer does nothing.
    const session = await fakeSessionFor(payment.id);
    await fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: {} });
    await expect(page.getByRole("status")).toContainText("Balance added. You can start an assessment now.", { timeout: 20_000 });
    expect(await walletFigures(page)).toEqual({ availableCents: 5000, balanceCents: 5000, heldCents: 0 });
    await assertBooks(user.id);
  });

  test("cancelling on the payment page charges nothing and the checkout cannot be paid later", async ({ page, context }) => {
    const { user } = await newCustomer(context);
    await page.goto("/wallet");
    await page.getByRole("button", { name: "Add €50.00", exact: true }).click();
    await page.waitForURL(/\/pay\/cs_test_/);
    const checkoutUrl = page.url();
    await payFakeCheckout(page, "Cancel");

    await expect(page).toHaveURL(/\/wallet\?topup=cancelled&payment=[a-z0-9]+$/);
    await expect(page.getByRole("status")).toContainText("Checkout cancelled. Nothing was charged.");
    expect(await walletFigures(page)).toEqual({ availableCents: 0, balanceCents: 0, heldCents: 0 });
    await expect(paymentsCard(page)).toContainText("Cancelled");
    await expect(page.getByText("No transactions yet.")).toBeVisible();

    await page.goto(checkoutUrl);
    await expect(page.getByText("This session is no longer open.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Pay", exact: true })).toHaveCount(0);
    expect((await assertBooks(user.id)).balanceCents).toBe(0);
  });

  test("pressing the same top-up button again leads back to the checkout that is still open, and paying it credits once", async ({ page, context }) => {
    const { user } = await newCustomer(context);
    const errors = trackPageErrors(page);
    await page.goto("/wallet");
    await page.getByRole("button", { name: "Add €50.00", exact: true }).click();
    await page.waitForURL(/\/pay\/cs_test_/);
    const checkout = page.url();

    // Back to the wallet without paying, and the same button once more.
    await page.goto("/wallet");
    await expect(paymentsCard(page)).toContainText("Not paid yet");
    await page.getByRole("button", { name: "Add €50.00", exact: true }).click();
    await page.waitForURL(/\/pay\/cs_test_/);
    expect(page.url(), "the same checkout, not a second one").toBe(checkout);
    expect(await prisma.payment.count({ where: { userId: user.id } })).toBe(1);

    await payFakeCheckout(page);
    await expect(page.getByRole("status")).toContainText("Balance added. You can start an assessment now.");
    expect(await walletFigures(page)).toEqual({ availableCents: 5000, balanceCents: 5000, heldCents: 0 });
    await expect(paymentsCard(page).getByText("Paid", { exact: true })).toHaveCount(1);
    await expect(paymentsCard(page).getByText("Not paid yet")).toHaveCount(0);
    expect((await assertBooks(user.id)).kinds).toEqual(["TOPUP"]);
    expect(errors).toEqual([]);
  });

  test("a custom amount: below €50 the form does not submit, €250 goes to Checkout for €250.00", async ({ page, context }) => {
    await newCustomer(context);
    await page.goto("/wallet");
    const amount = page.getByLabel("Custom amount (EUR)");
    await amount.fill("49");
    await page.getByRole("button", { name: "Add balance" }).click();
    await expect(page).toHaveURL(/\/wallet$/);
    expect(await amount.evaluate((input) => input.validity.rangeUnderflow), "the browser refuses 49").toBe(true);

    await amount.fill("250");
    await page.getByRole("button", { name: "Add balance" }).click();
    await page.waitForURL(/\/pay\/cs_test_/);
    await expect(page.getByTestId("amount")).toHaveText("€250.00");
  });
});

test.describe("wallet: ledger and refunds", () => {
  test("the ledger pages through its entries, newest first", async ({ page, context }) => {
    const { user } = await newCustomer(context);
    for (let index = 0; index < 23; index++) {
      await addLot(user.id, 5000 + index);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const errors = trackPageErrors(page);
    await page.goto("/wallet");
    const pages = page.getByRole("navigation", { name: "Ledger pages" });
    await expect(pages).toContainText("Page 1 of 2");
    let rows = await ledgerRows(page);
    expect(rows).toHaveLength(20);
    expect(rows[0]).toEqual({ kind: "TOPUP", cents: 5022 });

    await pages.getByRole("link", { name: "Older" }).click();
    await expect(page).toHaveURL(/\/wallet\?ledger=2$/);
    await expect(pages).toContainText("Page 2 of 2");
    rows = await ledgerRows(page);
    expect(rows.map((row) => row.cents)).toEqual([5002, 5001, 5000]);

    await pages.getByRole("link", { name: "Newer" }).click();
    await expect(page).toHaveURL(/\/wallet$/);
    expect(await ledgerRows(page)).toHaveLength(20);
    expect(errors).toEqual([]);
  });

  test("staff refund unused credit and the customer sees it in the ledger", async ({ page, context, browser }) => {
    const { user } = await createCustomer({ email: uniqueEmail("money-e2e"), balanceCents: 20_000 });
    const staff = await browser.newContext();
    await signIn(staff, TEST.adminEmail);
    const console = await staff.newPage();
    const errors = trackPageErrors(console);
    await console.goto(`/admin/payments?q=${encodeURIComponent(user.email)}`);
    await expect(console.getByRole("heading", { level: 1 })).toHaveText("Money in and out.");
    const row = console.getByRole("row").filter({ hasText: user.email });
    await expect(row).toContainText("€200.00");
    await expect(row).toContainText("Paid");

    const refund = console.locator("details").filter({ has: console.getByLabel(`Refund amount for ${user.email}`) });
    await refund.getByText("Refund unused credit", { exact: true }).click();
    await expect(refund).toContainText("This payment did not go through Stripe: the credit is removed, no money is sent.");
    await refund.getByLabel(`Refund amount for ${user.email}`).fill("80");
    await refund.getByLabel("Reason").fill("Customer asked for it");
    await refund.getByRole("button", { name: "Remove credit" }).click();
    await expect(console).toHaveURL(/\/admin\/payments\?ok=refunded$/);
    await expect(console.getByRole("status")).toContainText("Refund done.");
    expect(errors).toEqual([]);
    await staff.close();

    await signIn(context, user.email);
    await page.goto("/wallet");
    expect(await walletFigures(page)).toEqual({ availableCents: 12_000, balanceCents: 12_000, heldCents: 0 });
    expect(await ledgerRows(page)).toEqual([
      { kind: "REFUND", cents: -8000 },
      { kind: "TOPUP", cents: 20_000 },
    ]);
    await expect(page.getByText("Unused credit removed")).toBeVisible();
    await expect(lotsCard(page)).toContainText("€120.00 left");
    await expect(paymentsCard(page)).toContainText("Paid, partly refunded");
    const state = await assertBooks(user.id);
    expect(state.refunds.map((refund) => [refund.amountCents, refund.status])).toEqual([[8000, "succeeded"]]);
  });
});

test.describe("wallet: a card refund that fails later", () => {
  test.skip(Boolean(SKIP_NO_CHECKOUT), String(SKIP_NO_CHECKOUT));

  test("the credit returns to the customer and staff close the case from their queue with a note", async ({ page, context, browser }) => {
    const { user, email } = await newCustomer(context);
    await page.goto("/wallet");
    await page.getByRole("button", { name: "Add €50.00", exact: true }).click();
    await payFakeCheckout(page);
    await expect(page.getByRole("status")).toContainText("Balance added.");
    const payment = await prisma.payment.findFirstOrThrow({ where: { userId: user.id } });

    // Staff send €20 back to the card.
    const staff = await browser.newContext();
    await signIn(staff, TEST.adminEmail);
    const console = await staff.newPage();
    const errors = trackPageErrors(console);
    const filtered = `/admin/payments?q=${encodeURIComponent(email)}`;
    await console.goto(filtered);
    const refund = console.locator("details").filter({ has: console.getByLabel(`Refund amount for ${email}`) });
    await refund.getByText("Refund unused credit", { exact: true }).click();
    await refund.getByLabel(`Refund amount for ${email}`).fill("20");
    await refund.getByLabel("Reason").fill("Customer asked for it");
    await refund.getByRole("button", { name: "Send back to card" }).click();
    await expect(console).toHaveURL(/\/admin\/payments\?ok=refunded$/);

    // Days later the bank returns the money to Stripe, and Stripe tells us.
    const sentBy = async () => (await fakeStripe("/__state")).refunds.find((entry) => entry.metadata?.paymentId === payment.id);
    await expect.poll(async () => Boolean(await sentBy())).toBe(true);
    const failed = await postStripeWebhook({ event: stripeEvent("refund.failed", { ...(await sentBy()), status: "failed", failure_reason: "expired_or_canceled_card" }) });
    expect(failed.body.result).toBe("refund-failed");

    await console.goto(filtered);
    const queue = console.getByRole("region", { name: "Card refunds that did not arrive" });
    const item = queue.getByRole("listitem").filter({ hasText: email });
    await expect(item).toContainText(`€20.00 refund to ${email}`);
    await expect(item).toContainText(
      "Stripe accepted this refund and reported later that it failed. Stripe said: expired or canceled card. €20.00 is back in the wallet and the customer was told.",
    );
    await expect(console.getByText("A refund of this top-up to the card failed before, so it cannot be sent to that card again.")).toBeVisible();
    await expect(console.getByRole("button", { name: "Send back to card" })).toHaveCount(0);

    // What was done has to be written down: the browser does not submit an empty note.
    await item.getByRole("button", { name: "Mark handled" }).click();
    expect(await item.getByLabel("What was done").evaluate((input) => input.validity.valueMissing)).toBe(true);
    await expect(console).toHaveURL(new RegExp(`${filtered.replace("?", "\\?")}$`));
    await item.getByLabel("What was done").fill("Paid back by bank transfer");
    await item.getByRole("button", { name: "Mark handled" }).click();
    await expect(console).toHaveURL(/\/admin\/payments\?ok=refund-handled$/);
    await expect(console.getByRole("status")).toContainText("Marked as handled. Your note is in the audit log.");
    await console.goto(filtered);
    await expect(queue.getByRole("listitem").filter({ hasText: email })).toHaveCount(0);
    expect(errors).toEqual([]);
    await staff.close();

    // The customer has the credit back, with the reason in the ledger.
    await page.goto("/wallet");
    expect(await walletFigures(page)).toEqual({ availableCents: 5000, balanceCents: 5000, heldCents: 0 });
    expect(await ledgerRows(page)).toEqual([
      { kind: "ADJUSTMENT", cents: 2000 },
      { kind: "REFUND", cents: -2000 },
      { kind: "TOPUP", cents: 5000 },
    ]);
    await expect(page.getByText("Refund could not be sent: credit returned")).toBeVisible();
    await expect(paymentsCard(page)).toContainText("Paid");
    const state = await assertBooks(user.id);
    expect(state.refunds.map((entry) => [entry.amountCents, entry.status])).toEqual([[2000, "failed_handled"]]);
  });
});
