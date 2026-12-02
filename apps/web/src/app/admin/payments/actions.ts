"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { refundTopup, resyncStripePayment } from "@/lib/stripe-payments";
import { acknowledgeFailedRefund, adjustWallet, decideCleanCredit, isWalletError } from "@/lib/wallet";

// Staff actions on money. Each one starts with requireAdmin() and leaves an audit row:
// refunds, adjustments, clean-credit decisions and handled failed refunds write theirs in
// the same transaction as the change (in wallet.ts), the re-sync writes its own here.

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
    case "PAYMENT_NOT_FOUND":
    case "REFUND_NOT_FOUND":
      return "not-found";
    default:
      return "failed";
  }
}

/** Return unused credit of one top-up: to the card for a Stripe payment, off the balance for any other. */
export async function refundPaymentAction(formData: FormData) {
  const admin = await requireAdmin();
  const paymentId = text(formData, "paymentId", 64);
  const reason = text(formData, "reason");
  const typed = text(formData, "amountUsd", 20);
  const amountCents = typed === "" ? undefined : cents(typed);
  if (!paymentId) redirect(`${FAILED}not-found`);
  if (amountCents === null || amountCents === 0) redirect(`${FAILED}amount`);
  if (reason.length < 3) redirect(`${FAILED}reason`);

  let target = `${FAILED}failed`;
  try {
    const outcome = await refundTopup({ paymentId, amountCents, reason, actor: admin.actor });
    target = outcome.status === "succeeded" ? `${DONE}refunded` : `${FAILED}refund-not-sent`;
  } catch (error) {
    if (!isWalletError(error)) console.error("[admin] refund failed:", error instanceof Error ? error.message : error);
    target = `${FAILED}${errorCode(error)}`;
  }
  revalidatePath("/admin/payments");
  redirect(target);
}

/** Ask Stripe what became of a payment that is still pending and bring ours in line. */
export async function resyncPaymentAction(formData: FormData) {
  const admin = await requireAdmin();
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
  const email = text(formData, "email", 200).toLowerCase();
  const amountCents = cents(text(formData, "amountUsd", 20), true);
  const reason = text(formData, "reason");
  if (amountCents === null || amountCents === 0) redirect(`${FAILED}amount`);
  if (reason.length < 3) redirect(`${FAILED}reason`);
  const user = email ? await prisma.user.findUnique({ where: { email }, select: { id: true } }) : null;
  if (!user) redirect(`${FAILED}no-customer`);

  let target = `${DONE}adjusted`;
  try {
    await adjustWallet({ userId: user.id, amountCents, reason, actor: admin.actor, actorUserId: admin.userId });
  } catch (error) {
    if (!isWalletError(error)) console.error("[admin] adjustment failed:", error instanceof Error ? error.message : error);
    target = `${FAILED}${errorCode(error)}`;
  }
  revalidatePath("/admin/payments");
  redirect(target);
}

/** A failed card refund was dealt with (refunded again, or paid another way): take it out of the queue. */
export async function handleFailedRefundAction(formData: FormData) {
  const admin = await requireAdmin();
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

/** Approve or decline a clean-result credit that is above the review threshold. */
export async function decideCleanCreditAction(formData: FormData) {
  const admin = await requireAdmin();
  const refundId = text(formData, "refundId", 64);
  const decision = text(formData, "decision", 20);
  const note = text(formData, "note", 500);
  if (!refundId || (decision !== "approve" && decision !== "decline")) redirect(`${FAILED}not-found`);
  if (decision === "decline" && note.length < 3) redirect(`${FAILED}note`);

  let target = decision === "approve" ? `${DONE}credit-approved` : `${DONE}credit-declined`;
  try {
    await decideCleanCredit({ refundId, approve: decision === "approve", actor: admin.actor, actorUserId: admin.userId, note: note || undefined });
  } catch (error) {
    if (!isWalletError(error)) console.error("[admin] clean credit decision failed:", error instanceof Error ? error.message : error);
    target = `${FAILED}${errorCode(error)}`;
  }
  revalidatePath("/admin/payments");
  redirect(target);
}
