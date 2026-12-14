"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { publicBaseUrl } from "@/lib/abuse-contact";
import { audit } from "@/lib/audit";
import { requireAdmin, requireStaffAction } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { appBaseUrl, queueEmail } from "@/lib/email-sender";
import { formatEur } from "@/lib/pricing";
import {
  REFERRAL_MAIL_KIND,
  linkCode,
  normalizeEmail,
  normalizeReferrerName,
  payoutPlan,
  referrerCode,
  referralLinkUrl,
} from "@/lib/referrals";

// Admin actions of the referral programme (docs/REFERRAL-PLAN.md, /admin/referrals).
//
// Every action starts with requireAdmin() and the role check (S3d), writes an audit row and
// revalidates the page. Labels on the page are English, like the rest of the referral admin.
//
// Mail to a referrer (link mail after a new referrer or link, resend, payout overview after a
// payout was marked paid) goes through queueEmail with kind "referral". A mail that cannot be
// queued or sent is logged and never fails the admin action: the change itself is already saved.

function text(formData: FormData, name: string, max = 200): string {
  return String(formData.get(name) || "").trim().slice(0, max);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Back to the referrals page with one line that says what happened. */
function back(params: Record<string, string>): never {
  revalidatePath("/admin/referrals");
  redirect(`/admin/referrals?${new URLSearchParams(params).toString()}`);
}

function baseUrl(): string {
  return appBaseUrl() || publicBaseUrl();
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "P2002";
}

// ---------------------------------------------------------------- mail

type ReferrerMail = { id: string; name: string; email: string; code: string };

/** The link mail: the referrer's active links, the fee rule in one paragraph. Failure is logged only. */
async function sendLinkMail(referrer: ReferrerMail, links: Array<{ code: string; label: string | null; active: boolean }>): Promise<void> {
  try {
    const base = baseUrl();
    const active = links.filter((link) => link.active);
    if (active.length === 0) return;
    const urls = active.map((link) => ({ label: link.label || referrer.code, url: referralLinkUrl(base, link.code) }));
    await queueEmail({
      kind: REFERRAL_MAIL_KIND,
      to: referrer.email,
      subject: "Your hackmywebsite.ai referral links",
      title: `Your referral links, ${referrer.name}`,
      paragraphs: [
        `Hello ${referrer.name},`,
        "Share your referral link. When a new customer creates an account through it and pays for a test, you earn 20% of the net amount we receive for that test. On a clean result the fee is 20% of the clean-result fee we keep. Failed, waived and free tests pay nothing.",
        "The fee is earned on the paid tests of that customer in the 12 months after their first paid test. Payouts are made manually from EUR 50.",
        ...urls.map((entry) => `${entry.label}: ${entry.url}`),
        "Reply to this e-mail if you have a question about the programme.",
      ],
      cta: { label: "Open your referral link", href: urls[0].url },
    });
  } catch (error) {
    console.warn(`[referral] link mail to ${referrer.email} failed: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

type PayoutMailFee = { runId: string; baseCents: number; feeCents: number; createdAt: Date };

/** The payout overview: amount, method, reference and the fee rows it pays. Failure is logged only. */
async function sendPayoutMail(
  referrer: ReferrerMail,
  payout: { amountCents: number; method: string; reference: string; paidAt: Date },
  fees: PayoutMailFee[],
): Promise<void> {
  try {
    const rows = fees.map((fee) => {
      const day = fee.createdAt.toISOString().slice(0, 10);
      return `${day} - run ${fee.runId}: base ${formatEur(fee.baseCents)}, fee ${formatEur(fee.feeCents)}`;
    });
    await queueEmail({
      kind: REFERRAL_MAIL_KIND,
      to: referrer.email,
      subject: `Your hackmywebsite.ai referral payout of ${formatEur(payout.amountCents)}`,
      title: "Your referral payout",
      paragraphs: [
        `Hello ${referrer.name},`,
        `We have paid your referral fees: ${formatEur(payout.amountCents)} by ${payout.method}, reference ${payout.reference}.`,
        "The fee rows in this payout:",
        ...rows,
        "The payment can take a few days to appear on your statement. Reply to this e-mail if anything is not right.",
      ],
    });
  } catch (error) {
    console.warn(`[referral] payout mail to ${referrer.email} failed: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

// ---------------------------------------------------------------- referrer and links

/** Create the referrer and its first link with fresh unique codes; null when the e-mail already exists. */
async function createReferrerWithLink(name: string, email: string, note: string | null) {
  if (await prisma.referrer.findUnique({ where: { email }, select: { id: true } })) return null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const code = referrerCode(name);
    const link = linkCode(name);
    try {
      return await prisma.$transaction(async (tx) => {
        const referrer = await tx.referrer.create({ data: { name, email, code, note } });
        const first = await tx.referralLink.create({ data: { referrerId: referrer.id, code: link, label: "default", active: true } });
        return { referrer, link: first };
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      if (await prisma.referrer.findUnique({ where: { email }, select: { id: true } })) return null;
    }
  }
  throw new Error("could not generate unique referral codes");
}

export async function addReferrerAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "referral.add");
  const name = normalizeReferrerName(formData.get("name"));
  const email = normalizeEmail(formData.get("email"));
  const note = text(formData, "note", 500);
  if (name.length < 2) back({ done: "name-invalid" });
  if (!EMAIL.test(email) || email.length > 190) back({ done: "email-invalid" });

  let created: Awaited<ReturnType<typeof createReferrerWithLink>>;
  try {
    created = await createReferrerWithLink(name, email, note || null);
  } catch (error) {
    console.warn(`[referral] could not add ${email}: ${error instanceof Error ? error.message : "unknown error"}`);
    back({ done: "referrer-failed" });
  }
  if (!created) back({ done: "email-taken" });
  const { referrer, link } = created;

  await audit({
    actor: admin.actor,
    action: "referral.add",
    target: `referrer:${referrer.id}`,
    meta: { email: referrer.email, code: referrer.code, linkCode: link.code },
  });
  await sendLinkMail(referrer, [{ code: link.code, label: link.label, active: link.active }]);
  revalidatePath("/admin/referrals");
  back({ done: "referrer-added", referrer: referrer.id });
}

export async function createLinkAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "referral.link");
  const referrerId = text(formData, "referrerId", 64);
  const label = text(formData, "label", 80);
  const referrer = referrerId
    ? await prisma.referrer.findUnique({ where: { id: referrerId }, select: { id: true, name: true, email: true, code: true } })
    : null;
  if (!referrer) back({ done: "missing" });

  let link: { id: string; code: string; label: string | null; active: boolean } | null = null;
  for (let attempt = 0; attempt < 6 && !link; attempt += 1) {
    try {
      link = await prisma.referralLink.create({
        data: { referrerId: referrer.id, code: linkCode(referrer.name), label: label || null, active: true },
        select: { id: true, code: true, label: true, active: true },
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }
  if (!link) back({ done: "link-failed", referrer: referrer.id });

  await audit({
    actor: admin.actor,
    action: "referral.link",
    target: `referrer:${referrer.id}`,
    meta: { linkId: link.id, code: link.code, label: link.label },
  });
  const links = await prisma.referralLink.findMany({ where: { referrerId: referrer.id }, orderBy: { createdAt: "asc" }, select: { code: true, label: true, active: true } });
  await sendLinkMail(referrer, links);
  revalidatePath("/admin/referrals");
  back({ done: "link-created", referrer: referrer.id });
}

export async function deactivateLinkAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "referral.link_off");
  const linkId = text(formData, "linkId", 64);
  const link = linkId ? await prisma.referralLink.findUnique({ where: { id: linkId }, select: { id: true, code: true, label: true, referrerId: true, active: true } }) : null;
  if (!link) back({ done: "missing" });
  if (link.active) {
    await prisma.referralLink.updateMany({ where: { id: link.id, active: true }, data: { active: false } });
    await audit({
      actor: admin.actor,
      action: "referral.link_off",
      target: `referrer:${link.referrerId}`,
      meta: { linkId: link.id, code: link.code, label: link.label },
    });
  }
  revalidatePath("/admin/referrals");
  back({ done: "link-off", referrer: link.referrerId });
}

export async function resendLinkMailAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "referral.mail");
  const referrerId = text(formData, "referrerId", 64);
  const referrer = referrerId
    ? await prisma.referrer.findUnique({ where: { id: referrerId }, select: { id: true, name: true, email: true, code: true } })
    : null;
  if (!referrer) back({ done: "missing" });
  const links = await prisma.referralLink.findMany({
    where: { referrerId: referrer.id },
    orderBy: { createdAt: "asc" },
    select: { code: true, label: true, active: true },
  });
  const active = links.filter((link) => link.active);
  if (active.length === 0) back({ done: "mail-no-links", referrer: referrer.id });
  await sendLinkMail(referrer, links);
  await audit({
    actor: admin.actor,
    action: "referral.mail",
    target: `referrer:${referrer.id}`,
    meta: { kind: "links", links: active.map((link) => link.code) },
  });
  revalidatePath("/admin/referrals");
  back({ done: "mail-sent", referrer: referrer.id });
}

// ---------------------------------------------------------------- fees and payouts

export async function markPayoutPaidAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "referral.payout");
  const referrerId = text(formData, "referrerId", 64);
  const method = text(formData, "method", 60);
  const reference = text(formData, "reference", 140);
  const note = text(formData, "note", 500);
  if (!method || !reference) back({ done: "payout-fields" });
  const referrer = referrerId
    ? await prisma.referrer.findUnique({ where: { id: referrerId }, select: { id: true, name: true, email: true, code: true } })
    : null;
  if (!referrer) back({ done: "missing" });

  type Outcome =
    | { ok: true; payout: { id: string; amountCents: number; method: string; reference: string; paidAt: Date }; fees: PayoutMailFee[] }
    | { ok: false; reason: "none" | "below-minimum" };
  let outcome: Outcome;
  try {
    outcome = await prisma.$transaction(async (tx): Promise<Outcome> => {
      const fees = await tx.referralFee.findMany({
        where: { referrerId: referrer.id, status: "PENDING", payoutId: null },
        orderBy: { createdAt: "asc" },
        select: { id: true, feeCents: true, baseCents: true, status: true, payoutId: true, voidedAt: true, runId: true, createdAt: true },
      });
      const plan = payoutPlan(fees);
      if (!plan.eligible) return { ok: false, reason: plan.reason === "below-minimum" ? "below-minimum" : "none" };
      const paidAt = new Date();
      const payout = await tx.referralPayout.create({
        data: { referrerId: referrer.id, amountCents: plan.amountCents, method, reference, paidAt, note: note || null },
        select: { id: true, amountCents: true, method: true, reference: true, paidAt: true },
      });
      // Only the fees that were just read as pending and free: a second admin clicking at the same
      // time finds them taken here, the count does not match and the whole transaction rolls back.
      const updated = await tx.referralFee.updateMany({
        where: { id: { in: plan.feeIds }, referrerId: referrer.id, status: "PENDING", payoutId: null },
        data: { status: "PAID", payoutId: payout.id },
      });
      if (updated.count !== plan.feeIds.length) throw new Error("the pending fees changed while the payout was marked paid");
      const chosen = new Set(plan.feeIds);
      return { ok: true, payout, fees: fees.filter((fee) => chosen.has(fee.id)) };
    });
  } catch (error) {
    console.warn(`[referral] payout for ${referrer.id} failed: ${error instanceof Error ? error.message : "unknown error"}`);
    back({ done: "payout-failed", referrer: referrer.id });
  }
  if (!outcome.ok) back({ done: outcome.reason === "below-minimum" ? "payout-minimum" : "payout-none", referrer: referrer.id });

  await audit({
    actor: admin.actor,
    action: "referral.payout",
    target: `referrer:${referrer.id}`,
    meta: {
      payoutId: outcome.payout.id,
      amountCents: outcome.payout.amountCents,
      fees: outcome.fees.length,
      method: outcome.payout.method,
      reference: outcome.payout.reference,
    },
  });
  await sendPayoutMail(referrer, outcome.payout, outcome.fees);
  revalidatePath("/admin/referrals");
  back({ done: "payout-paid", referrer: referrer.id });
}

export async function voidFeeAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "referral.fee_void");
  const feeId = text(formData, "feeId", 64);
  const note = text(formData, "note", 500);
  const fee = feeId
    ? await prisma.referralFee.findUnique({ where: { id: feeId }, select: { id: true, referrerId: true, runId: true, feeCents: true, baseCents: true, status: true } })
    : null;
  if (!fee) back({ done: "missing" });
  // Only a PENDING fee can be voided: a paid fee is part of a payout and a voided one stays voided.
  const changed = await prisma.referralFee.updateMany({
    where: { id: fee.id, status: "PENDING" },
    data: { status: "VOID", voidedAt: new Date(), note: note || null },
  });
  if (changed.count !== 1) back({ done: "fee-not-pending", referrer: fee.referrerId });
  await audit({
    actor: admin.actor,
    action: "referral.fee_void",
    target: `referrer:${fee.referrerId}`,
    meta: { feeId: fee.id, runId: fee.runId, baseCents: fee.baseCents, feeCents: fee.feeCents, note: note || null },
  });
  revalidatePath("/admin/referrals");
  back({ done: "fee-voided", referrer: fee.referrerId });
}
