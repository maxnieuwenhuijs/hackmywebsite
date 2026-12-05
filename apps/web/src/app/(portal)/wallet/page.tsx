import Link from "next/link";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { describeTax } from "@/lib/invoice-core";
import { packageForTier, testLabel } from "@/lib/packages";
import { MIN_TOPUP_CENTS, TOPUP_PRESETS, availableCents, formatSignedEur, formatEur } from "@/lib/pricing";
import { checkRateLimit } from "@/lib/rate-limit";
import { cancelStripeCheckout, paymentProvider, resyncStripePayment } from "@/lib/stripe-payments";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { KEPT_ACTION, walletForDisplay } from "@/lib/wallet";
import { Icon } from "@/components/icon";
import { Explainer } from "@/components/portal/explainer";
import { topUpAction } from "./actions";
import { describeLedgerEntry, describePayment } from "./ledger-text";
import type { StatusTone } from "./ledger-text";

export const dynamic = "force-dynamic";

const LEDGER_PAGE_SIZE = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_CONFIRM_ATTEMPTS = 10;

type Banner = { tone: "good" | "wait" | "neutral" | "bad"; icon: string; text: string };

const BANNER_STYLE: Record<Banner["tone"], string> = {
  good: "border-emerald-200 bg-emerald-50 text-emerald-800",
  wait: "border-blue-200 bg-blue-50 text-blue-800",
  neutral: "border-slate-200 bg-white text-slate-700",
  bad: "border-red-200 bg-red-50 text-red-800",
};

const DOT: Record<StatusTone, string> = {
  green: "bg-emerald-500",
  amber: "bg-amber-500",
  slate: "bg-slate-400",
  red: "bg-red-500",
};

const ERRORS: Record<string, string> = {
  amount: "Enter an amount of at least €50.",
  max: "A single top-up can be at most €100,000.",
  rate: "Too many top-up attempts. Try again in a few minutes.",
  payments: "Payments are not available right now. Nothing was charged.",
  checkout: "We could not start the checkout. Nothing was charged. Try again in a moment.",
  deletion: "Your account is scheduled for deletion, so no credit can be added. Cancel the deletion on your Account page to add credit.",
};

function Chip({ tone, children }: { tone: StatusTone; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600">
      <span className={`h-1.5 w-1.5 rounded-full ${DOT[tone]}`} />
      {children}
    </span>
  );
}

function rawObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * What to tell a customer who comes back from the payment page. The answer comes
 * from the payment row, never from the address alone: "Balance added" is only said
 * when the credit is really there.
 */
async function returnBanner(
  userId: string,
  params: { topup?: string; payment?: string; attempt?: string },
): Promise<{ banner: Banner | null; refreshTo: string | null }> {
  if (params.topup !== "success" && params.topup !== "cancelled") return { banner: null, refreshTo: null };
  const paymentId = typeof params.payment === "string" && params.payment.length <= 64 ? params.payment : null;
  let payment = paymentId
    ? await prisma.payment.findFirst({ where: { id: paymentId, userId } })
    : params.topup === "success"
      ? await prisma.payment.findFirst({
          where: { userId, createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) } },
          orderBy: { createdAt: "desc" },
        })
      : null;
  if (!payment) return { banner: null, refreshTo: null };

  const added: Banner = { tone: "good", icon: "check_circle", text: "Balance added. You can start an assessment now." };
  const cancelled: Banner = { tone: "neutral", icon: "info", text: "Checkout cancelled. Nothing was charged." };

  // Without a payment in the address there is nothing to follow up: only confirm what is already paid.
  if (!paymentId) return { banner: payment.status === "PAID" ? added : null, refreshTo: null };

  // Looking at this page may ask the payment provider about one's own pending payment.
  // That is bounded, so reloading the address cannot be used to hammer the provider.
  const mayAskProvider = () => checkRateLimit({ key: `wallet-provider:${userId}`, limit: 40, windowMs: 10 * 60 * 1000 }).allowed;

  if (params.topup === "cancelled") {
    if (payment.provider === "stripe" && payment.status === "PENDING" && mayAskProvider()) {
      const outcome = await cancelStripeCheckout({ paymentId: payment.id, userId }).catch(() => "unchanged" as const);
      if (outcome === "paid") return { banner: added, refreshTo: null };
      if (outcome === "cancelled") return { banner: cancelled, refreshTo: null };
      return { banner: null, refreshTo: null };
    }
    if (payment.status === "PAID") return { banner: added, refreshTo: null };
    return { banner: payment.status === "FAILED" ? cancelled : null, refreshTo: null };
  }

  if (payment.status === "PENDING" && payment.provider === "stripe" && mayAskProvider()) {
    // The customer can be back before the webhook: ask the provider once per page view.
    await resyncStripePayment(payment.id).catch(() => undefined);
    payment = (await prisma.payment.findFirst({ where: { id: payment.id, userId } })) ?? payment;
  }
  if (payment.status === "PAID") return { banner: added, refreshTo: null };
  if (payment.status === "PENDING") {
    const attempt = Math.max(1, Math.min(MAX_CONFIRM_ATTEMPTS, Number(params.attempt) || 1));
    if (attempt >= MAX_CONFIRM_ATTEMPTS) {
      return {
        banner: {
          tone: "wait",
          icon: "hourglass_top",
          text: "We are still waiting for the payment provider to confirm this payment. You get a notification as soon as the balance is added. Nothing is added before that.",
        },
        refreshTo: null,
      };
    }
    return {
      banner: {
        tone: "wait",
        icon: "hourglass_top",
        text: "Confirming your payment with the payment provider. This page refreshes by itself.",
      },
      refreshTo: `/wallet?topup=success&payment=${encodeURIComponent(payment.id)}&attempt=${attempt + 1}`,
    };
  }
  if (payment.status === "FAILED") {
    return { banner: { tone: "bad", icon: "error", text: "This payment was not completed. Nothing was added to your balance." }, refreshTo: null };
  }
  return { banner: null, refreshTo: null };
}

export default async function WalletPage({
  searchParams,
}: {
  searchParams: Promise<{ topup?: string; payment?: string; attempt?: string; error?: string; ledger?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const provider = paymentProvider();
  const { banner, refreshTo } = await returnBanner(user.id, params);

  // Credit that passed its date is taken off before anything is shown.
  const wallet = await walletForDisplay(user.id);

  const page = Math.max(1, Math.min(10_000, Math.floor(Number(params.ledger)) || 1));
  const now = Date.now();
  const [lots, usedLots, payments, refunds, ledgerCount, ledger, reviews, invoices] = await Promise.all([
    prisma.creditLot.findMany({
      where: { userId: user.id, remainingCents: { gt: 0 } },
      orderBy: [{ expiresAt: "asc" }, { createdAt: "asc" }],
    }),
    prisma.creditLot.count({ where: { userId: user.id, remainingCents: 0 } }),
    prisma.payment.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 10 }),
    prisma.refund.findMany({
      where: { userId: user.id, paymentId: { not: null }, status: { in: ["pending", "succeeded"] } },
      select: { paymentId: true, amountCents: true },
    }),
    prisma.ledgerEntry.count({ where: { userId: user.id } }),
    prisma.ledgerEntry.findMany({
      where: { userId: user.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * LEDGER_PAGE_SIZE,
      take: LEDGER_PAGE_SIZE,
      include: { run: { select: { id: true, host: true } } },
    }),
    prisma.refund.findMany({ where: { userId: user.id, status: "pending_review" }, select: { amountCents: true } }),
    // Stripe's invoices of the card payments, each with the credit notes of its refunds (S3f).
    prisma.invoice.findMany({
      where: { userId: user.id },
      orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
      take: 12,
      include: { creditNotes: { orderBy: { issuedAt: "asc" } } },
    }),
  ]);
  // Payments that paid for one test (test-orders.ts): the history and the invoices name the test.
  const orders = await prisma.testOrder.findMany({
    where: { userId: user.id, paymentId: { in: [...payments.map((payment) => payment.id), ...invoices.map((invoice) => invoice.paymentId)] } },
    select: { paymentId: true, tier: true, host: true },
  });
  const testOf = new Map(
    orders.map((order) => {
      const sold = packageForTier(order.tier);
      return [order.paymentId, sold ? testLabel(sold, order.host) : order.host] as const;
    }),
  );
  const available = availableCents(wallet);
  const pages = Math.max(1, Math.ceil(ledgerCount / LEDGER_PAGE_SIZE));
  // Lots whose date was set when a run gave the credit back (see settleRun in wallet.ts).
  const keptMarks = lots.length
    ? await prisma.auditLog.findMany({ where: { action: KEPT_ACTION, target: { in: lots.map((lot) => `lot:${lot.id}`) } }, select: { target: true } })
    : [];
  const keptLots = new Set(keptMarks.map((mark) => mark.target));
  const refundedByPayment = new Map<string, number>();
  for (const refund of refunds) {
    if (refund.paymentId) refundedByPayment.set(refund.paymentId, (refundedByPayment.get(refund.paymentId) ?? 0) + refund.amountCents);
  }
  const underReview = reviews.reduce((sum, review) => sum + review.amountCents, 0);
  const providerNote =
    provider === "dev"
      ? "Dev payment is enabled."
      : provider === "stripe"
        ? "Secure checkout by Stripe."
        : "Payments are not available right now.";

  return (
    <div>
      {refreshTo ? <meta httpEquiv="refresh" content={`4;url=${refreshTo}`} /> : null}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Wallet</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">Your balance.</h1>
          <p className="mt-2 max-w-xl text-sm leading-6 text-slate-500">
            Top up your balance and start tests from it, each at its fixed price. Your balance also holds what comes back:
            credit from a clean result and what a stopped or partial run did not use. When your balance does not cover a
            price, you pay for that test at checkout. Each credit lot below shows its expiry date.
          </p>
        </div>
      </div>

      <Explainer
        title="Where your money goes"
        open={!wallet || wallet.balanceCents === 0}
        items={[
          {
            icon: "shopping_cart",
            title: "Pay per test",
            text: "Choose a package on New assessment. When your balance does not cover its price, you pay for that test at checkout, excluding VAT, and it gets an invoice of its own.",
          },
          { icon: "lock_clock", title: "Hold", text: "When a run is queued, the price of its package is held. A run can never cost more than that." },
          {
            icon: "undo",
            title: "Release",
            text: "When the run ends, the hold is released and the charge is taken: the price for a completed run, the work done for a partial run or one you stopped. A run that fails on our side costs nothing.",
          },
          {
            icon: "verified",
            title: "Clean result",
            text: "When a run comes back clean, we keep the lower of the charge and €50 and credit the rest back to your balance. A credit above €250 is checked by our team before it is added.",
          },
        ]}
        note={
          <>
            <span className="block">
              <span className="font-medium text-slate-700">What counts as clean.</span> The run completes with a sealed report,
              coverage is complete, no finding of medium severity or higher is confirmed and no finding of high or critical
              severity is suspected. A finding of unknown severity counts as medium, and one of unknown status as confirmed.
            </span>
            <span className="mt-2 block">
              <span className="font-medium text-slate-700">Topping up.</span> A top-up is optional: add credit from €50, excluding
              VAT, and tests start from it. Each top-up can be used for 42 days. What is left of it after that expires.
            </span>
            <span className="mt-2 block">
              <span className="font-medium text-slate-700">When credit expires.</span> Credit expires 42 days after it was added,
              and a charge uses the credit that expires first. Credit that is held for a queued or running run does not expire
              before that run is settled. What comes back from the hold when its 42 days are over, or end within 7 days, stays
              valid for 7 days after the run ended, and you get a notice with that date. Other credit gets a reminder 12 days and
              4 days before it expires.
            </span>
          </>
        }
      />

      {banner ? (
        <div role="status" className={`mt-6 flex gap-3 rounded-[2px] border p-4 text-sm ${BANNER_STYLE[banner.tone]}`}>
          <Icon name={banner.icon} size={18} />
          <p>{banner.text}</p>
        </div>
      ) : null}
      {params.error ? (
        <div role="alert" className={`mt-6 flex gap-3 rounded-[2px] border p-4 text-sm ${BANNER_STYLE.bad}`}>
          <Icon name="error" size={18} />
          <p>{ERRORS[params.error] ?? "That did not work. Nothing was charged."}</p>
        </div>
      ) : null}
      {underReview > 0 ? (
        <div className={`mt-6 flex gap-3 rounded-[2px] border p-4 text-sm ${BANNER_STYLE.neutral}`}>
          <Icon name="fact_check" size={18} />
          <p>A clean result credit of {formatEur(underReview)} is being checked by our team. You get a notification when it is decided.</p>
        </div>
      ) : null}

      <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_380px]">
        <section className="space-y-6">
          <div className="rounded-[2px] border border-slate-200 bg-white p-6">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Available now</p>
                <p className="mt-2 text-4xl font-semibold tracking-tight text-slate-900">{formatEur(available)}</p>
              </div>
              <div className="text-right text-xs text-slate-500">
                <p>Balance {formatEur(wallet?.balanceCents || 0)}</p>
                <p className="mt-1">Held {formatEur(wallet?.heldCents || 0)}</p>
              </div>
            </div>
            <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
              <Link className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`} href="/assessments/new">
                Choose a package
                <Icon name="arrow_forward" size={16} />
              </Link>
              <p className="text-xs leading-5 text-slate-500">A test starts from your balance when that covers the price. Otherwise you pay for it at checkout.</p>
            </div>
            <p className="mt-6 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Top up, optional</p>
            {provider === "stripe" ? (
              <p className="mt-2 text-xs leading-5 text-slate-500" data-vat-note>
                Amounts exclude VAT. Where VAT applies, Stripe adds it at checkout, and your balance gets the amount you choose.
              </p>
            ) : null}
            <div className="mt-3 flex flex-wrap gap-2">
              {TOPUP_PRESETS.map((cents) => (
                <form key={cents} action={topUpAction}>
                  <input type="hidden" name="amountCents" value={cents} />
                  <button
                    className="rounded-[2px] border border-slate-300 px-4 py-2.5 font-mono text-sm text-slate-700 hover:border-slate-500 disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:border-slate-300"
                    type="submit"
                    disabled={provider === "none"}
                  >
                    Add {formatEur(cents)}
                  </button>
                </form>
              ))}
            </div>
            <form action={topUpAction} className="mt-4 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-4">
              <label className="block">
                <span className="text-xs font-medium text-slate-700">
                  Custom amount (EUR){provider === "stripe" ? ", excluding VAT" : ""}
                </span>
                <input
                  name="amountEur"
                  type="number"
                  min={MIN_TOPUP_CENTS / 100}
                  max={100_000}
                  step="1"
                  placeholder="250"
                  className="mt-1.5 w-40 rounded-[2px] border border-slate-300 px-3 py-2.5 text-sm outline-none focus:border-blue-700"
                  required
                  disabled={provider === "none"}
                />
              </label>
              <button className={`${BTN_SECONDARY} px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:text-slate-400`} type="submit" disabled={provider === "none"}>
                Add balance
              </button>
              <span className="pb-2 text-xs text-slate-500">Minimum €50. {providerNote}</span>
            </form>
            {provider === "stripe" ? (
              <p className="mt-3 text-xs leading-5 text-slate-500">
                Stripe issues an invoice for every payment, a test or a top-up, listed under Invoices. A business can enter its VAT
                number at checkout.
              </p>
            ) : null}
          </div>

          <div className="rounded-[2px] border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 className="text-sm font-semibold text-slate-900">Credit lots</h2>
              <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">42 day expiry</span>
            </div>
            {lots.length === 0 ? (
              <p className="px-5 py-8 text-sm text-slate-500">{usedLots > 0 ? "All credit is used up." : "No credit lots yet."}</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {lots.map((lot) => {
                  const msLeft = lot.expiresAt.getTime() - now;
                  const daysLeft = Math.max(1, Math.ceil(msLeft / DAY_MS));
                  const kept = keptLots.has(`lot:${lot.id}`);
                  return (
                    <div key={lot.id} className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
                      <div>
                        <p className="font-medium text-slate-900">{formatEur(lot.remainingCents)} left</p>
                        <p className="text-xs text-slate-500">
                          {kept ? "came back from a run, valid 7 days from then" : `from ${formatEur(lot.cents)}`} · {lot.source}
                        </p>
                      </div>
                      <div className="text-right">
                        {msLeft > 0 ? (
                          <p className="text-xs text-slate-500">expires {lot.expiresAt.toLocaleDateString("en-GB")}</p>
                        ) : (
                          <p className="text-xs text-slate-500">past its date since {lot.expiresAt.toLocaleDateString("en-GB")}</p>
                        )}
                        {msLeft <= 0 ? (
                          <p className="mt-1"><Chip tone="slate">kept for your active run</Chip></p>
                        ) : daysLeft <= 12 ? (
                          <p className="mt-1"><Chip tone="amber">{daysLeft} {daysLeft === 1 ? "day" : "days"} left</Chip></p>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-[2px] border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 className="text-sm font-semibold text-slate-900">Ledger</h2>
              <span className="text-xs text-slate-500">
                {ledgerCount === 0 ? "" : `${ledgerCount} ${ledgerCount === 1 ? "entry" : "entries"}, newest first`}
              </span>
            </div>
            {ledger.length === 0 ? (
              <p className="px-5 py-8 text-sm text-slate-500">{ledgerCount === 0 ? "No transactions yet." : "No entries on this page."}</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {ledger.map((entry) => (
                  <div key={entry.id} className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{entry.kind}</p>
                      <p className="mt-1 font-medium text-slate-900">{describeLedgerEntry(entry)}</p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {entry.createdAt.toLocaleString("en-GB")}
                        {entry.run ? (
                          <>
                            {" · "}
                            <Link className="text-blue-700 hover:underline" href={`/assessments/${entry.run.id}`}>
                              run for {entry.run.host}
                            </Link>
                          </>
                        ) : null}
                        {" · "}available after {formatEur(entry.balanceAfterCents)}
                      </p>
                    </div>
                    <p className={entry.amountCents >= 0 ? "shrink-0 font-mono text-emerald-700" : "shrink-0 font-mono text-slate-600"}>
                      {formatSignedEur(entry.amountCents)}
                    </p>
                  </div>
                ))}
              </div>
            )}
            {pages > 1 ? (
              <nav aria-label="Ledger pages" className="flex items-center justify-between border-t border-slate-200 px-5 py-3 text-xs text-slate-500">
                <span>Page {page} of {pages}</span>
                <span className="flex gap-4">
                  {page > 1 ? (
                    <Link className="text-blue-700 hover:underline" href={page === 2 ? "/wallet" : `/wallet?ledger=${page - 1}`}>Newer</Link>
                  ) : null}
                  {page < pages ? (
                    <Link className="text-blue-700 hover:underline" href={`/wallet?ledger=${page + 1}`}>Older</Link>
                  ) : null}
                </span>
              </nav>
            ) : null}
          </div>
        </section>

        <aside className="space-y-4">
          <div className="rounded-[2px] border border-slate-200 bg-white p-5">
            <Icon name="help" size={20} className="text-blue-700" />
            <h2 className="mt-3 text-sm font-semibold text-slate-900">Questions about a charge?</h2>
            <p className="mt-2 text-sm leading-6 text-slate-500">
              Every payment, top-up, hold, release, charge and refund is in the ledger, with a link to its run. The amounts add up to
              what is available. If something does not add up, email{" "}
              <a className="text-blue-700 hover:underline" href="mailto:hello@hackmywebsite.ai">hello@hackmywebsite.ai</a>{" "}
              and we will look at it with you.
            </p>
          </div>
          <div className="rounded-[2px] border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-900">Payment history</h2>
            {payments.length === 0 ? <p className="mt-2 text-sm text-slate-500">No payments yet.</p> : (
              <div className="mt-3 space-y-3">
                {payments.map((payment) => {
                  const status = describePayment(payment, refundedByPayment.get(payment.id) ?? 0);
                  const raw = rawObject(payment.raw);
                  const receipt = payment.invoiceUrl || (typeof raw.receiptUrl === "string" ? raw.receiptUrl : null);
                  const checkoutUrl = payment.status === "PENDING" && typeof raw.checkoutUrl === "string" ? raw.checkoutUrl : null;
                  return (
                    <div key={payment.id} className="text-xs" data-payment-for={testOf.get(payment.id) ?? "balance"}>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-slate-500">
                          {testOf.has(payment.id) ? `${testOf.get(payment.id)} · ` : ""}
                          {payment.provider} · {payment.createdAt.toLocaleDateString("en-GB")}
                        </span>
                        <span className="font-mono text-slate-700">{formatEur(payment.amountCents)}</span>
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-3">
                        <Chip tone={status.tone}>{status.label}</Chip>
                        {receipt ? (
                          <a className="text-blue-700 hover:underline" href={receipt} target="_blank" rel="noopener noreferrer">Receipt</a>
                        ) : checkoutUrl ? (
                          <a className="text-blue-700 hover:underline" href={checkoutUrl}>Finish payment</a>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          <div className="rounded-[2px] border border-slate-200 bg-white p-5" data-invoices={invoices.length}>
            <h2 className="text-sm font-semibold text-slate-900">Invoices</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              Stripe issues an invoice for every card payment, one per test or top-up, and a credit note for every refund to your
              card. The total includes VAT where it applies; your balance shows the amount without it.
            </p>
            {invoices.length === 0 ? (
              <p className="mt-2 text-sm text-slate-500">No invoices yet.</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {invoices.map((invoice) => (
                  <li key={invoice.id} className="text-xs" data-invoice={invoice.number}>
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-mono text-slate-700">{invoice.number}</span>
                      <span className="font-mono text-slate-700">{formatEur(invoice.totalCents)}</span>
                    </div>
                    <p className="mt-0.5 text-slate-500">
                      {testOf.has(invoice.paymentId) ? `${testOf.get(invoice.paymentId)} · ` : ""}
                      {invoice.issuedAt.toLocaleDateString("en-GB")} · {describeTax(invoice)}
                    </p>
                    <p className="mt-1 flex gap-3">
                      {invoice.hostedUrl ? (
                        <a className="text-blue-700 hover:underline" href={invoice.hostedUrl} target="_blank" rel="noopener noreferrer" aria-label={`View invoice ${invoice.number}`}>
                          View
                        </a>
                      ) : null}
                      {invoice.pdfUrl ? (
                        <a className="text-blue-700 hover:underline" href={invoice.pdfUrl} target="_blank" rel="noopener noreferrer" aria-label={`PDF of invoice ${invoice.number}`}>
                          PDF
                        </a>
                      ) : null}
                    </p>
                    {invoice.creditNotes.map((note) => (
                      <div key={note.id} className="mt-2 border-l-2 border-slate-200 pl-2" data-credit-note={note.number}>
                        <div className="flex items-center justify-between gap-3">
                          <span className="font-mono text-slate-700">{note.number}</span>
                          <span className="font-mono text-slate-700">{formatEur(note.totalCents)}</span>
                        </div>
                        <p className="mt-0.5 text-slate-500">
                          Credit note, {note.issuedAt.toLocaleDateString("en-GB")} · {describeTax({ ...note, taxTreatment: invoice.taxTreatment })}, back to
                          your card
                          {note.pdfUrl ? (
                            <>
                              {" · "}
                              <a className="text-blue-700 hover:underline" href={note.pdfUrl} target="_blank" rel="noopener noreferrer" aria-label={`PDF of credit note ${note.number}`}>
                                PDF
                              </a>
                            </>
                          ) : null}
                        </p>
                      </div>
                    ))}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
