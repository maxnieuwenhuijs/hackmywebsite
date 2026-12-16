import { randomUUID } from "node:crypto";
import { Prisma, type Payment, type Refund, type Run, type TestOrder, type Wallet } from "@prisma/client";
import { audit } from "@/lib/audit";
import { COMPANY } from "@/lib/company";
import { prisma } from "@/lib/db";
import { chargedCents, walletShareOfCard } from "@/lib/invoice-core";
import type { NotifyInput } from "@/lib/notifications";
import { packageForTier, testLabel } from "@/lib/packages";
import {
  HOLD_RELEASE_GRACE_DAYS,
  MAX_TOPUP_CENTS,
  MIN_TOPUP_CENTS,
  availableCents,
  budgetProblem,
  cleanFeeCents,
  computeSettlement,
  creditExpiryDate,
  dueLotReminders,
  formatEur,
  internalCapCents,
  planHoldRelease,
  planLotConsumption,
  planLotExpiry,
} from "@/lib/pricing";
import type { SettlementStatus } from "@/lib/pricing";
import { referralFeeBaseCents, referralFeeForRun } from "@/lib/referrals";
import { reportLanguage } from "@/lib/report-languages";

// The wallet: every cent that moves, moves here.
//
// Three rules hold for every function in this file.
//
// 1. One writer at a time. Each mutation runs in its own READ COMMITTED transaction
//    that first locks the customer's wallet row (SELECT ... FOR UPDATE). Whatever it
//    reads after that is current, and two requests for the same customer queue up
//    instead of overwriting each other.
// 2. Increments, never absolute values. The wallet row is only ever changed through
//    post(), which adds and subtracts.
// 3. The ledger is the wallet. Every ledger row moves the available amount
//    (balance minus held) by exactly its amountCents, and balanceAfterCents is the
//    available amount after that row. So the rows of a customer always add up to
//    what they can spend, and the remainders of their credit lots add up to the balance.
//
// The numbers themselves (what a run costs, which lot is used first, what expires)
// are decided by the pure functions in pricing.ts.

type Tx = Prisma.TransactionClient;

type LockedWallet = {
  id: string;
  userId: string;
  balanceCents: number;
  heldCents: number;
  /** Timestamp of the last ledger row written in this transaction, to keep rows in order. */
  lastLedgerAt?: number;
};

type LedgerKind = "TOPUP" | "HOLD" | "CHARGE" | "RELEASE" | "CLEAN_CREDIT" | "REFUND" | "EXPIRY" | "ADJUSTMENT";

type LedgerRow = {
  kind: LedgerKind;
  amountCents: number;
  runId?: string | null;
  meta?: Record<string, unknown>;
};

export type WalletErrorCode =
  | "INVALID_AMOUNT"
  | "INVALID_COST"
  | "INSUFFICIENT_BALANCE"
  | "BUDGET_OUT_OF_RANGE"
  | "DOMAIN_NOT_VERIFIED"
  | "DOMAIN_EXPIRED"
  | "TARGET_MISMATCH"
  | "RUN_NOT_FOUND"
  | "USER_NOT_FOUND"
  | "PAYMENT_NOT_FOUND"
  | "PAYMENT_MISMATCH"
  | "PAYMENT_NOT_REFUNDABLE"
  | "REFUND_FAILED_BEFORE"
  | "REFUND_EXCEEDS"
  | "REFUND_NOT_FOUND"
  | "ALREADY_DECIDED"
  | "ADJUSTMENT_EXCEEDS"
  | "OWN_ACCOUNT"
  | "REASON_REQUIRED"
  | "APPROVAL_NOT_PENDING"
  | "INVOICE_PENDING"
  | "ACCOUNT_CLOSING"
  | "ORDER_NOT_FOUND"
  | "ORDER_CLOSED";

/** A refusal with a reason the caller can show. Check with isWalletError(), not instanceof. */
export class WalletError extends Error {
  code: WalletErrorCode;

  constructor(code: WalletErrorCode, message: string) {
    super(message);
    this.name = "WalletError";
    this.code = code;
  }
}

export function isWalletError(error: unknown): error is WalletError {
  return Boolean(error) && (error as { name?: unknown }).name === "WalletError" && typeof (error as { code?: unknown }).code === "string";
}

/** Statuses from which a run can still be settled. */
export const SETTLEABLE_RUN_STATUSES = ["QUEUED", "RUNNING", "REPORTING", "PENDING_VERIFICATION"] as const;

/**
 * Refund.status values.
 * Card refunds: pending, then succeeded or not_sent (the provider did not take it when
 * we sent it; the credit went straight back). A refund the provider took and reports
 * as failed later becomes failed (it waits in the admin queue), then failed_handled.
 * Clean credits: pending_review, approved, declined.
 * Disputes: disputed, dispute_won, dispute_lost.
 * Only pending and succeeded count as money that went, or is going, back to the card.
 */
const CARD_REFUND_STATES = ["pending", "succeeded"];

/** A refund the provider reported as failed after taking it, handled by staff or not yet. */
const FAILED_REFUND_STATES = ["failed", "failed_handled"];

/** Refund.reason of a refund that was made at the payment provider, not by us. */
const PROVIDER_REFUND_REASON = "Refunded at the payment provider";

/**
 * Audit action that marks a credit lot (target `lot:<id>`) whose date was set when a hold
 * released it. The wallet page explains such a date and the reminders leave the lot alone.
 */
export const KEPT_ACTION = "credit.kept";

/** Start of Refund.reason for a failed refund the provider reported that we have no row for. */
export const UNRECORDED_REFUND_FAILURE = "Failed at the payment provider, not in our records";

const TX_OPTIONS = { isolationLevel: "ReadCommitted" as const, maxWait: 15_000, timeout: 30_000 };

// ------------------------------------------------------------------ plumbing

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * Refusals by the database that mean "run the transaction again": a deadlock, a lock
 * wait that timed out, a write conflict, and MariaDB's "Record has changed since last
 * read" (a row was changed by someone else after this transaction had read it). The
 * last one should not happen to a READ COMMITTED transaction at all; it is retried so
 * that money never depends on that.
 */
function retryable(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : String(error);
  return code === "P2034" || /deadlock|lock wait timeout|write conflict|record has changed since last read/i.test(message);
}

export async function ensureWallet(userId: string) {
  const existing = await prisma.wallet.findUnique({ where: { userId } });
  if (existing) return existing;
  try {
    return await prisma.wallet.create({ data: { userId, balanceCents: 0 } });
  } catch (error) {
    // Lost a race with another request that created it, or the account does not exist.
    const again = await prisma.wallet.findUnique({ where: { userId } });
    if (again) return again;
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new WalletError("USER_NOT_FOUND", "Account not found");
    throw error;
  }
}

/**
 * An account whose deletion is scheduled or done (S3a) takes no new money and no new run: what is on
 * it is decided by staff before the deletion. Checked under the wallet lock.
 */
async function refuseClosingAccount(tx: Tx, userId: string): Promise<void> {
  const account = await tx.user.findUnique({ where: { id: userId }, select: { status: true } });
  if (account && account.status !== "ACTIVE") {
    throw new WalletError("ACCOUNT_CLOSING", "This account is scheduled for deletion: cancel the deletion first");
  }
}

async function lockWallet(tx: Tx, userId: string): Promise<LockedWallet> {
  const rows = await tx.$queryRaw<Array<{ id: string; userId: string; balanceCents: number | bigint; heldCents: number | bigint }>>`
    SELECT id, userId, balanceCents, heldCents FROM \`Wallet\` WHERE userId = ${userId} FOR UPDATE`;
  if (!rows.length) throw new WalletError("USER_NOT_FOUND", "Wallet not found");
  return {
    id: rows[0].id,
    userId: rows[0].userId,
    balanceCents: Number(rows[0].balanceCents),
    heldCents: Number(rows[0].heldCents),
  };
}

/**
 * Run `work` alone for this customer: wallet row locked, fresh reads.
 *
 * The transaction is READ COMMITTED, so every statement in it sees what is committed
 * at that moment. That matters on MariaDB, where the default level (REPEATABLE READ
 * with innodb_snapshot_isolation) refuses to update a row that someone else changed
 * after the transaction read it: a worker heartbeat on a run row would then fail the
 * settlement of that run. Here it does not.
 *
 * When the database asks for a restart (see retryable), the whole transaction runs
 * again, up to three times. `work` can therefore run more than once: it must do all
 * its writing through `tx` and keep nothing from an earlier attempt.
 */
async function withWallet<T>(userId: string, work: (tx: Tx, wallet: LockedWallet) => Promise<T>): Promise<T> {
  await ensureWallet(userId);
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => work(tx, await lockWallet(tx, userId)), TX_OPTIONS);
    } catch (error) {
      if (attempt >= 3 || !retryable(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 40 * attempt));
    }
  }
}

/**
 * The only place that changes a wallet row. Applies the rows to the locked wallet
 * with increments and writes them to the ledger, each with the available amount
 * after it. HOLD and RELEASE move the held amount, every other kind moves the balance.
 */
async function post(tx: Tx, wallet: LockedWallet, rows: LedgerRow[]): Promise<void> {
  const entries = rows.filter((row) => row.amountCents !== 0);
  if (!entries.length) return;
  let balanceDelta = 0;
  let heldDelta = 0;
  for (const row of entries) {
    if (!Number.isInteger(row.amountCents)) throw new WalletError("INVALID_AMOUNT", "Ledger amounts are whole cents");
    if (row.kind === "HOLD" || row.kind === "RELEASE") heldDelta -= row.amountCents;
    else balanceDelta += row.amountCents;
  }
  if (wallet.balanceCents + balanceDelta < 0 || wallet.heldCents + heldDelta < 0) {
    throw new WalletError("INVALID_AMOUNT", "This would make the wallet negative");
  }
  await tx.wallet.update({
    where: { id: wallet.id },
    data: { balanceCents: { increment: balanceDelta }, heldCents: { increment: heldDelta } },
  });
  let available = wallet.balanceCents - wallet.heldCents;
  let at = Math.max(Date.now(), (wallet.lastLedgerAt ?? 0) + 1);
  for (const row of entries) {
    available += row.amountCents;
    await tx.ledgerEntry.create({
      data: {
        userId: wallet.userId,
        runId: row.runId ?? null,
        kind: row.kind,
        amountCents: row.amountCents,
        balanceAfterCents: available,
        meta: (row.meta ?? undefined) as Prisma.InputJsonValue | undefined,
        createdAt: new Date(at),
      },
    });
    wallet.lastLedgerAt = at;
    at += 1;
  }
  wallet.balanceCents += balanceDelta;
  wallet.heldCents += heldDelta;
}

/** Cents taken out of credit lots, by the top-up the lot belongs to (null: credit without a top-up). */
type LotShare = { paymentId: string | null; cents: number };

/**
 * Take cents out of the customer's lots, the lot of one payment first when given, then
 * oldest first. Returns what no lot covered. `taken`, when given, collects where the cents
 * came from, in the order they were taken.
 */
async function takeFromLots(tx: Tx, userId: string, cents: number, firstPaymentId?: string | null, taken?: LotShare[]): Promise<number> {
  if (cents <= 0) return 0;
  const lots = await tx.creditLot.findMany({ where: { userId, remainingCents: { gt: 0 } } });
  const linked = firstPaymentId ? lots.filter((lot) => lot.paymentId === firstPaymentId) : [];
  const others = firstPaymentId ? lots.filter((lot) => lot.paymentId !== firstPaymentId) : lots;
  const paymentOf = new Map(lots.map((lot) => [lot.id, lot.paymentId]));
  let left = cents;
  for (const group of [linked, others]) {
    if (left <= 0 || !group.length) continue;
    const plan = planLotConsumption(group, left);
    for (const take of plan.takes) {
      await tx.creditLot.update({ where: { id: take.id }, data: { remainingCents: take.remainingCents } });
      taken?.push({ paymentId: paymentOf.get(take.id) ?? null, cents: take.takeCents });
    }
    left = plan.unallocatedCents;
  }
  return left;
}

/** Shares per top-up, in the order each top-up was first taken from. Credit without a top-up is left out. */
function sharesByPayment(shares: LotShare[]): Array<{ paymentId: string; cents: number }> {
  const out: Array<{ paymentId: string; cents: number }> = [];
  for (const share of shares) {
    if (!share.paymentId || share.cents <= 0) continue;
    const known = out.find((entry) => entry.paymentId === share.paymentId);
    if (known) known.cents += share.cents;
    else out.push({ paymentId: share.paymentId, cents: share.cents });
  }
  return out;
}

async function addLot(tx: Tx, input: { userId: string; cents: number; source: string; paymentId?: string | null; expiresAt?: Date }) {
  return tx.creditLot.create({
    data: {
      userId: input.userId,
      cents: input.cents,
      remainingCents: input.cents,
      source: input.source,
      paymentId: input.paymentId ?? null,
      expiresAt: input.expiresAt ?? creditExpiryDate(),
    },
  });
}

async function cardRefundedSoFar(tx: Tx, paymentId: string): Promise<number> {
  const rows = await tx.refund.findMany({
    where: { paymentId, status: { in: CARD_REFUND_STATES } },
    select: { amountCents: true },
  });
  return rows.reduce((sum, row) => sum + row.amountCents, 0);
}

/**
 * What went back to the card of a payment so far, VAT included: the provider's figure to compare with.
 * A refund through a credit note (S3f) returns more than it took out of the wallet (Refund.cardCents);
 * every other refund returns what it took (cardRefundedSoFar).
 */
async function cardRefundedOnCard(tx: Tx, paymentId: string): Promise<number> {
  const rows = await tx.refund.findMany({
    where: { paymentId, status: { in: CARD_REFUND_STATES } },
    select: { amountCents: true, cardCents: true },
  });
  return rows.reduce((sum, row) => sum + (row.cardCents ?? row.amountCents), 0);
}

/** The notice of a card refund that is on its way: the credit, and what reaches the card when that includes VAT. */
function refundSentParams(amountCents: number, cardCents: number | null | undefined): Record<string, string | number> {
  const vat = Boolean(cardCents && cardCents !== amountCents);
  return { amountCents, cardCents: cardCents ?? 0, vat: vat ? "yes" : "no" };
}

export function refundSentBody(amountCents: number, cardCents: number | null | undefined): string {
  const withVat = cardCents && cardCents !== amountCents ? `, ${formatEur(cardCents)} with the VAT you paid on it` : "";
  return `${formatEur(amountCents)} of unused credit is on its way back to your card${withVat}. Your bank decides how fast it shows up.`;
}

/**
 * Tell the customer about a money event: a notice in the portal and the same message
 * by mail. Every caller in this file calls it once per event, after the transaction
 * that made the event true has committed, so a repeated job run or a second webhook
 * delivery never mails twice. A notice that cannot be written is logged, never thrown:
 * the money has already moved.
 */
async function tell(input: NotifyInput) {
  try {
    // Loaded here, not at the top: the mail side is not needed to move money.
    const { notify } = await import("@/lib/notifications");
    await notify({ ...input, email: true });
  } catch (error) {
    console.error("[wallet] notification failed", error instanceof Error ? error.message : error);
  }
}

function tellExpired(userId: string, cents: number) {
  return tell({
    userId,
    kind: "credit_expired",
    key: "walletExpired",
    params: { amountCents: cents },
    href: "/wallet",
  });
}

function dateLabel(value: Date) {
  return value.toLocaleDateString("en-GB");
}

function supportAddress() {
  return (process.env.SUPPORT_EMAIL || COMPANY.email).trim();
}

// ------------------------------------------------------- the second approver

/**
 * A money action above €100 that a second person approved (S3d, src/lib/money-approvals.ts).
 * refundPayment, adjustWallet and decideCleanCredit take it as `approval`, with the approver as
 * `actor`: the request is claimed in the same transaction as the money, so either both happen or
 * neither does, and only one approval of a request ever moves money.
 */
export type ApprovalClaim = {
  /** MoneyApproval.id */
  id: string;
  /** "admin:<email>" of the person who asked. */
  requestedBy: string;
};

/**
 * Move a pending, unlapsed request to approved, inside the caller's transaction, and write the
 * money.approval.approve row with both names. The approver can never be the person who asked:
 * that is checked by the caller and again in this one statement.
 */
async function claimApproval(tx: Tx, approval: ApprovalClaim, approvedBy: string, approverUserId: string | null | undefined): Promise<void> {
  const now = new Date();
  const claimed = await tx.moneyApproval.updateMany({
    where: { id: approval.id, status: "pending", expiresAt: { gt: now }, requestedBy: { not: approvedBy } },
    data: { status: "approved", decidedBy: approvedBy, decidedById: approverUserId ?? null, decidedAt: now },
  });
  if (claimed.count !== 1) throw new WalletError("APPROVAL_NOT_PENDING", "This request no longer waits for approval");
  const row = await tx.moneyApproval.findUniqueOrThrow({ where: { id: approval.id } });
  await audit({
    actor: approvedBy,
    action: "money.approval.approve",
    target: `approval:${row.id}`,
    userId: row.userId,
    meta: { kind: row.kind, cents: row.amountCents, requestedBy: row.requestedBy, approvedBy },
    tx,
  });
}

/** The names behind a money row that a second person approved, for its audit row. */
function approvalMeta(approval: ApprovalClaim | undefined, approvedBy: string): Record<string, unknown> {
  return approval ? { approvalId: approval.id, requestedBy: approval.requestedBy, approvedBy } : {};
}

/** The address in an actor "admin:<email>", in lower case, or "". */
function actorAddress(actor: string): string {
  return actor.startsWith("admin:") ? actor.slice("admin:".length).trim().toLowerCase() : "";
}

// ------------------------------------------------------------------- top-ups

/**
 * Credit a payment to its owner, exactly once. The payment row is claimed with a
 * conditional PENDING to PAID update inside the wallet lock, so a second delivery
 * of the same webhook, a retry or a concurrent re-sync changes nothing.
 */
export async function creditPayment(input: {
  paymentId: string;
  paymentIntentId?: string | null;
  raw?: Record<string, unknown>;
}): Promise<{ credited: boolean; payment: Payment; availableCents: number }> {
  const found = await prisma.payment.findUnique({ where: { id: input.paymentId } });
  if (!found) throw new WalletError("PAYMENT_NOT_FOUND", "Payment not found");
  if (!Number.isInteger(found.amountCents) || found.amountCents <= 0) {
    throw new WalletError("INVALID_AMOUNT", "Payment amount is not valid");
  }
  return withWallet(found.userId, async (tx, wallet) => {
    const fresh = await tx.payment.findUniqueOrThrow({ where: { id: found.id } });
    let paymentIntentId = fresh.paymentIntentId ? null : input.paymentIntentId || null;
    if (paymentIntentId) {
      const taken = await tx.payment.findFirst({ where: { paymentIntentId, id: { not: found.id } }, select: { id: true } });
      if (taken) paymentIntentId = null;
    }
    const raw = { ...asObject(fresh.raw), ...(input.raw ?? {}) };
    const claimed = await tx.payment.updateMany({
      where: { id: found.id, status: "PENDING" },
      data: {
        status: "PAID",
        ...(paymentIntentId ? { paymentIntentId } : {}),
        raw: raw as Prisma.InputJsonValue,
      },
    });
    if (claimed.count !== 1) {
      const payment = await tx.payment.findUniqueOrThrow({ where: { id: found.id } });
      return { credited: false, payment, availableCents: availableCents(wallet) };
    }
    // The payment of a test (test-orders.ts) is credited like a top-up, and its ledger row names the test.
    const order = await tx.testOrder.findUnique({ where: { paymentId: found.id }, select: { id: true, tier: true, host: true } });
    const sold = order ? packageForTier(order.tier) : null;
    await addLot(tx, { userId: found.userId, cents: found.amountCents, source: found.provider, paymentId: found.id });
    await post(tx, wallet, [
      {
        kind: "TOPUP",
        amountCents: found.amountCents,
        meta: { paymentId: found.id, provider: found.provider, ...(order ? { orderId: order.id, test: sold ? testLabel(sold, order.host) : order.host } : {}) },
      },
    ]);
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: found.id } });
    return { credited: true, payment, availableCents: availableCents(wallet) };
  });
}

/**
 * Record a payment and credit it. Safe to repeat: the provider id is unique and a
 * payment that is already credited is returned as it is.
 */
export async function creditTopup(input: {
  userId: string;
  cents: number;
  provider: string;
  providerId: string;
  meta?: Record<string, unknown>;
}): Promise<Payment> {
  if (!Number.isInteger(input.cents) || input.cents < MIN_TOPUP_CENTS) throw new WalletError("INVALID_AMOUNT", "Minimum top-up is €50");
  if (input.cents > MAX_TOPUP_CENTS) throw new WalletError("INVALID_AMOUNT", "Maximum top-up is €100,000");
  await ensureWallet(input.userId);
  let payment = await prisma.payment.findUnique({ where: { providerId: input.providerId } });
  if (!payment) {
    try {
      payment = await prisma.payment.create({
        data: {
          userId: input.userId,
          provider: input.provider,
          providerId: input.providerId,
          amountCents: input.cents,
          status: "PENDING",
          raw: (input.meta ?? {}) as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      payment = await prisma.payment.findUnique({ where: { providerId: input.providerId } });
      if (!payment) throw error;
    }
  }
  if (payment.userId !== input.userId || payment.amountCents !== input.cents) {
    throw new WalletError("PAYMENT_MISMATCH", "This payment is recorded for another account or amount");
  }
  if (payment.status !== "PENDING") return payment;
  return (await creditPayment({ paymentId: payment.id, raw: input.meta })).payment;
}

/**
 * The payment row for a checkout that is about to start. Written under the wallet lock,
 * so two presses on the top-up button at the same moment get the same row: when the
 * customer already has a payment of this provider for the same amount that is still
 * PENDING and younger than `reuseWithinMs`, that one is returned (reused: true). The
 * caller then sends the customer back to the checkout that is already open instead of
 * opening a second one. With `reuseWithinMs` 0 a new row is always written.
 */
export async function openTopupPayment(input: {
  userId: string;
  cents: number;
  provider: string;
  reuseWithinMs: number;
}): Promise<{ payment: Payment; reused: boolean }> {
  if (!Number.isInteger(input.cents) || input.cents < MIN_TOPUP_CENTS) throw new WalletError("INVALID_AMOUNT", "Minimum top-up is €50");
  if (input.cents > MAX_TOPUP_CENTS) throw new WalletError("INVALID_AMOUNT", "Maximum top-up is €100,000");
  return withWallet(input.userId, async (tx) => {
    await refuseClosingAccount(tx, input.userId);
    if (input.reuseWithinMs > 0) {
      const recent = await tx.payment.findFirst({
        where: {
          userId: input.userId,
          provider: input.provider,
          status: "PENDING",
          amountCents: input.cents,
          createdAt: { gte: new Date(Date.now() - input.reuseWithinMs) },
        },
        orderBy: { createdAt: "desc" },
      });
      // The checkout of a test is that test's own (openTestOrder): a top-up never goes back to it.
      const ofTest = recent ? await tx.testOrder.findUnique({ where: { paymentId: recent.id }, select: { id: true } }) : null;
      if (recent && !ofTest) return { payment: recent, reused: true };
    }
    const payment = await tx.payment.create({
      data: {
        userId: input.userId,
        provider: input.provider,
        providerId: `pending_${randomUUID()}`,
        amountCents: input.cents,
        status: "PENDING",
        raw: { stage: "creating" },
      },
    });
    return { payment, reused: false };
  });
}

/**
 * The payment and the order of a test that is paid with a checkout of its own (test-orders.ts), written
 * together under the wallet lock: an order never exists without its payment, and a payment of a test never
 * without its order, so whoever learns first that it was paid (the webhook, the return page, the credits job)
 * finds the test to queue. The amount is the package price. Refused for an account whose deletion is scheduled.
 */
export async function openTestOrder(input: {
  userId: string;
  provider: string;
  cents: number;
  domainId: string;
  host: string;
  tier: "RECON" | "PENTEST" | "DEEP";
  premium?: boolean;
  /** The language of the report (src/lib/report-languages.ts). */
  language?: string;
  /** The context the customer took out of their previous report in the browser (src/lib/report-context.ts). */
  reportContext?: Prisma.InputJsonValue | null;
  authorization: Record<string, unknown>;
}): Promise<{ payment: Payment; order: TestOrder }> {
  if (budgetProblem(input.cents)) throw new WalletError("BUDGET_OUT_OF_RANGE", "The price of a test must be between €50 and €10,000");
  return withWallet(input.userId, async (tx) => {
    await refuseClosingAccount(tx, input.userId);
    const payment = await tx.payment.create({
      data: {
        userId: input.userId,
        provider: input.provider,
        providerId: `pending_${randomUUID()}`,
        amountCents: input.cents,
        status: "PENDING",
        raw: { stage: "creating", purpose: "test" },
      },
    });
    const order = await tx.testOrder.create({
      data: {
        userId: input.userId,
        domainId: input.domainId,
        host: input.host,
        tier: input.tier,
        premium: input.premium === true,
        language: reportLanguage(input.language),
        priorContext: Boolean(input.reportContext),
        reportContext: input.reportContext === undefined || input.reportContext === null ? Prisma.DbNull : input.reportContext,
        priceCents: input.cents,
        paymentId: payment.id,
        status: "pending",
        authorization: input.authorization as Prisma.InputJsonValue,
      },
    });
    return { payment, order };
  });
}

/**
 * Close a payment that will never be paid (checkout expired, cancelled or failed).
 * Only a PENDING payment changes, and a FAILED payment can never be credited later.
 * The order of a test paid with it is cancelled with it.
 */
export async function failPayment(input: { paymentId: string; reason: string }): Promise<{ changed: boolean }> {
  const found = await prisma.payment.findUnique({ where: { id: input.paymentId } });
  if (!found) throw new WalletError("PAYMENT_NOT_FOUND", "Payment not found");
  return withWallet(found.userId, async (tx) => {
    const fresh = await tx.payment.findUniqueOrThrow({ where: { id: found.id } });
    const raw = { ...asObject(fresh.raw), checkoutUrl: null, reason: input.reason, closedAt: new Date().toISOString() };
    const closed = await tx.payment.updateMany({
      where: { id: found.id, status: "PENDING" },
      data: { status: "FAILED", raw: raw as Prisma.InputJsonValue },
    });
    if (closed.count === 1) await cancelOrderOf(tx, found.id, input.reason);
    return { changed: closed.count === 1 };
  });
}

/** The order of a test whose payment will never be paid is cancelled: nothing was taken, nothing is queued. */
async function cancelOrderOf(tx: Tx, paymentId: string, reason: string): Promise<void> {
  await tx.testOrder.updateMany({ where: { paymentId, status: "pending", runId: null }, data: { status: "cancelled", failReason: reason.slice(0, 190) } });
}

/**
 * Add provider facts to a payment: the payment intent, a receipt link. Runs under
 * the wallet lock, so a note that arrives together with the credit is never lost.
 */
export async function annotatePayment(input: {
  paymentId: string;
  paymentIntentId?: string | null;
  receiptUrl?: string | null;
  raw?: Record<string, unknown>;
}): Promise<void> {
  const found = await prisma.payment.findUnique({ where: { id: input.paymentId } });
  if (!found) throw new WalletError("PAYMENT_NOT_FOUND", "Payment not found");
  await withWallet(found.userId, async (tx) => {
    const fresh = await tx.payment.findUniqueOrThrow({ where: { id: found.id } });
    const data: Prisma.PaymentUncheckedUpdateInput = {
      raw: { ...asObject(fresh.raw), ...(input.raw ?? {}), ...(input.receiptUrl ? { receiptUrl: input.receiptUrl } : {}) } as Prisma.InputJsonValue,
    };
    if (input.receiptUrl && input.receiptUrl.length <= 190) data.invoiceUrl = input.receiptUrl;
    if (input.paymentIntentId && !fresh.paymentIntentId) {
      const taken = await tx.payment.findFirst({ where: { paymentIntentId: input.paymentIntentId, id: { not: fresh.id } }, select: { id: true } });
      if (!taken) data.paymentIntentId = input.paymentIntentId;
    }
    await tx.payment.update({ where: { id: fresh.id }, data });
  });
}

/** The local payment provider: credit at once, no money involved. Callers gate it with devFlag("ALLOW_DEV_PAYMENTS"). */
export async function topUpDev(userId: string, cents: number) {
  return creditTopup({
    userId,
    cents,
    provider: "dev",
    providerId: `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    meta: { mode: "local" },
  });
}

// --------------------------------------------------------------------- holds

/**
 * Queue a run and hold the price of its package, or refuse. The check and the hold happen
 * under the wallet lock, so parallel requests cannot hold more than is there.
 * Credit that has expired is taken off first: it cannot pay for a new run.
 * `inTx` runs in the same transaction, for rows that must exist with the run. It must
 * write through its `tx` only: the transaction can be run again after a deadlock.
 *
 * With `orderId` the run is the test of a paid order (test-orders.ts) and is claimed for it in the
 * same transaction: an order that has a run already, or that is no longer pending, is refused
 * (ORDER_CLOSED) before anything is written. Every claim of an order happens here, under the lock of
 * its owner's wallet, so two callers that learn of the payment at the same moment queue one run.
 */
export async function createRunWithHold(input: {
  userId: string;
  domainId: string;
  url: string;
  host: string;
  tier: "RECON" | "PENTEST" | "DEEP";
  mode: "RECON" | "PENTEST";
  aggressive: boolean;
  customerBudgetCents: number;
  internalCapCents: number;
  /** The premium-agent variant of this run; requestedModel is the provider model the worker must use. */
  premium?: boolean;
  requestedModel?: string | null;
  /** The language of the report (src/lib/report-languages.ts). */
  language?: string;
  /** The context the customer took out of their previous report in the browser; null: start without one. */
  reportContext?: Prisma.InputJsonValue | null;
  orderId?: string;
  inTx?: (tx: Prisma.TransactionClient, run: Run) => Promise<void>;
}): Promise<Run> {
  if (budgetProblem(input.customerBudgetCents)) {
    throw new WalletError("BUDGET_OUT_OF_RANGE", "The price of a test must be between €50 and €10,000");
  }
  const cap = internalCapCents(input.customerBudgetCents);
  let expiredCents = 0;
  const queued = await withWallet(input.userId, async (tx, wallet) => {
    expiredCents = 0;
    if (input.orderId) {
      const order = await tx.testOrder.findUnique({ where: { id: input.orderId }, select: { userId: true, runId: true, status: true } });
      if (!order || order.userId !== input.userId) throw new WalletError("ORDER_NOT_FOUND", "Order not found");
      if (order.runId || order.status !== "pending") throw new WalletError("ORDER_CLOSED", "This order has no test left to queue");
    }
    await refuseClosingAccount(tx, input.userId);
    expiredCents = (await applyExpiry(tx, wallet, new Date())).expiredCents;
    if (wallet.balanceCents - wallet.heldCents < input.customerBudgetCents) {
      throw new WalletError("INSUFFICIENT_BALANCE", "Insufficient balance");
    }
    const domain = await tx.domain.findFirst({
      where: { id: input.domainId, userId: input.userId, status: "VERIFIED" },
    });
    if (!domain) throw new WalletError("DOMAIN_NOT_VERIFIED", "Domain is not verified");
    if (domain.expiresAt && domain.expiresAt < new Date()) throw new WalletError("DOMAIN_EXPIRED", "Domain verification expired");
    if (domain.hostname !== input.host && domain.hostname !== `www.${input.host}` && `www.${domain.hostname}` !== input.host) {
      throw new WalletError("TARGET_MISMATCH", "Target does not match verified domain");
    }
    const run = await tx.run.create({
      data: {
        userId: input.userId,
        domainId: domain.id,
        url: input.url,
        host: input.host,
        tier: input.tier,
        premium: input.premium === true,
        requestedModel: input.requestedModel ?? null,
        mode: input.mode,
        engine: "SWARM",
        status: "QUEUED",
        customerBudgetCents: input.customerBudgetCents,
        internalCapCents: cap,
        language: reportLanguage(input.language),
        priorContext: Boolean(input.reportContext),
        reportContext: input.reportContext === undefined || input.reportContext === null ? Prisma.DbNull : input.reportContext,
        briefingPlan: {},
      },
    });
    await post(tx, wallet, [
      {
        kind: "HOLD",
        amountCents: -input.customerBudgetCents,
        runId: run.id,
        meta: { tier: input.tier, budgetCents: input.customerBudgetCents, ...(input.orderId ? { orderId: input.orderId } : {}) },
      },
    ]);
    if (input.orderId) {
      const claimed = await tx.testOrder.updateMany({
        where: { id: input.orderId, runId: null, status: "pending" },
        // The run holds the context from here on; the order keeps no copy of it.
        data: { runId: run.id, status: "queued", failReason: null, reportContext: Prisma.DbNull },
      });
      if (claimed.count !== 1) throw new WalletError("ORDER_CLOSED", "This order has no test left to queue");
    }
    if (input.inTx) await input.inTx(tx, run);
    return run;
  });
  // Only reached when the hold was placed, so the expiry that went with it is final.
  if (expiredCents > 0) await tellExpired(input.userId, expiredCents);
  return queued;
}

// ---------------------------------------------------------------- settlement

export type SettleRunInput = {
  runId: string;
  status: "COMPLETE" | "PARTIAL" | "FAILED" | "CANCELLED" | "INCONCLUSIVE";
  internalCostCents: number;
  /** From isCleanResult(), honoured for COMPLETE only. */
  clean?: boolean;
  /** An abuse stop without valid authorization costs nothing. */
  waiveCharge?: boolean;
  source: "worker" | "admin" | "customer" | "system" | "mock";
  runData?: { findings?: unknown; coverage?: unknown; error?: string | null };
  inTx?: (tx: Prisma.TransactionClient, run: Run) => Promise<void>;
};

export type SettleRunResult = {
  settled: boolean;
  run: Run;
  chargedCents: number;
  cleanCreditCents: number;
  releasedCents: number;
  availableCents: number;
};

/**
 * Finish a run and settle its money, exactly once.
 *
 * In one transaction: lock the wallet, move the run from QUEUED, RUNNING, REPORTING
 * or PENDING_VERIFICATION to the final status (a compare-and-set, so a repeat finds
 * nothing to move), release the hold, charge what pricing.computeSettlement says (the
 * package price for COMPLETE, the work done for PARTIAL and CANCELLED), apply the
 * clean-result credit, take the charge out of the credit lots (those of the test's own
 * payment first, then the oldest) and write RELEASE, CHARGE and CLEAN_CREDIT rows.
 *
 * A repeat, or a run that was already finished, returns settled: false and moves no money.
 *
 * chargedCents is what the customer pays for the run after a credit that was applied
 * now. A clean-result credit above €300 is not applied: it becomes a Refund row with
 * status pending_review and the full charge stands until an admin decides.
 *
 * A referred account (User.referrerId, src/lib/referrals.ts) also gets one ReferralFee row in
 * the same transaction: 20% of the clean fee that was kept on a clean run, 20% of the net charge
 * on a normal run, nothing on a zero charge; nothing on a run outside the 12 months after the
 * account's first paid run. The customer's charge and the ledger rows do not change for it.
 *
 * The run row gets: status, chargedCents, internalCostCents, cleanCert (COMPLETE only),
 * finishedAt, heartbeatAt, leaseExpiresAt null and whatever runData carries. Everything
 * else about the run (egress, notifications, delivery) belongs to the caller, inside
 * inTx or after. When inTx throws, the whole settlement is undone. inTx must write
 * through its `tx` only: the transaction can be run again after a deadlock.
 *
 * The run row may be written by others while this runs (a worker heartbeat, progress):
 * the transaction is READ COMMITTED and the status change is a compare-and-set, so
 * such a write does not fail the settlement, and the settlement overwrites nothing
 * but the columns listed above.
 */
export async function settleRun(input: SettleRunInput): Promise<SettleRunResult> {
  const cost = input.internalCostCents;
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) {
    throw new WalletError("INVALID_COST", "internalCostCents must be a number of cents, zero or more");
  }
  const internalCost = Math.ceil(cost);
  const first = await prisma.run.findUnique({ where: { id: input.runId }, select: { userId: true } });
  if (!first) throw new WalletError("RUN_NOT_FOUND", "Run not found");

  let reviewCents = 0;
  let kept = { cents: 0, until: new Date(0) };
  const result = await withWallet(first.userId, async (tx, wallet): Promise<SettleRunResult> => {
    reviewCents = 0;
    kept = { cents: 0, until: new Date(0) };
    const current = await tx.run.findUnique({ where: { id: input.runId } });
    if (!current) throw new WalletError("RUN_NOT_FOUND", "Run not found");
    const active = (SETTLEABLE_RUN_STATUSES as readonly string[]).includes(current.status);
    const unsettled = (run: Run): SettleRunResult => ({
      settled: false,
      run,
      chargedCents: run.chargedCents,
      cleanCreditCents: 0,
      releasedCents: 0,
      availableCents: availableCents(wallet),
    });
    if (!active) return unsettled(current);

    // A free retest of a Pentest or a Deep test, queued before that offer ended (retests.ts), has no hold: it releases
    // nothing and costs nothing, so its settlement writes no ledger row and leaves the wallet as it is.
    const free = Boolean(current.retestOfRunId);
    // The clean fee is the package's own: the Quick scan keeps €50, the Pentest €125, the Deep
    // €275 (Elite: €100, €170, €390), because a clean run may spend its whole internal cap.
    // The values live in pricing.ts (CLEAN_FEE_CENTS / ELITE_CLEAN_FEE_CENTS, cleanFeeCents()).
    const cleanFee = cleanFeeCents(current.tier, current.premium);
    const plan = computeSettlement({
      status: input.status as SettlementStatus,
      budgetCents: current.customerBudgetCents,
      internalCostCents: internalCost,
      clean: input.clean,
      waiveCharge: input.waiveCharge,
      free,
      maxChargeCents: wallet.balanceCents,
      cleanFeeCents: cleanFee,
    });
    const intended = computeSettlement({
      status: input.status as SettlementStatus,
      budgetCents: current.customerBudgetCents,
      internalCostCents: internalCost,
      clean: input.clean,
      waiveCharge: input.waiveCharge,
      free,
      cleanFeeCents: cleanFee,
    });
    const held = free ? 0 : current.customerBudgetCents;
    const released = Math.min(held, wallet.heldCents);

    const finishedAt = new Date();
    const data: Prisma.RunUncheckedUpdateManyInput = {
      status: input.status,
      chargedCents: plan.netChargeCents,
      internalCostCents: internalCost,
      cleanCert: input.status === "COMPLETE" ? plan.clean : null,
      finishedAt,
      heartbeatAt: finishedAt,
      leaseExpiresAt: null,
    };
    if (input.runData?.findings !== undefined && input.runData.findings !== null) data.findings = input.runData.findings as Prisma.InputJsonValue;
    if (input.runData?.coverage !== undefined && input.runData.coverage !== null) data.coverage = input.runData.coverage as Prisma.InputJsonValue;
    if (input.runData?.error !== undefined) data.error = input.runData.error === null ? null : String(input.runData.error).slice(0, 4000);

    const moved = await tx.run.updateMany({
      where: { id: current.id, status: { in: [...SETTLEABLE_RUN_STATUSES] } },
      data,
    });
    if (moved.count !== 1) return unsettled(await tx.run.findUniqueOrThrow({ where: { id: current.id } }));

    // A test that was paid with a checkout of its own is charged from that payment first, so its invoice
    // and what is left of it (a refund, a credit note) stay with that test.
    const order = await tx.testOrder.findUnique({ where: { runId: current.id }, select: { paymentId: true } });
    const charged: LotShare[] = [];
    const unallocated = await takeFromLots(tx, current.userId, plan.netChargeCents, order?.paymentId ?? null, charged);

    // What the hold gives back and the charge did not use. Where that credit is at or
    // past the end of its 42 days it stays valid for a week from now, so a run that
    // ends after the date never hands the hold back only for it to expire.
    const backCents = Math.max(0, released - plan.netChargeCents);
    const lotsNow = backCents > 0 ? await tx.creditLot.findMany({ where: { userId: current.userId, remainingCents: { gt: 0 } } }) : [];
    const keep = planHoldRelease(lotsNow, { now: finishedAt, stillHeldCents: wallet.heldCents - released, releasedCents: backCents });
    for (const part of keep.keeps) {
      const lot = lotsNow.find((entry) => entry.id === part.id);
      if (!lot) continue;
      let keptLotId = lot.id;
      if (part.wholeLot) {
        await tx.creditLot.update({ where: { id: lot.id }, data: { expiresAt: keep.until } });
      } else {
        // Only part of this lot came back from the hold: that part gets a lot of its own
        // with the new date, the rest keeps the date it had.
        await tx.creditLot.update({ where: { id: lot.id }, data: { remainingCents: { decrement: part.keepCents } } });
        const split = await tx.creditLot.create({
          data: {
            userId: lot.userId,
            cents: part.keepCents,
            remainingCents: part.keepCents,
            source: lot.source,
            paymentId: lot.paymentId,
            expiresAt: keep.until,
            createdAt: lot.createdAt,
          },
        });
        keptLotId = split.id;
      }
      // The mark by which the wallet page and the reminders know this lot's date was set by a release.
      await audit({
        actor: "system",
        action: KEPT_ACTION,
        target: `lot:${keptLotId}`,
        userId: current.userId,
        meta: {
          runId: current.id,
          cents: part.keepCents,
          until: keep.until.toISOString(),
          was: lot.expiresAt.toISOString(),
          ...(part.wholeLot ? {} : { splitFrom: lot.id }),
        },
        tx,
        ip: null,
        userAgent: null,
      });
    }

    const meta = { source: input.source, status: input.status };
    await post(tx, wallet, [
      {
        kind: "RELEASE",
        amountCents: released,
        runId: current.id,
        meta: keep.totalCents > 0 ? { ...meta, graceCents: keep.totalCents, graceUntil: keep.until.toISOString() } : meta,
      },
      {
        kind: "CHARGE",
        amountCents: -plan.grossChargeCents,
        runId: current.id,
        meta: { ...meta, ...(input.waiveCharge ? { waived: true } : {}), ...(unallocated ? { unallocatedCents: unallocated } : {}) },
      },
      { kind: "CLEAN_CREDIT", amountCents: plan.cleanCreditCents, runId: current.id, meta: { ...meta, keptCents: plan.keepCents } },
    ]);

    // Referral fee (src/lib/referrals.ts): one row per run, written in this same transaction, so the
    // fee and the charge stand or fall together. A clean run pays 20% of the clean fee that is kept
    // (plan.keepCents, not the package price: a clean Pentest or Deep run waits for the clean-credit
    // review with the full charge standing), a normal run 20% of the net charge, and nothing on a
    // zero, waived, free, failed or inconclusive run. The first paid run stamps referralFirstPaidAt
    // and starts the 12-month window; a run outside it earns nothing. The customer's charge and the
    // ledger rows above are not changed by any of this.
    const referred = await tx.user.findUnique({
      where: { id: current.userId },
      select: { email: true, referrerId: true, referralLinkId: true, referralFirstPaidAt: true, referrer: { select: { email: true } } },
    });
    if (referred?.referrerId) {
      const decision = referralFeeForRun({
        referrerId: referred.referrerId,
        referrerEmail: referred.referrer?.email ?? null,
        userEmail: referred.email,
        baseCents: referralFeeBaseCents(plan),
        firstPaidAt: referred.referralFirstPaidAt,
        paidAt: finishedAt,
      });
      if (decision.firstPaidAt) {
        // Compare-and-set on null: the first paid run is the one that starts the window, whatever else lands at once.
        await tx.user.updateMany({
          where: { id: current.userId, referralFirstPaidAt: null },
          data: { referralFirstPaidAt: decision.firstPaidAt },
        });
      }
      if (decision.eligible && decision.feeCents > 0) {
        // runId is unique: one fee per run, and a repeated or racing settlement can never add a second.
        await tx.referralFee.upsert({
          where: { runId: current.id },
          update: {},
          create: {
            referrerId: referred.referrerId,
            runId: current.id,
            userId: current.userId,
            linkId: referred.referralLinkId ?? null,
            baseCents: decision.baseCents,
            feeCents: decision.feeCents,
            status: "PENDING",
          },
        });
        await audit({
          actor: "system",
          action: "referral.fee",
          target: `run:${current.id}`,
          userId: current.userId,
          meta: {
            referrerId: referred.referrerId,
            linkId: referred.referralLinkId ?? null,
            baseCents: decision.baseCents,
            feeCents: decision.feeCents,
          },
          tx,
          ip: null,
          userAgent: null,
        });
      }
    }

    if (plan.reviewCreditCents > 0) {
      const review = await tx.refund.create({
        data: {
          userId: current.userId,
          runId: current.id,
          amountCents: plan.reviewCreditCents,
          reason: "clean_result",
          status: "pending_review",
        },
      });
      // The top-ups whose credit paid this charge, in the order it was taken. An approved
      // credit goes back to them (cleanCreditParts), so it is unused credit of those top-ups
      // and staff can send it to the card with an ordinary refund.
      const paidFrom = sharesByPayment(charged);
      await audit({
        actor: "system",
        action: "clean_credit.review_needed",
        target: `refund:${review.id}`,
        userId: current.userId,
        meta: {
          runId: current.id,
          creditCents: plan.reviewCreditCents,
          chargeCents: plan.grossChargeCents,
          ...(paidFrom.length ? { paidFrom } : {}),
        },
        tx,
        ip: null,
        userAgent: null,
      });
    }

    // Books that were already off before this run: say so instead of hiding it.
    const holdGap = held - released;
    const chargeGap = intended.grossChargeCents - plan.grossChargeCents;
    if (holdGap > 0 || chargeGap > 0 || unallocated > 0) {
      await audit({
        actor: "system",
        action: "wallet.shortfall",
        target: `run:${current.id}`,
        userId: current.userId,
        meta: { missingHoldCents: holdGap, unchargedCents: chargeGap, unallocatedLotCents: unallocated },
        tx,
        ip: null,
        userAgent: null,
      });
    }

    const run = await tx.run.findUniqueOrThrow({ where: { id: current.id } });
    if (input.inTx) await input.inTx(tx, run);
    reviewCents = plan.reviewCreditCents;
    kept = { cents: keep.totalCents, until: keep.until };
    return {
      settled: true,
      run,
      chargedCents: plan.netChargeCents,
      cleanCreditCents: plan.cleanCreditCents,
      releasedCents: released,
      availableCents: availableCents(wallet),
    };
  });

  // The money side of a clean result, told once: this code is only reached by the one
  // call that settled the run. Everything else about the run is the caller's to tell.
  if (result.settled && result.cleanCreditCents > 0) {
    await tell({
      userId: result.run.userId,
      kind: "clean_credit",
      key: "walletCleanResult",
      params: { host: result.run.host, keptCents: result.chargedCents, creditCents: result.cleanCreditCents },
      href: `/assessments/${result.run.id}`,
    });
  } else if (result.settled && reviewCents > 0) {
    await tell({
      userId: result.run.userId,
      kind: "clean_credit_review",
      key: "walletCleanResultCheck",
      params: { host: result.run.host, creditCents: reviewCents },
      href: `/assessments/${result.run.id}`,
    });
  }
  // Credit that came back from the hold with a new date: the customer is told that date, once.
  if (result.settled && kept.cents > 0) {
    await tell({
      userId: result.run.userId,
      kind: "credit_kept",
      key: "walletCreditKept",
      params: { amountCents: kept.cents, host: result.run.host, days: HOLD_RELEASE_GRACE_DAYS, date: dateLabel(kept.until) },
      href: "/wallet",
    });
  }
  return result;
}

/**
 * How an approved clean credit is split over new credit lots. It goes back to the top-ups
 * whose credit paid the run's charge (settleRun wrote them down when the credit went to
 * review): the credit taken last first, and never more per top-up than was taken from it.
 * So the credit counts as unused credit of those top-ups, and when the customer wants it
 * on their card staff refund it from such a top-up like any other unused credit. Only a
 * top-up of this customer that is still PAID takes a part. Whatever is left, and the whole
 * credit when there is no such record, is credit of its own.
 */
async function cleanCreditParts(tx: Tx, refund: Refund): Promise<LotShare[]> {
  const marker = await tx.auditLog.findFirst({
    where: { target: `refund:${refund.id}`, action: "clean_credit.review_needed" },
    orderBy: { createdAt: "asc" },
    select: { meta: true },
  });
  const listed = asObject(marker?.meta).paidFrom;
  const shares: Array<{ paymentId: string; cents: number }> = [];
  for (const entry of Array.isArray(listed) ? listed : []) {
    const share = asObject(entry);
    if (typeof share.paymentId === "string" && typeof share.cents === "number" && Number.isInteger(share.cents) && share.cents > 0) {
      shares.push({ paymentId: share.paymentId, cents: share.cents });
    }
  }
  const paid = shares.length
    ? await tx.payment.findMany({
        where: { id: { in: shares.map((share) => share.paymentId) }, userId: refund.userId, status: "PAID" },
        select: { id: true },
      })
    : [];
  const usable = new Set(paid.map((payment) => payment.id));
  const parts: LotShare[] = [];
  let left = refund.amountCents;
  for (const share of [...shares].reverse()) {
    if (left <= 0) break;
    if (!usable.has(share.paymentId)) continue;
    const cents = Math.min(left, share.cents);
    parts.push({ paymentId: share.paymentId, cents });
    left -= cents;
  }
  if (left > 0) parts.push({ paymentId: null, cents: left });
  return parts;
}

/**
 * Decide a clean-result credit that waited for review (Refund.status pending_review).
 * Approve: the credit is added as fresh 42-day credit of the top-ups that paid for the
 * run (cleanCreditParts) and the run's charge drops to what we keep. Decline: nothing
 * moves. Either way the customer is told and the decision is audited. A second decision
 * is refused.
 */
/** The clean credit behind a review item, refused when it is not one or is on the staff member's own account. */
async function cleanCreditFor(input: { refundId: string; actor: string; actorUserId?: string | null }): Promise<Refund> {
  const found = await prisma.refund.findUnique({ where: { id: input.refundId } });
  if (!found || found.reason !== "clean_result") throw new WalletError("REFUND_NOT_FOUND", "Review item not found");
  // Nobody decides a credit on their own account: compared by id and by the address in the actor, as adjustWallet does.
  const owner = await prisma.user.findUnique({ where: { id: found.userId }, select: { email: true } });
  const actorEmail = actorAddress(input.actor);
  if ((input.actorUserId && input.actorUserId === found.userId) || (actorEmail && actorEmail === (owner?.email || "").trim().toLowerCase())) {
    throw new WalletError("OWN_ACCOUNT", "Staff cannot decide a credit on their own account");
  }
  return found;
}

/**
 * What approving a clean credit would credit, without moving anything: for a request to a second
 * approver (S3d). Throws what decideCleanCredit() would throw, and ALREADY_DECIDED when it no
 * longer waits for review.
 */
export async function previewCleanCredit(input: { refundId: string; actor: string; actorUserId?: string | null }): Promise<{ amountCents: number; userId: string; runId: string | null }> {
  const found = await cleanCreditFor(input);
  if (found.status !== "pending_review") throw new WalletError("ALREADY_DECIDED", "This credit was already decided");
  return { amountCents: found.amountCents, userId: found.userId, runId: found.runId };
}

export async function decideCleanCredit(input: {
  refundId: string;
  approve: boolean;
  actor: string;
  /** The account the staff member is signed in with, when the caller knows it. */
  actorUserId?: string | null;
  note?: string;
  /** An approval by a second person (S3d): `actor` is the approver, and the request is claimed with the credit. */
  approval?: ApprovalClaim;
}): Promise<{ refund: Refund; creditedCents: number; availableCents: number }> {
  const found = await cleanCreditFor(input);
  const result = await withWallet(found.userId, async (tx, wallet) => {
    if (input.approval) await claimApproval(tx, input.approval, input.actor, input.actorUserId);
    const claimed = await tx.refund.updateMany({
      where: { id: found.id, status: "pending_review" },
      data: { status: input.approve ? "approved" : "declined" },
    });
    if (claimed.count !== 1) throw new WalletError("ALREADY_DECIDED", "This credit was already decided");
    if (input.approve) {
      for (const part of await cleanCreditParts(tx, found)) {
        await addLot(tx, { userId: found.userId, cents: part.cents, source: "clean_credit", paymentId: part.paymentId });
      }
      await post(tx, wallet, [
        { kind: "CLEAN_CREDIT", amountCents: found.amountCents, runId: found.runId, meta: { refundId: found.id, reviewed: true } },
      ]);
      if (found.runId) {
        await tx.run.updateMany({
          where: { id: found.runId, chargedCents: { gte: found.amountCents } },
          data: { chargedCents: { decrement: found.amountCents } },
        });
      }
    }
    await audit({
      actor: input.actor,
      action: input.approve ? "clean_credit.approve" : "clean_credit.decline",
      target: `refund:${found.id}`,
      userId: found.userId,
      meta: {
        runId: found.runId,
        cents: found.amountCents,
        ...(input.note ? { note: input.note.slice(0, 500) } : {}),
        ...approvalMeta(input.approval, input.actor),
      },
      tx,
    });
    const refund = await tx.refund.findUniqueOrThrow({ where: { id: found.id } });
    return { refund, creditedCents: input.approve ? found.amountCents : 0, availableCents: availableCents(wallet) };
  });
  await tell({
    userId: found.userId,
    kind: input.approve ? "clean_credit" : "clean_credit_declined",
    key: input.approve ? "walletCleanCreditAdded" : "walletCleanCreditDeclined",
    params: { amountCents: found.amountCents, support: supportAddress() },
    href: found.runId ? `/assessments/${found.runId}` : "/wallet",
  });
  return result;
}

// -------------------------------------------------------------------- expiry

async function applyExpiry(tx: Tx, wallet: LockedWallet, now: Date): Promise<{ expiredCents: number; lots: number }> {
  const lots = await tx.creditLot.findMany({ where: { userId: wallet.userId, remainingCents: { gt: 0 } } });
  if (!lots.some((lot) => lot.expiresAt.getTime() <= now.getTime())) return { expiredCents: 0, lots: 0 };
  const plan = planLotExpiry(lots, { now, balanceCents: wallet.balanceCents, heldCents: wallet.heldCents });
  if (plan.totalCents <= 0) return { expiredCents: 0, lots: 0 };
  const rows: LedgerRow[] = [];
  for (const expiry of plan.expiries) {
    await tx.creditLot.update({ where: { id: expiry.id }, data: { remainingCents: expiry.remainingCents } });
    rows.push({ kind: "EXPIRY", amountCents: -expiry.expireCents, meta: { lotId: expiry.id } });
  }
  await post(tx, wallet, rows);
  await audit({
    actor: "system",
    action: "credit.expire",
    target: `user:${wallet.userId}`,
    userId: wallet.userId,
    meta: { cents: plan.totalCents, lots: plan.expiries.map((expiry) => ({ id: expiry.id, cents: expiry.expireCents })) },
    tx,
    ip: null,
    userAgent: null,
  });
  return { expiredCents: plan.totalCents, lots: plan.expiries.length };
}

/** Take expired credit off one customer's wallet now. Used before the wallet is shown, so the page never shows credit that is gone. */
export async function expireCreditLotsForUser(userId: string, now: Date = new Date()): Promise<{ expiredCents: number; lots: number }> {
  const due = await prisma.creditLot.findFirst({
    where: { userId, remainingCents: { gt: 0 }, expiresAt: { lte: now } },
    select: { id: true },
  });
  if (!due) return { expiredCents: 0, lots: 0 };
  const result = await withWallet(userId, (tx, wallet) => applyExpiry(tx, wallet, now));
  // Each cent expires once, under the wallet lock, so this is told once however many
  // jobs and page views try at the same moment.
  if (result.expiredCents > 0) await tellExpired(userId, result.expiredCents);
  return result;
}

/**
 * The wallet as a page should show it. Credit that passed its date is taken off first,
 * as the wallet page has always done, then the row is returned. Every page that shows
 * "available" reads the wallet through this, so they all show the same figure and none
 * of them counts credit that is already gone.
 * A clean-up that fails is logged and the page still gets the row.
 */
export async function walletForDisplay(userId: string): Promise<Wallet> {
  await expireCreditLotsForUser(userId).catch((error) => {
    console.error("[wallet] expiry before display failed:", error instanceof Error ? error.message : error);
  });
  return ensureWallet(userId);
}

async function remindLot(lotId: string, now: Date): Promise<boolean> {
  const lot = await prisma.creditLot.findUnique({ where: { id: lotId }, select: { userId: true } });
  if (!lot) return false;
  // The reminder is claimed as an audit row written under the wallet lock, so two job
  // runs at once cannot both send it. The notice itself goes out after the lock is gone.
  const claim = await withWallet(lot.userId, async (tx) => {
    const fresh = await tx.creditLot.findUnique({ where: { id: lotId } });
    if (!fresh) return null;
    const target = `lot:${lotId}`;
    // A date that a hold release set was told to the customer then: no reminder for it.
    const kept = await tx.auditLog.findFirst({ where: { target, action: KEPT_ACTION }, select: { id: true } });
    const [due] = dueLotReminders([{ ...fresh, kept: Boolean(kept) }], now);
    if (!due) return null;
    const action = `credit.reminder.${due.stage}`;
    const sent = await tx.auditLog.findFirst({ where: { target, action }, select: { id: true } });
    if (sent) return null;
    const marker = await audit({
      actor: "system",
      action,
      target,
      userId: fresh.userId,
      meta: { daysLeft: due.daysLeft, cents: fresh.remainingCents },
      tx,
      ip: null,
      userAgent: null,
    });
    return { markerId: marker.id, userId: fresh.userId, daysLeft: due.daysLeft, cents: fresh.remainingCents, expiresAt: fresh.expiresAt };
  });
  if (!claim) return false;
  try {
    const { notify } = await import("@/lib/notifications");
    await notify({
      userId: claim.userId,
      kind: "credit_expiring",
      key: "walletExpiring",
      params: { days: claim.daysLeft, amountCents: claim.cents, date: dateLabel(claim.expiresAt) },
      href: "/wallet",
      email: true,
    });
  } catch (error) {
    // Not sent: give the claim back so the next run tries again.
    await prisma.auditLog.deleteMany({ where: { id: claim.markerId } });
    throw error;
  }
  return true;
}

/**
 * The `credits` job. Removes credit that passed its 42 days (never credit that is
 * reserved for a queued or running run), sends the reminders of day 30 and 38,
 * closes or credits card payments that are still pending a day after checkout, and
 * queues the test of a paid order that nobody queued yet (test-orders.ts).
 * Safe to run twice at once and on two instances: all work happens per customer
 * under the wallet lock.
 *
 * The scheduled job passes nothing and covers everyone. With `scope.userIds` a run is
 * limited to the credit of those customers and leaves card payments and orders alone:
 * for tests that share a database with other tests.
 */
export async function expireCreditLots(scope?: { userIds?: string[] }): Promise<{
  customers: number;
  expiredLots: number;
  expiredCents: number;
  reminders: number;
  stalePayments: { checked: number; credited: number; closed: number; errors: number };
  orders: { checked: number; queued: number; failed: number; errors: number };
  errors: number;
}> {
  const now = new Date();
  const only = scope?.userIds ? { userId: { in: scope.userIds } } : {};
  const summary = {
    customers: 0,
    expiredLots: 0,
    expiredCents: 0,
    reminders: 0,
    stalePayments: { checked: 0, credited: 0, closed: 0, errors: 0 },
    orders: { checked: 0, queued: 0, failed: 0, errors: 0 },
    errors: 0,
  };

  const due = await prisma.creditLot.findMany({
    where: { ...only, remainingCents: { gt: 0 }, expiresAt: { lte: now } },
    select: { userId: true },
    distinct: ["userId"],
    take: 1000,
  });
  for (const { userId } of due) {
    try {
      const result = await expireCreditLotsForUser(userId, now);
      if (result.expiredCents > 0) {
        summary.customers += 1;
        summary.expiredLots += result.lots;
        summary.expiredCents += result.expiredCents;
      }
    } catch (error) {
      summary.errors += 1;
      console.error(`[wallet] expiry failed for user ${userId}`, error instanceof Error ? error.message : error);
    }
  }

  const horizon = new Date(now.getTime() + 13 * 24 * 60 * 60 * 1000);
  const soon = await prisma.creditLot.findMany({
    where: { ...only, remainingCents: { gt: 0 }, expiresAt: { gt: now, lte: horizon } },
    orderBy: { expiresAt: "asc" },
    take: 2000,
  });
  const keptRows = soon.length
    ? await prisma.auditLog.findMany({ where: { action: KEPT_ACTION, target: { in: soon.map((lot) => `lot:${lot.id}`) } }, select: { target: true } })
    : [];
  const keptLots = new Set(keptRows.map((row) => row.target));
  for (const reminder of dueLotReminders(soon.map((lot) => ({ ...lot, kept: keptLots.has(`lot:${lot.id}`) })), now)) {
    try {
      if (await remindLot(reminder.id, now)) summary.reminders += 1;
    } catch (error) {
      summary.errors += 1;
      console.error(`[wallet] reminder failed for lot ${reminder.id}`, error instanceof Error ? error.message : error);
    }
  }

  if (scope?.userIds) return summary;
  try {
    // Loaded here, not at the top: stripe-payments imports this module.
    const { reconcileStalePayments } = await import("@/lib/stripe-payments");
    summary.stalePayments = await reconcileStalePayments();
    summary.errors += summary.stalePayments.errors;
  } catch (error) {
    summary.errors += 1;
    console.error("[wallet] stale payment check failed", error instanceof Error ? error.message : error);
  }
  try {
    // Loaded here, not at the top: test-orders imports this module.
    const { fulfilPaidOrders } = await import("@/lib/test-orders");
    summary.orders = await fulfilPaidOrders();
    summary.errors += summary.orders.errors;
  } catch (error) {
    summary.errors += 1;
    console.error("[wallet] paid order check failed", error instanceof Error ? error.message : error);
  }
  return summary;
}

// ------------------------------------------------------------------- refunds

/**
 * How much of a top-up can go back to the card: what is left of its own credit lot,
 * never more than was paid minus what was already refunded, and never money that is
 * held for a run.
 */
export async function refundableCents(paymentId: string): Promise<number> {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.status !== "PAID") return 0;
  const [wallet, lots, refunds, failedBefore] = await Promise.all([
    prisma.wallet.findUnique({ where: { userId: payment.userId } }),
    prisma.creditLot.findMany({ where: { userId: payment.userId, paymentId: payment.id } }),
    prisma.refund.findMany({ where: { paymentId: payment.id, status: { in: CARD_REFUND_STATES } }, select: { amountCents: true } }),
    prisma.refund.findFirst({ where: { paymentId: payment.id, status: { in: FAILED_REFUND_STATES } }, select: { id: true } }),
  ]);
  if (failedBefore && payment.provider === "stripe") return 0;
  const refunded = refunds.reduce((sum, row) => sum + row.amountCents, 0);
  const lotLeft = lots.length ? lots.reduce((sum, lot) => sum + lot.remainingCents, 0) : Number.MAX_SAFE_INTEGER;
  return Math.max(0, Math.min(payment.amountCents - refunded, lotLeft, availableCents(wallet)));
}

/**
 * How much of a paid top-up can go back now, read through `db` (the wallet transaction, or the
 * client for a preview), with the refusals that come before any amount: not paid, or a card
 * refund of it that failed before. `available` is what the wallet has available.
 */
async function refundablePart(db: Tx, payment: Payment, available: number): Promise<{ refundable: number; refunded: number }> {
  if (payment.status !== "PAID") throw new WalletError("PAYMENT_NOT_REFUNDABLE", "Only a paid top-up can be refunded");
  if (payment.provider === "stripe") {
    // A refund to this card came back once. Sending another is not safe: it can fail
    // the same way, and the provider's refunded total for the charge is no longer a
    // figure we can check our own records against. Staff return the money another way.
    const failedBefore = await db.refund.findFirst({
      where: { paymentId: payment.id, status: { in: FAILED_REFUND_STATES } },
      select: { id: true },
    });
    if (failedBefore) {
      throw new WalletError("REFUND_FAILED_BEFORE", "A card refund of this top-up failed before. Return the money another way");
    }
  }
  const refunded = await cardRefundedSoFar(db, payment.id);
  const lots = await db.creditLot.findMany({ where: { userId: payment.userId, paymentId: payment.id } });
  const lotLeft = lots.length ? lots.reduce((sum, lot) => sum + lot.remainingCents, 0) : Number.MAX_SAFE_INTEGER;
  return { refundable: Math.max(0, Math.min(payment.amountCents - refunded, lotLeft, available)), refunded };
}

/** The amount of a refund, all that is unused when none is given; refused when it is not a real part of it. */
function refundAmount(asked: number | undefined, refundable: number): number {
  const amount = asked ?? refundable;
  if (!Number.isInteger(amount) || amount <= 0 || amount > refundable) {
    throw new WalletError(
      "REFUND_EXCEEDS",
      refundable > 0 ? `At most ${formatEur(refundable)} of this top-up is unused and can be refunded` : "Nothing of this top-up is left to refund",
    );
  }
  return amount;
}

/**
 * What a refund of this top-up would be, without moving anything: the amount (all that is unused
 * when none is given) and whose wallet it is. For a request to a second approver (S3d), and to fix
 * the amount before a refund that acts at once. Throws what refundPayment() would throw. Credit
 * that passed its 42 days is taken off first, as refundPayment() does.
 */
export async function previewRefund(input: { paymentId: string; amountCents?: number }): Promise<{ amountCents: number; userId: string; provider: string }> {
  const found = await prisma.payment.findUnique({ where: { id: input.paymentId } });
  if (!found) throw new WalletError("PAYMENT_NOT_FOUND", "Payment not found");
  await expireCreditLotsForUser(found.userId);
  const [payment, wallet] = await Promise.all([
    prisma.payment.findUniqueOrThrow({ where: { id: found.id } }),
    prisma.wallet.findUnique({ where: { userId: found.userId } }),
  ]);
  const { refundable } = await refundablePart(prisma, payment, availableCents(wallet));
  return { amountCents: refundAmount(input.amountCents, refundable), userId: payment.userId, provider: payment.provider };
}

/**
 * Take unused credit of one top-up out of the wallet so it can be returned to the
 * customer. Writes the REFUND ledger row, the Refund row and the audit row in one
 * transaction. For a Stripe payment the Refund starts as `pending`: the caller
 * sends the money back through Stripe and then calls settleRefund(). For any other
 * provider there is no money to send and the refund is final at once.
 * Expired credit is never refunded, and a top-up whose card refund failed at the
 * bank before gets no second card refund.
 */
export async function refundPayment(input: {
  paymentId: string;
  amountCents?: number;
  reason: string;
  actor: string;
  /** The account the staff member is signed in with, when the caller knows it. */
  actorUserId?: string | null;
  /** An approval by a second person (S3d): `actor` is the approver, and the request is claimed with the refund. */
  approval?: ApprovalClaim;
}): Promise<{ refund: Refund; payment: Payment; needsProvider: boolean; availableCents: number }> {
  const reason = input.reason.trim();
  if (reason.length < 3) throw new WalletError("REASON_REQUIRED", "Give a reason for the refund");
  const found = await prisma.payment.findUnique({ where: { id: input.paymentId } });
  if (!found) throw new WalletError("PAYMENT_NOT_FOUND", "Payment not found");
  // Credit that passed its 42 days is not there to refund, also when the hourly sweep
  // has not come by yet. It goes first, on its own, so the books show it even when the
  // refund is then refused.
  await expireCreditLotsForUser(found.userId);
  return withWallet(found.userId, async (tx, wallet) => {
    if (input.approval) await claimApproval(tx, input.approval, input.actor, input.actorUserId);
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: found.id } });
    const { refundable, refunded } = await refundablePart(tx, payment, availableCents(wallet));
    const amount = refundAmount(input.amountCents, refundable);
    const needsProvider = payment.provider === "stripe";
    const refund = await tx.refund.create({
      data: {
        userId: payment.userId,
        paymentId: payment.id,
        amountCents: amount,
        reason: reason.slice(0, 190),
        status: needsProvider ? "pending" : "succeeded",
      },
    });
    await takeFromLots(tx, payment.userId, amount, payment.id);
    await post(tx, wallet, [
      { kind: "REFUND", amountCents: -amount, meta: { paymentId: payment.id, refundId: refund.id, provider: payment.provider } },
    ]);
    if (!needsProvider && refunded + amount >= payment.amountCents) {
      await tx.payment.update({ where: { id: payment.id }, data: { status: "REFUNDED" } });
    }
    await audit({
      actor: input.actor,
      action: "payment.refund",
      target: `payment:${payment.id}`,
      userId: payment.userId,
      meta: { refundId: refund.id, cents: amount, provider: payment.provider, reason: reason.slice(0, 300), ...approvalMeta(input.approval, input.actor) },
      tx,
    });
    return {
      refund,
      payment: await tx.payment.findUniqueOrThrow({ where: { id: payment.id } }),
      needsProvider,
      availableCents: availableCents(wallet),
    };
  });
}

/**
 * Close a pending card refund, right after it was sent to the provider. succeeded: the
 * money is on its way and the payment is marked REFUNDED once all of it went back.
 * failed: the provider did not take it, the credit returns to the wallet at once and
 * the refund is recorded as not_sent. Only the first call for a refund does anything.
 */
export async function settleRefund(input: {
  refundId: string;
  outcome: "succeeded" | "failed";
  providerRefundId?: string | null;
  detail?: string;
  actor: string;
}): Promise<{ refund: Refund; changed: boolean }> {
  const found = await prisma.refund.findUnique({ where: { id: input.refundId } });
  if (!found || !found.paymentId) throw new WalletError("REFUND_NOT_FOUND", "Refund not found");
  const paymentId = found.paymentId;
  const result = await withWallet(found.userId, async (tx, wallet) => {
    const claimed = await tx.refund.updateMany({
      where: { id: found.id, status: "pending" },
      data: { status: input.outcome === "succeeded" ? "succeeded" : "not_sent" },
    });
    if (claimed.count !== 1) return { refund: await tx.refund.findUniqueOrThrow({ where: { id: found.id } }), changed: false };
    const payment = await tx.payment.findUnique({ where: { id: paymentId } });
    if (input.outcome === "succeeded") {
      if (payment && payment.status === "PAID" && (await cardRefundedSoFar(tx, paymentId)) >= payment.amountCents) {
        await tx.payment.update({ where: { id: paymentId }, data: { status: "REFUNDED" } });
      }
    } else {
      // Back into the lot it just came out of, with the expiry it had. A top-up can have a
      // second lot (credit returned after a refund failed later): the youngest one then.
      const lot = await tx.creditLot.findFirst({ where: { userId: found.userId, paymentId }, orderBy: { expiresAt: "desc" } });
      if (lot) await tx.creditLot.update({ where: { id: lot.id }, data: { remainingCents: { increment: found.amountCents } } });
      else await addLot(tx, { userId: found.userId, cents: found.amountCents, source: "refund_reversal" });
      await post(tx, wallet, [
        { kind: "ADJUSTMENT", amountCents: found.amountCents, meta: { paymentId, refundId: found.id, reason: "refund_failed" } },
      ]);
    }
    await audit({
      actor: input.actor,
      action: input.outcome === "succeeded" ? "payment.refund.settled" : "payment.refund.not_sent",
      target: `payment:${paymentId}`,
      userId: found.userId,
      meta: {
        refundId: found.id,
        cents: found.amountCents,
        ...(input.providerRefundId ? { providerRefundId: input.providerRefundId } : {}),
        ...(input.detail ? { detail: input.detail.slice(0, 300) } : {}),
      },
      tx,
    });
    return { refund: await tx.refund.findUniqueOrThrow({ where: { id: found.id } }), changed: true };
  });
  if (result.changed && input.outcome === "succeeded") {
    await tell({
      userId: found.userId,
      kind: "refund",
      key: "walletRefundSent",
      params: refundSentParams(found.amountCents, found.cardCents),
      href: "/wallet",
    });
  }
  if (result.changed && input.outcome === "failed") await tellRefundFailed(found.userId, found.cardCents ?? found.amountCents, found.amountCents);
  return result;
}

/**
 * Write down what a pending card refund returns to the card, VAT included, before the provider is asked
 * (S3f: a refund through a credit note also returns the refunded part's share of the VAT). A refund report
 * of the provider that arrives before the answer then finds the figure it reports. Only a refund that is
 * still pending changes; an amount equal to the credit is stored as null.
 */
export async function noteRefundCardAmount(input: { refundId: string; cardCents: number }): Promise<void> {
  const found = await prisma.refund.findUnique({ where: { id: input.refundId } });
  if (!found) throw new WalletError("REFUND_NOT_FOUND", "Refund not found");
  if (!Number.isInteger(input.cardCents) || input.cardCents <= 0) throw new WalletError("INVALID_AMOUNT", "The card amount is whole cents above zero");
  await withWallet(found.userId, async (tx) => {
    await tx.refund.updateMany({
      where: { id: found.id, status: "pending" },
      data: { cardCents: input.cardCents === found.amountCents ? null : input.cardCents },
    });
  });
}

function tellRefundFailed(userId: string, refundCents: number, restoredCents: number) {
  return tell({
    userId,
    kind: "refund_failed",
    key: "walletRefundFailed",
    params: { amountCents: refundCents, restoredCents, back: restoredCents > 0 ? "yes" : "no", support: supportAddress() },
    href: "/wallet",
  });
}

/**
 * A card refund that the provider accepted and reports as failed later: the money
 * never reached the card. The refund is marked failed, and what it took out of the
 * wallet comes back as credit with a fresh 42 days and its own ledger row. Staff see
 * it in the review queue until they mark it handled.
 *
 * The refund is found by our own id when the provider's refund carries it. Without
 * one it is a refund that was made at the provider: then it is the row we wrote for
 * that, with the same amount. A failed refund we have no row for moves no money: it
 * is recorded as failed, so staff see it in the same queue.
 *
 * Each provider refund is handled once: the audit row written here, in the same
 * transaction as the change, carries its id, and a second report finds that row.
 */
export async function failRefund(input: {
  paymentId: string;
  /** The provider's own id of the refund. */
  providerRefundId: string;
  /** Our Refund row, when the provider's refund carries its id. */
  refundId?: string | null;
  amountCents: number;
  detail?: string | null;
}): Promise<{ changed: boolean; matched: boolean; refundId: string | null; restoredCents: number }> {
  const payment = await prisma.payment.findUnique({ where: { id: input.paymentId } });
  if (!payment) throw new WalletError("PAYMENT_NOT_FOUND", "Payment not found");
  const amount = Math.floor(input.amountCents);
  const providerRefundId = String(input.providerRefundId || "").trim().slice(0, 100);
  if (!providerRefundId) throw new WalletError("REFUND_NOT_FOUND", "The provider's refund id is missing");
  const detail = input.detail ? String(input.detail).slice(0, 300) : null;
  const target = `payment:${payment.id}`;
  const result = await withWallet(payment.userId, async (tx, wallet) => {
    const nothing = { changed: false, matched: false, refundId: null as string | null, restoredCents: 0, refundCents: 0 };
    const reported = await tx.auditLog.findMany({ where: { action: "payment.refund.failed", target }, select: { meta: true } });
    const before = reported.map((row) => asObject(row.meta)).find((meta) => meta.providerRefundId === providerRefundId);
    if (before) return { ...nothing, matched: true, refundId: typeof before.refundId === "string" ? before.refundId : null };

    const own = input.refundId ? await tx.refund.findFirst({ where: { id: input.refundId, paymentId: payment.id } }) : null;
    // Our own row when it still counts as sent. Otherwise the row we wrote when the
    // provider reported this refund itself (a refund made there, or one of ours that we
    // had already given up on when the provider turned out to have taken it).
    // The provider's amount is what went to the card: with VAT for a top-up with an invoice (cardCents).
    const refund =
      own && CARD_REFUND_STATES.includes(own.status)
        ? own
        : await tx.refund.findFirst({
            where: {
              paymentId: payment.id,
              reason: PROVIDER_REFUND_REASON,
              status: { in: CARD_REFUND_STATES },
              OR: [{ cardCents: amount }, { cardCents: null, amountCents: amount }],
            },
            orderBy: { createdAt: "desc" },
          });

    if (!refund) {
      // Ours, and already closed as not sent or failed: its credit is back, nothing to do.
      if (own) return { ...nothing, matched: true, refundId: own.id };
      if (!Number.isInteger(amount) || amount <= 0) return nothing;
      const reason = `${UNRECORDED_REFUND_FAILURE} (${providerRefundId})`;
      const row = await tx.refund.create({
        data: { userId: payment.userId, paymentId: payment.id, amountCents: amount, reason, status: "failed" },
      });
      await audit({
        actor: "system",
        action: "payment.refund.failed",
        target,
        userId: payment.userId,
        meta: { refundId: row.id, cents: amount, restoredCents: 0, providerRefundId, unrecorded: true, ...(detail ? { detail } : {}) },
        tx,
        ip: null,
        userAgent: null,
      });
      return { changed: true, matched: false, refundId: row.id, restoredCents: 0, refundCents: amount };
    }

    const claimed = await tx.refund.updateMany({ where: { id: refund.id, status: { in: CARD_REFUND_STATES } }, data: { status: "failed" } });
    if (claimed.count !== 1) return { ...nothing, matched: true, refundId: refund.id };

    // Give back exactly what this refund took out of the wallet.
    const taken = await tx.ledgerEntry.findMany({ where: { userId: payment.userId, kind: "REFUND" }, select: { amountCents: true, meta: true } });
    const restored = taken.filter((row) => asObject(row.meta).refundId === refund.id).reduce((sum, row) => sum - row.amountCents, 0);
    if (restored > 0) {
      await addLot(tx, { userId: payment.userId, cents: restored, source: "refund_reversal", paymentId: payment.id });
      await post(tx, wallet, [
        { kind: "ADJUSTMENT", amountCents: restored, meta: { paymentId: payment.id, refundId: refund.id, reason: "refund_failed" } },
      ]);
    }
    // The payment is no longer fully refunded, unless a lost dispute is why it counts as refunded.
    const current = await tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
    if (current.status === "REFUNDED" && (await cardRefundedSoFar(tx, payment.id)) < current.amountCents) {
      const lostDispute = await tx.refund.findFirst({ where: { paymentId: payment.id, status: "dispute_lost" }, select: { id: true } });
      if (!lostDispute) await tx.payment.update({ where: { id: payment.id }, data: { status: "PAID" } });
    }
    await audit({
      actor: "system",
      action: "payment.refund.failed",
      target,
      userId: payment.userId,
      meta: { refundId: refund.id, cents: refund.amountCents, restoredCents: restored, providerRefundId, ...(detail ? { detail } : {}) },
      tx,
      ip: null,
      userAgent: null,
    });
    return { changed: true, matched: true, refundId: refund.id, restoredCents: restored, refundCents: refund.cardCents ?? refund.amountCents };
  });
  // The customer hears about a refund they were told about, or whose credit moved.
  if (result.changed && result.matched) await tellRefundFailed(payment.userId, result.refundCents, result.restoredCents);
  return { changed: result.changed, matched: result.matched, refundId: result.refundId, restoredCents: result.restoredCents };
}

/**
 * Staff have dealt with a failed card refund (contacted the customer, refunded again
 * or arranged another way): take it out of the review queue. No money moves.
 */
export async function acknowledgeFailedRefund(input: { refundId: string; actor: string; note?: string }): Promise<{ refund: Refund }> {
  const found = await prisma.refund.findUnique({ where: { id: input.refundId } });
  if (!found || !found.paymentId) throw new WalletError("REFUND_NOT_FOUND", "Refund not found");
  const paymentId = found.paymentId;
  return withWallet(found.userId, async (tx) => {
    const claimed = await tx.refund.updateMany({ where: { id: found.id, status: "failed" }, data: { status: "failed_handled" } });
    if (claimed.count !== 1) throw new WalletError("ALREADY_DECIDED", "This refund was already handled");
    await audit({
      actor: input.actor,
      action: "payment.refund.handled",
      target: `payment:${paymentId}`,
      userId: found.userId,
      meta: { refundId: found.id, cents: found.amountCents, ...(input.note ? { note: input.note.slice(0, 500) } : {}) },
      tx,
    });
    return { refund: await tx.refund.findUniqueOrThrow({ where: { id: found.id } }) };
  });
}

/**
 * A refund that the payment provider reports (webhook), given as the total refunded
 * on the payment so far. Whatever we have not recorded yet is taken back out of the
 * wallet, as far as it is still there. Repeats and our own refunds add nothing.
 *
 * The provider counts what went to the card, VAT included (S3f), so that is compared with
 * what we sent to the card (cardRefundedOnCard). A refund we did not send takes out only its
 * share of the credit: of a top-up of €100.00 charged €121.00, €48.40 back on the card is €40.00
 * of credit. `chargeCents` is the charge with VAT as the provider reports it.
 */
export async function applyProviderRefund(input: {
  paymentId: string;
  cumulativeRefundedCents: number;
  chargeCents?: number | null;
  providerRef?: string | null;
}): Promise<{ appliedCents: number; clawedBackCents: number }> {
  const found = await prisma.payment.findUnique({ where: { id: input.paymentId } });
  if (!found) throw new WalletError("PAYMENT_NOT_FOUND", "Payment not found");
  const cumulative = Math.max(0, Math.floor(input.cumulativeRefundedCents));
  const result = await withWallet(found.userId, async (tx, wallet) => {
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: found.id } });
    const confirmed: Array<{ id: string; amountCents: number; cardCents: number | null }> = [];
    if (payment.status !== "PAID" && payment.status !== "REFUNDED") {
      // Refunded before we ever credited it: there is nothing of it in the wallet.
      // Close it, so a late "paid" report cannot credit money that went back.
      const closed = await tx.payment.updateMany({
        where: { id: payment.id, status: "PENDING" },
        data: { status: "FAILED", raw: { ...asObject(payment.raw), checkoutUrl: null, reason: "refunded_before_credit" } as Prisma.InputJsonValue },
      });
      if (closed.count === 1) await cancelOrderOf(tx, payment.id, "refunded_before_credit");
      return { appliedCents: 0, cardCents: 0, clawedBackCents: 0, confirmed };
    }
    const charged = chargedCents(payment.amountCents, [input.chargeCents]);
    const cardDelta = Math.min(cumulative, charged) - (await cardRefundedOnCard(tx, payment.id));
    let delta = 0;
    let clawedBack = 0;
    if (cardDelta > 0) {
      const recorded = await cardRefundedSoFar(tx, payment.id);
      delta = Math.min(walletShareOfCard(cardDelta, payment.amountCents, charged), Math.max(0, payment.amountCents - recorded));
      clawedBack = Math.min(delta, Math.max(0, wallet.balanceCents - wallet.heldCents));
      const refund = await tx.refund.create({
        data: {
          userId: payment.userId,
          paymentId: payment.id,
          amountCents: delta,
          ...(cardDelta !== delta ? { cardCents: cardDelta } : {}),
          reason: PROVIDER_REFUND_REASON,
          status: "succeeded",
        },
      });
      await takeFromLots(tx, payment.userId, clawedBack, payment.id);
      await post(tx, wallet, [
        { kind: "REFUND", amountCents: -clawedBack, meta: { paymentId: payment.id, refundId: refund.id, source: "provider" } },
      ]);
      await audit({
        actor: "system",
        action: "payment.refund.provider",
        target: `payment:${payment.id}`,
        userId: payment.userId,
        meta: {
          refundId: refund.id,
          cents: delta,
          ...(cardDelta !== delta ? { cardCents: cardDelta } : {}),
          clawedBackCents: clawedBack,
          shortfallCents: delta - clawedBack,
          ...(input.providerRef ? { providerRef: input.providerRef } : {}),
        },
        tx,
        ip: null,
        userAgent: null,
      });
    } else {
      // The provider confirms refunds we started ourselves, possibly before our own
      // call to the provider has returned: close them here, on record, exactly once.
      const pending = await tx.refund.findMany({ where: { paymentId: payment.id, status: "pending" } });
      for (const refund of pending) {
        const claimed = await tx.refund.updateMany({ where: { id: refund.id, status: "pending" }, data: { status: "succeeded" } });
        if (claimed.count !== 1) continue;
        confirmed.push({ id: refund.id, amountCents: refund.amountCents, cardCents: refund.cardCents });
        await audit({
          actor: "system",
          action: "payment.refund.settled",
          target: `payment:${payment.id}`,
          userId: payment.userId,
          meta: { refundId: refund.id, cents: refund.amountCents, confirmedBy: "provider", ...(input.providerRef ? { providerRef: input.providerRef } : {}) },
          tx,
          ip: null,
          userAgent: null,
        });
      }
    }
    if (payment.status === "PAID" && cumulative >= charged) {
      await tx.payment.update({ where: { id: payment.id }, data: { status: "REFUNDED" } });
    }
    return { appliedCents: Math.max(0, delta), cardCents: Math.max(0, cardDelta), clawedBackCents: clawedBack, confirmed };
  });
  for (const refund of result.confirmed) {
    await tell({
      userId: found.userId,
      kind: "refund",
      key: "walletRefundSent",
      params: refundSentParams(refund.amountCents, refund.cardCents),
      href: "/wallet",
    });
  }
  if (result.cardCents > 0) {
    await tell({
      userId: found.userId,
      kind: "refund",
      key: "walletPaymentRefunded",
      params: { cardCents: result.cardCents, removedCents: result.clawedBackCents },
      href: "/wallet",
    });
  }
  return { appliedCents: result.appliedCents, clawedBackCents: result.clawedBackCents };
}

/**
 * A card dispute. Opening one takes the disputed amount out of the wallet, as far as
 * it is still there, until the bank decides. Won: the credit comes back. Lost: it
 * stays out and the payment counts as refunded. Each step happens once.
 */
export async function applyDispute(input: {
  paymentId: string;
  amountCents: number;
  outcome: "opened" | "won" | "lost";
  disputeId?: string | null;
}): Promise<{ changed: boolean; cents: number }> {
  const found = await prisma.payment.findUnique({ where: { id: input.paymentId } });
  if (!found) throw new WalletError("PAYMENT_NOT_FOUND", "Payment not found");
  const result = await withWallet(found.userId, async (tx, wallet): Promise<{ changed: boolean; cents: number }> => {
    const open = await tx.refund.findFirst({ where: { paymentId: found.id, status: "disputed" } });
    if (input.outcome === "opened") {
      // Nothing of a payment that was never credited is in the wallet.
      const current = await tx.payment.findUniqueOrThrow({ where: { id: found.id }, select: { status: true } });
      if (current.status !== "PAID" && current.status !== "REFUNDED") return { changed: false, cents: 0 };
      const known = await tx.refund.findFirst({
        where: { paymentId: found.id, status: { in: ["disputed", "dispute_won", "dispute_lost"] } },
        select: { id: true },
      });
      if (known) return { changed: false, cents: 0 };
      const amount = Math.max(0, Math.min(Math.floor(input.amountCents), found.amountCents));
      const clawedBack = Math.min(amount, Math.max(0, wallet.balanceCents - wallet.heldCents));
      const refund = await tx.refund.create({
        data: { userId: found.userId, paymentId: found.id, amountCents: amount, reason: "Card dispute opened", status: "disputed" },
      });
      await takeFromLots(tx, found.userId, clawedBack, found.id);
      await post(tx, wallet, [
        { kind: "REFUND", amountCents: -clawedBack, meta: { paymentId: found.id, refundId: refund.id, source: "dispute" } },
      ]);
      await audit({
        actor: "system",
        action: "payment.dispute.opened",
        target: `payment:${found.id}`,
        userId: found.userId,
        meta: { refundId: refund.id, cents: amount, clawedBackCents: clawedBack, ...(input.disputeId ? { disputeId: input.disputeId } : {}) },
        tx,
        ip: null,
        userAgent: null,
      });
      return { changed: true, cents: clawedBack };
    }
    if (!open) return { changed: false, cents: 0 };
    await tx.refund.update({ where: { id: open.id }, data: { status: input.outcome === "won" ? "dispute_won" : "dispute_lost" } });
    let restored = 0;
    if (input.outcome === "won") {
      const rows = await tx.ledgerEntry.findMany({ where: { userId: found.userId, kind: "REFUND" }, select: { amountCents: true, meta: true } });
      const taken = rows.find((row) => asObject(row.meta).refundId === open.id);
      restored = taken ? -taken.amountCents : 0;
      if (restored > 0) {
        await addLot(tx, { userId: found.userId, cents: restored, source: "dispute_won", paymentId: found.id });
        await post(tx, wallet, [
          { kind: "ADJUSTMENT", amountCents: restored, meta: { paymentId: found.id, refundId: open.id, reason: "dispute_won" } },
        ]);
      }
    } else if (found.status === "PAID") {
      await tx.payment.update({ where: { id: found.id }, data: { status: "REFUNDED" } });
    }
    await audit({
      actor: "system",
      action: input.outcome === "won" ? "payment.dispute.won" : "payment.dispute.lost",
      target: `payment:${found.id}`,
      userId: found.userId,
      meta: { refundId: open.id, restoredCents: restored, ...(input.disputeId ? { disputeId: input.disputeId } : {}) },
      tx,
      ip: null,
      userAgent: null,
    });
    return { changed: true, cents: restored };
  });

  // Each step of a dispute changes the books once (see above), so each is told once.
  if (result.changed) {
    const moved = result.cents > 0 ? "yes" : "no";
    const notice = { userId: found.userId, kind: "dispute", href: "/wallet" };
    const topupCents = found.amountCents;
    if (input.outcome === "opened") {
      await tell({ ...notice, key: "walletDisputeOpened", params: { topupCents, took: moved, takenCents: result.cents, support: supportAddress() } });
    } else if (input.outcome === "won") {
      await tell({ ...notice, key: "walletDisputeWon", params: { topupCents, back: moved, restoredCents: result.cents } });
    } else {
      await tell({ ...notice, key: "walletDisputeLost", params: { topupCents } });
    }
  }
  return result;
}

// --------------------------------------------------------------- adjustments

/** The checks of an adjustment that come before the wallet: a real amount, an account, and not one's own. */
async function checkAdjustment(input: { userId: string; amountCents: number; actor: string; actorUserId?: string | null }): Promise<void> {
  const amount = input.amountCents;
  if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > MAX_TOPUP_CENTS) {
    throw new WalletError("INVALID_AMOUNT", "Enter an amount other than zero, up to €100,000");
  }
  const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { id: true, email: true } });
  if (!user) throw new WalletError("USER_NOT_FOUND", "Account not found");
  // Nobody adjusts their own balance: the account is compared by id and by the address in the actor.
  const actorEmail = actorAddress(input.actor);
  if ((input.actorUserId && input.actorUserId === user.id) || (actorEmail && actorEmail === (user.email || "").trim().toLowerCase())) {
    throw new WalletError("OWN_ACCOUNT", "Staff cannot adjust the balance of their own account");
  }
}

/**
 * Whether an adjustment could be applied now, without moving anything: for a request to a second
 * approver (S3d). Throws what adjustWallet() would throw, including ADJUSTMENT_EXCEEDS for a removal
 * of more than is available (after credit that passed its 42 days is taken off, as adjustWallet does).
 */
export async function previewAdjustment(input: { userId: string; amountCents: number; actor: string; actorUserId?: string | null }): Promise<{ amountCents: number }> {
  await checkAdjustment(input);
  if (input.amountCents < 0) {
    await expireCreditLotsForUser(input.userId);
    const available = availableCents(await prisma.wallet.findUnique({ where: { userId: input.userId } }));
    if (-input.amountCents > available) throw new WalletError("ADJUSTMENT_EXCEEDS", `Only ${formatEur(available)} is available to remove`);
  }
  return { amountCents: input.amountCents };
}

/**
 * A manual correction by staff, with a reason the customer sees in the ledger.
 * Adding credit creates a lot with the usual 42 days. Removing credit takes it from
 * the oldest lots and never touches money that is held for a run.
 */
export async function adjustWallet(input: {
  userId: string;
  amountCents: number;
  reason: string;
  /** "admin:<email>" as requireAdmin() gives it. */
  actor: string;
  /** The account the staff member is signed in with, when the caller knows it. */
  actorUserId?: string | null;
  /** An approval by a second person (S3d): `actor` is the approver, and the request is claimed with the adjustment. */
  approval?: ApprovalClaim;
}): Promise<{ availableCents: number; amountCents: number }> {
  const reason = input.reason.trim();
  if (reason.length < 3) throw new WalletError("REASON_REQUIRED", "Give a reason for the adjustment");
  const amount = input.amountCents;
  await checkAdjustment(input);
  let expiredCents = 0;
  const result = await withWallet(input.userId, async (tx, wallet) => {
    expiredCents = 0;
    if (input.approval) await claimApproval(tx, input.approval, input.actor, input.actorUserId);
    if (amount > 0) {
      await addLot(tx, { userId: input.userId, cents: amount, source: "adjustment" });
    } else {
      expiredCents = (await applyExpiry(tx, wallet, new Date())).expiredCents;
      if (-amount > wallet.balanceCents - wallet.heldCents) {
        throw new WalletError("ADJUSTMENT_EXCEEDS", `Only ${formatEur(Math.max(0, wallet.balanceCents - wallet.heldCents))} is available to remove`);
      }
      await takeFromLots(tx, input.userId, -amount);
    }
    await post(tx, wallet, [{ kind: "ADJUSTMENT", amountCents: amount, meta: { reason: reason.slice(0, 300) } }]);
    await audit({
      actor: input.actor,
      action: "wallet.adjust",
      target: `user:${input.userId}`,
      userId: input.userId,
      meta: { cents: amount, reason: reason.slice(0, 300), ...approvalMeta(input.approval, input.actor) },
      tx,
    });
    return { availableCents: availableCents(wallet), amountCents: amount };
  });
  if (expiredCents > 0) await tellExpired(input.userId, expiredCents);
  // The customer hears about every change staff make to their balance, with the reason staff gave.
  const said = reason.slice(0, 300);
  await tell({
    userId: input.userId,
    kind: "adjustment",
    key: amount > 0 ? "walletAdjustmentAdded" : "walletAdjustmentRemoved",
    params: { amountCents: Math.abs(amount), reason: said, period: /[.!?]$/.test(said) ? "no" : "yes" },
    href: "/wallet",
  });
  return result;
}

// --------------------------------------------------------- account deletion

/**
 * Empty the wallet of an account that is being deleted (S3a), inside the caller's transaction, so the money
 * and the deletion are written together or not at all. Credit that passed its date expires first, as it
 * always does; whatever is left leaves the wallet in one ADJUSTMENT row whose meta says why it was forfeited.
 * The credit lots end at zero. Refused while money is held for a run: the deletion waits for open runs. An
 * account without a wallet has nothing to forfeit.
 */
export async function forfeitCreditInTx(
  tx: Prisma.TransactionClient,
  input: { userId: string; reason: string; deletionId: string },
): Promise<{ expiredCents: number; forfeitedCents: number }> {
  const exists = await tx.wallet.findUnique({ where: { userId: input.userId }, select: { id: true } });
  if (!exists) return { expiredCents: 0, forfeitedCents: 0 };
  const wallet = await lockWallet(tx, input.userId);
  if (wallet.heldCents > 0) throw new WalletError("INVALID_AMOUNT", "Money is held for a run of this account");
  const { expiredCents } = await applyExpiry(tx, wallet, new Date());
  const lots = await tx.creditLot.findMany({ where: { userId: input.userId, remainingCents: { gt: 0 } }, select: { id: true, remainingCents: true } });
  for (const lot of lots) await tx.creditLot.update({ where: { id: lot.id }, data: { remainingCents: 0 } });
  const forfeitedCents = wallet.balanceCents;
  await post(tx, wallet, [
    {
      kind: "ADJUSTMENT",
      amountCents: -forfeitedCents,
      meta: { reason: input.reason.slice(0, 300), forfeited: true, deletionId: input.deletionId, lots: lots.map((lot) => ({ id: lot.id, cents: lot.remainingCents })) },
    },
  ]);
  return { expiredCents, forfeitedCents };
}

// ------------------------------------------------------------------- reading

export type BooksDifference = {
  userId: string;
  email: string | null;
  balanceCents: number;
  heldCents: number;
  ledgerCents: number;
  lotCents: number;
};

/**
 * The reconciliation check: wallets whose ledger rows do not add up to the available
 * amount, or whose credit lots do not add up to the balance. An empty list means the
 * books are right. With `customerEmail` only the wallets of customers whose address
 * contains it are checked and counted.
 */
export async function walletBooks(limit = 25, customerEmail = ""): Promise<{ wallets: number; differences: BooksDifference[] }> {
  const take = Math.max(1, Math.min(200, Math.floor(limit)));
  const email = customerEmail.trim().toLowerCase().slice(0, 190);
  const [wallets, rows] = await Promise.all([
    prisma.wallet.count(email ? { where: { user: { email: { contains: email } } } } : undefined),
    prisma.$queryRaw<
      Array<{ userId: string; email: string | null; balanceCents: number | bigint; heldCents: number | bigint; ledgerCents: unknown; lotCents: unknown }>
    >`
      SELECT books.userId, books.email, books.balanceCents, books.heldCents, books.ledgerCents, books.lotCents FROM (
        SELECT w.userId AS userId, u.email AS email, w.balanceCents AS balanceCents, w.heldCents AS heldCents, w.updatedAt AS updatedAt,
          (SELECT COALESCE(SUM(l.amountCents), 0) FROM \`LedgerEntry\` l WHERE l.userId = w.userId) AS ledgerCents,
          (SELECT COALESCE(SUM(c.remainingCents), 0) FROM \`CreditLot\` c WHERE c.userId = w.userId) AS lotCents
        FROM \`Wallet\` w JOIN \`User\` u ON u.id = w.userId
        WHERE ${email} = '' OR INSTR(u.email, ${email}) > 0
      ) books
      WHERE books.ledgerCents <> books.balanceCents - books.heldCents OR books.lotCents <> books.balanceCents
      ORDER BY books.updatedAt DESC
      LIMIT 200`,
  ]);
  return {
    wallets,
    differences: rows.slice(0, take).map((row) => ({
      userId: row.userId,
      email: row.email,
      balanceCents: Number(row.balanceCents),
      heldCents: Number(row.heldCents),
      ledgerCents: Number(row.ledgerCents),
      lotCents: Number(row.lotCents),
    })),
  };
}
