import { createHash } from "node:crypto";
import Stripe from "stripe";
import type { Invoice, Payment, Refund } from "@prisma/client";
import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { devFlag, isLocalDeployment } from "@/lib/dev-flags";
import { chargedCents, creditNoteRecord, documentAddressAllowed, documentRedirectAllowed, idOf, invoiceRecord, walletShareOfCard } from "@/lib/invoice-core";
import { notify } from "@/lib/notifications";
import { formatEur } from "@/lib/pricing";
import {
  TOPUP_KIND,
  buildCheckoutParams,
  evaluateCheckoutSession,
  selectPaymentProvider,
  serverAppUrl,
  sessionInvoiceId,
  sessionPaymentIntentId,
  sessionPaymentRef,
  stripeApiBase,
  stripeConfigured,
  stripeKeys,
} from "@/lib/stripe-core";
import type { CheckoutTest, PaymentProvider, SessionLike } from "@/lib/stripe-core";
import type { Locale } from "@/i18n/config";
import { i18nFor } from "@/i18n/mail";
import {
  WalletError,
  annotatePayment,
  applyDispute,
  applyProviderRefund,
  creditPayment,
  failPayment,
  failRefund,
  noteRefundCardAmount,
  openTopupPayment,
  refundPayment,
  settleRefund,
  type ApprovalClaim,
} from "@/lib/wallet";

// Stripe Checkout for wallet top-ups and for paying one test.
//
// A top-up is credited by the webhook, never by the browser coming back. Our own
// Payment row is written before the session exists and is the source of truth for
// who is credited and how much: a session only has to agree with it and be paid.
// Every state change of a payment goes through wallet.ts, under the wallet lock.
//
// Paying for one test (fixed packages, decided on 3 December 2026) is the same payment with an order
// next to it (TestOrder, test-orders.ts): the session charges exactly the package price and its line
// names the test, so each test has its own invoice. The payment is credited like a top-up; then the
// test is queued from it, once, by whichever learns of the payment first: this webhook, the return
// page (which asks Stripe itself) or the credits job.
//
// VAT and invoices are Stripe's (scenario S3f of docs/SIMULATION-OPEN-DECISIONS.md, decided on
// 3 December 2026). Every account has one Stripe Customer; Stripe Tax adds the VAT on top of the
// top-up (a business with a valid EU VAT number gets the reverse charge); Stripe issues the invoice of
// every Checkout top-up and a credit note for every refund of it to the card. The wallet is credited the
// top-up without VAT. The portal records each invoice and credit note as it was issued (number, amounts,
// links, the SHA-256 of the PDF) and never numbers, renders or changes one itself.

/** Which provider the wallet uses right now. */
export function paymentProvider(): PaymentProvider {
  return selectPaymentProvider({ stripeConfigured: stripeConfigured(), devPayments: devFlag("ALLOW_DEV_PAYMENTS") });
}

/** True when Checkout can be offered: the API key and the webhook secret are both set. */
export function stripeEnabled() {
  return stripeConfigured();
}

/** The local stand-in Stripe of a test stack (STRIPE_API_BASE), or null: only ever for a test key on a local deployment. */
function localStandIn() {
  return stripeApiBase({ apiBase: process.env.STRIPE_API_BASE, secretKey: stripeKeys().secretKey, local: isLocalDeployment() });
}

function stripeClient(): Stripe {
  const { secretKey } = stripeKeys();
  if (!secretKey) throw new Error("Stripe is not configured");
  const base = localStandIn();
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

function rawOf(payment: Pick<Payment, "raw">): Record<string, unknown> {
  const value = payment.raw;
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** True for a checkout that asked Stripe for an invoice (every Checkout top-up since S3f). */
function wantsInvoice(payment: Pick<Payment, "raw">): boolean {
  return rawOf(payment).invoicing === true;
}

/** A unique index refused the row: somebody else wrote the same record a moment earlier. */
function uniqueViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "P2002";
}

// ------------------------------------------------------------------ customers

/**
 * The account's Stripe Customer: the stored one, or a new one that is then stored for every later
 * top-up (S3f). Checkout saves the billing name, address and VAT number on it. Two checkouts that start
 * at the same moment get the same customer (one idempotency key per account), and only the first
 * customer stored is ever used. `replacing` is a stored customer that Stripe no longer knows.
 */
async function stripeCustomerFor(stripe: Stripe, userId: string, replacing?: string): Promise<string> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, stripeCustomerId: true } });
  if (!user) throw new Error("Account not found");
  if (user.stripeCustomerId && user.stripeCustomerId !== replacing) return user.stripeCustomerId;
  const customer = await stripe.customers.create(
    {
      ...(user.email ? { email: user.email } : {}),
      preferred_locales: ["en"],
      metadata: { kind: "hmw_account", userId: user.id },
    },
    { idempotencyKey: replacing ? `hmw-customer-${user.id}-after-${replacing}` : `hmw-customer-${user.id}` },
  );
  const claimed = await prisma.user.updateMany({
    where: { id: user.id, stripeCustomerId: replacing ?? null },
    data: { stripeCustomerId: customer.id },
  });
  if (claimed.count === 1) {
    await audit({
      actor: "system",
      action: "stripe.customer.created",
      target: `user:${user.id}`,
      userId: user.id,
      meta: { customerId: customer.id, ...(replacing ? { replaced: replacing } : {}) },
      ip: null,
      userAgent: null,
    });
    return customer.id;
  }
  const stored = await prisma.user.findUnique({ where: { id: user.id }, select: { stripeCustomerId: true } });
  return stored?.stripeCustomerId || customer.id;
}

/** Stripe writes the customer's next invoice and receipt in this language. Never a reason not to take a payment. */
async function setStripeCustomerLanguage(stripe: Stripe, customerId: string, locale: Locale): Promise<void> {
  await stripe.customers
    .update(customerId, { preferred_locales: [locale] })
    .catch((error: unknown) => console.error("[stripe] the language of a customer was not set:", message(error)));
}

/** True when Stripe does not know the customer a request named: removed in the Dashboard, or made with other keys. */
function missingCustomer(error: unknown): boolean {
  const failure = error as { code?: unknown; param?: unknown } | null;
  return failure?.code === "resource_missing" && failure?.param === "customer";
}

export type CustomerEmailResult = "updated" | "missing";

/**
 * Put a new address on an account's Stripe Customer, for a change of the sign-in address (S3b): the
 * billing profile lives at Stripe, and receipts and the next invoice use this address. An invoice that was
 * issued keeps what it was issued with. "missing": Stripe no longer knows the customer (removed in the
 * Dashboard), so there is nothing to update; the next checkout makes a new one. Anything else Stripe
 * answers is thrown, and the caller changes nothing.
 */
export async function setStripeCustomerEmail(customerId: string, email: string): Promise<CustomerEmailResult> {
  try {
    await stripeClient().customers.update(customerId, { email });
    return "updated";
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "resource_missing") return "missing";
    throw error;
  }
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
export async function createStripeTopup(input: { userId: string; cents: number; locale: Locale }): Promise<string> {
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
  return startSession(stripe, { userId: input.userId, payment: opened.payment, locale: input.locale });
}

/**
 * Start the checkout of one test (test-orders.ts). Its payment and its order exist already (wallet.openTestOrder):
 * the session charges exactly the payment's amount, the package price, and its one line names the test. Returns
 * the checkout address. Throws when Stripe refuses or cannot be reached; the payment is then closed and the order
 * cancelled, and nothing can be charged.
 */
export async function createStripeTestCheckout(input: { userId: string; payment: Payment; test: CheckoutTest; locale: Locale }): Promise<string> {
  if (!stripeConfigured()) throw new Error("Stripe is not configured");
  return startSession(stripeClient(), input);
}

/** The checkout of a payment that this customer can still pay, or null (paid, cancelled, expired, or none yet). */
export async function openCheckoutUrlFor(paymentId: string): Promise<string | null> {
  if (!stripeConfigured()) return null;
  return openCheckoutUrl(stripeClient(), paymentId);
}

/** The Checkout Session of one of our payments: created, then written on the payment. Closes the payment when it fails. */
async function startSession(stripe: Stripe, input: { userId: string; payment: Payment; test?: CheckoutTest; locale: Locale }): Promise<string> {
  const { payment, locale } = input;
  let session: Stripe.Checkout.Session;
  let customerId: string;
  try {
    customerId = await stripeCustomerFor(stripe, input.userId);
    const { t } = i18nFor(locale, "checkout");
    const create = async (customer: string, idempotencyKey: string) => {
      await setStripeCustomerLanguage(stripe, customer, locale);
      const params = buildCheckoutParams({ paymentId: payment.id, userId: input.userId, cents: payment.amountCents, appUrl: serverAppUrl(), customerId: customer, test: input.test, locale, t });
      return stripe.checkout.sessions.create(params, { idempotencyKey });
    };
    try {
      session = await create(customerId, `hmw-topup-${payment.id}`);
    } catch (error) {
      if (!missingCustomer(error)) throw error;
      // The stored customer is gone at Stripe: one new customer, and the checkout once more.
      customerId = await stripeCustomerFor(stripe, input.userId, customerId);
      session = await create(customerId, `hmw-topup-${payment.id}-${customerId}`);
    }
    if (!session.url) throw new Error("Stripe did not return a checkout address");
  } catch (error) {
    await failPayment({ paymentId: payment.id, reason: "checkout_not_created" }).catch(() => undefined);
    throw error;
  }
  // One statement (updateMany): nothing can get between a read and this write.
  await prisma.payment.updateMany({
    where: { id: payment.id },
    data: {
      providerId: session.id,
      raw: {
        checkoutUrl: session.url,
        checkoutExpiresAt: session.expires_at ?? null,
        invoicing: true,
        customerId,
        ...(input.test ? { purpose: "test", orderId: input.test.orderId } : {}),
      },
    },
  });
  return session.url;
}

// ----------------------------------------------------- invoices and credit notes

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

/**
 * The SHA-256 and size of a PDF that Stripe serves for an invoice or credit note, or null when it cannot
 * be fetched now (it is tried again on a later read). Only an address on Stripe's own hosts is fetched,
 * a redirect from there is followed over https only, and nothing is thrown.
 */
async function documentHash(url: string | null): Promise<{ sha256: string; bytes: number } | null> {
  if (!url) return null;
  try {
    let address = url;
    for (let hop = 0; hop < 5; hop++) {
      const allowed = hop === 0 ? documentAddressAllowed(address, localStandIn()) : documentRedirectAllowed(address, localStandIn());
      if (!allowed) throw new Error(`an address that is not allowed (${new URL(address).host})`);
      const response = await fetch(address, { redirect: "manual", signal: AbortSignal.timeout(8_000), headers: { accept: "application/pdf" } });
      if (response.status >= 300 && response.status < 400) {
        const next = response.headers.get("location");
        await response.arrayBuffer().catch(() => undefined);
        if (!next) throw new Error(`a redirect without an address (${response.status})`);
        address = new URL(next, address).href;
        continue;
      }
      if (!response.ok) {
        await response.arrayBuffer().catch(() => undefined);
        throw new Error(`answered ${response.status}`);
      }
      if (Number(response.headers.get("content-length") || 0) > MAX_DOCUMENT_BYTES) throw new Error("too large");
      const body = Buffer.from(await response.arrayBuffer());
      if (body.length === 0 || body.length > MAX_DOCUMENT_BYTES) throw new Error(`an unexpected size of ${body.length} bytes`);
      return { sha256: createHash("sha256").update(body).digest("hex"), bytes: body.length };
    }
    throw new Error("too many redirects");
  } catch (error) {
    console.error(`[stripe] could not fetch a document to hash it: ${message(error)}`);
    return null;
  }
}

/** Fill in the PDF hash of a recorded document that had none. A hash that is there is never replaced. */
async function fillDocumentHash(kind: "invoice" | "creditNote", rowId: string, url: string | null): Promise<void> {
  const pdf = await documentHash(url);
  if (!pdf) return;
  const data = { pdfSha256: pdf.sha256, pdfBytes: pdf.bytes, pdfHashedAt: new Date() };
  if (kind === "invoice") await prisma.invoice.updateMany({ where: { id: rowId, pdfSha256: null }, data });
  else await prisma.creditNote.updateMany({ where: { id: rowId, pdfSha256: null }, data });
}

export type InvoiceOutcome = {
  result: "recorded" | "known" | "waiting" | "ignored" | "rejected";
  reason?: string;
  invoiceId?: string;
  paymentId?: string;
};

/**
 * Record the Stripe invoice of a paid top-up, once (S3f). The invoice is read from Stripe itself, never
 * taken from a webhook's copy, and must name one of our Stripe payments, of the same account and of that
 * account's Stripe Customer. The first record keeps the number, the amounts, the links and the SHA-256 of
 * the PDF as it was fetched then. A later read changes nothing, except that a hash that could not be
 * taken the first time is taken now. A draft (no number yet) waits for Stripe's next event.
 */
export async function recordInvoice(input: { stripeInvoiceId: string; paymentId?: string | null }): Promise<InvoiceOutcome> {
  const invoice = await stripeClient().invoices.retrieve(input.stripeInvoiceId);
  const meta = invoice.metadata || {};
  if (meta.kind !== TOPUP_KIND || !meta.paymentId) return { result: "ignored", reason: "not-ours" };
  if (input.paymentId && meta.paymentId !== input.paymentId) return { result: "rejected", reason: "payment-mismatch" };
  const payment = await prisma.payment.findUnique({ where: { id: meta.paymentId } });
  if (!payment || payment.provider !== "stripe") return { result: "ignored", reason: "unknown-payment" };
  const record = invoiceRecord(invoice);
  const owner = await prisma.user.findUnique({ where: { id: payment.userId }, select: { stripeCustomerId: true } });
  const refusal =
    meta.userId && meta.userId !== payment.userId
      ? "user-mismatch"
      : owner?.stripeCustomerId && record.customerId && record.customerId !== owner.stripeCustomerId
        ? "customer-mismatch"
        : null;
  if (refusal) {
    await audit({
      actor: "system",
      action: "invoice.rejected",
      target: `payment:${payment.id}`,
      userId: payment.userId,
      meta: { reason: refusal, stripeInvoiceId: invoice.id },
      ip: null,
      userAgent: null,
    });
    return { result: "rejected", reason: refusal, paymentId: payment.id };
  }
  if (!record.ready) return { result: "waiting", reason: "not-issued", paymentId: payment.id };

  const known = (await prisma.invoice.findUnique({ where: { stripeInvoiceId: invoice.id } })) ?? (await prisma.invoice.findUnique({ where: { paymentId: payment.id } }));
  if (known) {
    if (known.stripeInvoiceId !== invoice.id) {
      // One payment, one invoice: a second invoice that names the same payment is not recorded.
      await audit({
        actor: "system",
        action: "invoice.rejected",
        target: `payment:${payment.id}`,
        userId: payment.userId,
        meta: { reason: "second-invoice", stripeInvoiceId: invoice.id, recorded: known.stripeInvoiceId },
        ip: null,
        userAgent: null,
      });
      return { result: "rejected", reason: "second-invoice", paymentId: payment.id };
    }
    if (!known.pdfSha256) await fillDocumentHash("invoice", known.id, known.pdfUrl);
    return { result: "known", invoiceId: known.id, paymentId: payment.id };
  }

  const pdf = await documentHash(record.pdfUrl);
  try {
    const row = await prisma.invoice.create({
      data: {
        stripeInvoiceId: invoice.id,
        paymentId: payment.id,
        userId: payment.userId,
        stripeCustomerId: record.customerId,
        number: record.number.slice(0, 190),
        status: record.status.slice(0, 190),
        currency: record.currency.slice(0, 10),
        subtotalCents: record.subtotalCents,
        taxCents: record.taxCents,
        totalCents: record.totalCents,
        taxTreatment: record.taxTreatment,
        customerName: record.customerName?.slice(0, 190) ?? null,
        customerCountry: record.customerCountry?.slice(0, 10) ?? null,
        customerTaxId: record.customerTaxId?.slice(0, 190) ?? null,
        lineItemId: record.lineItemId,
        hostedUrl: record.hostedUrl,
        pdfUrl: record.pdfUrl,
        pdfSha256: pdf?.sha256 ?? null,
        pdfBytes: pdf?.bytes ?? null,
        pdfHashedAt: pdf ? new Date() : null,
        issuedAt: record.issuedAt,
      },
    });
    await audit({
      actor: "system",
      action: "invoice.recorded",
      target: `payment:${payment.id}`,
      userId: payment.userId,
      meta: {
        invoiceId: row.id,
        stripeInvoiceId: invoice.id,
        number: row.number,
        subtotalCents: row.subtotalCents,
        taxCents: row.taxCents,
        totalCents: row.totalCents,
        taxTreatment: row.taxTreatment,
        pdfSha256: row.pdfSha256,
      },
      ip: null,
      userAgent: null,
    });
    return { result: "recorded", invoiceId: row.id, paymentId: payment.id };
  } catch (error) {
    if (uniqueViolation(error)) {
      // Recorded by a parallel delivery a moment earlier: that record, and its hash, stand.
      const winner = await prisma.invoice.findUnique({ where: { stripeInvoiceId: invoice.id } });
      if (winner) return { result: "known", invoiceId: winner.id, paymentId: payment.id };
    }
    throw error;
  }
}

/** The invoice a paid session names, recorded when it is there. Best effort: the invoice events of Stripe record it too. */
async function recordSessionInvoice(payment: Payment, session: SessionLike): Promise<void> {
  const invoiceId = sessionInvoiceId(session);
  if (!invoiceId) return;
  try {
    await recordInvoice({ stripeInvoiceId: invoiceId, paymentId: payment.id });
  } catch (error) {
    console.error(`[stripe] invoice ${invoiceId} of payment ${payment.id} is not recorded yet: ${message(error)}`);
  }
}

/**
 * Record a Stripe credit note on one of our invoices, once (S3f). `refundId` is our Refund row when the
 * portal made the note. Like an invoice, a recorded credit note never changes.
 */
async function recordCreditNote(note: Stripe.CreditNote, invoice: Invoice, refundId: string | null): Promise<{ result: "recorded" | "known"; creditNoteId: string }> {
  const known = await prisma.creditNote.findUnique({ where: { stripeCreditNoteId: note.id } });
  if (known) {
    if (!known.pdfSha256) await fillDocumentHash("creditNote", known.id, known.pdfUrl);
    return { result: "known", creditNoteId: known.id };
  }
  const record = creditNoteRecord(note);
  const pdf = await documentHash(record.pdfUrl);
  try {
    const row = await prisma.creditNote.create({
      data: {
        stripeCreditNoteId: note.id,
        invoiceId: invoice.id,
        paymentId: invoice.paymentId,
        userId: invoice.userId,
        refundId,
        number: record.number.slice(0, 190),
        status: record.status.slice(0, 190),
        currency: record.currency.slice(0, 10),
        subtotalCents: record.subtotalCents,
        taxCents: record.taxCents,
        totalCents: record.totalCents,
        refundCents: record.refundCents,
        stripeRefundId: record.stripeRefundId,
        pdfUrl: record.pdfUrl,
        pdfSha256: pdf?.sha256 ?? null,
        pdfBytes: pdf?.bytes ?? null,
        pdfHashedAt: pdf ? new Date() : null,
        issuedAt: record.issuedAt,
      },
    });
    await audit({
      actor: "system",
      action: "credit_note.recorded",
      target: `payment:${invoice.paymentId}`,
      userId: invoice.userId,
      meta: {
        creditNoteId: row.id,
        stripeCreditNoteId: note.id,
        number: row.number,
        invoiceNumber: invoice.number,
        refundId,
        subtotalCents: row.subtotalCents,
        taxCents: row.taxCents,
        totalCents: row.totalCents,
        pdfSha256: row.pdfSha256,
      },
      ip: null,
      userAgent: null,
    });
    return { result: "recorded", creditNoteId: row.id };
  } catch (error) {
    if (uniqueViolation(error)) {
      const winner = await prisma.creditNote.findUnique({ where: { stripeCreditNoteId: note.id } });
      if (winner) return { result: "known", creditNoteId: winner.id };
    }
    throw error;
  }
}

/** invoice.finalized and invoice.paid: an invoice of a portal top-up is read from Stripe and recorded. */
async function applyInvoiceEvent(object: { id?: string | null; metadata?: Record<string, string> | null }): Promise<InvoiceOutcome> {
  // The event's own copy only decides whether to look: what is recorded comes from Stripe.
  if (!object.id || object.metadata?.kind !== TOPUP_KIND) return { result: "ignored", reason: "not-ours" };
  return recordInvoice({ stripeInvoiceId: object.id });
}

/** credit_note.created: a credit note on one of our invoices is read from Stripe and recorded, ours or one made in the Dashboard. */
async function applyCreditNoteEvent(object: { id?: string | null; invoice?: string | { id?: string | null } | null }): Promise<{ result: string; reason?: string; creditNoteId?: string }> {
  const stripeInvoiceId = idOf(object.invoice);
  const invoice = object.id && stripeInvoiceId ? await prisma.invoice.findUnique({ where: { stripeInvoiceId } }) : null;
  if (!object.id || !invoice) return { result: "ignored", reason: "not-ours" };
  const note = await stripeClient().creditNotes.retrieve(object.id);
  if (idOf(note.invoice) !== invoice.stripeInvoiceId) return { result: "ignored", reason: "not-ours" };
  const meta = note.metadata || {};
  const named = meta.kind === TOPUP_KIND && meta.paymentId === invoice.paymentId && meta.refundId ? meta.refundId : null;
  const refund = named ? await prisma.refund.findFirst({ where: { id: named, paymentId: invoice.paymentId }, select: { id: true } }) : null;
  const recorded = await recordCreditNote(note, invoice, refund?.id ?? null);
  return { result: recorded.result === "recorded" ? "credit-note-recorded" : "duplicate", creditNoteId: recorded.creditNoteId };
}

/** The wallet's part of an amount on the card of this payment, without the VAT that came on top (S3f). */
async function walletShareOfCharge(payment: Payment, cardCents: number): Promise<number> {
  const invoice = await prisma.invoice.findUnique({ where: { paymentId: payment.id }, select: { totalCents: true } });
  const sessionTotal = rawOf(payment).amountTotal;
  const charged = chargedCents(payment.amountCents, [invoice?.totalCents, typeof sessionTotal === "number" ? sessionTotal : null]);
  return walletShareOfCard(cardCents, payment.amountCents, charged);
}

// ----------------------------------------------------------- session results

export type SessionOutcome = {
  result: "credited" | "duplicate" | "waiting" | "ignored" | "rejected" | "closed" | "invoice-recorded" | "invoice-waiting";
  reason?: string;
  paymentId?: string;
  /** The payment of a test: its order, where the order stands now and the run it queued. */
  orderId?: string;
  order?: string;
  runId?: string;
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
  // The invoice of the payment (S3f), when the session names it. Also after a repeat, in case the first try could not.
  await recordSessionInvoice(payment, session);
  // The payment of a test: queue the test now. Also after a repeat, because the first try may have failed
  // half way; fulfilOrder queues an order once, however many callers learn of its payment at the same moment.
  // A failure here answers the webhook with a 500, so Stripe delivers it again (the credit stays as it is).
  const order = await prisma.testOrder.findUnique({ where: { paymentId: payment.id }, select: { id: true } });
  if (order) {
    const { fulfilOrder } = await import("@/lib/test-orders");
    const state = await fulfilOrder(order.id, eventId ? "webhook" : "provider");
    return {
      result: credit.credited ? "credited" : "duplicate",
      paymentId: payment.id,
      orderId: order.id,
      order: state.status,
      ...(state.runId ? { runId: state.runId } : {}),
    };
  }
  if (!credit.credited) return { result: "duplicate", paymentId: payment.id };
  // Only the one call that moved the payment from PENDING to PAID gets here, so a second
  // delivery of the webhook, or a re-sync next to it, never tells the customer twice.
  await notify({
    userId: payment.userId,
    kind: "topup",
    key: "paymentTopup",
    params: { amountCents: payment.amountCents },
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
      case "invoice.finalized":
      case "invoice.paid": {
        // The invoice Stripe issued for a top-up (S3f). Recorded once, however often it is reported.
        const outcome = await applyInvoiceEvent(event.data.object);
        return { status: 200, body: { received: true, ...outcome } };
      }
      case "credit_note.created": {
        const outcome = await applyCreditNoteEvent(event.data.object);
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
          // Stripe's figures include the VAT that came on top of the top-up (S3f).
          chargeCents: charge.amount,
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
        let ours = metadata.kind === TOPUP_KIND && metadata.paymentId === payment.id && metadata.refundId ? metadata.refundId : null;
        if (!ours) {
          // A card refund that a credit note made (S3f) is ours too: the credit note names our refund.
          const note = await prisma.creditNote.findFirst({ where: { stripeRefundId: refund.id, paymentId: payment.id }, select: { refundId: true } });
          ours = note?.refundId ?? null;
        }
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
        // The disputed amount is what was on the card: the wallet only ever had the part without VAT.
        const amountCents = await walletShareOfCharge(payment, dispute.amount);
        const applied = await applyDispute({ paymentId: payment.id, amountCents, outcome, disputeId: dispute.id });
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
 * the moment a customer comes back from Checkout before the webhook did. For a paid
 * top-up whose invoice is not recorded yet (S3f), the invoice is fetched.
 */
export async function resyncStripePayment(paymentId: string): Promise<SessionOutcome & { status: string }> {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.provider !== "stripe") return { result: "ignored", reason: "not-stripe", status: payment?.status ?? "missing" };
  if ((payment.status === "PAID" || payment.status === "REFUNDED") && wantsInvoice(payment) && !placeholder(payment.providerId)) {
    const known = await prisma.invoice.findUnique({ where: { paymentId }, select: { id: true } });
    if (!known) {
      const session = await stripeClient().checkout.sessions.retrieve(payment.providerId);
      const invoiceId = sessionInvoiceId(session);
      const recorded = invoiceId ? await recordInvoice({ stripeInvoiceId: invoiceId, paymentId }) : null;
      return { result: recorded?.invoiceId ? "invoice-recorded" : "invoice-waiting", paymentId, status: payment.status };
    }
  }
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
 * The recorded invoice of a top-up that is refunded to the card, or null for a top-up without one (paid
 * before S3f, or one Stripe made no invoice for), which is refunded the old way. An invoice that Stripe
 * has issued but we have not recorded yet is recorded now. When Stripe has not finished it, the refund is
 * refused before any credit moves (INVOICE_PENDING): a credit note needs the invoice.
 */
async function invoiceForRefund(paymentId: string): Promise<Invoice | null> {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.provider !== "stripe") return null;
  const known = await prisma.invoice.findUnique({ where: { paymentId } });
  if (known) return known;
  if (!wantsInvoice(payment) || payment.status !== "PAID" || placeholder(payment.providerId)) return null;
  const session = await stripeClient().checkout.sessions.retrieve(payment.providerId);
  const invoiceId = sessionInvoiceId(session);
  if (!invoiceId) return null;
  const recorded = await recordInvoice({ stripeInvoiceId: invoiceId, paymentId });
  const row = recorded.invoiceId ? await prisma.invoice.findUnique({ where: { id: recorded.invoiceId } }) : null;
  if (row) return row;
  throw new WalletError("INVOICE_PENDING", "Stripe has not finished the invoice of this top-up yet");
}

/**
 * Refund credit of a top-up with an invoice through a Stripe credit note on that invoice (S3f). The note
 * credits the refunded amount plus its share of the VAT, Stripe refunds that total to the card, and the
 * invoice itself does not change. The share is Stripe's figure: the preview of the note gives it, and it is
 * written on our refund before the note is made. Returns the id of the card refund Stripe made.
 */
async function refundThroughCreditNote(stripe: Stripe, taken: { payment: Payment; refund: Refund }, invoice: Invoice): Promise<string | null> {
  if (!invoice.lineItemId) throw new Error("The invoice of this top-up has no line to credit");
  const lines: Stripe.CreditNoteCreateParams.Line[] = [
    // With automatic tax the line amount is without VAT: exactly the credit that left the wallet.
    { type: "invoice_line_item", invoice_line_item: invoice.lineItemId, amount: taken.refund.amountCents },
  ];
  const preview = await stripe.creditNotes.preview({ invoice: invoice.stripeInvoiceId, lines });
  await noteRefundCardAmount({ refundId: taken.refund.id, cardCents: preview.total });
  const reference = { kind: TOPUP_KIND, paymentId: taken.payment.id, refundId: taken.refund.id };
  const note = await stripe.creditNotes.create(
    {
      invoice: invoice.stripeInvoiceId,
      lines,
      refund_amount: preview.total,
      memo: "Refund of unused prepaid credit.",
      metadata: reference,
    },
    { idempotencyKey: `hmw-credit-note-${taken.refund.id}` },
  );
  const stripeRefundId = creditNoteRecord(note).stripeRefundId;
  // The money moved: a record that fails now is written by the credit_note.created event.
  await recordCreditNote(note, invoice, taken.refund.id).catch((error) => console.error(`[stripe] credit note ${note.id} is not recorded yet: ${message(error)}`));
  // Our reference on the card refund as well, like every refund the portal sends: Stripe's failure reports carry it.
  if (stripeRefundId) {
    await stripe.refunds.update(stripeRefundId, { metadata: reference }).catch((error) => console.error(`[stripe] refund ${stripeRefundId} keeps no reference: ${message(error)}`));
  }
  return stripeRefundId;
}

/**
 * Return unused credit of a top-up to the customer. The credit leaves the wallet
 * first; for a Stripe payment the money is then sent back to the card, and if Stripe
 * refuses, the credit returns to the wallet. A top-up with an invoice is refunded through
 * a credit note on it, which also returns the VAT share (S3f). Throws a WalletError when the
 * request itself is not acceptable (nothing left to refund, no reason given, an invoice that
 * Stripe has not finished). With `approval` (a refund above €100 that a second person
 * approved, S3d) `actor` is the approver and nothing reaches Stripe unless the request was
 * still waiting.
 */
export async function refundTopup(input: {
  paymentId: string;
  amountCents?: number;
  reason: string;
  actor: string;
  actorUserId?: string | null;
  approval?: ApprovalClaim;
}): Promise<RefundOutcome> {
  // Found before any credit moves: a top-up whose invoice Stripe has not finished is refused without a trace.
  const invoice = await invoiceForRefund(input.paymentId);
  const taken = await refundPayment(input);
  const base = { refundId: taken.refund.id, amountCents: taken.refund.amountCents };
  if (!taken.needsProvider) {
    await notify({
      userId: taken.payment.userId,
      kind: "refund",
      key: "paymentCreditRemoved",
      params: { amountCents: taken.refund.amountCents },
      href: "/wallet",
      email: true,
    }).catch(() => undefined);
    return { ...base, status: "succeeded" };
  }

  let providerRefundId: string | null = null;
  let failure: string | null = null;
  try {
    const stripe = stripeClient();
    if (invoice) {
      providerRefundId = await refundThroughCreditNote(stripe, taken, invoice);
    } else {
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
    }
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
