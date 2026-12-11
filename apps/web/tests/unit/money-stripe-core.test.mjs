// Stripe decisions without Stripe: which provider is active, what we ask Checkout
// for, where the SDK may be pointed, and what a reported session means for our payment.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { LOCALES } from "../../src/i18n/config.ts";
import { createTranslator } from "../../src/i18n/core.ts";
import {
  TOPUP_KIND,
  buildCheckoutParams,
  evaluateCheckoutSession,
  isTopupSession,
  selectPaymentProvider,
  serverAppUrl,
  sessionInvoiceId,
  sessionPaymentIntentId,
  sessionPaymentRef,
  stripeApiBase,
  stripeConfigured,
} from "../../src/lib/stripe-core.ts";
import { parseStripeForm, signStripePayload, stripeEvent } from "../support/fake-stripe.mjs";

const payment = { id: "pay_1", userId: "user_1", amountCents: 5000, status: "PENDING" };
const texts = Object.fromEntries(LOCALES.map((locale) => [locale, JSON.parse(fs.readFileSync(new URL(`../../messages/${locale}.json`, import.meta.url), "utf8"))]));
/** The language of a checkout, as stripe-payments.ts passes it. */
const speaking = (locale) => ({ locale, t: createTranslator(locale, texts[locale], texts.en, "checkout") });
const paid = (overrides = {}) => ({
  id: "cs_test_1",
  payment_status: "paid",
  currency: "eur",
  amount_total: 5000,
  client_reference_id: "pay_1",
  payment_intent: "pi_test_1",
  metadata: { kind: TOPUP_KIND, paymentId: "pay_1", userId: "user_1", topupCents: "5000" },
  ...overrides,
});

test("Checkout needs the API key and the webhook secret together", () => {
  assert.equal(stripeConfigured({ STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_x" }), true);
  assert.equal(stripeConfigured({ STRIPE_SECRET_KEY: "sk_test_x" }), false, "no webhook secret: a payment could never be credited");
  assert.equal(stripeConfigured({ STRIPE_WEBHOOK_SECRET: "whsec_x" }), false);
  assert.equal(stripeConfigured({ STRIPE_SECRET_KEY: "  ", STRIPE_WEBHOOK_SECRET: "whsec_x" }), false);
  assert.equal(stripeConfigured({}), false);
});

test("provider: Stripe when configured, the dev provider only without it, else none", () => {
  assert.equal(selectPaymentProvider({ stripeConfigured: true, devPayments: false }), "stripe");
  assert.equal(selectPaymentProvider({ stripeConfigured: true, devPayments: true }), "stripe", "the dev provider never replaces Stripe");
  assert.equal(selectPaymentProvider({ stripeConfigured: false, devPayments: true }), "dev");
  assert.equal(selectPaymentProvider({ stripeConfigured: false, devPayments: false }), "none");
});

test("a custom API address is honoured only for a test key on a local deployment", () => {
  const base = "http://127.0.0.1:3198";
  assert.deepEqual(stripeApiBase({ apiBase: base, secretKey: "sk_test_x", local: true }), { protocol: "http", host: "127.0.0.1", port: "3198" });
  assert.deepEqual(stripeApiBase({ apiBase: "https://stripe.internal.test", secretKey: "sk_test_x", local: true }), {
    protocol: "https",
    host: "stripe.internal.test",
    port: "443",
  });
  assert.equal(stripeApiBase({ apiBase: base, secretKey: "sk_live_x", local: true }), null, "never for a live key");
  assert.equal(stripeApiBase({ apiBase: base, secretKey: "rk_live_x", local: true }), null);
  assert.equal(stripeApiBase({ apiBase: base, secretKey: "sk_test_x", local: false }), null, "never on a real host");
  assert.equal(stripeApiBase({ apiBase: "", secretKey: "sk_test_x", local: true }), null);
  assert.equal(stripeApiBase({ apiBase: "not a url", secretKey: "sk_test_x", local: true }), null);
  assert.equal(stripeApiBase({ apiBase: "ftp://127.0.0.1", secretKey: "sk_test_x", local: true }), null);
});

test("the return address is read at run time and has no trailing slash", () => {
  assert.equal(serverAppUrl({ AUTH_URL: "https://app.example.com/", NEXT_PUBLIC_APP_URL: "http://localhost:3123" }), "https://app.example.com");
  assert.equal(serverAppUrl({ APP_URL: "https://stray.example", AUTH_URL: "https://b.example" }), "https://b.example", "only the documented variables are read");
  assert.equal(serverAppUrl({ APP_URL: "https://stray.example" }), "http://localhost:3000", "a variable nobody documents never decides where customers are sent");
  assert.equal(serverAppUrl({ AUTH_URL: " https://b.example// " }), "https://b.example");
  assert.equal(serverAppUrl({ NEXT_PUBLIC_APP_URL: "http://localhost:3123" }), "http://localhost:3123");
  assert.equal(serverAppUrl({}), "http://localhost:3000");
});

test("what we ask Checkout for: our payment, cards only, euros, the amount in cents", () => {
  const params = buildCheckoutParams({ ...speaking("en"), paymentId: "pay_1", userId: "user_1", cents: 25_050, appUrl: "https://app.example.com/", customerId: "cus_1" });
  assert.equal(params.mode, "payment");
  assert.deepEqual(params.allowed_payment_method_types, ["card"], "a card payment is final when Checkout completes");
  assert.deepEqual(params.adaptive_pricing, { enabled: false }, "always charged in euros");
  assert.equal(params.customer, "cus_1");
  assert.equal(params.client_reference_id, "pay_1");
  assert.equal(params.line_items.length, 1);
  assert.deepEqual(
    { quantity: params.line_items[0].quantity, currency: params.line_items[0].price_data.currency, amount: params.line_items[0].price_data.unit_amount },
    { quantity: 1, currency: "eur", amount: 25_050 },
  );
  const reference = { kind: TOPUP_KIND, paymentId: "pay_1", userId: "user_1", topupCents: "25050" };
  assert.deepEqual(params.metadata, reference);
  assert.deepEqual(params.payment_intent_data.metadata, reference, "the charge carries the same reference for refunds");
  assert.equal(params.success_url, "https://app.example.com/wallet?topup=success&payment=pay_1");
  assert.equal(params.cancel_url, "https://app.example.com/wallet?topup=cancelled&payment=pay_1");
});

test("the checkout of one test: exactly its price in euros, one line that names the test, back to the order", () => {
  const order = { orderId: "ord_1", label: "Pentest of example.com", packageName: "Pentest", host: "example.com" };
  const params = buildCheckoutParams({ ...speaking("en"), paymentId: "pay_1", userId: "user_1", cents: 99_000, appUrl: "https://app.example.com/", customerId: "cus_1", test: order });
  assert.deepEqual(
    params.line_items.map((item) => [item.quantity, item.price_data.currency, item.price_data.unit_amount, item.price_data.tax_behavior, item.price_data.product_data.name]),
    [[1, "eur", 99_000, "exclusive", "Pentest of example.com"]],
  );
  assert.match(params.line_items[0].price_data.product_data.description, /Pentest package of hackmywebsite\.ai for example\.com/);
  const reference = { kind: TOPUP_KIND, paymentId: "pay_1", userId: "user_1", topupCents: "99000", orderId: "ord_1" };
  assert.deepEqual(params.metadata, reference);
  assert.deepEqual(params.payment_intent_data.metadata, reference);
  assert.deepEqual(params.invoice_creation.invoice_data.metadata, reference, "the invoice carries the order too");
  assert.equal(params.invoice_creation.invoice_data.description, "Security test on hackmywebsite.ai: Pentest of example.com.");
  assert.equal(params.success_url, "https://app.example.com/orders/ord_1?checkout=success");
  assert.equal(params.cancel_url, "https://app.example.com/orders/ord_1?checkout=cancelled");
  assert.doesNotMatch(JSON.stringify(params), /12\.5|markup|internal|cost|42 days/i, "nothing internal, and no credit expiry on a test");
});

test("nothing internal reaches the Checkout page, the receipt or the invoice", () => {
  const text = JSON.stringify(buildCheckoutParams({ ...speaking("en"), paymentId: "p", userId: "u", cents: 5000, appUrl: "http://x", customerId: "cus_1" }));
  assert.doesNotMatch(text, /12\.5|markup|internal|cost/i);
  assert.match(text, /expires 42 days after this top-up/);
});

test("the payment page and the invoice are in the customer's language", () => {
  const order = { orderId: "ord_1", label: "Pentest van example.com", packageName: "Pentest", host: "example.com" };
  const params = buildCheckoutParams({ ...speaking("nl"), paymentId: "pay_1", userId: "user_1", cents: 99_000, appUrl: "https://app.example.com", customerId: "cus_1", test: order });
  assert.equal(params.locale, "nl");
  assert.equal(params.line_items[0].price_data.product_data.name, "Pentest van example.com");
  assert.equal(params.line_items[0].price_data.product_data.description, "Het pakket Pentest van hackmywebsite.ai voor example.com: één test voor een vaste prijs. De test start zodra de betaling is bevestigd.");
  assert.equal(params.invoice_creation.invoice_data.description, "Beveiligingstest via hackmywebsite.ai: Pentest van example.com.");

  for (const locale of LOCALES) {
    const own = buildCheckoutParams({ ...speaking(locale), paymentId: "pay_1", userId: "user_1", cents: 5_000, appUrl: "https://app.example.com", customerId: "cus_1" });
    // Stripe has no payment page in these three, and refuses a language it does not know.
    assert.equal(own.locale, ["uk", "hi", "ar"].includes(locale) ? "auto" : locale);
    assert.match(own.line_items[0].price_data.product_data.description, /42/, `${locale}: when the credit expires`);
    const [field] = own.invoice_creation.invoice_data.custom_fields;
    assert.ok(field.name.length <= 40, `${locale}: Stripe takes 40 characters`);
    if (locale !== "en") assert.notEqual(field.name, "Payment reference", locale);
  }
});

test("VAT and the invoice are Stripe's (S3f): the account's customer, tax on top, VAT numbers, an invoice of the payment", () => {
  const params = buildCheckoutParams({ ...speaking("en"), paymentId: "pay_1", userId: "user_1", cents: 10_000, appUrl: "https://app.example.com", customerId: "cus_1" });
  const reference = { kind: TOPUP_KIND, paymentId: "pay_1", userId: "user_1", topupCents: "10000" };
  assert.equal(params.customer, "cus_1", "one Stripe Customer per account, reused");
  assert.equal("customer_email" in params, false, "Stripe refuses customer_email next to customer");
  assert.deepEqual(params.customer_update, { address: "auto", name: "auto" }, "the address reaches Stripe Tax and the customer; tax ID collection needs the name");
  assert.deepEqual(params.automatic_tax, { enabled: true }, "Stripe Tax computes the VAT");
  assert.deepEqual(params.tax_id_collection, { enabled: true }, "a business can enter its VAT number");
  assert.equal(params.line_items[0].price_data.tax_behavior, "exclusive", "VAT comes on top: the wallet is credited the amount itself");
  assert.equal(params.invoice_creation.enabled, true, "Stripe issues the invoice of the payment");
  assert.deepEqual(params.invoice_creation.invoice_data.metadata, reference, "the invoice carries our reference");
  assert.deepEqual(params.invoice_creation.invoice_data.custom_fields, [{ name: "Payment reference", value: "pay_1" }]);
  assert.deepEqual(params.invoice_creation.invoice_data.rendering_options, { amount_tax_display: "exclude_tax" });
});

test("a paid session that agrees with our payment is credited", () => {
  assert.deepEqual(evaluateCheckoutSession(paid(), payment), { action: "credit" });
  assert.deepEqual(evaluateCheckoutSession(paid({ amount_total: 6050 }), payment), { action: "credit" }, "tax on top is fine");
});

test("a session that is completed but not paid waits", () => {
  assert.deepEqual(evaluateCheckoutSession(paid({ payment_status: "unpaid" }), payment), { action: "wait", reason: "unpaid" });
  assert.deepEqual(evaluateCheckoutSession(paid({ payment_status: undefined }), payment), { action: "wait", reason: "unpaid" });
});

test("a session that disagrees with our payment is refused", () => {
  const refused = (session, reason) => assert.deepEqual(evaluateCheckoutSession(session, payment), { action: "reject", reason });
  refused(paid({ metadata: { ...paid().metadata, userId: "user_2" } }), "user-mismatch");
  refused(paid({ metadata: { ...paid().metadata, topupCents: "500000" } }), "amount-mismatch");
  refused(paid({ amount_total: 100 }), "underpaid");
  refused(paid({ currency: "usd" }), "currency");
  refused(paid({ payment_status: "no_payment_required" }), "no-payment");
});

test("a session we do not know is left alone", () => {
  assert.deepEqual(evaluateCheckoutSession(paid(), null), { action: "ignore", reason: "unknown-session" });
  assert.deepEqual(evaluateCheckoutSession({ id: "cs_other", payment_status: "paid", metadata: { order: "42" } }, null), {
    action: "ignore",
    reason: "not-ours",
  });
  assert.deepEqual(evaluateCheckoutSession({ id: "cs_other", payment_status: "paid", metadata: null }, null), { action: "ignore", reason: "not-ours" });
});

test("reading our reference and the payment intent from a session", () => {
  assert.equal(isTopupSession(paid()), true);
  assert.equal(isTopupSession({ metadata: { kind: "other" } }), false);
  assert.equal(sessionPaymentRef(paid()), "pay_1");
  assert.equal(sessionPaymentRef({ client_reference_id: "pay_9", metadata: { kind: TOPUP_KIND } }), "pay_9");
  assert.equal(sessionPaymentRef({ client_reference_id: "someone-elses-order", metadata: {} }), null, "a foreign reference is not ours");
  assert.equal(sessionPaymentIntentId(paid()), "pi_test_1");
  assert.equal(sessionPaymentIntentId(paid({ payment_intent: { id: "pi_obj" } })), "pi_obj");
  assert.equal(sessionPaymentIntentId(paid({ payment_intent: null })), null);
  assert.equal(sessionInvoiceId(paid({ invoice: "in_1" })), "in_1");
  assert.equal(sessionInvoiceId(paid({ invoice: { id: "in_obj" } })), "in_obj");
  assert.equal(sessionInvoiceId(paid()), null, "a session from before invoices names none");
});

test("fake Stripe helpers: the form parser and the signature format", () => {
  assert.deepEqual(parseStripeForm("a[b]=1&list[0][x]=y&list[1][x]=z&plain=ok"), { a: { b: "1" }, list: [{ x: "y" }, { x: "z" }], plain: "ok" });
  const header = signStripePayload('{"id":"evt_1"}', "whsec_x", 1_700_000_000);
  assert.match(header, /^t=1700000000,v1=[0-9a-f]{64}$/);
  const event = stripeEvent("checkout.session.completed", paid());
  assert.equal(event.object, "event");
  assert.equal(event.data.object.id, "cs_test_1");
});
