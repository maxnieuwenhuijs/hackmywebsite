"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireAdmin, requireStaffAction } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { requestMeta } from "@/lib/request-meta";
import { liftMailboxPause, recheckOwnership, revokeDomain, switchMailboxByStaff } from "@/lib/verification";
import { approveManualRequest, rejectManualRequest } from "@/lib/verification-manual";

// Staff actions on ownership proofs. Each one starts with requireAdmin() and the Ops role
// (S3d), and leaves an audit row (D24). The library functions write the row for approve, reject, revoke and the
// mailbox switch and lift inside the same transaction as the change; the re-check is
// audited here.

function back(params: Record<string, string | undefined>): never {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  const text = query.toString();
  redirect(text ? `/admin/verifications?${text}` : "/admin/verifications");
}

/** Approve a signed authorization after the signer was confirmed through a separate channel (D6). */
export async function approveRequestAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "domain.approve");
  const requestId = String(formData.get("requestId") || "");
  const result = await approveManualRequest({
    requestId,
    reviewer: admin,
    channel: String(formData.get("channel") || ""),
    note: String(formData.get("note") || ""),
    meta: await requestMeta(),
  });
  if (!result.ok) back({ request: requestId, error: result.error });
  revalidatePath("/admin/verifications");
  revalidatePath("/domains");
  back({ domain: result.domainId, done: "approved" });
}

export async function rejectRequestAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "domain.reject");
  const requestId = String(formData.get("requestId") || "");
  const result = await rejectManualRequest({
    requestId,
    reviewer: admin,
    channel: String(formData.get("channel") || ""),
    note: String(formData.get("note") || ""),
    meta: await requestMeta(),
  });
  if (!result.ok) back({ request: requestId, error: result.error });
  revalidatePath("/admin/verifications");
  revalidatePath("/domains");
  back({ domain: result.domainId, done: "rejected" });
}

/** Withdraw a verification. The proof stays on record as revoked. */
export async function revokeDomainAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "domain.revoke");
  const domainId = String(formData.get("domainId") || "");
  const result = await revokeDomain({ domainId, actor: admin.actor, reason: String(formData.get("reason") || ""), meta: await requestMeta() });
  if (!result.ok) back({ domain: domainId, error: result.error });
  revalidatePath("/admin/verifications");
  revalidatePath("/domains");
  back({ domain: domainId, done: "revoked" });
}

/**
 * Switch mailbox codes for the host of this domain off, or on again, for every account (S4). A
 * reason is required and kept in the audit trail. A switch-off by staff can only be undone by staff.
 */
export async function mailboxSwitchAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "domain.mailbox.switch");
  const domainId = String(formData.get("domainId") || "");
  const domain = await prisma.domain.findUnique({ where: { id: domainId }, select: { id: true, hostname: true } });
  if (!domain) back({ error: "missing" });
  const on = formData.get("switch") === "on";
  const result = await switchMailboxByStaff({ domain, staff: admin, on, reason: formData.get("mailboxReason"), meta: await requestMeta() });
  if (!result.ok) back({ domain: domain.id, error: result.error });
  revalidatePath("/admin/verifications");
  revalidatePath("/domains");
  back({ domain: domain.id, done: on ? "mailbox-on" : "mailbox-off" });
}

/** End a pause of mailbox codes for the host of this domain before its time, with a reason (S4). */
export async function mailboxLiftAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "domain.mailbox.lift");
  const domainId = String(formData.get("domainId") || "");
  const domain = await prisma.domain.findUnique({ where: { id: domainId }, select: { id: true, hostname: true } });
  if (!domain) back({ error: "missing" });
  const result = await liftMailboxPause({ domain, staff: admin, reason: formData.get("mailboxReason"), meta: await requestMeta() });
  if (!result.ok) back({ domain: domain.id, error: result.error });
  revalidatePath("/admin/verifications");
  revalidatePath("/domains");
  back({ domain: domain.id, done: "mailbox-lifted" });
}

/** Look for the proof on the internet right now, exactly as a run start does, and record what was found. */
export async function recheckDomainAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "domain.recheck");
  const domainId = String(formData.get("domainId") || "");
  const domain = await prisma.domain.findUnique({ where: { id: domainId }, select: { id: true, hostname: true, userId: true } });
  if (!domain) back({ error: "missing" });
  const result = await recheckOwnership(domain.id);
  await audit({
    actor: admin.actor,
    action: "domain.recheck",
    target: `domain:${domain.id}`,
    userId: domain.userId,
    meta: { hostname: domain.hostname, result },
  });
  revalidatePath("/admin/verifications");
  back({ domain: domain.id, done: "rechecked" });
}
