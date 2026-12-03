"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireAdmin, requireStaffAction } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { approveMoneyApproval, isApprovalError, rejectMoneyApproval, requestMoneyApproval } from "@/lib/money-approvals";
import { needsSecondApprover } from "@/lib/staff-roles";
import { refundTopup, resyncStripePayment } from "@/lib/stripe-payments";
import {
  acknowledgeFailedRefund,
  adjustWallet,
  decideCleanCredit,
  isWalletError,
  previewAdjustment,
  previewCleanCredit,
  previewRefund,
} from "@/lib/wallet";

// Staff actions on money. Each one starts with requireAdmin() and the role check (S3d), and
// leaves an audit row: refunds, adjustments, clean-credit decisions and handled failed refunds
// write theirs in the same transaction as the change (in wallet.ts), the re-sync writes its own
// here, and a request for a second approver writes money.approval.request.
//
// Up to €100 the Ops and Admin roles refund, adjust and approve a clean credit at once. Above
// €100, either way, the same form writes a request instead ("Waiting for a second approver."),
// after the same checks as the real action, and nothing moves until a different person with the
// Admin role approves it below (src/lib/money-approvals.ts).

const DONE = "/admin/payments?ok=";
const FAILED = "/admin/payments?error=";

function text(formData: FormData, name: string, max = 300) {
  return String(formData.get(name) ?? "").trim().slice(0, max);
}

/** Dollars typed by staff into whole cents, or null. `signed` allows a leading minus. */
function cents(value: string, signed = false): number | null {
  const pattern = signed ? /^-?\d{1,9}(\.\d{1,2})?$/ : /^\d{1,9}(\.\d{1,2})?$/;
  if (!pattern.test(value)) return null;
  const amount = Math.round(Number(value) * 100);
  return Number.isSafeInteger(amount) ? amount : null;
}

function errorCode(error: unknown): string {
  if (isApprovalError(error)) {
    switch (error.code) {
      case "OWN_REQUEST":
        return "own-request";
      case "OWN_ACCOUNT":
        return "own-account";
      case "LAPSED":
        return "approval-lapsed";
      case "ALREADY_REQUESTED":
        return "approval-pending";
      case "NOTE_REQUIRED":
        return "reject-note";
      case "NOT_FOUND":
      case "NOT_PENDING":
      case "ROLE":
        return "approval-gone";
      default:
        return "failed";
    }
  }
  if (!isWalletError(error)) return "failed";
  switch (error.code) {
    case "REFUND_EXCEEDS":
      return "refund-exceeds";
    case "PAYMENT_NOT_REFUNDABLE":
      return "not-refundable";
    case "REFUND_FAILED_BEFORE":
      return "refund-failed-before";
    case "REASON_REQUIRED":
      return "reason";
    case "ADJUSTMENT_EXCEEDS":
      return "adjust-exceeds";
    case "OWN_ACCOUNT":
      return "own-account";
    case "INVALID_AMOUNT":
      return "amount";
    case "ALREADY_DECIDED":
      return "already-decided";
    case "USER_NOT_FOUND":
      return "no-customer";
    case "APPROVAL_NOT_PENDING":
      return "approval-gone";
    case "INVOICE_PENDING":
      return "invoice-pending";
    case "PAYMENT_NOT_FOUND":
    case "REFUND_NOT_FOUND":
      return "not-found";
    default:
      return "failed";
  }
}

function logUnexpected(what: string, error: unknown) {
  if (!isWalletError(error) && !isApprovalError(error)) console.error(`[admin] ${what} failed:`, error instanceof Error ? error.message : error);
}

/** Return unused credit of one top-up: to the card for a Stripe payment, off the balance for any other. */
export async function refundPaymentAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "payment.refund");
  const paymentId = text(formData, "paymentId", 64);
  const reason = text(formData, "reason");
  const typed = text(formData, "amountEur", 20);
  const amountCents = typed === "" ? undefined : cents(typed);
  if (!paymentId) redirect(`${FAILED}not-found`);
  if (amountCents === null || amountCents === 0) redirect(`${FAILED}amount`);
  if (reason.length < 3) redirect(`${FAILED}reason`);

  let target = `${FAILED}failed`;
  try {
    // The amount is fixed here ("empty" is all that is unused now), so the refund that follows,
    // or the one a second approver allows, is exactly this amount.
    const preview = await previewRefund({ paymentId, amountCents });
    if (needsSecondApprover(preview.amountCents)) {
      await requestMoneyApproval({ kind: "refund", userId: preview.userId, paymentId, amountCents: preview.amountCents, reason, requester: admin });
      target = `${DONE}approval-requested`;
    } else {
      const outcome = await refundTopup({ paymentId, amountCents: preview.amountCents, reason, actor: admin.actor, actorUserId: admin.userId });
      target = outcome.status === "succeeded" ? `${DONE}refunded` : `${FAILED}refund-not-sent`;
    }
  } catch (error) {
    logUnexpected("refund", error);
    target = `${FAILED}${errorCode(error)}`;
  }
  revalidatePath("/admin/payments");
  redirect(target);
}

/**
 * Ask Stripe what became of a payment that is still pending and bring ours in line. For a paid top-up
 * whose invoice is not recorded yet (S3f), the invoice is fetched.
 */
export async function resyncPaymentAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "payment.resync");
  const paymentId = text(formData, "paymentId", 64);
  const payment = paymentId ? await prisma.payment.findUnique({ where: { id: paymentId } }) : null;
  if (!payment) redirect(`${FAILED}not-found`);

  let target = `${FAILED}resync-failed`;
  let result = "error";
  try {
    const outcome = await resyncStripePayment(payment.id);
    result = outcome.result;
    target =
      outcome.result === "credited"
        ? `${DONE}resync-credited`
        : outcome.result === "closed"
          ? `${DONE}resync-closed`
          : outcome.result === "rejected"
            ? `${FAILED}resync-rejected`
            : outcome.result === "invoice-recorded"
              ? `${DONE}invoice-recorded`
              : outcome.result === "invoice-waiting"
                ? `${FAILED}invoice-waiting`
                : `${DONE}resync-unchanged`;
  } catch (error) {
    console.error("[admin] re-sync failed:", error instanceof Error ? error.message : error);
  }
  await audit({
    actor: admin.actor,
    action: "payment.resync",
    target: `payment:${payment.id}`,
    userId: payment.userId,
    meta: { result, statusBefore: payment.status },
  });
  revalidatePath("/admin/payments");
  redirect(target);
}

/** Add or remove credit by hand. The reason is shown to the customer in their ledger. */
export async function adjustWalletAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "wallet.adjust");
  const email = text(formData, "email", 200).toLowerCase();
  const amountCents = cents(text(formData, "amountEur", 20), true);
  const reason = text(formData, "reason");
  if (amountCents === null || amountCents === 0) redirect(`${FAILED}amount`);
  if (reason.length < 3) redirect(`${FAILED}reason`);
  const user = email ? await prisma.user.findUnique({ where: { email }, select: { id: true } }) : null;
  if (!user) redirect(`${FAILED}no-customer`);

  let target = `${DONE}adjusted`;
  try {
    if (needsSecondApprover(amountCents)) {
      await previewAdjustment({ userId: user.id, amountCents, actor: admin.actor, actorUserId: admin.userId });
      await requestMoneyApproval({ kind: "adjustment", userId: user.id, amountCents, reason, requester: admin });
      target = `${DONE}approval-requested`;
    } else {
      await adjustWallet({ userId: user.id, amountCents, reason, actor: admin.actor, actorUserId: admin.userId });
    }
  } catch (error) {
    logUnexpected("adjustment", error);
    target = `${FAILED}${errorCode(error)}`;
  }
  revalidatePath("/admin/payments");
  redirect(target);
}

/** A failed card refund was dealt with (refunded again, or paid another way): take it out of the queue. */
export async function handleFailedRefundAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "payment.refund.handled");
  const refundId = text(formData, "refundId", 64);
  const note = text(formData, "note", 500);
  if (!refundId) redirect(`${FAILED}not-found`);
  if (note.length < 3) redirect(`${FAILED}handled-note`);

  let target = `${DONE}refund-handled`;
  try {
    await acknowledgeFailedRefund({ refundId, actor: admin.actor, note });
  } catch (error) {
    if (!isWalletError(error)) console.error("[admin] marking a failed refund handled failed:", error instanceof Error ? error.message : error);
    target = isWalletError(error) && error.code === "ALREADY_DECIDED" ? `${FAILED}already-handled` : `${FAILED}${errorCode(error)}`;
  }
  revalidatePath("/admin/payments");
  redirect(target);
}

/**
 * Approve or decline a clean-result credit that is above the review threshold. Approving moves
 * money: above €100 it is a request for a second approver. Declining moves nothing and acts at
 * once, unless a request to approve the credit is waiting: then that request is decided first.
 */
export async function decideCleanCreditAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "clean_credit.decide");
  const refundId = text(formData, "refundId", 64);
  const decision = text(formData, "decision", 20);
  const note = text(formData, "note", 500);
  if (!refundId || (decision !== "approve" && decision !== "decline")) redirect(`${FAILED}not-found`);
  if (decision === "decline" && note.length < 3) redirect(`${FAILED}note`);

  let target = decision === "approve" ? `${DONE}credit-approved` : `${DONE}credit-declined`;
  try {
    const preview = await previewCleanCredit({ refundId, actor: admin.actor, actorUserId: admin.userId });
    const waiting = await prisma.moneyApproval.findFirst({ where: { kind: "clean_credit", refundId, status: "pending", expiresAt: { gt: new Date() } }, select: { id: true } });
    if (decision === "approve" && needsSecondApprover(preview.amountCents)) {
      await requestMoneyApproval({ kind: "clean_credit", userId: preview.userId, refundId, amountCents: preview.amountCents, reason: note, requester: admin });
      target = `${DONE}approval-requested`;
    } else if (waiting) {
      target = `${FAILED}approval-pending`;
    } else {
      await decideCleanCredit({ refundId, approve: decision === "approve", actor: admin.actor, actorUserId: admin.userId, note: note || undefined });
    }
  } catch (error) {
    logUnexpected("clean credit decision", error);
    target = `${FAILED}${errorCode(error)}`;
  }
  revalidatePath("/admin/payments");
  redirect(target);
}

/**
 * A second person approves a money action above €100: the money moves now, with the approver as
 * actor and both names in the audit row. The person who asked is refused, whatever their role.
 */
export async function approveMoneyAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "money.approval.approve");
  const approvalId = text(formData, "approvalId", 64);
  if (!approvalId) redirect(`${FAILED}approval-gone`);

  let target = `${FAILED}failed`;
  try {
    const { result } = await approveMoneyApproval({ approvalId, approver: admin });
    target = result === "refund-not-sent" ? `${FAILED}approved-not-sent` : `${DONE}${result}`;
  } catch (error) {
    logUnexpected("approval", error);
    target = `${FAILED}${errorCode(error)}`;
  }
  revalidatePath("/admin/payments");
  redirect(target);
}

/** Reject a money action that waits for a second approver. Nothing moves. A note is required. */
export async function rejectMoneyAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "money.approval.reject");
  const approvalId = text(formData, "approvalId", 64);
  const note = text(formData, "note", 500);
  if (!approvalId) redirect(`${FAILED}approval-gone`);
  if (note.length < 3) redirect(`${FAILED}reject-note`);

  let target = `${DONE}approval-rejected`;
  try {
    await rejectMoneyApproval({ approvalId, approver: admin, note });
  } catch (error) {
    logUnexpected("rejection", error);
    target = `${FAILED}${errorCode(error)}`;
  }
  revalidatePath("/admin/payments");
  redirect(target);
}
