import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { requireAdmin, staffCan } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { describeTax } from "@/lib/invoice-core";
import { approvalLapsed, askedBy, waitingApprovals, waitingCreditApprovals } from "@/lib/money-approvals";
import { availableCents, formatEur } from "@/lib/pricing";
import { APPROVAL_LIFETIME_DAYS, STAFF_ROLE_LABELS, formatThreshold } from "@/lib/staff-roles";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { UNRECORDED_REFUND_FAILURE, walletBooks } from "@/lib/wallet";
import { getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { Icon } from "@/components/icon";
import { codeLabel, codeMessages, rich } from "@/components/admin/i18n";
import {
  CARD,
  EmptyState,
  FIELD_LABEL,
  FlashFromParams,
  HelpLine,
  INPUT,
  LABEL,
  LEAD,
  LINK,
  MoreInfo,
  PageHeader,
  Pager,
  StatusChip,
  TABLE_HEAD,
  hrefWith,
  pageFrom,
  utc,
} from "@/components/admin/ui";
import type { Tone } from "@/components/admin/ui";
import {
  adjustWalletAction,
  approveMoneyAction,
  decideCleanCreditAction,
  handleFailedRefundAction,
  refundPaymentAction,
  rejectMoneyAction,
  resyncPaymentAction,
} from "./actions";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const STATUSES = ["PENDING", "PAID", "FAILED", "REFUNDED"] as const;

/** The tone of each payment state; its words are in admin.payments.status. */
const STATUS_TONE: Record<string, Tone> = { PENDING: "wait", PAID: "good", FAILED: "neutral", REFUNDED: "neutral" };

// The messages of ?ok= and ?error= (admin.payments.ok / .error). "approval-requested" is the
// exact sentence of S3d, admin.common.waitingForApproval: the money action waits, nothing moved.
const OK_CODES = [
  "refunded",
  "resync-credited",
  "resync-closed",
  "resync-unchanged",
  "adjusted",
  "credit-approved",
  "credit-declined",
  "refund-handled",
  "approval-rejected",
  "invoice-recorded",
] as const;

const ERROR_CODES = [
  "amount",
  "reason",
  "note",
  "refund-exceeds",
  "not-refundable",
  "refund-failed-before",
  "refund-not-sent",
  "adjust-exceeds",
  "own-account",
  "no-customer",
  "already-decided",
  "already-handled",
  "handled-note",
  "not-found",
  "resync-failed",
  "resync-rejected",
  "own-request",
  "approval-gone",
  "approval-lapsed",
  "approval-pending",
  "approved-not-sent",
  "reject-note",
  "invoice-waiting",
  "invoice-pending",
  "failed",
] as const;

/** One waiting money action in words: what moves, for whom. */
function approvalTitle(approval: { kind: string; amountCents: number; user: { email: string | null } }, t: Translate): string {
  const who = approval.user.email || t("approvals.noAddress");
  if (approval.kind === "refund") return t("approvals.refund", { amount: formatEur(approval.amountCents), who });
  if (approval.kind === "clean_credit") return t("approvals.cleanCredit", { amount: formatEur(approval.amountCents), who });
  return approval.amountCents > 0
    ? t("approvals.add", { amount: formatEur(approval.amountCents), who })
    : t("approvals.remove", { amount: formatEur(-approval.amountCents), who });
}

const actorAddress = (actor: string) => actor.replace(/^admin:/, "");

/** Decided disputes stay on the page this long. */
const DISPUTE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The tone of each dispute state; its words are in admin.payments.disputes.state. */
const DISPUTE_TONE: Record<string, Tone> = { disputed: "wait", dispute_won: "good", dispute_lost: "neutral" };

function metaOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** What a dispute did to the customer's wallet, from its audit rows, in words for staff. */
function disputeText(
  dispute: { status: string; amountCents: number },
  opening: Record<string, unknown> | undefined,
  decision: { at: Date; meta: Record<string, unknown> } | undefined,
  t: Translate,
): string {
  const taken = typeof opening?.clawedBackCents === "number" ? opening.clawedBackCents : null;
  const took =
    taken === null
      ? null
      : taken >= dispute.amountCents
        ? t("disputes.took", { amount: formatEur(taken) })
        : t("disputes.tookPart", { amount: formatEur(taken), missing: formatEur(dispute.amountCents - taken) });
  let outcome: string;
  if (dispute.status === "dispute_won") {
    const back = typeof decision?.meta.restoredCents === "number" ? decision.meta.restoredCents : 0;
    outcome = !decision
      ? t("disputes.wonUndated")
      : back > 0
        ? t("disputes.wonBack", { at: utc(decision.at), back: formatEur(back) })
        : t("disputes.won", { at: utc(decision.at) });
  } else if (dispute.status === "dispute_lost") {
    outcome = decision ? t("disputes.lost", { at: utc(decision.at) }) : t("disputes.lostUndated");
  } else {
    outcome = t("disputes.open");
  }
  return [took, outcome].filter(Boolean).join(" ");
}

/** What happened to one failed card refund, from its audit row, in words for staff. */
function failureText(refund: { reason: string }, meta: Record<string, unknown> | undefined, t: Translate): string {
  // Without the figures of the failure nothing more can be said for certain.
  if (!meta || typeof meta.restoredCents !== "number") return t("failure.unknown");
  // What Stripe said is its own reason code, shown as it came (in English).
  const detail = typeof meta.detail === "string" ? meta.detail.replaceAll("_", " ").replace(/[.\s]+$/, "").slice(0, 160) : "";
  const said = detail ? t("failure.said", { detail }) : null;
  if (refund.reason.startsWith(UNRECORDED_REFUND_FAILURE)) {
    return [t("failure.unrecorded"), said, t("failure.unrecordedTodo")].filter(Boolean).join(" ");
  }
  const wallet = meta.restoredCents > 0 ? t("failure.restored", { amount: formatEur(meta.restoredCents) }) : t("failure.notTaken");
  return [t("failure.failed"), said, wallet].filter(Boolean).join(" ");
}

export default async function AdminPaymentsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string; page?: string; ok?: string; error?: string }>;
}) {
  const admin = await requireAdmin();
  const t = await getT("admin.payments");
  const tc = await getT("admin.common");
  const ttax = await getT("tax");
  const tax = { t: ttax, eur: formatEur };
  // Every role reads this page. The forms are shown to a role that may send them (S3d).
  const can = staffCan(admin.role);
  const moneyActions = can("payment.refund");
  const params = await searchParams;
  const status = STATUSES.find((value) => value === params.status);
  const q = (params.q || "").trim().toLowerCase().slice(0, 190);
  const page = pageFrom(params.page);
  const where: Prisma.PaymentWhereInput = {
    ...(status ? { status } : {}),
    ...(q ? { user: { email: { contains: q } } } : {}),
  };
  // The figures the texts name, the same as the code uses.
  const values = { days: APPROVAL_LIFETIME_DAYS, threshold: formatThreshold() };

  const [total, payments, reviews, failedRefunds, failedTotal, books, paid, approvals] = await Promise.all([
    prisma.payment.count({ where }),
    prisma.payment.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: { user: { select: { email: true, wallet: { select: { balanceCents: true, heldCents: true } } } } },
    }),
    prisma.refund.findMany({
      where: { status: "pending_review", reason: "clean_result" },
      orderBy: { createdAt: "asc" },
      take: 50,
      include: {
        user: { select: { email: true } },
        run: { select: { id: true, host: true, chargedCents: true } },
      },
    }),
    // The oldest 50, or with the customer filter the ones of that customer.
    prisma.refund.findMany({
      where: { status: "failed", paymentId: { not: null }, ...(q ? { user: { email: { contains: q } } } : {}) },
      orderBy: { createdAt: "asc" },
      take: 50,
      include: { user: { select: { email: true } } },
    }),
    prisma.refund.count({ where: { status: "failed", paymentId: { not: null } } }),
    walletBooks(10, q),
    prisma.payment.aggregate({ where: { status: "PAID" }, _sum: { amountCents: true }, _count: true }),
    // Money actions above the threshold that wait for a second approver (S3d).
    waitingApprovals(q),
  ]);
  const creditApprovals = await waitingCreditApprovals(reviews.map((review) => review.id));
  const now = new Date();

  const ids = payments.map((payment) => payment.id);
  const [lots, refunds, invoiceRows] = ids.length
    ? await Promise.all([
        prisma.creditLot.findMany({ where: { paymentId: { in: ids } }, select: { paymentId: true, remainingCents: true } }),
        prisma.refund.findMany({
          where: { paymentId: { in: ids }, status: { in: ["pending", "succeeded", "failed", "failed_handled"] } },
          select: { paymentId: true, amountCents: true, status: true },
        }),
        // Stripe's invoice of each card top-up and the credit notes of its refunds (S3f).
        prisma.invoice.findMany({ where: { paymentId: { in: ids } }, include: { creditNotes: { orderBy: { issuedAt: "asc" } } } }),
      ])
    : [[], [], []];
  const invoices = new Map(invoiceRows.map((invoice) => [invoice.paymentId, invoice]));
  const lotLeft = new Map<string, number>();
  for (const lot of lots) if (lot.paymentId) lotLeft.set(lot.paymentId, (lotLeft.get(lot.paymentId) ?? 0) + lot.remainingCents);
  const refunded = new Map<string, number>();
  // Payments with a card refund that failed at the bank: no second refund to that card (see refundPayment in wallet.ts).
  const failedBefore = new Set<string>();
  for (const refund of refunds) {
    if (!refund.paymentId) continue;
    if (refund.status === "failed" || refund.status === "failed_handled") failedBefore.add(refund.paymentId);
    else refunded.set(refund.paymentId, (refunded.get(refund.paymentId) ?? 0) + refund.amountCents);
  }

  // What the audit log says about each failed refund: when, why, and what went back to the wallet.
  const failureTargets = [...new Set(failedRefunds.map((refund) => `payment:${refund.paymentId}`))];
  const failureRows = failureTargets.length
    ? await prisma.auditLog.findMany({
        where: { action: "payment.refund.failed", target: { in: failureTargets } },
        orderBy: { createdAt: "asc" },
        select: { meta: true, createdAt: true },
      })
    : [];
  const failures = new Map<string, { at: Date; meta: Record<string, unknown> }>();
  for (const row of failureRows) {
    const meta = metaOf(row.meta);
    if (typeof meta.refundId === "string") failures.set(meta.refundId, { at: row.createdAt, meta });
  }

  // Card disputes: the open ones, then the ones the bank decided in the last 90 days. The
  // decision and its date are in the audit log (a Refund row only knows when it was opened).
  const byCustomer = q ? { user: { email: { contains: q } } } : {};
  const disputeParts = { user: { select: { email: true } }, payment: { select: { id: true, amountCents: true, createdAt: true } } } as const;
  const [openDisputes, openDisputeTotal, decisionRows] = await Promise.all([
    prisma.refund.findMany({
      where: { status: "disputed", paymentId: { not: null }, ...byCustomer },
      orderBy: { createdAt: "asc" },
      take: 50,
      include: disputeParts,
    }),
    prisma.refund.count({ where: { status: "disputed", paymentId: { not: null } } }),
    prisma.auditLog.findMany({
      where: { action: { in: ["payment.dispute.won", "payment.dispute.lost"] }, createdAt: { gte: new Date(Date.now() - DISPUTE_DAYS * DAY_MS) } },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: { meta: true, createdAt: true },
    }),
  ]);
  const decisions = new Map<string, { at: Date; meta: Record<string, unknown> }>();
  for (const row of decisionRows) {
    const meta = metaOf(row.meta);
    if (typeof meta.refundId === "string" && !decisions.has(meta.refundId)) decisions.set(meta.refundId, { at: row.createdAt, meta });
  }
  const decidedDisputes = decisions.size
    ? (
        await prisma.refund.findMany({
          where: { id: { in: [...decisions.keys()] }, status: { in: ["dispute_won", "dispute_lost"] }, paymentId: { not: null }, ...byCustomer },
          include: disputeParts,
        })
      )
        .sort((a, b) => (decisions.get(b.id)?.at.getTime() ?? 0) - (decisions.get(a.id)?.at.getTime() ?? 0))
        .slice(0, 50)
    : [];
  const disputes = [...openDisputes, ...decidedDisputes];
  const openingRows = disputes.length
    ? await prisma.auditLog.findMany({
        where: { action: "payment.dispute.opened", target: { in: [...new Set(disputes.map((dispute) => `payment:${dispute.paymentId}`))] } },
        select: { meta: true },
      })
    : [];
  const openings = new Map<string, Record<string, unknown>>();
  for (const row of openingRows) {
    const meta = metaOf(row.meta);
    if (typeof meta.refundId === "string") openings.set(meta.refundId, meta);
  }

  const ok = { ...codeMessages(t, "ok", OK_CODES, values), "approval-requested": tc("waitingForApproval") };
  const roleOf = (role: string) => STAFF_ROLE_LABELS[role as keyof typeof STAFF_ROLE_LABELS] ?? role;

  return (
    <div>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} />
      <FlashFromParams params={params} ok={ok} error={codeMessages(t, "error", ERROR_CODES, values)} />

      {moneyActions ? null : (
        <p data-role-note className={`mt-6 flex items-start gap-3 ${CARD} px-4 py-3 text-xs leading-5 text-slate-600`}>
          <Icon name="lock" size={16} className="shrink-0 text-slate-400" />
          <span>{t("roleNote", { role: roleOf(admin.role) })}</span>
        </p>
      )}

      {/* The main action of the page: the payments of one customer. The customer filter narrows the queues below as well. */}
      <form method="get" className={`mt-6 flex flex-wrap items-end gap-3 ${CARD} p-5`}>
        <label className="block min-w-0 flex-1">
          <span className={FIELD_LABEL}>{tc("customerEmail")}</span>
          <input name="q" type="search" defaultValue={q} placeholder={t("filter.placeholder")} className={`${INPUT} mt-1.5`} />
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>{tc("state")}</span>
          <select name="status" defaultValue={status ?? ""} className={`${INPUT} mt-1.5`}>
            <option value="">{tc("all")}</option>
            {STATUSES.map((value) => (
              <option key={value} value={value}>
                {codeLabel(t, "status", value)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
          {tc("filter")}
        </button>
        {q || status ? (
          <Link href="/admin/payments" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
            {tc("clear")}
          </Link>
        ) : null}
        <p className="ml-auto text-xs text-slate-500">{t("filter.paidTotal", { count: paid._count, sum: formatEur(paid._sum.amountCents ?? 0) })}</p>
      </form>

      <p className={LEAD}>{t("lead")}</p>
      <HelpLine icon="policy" className="mt-1">
        {t("auditNote")}
      </HelpLine>

      <section className={`mt-6 ${CARD}`} aria-labelledby="approvals-heading" data-approvals={approvals.length}>
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0 max-w-3xl">
            <h2 id="approvals-heading" className="text-sm font-semibold text-slate-900">
              {t("approvals.heading")}
            </h2>
            <HelpLine className="mt-1">{t("approvals.help", values)}</HelpLine>
            <MoreInfo className="mt-1">
              <p>{t("approvals.more.nothing")}</p>
              <p>{t("approvals.more.who")}</p>
              <p>{t("approvals.more.lapse", values)}</p>
              <p>{t("approvals.more.below", values)}</p>
            </MoreInfo>
          </div>
          <StatusChip tone={approvals.length ? "wait" : "good"}>
            {approvals.length ? t("waitingCount", { count: approvals.length }) : t("nothingWaiting")}
          </StatusChip>
        </div>
        {approvals.length === 0 ? null : (
          <ul className="divide-y divide-slate-100">
            {approvals.map((approval) => {
              const lapsed = approvalLapsed(approval, now);
              const own = askedBy(approval, admin);
              const decider = can("money.approval.approve");
              return (
                <li key={approval.id} data-approval={approval.id} data-approval-kind={approval.kind} className="flex flex-wrap items-end justify-between gap-4 px-5 py-4">
                  <div className="min-w-0 max-w-2xl text-sm">
                    <p className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                      {approvalTitle(approval, t)}
                      <StatusChip tone={lapsed ? "neutral" : "wait"}>{lapsed ? t("approvals.lapsedChip") : tc("waitingForApproval")}</StatusChip>
                    </p>
                    <p className="mt-1 text-xs leading-5 text-slate-500">
                      {t("approvals.asked", { who: actorAddress(approval.requestedBy), role: roleOf(approval.requestedRole), at: utc(approval.createdAt) })}{" "}
                      {lapsed ? t("approvals.lapsed", { at: utc(approval.expiresAt) }) : t("approvals.lapses", { at: utc(approval.expiresAt) })}
                    </p>
                    {approval.reason ? <p className="mt-1 text-xs leading-5 text-slate-500">{t("approvals.reason", { reason: approval.reason })}</p> : null}
                    {own ? (
                      <HelpLine icon="person" className="mt-1">
                        {t("approvals.own")}
                      </HelpLine>
                    ) : null}
                  </div>
                  {decider ? (
                    <div className="flex flex-wrap items-end gap-2">
                      {!own && !lapsed ? (
                        <form action={approveMoneyAction} data-approval-approve={approval.id}>
                          <input type="hidden" name="approvalId" value={approval.id} />
                          <button type="submit" className={`${BTN_PRIMARY} px-3 py-2.5 text-sm`}>
                            {t("approvals.approve")}
                          </button>
                        </form>
                      ) : null}
                      <form action={rejectMoneyAction} data-approval-reject={approval.id} className="flex flex-wrap items-end gap-2">
                        <input type="hidden" name="approvalId" value={approval.id} />
                        <label className="block">
                          <span className={FIELD_LABEL}>{own ? t("approvals.noteWithdraw") : t("approvals.noteReject")}</span>
                          <input name="note" maxLength={500} className={`${INPUT} mt-1.5 w-56`} placeholder={t("approvals.notePlaceholder")} />
                        </label>
                        <button type="submit" className={`${BTN_SECONDARY} px-3 py-2.5 text-sm`}>
                          {t("approvals.reject")}
                        </button>
                      </form>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className={`mt-6 ${CARD}`} aria-labelledby="review-heading">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0 max-w-3xl">
            <h2 id="review-heading" className="text-sm font-semibold text-slate-900">
              {t("reviews.heading")}
            </h2>
            <HelpLine className="mt-1">{t("reviews.help")}</HelpLine>
            <MoreInfo className="mt-1">
              <p>{t("reviews.more.unused", { action: t("refund.summary") })}</p>
              <p>{t("reviews.more.approver", values)}</p>
            </MoreInfo>
          </div>
          <StatusChip tone={reviews.length ? "wait" : "good"}>{reviews.length ? t("waitingCount", { count: reviews.length }) : t("nothingWaiting")}</StatusChip>
        </div>
        {reviews.length === 0 ? null : (
          <ul className="divide-y divide-slate-100">
            {reviews.map((review) => {
              const waiting = creditApprovals.get(review.id);
              return (
                <li key={review.id} className="flex flex-wrap items-end justify-between gap-4 px-5 py-4">
                  <div className="min-w-0 text-sm">
                    <p className="font-medium text-slate-900">
                      {t("reviews.title", { amount: formatEur(review.amountCents), host: review.run?.host ?? t("reviews.removedRun") })}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {[
                        review.user.email,
                        t("reviews.charged", { amount: formatEur(review.run?.chargedCents ?? 0) }),
                        t("reviews.since", { at: utc(review.createdAt) }),
                        review.run ? t("reviews.run", { id: review.run.id }) : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    {waiting ? (
                      <p className="mt-1 flex items-start gap-1.5 text-xs leading-5 text-slate-600" data-credit-waiting>
                        <Icon name="hourglass_top" size={15} className="mt-0.5 shrink-0 text-slate-400" />
                        <span>
                          {tc("waitingForApproval")} {t("reviews.askedBy", { who: actorAddress(waiting.requestedBy), at: utc(waiting.createdAt) })}
                        </span>
                      </p>
                    ) : null}
                  </div>
                  {!waiting && can("clean_credit.decide") ? (
                    <form action={decideCleanCreditAction} className="flex flex-wrap items-end gap-2">
                      <input type="hidden" name="refundId" value={review.id} />
                      <label className="block">
                        <span className={FIELD_LABEL}>{t("reviews.note")}</span>
                        <input name="note" maxLength={500} className={`${INPUT} mt-1.5 w-64`} placeholder={t("reviews.notePlaceholder")} />
                      </label>
                      <button type="submit" name="decision" value="approve" className={`${BTN_PRIMARY} px-3 py-2.5 text-sm`}>
                        {t("reviews.approve")}
                      </button>
                      <button type="submit" name="decision" value="decline" className={`${BTN_SECONDARY} px-3 py-2.5 text-sm`}>
                        {t("reviews.decline")}
                      </button>
                    </form>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className={`mt-6 ${CARD}`} aria-labelledby="failed-refunds-heading">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0 max-w-3xl">
            <h2 id="failed-refunds-heading" className="text-sm font-semibold text-slate-900">
              {t("failed.heading")}
            </h2>
            <HelpLine className="mt-1">{t("failed.help")}</HelpLine>
            <MoreInfo className="mt-1" summary={t("failed.howTo")}>
              <p>{t("failed.steps.agree")}</p>
              <p>{t("failed.steps.keep")}</p>
              <p>{t("failed.steps.mark")}</p>
            </MoreInfo>
          </div>
          <StatusChip tone={failedTotal ? "bad" : "good"}>{failedTotal ? t("failed.count", { count: failedTotal }) : t("nothingWaiting")}</StatusChip>
        </div>
        {failedRefunds.length === 0 ? (
          q && failedTotal > 0 ? (
            <HelpLine icon="filter_alt" className="px-5 py-4">
              {t("filteredOut")}
            </HelpLine>
          ) : null
        ) : (
          <ul className="divide-y divide-slate-100">
            {failedRefunds.map((refund) => {
              const failure = failures.get(refund.id);
              const stripeRefund = typeof failure?.meta.providerRefundId === "string" ? failure.meta.providerRefundId : null;
              return (
                <li key={refund.id} className="flex flex-wrap items-end justify-between gap-4 px-5 py-4">
                  <div className="min-w-0 max-w-2xl text-sm">
                    <p className="font-medium text-slate-900">{t("failed.title", { amount: formatEur(refund.amountCents), email: refund.user.email ?? "" })}</p>
                    <p className="mt-1 text-xs leading-5 text-slate-600">{failureText(refund, failure?.meta, t)}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {[
                        failure ? t("failed.failedAt", { at: utc(failure.at) }) : t("failed.askedAt", { at: utc(refund.createdAt) }),
                        t("failed.payment", { id: refund.paymentId ?? "" }),
                        stripeRefund ? t("failed.stripeRefund", { id: stripeRefund }) : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      {" · "}
                      <Link href={hrefWith("/admin/payments", { q: refund.user.email })} className={LINK}>
                        {t("failed.showPayments")}
                      </Link>
                    </p>
                  </div>
                  {can("payment.refund.handled") ? (
                    <form action={handleFailedRefundAction} className="flex flex-wrap items-end gap-2">
                      <input type="hidden" name="refundId" value={refund.id} />
                      <label className="block">
                        <span className={FIELD_LABEL}>{t("failed.done")}</span>
                        <input
                          name="note"
                          required
                          minLength={3}
                          maxLength={500}
                          className={`${INPUT} mt-1.5 w-64`}
                          placeholder={t("failed.donePlaceholder")}
                        />
                      </label>
                      <button type="submit" className={`${BTN_SECONDARY} px-3 py-2.5 text-sm`}>
                        {t("failed.markHandled")}
                      </button>
                    </form>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className={`mt-6 ${CARD}`} aria-labelledby="disputes-heading">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0 max-w-3xl">
            <h2 id="disputes-heading" className="text-sm font-semibold text-slate-900">
              {t("disputes.heading")}
            </h2>
            <HelpLine className="mt-1">{t("disputes.help")}</HelpLine>
            <MoreInfo className="mt-1">
              <p>{t("disputes.more.wallet")}</p>
              <p>{t("disputes.more.order", { days: DISPUTE_DAYS })}</p>
            </MoreInfo>
          </div>
          <StatusChip tone={openDisputeTotal ? "wait" : "good"}>
            {openDisputeTotal ? t("disputes.openCount", { count: openDisputeTotal }) : t("disputes.noneOpen")}
          </StatusChip>
        </div>
        {disputes.length === 0 ? (
          q && openDisputeTotal > 0 ? (
            <HelpLine icon="filter_alt" className="px-5 py-4">
              {t("filteredOut")}
            </HelpLine>
          ) : null
        ) : (
          <ul className="divide-y divide-slate-100">
            {disputes.map((dispute) => {
              const opening = openings.get(dispute.id);
              const stripeDispute = typeof opening?.disputeId === "string" ? opening.disputeId : null;
              return (
                <li key={dispute.id} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                  <div className="min-w-0 max-w-3xl text-sm">
                    <p className="font-medium text-slate-900">{t("disputes.title", { amount: formatEur(dispute.amountCents), email: dispute.user.email ?? "" })}</p>
                    <p className="mt-1 text-xs leading-5 text-slate-600">{disputeText(dispute, opening, decisions.get(dispute.id), t)}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {[
                        t("disputes.topUp", { amount: formatEur(dispute.payment?.amountCents ?? 0), at: utc(dispute.payment?.createdAt, tc("notSet")) }),
                        t("disputes.opened", { at: utc(dispute.createdAt) }),
                        stripeDispute ? t("disputes.stripeId", { id: stripeDispute }) : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      {" · "}
                      <Link href={`${hrefWith("/admin/payments", { q: dispute.user.email })}#payment-${dispute.paymentId}`} className={LINK}>
                        {t("disputes.showPayment")}
                      </Link>
                    </p>
                  </div>
                  <StatusChip tone={DISPUTE_TONE[dispute.status] ?? "neutral"}>{codeLabel(t, "disputes.state", dispute.status)}</StatusChip>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <div className={`mt-6 overflow-hidden ${CARD}`}>
        {payments.length === 0 ? (
          <EmptyState icon="payments" title={t("empty.title")} text={t("empty.text")} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-4 py-3">{t("table.customer")}</th>
                  <th className="px-4 py-3">{t("table.paidWith")}</th>
                  <th className="px-4 py-3">{t("table.amount")}</th>
                  <th className="px-4 py-3">{tc("state")}</th>
                  <th className="px-4 py-3">{t("table.started")}</th>
                  <th className="px-4 py-3">{t("table.returned")}</th>
                  <th className="px-4 py-3">{t("table.unused")}</th>
                </tr>
              </thead>
              {payments.map((payment) => {
                const back = refunded.get(payment.id) ?? 0;
                const left = lotLeft.has(payment.id) ? (lotLeft.get(payment.id) ?? 0) : null;
                const refundable =
                  payment.status === "PAID"
                    ? Math.max(0, Math.min(payment.amountCents - back, left ?? Number.MAX_SAFE_INTEGER, availableCents(payment.user.wallet)))
                    : 0;
                const card = payment.provider === "stripe";
                const noCardRefund = card && failedBefore.has(payment.id);
                const invoice = invoices.get(payment.id) ?? null;
                const raw = metaOf(payment.raw);
                // A Checkout top-up since S3f asks Stripe for an invoice: one that is not recorded yet is shown, with a way to fetch it.
                const invoiceMissing = !invoice && card && payment.status !== "PENDING" && payment.status !== "FAILED" && raw.invoicing === true;
                return (
                  <tbody key={payment.id} id={`payment-${payment.id}`} className="scroll-mt-6 border-t border-slate-100 first:border-t-0">
                    <tr className="align-top">
                      <td className="px-4 py-3 text-xs text-slate-700">{payment.user.email}</td>
                      <td className="px-4 py-3 text-xs text-slate-500">{payment.provider}</td>
                      <td className="px-4 py-3 font-mono text-xs">{formatEur(payment.amountCents)}</td>
                      <td className="px-4 py-3">
                        <StatusChip tone={STATUS_TONE[payment.status] ?? "neutral"}>{codeLabel(t, "status", payment.status)}</StatusChip>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500">{utc(payment.createdAt)}</td>
                      <td className="px-4 py-3 font-mono text-xs">{back > 0 ? formatEur(back) : ""}</td>
                      <td className="px-4 py-3 font-mono text-xs">{payment.status === "PAID" ? formatEur(refundable) : ""}</td>
                    </tr>
                    {!moneyActions ? null : payment.status === "PAID" && refundable > 0 && noCardRefund ? (
                      <tr>
                        <td colSpan={7} className="px-4 pb-4 text-xs leading-5 text-slate-500">
                          <p>{t("table.noCardRefund")}</p>
                          <p>{t("table.noCardRefundTodo")}</p>
                        </td>
                      </tr>
                    ) : payment.status === "PAID" && refundable > 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 pb-4">
                          <details>
                            <summary className="cursor-pointer text-xs font-medium text-blue-700 hover:underline">{t("refund.summary")}</summary>
                            <form action={refundPaymentAction} className="mt-3 flex flex-wrap items-end gap-3">
                              <input type="hidden" name="paymentId" value={payment.id} />
                              <label className="block w-56">
                                <span className={FIELD_LABEL}>{t("refund.amount", { amount: formatEur(refundable) })}</span>
                                <input
                                  name="amountEur"
                                  type="number"
                                  min="0.01"
                                  max={refundable / 100}
                                  step="0.01"
                                  className={`${INPUT} mt-1.5`}
                                  aria-label={t("refund.amountFor", { email: payment.user.email ?? "" })}
                                />
                              </label>
                              <label className="block min-w-[14rem] flex-1">
                                <span className={FIELD_LABEL}>{tc("reason")}</span>
                                <input name="reason" required minLength={3} maxLength={190} className={`${INPUT} mt-1.5`} placeholder={t("refund.reasonPlaceholder")} />
                              </label>
                              <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
                                {card ? t("refund.toCard") : t("refund.removeCredit")}
                              </button>
                            </form>
                            <div className="mt-2 space-y-1">
                              <HelpLine icon={card ? "credit_card" : "account_balance_wallet"}>{card ? t("refund.card") : t("refund.noCard")}</HelpLine>
                              {invoice ? <HelpLine icon="receipt_long">{t("refund.creditNote", { number: invoice.number })}</HelpLine> : null}
                              <HelpLine icon="group">{t("refund.threshold", values)}</HelpLine>
                            </div>
                          </details>
                        </td>
                      </tr>
                    ) : payment.status === "PENDING" && card && can("payment.resync") ? (
                      <tr>
                        <td colSpan={7} className="px-4 pb-4">
                          <form action={resyncPaymentAction} className="flex flex-wrap items-center gap-3">
                            <input type="hidden" name="paymentId" value={payment.id} />
                            <button type="submit" className={`${BTN_SECONDARY} px-3 py-1.5 text-xs`}>
                              {t("resync.button")}
                            </button>
                            <span className="text-xs text-slate-500">{t("resync.help")}</span>
                          </form>
                        </td>
                      </tr>
                    ) : null}
                    {invoice ? (
                      <tr data-invoice-row={invoice.number}>
                        <td colSpan={7} className="px-4 pb-4 text-xs leading-5 text-slate-600">
                          <p>
                            <span className="font-medium text-slate-900">{rich(t, "invoice.title", { number: <span className="font-mono">{invoice.number}</span> })}</span>{" "}
                            {[
                              describeTax(invoice, tax),
                              t("invoice.charged", { total: formatEur(invoice.totalCents) }),
                              invoice.customerTaxId ? t("invoice.vatNumber", { id: invoice.customerTaxId }) : null,
                              invoice.customerCountry || null,
                            ]
                              .filter(Boolean)
                              .join(", ")}
                            . {t("invoice.issued", { at: utc(invoice.issuedAt) })}{" "}
                            {invoice.pdfUrl ? (
                              <a
                                className={LINK}
                                href={invoice.pdfUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={t("invoice.pdfLabel", { number: invoice.number })}
                              >
                                {t("invoice.pdf")}
                              </a>
                            ) : null}
                            {invoice.pdfUrl && invoice.hostedUrl ? " · " : null}
                            {invoice.hostedUrl ? (
                              <a
                                className={LINK}
                                href={invoice.hostedUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={t("invoice.stripeLabel", { number: invoice.number })}
                              >
                                {t("invoice.stripePage")}
                              </a>
                            ) : null}
                          </p>
                          <p className="mt-0.5 break-all text-slate-500" data-invoice-hash={invoice.pdfSha256 ?? ""}>
                            {t("invoice.hash")}
                            {invoice.pdfHashedAt ? ` (${utc(invoice.pdfHashedAt)})` : ""}: <span className="font-mono">{invoice.pdfSha256 ?? t("invoice.hashMissing")}</span>
                          </p>
                          {invoice.creditNotes.map((note) => (
                            <p key={note.id} className="mt-1" data-credit-note-row={note.number}>
                              <span className="font-medium text-slate-900">{rich(t, "creditNote.title", { number: <span className="font-mono">{note.number}</span> })}</span>{" "}
                              {describeTax({ ...note, taxTreatment: invoice.taxTreatment }, tax)}, {t("creditNote.back", { refund: formatEur(note.refundCents) })}.{" "}
                              {t("invoice.issued", { at: utc(note.issuedAt) })}{" "}
                              {note.pdfUrl ? (
                                <a
                                  className={LINK}
                                  href={note.pdfUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  aria-label={t("creditNote.pdfLabel", { number: note.number })}
                                >
                                  {t("invoice.pdf")}
                                </a>
                              ) : null}
                            </p>
                          ))}
                        </td>
                      </tr>
                    ) : invoiceMissing ? (
                      <tr data-invoice-missing={payment.id}>
                        <td colSpan={7} className="px-4 pb-4">
                          {can("payment.resync") ? (
                            <form action={resyncPaymentAction} className="flex flex-wrap items-center gap-3">
                              <input type="hidden" name="paymentId" value={payment.id} />
                              <span className="text-xs text-slate-600">{t("invoiceMissing.text")}</span>
                              <button type="submit" className={`${BTN_SECONDARY} px-3 py-1.5 text-xs`}>
                                {t("invoiceMissing.fetch")}
                              </button>
                            </form>
                          ) : (
                            <p className="text-xs text-slate-600">{t("invoiceMissing.text")}</p>
                          )}
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                );
              })}
            </table>
          </div>
        )}
      </div>
      <Pager page={page} pageSize={PAGE_SIZE} total={total} noun={t("pagerNoun")} hrefFor={(next) => hrefWith("/admin/payments", { q, status, page: next })} />

      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        <section className={`${CARD} p-5`} aria-labelledby="adjust-heading">
          <h2 id="adjust-heading" className="text-sm font-semibold text-slate-900">
            {t("adjust.heading")}
          </h2>
          <p className="mt-1 text-xs leading-5 text-slate-500">{t("adjust.lead")}</p>
          {can("wallet.adjust") ? (
            <form action={adjustWalletAction} className="mt-4 space-y-3">
              <label className="block">
                <span className={FIELD_LABEL}>{tc("customerEmail")}</span>
                <input name="email" type="email" required className={`${INPUT} mt-1.5`} placeholder={t("filter.placeholder")} />
              </label>
              <label className="block">
                <span className={FIELD_LABEL}>{t("adjust.amount")}</span>
                <input name="amountEur" required pattern="-?[0-9]+(\.[0-9]{1,2})?" className={`${INPUT} mt-1.5`} placeholder={t("adjust.amountPlaceholder")} />
              </label>
              <label className="block">
                <span className={FIELD_LABEL}>{t("adjust.reason")}</span>
                <input name="reason" required minLength={3} maxLength={190} className={`${INPUT} mt-1.5`} placeholder={t("adjust.reasonPlaceholder")} />
              </label>
              <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
                {t("adjust.submit")}
              </button>
            </form>
          ) : (
            <HelpLine icon="lock" className="mt-4">
              {t("adjust.needsOps")}
            </HelpLine>
          )}
          <div className="mt-4 space-y-1">
            <HelpLine icon="event">{t("adjust.expiry")}</HelpLine>
            <HelpLine icon="mail">{t("adjust.told")}</HelpLine>
            <HelpLine icon="group">{t("adjust.threshold", values)}</HelpLine>
          </div>
        </section>

        <section className={`${CARD} p-5`} aria-labelledby="books-heading">
          <div className="flex items-center justify-between gap-3">
            <h2 id="books-heading" className="text-sm font-semibold text-slate-900">
              {t("books.heading")}
            </h2>
            <StatusChip tone={books.differences.length ? "bad" : "good"}>
              {books.differences.length ? t("books.differ", { count: books.differences.length }) : q ? t("books.theseAddUp") : t("books.allAddUp")}
            </StatusChip>
          </div>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            {q ? t("books.helpFiltered", { count: books.wallets }) : t("books.help", { count: books.wallets })} {t("books.look")}
          </p>
          {books.differences.length === 0 ? null : (
            <ul className="mt-4 divide-y divide-slate-100 border-t border-slate-100 text-xs">
              {books.differences.map((row) => (
                <li key={row.userId} className="py-3">
                  <p className="font-medium text-slate-900">{row.email ?? row.userId}</p>
                  <p className={`mt-1 ${LABEL} text-slate-400`}>{t("books.columns")}</p>
                  <p className="mt-1 font-mono text-slate-600">
                    {formatEur(row.balanceCents - row.heldCents)} / {formatEur(row.ledgerCents)} / {formatEur(row.balanceCents)} / {formatEur(row.lotCents)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
