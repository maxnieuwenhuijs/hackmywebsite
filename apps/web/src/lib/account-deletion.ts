import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { AccountDeletion } from "@prisma/client";
import { abuseEmail } from "@/lib/abuse-contact";
import {
  DELETED_TEXT,
  MAILBOX_CHECKS,
  SECURITY,
  SECURITY_RETENTION_YEARS,
  TAX_LAW,
  TAX_RETENTION_YEARS,
  deletionBlockers,
  deletionDate,
  forfeitReason,
  isoDay,
  refundRule,
  retainUntil,
  type Blocker,
  type CreditDecision,
  type MailboxCheck,
  type RuleOutcome,
} from "@/lib/account-deletion-core";
import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { cancelEmailChange } from "@/lib/email-change";
import { queueEmail } from "@/lib/email-sender";
import { requestMoneyApproval } from "@/lib/money-approvals";
import { notify } from "@/lib/notifications";
import { i18nFor } from "@/i18n/mail";
import { mailI18n } from "@/lib/user-locale";
import { holdHost } from "@/lib/queue";
import { resolveStorageKey } from "@/lib/report-delivery";
import { needsSecondApprover, staffRoleFor, type StaffRole } from "@/lib/staff-roles";
import { refundTopup } from "@/lib/stripe-payments";
import { authorizationStorageRoot } from "@/lib/verification-manual";
import { forfeitCreditInTx, refundableCents } from "@/lib/wallet";

// The deletion of an account (scenario S3a of docs/SIMULATION-OPEN-DECISIONS.md, decisions D4 and D11).
// Staff-assisted, and every step is an audit row with the target user:<id>:
//
//   request    account.delete.request   The customer presses "Delete account" on /account, or staff with the
//                                       Ops role log the request. The account is DELETE_REQUESTED for 7 days:
//                                       nothing is deleted, no credit is added and no run is queued, and the
//                                       customer can cancel while signed in. The account address is told.
//   export     account.export           Staff download the customer's data (the console's export route).
//   verify     account.delete.verify    Staff record their checks: how mailbox control was verified, that no
//                                       run is open, the abuse cases and the invoices. Only after the export.
//   decision   account.delete.decision  Staff record what happens to unused credit, by the rule of S3a:
//                                       purchased credit of at least €50 goes back to the card when no abuse
//                                       case is open, otherwise it is forfeited. The Admin role may override.
//                                       A refund goes through the S3f path (a credit note when the top-up has
//                                       an invoice) and above €100 waits for a second admin (S3d).
//   cancel     account.delete.cancel    The customer (signed in) or staff cancel before the deletion.
//   complete   account.delete.complete  The accounts job, once the 7 days are over and nothing holds it back
//                                       (deletionBlockers): report files are removed from the disk, then one
//                                       transaction forfeits what is left on the wallet (the ledger says why),
//                                       deletes runs with their events, reports and delivery codes, domains
//                                       with their verifications, report keys, sessions, notifications and the
//                                       account's mail log, flags what is kept, and removes the personal data
//                                       of the account row. The old address then reads DELETED_TEXT.
//
// What is kept, and why. The account row stays, anonymised, with status DELETED: payments, refunds, the
// ledger and money approvals point at it and would otherwise be deleted with it. Invoices, credit notes,
// payments, refunds and ledger rows are flagged for tax law for 7 years. Ownership proofs and run
// authorizations, the evidence behind every run that the abuse desk answers with, are flagged as security
// records for 2 years, and each authorization keeps the window, source address and user agent of its
// deleted run. Audit rows, abuse tickets and holds are security records that stay as they are. A signed
// authorization document that a kept proof refers to stays with that proof; other uploaded documents are
// removed with their domain.

const DAY_MS = 24 * 60 * 60 * 1000;
const OPEN_RUN_STATUSES = ["PENDING_VERIFICATION", "QUEUED", "RUNNING", "REPORTING"] as const;
const COMPLETING_STALE_MS = 10 * 60_000;
const REFUND_REASON = "Refund of unused credit when the account is deleted";
const STORED_DOCUMENT = /^auth_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|png|jpg)$/;

/** The mails of a deletion, as the outbox names them. */
export const DELETION_MAIL_KINDS = { scheduled: "account_delete_scheduled", cancelled: "account_delete_cancelled", deleted: "account_deleted" } as const;

type Staff = { actor: string; userId: string | null; email: string; role: StaffRole };

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function clean(value: string | null | undefined, max = 500): string | null {
  const text = (value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  return text || null;
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

// ------------------------------------------------------------------ reading

/** The open deletion of an account (requested, or being completed right now), or null. */
export async function openDeletion(userId: string): Promise<AccountDeletion | null> {
  return prisma.accountDeletion.findFirst({ where: { userId, status: { in: ["requested", "completing"] } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
}

/** What the customer page shows: the open deletion and the earlier ones. */
export async function deletionsFor(userId: string) {
  const rows = await prisma.accountDeletion.findMany({ where: { userId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 6 });
  const open = rows.find((row) => row.status === "requested" || row.status === "completing") ?? null;
  return { open, history: rows.filter((row) => row !== open) };
}

/** Every deletion that is still open, the soonest first: for the list of customers. */
export async function openDeletions(take = 20) {
  return prisma.accountDeletion.findMany({
    where: { status: { in: ["requested", "completing"] } },
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
    take,
    include: { user: { select: { email: true } } },
  });
}

export type DeletionFacts = {
  openRuns: Array<{ id: string; host: string; status: string }>;
  openTickets: Array<{ id: string; reference: string; status: string }>;
  openHolds: number;
  openAbuseCase: boolean;
  invoices: number;
  balanceCents: number;
  heldCents: number;
  /** Credit on the account that came from a paid top-up. */
  purchasedLeftCents: number;
  /** What of it can go back to the card now, per top-up. */
  refundableCents: number;
  parts: Array<{ paymentId: string; cents: number }>;
  rule: RuleOutcome;
  pendingApprovals: number;
  pendingRefunds: number;
};

/** The facts staff check before a deletion, and that decide the refund rule. */
export async function deletionFacts(userId: string): Promise<DeletionFacts> {
  const now = new Date();
  const [openRuns, openTickets, flags, domains, invoices, wallet, lots, pendingApprovals, pendingRefunds] = await Promise.all([
    prisma.run.findMany({ where: { userId, status: { in: [...OPEN_RUN_STATUSES] } }, select: { id: true, host: true, status: true }, orderBy: { queuedAt: "asc" } }),
    prisma.abuseTicket.findMany({ where: { userId, status: { not: "closed" } }, select: { id: true, reference: true, status: true }, orderBy: { receivedAt: "asc" } }),
    prisma.abuseFlag.findMany({ where: { status: "open" }, select: { id: true, userId: true, host: true, run: { select: { userId: true } } } }),
    prisma.domain.findMany({ where: { userId }, select: { hostname: true } }),
    prisma.invoice.count({ where: { userId } }),
    prisma.wallet.findUnique({ where: { userId } }),
    prisma.creditLot.findMany({ where: { userId, remainingCents: { gt: 0 } }, select: { paymentId: true, remainingCents: true } }),
    prisma.moneyApproval.count({ where: { userId, status: "pending", expiresAt: { gt: now } } }),
    prisma.refund.count({ where: { userId, status: "pending" } }),
  ]);
  const hosts = new Set(domains.map((domain) => holdHost(domain.hostname)));
  const openHolds = flags.filter((flag) => flag.userId === userId || flag.run?.userId === userId || (flag.host && hosts.has(holdHost(flag.host)))).length;
  const openAbuseCase = openTickets.length > 0 || openHolds > 0;

  const paymentIds = [...new Set(lots.map((lot) => lot.paymentId).filter((id): id is string => Boolean(id)))];
  const paid = paymentIds.length ? await prisma.payment.findMany({ where: { id: { in: paymentIds }, status: { in: ["PAID", "REFUNDED"] } }, select: { id: true } }) : [];
  const paidIds = new Set(paid.map((payment) => payment.id));
  const purchasedLeftCents = lots.filter((lot) => lot.paymentId && paidIds.has(lot.paymentId)).reduce((sum, lot) => sum + lot.remainingCents, 0);

  // What can go back to the card, per top-up: never more than is available in total.
  let available = Math.max(0, (wallet?.balanceCents ?? 0) - (wallet?.heldCents ?? 0));
  const parts: Array<{ paymentId: string; cents: number }> = [];
  for (const paymentId of paymentIds.filter((id) => paidIds.has(id))) {
    const cents = Math.min(available, await refundableCents(paymentId));
    if (cents > 0) {
      parts.push({ paymentId, cents });
      available -= cents;
    }
  }
  const refundable = parts.reduce((sum, part) => sum + part.cents, 0);

  return {
    openRuns,
    openTickets,
    openHolds,
    openAbuseCase,
    invoices,
    balanceCents: wallet?.balanceCents ?? 0,
    heldCents: wallet?.heldCents ?? 0,
    purchasedLeftCents,
    refundableCents: refundable,
    parts,
    rule: refundRule({ refundableCents: refundable, openAbuseCase }),
    pendingApprovals,
    pendingRefunds,
  };
}

/** The facts of an open deletion and what still holds it back now, for the customer page and the job. */
export async function deletionState(deletion: AccountDeletion, now: Date = new Date()): Promise<{ facts: DeletionFacts; blockers: Blocker[] }> {
  const facts = await deletionFacts(deletion.userId);
  const blockers = deletionBlockers({
    now,
    scheduledFor: deletion.scheduledFor,
    openRuns: facts.openRuns.length,
    openAbuseCase: facts.openAbuseCase,
    verified: Boolean(deletion.verifiedAt),
    decision: (deletion.decision as CreditDecision | null) ?? null,
    pendingApprovals: facts.pendingApprovals,
    pendingRefunds: facts.pendingRefunds,
    purchasedLeftCents: facts.purchasedLeftCents,
  });
  return { facts, blockers };
}

// ------------------------------------------------------------------ request and cancel

export type RequestRefusal = "not-found" | "deleted" | "no-address" | "staff-account" | "already";

/**
 * Schedule the deletion of an account, 7 days ahead. `source` "customer": the customer, signed in (the caller
 * checked the session); "staff": staff with the Ops role for the customer, with a note why. The account address
 * is told, with the date and how to cancel. An open change of the sign-in address is cancelled.
 */
export async function requestDeletion(input: {
  userId: string;
  source: "customer" | "staff";
  actor: string;
  note?: string | null;
}): Promise<{ ok: true; deletion: AccountDeletion } | { ok: false; reason: RequestRefusal }> {
  const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { id: true, email: true, status: true } });
  if (!user) return { ok: false, reason: "not-found" };
  if (user.status === "DELETED") return { ok: false, reason: "deleted" };
  if (!user.email) return { ok: false, reason: "no-address" };
  // A staff account follows the staff lists: it is taken off them, not deleted here.
  if (staffRoleFor(user.email)) return { ok: false, reason: "staff-account" };
  const now = new Date();
  const note = input.source === "staff" ? clean(input.note) : null;

  const created = await prisma.$transaction(async (tx) => {
    const open = await tx.accountDeletion.findFirst({ where: { userId: user.id, status: { in: ["requested", "completing"] } }, select: { id: true } });
    if (open) return null;
    const deletion = await tx.accountDeletion.create({
      data: { userId: user.id, source: input.source, requestedBy: input.actor, note, requestedAt: now, scheduledFor: deletionDate(now) },
    });
    await tx.user.update({ where: { id: user.id }, data: { status: "DELETE_REQUESTED" } });
    await audit({
      actor: input.actor,
      action: "account.delete.request",
      target: `user:${user.id}`,
      userId: user.id,
      meta: { deletionId: deletion.id, source: input.source, scheduledFor: deletion.scheduledFor.toISOString(), ...(note ? { note } : {}) },
      tx,
    });
    return deletion;
  });
  if (!created) return { ok: false, reason: "already" };

  await cancelEmailChange({ userId: user.id, actor: "system", by: "system", reason: "The account is scheduled for deletion" }).catch(() => undefined);
  const day = isoDay(created.scheduledFor);
  const { t, f, locale } = await mailI18n({ userId: user.id }, "emails.accountDeletionScheduled");
  await queueEmail({
    kind: DELETION_MAIL_KINDS.scheduled,
    to: user.email,
    userId: user.id,
    subject: t("subject"),
    title: t("title"),
    paragraphs: [
      ...(input.source === "staff" ? [t("staffLogged")] : []),
      i18nFor(locale).t("notifications.accountDeletionScheduled.body", { date: day }),
      t("whatHappens", { threshold: locale === "en" ? "€50" : f.eur(5000) }),
      t("notYou", { abuse: abuseEmail() }),
    ],
    cta: { label: t("cta"), href: "/account" },
    locale,
  }).catch((error) => console.error(`[account-deletion] the scheduled mail was not queued: ${message(error)}`));
  await notify({ userId: user.id, kind: "account", key: "accountDeletionScheduled", params: { date: day }, href: "/account" }).catch(() => undefined);
  return { ok: true, deletion: created };
}

/**
 * Cancel the open deletion of an account: the customer, signed in, or staff with the Ops role. The account
 * is ACTIVE again. A refund that waited for a second approver because of this deletion is withdrawn.
 */
export async function cancelDeletion(input: { userId: string; actor: string; by: "customer" | "staff"; reason?: string | null }): Promise<{ ok: boolean }> {
  const open = await prisma.accountDeletion.findFirst({ where: { userId: input.userId, status: "requested" }, orderBy: { createdAt: "desc" } });
  if (!open) return { ok: false };
  const now = new Date();
  const reason = clean(input.reason) ?? (input.by === "customer" ? "Cancelled by the customer" : "Cancelled");
  const done = await prisma.$transaction(async (tx) => {
    // Claimed on the row: a completion that started first wins, and this changes nothing.
    const claimed = await tx.accountDeletion.updateMany({ where: { id: open.id, status: "requested" }, data: { status: "cancelled", cancelledBy: input.actor, cancelledAt: now } });
    if (claimed.count !== 1) return false;
    await tx.user.updateMany({ where: { id: input.userId, status: "DELETE_REQUESTED" }, data: { status: "ACTIVE" } });
    const approvals = stringList(open.approvalIds);
    if (approvals.length) {
      const waiting = await tx.moneyApproval.findMany({ where: { id: { in: approvals }, status: "pending" } });
      for (const approval of waiting) {
        const withdrawn = await tx.moneyApproval.updateMany({
          where: { id: approval.id, status: "pending" },
          data: { status: "rejected", decidedBy: input.actor, decidedAt: now, note: "Withdrawn: the deletion of the account was cancelled" },
        });
        if (withdrawn.count !== 1) continue;
        await audit({
          actor: input.actor,
          action: "money.approval.reject",
          target: `approval:${approval.id}`,
          userId: approval.userId,
          meta: { kind: approval.kind, cents: approval.amountCents, requestedBy: approval.requestedBy, note: "Withdrawn: the deletion of the account was cancelled", withdrawn: true, deletionId: open.id },
          tx,
        });
      }
    }
    await audit({ actor: input.actor, action: "account.delete.cancel", target: `user:${input.userId}`, userId: input.userId, meta: { deletionId: open.id, by: input.by, reason }, tx });
    return true;
  });
  if (!done) return { ok: false };

  const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { email: true } });
  if (user?.email) {
    const { t, locale } = await mailI18n({ userId: input.userId }, "emails.accountDeletionCancelled");
    await queueEmail({
      kind: DELETION_MAIL_KINDS.cancelled,
      to: user.email,
      userId: input.userId,
      subject: t("subject"),
      title: t("title"),
      paragraphs: [t("body"), t("notYou", { abuse: abuseEmail() })],
      cta: { label: t("cta"), href: "/account" },
      locale,
    }).catch((error) => console.error(`[account-deletion] the cancel mail was not queued: ${message(error)}`));
  }
  await notify({ userId: input.userId, kind: "account", key: "accountDeletionCancelled", href: "/account" }).catch(() => undefined);
  return { ok: true };
}

// ------------------------------------------------------------------ export

/**
 * The customer's data as staff hand it over: the account, domains, ownership proofs, runs, authorizations,
 * payments, refunds, the ledger, invoices, credit notes, notifications, report keys and sign-ins. Never the
 * findings or any report content (only the customer opens a report), never key material, never a delivery
 * code or link, never a mail body.
 */
export async function exportAccountData(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, status: true, createdAt: true, emailVerified: true, stripeCustomerId: true },
  });
  if (!user) return null;
  const [domains, proofs, runs, authorizations, payments, refunds, ledger, invoices, creditNotes, notifications, keys, signIns] = await Promise.all([
    prisma.domain.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { hostname: true, status: true, method: true, verifiedMethod: true, verifiedAt: true, expiresAt: true, createdAt: true } }),
    prisma.ownershipProof.findMany({ where: { userId }, orderBy: { verifiedAt: "asc" }, select: { hostname: true, method: true, verifiedAt: true, validUntil: true, revokedAt: true } }),
    prisma.run.findMany({
      where: { userId },
      orderBy: { queuedAt: "asc" },
      select: { id: true, host: true, url: true, tier: true, status: true, customerBudgetCents: true, chargedCents: true, queuedAt: true, startedAt: true, finishedAt: true, egressIp: true, bundle: { select: { createdAt: true } } },
    }),
    prisma.runAuthorization.findMany({ where: { userId }, orderBy: { acceptedAt: "asc" }, select: { runId: true, hostname: true, tier: true, statementVersion: true, statement: true, acceptedAt: true, ip: true, userAgent: true } }),
    prisma.payment.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { id: true, provider: true, amountCents: true, status: true, createdAt: true } }),
    prisma.refund.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { id: true, paymentId: true, amountCents: true, cardCents: true, reason: true, status: true, createdAt: true } }),
    prisma.ledgerEntry.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { kind: true, amountCents: true, balanceAfterCents: true, runId: true, createdAt: true } }),
    prisma.invoice.findMany({ where: { userId }, orderBy: { issuedAt: "asc" }, select: { number: true, currency: true, subtotalCents: true, taxCents: true, totalCents: true, taxTreatment: true, issuedAt: true, pdfUrl: true, hostedUrl: true } }),
    prisma.creditNote.findMany({ where: { userId }, orderBy: { issuedAt: "asc" }, select: { number: true, currency: true, totalCents: true, refundCents: true, issuedAt: true, pdfUrl: true } }),
    prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { kind: true, title: true, createdAt: true, readAt: true } }),
    prisma.userKey.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { keyId: true, createdAt: true, revokedAt: true } }),
    prisma.auditLog.findMany({ where: { action: "auth.sign_in", target: `user:${userId}` }, orderBy: { createdAt: "asc" }, take: 500, select: { createdAt: true, ip: true, userAgent: true } }),
  ]);
  return {
    kind: "hackmywebsite.ai account export",
    version: 1,
    exportedAt: new Date().toISOString(),
    note: "Amounts are in euro cents. Reports are sealed to the customer's report key and are not part of this export; findings and report content are not either.",
    account: user,
    domains,
    ownershipProofs: proofs,
    runs: runs.map(({ bundle, ...run }) => ({ ...run, sealedReport: bundle ? { createdAt: bundle.createdAt } : null })),
    runAuthorizations: authorizations,
    payments,
    refunds,
    ledger,
    invoices,
    creditNotes,
    notifications,
    reportKeys: keys,
    signIns,
  };
}

/**
 * Staff downloaded the customer's data: the audit row account.export, and the moment on the open deletion,
 * so its checks can follow. Returns the bytes and the SHA-256 of what was handed over.
 */
export async function recordExport(input: { userId: string; actor: string; body: string }): Promise<{ bytes: number; sha256: string }> {
  const bytes = Buffer.byteLength(input.body);
  const sha256 = createHash("sha256").update(input.body).digest("hex");
  const open = await prisma.accountDeletion.findFirst({ where: { userId: input.userId, status: "requested" }, select: { id: true } });
  if (open) await prisma.accountDeletion.update({ where: { id: open.id }, data: { exportedAt: new Date() } });
  await audit({ actor: input.actor, action: "account.export", target: `user:${input.userId}`, userId: input.userId, meta: { bytes, sha256, ...(open ? { deletionId: open.id } : {}) } });
  return { bytes, sha256 };
}

// ------------------------------------------------------------------ verify and decide

export type VerifyRefusal = "not-found" | "own" | "mailbox" | "export" | "open-runs";

/**
 * Staff record their checks before a deletion: how mailbox control was verified ("session": the customer
 * asked from the signed-in account; "mail": a mail from the account address), and the facts they checked.
 * Only after the export of the customer's data, and only while no run is open.
 */
export async function verifyDeletion(input: { deletionId: string; staff: Staff; mailbox: unknown; note?: string | null }): Promise<{ ok: true } | { ok: false; reason: VerifyRefusal }> {
  const deletion = await prisma.accountDeletion.findUnique({ where: { id: input.deletionId } });
  if (!deletion || deletion.status !== "requested") return { ok: false, reason: "not-found" };
  if (input.staff.userId && input.staff.userId === deletion.userId) return { ok: false, reason: "own" };
  const mailbox = (MAILBOX_CHECKS as readonly string[]).includes(String(input.mailbox)) ? (String(input.mailbox) as MailboxCheck) : null;
  if (!mailbox || (mailbox === "session" && deletion.source !== "customer")) return { ok: false, reason: "mailbox" };
  if (!deletion.exportedAt) return { ok: false, reason: "export" };
  const facts = await deletionFacts(deletion.userId);
  if (facts.openRuns.length > 0) return { ok: false, reason: "open-runs" };
  const note = clean(input.note);
  const checks = {
    openRuns: 0,
    openTickets: facts.openTickets.map((ticket) => ticket.reference),
    openHolds: facts.openHolds,
    invoices: facts.invoices,
    balanceCents: facts.balanceCents,
    purchasedLeftCents: facts.purchasedLeftCents,
    refundableCents: facts.refundableCents,
    exportedAt: deletion.exportedAt.toISOString(),
    ...(note ? { note } : {}),
  };
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.accountDeletion.update({ where: { id: deletion.id }, data: { verifiedBy: input.staff.actor, verifiedAt: now, mailboxCheck: mailbox, checks } });
    await audit({ actor: input.staff.actor, action: "account.delete.verify", target: `user:${deletion.userId}`, userId: deletion.userId, meta: { deletionId: deletion.id, mailbox, ...checks }, tx });
  });
  return { ok: true };
}

export type DecideRefusal = "not-found" | "own" | "not-verified" | "approval-pending" | "decision" | "reason";

export type DecideResult =
  | { ok: true; outcome: "refunded" | "refund-failed" | "approval" | "forfeit"; detail?: string }
  | { ok: false; reason: DecideRefusal };

/**
 * Record the decision about unused credit, by the rule or, for the Admin role (the caller checks it), as an
 * override with a reason. A refund moves at once up to €100 (refundTopup: a credit note when the top-up has an
 * invoice); above €100 each top-up's part becomes a request for a second admin (S3d). Forfeiting moves nothing
 * yet: the credit leaves the wallet when the deletion is completed, with the reason in the ledger. A decision can
 * be recorded again while nothing waits for a second approver.
 */
export async function decideDeletion(input: {
  deletionId: string;
  staff: Staff;
  override?: { decision: unknown; reason: unknown } | null;
}): Promise<DecideResult> {
  const deletion = await prisma.accountDeletion.findUnique({ where: { id: input.deletionId } });
  if (!deletion || deletion.status !== "requested") return { ok: false, reason: "not-found" };
  if (input.staff.userId && input.staff.userId === deletion.userId) return { ok: false, reason: "own" };
  if (!deletion.verifiedAt) return { ok: false, reason: "not-verified" };
  const facts = await deletionFacts(deletion.userId);
  if (facts.pendingApprovals > 0) return { ok: false, reason: "approval-pending" };

  let decision: CreditDecision = facts.rule.decision;
  let reason: string | null = null;
  const override = Boolean(input.override);
  if (input.override) {
    const wanted = String(input.override.decision ?? "");
    if (wanted !== "refund" && wanted !== "forfeit") return { ok: false, reason: "decision" };
    reason = clean(typeof input.override.reason === "string" ? input.override.reason : "");
    if (!reason || reason.length < 10) return { ok: false, reason: "reason" };
    decision = wanted;
  }
  // Nothing that can go back to the card: whatever is left is forfeited.
  if (decision === "refund" && facts.refundableCents <= 0) decision = "forfeit";

  let outcome: "refunded" | "refund-failed" | "approval" | "forfeit" = "forfeit";
  const approvalIds: string[] = [];
  const results: Array<{ paymentId: string; cents: number; status: string; refundId?: string; detail?: string }> = [];
  if (decision === "refund") {
    if (needsSecondApprover(facts.refundableCents)) {
      // The threshold counts for the whole refund, never per top-up: splitting it does not avoid the second approver.
      for (const part of facts.parts) {
        const { approval } = await requestMoneyApproval({ kind: "refund", userId: deletion.userId, amountCents: part.cents, paymentId: part.paymentId, reason: REFUND_REASON, requester: input.staff });
        approvalIds.push(approval.id);
        results.push({ paymentId: part.paymentId, cents: part.cents, status: "waiting" });
      }
      outcome = "approval";
    } else {
      for (const part of facts.parts) {
        try {
          const refund = await refundTopup({ paymentId: part.paymentId, amountCents: part.cents, reason: REFUND_REASON, actor: input.staff.actor, actorUserId: input.staff.userId });
          results.push({ paymentId: part.paymentId, cents: part.cents, status: refund.status, refundId: refund.refundId, ...(refund.detail ? { detail: refund.detail.slice(0, 200) } : {}) });
        } catch (error) {
          results.push({ paymentId: part.paymentId, cents: part.cents, status: "refused", detail: message(error).slice(0, 200) });
        }
      }
      outcome = results.every((result) => result.status === "succeeded") ? "refunded" : "refund-failed";
    }
  }

  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.accountDeletion.update({
      where: { id: deletion.id },
      data: {
        decision,
        ruleDecision: facts.rule.decision,
        decisionReason: reason ?? facts.rule.why,
        refundableCents: facts.refundableCents,
        override,
        decidedBy: input.staff.actor,
        decidedAt: now,
        approvalIds: approvalIds.length ? approvalIds : undefined,
      },
    });
    await audit({
      actor: input.staff.actor,
      action: "account.delete.decision",
      target: `user:${deletion.userId}`,
      userId: deletion.userId,
      meta: {
        deletionId: deletion.id,
        decision,
        rule: facts.rule.decision,
        ruleWhy: facts.rule.why,
        override,
        ...(reason ? { reason } : {}),
        refundableCents: facts.refundableCents,
        purchasedLeftCents: facts.purchasedLeftCents,
        openAbuseCase: facts.openAbuseCase,
        outcome,
        parts: results,
        ...(approvalIds.length ? { approvals: approvalIds } : {}),
        role: input.staff.role,
      },
      tx,
    });
  });
  const failed = results.find((result) => result.status !== "succeeded" && result.status !== "waiting");
  return { ok: true, outcome, ...(failed?.detail ? { detail: failed.detail } : {}) };
}

// ------------------------------------------------------------------ completion

/** Remove one file. True when it is gone (also when it was never there), false when the disk refused. */
async function removeFile(file: string): Promise<boolean> {
  try {
    await fs.unlink(file);
    return true;
  } catch (error) {
    return (error as { code?: unknown } | null)?.code === "ENOENT";
  }
}

/** The report files and the uploaded documents that go with the account, as paths, and the names kept with a proof. */
async function filesOf(userId: string): Promise<{ files: string[]; unreadable: string[]; keptDocuments: number }> {
  const [bundles, manual, proofs] = await Promise.all([
    prisma.reportBundle.findMany({ where: { run: { userId } }, select: { id: true, storageKey: true } }),
    prisma.domainVerification.findMany({ where: { method: "manual", domain: { userId } }, select: { evidence: true } }),
    prisma.ownershipProof.findMany({ where: { userId, method: "manual" }, select: { evidence: true } }),
  ]);
  const files: string[] = [];
  const unreadable: string[] = [];
  for (const bundle of bundles) {
    try {
      files.push(resolveStorageKey(bundle.storageKey));
    } catch {
      unreadable.push(bundle.id);
    }
  }
  // A signed authorization document that a kept ownership proof names stays with that proof (security record).
  const kept = new Set(proofs.map((proof) => asObject(asObject(proof.evidence).document).storedAs).filter((name): name is string => typeof name === "string"));
  const root = authorizationStorageRoot();
  let keptDocuments = 0;
  for (const row of manual) {
    const storedAs = asObject(asObject(row.evidence).document).storedAs;
    if (typeof storedAs !== "string" || !STORED_DOCUMENT.test(storedAs)) continue;
    if (kept.has(storedAs)) {
      keptDocuments += 1;
      continue;
    }
    files.push(path.join(root, storedAs));
  }
  return { files, unreadable, keptDocuments };
}

class CompletionStop extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "CompletionStop";
  }
}

export type CompletionResult = { completed: true } | { completed: false; blockers: Blocker[] };

/**
 * Complete one deletion when its 7 days are over and nothing holds it back. Claimed first (status
 * "completing"), so the customer can no longer cancel while files are removed. Report files and uploaded
 * documents are removed from the disk first: when the disk refuses one, nothing else is deleted and the
 * deletion goes back to "requested" for the next run of the job. Then one transaction does the rest; when it
 * fails, the deletion goes back to "requested" as well. Safe to run twice at once.
 */
export async function completeDeletion(deletionId: string, now: Date = new Date()): Promise<CompletionResult> {
  const deletion = await prisma.accountDeletion.findUnique({ where: { id: deletionId } });
  if (!deletion || (deletion.status !== "requested" && deletion.status !== "completing")) return { completed: false, blockers: [] };
  const { blockers } = await deletionState(deletion, now);
  if (blockers.length) {
    await prisma.accountDeletion.updateMany({
      where: { id: deletion.id, status: "requested" },
      data: { outcome: { waitingFor: blockers, checkedAt: now.toISOString() } },
    });
    return { completed: false, blockers };
  }
  const claimed = await prisma.accountDeletion.updateMany({
    where: { id: deletion.id, OR: [{ status: "requested" }, { status: "completing", updatedAt: { lt: new Date(now.getTime() - COMPLETING_STALE_MS) } }] },
    data: { status: "completing" },
  });
  if (claimed.count !== 1) return { completed: false, blockers: [] };
  const release = (waitingFor: Blocker[]) =>
    prisma.accountDeletion.updateMany({ where: { id: deletion.id, status: "completing" }, data: { status: "requested", outcome: { waitingFor, checkedAt: now.toISOString() } } });

  const user = await prisma.user.findUnique({ where: { id: deletion.userId }, select: { id: true, email: true, locale: true } });
  if (!user) {
    await release([]);
    return { completed: false, blockers: [] };
  }
  const address = user.email;

  // 1. The files. A file the disk refuses to remove stops everything else.
  const { files, unreadable, keptDocuments } = await filesOf(user.id);
  const refused: string[] = [];
  for (const file of files) if (!(await removeFile(file))) refused.push(path.basename(file));
  if (refused.length) {
    console.error(`[account-deletion] ${refused.length} file(s) of deletion ${deletion.id} could not be removed`);
    await release(["files"]);
    return { completed: false, blockers: ["files"] };
  }

  // 2. Everything else, together.
  const why = forfeitReason({
    decision: (deletion.decision as CreditDecision | null) ?? null,
    why: (deletion.override ? null : (deletion.decisionReason as RuleOutcome["why"] | null)) ?? null,
    override: deletion.override,
    staffReason: deletion.override ? deletion.decisionReason : null,
  });
  const taxUntil = retainUntil(now, TAX_RETENTION_YEARS);
  const securityUntil = retainUntil(now, SECURITY_RETENTION_YEARS);
  try {
    await prisma.$transaction(
      async (tx) => {
        const still = await tx.accountDeletion.updateMany({ where: { id: deletion.id, status: "completing" }, data: { status: "completed", completedAt: now } });
        if (still.count !== 1) throw new CompletionStop("the deletion is no longer being completed");

        const money = await forfeitCreditInTx(tx, { userId: user.id, reason: why, deletionId: deletion.id });

        // What the abuse desk needs of each run is kept with its authorization before the run goes.
        const runs = await tx.run.findMany({
          where: { userId: user.id },
          select: {
            id: true,
            status: true,
            tier: true,
            host: true,
            queuedAt: true,
            startedAt: true,
            finishedAt: true,
            egressIp: true,
            egressRange: true,
            scannerUserAgent: true,
            // S2: the measured source address and the summary of the request log are security records too (D11).
            sourceIpMeasured: true,
            requestLogSummary: true,
            worker: { select: { name: true } },
            egressAssignments: { select: { ip: true, assignedAt: true, releasedAt: true }, orderBy: { assignedAt: "asc" } },
          },
        });
        for (const run of runs) {
          const runRecord = {
            status: run.status,
            tier: run.tier,
            host: run.host,
            queuedAt: run.queuedAt.toISOString(),
            startedAt: run.startedAt?.toISOString() ?? null,
            finishedAt: run.finishedAt?.toISOString() ?? null,
            egressIp: run.egressIp,
            egressRange: run.egressRange,
            scannerUserAgent: run.scannerUserAgent,
            sourceIpMeasured: run.sourceIpMeasured,
            requestLog: run.requestLogSummary ?? null,
            worker: run.worker?.name ?? null,
            sourceAddresses: run.egressAssignments.map((entry) => ({ ip: entry.ip, from: entry.assignedAt.toISOString(), to: entry.releasedAt?.toISOString() ?? null })),
            runDeletedAt: now.toISOString(),
          };
          await tx.runAuthorization.updateMany({ where: { runId: run.id }, data: { runRecord } });
        }

        const deleted = {
          // Runs go with their agents, events, briefings, source-address assignments, report and delivery codes.
          runs: (await tx.run.deleteMany({ where: { userId: user.id } })).count,
          // Domains go with their verification attempts. Ownership proofs stay (security records).
          domains: (await tx.domain.deleteMany({ where: { userId: user.id } })).count,
          reportKeys: (await tx.userKey.deleteMany({ where: { userId: user.id } })).count,
          deliveryCodes: (await tx.deliveryCode.deleteMany({ where: { userId: user.id } })).count,
          sessions: (await tx.session.deleteMany({ where: { userId: user.id } })).count,
          signInAccounts: (await tx.account.deleteMany({ where: { userId: user.id } })).count,
          notifications: (await tx.notification.deleteMany({ where: { userId: user.id } })).count,
          addressChanges: (await tx.emailChangeRequest.deleteMany({ where: { userId: user.id } })).count,
          mails: (await tx.emailOutbox.deleteMany({ where: { userId: user.id } })).count,
          files: files.length,
          unreadableBundleKeys: unreadable.length,
        };
        // Through which advertisement or site the account came (src/lib/signup-origin.ts): the privacy statement
        // keeps it as long as the account exists. The counts per day hold no account and stay.
        await tx.userOrigin.deleteMany({ where: { userId: user.id } });

        const tax = { legalBasis: TAX_LAW, retainUntil: taxUntil };
        const security = { legalBasis: SECURITY, retainUntil: securityUntil };
        const kept = {
          ledgerRows: (await tx.ledgerEntry.updateMany({ where: { userId: user.id }, data: tax })).count,
          payments: (await tx.payment.updateMany({ where: { userId: user.id }, data: tax })).count,
          refunds: (await tx.refund.updateMany({ where: { userId: user.id }, data: tax })).count,
          invoices: (await tx.invoice.updateMany({ where: { userId: user.id }, data: tax })).count,
          creditNotes: (await tx.creditNote.updateMany({ where: { userId: user.id }, data: tax })).count,
          ownershipProofs: (await tx.ownershipProof.updateMany({ where: { userId: user.id }, data: security })).count,
          runAuthorizations: (await tx.runAuthorization.updateMany({ where: { userId: user.id }, data: security })).count,
          signedDocuments: keptDocuments,
        };

        const wallet = await tx.wallet.findUnique({ where: { userId: user.id }, select: { balanceCents: true, heldCents: true } });
        if (wallet && (wallet.balanceCents !== 0 || wallet.heldCents !== 0)) throw new CompletionStop("the wallet is not empty");

        // The row stays for what is kept, without personal data. Without an address no session works and nobody signs in to it.
        await tx.user.update({
          where: { id: user.id },
          data: { email: null, name: null, image: null, emailVerified: null, stripeCustomerId: null, role: "USER", status: "DELETED", deletedAt: now, sessionsValidFrom: now },
        });

        const outcome = {
          deleted,
          kept,
          forfeitedCents: money.forfeitedCents,
          expiredCents: money.expiredCents,
          forfeitReason: money.forfeitedCents > 0 ? why : null,
          taxLawUntil: taxUntil.toISOString(),
          securityUntil: securityUntil.toISOString(),
        };
        await tx.accountDeletion.update({ where: { id: deletion.id }, data: { outcome } });
        await audit({
          actor: "system",
          action: "account.delete.complete",
          target: `user:${user.id}`,
          userId: user.id,
          meta: { deletionId: deletion.id, requestedAt: deletion.requestedAt.toISOString(), scheduledFor: isoDay(deletion.scheduledFor), ...outcome },
          ip: null,
          userAgent: null,
          tx,
        });
      },
      { isolationLevel: "ReadCommitted", maxWait: 15_000, timeout: 60_000 },
    );
  } catch (error) {
    console.error(`[account-deletion] deletion ${deletion.id} was not completed: ${message(error)}`);
    await release([]);
    if (error instanceof CompletionStop) return { completed: false, blockers: [] };
    throw error;
  }

  if (address) {
    // The account row no longer knows the address: the mail is not linked to it.
    // The language was read before the row was cleared.
    const { t, locale } = i18nFor(user.locale, "emails.accountDeleted");
    await queueEmail({
      kind: DELETION_MAIL_KINDS.deleted,
      to: address,
      userId: null,
      subject: t("subject"),
      title: t("title"),
      paragraphs: [locale === "en" ? DELETED_TEXT : t("body")],
      locale,
    }).catch((error) => console.error(`[account-deletion] the confirmation mail was not queued: ${message(error)}`));
  }
  return { completed: true };
}

/**
 * The accounts job (scheduler name "accounts"): completes every deletion whose 7 days are over and that
 * nothing holds back, and notes on the others what they wait for. Safe to run twice at once.
 */
export async function runAccountDeletionJobs() {
  const now = new Date();
  const due = await prisma.accountDeletion.findMany({
    where: {
      OR: [
        { status: "requested", scheduledFor: { lte: now } },
        { status: "completing", updatedAt: { lt: new Date(now.getTime() - COMPLETING_STALE_MS) } },
      ],
    },
    orderBy: { scheduledFor: "asc" },
    take: 20,
    select: { id: true },
  });
  const summary = { due: due.length, completed: 0, waiting: [] as Array<{ deletionId: string; blockers: Blocker[] }>, errors: 0 };
  for (const row of due) {
    try {
      const result = await completeDeletion(row.id, now);
      if (result.completed) summary.completed += 1;
      else summary.waiting.push({ deletionId: row.id, blockers: result.blockers });
    } catch (error) {
      summary.errors += 1;
      console.error(`[account-deletion] job: ${message(error)}`);
    }
  }
  return summary;
}

/** Days until a deletion is due (negative: overdue), for the pages. */
export function daysUntil(date: Date, now: Date = new Date()): number {
  return Math.ceil((date.getTime() - now.getTime()) / DAY_MS);
}

export type { Blocker, CreditDecision };

