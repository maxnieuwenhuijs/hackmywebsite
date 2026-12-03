import Stripe from "stripe";
import type { Payment } from "@prisma/client";
import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { devFlag, isLocalDeployment } from "@/lib/dev-flags";
import { notify } from "@/lib/notifications";
import { formatUsd } from "@/lib/pricing";
import {
  TOPUP_KIND,
  buildCheckoutParams,
  evaluateCheckoutSession,
  selectPaymentProvider,
  serverAppUrl,
  sessionPaymentIntentId,
  sessionPaymentRef,
  stripeApiBase,
  stripeConfigured,
  stripeKeys,
} from "@/lib/stripe-core";
import type { PaymentProvider, SessionLike } from "@/lib/stripe-core";
import {
  annotatePayment,
  applyDispute,
  applyProviderRefund,
  creditPayment,
  failPayment,
  failRefund,
  openTopupPayment,
  refundPayment,
  settleRefund,
  type ApprovalClaim,
} from "@/lib/wallet";

// Stripe Checkout for wallet top-ups.
//
// A top-up is credited by the webhook, never by the browser coming back. Our own
// Payment row is written before the session exists and is the source of truth for
// who is credited and how much: a session only has to agree with it and be paid.
// Every state change of a payment goes through wallet.ts, under the wallet lock.

/** Which provider the wallet uses right now. */
export function paymentProvider(): PaymentProvider {
  return selectPaymentProvider({ stripeConfigured: stripeConfigured(), devPayments: devFlag("ALLOW_DEV_PAYMENTS") });
}

/** True when Checkout can be offered: the API key and the webhook secret are both set. */
export function stripeEnabled() {
  return stripeConfigured();
}

function stripeClient(): Stripe {
  const { secretKey } = stripeKeys();
  if (!secretKey) throw new Error("Stripe is not configured");
  const base = stripeApiBase({ apiBase: process.env.STRIPE_API_BASE, secretKey, local: isLocalDeployment() });
  if (!base && process.env.HMW_TEST_STACK === "1") {
    // The automated test stack talks to a local stand-in only.
    throw new Error("The test stack must not call Stripe: set STRIPE_API_BASE together with an sk_test_ key");
  }
  if (!base) return new Stripe(secretKey);
  return new Stripe(secretKey, { host: base.host, port: base.port, protocol: base.protocol, maxNetworkRetries: 0, telemetry: false });
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function placeholder(providerId: string) {
  return providerId.startsWith("pending_");
}

// ------------------------------------------------------------------ checkout

/** How long an open checkout of the same amount is offered again instead of a new one. */
const CHECKOUT_REUSE_MS = 10 * 60 * 1000;

/**
 * The address of an earlier checkout of this customer when it can still be paid, or
 * null. The press that opened it may still be talking to Stripe, so its session is
 * waited for briefly. Stripe is asked whether the session is still open: one that was
 * paid, cancelled or has expired is never offered again.
 */
async function openCheckoutUrl(stripe: Stripe, paymentId: string): Promise<string | null> {
  let payment: Payment | null = null;
  for (let attempt = 0; attempt < 20; attempt++) {
    payment = await prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.status !== "PENDING") return null;
    if (!placeholder(payment.providerId)) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!payment || placeholder(payment.providerId)) return null;
  try {
    const session = await stripe.checkout.sessions.retrieve(payment.providerId);
    return session.status === "open" && session.url ? session.url : null;
  } catch {
    return null;
  }
}

/**
 * Start a top-up: write our payment, create the Checkout Session for it and return
 * the address to send the customer to. A checkout of the same amount that this customer
 * opened in the last ten minutes and that is still open is offered again instead.
 * Throws when Stripe refuses or cannot be reached; the payment is then closed as FAILED
 * and nothing can be charged.
 */
export async function createStripeTopup(input: { userId: string; email: string; cents: number }): Promise<string> {
  if (!stripeConfigured()) throw new Error("Stripe is not configured");
  const stripe = stripeClient();
  // A second press on the button, or a double click: when this customer opened a checkout
  // for the same amount in the last few minutes and it can still be paid, they go back to
  // that one. One checkout, one line in the payment history, no risk of paying twice.
  let opened = await openTopupPayment({ userId: input.userId, cents: input.cents, provider: "stripe", reuseWithinMs: CHECKOUT_REUSE_MS });
  if (opened.reused) {
    const open = await openCheckoutUrl(stripe, opened.payment.id);
    if (open) return open;
    opened = await openTopupPayment({ userId: input.userId, cents: input.cents, provider: "stripe", reuseWithinMs: 0 });
  }
  const payment = opened.payment;
  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.create(
      buildCheckoutParams({
        paymentId: payment.id,
        userId: input.userId,
        email: input.email,
        cents: input.cents,
        appUrl: serverAppUrl(),
      }),
      { idempotencyKey: `hmw-topup-${payment.id}` },
    );
    if (!session.url) throw new Error("Stripe did not return a checkout address");
  } catch (error) {
    await failPayment({ paymentId: payment.id, reason: "checkout_not_created" }).catch(() => undefined);
    throw error;
  }
  // One statement (updateMany): nothing can get between a read and this write.
  await prisma.payment.updateMany({
    where: { id: payment.id },
    data: { providerId: session.id, raw: { checkoutUrl: session.url, checkoutExpiresAt: session.expires_at ?? null } },
  });
  return session.url;
}

// ----------------------------------------------------------- session results

export type SessionOutcome = {
  result: "credited" | "duplicate" | "waiting" | "ignored" | "rejected" | "closed";
  reason?: string;
  paymentId?: string;
};

async function paymentForSession(session: SessionLike): Promise<Payment | null> {
  const ref = sessionPaymentRef(session);
  if (ref) {
    const byRef = await prisma.payment.findUnique({ where: { id: ref } });
    if (byRef && byRef.provider === "stripe") return byRef;
  }
  if (!session.id) return null;
  const bySession = await prisma.payment.findUnique({ where: { providerId: session.id } });
  return bySession && bySession.provider === "stripe" ? bySession : null;
}

async function reject(payment: Payment, session: SessionLike, reason: string): Promise<SessionOutcome> {
  await audit({
    actor: "system",
    action: "stripe.session.rejected",
    target: `payment:${payment.id}`,
    userId: payment.userId,
    meta: { reason, sessionId: session.id ?? null, paymentStatus: session.payment_status ?? null },
    ip: null,
    userAgent: null,
  });
  return { result: "rejected", reason, paymentId: payment.id };
}

/** A session that Stripe reports as completed or paid: credit it when it is ours, agrees with our payment and is paid. */
async function applyCompletedSession(session: SessionLike, eventId: string | null): Promise<SessionOutcome> {
  const payment = await paymentForSession(session);
  const decision = evaluateCheckoutSession(session, payment);
  if (!payment || decision.action === "ignore") {
    if (decision.action === "ignore" && decision.reason === "unknown-session") {
      await audit({
        actor: "system",
        action: "stripe.session.unknown",
        target: `stripe:${String(session.id ?? "session").slice(0, 150)}`,
        meta: { paymentRef: sessionPaymentRef(session) },
        ip: null,
        userAgent: null,
      });
    }
    return { result: "ignored", reason: decision.action === "ignore" ? decision.reason : "not-ours" };
  }
  // One payment, one session: a second session that names the same payment is not it.
  if (session.id && !placeholder(payment.providerId) && payment.providerId !== session.id) {
    return reject(payment, session, "session-mismatch");
  }
  if (decision.action === "reject") return reject(payment, session, decision.reason);
  if (decision.action === "wait") return { result: "waiting", reason: decision.reason, paymentId: payment.id };

  const credit = await creditPayment({
    paymentId: payment.id,
    paymentIntentId: sessionPaymentIntentId(session),
    raw: {
      checkoutUrl: null,
      sessionId: session.id ?? null,
      ...(eventId ? { eventId } : {}),
      amountTotal: session.amount_total ?? null,
      currency: session.currency ?? null,
      paidAt: new Date().toISOString(),
    },
  });
  if (!credit.credited) return { result: "duplicate", paymentId: payment.id };
  // Only the one call that moved the payment from PENDING to PAID gets here, so a second
  // delivery of the webhook, or a re-sync next to it, never tells the customer twice.
  await notify({
    userId: payment.userId,
    kind: "topup",
    title: "Balance added",
    body: `${formatUsd(payment.amountCents)} was added to your balance. Unused credit expires after 42 days.`,
    href: "/wallet",
    email: true,
  }).catch((error) => console.error(`[stripe] top-up notice failed: ${message(error)}`));
  return { result: "credited", paymentId: payment.id };
}

/** A session that ended without a payment: expired, or the delayed payment failed. */
async function closeSession(session: SessionLike, reason: string): Promise<SessionOutcome> {
  const payment = await paymentForSession(session);
  if (!payment) return { result: "ignored", reason: "not-ours" };
  const closed = await failPayment({ paymentId: payment.id, reason });
  return { result: closed.changed ? "closed" : "duplicate", reason, paymentId: payment.id };
}

async function paymentForCharge(input: { paymentIntentId: string | null; metadata?: Record<string, string> | null }): Promise<Payment | null> {
  if (input.paymentIntentId) {
    const byIntent = await prisma.payment.findUnique({ where: { paymentIntentId: input.paymentIntentId } });
    if (byIntent) return byIntent;
  }
  const metadata = input.metadata || {};
  if (metadata.kind === TOPUP_KIND && metadata.paymentId) {
    const byRef = await prisma.payment.findUnique({ where: { id: metadata.paymentId } });
    if (byRef && byRef.provider === "stripe") return byRef;
  }
  return null;
}

function intentId(value: string | { id?: string } | null | undefined): string | null {
  if (typeof value === "string" && value) return value;
  if (value && typeof value === "object" && typeof value.id === "string" && value.id) return value.id;
  return null;
}

// ------------------------------------------------------------------- webhook

export type WebhookAnswer = { status: number; body: Record<string, unknown> };

/**
 * Handle one Stripe webhook delivery. The answer tells Stripe what to do next:
 * 200 for everything that was understood (including events that are not ours and
 * events we refuse to act on, so they are not retried for days), 400 for a bad
 * signature, 500 when our side failed and a retry will help.
 */
export async function handleStripeWebhook(rawBody: string, signature: string | null): Promise<WebhookAnswer> {
  const { webhookSecret } = stripeKeys();
  if (!webhookSecret) return { status: 503, body: { error: "Stripe webhook is not configured" } };
  let event: Stripe.Event;
  try {
    event = Stripe.webhooks.constructEvent(rawBody, signature || "", webhookSecret);
  } catch {
    return { status: 400, body: { error: "Invalid signature" } };
  }

  try {
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        const outcome = await applyCompletedSession(event.data.object, event.id);
        return { status: 200, body: { received: true, ...outcome } };
      }
      case "checkout.session.async_payment_failed": {
        const outcome = await closeSession(event.data.object, "payment_failed");
        return { status: 200, body: { received: true, ...outcome } };
      }
      case "checkout.session.expired": {
        const outcome = await closeSession(event.data.object, "checkout_expired");
        return { status: 200, body: { received: true, ...outcome } };
      }
      case "charge.succeeded": {
        const charge = event.data.object;
        const payment = await paymentForCharge({ paymentIntentId: intentId(charge.payment_intent), metadata: charge.metadata });
        if (!payment) return { status: 200, body: { received: true, result: "ignored" } };
        await annotatePayment({
          paymentId: payment.id,
          paymentIntentId: intentId(charge.payment_intent),
          receiptUrl: charge.receipt_url,
          raw: { chargeId: charge.id },
        });
        return { status: 200, body: { received: true, result: "noted", paymentId: payment.id } };
      }
      case "charge.refunded": {
        const charge = event.data.object;
        const payment = await paymentForCharge({ paymentIntentId: intentId(charge.payment_intent), metadata: charge.metadata });
        if (!payment) return { status: 200, body: { received: true, result: "ignored" } };
        const applied = await applyProviderRefund({
          paymentId: payment.id,
          cumulativeRefundedCents: charge.amount_refunded,
          providerRef: charge.id,
        });
        return { status: 200, body: { received: true, result: "refund", paymentId: payment.id, ...applied } };
      }
      case "refund.failed":
      case "refund.updated":
      case "charge.refund.updated": {
        // A refund that Stripe accepted and could not deliver after all: the money is back
        // with us, so the credit goes back to the customer. The "updated" events are read
        // too, because which of the three an account is sent depends on how the endpoint
        // is set up.
        const refund = event.data.object;
        if (refund.status !== "failed" && refund.status !== "canceled") {
          return { status: 200, body: { received: true, result: "ignored", reason: "refund-not-failed" } };
        }
        const metadata = refund.metadata || {};
        const payment = await paymentForCharge({ paymentIntentId: intentId(refund.payment_intent), metadata });
        if (!payment) return { status: 200, body: { received: true, result: "ignored" } };
        const ours = metadata.kind === TOPUP_KIND && metadata.paymentId === payment.id && metadata.refundId ? metadata.refundId : null;
        const failed = await failRefund({
          paymentId: payment.id,
          refundId: ours,
          amountCents: refund.amount,
          providerRefundId: refund.id,
          detail: refund.failure_reason || refund.status,
        });
        return {
          status: 200,
          body: {
            received: true,
            result: !failed.changed ? "duplicate" : failed.matched ? "refund-failed" : "refund-failed-unrecorded",
            paymentId: payment.id,
            restoredCents: failed.restoredCents,
          },
        };
      }
      case "charge.dispute.created":
      case "charge.dispute.closed": {
        const dispute = event.data.object;
        const payment = await paymentForCharge({ paymentIntentId: intentId(dispute.payment_intent) });
        if (!payment) return { status: 200, body: { received: true, result: "ignored" } };
        const outcome =
          event.type === "charge.dispute.created"
            ? "opened"
            : dispute.status === "won" || dispute.status === "warning_closed"
              ? "won"
              : dispute.status === "lost"
                ? "lost"
                : null;
        if (!outcome) return { status: 200, body: { received: true, result: "ignored", reason: "dispute-still-open" } };
        const applied = await applyDispute({ paymentId: payment.id, amountCents: dispute.amount, outcome, disputeId: dispute.id });
        return { status: 200, body: { received: true, result: `dispute-${outcome}`, paymentId: payment.id, ...applied } };
      }
      default:
        return { status: 200, body: { received: true, result: "ignored" } };
    }
  } catch (error) {
    console.error(`[stripe] webhook ${event.type} failed: ${message(error)}`);
    return { status: 500, body: { error: "Webhook handling failed" } };
  }
}

// -------------------------------------------------- re-sync, cancel, refunds

/**
 * Ask Stripe what became of a payment and bring ours in line: credit it when it was
 * paid, close it when the session expired. For a webhook that never arrived, and for
 * the moment a customer comes back from Checkout before the webhook did.
 */
export async function resyncStripePayment(paymentId: string): Promise<SessionOutcome & { status: string }> {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.provider !== "stripe") return { result: "ignored", reason: "not-stripe", status: payment?.status ?? "missing" };
  if (payment.status !== "PENDING") return { result: "duplicate", paymentId, status: payment.status };
  if (placeholder(payment.providerId)) return { result: "waiting", reason: "no-session", paymentId, status: payment.status };
  const session = await stripeClient().checkout.sessions.retrieve(payment.providerId);
  const outcome = session.status === "expired" ? await closeSession(session, "checkout_expired") : await applyCompletedSession(session, null);
  const after = await prisma.payment.findUnique({ where: { id: paymentId }, select: { status: true } });
  return { ...outcome, status: after?.status ?? payment.status };
}

/**
 * The customer came back from Checkout without paying. Close the session at Stripe so
 * it cannot be paid later, and close our payment. When Stripe says the session is no
 * longer open, it may have been paid after all: then it is credited instead.
 */
export async function cancelStripeCheckout(input: { paymentId: string; userId: string }): Promise<"cancelled" | "paid" | "unchanged"> {
  const payment = await prisma.payment.findFirst({ where: { id: input.paymentId, userId: input.userId, provider: "stripe" } });
  if (!payment) return "unchanged";
  if (payment.status === "PAID") return "paid";
  if (payment.status !== "PENDING" || placeholder(payment.providerId)) return "unchanged";
  try {
    await stripeClient().checkout.sessions.expire(payment.providerId);
  } catch {
    const outcome = await resyncStripePayment(payment.id).catch(() => null);
    return outcome?.status === "PAID" ? "paid" : "unchanged";
  }
  await failPayment({ paymentId: payment.id, reason: "cancelled_by_customer" });
  return "cancelled";
}

const STALE_AFTER_MS = 25 * 60 * 60 * 1000;

/**
 * Payments that are still pending a day after their checkout started. A Checkout
 * Session lives 24 hours, so by now Stripe knows the outcome even if its webhook never
 * reached us: ask, then credit the paid ones and close the rest. Part of the `credits` job.
 */
export async function reconcileStalePayments(limit = 25): Promise<{ checked: number; credited: number; closed: number; errors: number }> {
  const summary = { checked: 0, credited: 0, closed: 0, errors: 0 };
  if (!stripeConfigured()) return summary;
  const stale = await prisma.payment.findMany({
    where: { provider: "stripe", status: "PENDING", createdAt: { lt: new Date(Date.now() - STALE_AFTER_MS) } },
    orderBy: { createdAt: "asc" },
    take: Math.max(1, Math.min(200, limit)),
    select: { id: true, providerId: true },
  });
  for (const payment of stale) {
    summary.checked += 1;
    try {
      if (placeholder(payment.providerId)) {
        if ((await failPayment({ paymentId: payment.id, reason: "checkout_not_created" })).changed) summary.closed += 1;
        continue;
      }
      const outcome = await resyncStripePayment(payment.id);
      if (outcome.result === "credited") summary.credited += 1;
      else if (outcome.result === "closed") summary.closed += 1;
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "resource_missing") {
        // Stripe has no such session: it can never be paid.
        if ((await failPayment({ paymentId: payment.id, reason: "checkout_unknown_at_provider" })).changed) summary.closed += 1;
        continue;
      }
      summary.errors += 1;
      console.error(`[stripe] could not reconcile payment ${payment.id}: ${message(error)}`);
    }
  }
  return summary;
}

export type RefundOutcome = { refundId: string; amountCents: number; status: "succeeded" | "failed"; detail?: string };

/**
 * Return unused credit of a top-up to the customer. The credit leaves the wallet
 * first; for a Stripe payment the money is then sent back to the card, and if Stripe
 * refuses, the credit returns to the wallet. Throws a WalletError when the request
 * itself is not acceptable (nothing left to refund, no reason given). With `approval`
 * (a refund above $100 that a second person approved, S3d) `actor` is the approver and
 * nothing reaches Stripe unless the request was still waiting.
 */
export async function refundTopup(input: {
  paymentId: string;
  amountCents?: number;
  reason: string;
  actor: string;
  actorUserId?: string | null;
  approval?: ApprovalClaim;
}): Promise<RefundOutcome> {
  const taken = await refundPayment(input);
  const base = { refundId: taken.refund.id, amountCents: taken.refund.amountCents };
  if (!taken.needsProvider) {
    await notify({
      userId: taken.payment.userId,
      kind: "refund",
      title: "Credit removed",
      body: `${formatUsd(taken.refund.amountCents)} of unused credit was removed from your balance.`,
      href: "/wallet",
      email: true,
    }).catch(() => undefined);
    return { ...base, status: "succeeded" };
  }

  let providerRefundId: string | null = null;
  let failure: string | null = null;
  try {
    const stripe = stripeClient();
    let paymentIntentId = taken.payment.paymentIntentId;
    if (!paymentIntentId && !placeholder(taken.payment.providerId)) {
      const session = await stripe.checkout.sessions.retrieve(taken.payment.providerId);
      paymentIntentId = sessionPaymentIntentId(session);
    }
    if (!paymentIntentId) throw new Error("This payment has no card charge to refund");
    const refund = await stripe.refunds.create(
      {
        payment_intent: paymentIntentId,
        amount: taken.refund.amountCents,
        reason: "requested_by_customer",
        metadata: { kind: TOPUP_KIND, paymentId: taken.payment.id, refundId: taken.refund.id },
      },
      { idempotencyKey: `hmw-refund-${taken.refund.id}` },
    );
    providerRefundId = refund.id;
    if (refund.status === "failed" || refund.status === "canceled") failure = `Stripe answered ${refund.status}`;
  } catch (error) {
    failure = message(error);
  }

  if (failure) {
    await settleRefund({ refundId: taken.refund.id, outcome: "failed", providerRefundId, detail: failure, actor: input.actor });
    return { ...base, status: "failed", detail: failure };
  }
  await settleRefund({ refundId: taken.refund.id, outcome: "succeeded", providerRefundId, actor: input.actor });
  return { ...base, status: "succeeded" };
}
