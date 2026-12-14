import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { csvCents, csvText } from "@/lib/referrals";
import { requestMetaFrom } from "@/lib/request-meta";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /admin/referrals/export: the referral fee ledger for bookkeeping, one row per ReferralFee.
// CSV; every role may export (a read, like the page), the guard is the first line. Amounts are in
// euro cents and in euros; the fee base and the clean/normal rule are visible in baseCents.
// A run deleted with its customer account (S3a) leaves the fee row: the run id is still the key.

export async function GET(request: Request) {
  const admin = await requireAdmin({ api: true });

  const fees = await prisma.referralFee.findMany({
    orderBy: [{ createdAt: "asc" }],
    select: {
      runId: true,
      userId: true,
      baseCents: true,
      feeCents: true,
      status: true,
      createdAt: true,
      voidedAt: true,
      note: true,
      payoutId: true,
      referrer: { select: { name: true, email: true, code: true } },
      link: { select: { code: true } },
      payout: { select: { paidAt: true, method: true, reference: true } },
    },
  });

  await audit({
    actor: admin.actor,
    action: "referral.export",
    target: "referral:fees",
    meta: { rows: fees.length },
    userId: admin.userId,
    ...requestMetaFrom(request),
  });

  const rows: unknown[][] = [
    [
      "referrer_name",
      "referrer_email",
      "referrer_code",
      "run_id",
      "user_id",
      "link_code",
      "created_at",
      "base_cents",
      "base_eur",
      "fee_cents",
      "fee_eur",
      "status",
      "payout_id",
      "payout_paid_at",
      "payout_method",
      "payout_reference",
      "voided_at",
      "note",
    ],
    ...fees.map((fee) => [
      fee.referrer.name,
      fee.referrer.email,
      fee.referrer.code,
      fee.runId,
      fee.userId,
      fee.link?.code ?? "",
      fee.createdAt.toISOString(),
      fee.baseCents,
      csvCents(fee.baseCents),
      fee.feeCents,
      csvCents(fee.feeCents),
      fee.status,
      fee.payoutId ?? "",
      fee.payout?.paidAt ? fee.payout.paidAt.toISOString() : "",
      fee.payout?.method ?? "",
      fee.payout?.reference ?? "",
      fee.voidedAt ? fee.voidedAt.toISOString() : "",
      fee.note ?? "",
    ]),
  ];

  const name = `referral-fees-${new Date().toISOString().slice(0, 10)}.csv`;
  const headers = {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-disposition": `attachment; filename="${name}"`,
    "content-type": "text/csv; charset=utf-8",
  };
  return new Response(csvText(rows), { headers });
}
