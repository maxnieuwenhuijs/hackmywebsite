"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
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
