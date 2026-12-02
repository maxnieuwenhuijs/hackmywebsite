// Stripe decisions without Stripe: which payment provider is active, what a
// Checkout Session must contain, and what a session reported by a webhook means
// for one of our payments. Pure, with type-only imports, so the unit tests load
// this file directly. The calls to Stripe and to the database live in
// stripe-payments.ts.

import type Stripe from "stripe";

type Env = Record<string, string | undefined>;

/** Marks a Checkout Session as a wallet top-up of this portal. */
export const TOPUP_KIND = "hmw_topup";
export const TOPUP_CURRENCY = "usd";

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

/**
 * Everything we ask Stripe for when a customer tops up.
 * Cards only, because a card payment is final when Checkout completes. Adaptive
 * Pricing is switched off so the session is always charged in US dollars and its
 * total can be compared with what we credit.
 */
export function buildCheckoutParams(input: {
  paymentId: string;
  userId: string;
  email: string;
  cents: number;
  appUrl: string;
}): Stripe.Checkout.SessionCreateParams {
  const reference = {
    kind: TOPUP_KIND,
    paymentId: input.paymentId,
    userId: input.userId,
    topupCents: String(input.cents),
  };
  const base = input.appUrl.replace(/\/+$/, "");
  return {
    mode: "payment",
    allowed_payment_method_types: ["card"],
    adaptive_pricing: { enabled: false },
    ...(input.email ? { customer_email: input.email } : {}),
    client_reference_id: input.paymentId,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: TOPUP_CURRENCY,
          unit_amount: input.cents,
          product_data: {
            name: "hackmywebsite.ai account balance",
            description: "Prepaid balance for security assessments. Unused credit expires 42 days after this top-up.",
          },
        },
      },
    ],
    metadata: reference,
    payment_intent_data: { metadata: reference },
    success_url: `${base}/wallet?topup=success&payment=${encodeURIComponent(input.paymentId)}`,
    cancel_url: `${base}/wallet?topup=cancelled&payment=${encodeURIComponent(input.paymentId)}`,
  };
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
