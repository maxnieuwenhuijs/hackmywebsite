import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { requireAdmin, staffCan } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { describeTax } from "@/lib/invoice-core";
import { approvalLapsed, askedBy, waitingApprovals, waitingCreditApprovals } from "@/lib/money-approvals";
import { availableCents, formatEur } from "@/lib/pricing";
import { APPROVAL_LIFETIME_DAYS, STAFF_ROLE_LABELS, WAITING_FOR_APPROVAL, formatThreshold } from "@/lib/staff-roles";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { UNRECORDED_REFUND_FAILURE, walletBooks } from "@/lib/wallet";
import {
  CARD,
  EmptyState,
  FIELD_LABEL,
  FlashFromParams,
  INPUT,
  LABEL,
  LINK,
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

const STATUS_TEXT: Record<string, { label: string; tone: Tone }> = {
  PENDING: { label: "Not paid yet", tone: "wait" },
  PAID: { label: "Paid", tone: "good" },
  FAILED: { label: "Not completed", tone: "neutral" },
  REFUNDED: { label: "Refunded", tone: "neutral" },
};

const OK: Record<string, string> = {
  refunded: "Refund done. The credit left the wallet and, for a card payment, the money is on its way back to the card.",
  "resync-credited": "Stripe reports this payment as paid. It is now credited.",
  "resync-closed": "The checkout had expired at Stripe. The payment is closed and cannot be paid any more.",
  "resync-unchanged": "Nothing changed: Stripe still reports this payment as not paid.",
  adjusted: "Adjustment applied. The customer sees it in their ledger with your reason. They were also told in the portal and by mail.",
  "credit-approved": "Clean result credit approved and added to the wallet. The customer was notified.",
  "credit-declined": "Clean result credit declined. Nothing moved and the customer was notified.",
  "refund-handled": "Marked as handled. Your note is in the audit log.",
  // The exact sentence of S3d: the money action waits, nothing moved.
  "approval-requested": WAITING_FOR_APPROVAL,
  "approval-rejected": "Rejected. Nothing moved. The rejection and your note are in the audit log.",
  "invoice-recorded": "Stripe had the invoice of this top-up. It is recorded now and listed with the payment.",
};

const ERROR: Record<string, string> = {
  amount: "Enter an amount in euros, for example 25 or 25.50.",
  reason: "Give a reason of at least 3 characters.",
  note: "A decline needs a short note for the audit log.",
  "refund-exceeds": "That is more than is left unused of this top-up. Money that was spent or is held for a run cannot be refunded.",
  "not-refundable": "Only a paid top-up can be refunded.",
  "refund-failed-before":
    "A refund of this top-up to the card failed before, so it cannot be sent to that card again. Return the money another way and remove the credit with a manual adjustment.",
  "refund-not-sent": "Stripe did not accept the refund. The credit is back in the wallet and no money was sent.",
  "adjust-exceeds": "You cannot remove more than the customer has available.",
  "own-account": "You cannot adjust the balance of your own account, or decide a credit on it. Ask another staff member to do it. Nothing changed.",
  "no-customer": "There is no account with that email address.",
  "already-decided": "That credit was already decided.",
  "already-handled": "That refund was already marked as handled.",
  "handled-note": "Write in a few words what was done about the refund.",
  "not-found": "That item no longer exists.",
  "resync-failed": "Stripe could not be reached. Nothing changed.",
  "resync-rejected": "The session at Stripe does not match our payment, so it was not credited. The audit log has the details.",
  "own-request": "You asked for this yourself. A different person with the Admin role approves it. Nothing changed.",
  "approval-gone": "That request no longer waits for a decision. Nothing changed.",
  "approval-lapsed": `That request lapsed: nobody decided it within ${APPROVAL_LIFETIME_DAYS} days. It can only be rejected now. Ask for it again if it is still needed.`,
  "approval-pending": "A request to approve this credit already waits for a second approver. Nothing changed.",
  "approved-not-sent": "Approved, but Stripe did not accept the refund. The credit is back in the wallet and no money was sent. Ask for the refund again to try once more.",
  "reject-note": "Write a short note on why, for the audit log.",
  "invoice-waiting": "Stripe has not issued the invoice of this top-up yet. Nothing changed. Try again in a minute.",
  "invoice-pending":
    "Stripe has not finished the invoice of this top-up yet, and a refund to the card is made as a credit note on it. Nothing moved. Try again in a minute.",
  failed: "That did not work. Nothing changed.",
};

/** One waiting money action in words: what moves, for whom. */
function approvalTitle(approval: { kind: string; amountCents: number; user: { email: string | null } }): string {
  const who = approval.user.email || "an account without an address";
  if (approval.kind === "refund") return `Refund of ${formatEur(approval.amountCents)} to ${who}`;
  if (approval.kind === "clean_credit") return `Clean result credit of ${formatEur(approval.amountCents)} for ${who}`;
  return approval.amountCents > 0 ? `Add ${formatEur(approval.amountCents)} to the balance of ${who}` : `Remove ${formatEur(-approval.amountCents)} from the balance of ${who}`;
}

const actorAddress = (actor: string) => actor.replace(/^admin:/, "");

/** Decided disputes stay on the page this long. */
const DISPUTE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

const DISPUTE_STATE: Record<string, { label: string; tone: Tone }> = {
  disputed: { label: "Open", tone: "wait" },
  dispute_won: { label: "Won", tone: "good" },
  dispute_lost: { label: "Lost", tone: "neutral" },
};

function metaOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** What a dispute did to the customer's wallet, from its audit rows, in words for staff. */
function disputeText(
  dispute: { status: string; amountCents: number },
  opening: Record<string, unknown> | undefined,
  decision: { at: Date; meta: Record<string, unknown> } | undefined,
): string {
  const taken = typeof opening?.clawedBackCents === "number" ? opening.clawedBackCents : null;
  const took =
    taken === null
      ? ""
      : taken >= dispute.amountCents
        ? `${formatEur(taken)} was taken out of the wallet.`
        : `${formatEur(taken)} was taken out of the wallet: the other ${formatEur(dispute.amountCents - taken)} was no longer there.`;
  if (dispute.status === "dispute_won") {
    const back = typeof decision?.meta.restoredCents === "number" ? decision.meta.restoredCents : 0;
    return `${took} The bank decided for us${decision ? ` on ${utc(decision.at)}` : ""}${back > 0 ? ` and ${formatEur(back)} went back to the wallet` : ""}.`.trim();
  }
  if (dispute.status === "dispute_lost") {
    return `${took} The bank decided for the cardholder${decision ? ` on ${utc(decision.at)}` : ""}: the payment was reversed and the credit stays out.`.trim();
  }
  return `${took} The bank has not decided yet.`.trim();
}

/** What happened to one failed card refund, from its audit row, in words for staff. */
function failureText(refund: { reason: string }, meta?: Record<string, unknown>): string {
  // Without the figures of the failure nothing more can be said for certain.
  if (!meta || typeof meta.restoredCents !== "number") {
    return "This refund is recorded as failed. Check the customer's wallet and the payment in Stripe.";
  }
  const detail = typeof meta.detail === "string" ? meta.detail.replaceAll("_", " ").replace(/[.\s]+$/, "").slice(0, 160) : "";
  const said = detail ? ` Stripe said: ${detail}.` : "";
  if (refund.reason.startsWith(UNRECORDED_REFUND_FAILURE)) {
    return `Stripe reports a failed refund on this payment that is not in our records, so no credit was moved for it.${said} Look the refund up in Stripe. If credit was taken out for it, give it back with a manual adjustment.`;
  }
  const wallet = meta.restoredCents > 0 ? `${formatEur(meta.restoredCents)} is back in the wallet` : "No credit had been taken out for it";
  return `Stripe accepted this refund and reported later that it failed.${said} ${wallet} and the customer was told.`;
}

export default async function AdminPaymentsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string; page?: string; ok?: string; error?: string }>;
}) {
  const admin = await requireAdmin();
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

  return (
    <div>
      <PageHeader
        eyebrow="Payments"
        title="Money in and out."
        lead="Top-ups with their state at the payment provider and Stripe's invoices and credit notes, refunds of unused credit, refunds that did not arrive, card disputes, clean-result credits that wait for a decision and manual corrections. Every action on this page is written to the audit log."
      />
      <FlashFromParams params={params} ok={OK} error={ERROR} />

      {moneyActions ? null : (
        <p data-role-note className={`mt-6 flex items-start gap-3 ${CARD} px-4 py-3 text-xs leading-5 text-slate-600`}>
          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300" aria-hidden="true" />
          <span>
            You are signed in with the {STAFF_ROLE_LABELS[admin.role]} role, which reads this page. Refunds, adjustments, credit decisions and re-syncs need the
            Ops role or higher.
          </span>
        </p>
      )}

      <section className={`mt-6 ${CARD}`} aria-labelledby="approvals-heading" data-approvals={approvals.length}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 id="approvals-heading" className="text-sm font-semibold text-slate-900">Money actions waiting for a second approver</h2>
            <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-500">
              Above {formatThreshold()}, either way, a refund, a manual adjustment and approving a clean-result credit move only when a second person with the Admin
              role approves them here. Nothing moves before that. The person who asked cannot approve it, and nobody approves a money action on their own account. A
              request that nobody decides within {APPROVAL_LIFETIME_DAYS} days lapses and can only be rejected. Up to {formatThreshold()} the Ops and Admin roles
              act at once.
            </p>
          </div>
          <StatusChip tone={approvals.length ? "wait" : "good"}>{approvals.length ? `${approvals.length} waiting` : "Nothing waiting"}</StatusChip>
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
                      {approvalTitle(approval)}
                      <StatusChip tone={lapsed ? "neutral" : "wait"}>{lapsed ? "Lapsed" : WAITING_FOR_APPROVAL}</StatusChip>
                    </p>
                    <p className="mt-1 text-xs leading-5 text-slate-500">
                      Asked by {actorAddress(approval.requestedBy)} ({STAFF_ROLE_LABELS[approval.requestedRole as keyof typeof STAFF_ROLE_LABELS] ?? approval.requestedRole} role) on{" "}
                      {utc(approval.createdAt)}. {lapsed ? `Lapsed on ${utc(approval.expiresAt)}.` : `Lapses on ${utc(approval.expiresAt)}.`}
                      {approval.reason ? ` Reason: ${approval.reason}` : ""}
                    </p>
                    {own ? <p className="mt-1 text-xs leading-5 text-slate-600">You asked for this. A different person with the Admin role approves it.</p> : null}
                  </div>
                  {decider ? (
                    <div className="flex flex-wrap items-end gap-2">
                      {!own && !lapsed ? (
                        <form action={approveMoneyAction} data-approval-approve={approval.id}>
                          <input type="hidden" name="approvalId" value={approval.id} />
                          <button type="submit" className={`${BTN_PRIMARY} px-3 py-2.5 text-sm`}>
                            Approve
                          </button>
                        </form>
                      ) : null}
                      <form action={rejectMoneyAction} data-approval-reject={approval.id} className="flex flex-wrap items-end gap-2">
                        <input type="hidden" name="approvalId" value={approval.id} />
                        <label className="block">
                          <span className={FIELD_LABEL}>{own ? "Note (required to withdraw it)" : "Note (required to reject)"}</span>
                          <input name="note" maxLength={500} className={`${INPUT} mt-1.5 w-56`} placeholder="Why not" />
                        </label>
                        <button type="submit" className={`${BTN_SECONDARY} px-3 py-2.5 text-sm`}>
                          Reject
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
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 id="review-heading" className="text-sm font-semibold text-slate-900">Clean results waiting for a decision</h2>
            <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-500">
              For a clean result we keep the lower of the charge and €50 and credit the rest back. A credit above €250 is not applied
              until someone here approves it. An approved credit becomes unused credit of the top-ups that paid for the run. When the
              customer wants it back on their card, make a normal refund of such a top-up in the list below (Refund unused credit), up
              to the amount shown there as unused. Approving a credit above {formatThreshold()} waits for a second approver, like any money action of that size.
            </p>
          </div>
          <StatusChip tone={reviews.length ? "wait" : "good"}>{reviews.length ? `${reviews.length} waiting` : "Nothing waiting"}</StatusChip>
        </div>
        {reviews.length === 0 ? null : (
          <ul className="divide-y divide-slate-100">
            {reviews.map((review) => {
              const waiting = creditApprovals.get(review.id);
              return (
                <li key={review.id} className="flex flex-wrap items-end justify-between gap-4 px-5 py-4">
                  <div className="min-w-0 text-sm">
                    <p className="font-medium text-slate-900">
                      {formatEur(review.amountCents)} credit for {review.run?.host ?? "a removed run"}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {review.user.email} · charged {formatEur(review.run?.chargedCents ?? 0)} · since {utc(review.createdAt)}
                      {review.run ? ` · run ${review.run.id}` : ""}
                    </p>
                    {waiting ? (
                      <p className="mt-1 text-xs leading-5 text-slate-600" data-credit-waiting>
                        {WAITING_FOR_APPROVAL} Approval asked by {actorAddress(waiting.requestedBy)} on {utc(waiting.createdAt)}, listed above.
                      </p>
                    ) : null}
                  </div>
                  {!waiting && can("clean_credit.decide") ? (
                    <form action={decideCleanCreditAction} className="flex flex-wrap items-end gap-2">
                      <input type="hidden" name="refundId" value={review.id} />
                      <label className="block">
                        <span className={FIELD_LABEL}>Note (required to decline)</span>
                        <input name="note" maxLength={500} className={`${INPUT} mt-1.5 w-64`} placeholder="What you checked" />
                      </label>
                      <button type="submit" name="decision" value="approve" className={`${BTN_PRIMARY} px-3 py-2.5 text-sm`}>
                        Approve credit
                      </button>
                      <button type="submit" name="decision" value="decline" className={`${BTN_SECONDARY} px-3 py-2.5 text-sm`}>
                        Decline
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
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 id="failed-refunds-heading" className="text-sm font-semibold text-slate-900">Card refunds that did not arrive</h2>
            <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-500">
              The money did not reach the card, and a second refund to that card is not possible here. Agree with the customer how the
              money is returned, for example by bank transfer, and remove the credit with a manual adjustment once it is paid. If they
              would rather keep the credit, leave it. Then mark it handled.
            </p>
          </div>
          <StatusChip tone={failedTotal ? "bad" : "good"}>{failedTotal ? `${failedTotal} to handle` : "Nothing waiting"}</StatusChip>
        </div>
        {failedRefunds.length === 0 ? (
          q && failedTotal > 0 ? (
            <p className="px-5 py-4 text-xs text-slate-500">None of them belong to the customer you filtered on. Clear the filter to see them.</p>
          ) : null
        ) : (
          <ul className="divide-y divide-slate-100">
            {failedRefunds.map((refund) => {
              const failure = failures.get(refund.id);
              const stripeRefund = typeof failure?.meta.providerRefundId === "string" ? failure.meta.providerRefundId : null;
              return (
                <li key={refund.id} className="flex flex-wrap items-end justify-between gap-4 px-5 py-4">
                  <div className="min-w-0 max-w-2xl text-sm">
                    <p className="font-medium text-slate-900">
                      {formatEur(refund.amountCents)} refund to {refund.user.email}
                    </p>
                    <p className="mt-1 text-xs leading-5 text-slate-600">{failureText(refund, failure?.meta)}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {failure ? `failed ${utc(failure.at)}` : `asked ${utc(refund.createdAt)}`} · payment {refund.paymentId}
                      {stripeRefund ? ` · Stripe refund ${stripeRefund}` : ""} ·{" "}
                      <Link href={hrefWith("/admin/payments", { q: refund.user.email })} className={LINK}>
                        show their payments
                      </Link>
                    </p>
                  </div>
                  {can("payment.refund.handled") ? (
                    <form action={handleFailedRefundAction} className="flex flex-wrap items-end gap-2">
                      <input type="hidden" name="refundId" value={refund.id} />
                      <label className="block">
                        <span className={FIELD_LABEL}>What was done</span>
                        <input
                          name="note"
                          required
                          minLength={3}
                          maxLength={500}
                          className={`${INPUT} mt-1.5 w-64`}
                          placeholder="Paid back by bank transfer"
                        />
                      </label>
                      <button type="submit" className={`${BTN_SECONDARY} px-3 py-2.5 text-sm`}>
                        Mark handled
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
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 id="disputes-heading" className="text-sm font-semibold text-slate-900">Card disputes</h2>
            <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-500">
              When a customer disputes a top-up with their bank, the disputed amount leaves their wallet as far as it is still there, and
              comes back if the bank decides for us. An open dispute has to be answered in the Stripe dashboard before the bank&apos;s
              deadline: this page only follows the outcome. Open disputes first, then the ones decided in the last {DISPUTE_DAYS} days.
            </p>
          </div>
          <StatusChip tone={openDisputeTotal ? "wait" : "good"}>{openDisputeTotal ? `${openDisputeTotal} open` : "None open"}</StatusChip>
        </div>
        {disputes.length === 0 ? (
          q && openDisputeTotal > 0 ? (
            <p className="px-5 py-4 text-xs text-slate-500">None of them belong to the customer you filtered on. Clear the filter to see them.</p>
          ) : null
        ) : (
          <ul className="divide-y divide-slate-100">
            {disputes.map((dispute) => {
              const opening = openings.get(dispute.id);
              const state = DISPUTE_STATE[dispute.status] ?? { label: dispute.status, tone: "neutral" as Tone };
              const stripeDispute = typeof opening?.disputeId === "string" ? opening.disputeId : null;
              return (
                <li key={dispute.id} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                  <div className="min-w-0 max-w-3xl text-sm">
                    <p className="font-medium text-slate-900">
                      {formatEur(dispute.amountCents)} disputed by {dispute.user.email}
                    </p>
                    <p className="mt-1 text-xs leading-5 text-slate-600">{disputeText(dispute, opening, decisions.get(dispute.id))}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      top-up of {formatEur(dispute.payment?.amountCents ?? 0)} on {utc(dispute.payment?.createdAt)} · opened{" "}
                      {utc(dispute.createdAt)}
                      {stripeDispute ? ` · Stripe dispute ${stripeDispute}` : ""} ·{" "}
                      <Link href={`${hrefWith("/admin/payments", { q: dispute.user.email })}#payment-${dispute.paymentId}`} className={LINK}>
                        show the payment
                      </Link>
                    </p>
                  </div>
                  <StatusChip tone={state.tone}>{state.label}</StatusChip>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <form method="get" className={`mt-6 flex flex-wrap items-end gap-3 ${CARD} p-5`}>
        <label className="block min-w-0 flex-1">
          <span className={FIELD_LABEL}>Customer email</span>
          <input name="q" type="search" defaultValue={q} placeholder="name@company.com" className={`${INPUT} mt-1.5`} />
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>State</span>
          <select name="status" defaultValue={status ?? ""} className={`${INPUT} mt-1.5`}>
            <option value="">All</option>
            {STATUSES.map((value) => (
              <option key={value} value={value}>{STATUS_TEXT[value].label}</option>
            ))}
          </select>
        </label>
        <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>Filter</button>
        {q || status ? (
          <Link href="/admin/payments" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>Clear</Link>
        ) : null}
        <p className="ml-auto text-xs text-slate-500">
          {paid._count} paid {paid._count === 1 ? "payment" : "payments"}, {formatEur(paid._sum.amountCents ?? 0)} in total
        </p>
      </form>

      <div className={`mt-6 overflow-hidden ${CARD}`}>
        {payments.length === 0 ? (
          <EmptyState icon="payments" title="No payments here" text="Top-ups appear as soon as a customer starts a checkout." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3">Paid with</th>
                  <th className="px-4 py-3">Amount</th>
                  <th className="px-4 py-3">State</th>
                  <th className="px-4 py-3">Started</th>
                  <th className="px-4 py-3">Returned</th>
                  <th className="px-4 py-3">Unused</th>
                </tr>
              </thead>
              {payments.map((payment) => {
                const state = STATUS_TEXT[payment.status] ?? { label: payment.status, tone: "neutral" as Tone };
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
                      <td className="px-4 py-3"><StatusChip tone={state.tone}>{state.label}</StatusChip></td>
                      <td className="px-4 py-3 text-xs text-slate-500">{utc(payment.createdAt)}</td>
                      <td className="px-4 py-3 font-mono text-xs">{back > 0 ? formatEur(back) : ""}</td>
                      <td className="px-4 py-3 font-mono text-xs">{payment.status === "PAID" ? formatEur(refundable) : ""}</td>
                    </tr>
                    {!moneyActions ? null : payment.status === "PAID" && refundable > 0 && noCardRefund ? (
                      <tr>
                        <td colSpan={7} className="px-4 pb-4 text-xs leading-5 text-slate-500">
                          A refund of this top-up to the card failed before, so it cannot be sent to that card again. Return unused
                          credit another way and remove it with a manual adjustment.
                        </td>
                      </tr>
                    ) : payment.status === "PAID" && refundable > 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 pb-4">
                          <details>
                            <summary className="cursor-pointer text-xs font-medium text-blue-700 hover:underline">Refund unused credit</summary>
                            <form action={refundPaymentAction} className="mt-3 flex flex-wrap items-end gap-3">
                              <input type="hidden" name="paymentId" value={payment.id} />
                              <label className="block w-56">
                                <span className={FIELD_LABEL}>Amount in EUR (empty: all {formatEur(refundable)})</span>
                                <input
                                  name="amountEur"
                                  type="number"
                                  min="0.01"
                                  max={refundable / 100}
                                  step="0.01"
                                  className={`${INPUT} mt-1.5`}
                                  aria-label={`Refund amount for ${payment.user.email}`}
                                />
                              </label>
                              <label className="block min-w-[14rem] flex-1">
                                <span className={FIELD_LABEL}>Reason</span>
                                <input name="reason" required minLength={3} maxLength={190} className={`${INPUT} mt-1.5`} placeholder="Why this refund" />
                              </label>
                              <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
                                {card ? "Send back to card" : "Remove credit"}
                              </button>
                            </form>
                            <p className="mt-2 text-xs leading-5 text-slate-500">
                              {card
                                ? "The credit leaves the wallet first, then Stripe returns the money to the card."
                                : "This payment did not go through Stripe: the credit is removed, no money is sent."}{" "}
                              {invoice
                                ? `Stripe makes the refund a credit note on invoice ${invoice.number}, which also returns the VAT on the refunded amount. The invoice itself does not change. `
                                : ""}
                              Above {formatThreshold()} the refund waits for a second approver with the Admin role, and nothing moves before that.
                            </p>
                          </details>
                        </td>
                      </tr>
                    ) : payment.status === "PENDING" && card && can("payment.resync") ? (
                      <tr>
                        <td colSpan={7} className="px-4 pb-4">
                          <form action={resyncPaymentAction} className="flex flex-wrap items-center gap-3">
                            <input type="hidden" name="paymentId" value={payment.id} />
                            <button type="submit" className={`${BTN_SECONDARY} px-3 py-1.5 text-xs`}>Re-sync with Stripe</button>
                            <span className="text-xs text-slate-500">Asks Stripe whether this checkout was paid or has expired, for a webhook that never arrived.</span>
                          </form>
                        </td>
                      </tr>
                    ) : null}
                    {invoice ? (
                      <tr data-invoice-row={invoice.number}>
                        <td colSpan={7} className="px-4 pb-4 text-xs leading-5 text-slate-600">
                          <p>
                            <span className="font-medium text-slate-900">
                              Invoice <span className="font-mono">{invoice.number}</span>
                            </span>
                            : {describeTax(invoice)}, {formatEur(invoice.totalCents)} charged to the card
                            {invoice.customerTaxId ? `, VAT number ${invoice.customerTaxId}` : ""}
                            {invoice.customerCountry ? `, ${invoice.customerCountry}` : ""}. Issued {utc(invoice.issuedAt)}.{" "}
                            {invoice.pdfUrl ? (
                              <a className={LINK} href={invoice.pdfUrl} target="_blank" rel="noopener noreferrer" aria-label={`PDF of invoice ${invoice.number}`}>
                                PDF
                              </a>
                            ) : null}
                            {invoice.pdfUrl && invoice.hostedUrl ? " · " : null}
                            {invoice.hostedUrl ? (
                              <a className={LINK} href={invoice.hostedUrl} target="_blank" rel="noopener noreferrer" aria-label={`Invoice ${invoice.number} at Stripe`}>
                                Stripe page
                              </a>
                            ) : null}
                          </p>
                          <p className="mt-0.5 break-all text-slate-500" data-invoice-hash={invoice.pdfSha256 ?? ""}>
                            SHA-256 of the PDF when it was first recorded
                            {invoice.pdfHashedAt ? ` (${utc(invoice.pdfHashedAt)})` : ""}: <span className="font-mono">{invoice.pdfSha256 ?? "not taken yet, it is taken at the next read"}</span>
                          </p>
                          {invoice.creditNotes.map((note) => (
                            <p key={note.id} className="mt-1" data-credit-note-row={note.number}>
                              <span className="font-medium text-slate-900">
                                Credit note <span className="font-mono">{note.number}</span>
                              </span>
                              : {describeTax({ ...note, taxTreatment: invoice.taxTreatment })}, {formatEur(note.refundCents)} back to the card. Issued{" "}
                              {utc(note.issuedAt)}.{" "}
                              {note.pdfUrl ? (
                                <a className={LINK} href={note.pdfUrl} target="_blank" rel="noopener noreferrer" aria-label={`PDF of credit note ${note.number}`}>
                                  PDF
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
                              <span className="text-xs text-slate-600">The invoice Stripe issues for this top-up is not recorded yet.</span>
                              <button type="submit" className={`${BTN_SECONDARY} px-3 py-1.5 text-xs`}>
                                Fetch the invoice from Stripe
                              </button>
                            </form>
                          ) : (
                            <p className="text-xs text-slate-600">The invoice Stripe issues for this top-up is not recorded yet.</p>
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
      <Pager page={page} pageSize={PAGE_SIZE} total={total} noun="payments" hrefFor={(next) => hrefWith("/admin/payments", { q, status, page: next })} />

      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        <section className={`${CARD} p-5`} aria-labelledby="adjust-heading">
          <h2 id="adjust-heading" className="text-sm font-semibold text-slate-900">Manual adjustment</h2>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            Add credit, or remove credit that is not held for a run. Added credit expires after 42 days like any other. The customer
            gets a notice and a mail with your reason, and sees it in their ledger. You cannot adjust your own account. Above{" "}
            {formatThreshold()} either way the adjustment waits for a second approver with the Admin role, and the customer hears of it when it is applied.
          </p>
          {can("wallet.adjust") ? (
            <form action={adjustWalletAction} className="mt-4 space-y-3">
              <label className="block">
                <span className={FIELD_LABEL}>Customer email</span>
                <input name="email" type="email" required className={`${INPUT} mt-1.5`} placeholder="name@company.com" />
              </label>
              <label className="block">
                <span className={FIELD_LABEL}>Amount in EUR (a minus removes credit)</span>
                <input name="amountEur" required pattern="-?[0-9]+(\.[0-9]{1,2})?" className={`${INPUT} mt-1.5`} placeholder="25.00 or -25.00" />
              </label>
              <label className="block">
                <span className={FIELD_LABEL}>Reason, shown to the customer</span>
                <input name="reason" required minLength={3} maxLength={190} className={`${INPUT} mt-1.5`} placeholder="Goodwill for a delayed run" />
              </label>
              <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>Apply adjustment</button>
            </form>
          ) : (
            <p className="mt-4 text-xs leading-5 text-slate-500">Adjustments need the Ops role or higher.</p>
          )}
        </section>

        <section className={`${CARD} p-5`} aria-labelledby="books-heading">
          <div className="flex items-center justify-between gap-3">
            <h2 id="books-heading" className="text-sm font-semibold text-slate-900">Books check</h2>
            <StatusChip tone={books.differences.length ? "bad" : "good"}>
              {books.differences.length ? `${books.differences.length} wallets differ` : q ? "These wallets add up" : "All wallets add up"}
            </StatusChip>
          </div>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            For each of the {books.wallets} wallets{q ? " of the customers you filtered on" : ""}: the ledger rows must add up to balance
            minus held, and the credit lots must add up to the balance. A wallet listed here needs a look before its next run.
          </p>
          {books.differences.length === 0 ? null : (
            <ul className="mt-4 divide-y divide-slate-100 border-t border-slate-100 text-xs">
              {books.differences.map((row) => (
                <li key={row.userId} className="py-3">
                  <p className="font-medium text-slate-900">{row.email ?? row.userId}</p>
                  <p className={`mt-1 ${LABEL} text-slate-400`}>available / ledger / balance / lots</p>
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
