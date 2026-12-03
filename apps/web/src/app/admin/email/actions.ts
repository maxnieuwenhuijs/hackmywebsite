"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireAdmin, requireStaffAction } from "@/lib/authz";
import { maskAddress, normalizeAddress } from "@/lib/email-core";
import { queueEmail, removeSuppression, resetSignInLimit, retryOutboxRow, runEmailJobs } from "@/lib/email-sender";

// Operator actions on the mail queue. Each one checks the caller first, needs the Ops role
// (S3d) and leaves an audit row. Nothing here can show or change the content of a mail.

/** Run the whole mail job now: recover, expire, send what is due, clean up. */
export async function flushEmailAction() {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "email.flush");
  const result = await runEmailJobs();
  await audit({
    actor: admin.actor,
    action: "email.flush",
    userId: admin.userId,
    meta: { due: result.due, sent: result.sent, failed: result.failed, expired: result.expired, recovered: result.recovered },
  });
  revalidatePath("/admin/email");
  redirect("/admin/email?ok=flushed");
}

/** Try a mail again that did not leave. Refused when sending it now would be wrong. */
export async function retryEmailAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "email.retry");
  const id = String(formData.get("id") || "").slice(0, 64);
  const result = id ? await retryOutboxRow(id) : ({ status: "refused", reason: "missing" } as const);
  await audit({
    actor: admin.actor,
    action: "email.retry",
    target: id ? `email:${id}` : null,
    userId: admin.userId,
    meta: result.status === "refused" ? { outcome: "refused", reason: result.reason } : { outcome: result.status, retriedAs: result.id },
  });
  revalidatePath("/admin/email");
  if (result.status === "refused") redirect(`/admin/email?error=retry-${result.reason}`);
  redirect(`/admin/email?ok=retry-${result.status}`);
}

/** Take an address off the suppression list so it can get mail again. */
export async function removeSuppressionAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "email.suppression.remove");
  const address = normalizeAddress(formData.get("email"));
  const removed = address ? await removeSuppression(address) : false;
  await audit({
    actor: admin.actor,
    action: "email.suppression.remove",
    target: address ? `mailbox:${address}` : null,
    userId: admin.userId,
    meta: { removed },
  });
  revalidatePath("/admin/email");
  redirect(removed ? "/admin/email?ok=unsuppressed" : "/admin/email?error=unsuppress-missing");
}

/**
 * Q&A A9: somebody used up the sign-in mails of an address, and its owner gets no link.
 * With a reason and a tick, the mails that count toward the per-address limit stop
 * counting, so the owner can ask for a new link at once. Audited, also when nothing counted.
 */
export async function resetSignInLimitAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "email.sign_in_limit.reset");
  if (formData.get("confirm") !== "on") redirect("/admin/email?error=confirm");
  const reason = String(formData.get("reason") || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1000);
  if (reason.length < 10) redirect("/admin/email?error=reason");
  const address = normalizeAddress(formData.get("email"));
  if (!address) redirect("/admin/email?error=signin-address");
  const { cleared } = await resetSignInLimit(address);
  await audit({
    actor: admin.actor,
    action: "email.sign_in_limit.reset",
    target: `mailbox:${address}`,
    userId: admin.userId,
    meta: { reason, cleared },
  });
  revalidatePath("/admin/email");
  redirect(`/admin/email?ok=${cleared > 0 ? "signin-reset" : "signin-reset-none"}&n=${cleared}`);
}

/** Mail the operator's own address, to check the provider and the sending domain after a deploy. */
export async function sendTestMailAction() {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "email.test");
  const result = await queueEmail({
    kind: "test",
    to: admin.email,
    userId: admin.userId,
    subject: "Test mail from hackmywebsite.ai",
    title: "Mail delivery works",
    paragraphs: [
      "This test was sent from the operations console.",
      "If it reached your inbox and not the spam folder, the mail provider and the sending domain are set up correctly.",
    ],
    cta: { label: "Open the mail console", href: "/admin/email" },
  });
  await audit({
    actor: admin.actor,
    action: "email.test",
    target: `email:${result.id}`,
    userId: admin.userId,
    meta: { outcome: result.status, to: maskAddress(admin.email) },
  });
  revalidatePath("/admin/email");
  redirect(result.status === "sent" ? "/admin/email?ok=test-sent" : `/admin/email?error=test-${result.status}`);
}
