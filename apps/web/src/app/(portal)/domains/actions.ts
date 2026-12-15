"use server";

import { revalidatePath } from "next/cache";
import { RedirectType, redirect } from "next/navigation";
import { requireWriter } from "@/lib/authz";
import { checkRateLimit } from "@/lib/rate-limit";
import { requestMeta } from "@/lib/request-meta";
import { addDomain, confirmEmailCode, devVerify, findOwnDomain, removeDomain, sendEmailCode, switchMailboxByOwner, verifyPublished } from "@/lib/verification";

// Server actions of /domains. Every action answers with a redirect back to the page, which shows one
// screen at a time (page.tsx). The URL carries only the domain id, the chosen method, a step and a
// message key: never a code, a token or an address (D2).

const TABS = new Set(["dns", "file", "meta", "email", "manual"]);
const TEN_MINUTES = 10 * 60 * 1000;

function back(domainId: string | null, params: { method?: string; error?: string; notice?: string; remove?: "confirm" } = {}): never {
  const query = new URLSearchParams();
  if (domainId) query.set("domain", domainId);
  if (params.method && TABS.has(params.method)) query.set("method", params.method);
  if (params.remove) query.set("remove", params.remove);
  if (params.error) query.set("error", params.error);
  if (params.notice) query.set("notice", params.notice);
  const text = query.toString();
  // A refusal leads back to the screen it came from: it takes that screen's place in the history, so one press
  // on the browser's back button leads to the step before.
  redirect(text ? `/domains?${text}` : "/domains", params.error ? RedirectType.replace : RedirectType.push);
}

/** A domain of this account that is still in it. A removed domain takes no more actions (D18). */
async function ownDomain(userId: string, formData: FormData) {
  return findOwnDomain(userId, String(formData.get("domainId") || ""));
}

export async function addDomainAction(formData: FormData) {
  const user = await requireWriter();
  if (!checkRateLimit({ key: `domain-add:${user.id}`, limit: 20, windowMs: TEN_MINUTES }).allowed) back(null, { error: "rate" });
  const result = await addDomain({ user, hostname: formData.get("hostname"), meta: await requestMeta() });
  if (!result.ok) back(null, { error: result.error });
  revalidatePath("/domains");
  back(result.domain.id, { notice: result.created ? "added" : "exists" });
}

/** "Check now" for DNS, file and meta, and the code form of the role-mailbox method. */
export async function verifyDomainAction(formData: FormData) {
  const user = await requireWriter();
  const domain = await ownDomain(user.id, formData);
  if (!domain) back(null, { error: "domain" });
  const method = String(formData.get("method") || "");
  if (!checkRateLimit({ key: `domain-verify:${user.id}`, limit: 30, windowMs: TEN_MINUTES }).allowed) back(domain.id, { method, error: "rate" });
  const meta = await requestMeta();

  // Assessments that were parked for this domain and went back into the queue with this proof.
  let resumed = 0;
  if (method === "dns" || method === "file" || method === "meta") {
    const result = await verifyPublished({ domain, user, method, meta });
    if (!result.ok) back(domain.id, { method, error: result.error });
    resumed = result.resumed;
  } else if (method === "email") {
    const result = await confirmEmailCode({ domain, user, code: formData.get("code"), meta });
    if (!result.ok) back(domain.id, { method, error: result.error });
    resumed = result.resumed;
  } else if (method === "dev") {
    const result = await devVerify({ domain, user, meta });
    if (!result.ok) back(domain.id, { error: "method" });
    resumed = result.resumed;
  } else {
    back(domain.id, { error: "method" });
  }

  revalidatePath("/domains");
  revalidatePath("/assessments");
  revalidatePath("/assessments/new");
  back(domain.id, { notice: resumed > 0 ? "verified-resumed" : "verified" });
}

/** Mail a code to one role mailbox of the domain. The code itself never comes back to the browser. */
export async function sendEmailCodeAction(formData: FormData) {
  const user = await requireWriter();
  const domain = await ownDomain(user.id, formData);
  if (!domain) back(null, { error: "domain" });
  if (!checkRateLimit({ key: `email-code:${user.id}`, limit: 10, windowMs: TEN_MINUTES }).allowed) back(domain.id, { method: "email", error: "rate" });
  const result = await sendEmailCode({ domain, user, email: formData.get("email"), meta: await requestMeta() });
  if (!result.ok) back(domain.id, { method: "email", error: result.error });
  revalidatePath("/domains");
  back(domain.id, { method: "email", notice: result.delivery === "sent" ? "sent" : "queued" });
}

/**
 * Switch mailbox codes for the domain off, or on again (S4). Only for an account whose own row for
 * the host is verified: everybody else gets "mailbox-owner", and a switch-off by staff stays until
 * staff switch it on. Off holds for every account that holds the host.
 */
export async function switchMailboxAction(formData: FormData) {
  const user = await requireWriter();
  const domain = await ownDomain(user.id, formData);
  if (!domain) back(null, { error: "domain" });
  if (!checkRateLimit({ key: `mailbox-switch:${user.id}`, limit: 20, windowMs: TEN_MINUTES }).allowed) back(domain.id, { method: "email", error: "rate" });
  const on = formData.get("switch") === "on";
  const result = await switchMailboxByOwner({ domain, user, on, meta: await requestMeta() });
  if (!result.ok) back(domain.id, { method: "email", error: result.error });
  revalidatePath("/domains");
  back(domain.id, { method: "email", notice: on ? "switched-on" : "switched-off" });
}

/**
 * Take a domain out of the account (D18). The panel asks first: this form exists only on its
 * confirmation step, and a post without the confirm field lands on that step and removes nothing.
 * Refused while an assessment for the domain is open. Proofs and authorization records are kept.
 */
export async function removeDomainAction(formData: FormData) {
  const user = await requireWriter();
  const domain = await ownDomain(user.id, formData);
  if (!domain) back(null, { error: "domain" });
  if (formData.get("confirm") !== "remove") back(domain.id, { remove: "confirm" });
  if (!checkRateLimit({ key: `domain-remove:${user.id}`, limit: 20, windowMs: TEN_MINUTES }).allowed) back(domain.id, { error: "rate" });
  const result = await removeDomain({ domain, user, meta: await requestMeta() });
  if (!result.ok) back(result.error === "in-use" ? domain.id : null, { error: result.error });
  revalidatePath("/domains");
  revalidatePath("/assessments/new");
  revalidatePath("/dashboard");
  back(null, { notice: "removed" });
}
