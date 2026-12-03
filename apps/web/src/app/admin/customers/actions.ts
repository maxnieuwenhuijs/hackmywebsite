"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  cancelDeletion,
  decideDeletion,
  requestDeletion,
  verifyDeletion,
  type DecideRefusal,
  type RequestRefusal as DeletionRefusal,
  type VerifyRefusal,
} from "@/lib/account-deletion";
import { requireAdmin, requireStaffAction } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { applyEmailChange, cancelEmailChange, requestEmailChange, type ApplyRefusal, type RequestRefusal } from "@/lib/email-change";
import { reissueDeliveryAsStaff } from "@/lib/report-bundle";
import { resetStaffSecondFactor } from "@/lib/staff-2fa";

// Support actions on a customer's account. Staff with the Ops role or higher can have a new
// delivery code sent to the owner of a sealed report (contract D27). The code and the link go
// to the account address only: this action never sees them and never returns them.
//
// On a staff account, another member of staff with the Admin role can reset the second factor
// (S3c, S3d): never one's own.
//
// The sign-in address of a customer (S3b, src/lib/email-change.ts): staff with the Ops role log a
// request for the customer (both mailboxes then confirm by link), apply a request whose two
// mailboxes are proven, or cancel one. Support reads the requests and changes nothing.
//
// The deletion of a customer account (S3a, src/lib/account-deletion.ts): staff with the Ops role log
// a request for the customer, record their checks after the export, record the decision about unused
// credit (a refund above €100 waits for a second admin) and cancel. Only the Admin role overrides the
// refund rule. The accounts job completes a deletion after its 7 days.

const MAIL_LEFT = ["sent", "pending"];
const MAIL_STUCK = ["suppressed", "failed", "no-address"];

export async function reissueDeliveryAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "delivery.reissue");
  const runId = String(formData.get("runId") ?? "").trim();
  const run = runId ? await prisma.run.findUnique({ where: { id: runId }, select: { id: true, userId: true, bundle: { select: { id: true } } } }) : null;
  if (!run) redirect("/admin/customers?error=run");

  // The way back comes from the run itself, not from the form.
  const path = `/admin/customers/${run.userId}`;
  if (formData.get("confirm") !== "on") redirect(`${path}?error=confirm&run=${run.id}#runs`);
  if (!run.bundle) redirect(`${path}?error=reissue-missing&run=${run.id}#runs`);
  // A Deep report waiting for its expert review gets no code from here either (src/lib/deep-review.ts).
  if (await prisma.runReview.findFirst({ where: { runId: run.id, status: "waiting" }, select: { id: true } })) {
    redirect(`${path}?error=reissue-review&run=${run.id}#runs`);
  }

  const started = Date.now();
  // Writes the audit row delivery.reissue.staff itself, in this request.
  const result = await reissueDeliveryAsStaff({ runId: run.id, actor: admin.actor });
  if (result.status !== "ok") redirect(`${path}?error=reissue-missing&run=${run.id}#runs`);

  // What became of the mail is in that audit row.
  const row = await prisma.auditLog.findFirst({
    where: { action: "delivery.reissue.staff", target: `run:${run.id}`, actor: admin.actor, createdAt: { gte: new Date(started - 5_000) } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { meta: true },
  });
  const meta = row?.meta && typeof row.meta === "object" && !Array.isArray(row.meta) ? (row.meta as Record<string, unknown>) : {};
  const mail = typeof meta.mail === "string" ? meta.mail : "";

  revalidatePath(path);
  // The new code exists either way. A mail that did not leave is said as a problem, not as a success.
  if (MAIL_STUCK.includes(mail)) redirect(`${path}?error=reissue-${mail}&run=${run.id}#runs`);
  redirect(`${path}?ok=reissue-${MAIL_LEFT.includes(mail) ? mail : "unknown"}&run=${run.id}#runs`);
}

/**
 * Reset the second factor of another staff account: for a lost phone, after checking with the
 * person by another channel. Removes the key and the recovery codes, ends every session of the
 * account and writes staff.2fa.reset with the reason. Its next sign-in sets up a new one.
 */
export async function resetSecondFactorAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "staff.2fa.reset");
  const userId = String(formData.get("userId") ?? "").trim();
  const target = userId ? await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true } }) : null;
  if (!target) redirect("/admin/customers");

  const path = `/admin/customers/${target.id}`;
  // Switching off one's own second factor takes a second admin.
  const own = admin.userId === target.id || (target.email || "").toLowerCase() === admin.email.toLowerCase();
  if (own) redirect(`${path}?error=2fa-self#second-factor`);
  const reason = String(formData.get("reason") ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
  if (reason.length < 10) redirect(`${path}?error=2fa-reason#second-factor`);
  if (formData.get("confirm") !== "on") redirect(`${path}?error=2fa-confirm#second-factor`);

  const result = await resetStaffSecondFactor({ userId: target.id, actor: admin.actor, reason });
  revalidatePath(path);
  redirect(`${path}?${result.reset ? "ok=2fa-reset" : "error=2fa-none"}#second-factor`);
}

// ------------------------------------------------------------------ the sign-in address (S3b)

const ADDRESS = "#sign-in-address";

const REQUEST_REFUSALS: Record<RequestRefusal, string> = {
  invalid: "email-invalid",
  same: "email-same",
  "staff-address": "email-staff",
  "staff-account": "email-staff-account",
  taken: "email-taken",
  limit: "email-limit",
  "no-address": "email-no-address",
  undeliverable: "email-undeliverable",
  closing: "email-closing",
};

const APPLY_REFUSALS: Record<ApplyRefusal, string> = {
  "not-found": "email-not-ready",
  "not-ready": "email-not-ready",
  lapsed: "email-lapsed",
  "own-account": "email-own",
  changed: "email-changed-meanwhile",
  taken: "email-taken",
  "staff-address": "email-staff",
  stripe: "email-stripe",
  closing: "email-closing",
};

/** The account a form names, with the way back to its page. */
async function addressTarget(formData: FormData) {
  const userId = String(formData.get("userId") ?? "").trim();
  const user = userId ? await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true } }) : null;
  if (!user) redirect("/admin/customers");
  return { user, path: `/admin/customers/${user.id}` };
}

/**
 * Log a change of the sign-in address for a customer who asked support, with a note why. A link goes to the
 * current address and one to the new address; nothing changes until both are confirmed and the change is
 * applied. An address that belongs to another account or to a staff list is refused at once.
 */
export async function logEmailChangeAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "account.email.request");
  const { user, path } = await addressTarget(formData);
  if (admin.userId === user.id || (user.email || "").toLowerCase() === admin.email.toLowerCase()) redirect(`${path}?error=email-own${ADDRESS}`);
  const reason = String(formData.get("reason") ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
  if (reason.length < 10) redirect(`${path}?error=email-reason${ADDRESS}`);
  if (formData.get("confirm") !== "on") redirect(`${path}?error=email-confirm${ADDRESS}`);

  const result = await requestEmailChange({ userId: user.id, newEmail: formData.get("newEmail"), source: "staff", actor: admin.actor, note: reason });
  revalidatePath(path);
  redirect(`${path}?${result.ok ? "ok=email-logged" : `error=${REQUEST_REFUSALS[result.reason]}`}${ADDRESS}`);
}

/**
 * Apply a request whose two mailboxes are proven: the account's address and its Stripe Customer change
 * together, every session of the account ends, and both addresses are told (src/lib/email-change.ts).
 */
export async function applyEmailChangeAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "account.email.apply");
  const requestId = String(formData.get("requestId") ?? "").trim();
  const request = requestId ? await prisma.emailChangeRequest.findUnique({ where: { id: requestId }, select: { id: true, userId: true } }) : null;
  if (!request) redirect("/admin/customers");
  const path = `/admin/customers/${request.userId}`;
  if (formData.get("confirm") !== "on") redirect(`${path}?error=email-confirm${ADDRESS}`);

  const result = await applyEmailChange({ requestId: request.id, staff: admin });
  revalidatePath(path);
  redirect(`${path}?${result.ok ? "ok=email-changed" : `error=${APPLY_REFUSALS[result.reason]}`}${ADDRESS}`);
}

/** Cancel an open request, with a reason for the audit log. Its links stop working. */
export async function cancelEmailChangeAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "account.email.cancel");
  const requestId = String(formData.get("requestId") ?? "").trim();
  const request = requestId ? await prisma.emailChangeRequest.findUnique({ where: { id: requestId }, select: { id: true, userId: true } }) : null;
  if (!request) redirect("/admin/customers");
  const path = `/admin/customers/${request.userId}`;
  const reason = String(formData.get("reason") ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
  if (reason.length < 10) redirect(`${path}?error=email-reason${ADDRESS}`);
  if (formData.get("confirm") !== "on") redirect(`${path}?error=email-confirm${ADDRESS}`);

  const result = await cancelEmailChange({ userId: request.userId, requestId: request.id, actor: admin.actor, by: "staff", reason });
  revalidatePath(path);
  redirect(`${path}?${result.ok ? "ok=email-cancelled" : "error=email-not-open"}${ADDRESS}`);
}

// ------------------------------------------------------------------ the deletion of an account (S3a)

const DELETION = "#deletion";

const DELETION_REQUEST_REFUSALS: Record<DeletionRefusal, string> = {
  "not-found": "deletion-state",
  deleted: "deletion-deleted",
  "no-address": "deletion-no-address",
  "staff-account": "deletion-staff-account",
  already: "deletion-already",
};

const VERIFY_REFUSALS: Record<VerifyRefusal, string> = {
  "not-found": "deletion-state",
  own: "deletion-own",
  mailbox: "deletion-mailbox",
  export: "deletion-export",
  "open-runs": "deletion-open-runs",
};

const DECIDE_REFUSALS: Record<DecideRefusal, string> = {
  "not-found": "deletion-state",
  own: "deletion-own",
  "not-verified": "deletion-not-verified",
  "approval-pending": "deletion-approval-pending",
  decision: "deletion-decision",
  reason: "deletion-reason",
};

const DECISION_OUTCOMES = { refunded: "ok=deletion-refunded", approval: "ok=deletion-approval", forfeit: "ok=deletion-decided", "refund-failed": "error=deletion-refund-failed" } as const;

/** The deletion a form names, with the way back to its customer page. */
async function deletionTarget(formData: FormData) {
  const deletionId = String(formData.get("deletionId") ?? "").trim();
  const deletion = deletionId ? await prisma.accountDeletion.findUnique({ where: { id: deletionId }, select: { id: true, userId: true } }) : null;
  if (!deletion) redirect("/admin/customers");
  return { deletion, path: `/admin/customers/${deletion.userId}` };
}

/**
 * Log a deletion request for a customer who asked support, with a note why. The deletion is scheduled 7 days
 * ahead and the account address is told, with the date and how to cancel by signing in.
 */
export async function logDeletionAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "account.delete.request");
  const { user, path } = await addressTarget(formData);
  if (admin.userId === user.id || (user.email || "").toLowerCase() === admin.email.toLowerCase()) redirect(`${path}?error=deletion-own${DELETION}`);
  const reason = String(formData.get("reason") ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
  if (reason.length < 10) redirect(`${path}?error=deletion-reason${DELETION}`);
  if (formData.get("confirm") !== "on") redirect(`${path}?error=deletion-confirm${DELETION}`);

  const result = await requestDeletion({ userId: user.id, source: "staff", actor: admin.actor, note: reason });
  revalidatePath(path);
  redirect(`${path}?${result.ok ? "ok=deletion-logged" : `error=${DELETION_REQUEST_REFUSALS[result.reason]}`}${DELETION}`);
}

/** Record the checks before a deletion: how mailbox control was verified, open runs, abuse cases, invoices. After the export only. */
export async function verifyDeletionAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "account.delete.verify");
  const { deletion, path } = await deletionTarget(formData);
  if (formData.get("confirm") !== "on") redirect(`${path}?error=deletion-confirm${DELETION}`);

  const result = await verifyDeletion({ deletionId: deletion.id, staff: admin, mailbox: formData.get("mailbox"), note: String(formData.get("note") ?? "") });
  revalidatePath(path);
  redirect(`${path}?${result.ok ? "ok=deletion-verified" : `error=${VERIFY_REFUSALS[result.reason]}`}${DELETION}`);
}

/**
 * Record the decision about unused credit: by the rule, or, for the Admin role only, an override with a reason.
 * A refund up to €100 goes back to the card at once; above €100 it waits for a second admin.
 */
export async function decideDeletionAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "account.delete.decide");
  const overriding = formData.get("override") === "on";
  // The owner overrides the rule: the Admin role.
  if (overriding) await requireStaffAction(admin, "account.delete.override");
  const { deletion, path } = await deletionTarget(formData);
  if (formData.get("confirm") !== "on") redirect(`${path}?error=deletion-confirm${DELETION}`);

  const result = await decideDeletion({
    deletionId: deletion.id,
    staff: admin,
    override: overriding ? { decision: formData.get("decision"), reason: formData.get("reason") } : null,
  });
  revalidatePath(path);
  redirect(`${path}?${result.ok ? DECISION_OUTCOMES[result.outcome] : `error=${DECIDE_REFUSALS[result.reason]}`}${DELETION}`);
}

/** Cancel a deletion, with a reason for the audit log. The account is active again. */
export async function cancelDeletionAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "account.delete.cancel");
  const { deletion, path } = await deletionTarget(formData);
  const reason = String(formData.get("reason") ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
  if (reason.length < 10) redirect(`${path}?error=deletion-reason${DELETION}`);
  if (formData.get("confirm") !== "on") redirect(`${path}?error=deletion-confirm${DELETION}`);

  const result = await cancelDeletion({ userId: deletion.userId, actor: admin.actor, by: "staff", reason });
  revalidatePath(path);
  redirect(`${path}?${result.ok ? "ok=deletion-cancelled" : "error=deletion-state"}${DELETION}`);
}
