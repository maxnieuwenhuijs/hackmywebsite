import type { MoneyApproval } from "@prisma/client";
import { audit } from "@/lib/audit";
import type { AdminIdentity } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { APPROVAL_LIFETIME_DAYS, roleAllows } from "@/lib/staff-roles";
import { refundTopup } from "@/lib/stripe-payments";
import { adjustWallet, decideCleanCredit, isWalletError } from "@/lib/wallet";

// The second approver for money (scenario S3d of docs/SIMULATION-OPEN-DECISIONS.md).
//
// Above $100, either way, a refund of unused credit, a manual adjustment and approving a
// clean-result credit do not act at once. The member of staff who asks (Ops or Admin role)
// writes a request: "Waiting for a second approver." A different person with the Admin role
// approves or rejects it on /admin/payments. Nothing moves on the request: on approval the wallet
// function that moves the money claims the request inside its own transaction (ApprovalClaim in
// src/lib/wallet.ts), so the money and the approval are written together, once. Up to $100 the
// Ops and Admin roles act at once, as before.
//
//   request   money.approval.request  (actor: who asked)
//   approve   money.approval.approve  (actor: the approver; meta names both) and the row of the
//             money itself (payment.refund, wallet.adjust, clean_credit.approve) with
//             requestedBy, approvedBy and approvalId in its meta
//   reject    money.approval.reject   (actor: who rejected; meta names who asked and why)
//
// Nobody approves their own request, and the approver is never the customer whose wallet it is.
// A request that nobody decided within APPROVAL_LIFETIME_DAYS lapses: it can only be rejected.

export type MoneyKind = "refund" | "adjustment" | "clean_credit";

export const MONEY_KINDS: readonly MoneyKind[] = ["refund", "adjustment", "clean_credit"];

export type ApprovalErrorCode = "NOT_FOUND" | "NOT_PENDING" | "LAPSED" | "OWN_REQUEST" | "OWN_ACCOUNT" | "ALREADY_REQUESTED" | "NOTE_REQUIRED" | "ROLE";

/** A refusal about the request itself. Check with isApprovalError(), not instanceof. */
export class ApprovalError extends Error {
  code: ApprovalErrorCode;

  constructor(code: ApprovalErrorCode, message: string) {
    super(message);
    this.name = "ApprovalError";
    this.code = code;
  }
}

export function isApprovalError(error: unknown): error is ApprovalError {
  return Boolean(error) && (error as { name?: unknown }).name === "ApprovalError" && typeof (error as { code?: unknown }).code === "string";
}

type Staff = Pick<AdminIdentity, "actor" | "userId" | "email" | "role">;

const DAY_MS = 24 * 60 * 60 * 1000;
/** A second press within this time, for the same thing, is the same request. */
const REPEAT_MS = 60_000;

/** True when nobody decided the request in time: it can no longer be approved. */
export function approvalLapsed(approval: { expiresAt: Date }, now: Date = new Date()): boolean {
  return approval.expiresAt.getTime() <= now.getTime();
}

/** True when `staff` is the person who asked. Compared by the actor and by the account. */
export function askedBy(approval: { requestedBy: string; requestedById: string | null }, staff: Pick<Staff, "actor" | "userId">): boolean {
  return approval.requestedBy === staff.actor || Boolean(approval.requestedById && staff.userId && approval.requestedById === staff.userId);
}

/**
 * Ask a second person to approve a money action above the threshold. The caller has checked the
 * role and validated the action without moving anything (previewRefund, previewAdjustment,
 * previewCleanCredit in src/lib/wallet.ts). Writes the request and its audit row together.
 * Pressing twice is one request: the same request of the same person within a minute is returned
 * with repeated: true. A clean-result credit waits in one request at a time.
 */
export async function requestMoneyApproval(input: {
  kind: MoneyKind;
  userId: string;
  amountCents: number;
  paymentId?: string | null;
  refundId?: string | null;
  reason: string;
  requester: Staff;
}): Promise<{ approval: MoneyApproval; repeated: boolean }> {
  const now = new Date();
  const reason = input.reason.trim().slice(0, 1000);
  const { requester } = input;
  return prisma.$transaction(async (tx) => {
    if (input.kind === "clean_credit") {
      const waiting = await tx.moneyApproval.findFirst({
        where: { kind: "clean_credit", refundId: input.refundId ?? null, status: "pending", expiresAt: { gt: now } },
      });
      if (waiting && waiting.requestedBy === requester.actor) return { approval: waiting, repeated: true };
      if (waiting) throw new ApprovalError("ALREADY_REQUESTED", "A request for this credit already waits for a second approver");
    } else {
      const repeat = await tx.moneyApproval.findFirst({
        where: {
          kind: input.kind,
          userId: input.userId,
          paymentId: input.paymentId ?? null,
          amountCents: input.amountCents,
          requestedBy: requester.actor,
          status: "pending",
          createdAt: { gte: new Date(now.getTime() - REPEAT_MS) },
        },
      });
      if (repeat) return { approval: repeat, repeated: true };
    }
    const approval = await tx.moneyApproval.create({
      data: {
        kind: input.kind,
        userId: input.userId,
        amountCents: input.amountCents,
        paymentId: input.paymentId ?? null,
        refundId: input.refundId ?? null,
        reason,
        requestedBy: requester.actor,
        requestedById: requester.userId,
        requestedRole: requester.role,
        expiresAt: new Date(now.getTime() + APPROVAL_LIFETIME_DAYS * DAY_MS),
      },
    });
    await audit({
      actor: requester.actor,
      action: "money.approval.request",
      target: `approval:${approval.id}`,
      userId: input.userId,
      meta: {
        kind: input.kind,
        cents: input.amountCents,
        ...(input.paymentId ? { paymentId: input.paymentId } : {}),
        ...(input.refundId ? { refundId: input.refundId } : {}),
        reason: reason.slice(0, 300),
        role: requester.role,
      },
      tx,
    });
    return { approval, repeated: false };
  });
}

export type ApprovalResult = "refunded" | "refund-not-sent" | "adjusted" | "credit-approved";

/**
 * Approve a request: the money moves now, through the same wallet function as an action up to
 * $100, with the approver as actor and the request claimed in the same transaction. Refused for a
 * role below Admin, for the person who asked, for the customer whose wallet it is, and for a
 * request that was decided or lapsed. A WalletError (for example: the credit was spent meanwhile)
 * leaves the request waiting, so it can be rejected.
 */
export async function approveMoneyApproval(input: { approvalId: string; approver: Staff }): Promise<{ approval: MoneyApproval; result: ApprovalResult }> {
  const { approver } = input;
  if (!roleAllows(approver.role, "ADMIN")) throw new ApprovalError("ROLE", "Only the Admin role approves money actions");
  const approval = await prisma.moneyApproval.findUnique({ where: { id: input.approvalId } });
  if (!approval) throw new ApprovalError("NOT_FOUND", "Request not found");
  if (approval.status !== "pending") throw new ApprovalError("NOT_PENDING", "This request was already decided");
  if (approvalLapsed(approval)) throw new ApprovalError("LAPSED", "This request lapsed");
  if (askedBy(approval, approver)) throw new ApprovalError("OWN_REQUEST", "A request is approved by somebody else than the person who asked");
  // The second person is independent: never the customer whose money it is.
  const customer = await prisma.user.findUnique({ where: { id: approval.userId }, select: { email: true } });
  if ((approver.userId && approver.userId === approval.userId) || approver.email.trim().toLowerCase() === (customer?.email || "").trim().toLowerCase()) {
    throw new ApprovalError("OWN_ACCOUNT", "Staff cannot approve a money action on their own account");
  }

  const claim = { id: approval.id, requestedBy: approval.requestedBy };
  const by = { actor: approver.actor, actorUserId: approver.userId };
  try {
    if (approval.kind === "refund" && approval.paymentId) {
      const outcome = await refundTopup({ paymentId: approval.paymentId, amountCents: approval.amountCents, reason: approval.reason, ...by, approval: claim });
      await prisma.moneyApproval.update({
        where: { id: approval.id },
        data: { outcome: { refundId: outcome.refundId, status: outcome.status, ...(outcome.detail ? { detail: outcome.detail.slice(0, 300) } : {}) } },
      });
      return { approval, result: outcome.status === "succeeded" ? "refunded" : "refund-not-sent" };
    }
    if (approval.kind === "adjustment") {
      await adjustWallet({ userId: approval.userId, amountCents: approval.amountCents, reason: approval.reason, ...by, approval: claim });
      return { approval, result: "adjusted" };
    }
    if (approval.kind === "clean_credit" && approval.refundId) {
      await decideCleanCredit({ refundId: approval.refundId, approve: true, note: approval.reason || undefined, ...by, approval: claim });
      return { approval, result: "credit-approved" };
    }
  } catch (error) {
    // Somebody else decided it in the same moment, or it lapsed while this was read.
    if (isWalletError(error) && error.code === "APPROVAL_NOT_PENDING") {
      const now = await prisma.moneyApproval.findUnique({ where: { id: approval.id }, select: { status: true, expiresAt: true } });
      throw now?.status === "pending" && approvalLapsed(now) ? new ApprovalError("LAPSED", "This request lapsed") : new ApprovalError("NOT_PENDING", "This request was already decided");
    }
    throw error;
  }
  throw new ApprovalError("NOT_FOUND", "This request names nothing that can be approved");
}

/**
 * Reject a request, with a note for the audit log. Nothing moves. Any member of staff with the
 * Admin role can reject, the person who asked included (that withdraws it), and a lapsed request
 * can only be rejected.
 */
export async function rejectMoneyApproval(input: { approvalId: string; approver: Staff; note: string }): Promise<MoneyApproval> {
  const { approver } = input;
  if (!roleAllows(approver.role, "ADMIN")) throw new ApprovalError("ROLE", "Only the Admin role rejects money actions");
  const note = input.note.replace(/\s+/g, " ").trim().slice(0, 500);
  if (note.length < 3) throw new ApprovalError("NOTE_REQUIRED", "Give a short note");
  return prisma.$transaction(async (tx) => {
    const row = await tx.moneyApproval.findUnique({ where: { id: input.approvalId } });
    if (!row) throw new ApprovalError("NOT_FOUND", "Request not found");
    const now = new Date();
    const updated = await tx.moneyApproval.updateMany({
      where: { id: row.id, status: "pending" },
      data: { status: "rejected", decidedBy: approver.actor, decidedById: approver.userId, decidedAt: now, note },
    });
    if (updated.count !== 1) throw new ApprovalError("NOT_PENDING", "This request was already decided");
    await audit({
      actor: approver.actor,
      action: "money.approval.reject",
      target: `approval:${row.id}`,
      userId: row.userId,
      meta: { kind: row.kind, cents: row.amountCents, requestedBy: row.requestedBy, note, lapsed: approvalLapsed(row, now) },
      tx,
    });
    return tx.moneyApproval.findUniqueOrThrow({ where: { id: row.id } });
  });
}

/** The requests that wait for a decision, oldest first, optionally of the customers whose address contains `customerEmail`. */
export async function waitingApprovals(customerEmail = "", take = 50) {
  const q = customerEmail.trim().toLowerCase().slice(0, 190);
  return prisma.moneyApproval.findMany({
    where: { status: "pending", ...(q ? { user: { email: { contains: q } } } : {}) },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take,
    include: { user: { select: { email: true } } },
  });
}

/** For each of these clean credits, the request that waits for its approval, if any. */
export async function waitingCreditApprovals(refundIds: string[]): Promise<Map<string, MoneyApproval>> {
  if (refundIds.length === 0) return new Map();
  const rows = await prisma.moneyApproval.findMany({
    where: { kind: "clean_credit", refundId: { in: refundIds }, status: "pending", expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "asc" },
  });
  return new Map(rows.map((row) => [row.refundId as string, row]));
}
