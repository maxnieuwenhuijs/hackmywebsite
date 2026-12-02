"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { reissueDeliveryAsStaff } from "@/lib/report-bundle";

// Support actions on a customer's account. Staff can have a new delivery code sent to
// the owner of a sealed report (contract D27). The code and the link go to the account
// address only: this action never sees them and never returns them.

const MAIL_LEFT = ["sent", "pending"];
const MAIL_STUCK = ["suppressed", "failed", "no-address"];

export async function reissueDeliveryAction(formData: FormData) {
  const admin = await requireAdmin();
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
