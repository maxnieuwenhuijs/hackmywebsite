"use server";

import { redirect } from "next/navigation";
import { confirmEmailChange } from "@/lib/email-change";
import { checkRateLimit } from "@/lib/rate-limit";
import { requestMeta } from "@/lib/request-meta";

// The button on the page of a confirmation link (S3b). The token comes from the form; the page it
// lands on next carries no token, only the outcome.
export async function confirmAddressAction(formData: FormData) {
  const { ip } = await requestMeta();
  if (!checkRateLimit({ key: `confirm-address:${ip || "unknown"}`, limit: 30, windowMs: 10 * 60 * 1000 }).allowed) redirect("/confirm-address?error=rate");
  const result = await confirmEmailChange(formData.get("token"));
  if (!result.ok) redirect(`/confirm-address?error=${result.reason}`);
  redirect(`/confirm-address?done=${result.ready ? "ready" : result.side}`);
}
