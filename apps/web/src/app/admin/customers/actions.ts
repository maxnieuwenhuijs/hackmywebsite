"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin, requireStaffAction } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { reissueDeliveryAsStaff } from "@/lib/report-bundle";
import { resetStaffSecondFactor } from "@/lib/staff-2fa";

// Support actions on a customer's account. Staff with the Ops role or higher can have a new
// delivery code sent to the owner of a sealed report (contract D27). The code and the link go
// to the account address only: this action never sees them and never returns them.
//
// On a staff account, another member of staff with the Admin role can reset the second factor
// (S3c, S3d): never one's own.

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
