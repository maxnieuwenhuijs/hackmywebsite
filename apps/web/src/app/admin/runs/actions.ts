"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin, requireStaffAction } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { releaseReview } from "@/lib/deep-review";
import { killRuns, placeHold, resolveHold, stopRun } from "@/lib/run-lifecycle";

// Staff controls on a run. Each action starts with requireAdmin() and the Ops role (S3d),
// and each one leaves its audit rows through the lifecycle function it calls (run.stop,
// run.kill, run.hold.place, run.hold.release, run.hold.reject), with the admin as actor.

function text(formData: FormData, name: string, max = 500): string {
  return String(formData.get(name) || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function back(runId: string, code: string): never {
  revalidatePath("/admin/runs");
  revalidatePath(`/admin/runs/${runId}`);
  redirect(`/admin/runs/${runId}?done=${code}`);
}

/** Cancel a run as staff. The work done is charged, like a cancel by the customer. */
export async function stopRunAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "run.cancel");
  const runId = text(formData, "runId", 64);
  if (!runId) redirect("/admin/runs");
  const reason = text(formData, "reason");
  if (!reason) back(runId, "reason");
  const result = await stopRun(runId, { kind: "cancel", reason, actor: admin.actor });
  back(runId, result.outcome);
}

/** The kill switch for one run (contract D18). */
export async function killRunAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "run.kill");
  const runId = text(formData, "runId", 64);
  if (!runId) redirect("/admin/runs");
  const reason = text(formData, "reason");
  if (!reason) back(runId, "reason");
  const result = await killRuns({
    runId,
    reason,
    actor: admin.actor,
    ticketId: text(formData, "ticketId", 100) || undefined,
    waiveCharge: formData.get("waiveCharge") === "on",
  });
  back(runId, result.stopped.length > 0 ? "killed" : "not-active");
}

/** The kill switch for an egress address: every run that leaves from it is stopped. */
export async function killByIpAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "run.kill_address");
  const runId = text(formData, "runId", 64);
  const egressIp = text(formData, "egressIp", 64);
  if (!runId) redirect("/admin/runs");
  const reason = text(formData, "reason");
  if (!reason || !egressIp) back(runId, "reason");
  const result = await killRuns({
    egressIp,
    reason,
    actor: admin.actor,
    ticketId: text(formData, "ticketId", 100) || undefined,
    waiveCharge: formData.get("waiveCharge") === "on",
  });
  back(runId, result.stopped.length > 0 ? `killed-${result.stopped.length}` : "not-active");
}

/** Place a hold on this run, on its customer or on its host (contract D19). */
export async function placeHoldAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "hold.place");
  const runId = text(formData, "runId", 64);
  if (!runId) redirect("/admin/runs");
  const reason = text(formData, "reason", 190);
  if (!reason) back(runId, "reason");
  const run = await prisma.run.findUnique({ where: { id: runId }, select: { id: true, userId: true, host: true } });
  if (!run) redirect("/admin/runs");
  const scope = text(formData, "scope", 20);
  await placeHold({
    ...(scope === "customer" ? { userId: run.userId } : scope === "host" ? { host: run.host } : { runId: run.id }),
    reason,
    note: text(formData, "note", 2000) || undefined,
    ticketId: text(formData, "ticketId", 100) || undefined,
    actor: admin.actor,
  });
  back(runId, "held");
}

/**
 * Decide a hold: release puts the runs back in line, reject cancels them at no charge.
 * Like on the Holds page of the abuse desk, both need a written reason of at least ten
 * characters and a tick. The reason is kept with the hold and in its audit row.
 */
export async function resolveHoldAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "hold.resolve");
  const runId = text(formData, "runId", 64);
  const flagId = text(formData, "flagId", 64);
  if (!runId) redirect("/admin/runs");
  const decision = text(formData, "decision", 20) === "reject" ? "reject" : "release";
  const flag = flagId ? await prisma.abuseFlag.findUnique({ where: { id: flagId }, select: { id: true, status: true } }) : null;
  if (!flag) back(runId, "hold-missing");
  if (flag.status !== "open") back(runId, "hold-decided");
  if (formData.get("confirm") !== "on") back(runId, "confirm");
  const reason = text(formData, "reason", 1000);
  if (reason.length < 10) back(runId, "hold-reason");
  await resolveHold({ flagId: flag.id, decision, actor: admin.actor, note: reason });
  back(runId, decision === "reject" ? "rejected" : "released");
}

/**
 * Release the report of a Deep test after its expert review (src/lib/deep-review.ts). Needs a note on what was
 * checked (kept for staff and in the audit row run.review.release, never shown to the customer) and a tick that
 * every finding was reviewed. Nobody releases the review of a test on their own account.
 */
export async function releaseReviewAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "run.review");
  const runId = text(formData, "runId", 64);
  if (!runId) redirect("/admin/runs");
  if (formData.get("confirm") !== "on") back(runId, "review-confirm");
  const note = String(formData.get("note") || "").trim().slice(0, 2000);
  if (note.length < 10) back(runId, "review-note");
  const result = await releaseReview({ runId, actor: admin.actor, staffUserId: admin.userId, note });
  back(runId, result.status === "released" ? "review-released" : `review-${result.status}`);
}
