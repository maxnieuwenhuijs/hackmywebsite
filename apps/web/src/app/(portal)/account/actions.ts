"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { cancelDeletion, requestDeletion } from "@/lib/account-deletion";
import { requireWriter } from "@/lib/authz";
import { customerActor } from "@/lib/audit";
import { cancelEmailChange, requestEmailChange, type RequestRefusal } from "@/lib/email-change";

// The customer's own account. Asking for a new sign-in address from the signed-in account (S3b): the
// session proves the current mailbox, a link mailed to the new address proves that one, and staff
// complete the change (src/lib/email-change.ts). The answer never says whether another account has
// the new address: the owner of that mailbox reads it at the link.
//
// Deleting the account (S3a, src/lib/account-deletion.ts): the deletion is scheduled 7 days ahead and
// can be cancelled here, signed in, until then.

const REFUSALS: Record<RequestRefusal, string> = {
  invalid: "email-invalid",
  same: "email-same",
  "staff-account": "email-staff-account",
  limit: "email-limit",
  "no-address": "email-no-address",
  undeliverable: "email-undeliverable",
  closing: "email-closing",
  // Only staff are told these at once; a customer request goes ahead and is refused at the link.
  taken: "email-invalid",
  "staff-address": "email-invalid",
};

export async function askEmailChangeAction(formData: FormData) {
  const user = await requireWriter();
  const result = await requestEmailChange({ userId: user.id, newEmail: formData.get("newEmail"), source: "customer", actor: customerActor(user.email) });
  revalidatePath("/account");
  redirect(result.ok ? "/account?ok=email-requested" : `/account?error=${REFUSALS[result.reason]}`);
}

export async function withdrawEmailChangeAction() {
  const user = await requireWriter();
  const result = await cancelEmailChange({ userId: user.id, actor: customerActor(user.email), by: "customer" });
  revalidatePath("/account");
  redirect(result.ok ? "/account?ok=email-cancelled" : "/account?error=email-none");
}

/** "Delete account": scheduled 7 days ahead, with a mail to the account address. Pressing twice is one request. */
export async function askDeletionAction(formData: FormData) {
  const user = await requireWriter();
  if (formData.get("confirm") !== "on") redirect("/account?error=delete-confirm");
  const result = await requestDeletion({ userId: user.id, source: "customer", actor: customerActor(user.email) });
  revalidatePath("/account");
  if (result.ok || result.reason === "already") redirect("/account?ok=delete-requested");
  redirect(`/account?error=${result.reason === "staff-account" ? "delete-staff-account" : "delete-failed"}`);
}

/** Cancel the scheduled deletion, signed in, before its date. */
export async function withdrawDeletionAction() {
  const user = await requireWriter();
  const result = await cancelDeletion({ userId: user.id, actor: customerActor(user.email), by: "customer" });
  revalidatePath("/account");
  redirect(result.ok ? "/account?ok=delete-cancelled" : "/account?error=delete-none");
}
