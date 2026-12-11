// Stripe decisions without Stripe: which payment provider is active, what a
// Checkout Session must contain, and what a session reported by a webhook means
// for one of our payments. Pure, with type-only imports, so the unit tests load
// this file directly. The calls to Stripe and to the database live in
// stripe-payments.ts.

import type Stripe from "stripe";

type Env = Record<string, string | undefined>;

/**
 * Marks a Checkout Session of this portal. Every payment is credited to the wallet first: a top-up, and also
 * the payment of one test (fixed packages, test-orders.ts), whose session carries the order in `orderId`.
 */
export const TOPUP_KIND = "hmw_topup";
/** Every checkout is in euros (the packages of packages.ts). */
export const TOPUP_CURRENCY = "eur";

export function stripeKeys(env: Env = process.env): { secretKey: string; webhookSecret: string } {
  return { secretKey: (env.STRIPE_SECRET_KEY || "").trim(), webhookSecret: (env.STRIPE_WEBHOOK_SECRET || "").trim() };
}

/**
 * Checkout is only offered when both secrets are present. With the API key alone
 * a customer could pay and never be credited, because the webhook could not be verified.
 */
export function stripeConfigured(env: Env = process.env): boolean {
  const keys = stripeKeys(env);
  return Boolean(keys.secretKey && keys.webhookSecret);
}

export type PaymentProvider = "stripe" | "dev" | "none";

/** Stripe when it is configured. The local dev provider only without Stripe and only when its switch is honoured. */
export function selectPaymentProvider(input: { stripeConfigured: boolean; devPayments: boolean }): PaymentProvider {
  if (input.stripeConfigured) return "stripe";
  return input.devPayments ? "dev" : "none";
}

export type StripeApiBase = { protocol: "http" | "https"; host: string; port: string };

/**
 * A custom API address (STRIPE_API_BASE) points the SDK at a local stand-in for tests.
 * It is honoured only for a test key on a local deployment, so a live key can never
 * be sent anywhere but Stripe.
 */
export function stripeApiBase(input: { apiBase?: string; secretKey: string; local: boolean }): StripeApiBase | null {
  const raw = (input.apiBase || "").trim();
  if (!raw || !input.local || !input.secretKey.startsWith("sk_test_")) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const protocol = url.protocol === "https:" ? "https" : "http";
    return { protocol, host: url.hostname, port: url.port || (protocol === "https" ? "443" : "80") };
  } catch {
    return null;
  }
}

/**
 * The public address of the app for links that Stripe sends the customer back to:
 * AUTH_URL, then NEXT_PUBLIC_APP_URL, as .env.example says. Read at run time: AUTH_URL
 * is set per environment, while a NEXT_PUBLIC value is frozen into the build.
 */
export function serverAppUrl(env: Env = process.env): string {
  const raw = (env.AUTH_URL || env["NEXT_PUBLIC_APP_URL"] || "http://localhost:3000").trim();
  return raw.replace(/\/+$/, "");
}

/** The test a checkout pays for, when it is not a top-up (test-orders.ts). Its names are in the customer's language. */
export type CheckoutTest = {
  orderId: string;
  /** "Pentest of example.com": the line item, so the invoice names the test. */
  label: string;
  /** The package, for the line's description: "Pentest". */
  packageName: string;
  host: string;
};

/** The languages of the site that Stripe's payment page has too. In any other, the page follows the customer's browser. */
const CHECKOUT_LANGUAGES = "bg cs da de el en es et fi fr hr hu it ja ko lt lv nb nl pl pt ro ru sk sl sv tr zh".split(" ");

/**
 * Everything we ask Stripe for when a customer tops up, or pays for one test.
 * Cards only, because a card payment is final when Checkout completes. Adaptive
 * Pricing is switched off so the session is always charged in euros and its
 * total can be compared with what we credit.
 *
 * VAT and the invoice (S3f) are Stripe's: the session belongs to the account's own Stripe
 * Customer, Stripe Tax adds the VAT on top of the amount (the price is tax-exclusive, so the
 * wallet is credited the amount itself), a business can enter its VAT number, and Stripe issues
 * the invoice of the payment. Checkout saves the address, the name and the VAT number entered
 * there on the customer, which Stripe Tax needs and the next checkout starts with.
 *
 * With `test` the session pays for exactly one test at its package price: its one line names the
 * test ("Pentest of example.com"), so each test has an invoice of its own, and the customer comes
 * back to the page of that order (/orders/<id>), which queues the test when the webhook has not yet.
 */
export function buildCheckoutParams(input: {
  paymentId: string;
  userId: string;
  cents: number;
  appUrl: string;
  /** The account's Stripe Customer (User.stripeCustomerId). */
  customerId: string;
  test?: CheckoutTest;
  /** The customer's language, and the texts of "checkout" in it (messages/<language>.json). */
  locale: string;
  t: (key: string, values?: Record<string, string>) => string;
}): Stripe.Checkout.SessionCreateParams {
  const reference: Record<string, string> = {
    kind: TOPUP_KIND,
    paymentId: input.paymentId,
    userId: input.userId,
    topupCents: String(input.cents),
    ...(input.test ? { orderId: input.test.orderId } : {}),
  };
  const base = input.appUrl.replace(/\/+$/, "");
  const { test, t } = input;
  const product = test
    ? { name: test.label, description: t("testDescription", { package: test.packageName, host: test.host }) }
    : { name: t("balanceName"), description: t("balanceDescription") };
  const back = test
    ? {
        success_url: `${base}/orders/${encodeURIComponent(test.orderId)}?checkout=success`,
        cancel_url: `${base}/orders/${encodeURIComponent(test.orderId)}?checkout=cancelled`,
      }
    : {
        success_url: `${base}/wallet?topup=success&payment=${encodeURIComponent(input.paymentId)}`,
        cancel_url: `${base}/wallet?topup=cancelled&payment=${encodeURIComponent(input.paymentId)}`,
      };
  return {
    // Set in Stripe Checkout Studio.
    ui_mode: "hosted_page",
    billing_address_collection: "auto",
    phone_number_collection: { enabled: false },
    automatic_tax: { enabled: true },
    allow_promotion_codes: false,
    submit_type: "auto",
    integration_identifier: "hosted_web_0001",
    origin_context: "web",
    locale: CHECKOUT_LANGUAGES.includes(input.locale) ? input.locale : "auto",
    mode: "payment",
    allowed_payment_method_types: ["card"],
    adaptive_pricing: { enabled: false },
    // One Stripe Customer per account (S3f). Stripe refuses customer_email next to it: the email is the customer's.
    customer: input.customerId,
    customer_update: { address: "auto", name: "auto" },
    // A business enters its VAT number here. Stripe checks it before the payment, and Stripe Tax applies the
    // EU reverse charge to a valid one. A number Stripe refuses never reaches us.
    tax_id_collection: { enabled: true },
    // Stripe issues the invoice of the payment: its number, its PDF and keeping it are Stripe's.
    invoice_creation: {
      enabled: true,
      invoice_data: {
        description: test ? t("invoiceTest", { test: test.label }) : t("invoiceBalance"),
        metadata: reference,
        custom_fields: [{ name: t("reference"), value: input.paymentId }],
        rendering_options: { amount_tax_display: "exclude_tax" },
      },
    },
    client_reference_id: input.paymentId,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: TOPUP_CURRENCY,
          unit_amount: input.cents,
          // VAT comes on top of the amount, whatever the default of the Stripe account says.
          tax_behavior: "exclusive",
          product_data: product,
        },
      },
    ],
    metadata: reference,
    payment_intent_data: { metadata: reference },
    ...back,
  } as Stripe.Checkout.SessionCreateParams;
}

/** The parts of a Checkout Session we look at. A real Stripe session and the test stand-in both fit. */
export type SessionLike = {
  id?: string | null;
  payment_status?: string | null;
  currency?: string | null;
  amount_total?: number | null;
  client_reference_id?: string | null;
  payment_intent?: string | { id?: string } | null;
  metadata?: Record<string, string | undefined> | null;
  /** The invoice Stripe issued for the payment (invoice_creation, S3f). */
  invoice?: string | { id?: string } | null;
};

export type PaymentLike = { id: string; userId: string; amountCents: number; status: string };

export type SessionDecision =
  | { action: "credit" }
  | { action: "wait"; reason: "unpaid" }
  | { action: "ignore"; reason: "not-ours" | "unknown-session" }
  | { action: "reject"; reason: "user-mismatch" | "amount-mismatch" | "underpaid" | "no-payment" | "currency" };

/** True when the session was created by this portal for a top-up. */
export function isTopupSession(session: SessionLike): boolean {
  return session.metadata?.kind === TOPUP_KIND;
}

/** Our payment id as the session carries it, or null. */
export function sessionPaymentRef(session: SessionLike): string | null {
  const fromMetadata = session.metadata?.paymentId;
  if (typeof fromMetadata === "string" && fromMetadata) return fromMetadata;
  if (isTopupSession(session) && typeof session.client_reference_id === "string" && session.client_reference_id) {
    return session.client_reference_id;
  }
  return null;
}

export function sessionPaymentIntentId(session: SessionLike): string | null {
  const value = session.payment_intent;
  if (typeof value === "string" && value) return value;
  if (value && typeof value === "object" && typeof value.id === "string" && value.id) return value.id;
  return null;
}

/** The id of the invoice Stripe issued for a paid session, or null (none yet, or a session from before invoices). */
export function sessionInvoiceId(session: SessionLike): string | null {
  const value = session.invoice;
  if (typeof value === "string" && value) return value;
  if (value && typeof value === "object" && typeof value.id === "string" && value.id) return value.id;
  return null;
}

/**
 * What to do with a session that Stripe reports as completed.
 *
 * The amount and the account come from our own payment row. The session only has to
 * agree with it: same account, same amount, actually paid. Anything else is refused,
 * and a session that is not ours is left alone.
 */
export function evaluateCheckoutSession(session: SessionLike, payment: PaymentLike | null): SessionDecision {
  if (!payment) {
    return { action: "ignore", reason: isTopupSession(session) ? "unknown-session" : "not-ours" };
  }
  const metadata = session.metadata || {};
  if (metadata.userId !== undefined && metadata.userId !== payment.userId) return { action: "reject", reason: "user-mismatch" };
  if (metadata.topupCents !== undefined && metadata.topupCents !== String(payment.amountCents)) {
    return { action: "reject", reason: "amount-mismatch" };
  }
  if (session.payment_status === "no_payment_required") return { action: "reject", reason: "no-payment" };
  if (session.payment_status !== "paid") return { action: "wait", reason: "unpaid" };
  const currency = (session.currency || "").toLowerCase();
  if (currency && currency !== TOPUP_CURRENCY) return { action: "reject", reason: "currency" };
  if (typeof session.amount_total === "number" && session.amount_total < payment.amountCents) {
    return { action: "reject", reason: "underpaid" };
  }
  return { action: "credit" };
}
