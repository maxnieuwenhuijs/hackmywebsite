// Stripe decisions without Stripe: which provider is active, what we ask Checkout
// for, where the SDK may be pointed, and what a reported session means for our payment.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TOPUP_KIND,
  buildCheckoutParams,
  evaluateCheckoutSession,
  isTopupSession,
  selectPaymentProvider,
  serverAppUrl,
  sessionPaymentIntentId,
  sessionPaymentRef,
  stripeApiBase,
  stripeConfigured,
} from "../../src/lib/stripe-core.ts";
import { parseStripeForm, signStripePayload, stripeEvent } from "../support/fake-stripe.mjs";

const payment = { id: "pay_1", userId: "user_1", amountCents: 5000, status: "PENDING" };
const paid = (overrides = {}) => ({
  id: "cs_test_1",
  payment_status: "paid",
  currency: "usd",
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

test("what we ask Checkout for: our payment, cards only, US dollars, the amount in cents", () => {
  const params = buildCheckoutParams({ paymentId: "pay_1", userId: "user_1", email: "a@b.test", cents: 25_050, appUrl: "https://app.example.com/" });
  assert.equal(params.mode, "payment");
  assert.deepEqual(params.allowed_payment_method_types, ["card"], "a card payment is final when Checkout completes");
  assert.deepEqual(params.adaptive_pricing, { enabled: false }, "always charged in US dollars");
  assert.equal(params.customer_email, "a@b.test");
  assert.equal(params.client_reference_id, "pay_1");
  assert.equal(params.line_items.length, 1);
  assert.deepEqual(
    { quantity: params.line_items[0].quantity, currency: params.line_items[0].price_data.currency, amount: params.line_items[0].price_data.unit_amount },
    { quantity: 1, currency: "usd", amount: 25_050 },
  );
  const reference = { kind: TOPUP_KIND, paymentId: "pay_1", userId: "user_1", topupCents: "25050" };
  assert.deepEqual(params.metadata, reference);
  assert.deepEqual(params.payment_intent_data.metadata, reference, "the charge carries the same reference for refunds");
  assert.equal(params.success_url, "https://app.example.com/wallet?topup=success&payment=pay_1");
  assert.equal(params.cancel_url, "https://app.example.com/wallet?topup=cancelled&payment=pay_1");
});

test("nothing internal reaches the Checkout page or the receipt", () => {
  const text = JSON.stringify(buildCheckoutParams({ paymentId: "p", userId: "u", email: "a@b.test", cents: 5000, appUrl: "http://x" }));
  assert.doesNotMatch(text, /12\.5|markup|internal|cost/i);
  assert.match(text, /expires 42 days after this top-up/);
});

test("no email, no customer_email", () => {
  const params = buildCheckoutParams({ paymentId: "p", userId: "u", email: "", cents: 5000, appUrl: "http://x" });
  assert.equal("customer_email" in params, false);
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
  refused(paid({ currency: "eur" }), "currency");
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
});

test("fake Stripe helpers: the form parser and the signature format", () => {
  assert.deepEqual(parseStripeForm("a[b]=1&list[0][x]=y&list[1][x]=z&plain=ok"), { a: { b: "1" }, list: [{ x: "y" }, { x: "z" }], plain: "ok" });
  const header = signStripePayload('{"id":"evt_1"}', "whsec_x", 1_700_000_000);
  assert.match(header, /^t=1700000000,v1=[0-9a-f]{64}$/);
  const event = stripeEvent("checkout.session.completed", paid());
  assert.equal(event.object, "event");
  assert.equal(event.data.object.id, "cs_test_1");
});
