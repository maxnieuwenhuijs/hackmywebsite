"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/authz";
import { customerActor } from "@/lib/audit";
import { cancelEmailChange, requestEmailChange, type RequestRefusal } from "@/lib/email-change";

// The customer's own account (S3b). Asking for a new sign-in address from the signed-in account: the
// session proves the current mailbox, a link mailed to the new address proves that one, and staff
// complete the change (src/lib/email-change.ts). The answer never says whether another account has
// the new address: the owner of that mailbox reads it at the link.

const REFUSALS: Record<RequestRefusal, string> = {
  invalid: "email-invalid",
  same: "email-same",
  "staff-account": "email-staff-account",
  limit: "email-limit",
  "no-address": "email-no-address",
  undeliverable: "email-undeliverable",
  // Only staff are told these at once; a customer request goes ahead and is refused at the link.
  taken: "email-invalid",
  "staff-address": "email-invalid",
};

export async function askEmailChangeAction(formData: FormData) {
  const user = await requireUser();
  const result = await requestEmailChange({ userId: user.id, newEmail: formData.get("newEmail"), source: "customer", actor: customerActor(user.email) });
  revalidatePath("/account");
  redirect(result.ok ? "/account?ok=email-requested" : `/account?error=${REFUSALS[result.reason]}`);
}

export async function withdrawEmailChangeAction() {
  const user = await requireUser();
  const result = await cancelEmailChange({ userId: user.id, actor: customerActor(user.email), by: "customer" });
  revalidatePath("/account");
  redirect(result.ok ? "/account?ok=email-cancelled" : "/account?error=email-none");
}
