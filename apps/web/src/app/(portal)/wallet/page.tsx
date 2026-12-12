import Link from "next/link";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { describeTax } from "@/lib/invoice-core";
import { CLEAN_REVIEW_THRESHOLD_CENTS, MAX_TOPUP_CENTS, MIN_TOPUP_CENTS, TOPUP_PRESETS, availableCents, cleanFeeCents } from "@/lib/pricing";
import { checkRateLimit } from "@/lib/rate-limit";
import { cancelStripeCheckout, paymentProvider, resyncStripePayment } from "@/lib/stripe-payments";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { supportEmail } from "@/lib/email-sender";
import { KEPT_ACTION, walletForDisplay } from "@/lib/wallet";
import { ChatLink } from "@/components/chat/chat-link";
import { Icon } from "@/components/icon";
import { IconLines, MoreInfo } from "@/components/portal/more-info";
import { storedTestText, testText } from "../run-status";
import { topUpAction } from "./actions";
import { describeLedgerEntry, describePayment } from "./ledger-text";
import type { StatusTone } from "./ledger-text";
import { getI18n } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";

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

/** The sources with a label in portal.wallet.lotSource. */
const LOT_SOURCES = ["stripe", "dev", "mock", "clean_credit", "refund_reversal", "dispute_won", "adjustment"];
const ERRORS = ["amount", "max", "rate", "payments", "checkout", "deletion"];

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
  t: Translate,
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

  const added: Banner = { tone: "good", icon: "check_circle", text: t("banner.added") };
  const cancelled: Banner = { tone: "neutral", icon: "info", text: t("banner.cancelled") };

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
          text: t("banner.stillWaiting"),
        },
        refreshTo: null,
      };
    }
    return {
      banner: {
        tone: "wait",
        icon: "hourglass_top",
        text: t("banner.confirming"),
      },
      refreshTo: `/wallet?topup=success&payment=${encodeURIComponent(payment.id)}&attempt=${attempt + 1}`,
    };
  }
  if (payment.status === "FAILED") {
    return { banner: { tone: "bad", icon: "error", text: t("banner.failed") }, refreshTo: null };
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
  const { t, f } = await getI18n("portal.wallet");
  const tAll = (await getI18n()).t;
  const formatEur = f.eur;
  const formatSignedEur = (cents: number) => (cents > 0 ? `+${f.eur(cents)}` : f.eur(cents));
  // Whole-euro amounts in sentences ("€50"), written the locale's way.
  const whole = (cents: number) => new Intl.NumberFormat(f.intl, { style: "currency", currency: "EUR", minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(cents / 100);
  const amounts = { min: whole(MIN_TOPUP_CENTS), max: whole(MAX_TOPUP_CENTS), keep: whole(cleanFeeCents("RECON")), review: whole(CLEAN_REVIEW_THRESHOLD_CENTS) };
  const taxI18n = { t: (key: string, values?: Record<string, string>) => tAll(`tax.${key}`, values), eur: f.eur };
  const ledgerI18n = {
    t: (key: string, values?: Record<string, string | number>) => t(`ledger.${key}`, values),
    eur: f.eur,
    intl: f.intl,
    test: (stored: string) => storedTestText(tAll, stored),
  };
  // Where credit or a payment came from: "Card payment". A source without a label shows as stored.
  const sourceText = (source: string) => (LOT_SOURCES.includes(source) ? t(`lotSource.${source}`) : source);
  const { banner, refreshTo } = await returnBanner(user.id, params, t);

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
  const testOf = new Map(orders.map((order) => [order.paymentId, testText(tAll, order.tier, order.host)] as const));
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
      ? t("providerDev")
      : provider === "stripe"
        ? t("providerStripe")
        : t("providerNone");

  return (
    <div>
      {refreshTo ? <meta httpEquiv="refresh" content={`4;url=${refreshTo}`} /> : null}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">{t("title")}</h1>
        </div>
      </div>

      {/* The answer to what was just done (a checkout, a top-up form) stands right under the title; the top-up follows. */}
      {banner ? (
        <div role="status" className={`mt-6 flex gap-3 rounded-[2px] border p-4 text-sm ${BANNER_STYLE[banner.tone]}`}>
          <Icon name={banner.icon} size={18} />
          <p>{banner.text}</p>
        </div>
      ) : null}
      {params.error ? (
        <div role="alert" className={`mt-6 flex gap-3 rounded-[2px] border p-4 text-sm ${BANNER_STYLE.bad}`}>
          <Icon name="error" size={18} />
          <p>{ERRORS.includes(params.error) ? (params.error === "amount" || params.error === "max" ? t(`amounts.error${params.error === "amount" ? "Amount" : "Max"}`, amounts) : t(`errors.${params.error}`)) : t("errors.generic")}</p>
        </div>
      ) : null}
      {underReview > 0 ? (
        <div className={`mt-6 flex gap-3 rounded-[2px] border p-4 text-sm ${BANNER_STYLE.neutral}`}>
          <Icon name="fact_check" size={18} />
          <p>{t("underReview", { amount: formatEur(underReview) })}</p>
        </div>
      ) : null}

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_380px]">
        <section className="space-y-6">
          {/* The main action of the page: what is available, and a top-up. */}
          <div className="rounded-[2px] border border-slate-200 bg-white p-6">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{t("availableNow")}</p>
                <p className="mt-2 text-4xl font-semibold tracking-tight text-slate-900">{formatEur(available)}</p>
              </div>
              <div className="text-right text-xs text-slate-500">
                <p>{t("balance", { amount: formatEur(wallet?.balanceCents || 0) })}</p>
                <p className="mt-1">{t("held", { amount: formatEur(wallet?.heldCents || 0) })}</p>
              </div>
            </div>
            <p className="mt-6 flex items-center gap-2 border-t border-slate-100 pt-4 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
              <Icon name="add_card" size={16} className="text-blue-700" />
              {t("topupOptional")}
            </p>
            {provider === "stripe" ? (
              <p className="mt-2 flex items-start gap-2 text-xs leading-5 text-slate-500" data-vat-note>
                <Icon name="receipt" size={15} className="mt-0.5 shrink-0 text-blue-700" />
                <span>{t("vatNote")}</span>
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
                    {t("add", { amount: formatEur(cents) })}
                  </button>
                </form>
              ))}
            </div>
            <form action={topUpAction} className="mt-4 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-4">
              <label className="block">
                <span className="text-xs font-medium text-slate-700">
                  {provider === "stripe" ? t("customAmountVat") : t("customAmount")}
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
              <button className={`${BTN_PRIMARY} px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-50`} type="submit" disabled={provider === "none"}>
                {t("addBalance")}
              </button>
              <span className="pb-2 text-xs text-slate-500">{t("minimum", { amount: formatEur(MIN_TOPUP_CENTS).replace(/[.,]00(?=\D*$)/, "") })} {providerNote}</span>
            </form>
            {provider === "stripe" ? (
              <IconLines className="mt-3" lines={[["receipt_long", t("stripeInvoiceNote")]]} />
            ) : null}
            <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
              <Link className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} href="/assessments/new">
                {t("choosePackage")}
                <Icon name="arrow_forward" size={16} />
              </Link>
              <p className="text-xs leading-5 text-slate-500">{t("payWhenStart")}</p>
            </div>
          </div>

          {/* Where the money goes, in full: closed, one click away. */}
          <MoreInfo label={t("explainer.title")}>
            <p>{t("intro")}</p>
            <IconLines
              className="mt-3"
              lines={[
                ["shopping_cart", <><span className="font-medium text-slate-900">{t("explainer.payTitle")}</span>: {t("explainer.payText")}</>],
                ["lock_clock", <><span className="font-medium text-slate-900">{t("explainer.holdTitle")}</span>: {t("explainer.holdText")}</>],
                ["undo", <><span className="font-medium text-slate-900">{t("explainer.releaseTitle")}</span>: {t("explainer.releaseText")}</>],
                ["verified", <><span className="font-medium text-slate-900">{t("explainer.cleanTitle")}</span>: {t("amounts.cleanText", amounts)}</>],
              ]}
            />
            <p className="mt-3 border-t border-slate-200 pt-3">
              <span className="font-medium text-slate-700">{t("explainer.cleanRuleTitle")}</span> {t("explainer.cleanRule")}
            </p>
            <p className="mt-2">
              <span className="font-medium text-slate-700">{t("explainer.topupTitle")}</span> {t("amounts.topup", amounts)}
            </p>
            <p className="mt-2">
              <span className="font-medium text-slate-700">{t("explainer.expiryTitle")}</span> {t("explainer.expiry")}
            </p>
          </MoreInfo>

          <div className="rounded-[2px] border border-slate-200 bg-white">
            <div className="flex items-center gap-2 border-b border-slate-200 px-5 py-4">
              <Icon name="toll" size={17} className="shrink-0 text-blue-700" />
              <h2 className="text-sm font-semibold text-slate-900">{t("creditLots")}</h2>
              <span className="ml-auto text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{t("expiryLabel")}</span>
            </div>
            {lots.length === 0 ? (
              <p className="px-5 py-8 text-sm text-slate-500">{usedLots > 0 ? t("allUsed") : t("noLots")}</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {lots.map((lot) => {
                  const msLeft = lot.expiresAt.getTime() - now;
                  const daysLeft = Math.max(1, Math.ceil(msLeft / DAY_MS));
                  const kept = keptLots.has(`lot:${lot.id}`);
                  return (
                    <div key={lot.id} className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
                      <div>
                        <p className="font-medium text-slate-900">{t("left", { amount: formatEur(lot.remainingCents) })}</p>
                        <p className="text-xs text-slate-500">
                          {kept ? t("keptLot") : t("fromAmount", { amount: formatEur(lot.cents) })} · {sourceText(lot.source)}
                        </p>
                      </div>
                      <div className="text-right">
                        {msLeft > 0 ? (
                          <p className="text-xs text-slate-500">{t("expires", { date: lot.expiresAt.toLocaleDateString(f.intl) })}</p>
                        ) : (
                          <p className="text-xs text-slate-500">{t("pastDate", { date: lot.expiresAt.toLocaleDateString(f.intl) })}</p>
                        )}
                        {msLeft <= 0 ? (
                          <p className="mt-1"><Chip tone="slate">{t("keptForRun")}</Chip></p>
                        ) : daysLeft <= 12 ? (
                          <p className="mt-1"><Chip tone="amber">{t("daysLeft", { count: daysLeft })}</Chip></p>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-[2px] border border-slate-200 bg-white">
            <div className="flex items-center gap-2 border-b border-slate-200 px-5 py-4">
              <Icon name="list_alt" size={17} className="shrink-0 text-blue-700" />
              <h2 className="text-sm font-semibold text-slate-900">{t("ledgerTitle")}</h2>
              <span className="ml-auto text-xs text-slate-500">
                {ledgerCount === 0 ? "" : t("entries", { count: ledgerCount })}
              </span>
            </div>
            {ledger.length === 0 ? (
              <p className="px-5 py-8 text-sm text-slate-500">{ledgerCount === 0 ? t("noTransactions") : t("noEntriesPage")}</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {ledger.map((entry) => (
                  <div key={entry.id} className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{t(`entryKind.${entry.kind}`)}</p>
                      <p className="mt-1 font-medium text-slate-900">{describeLedgerEntry(entry, ledgerI18n)}</p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {entry.createdAt.toLocaleString(f.intl)}
                        {entry.run ? (
                          <>
                            {" · "}
                            <Link className="text-blue-700 hover:underline" href={`/assessments/${entry.run.id}`}>
                              {t("runFor", { host: entry.run.host })}
                            </Link>
                          </>
                        ) : null}
                        {" · "}{t("availableAfter", { amount: formatEur(entry.balanceAfterCents) })}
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
              <nav aria-label={t("ledgerPages")} className="flex items-center justify-between border-t border-slate-200 px-5 py-3 text-xs text-slate-500">
                <span>{t("page", { page, pages })}</span>
                <span className="flex gap-4">
                  {page > 1 ? (
                    <Link className="text-blue-700 hover:underline" href={page === 2 ? "/wallet" : `/wallet?ledger=${page - 1}`}>{t("newer")}</Link>
                  ) : null}
                  {page < pages ? (
                    <Link className="text-blue-700 hover:underline" href={`/wallet?ledger=${page + 1}`}>{t("older")}</Link>
                  ) : null}
                </span>
              </nav>
            ) : null}
          </div>
        </section>

        <aside className="space-y-4">
          <div className="rounded-[2px] border border-slate-200 bg-white p-5">
            <Icon name="help" size={20} className="text-blue-700" />
            <h2 className="mt-3 text-sm font-semibold text-slate-900">{t("questionsTitle")}</h2>
            <p className="mt-2 text-sm leading-6 text-slate-500">
              {t("questionsBefore")}{" "}
              <a className="text-blue-700 hover:underline" href={`mailto:${supportEmail()}`}>{supportEmail()}</a>{" "}
              {t("questionsAfter")}
            </p>
            <ChatLink customer className={`${BTN_SECONDARY} mt-3 px-3 py-2 text-xs`}>
              <Icon name="forum" size={16} className="text-blue-700" />
              {tAll("chat.title")}
            </ChatLink>
          </div>
          <div className="rounded-[2px] border border-slate-200 bg-white p-5">
            <Icon name="payments" size={20} className="text-blue-700" />
            <h2 className="mt-3 text-sm font-semibold text-slate-900">{t("paymentHistory")}</h2>
            {payments.length === 0 ? <p className="mt-2 text-sm text-slate-500">{t("noPayments")}</p> : (
              <div className="mt-3 space-y-3">
                {payments.map((payment) => {
                  const status = describePayment(payment, refundedByPayment.get(payment.id) ?? 0, ledgerI18n);
                  const raw = rawObject(payment.raw);
                  const receipt = payment.invoiceUrl || (typeof raw.receiptUrl === "string" ? raw.receiptUrl : null);
                  const checkoutUrl = payment.status === "PENDING" && typeof raw.checkoutUrl === "string" ? raw.checkoutUrl : null;
                  return (
                    <div key={payment.id} className="text-xs" data-payment-for={testOf.get(payment.id) ?? "balance"}>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-slate-500">
                          {testOf.has(payment.id) ? `${testOf.get(payment.id)} · ` : ""}
                          {sourceText(payment.provider)} · {payment.createdAt.toLocaleDateString(f.intl)}
                        </span>
                        <span className="font-mono text-slate-700">{formatEur(payment.amountCents)}</span>
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-3">
                        <Chip tone={status.tone}>{status.label}</Chip>
                        {receipt ? (
                          <a className="text-blue-700 hover:underline" href={receipt} target="_blank" rel="noopener noreferrer">{t("receipt")}</a>
                        ) : checkoutUrl ? (
                          <a className="text-blue-700 hover:underline" href={checkoutUrl}>{t("finishPayment")}</a>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          <div className="rounded-[2px] border border-slate-200 bg-white p-5" data-invoices={invoices.length}>
            <Icon name="receipt_long" size={20} className="text-blue-700" />
            <h2 className="mt-3 text-sm font-semibold text-slate-900">{t("invoicesTitle")}</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              {t("invoicesIntro")}
            </p>
            {invoices.length === 0 ? (
              <p className="mt-2 text-sm text-slate-500">{t("noInvoices")}</p>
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
                      {invoice.issuedAt.toLocaleDateString(f.intl)} · {describeTax(invoice, taxI18n)}
                    </p>
                    <p className="mt-1 flex gap-3">
                      {invoice.hostedUrl ? (
                        <a className="text-blue-700 hover:underline" href={invoice.hostedUrl} target="_blank" rel="noopener noreferrer" aria-label={t("viewInvoice", { number: invoice.number })}>
                          {t("view")}
                        </a>
                      ) : null}
                      {invoice.pdfUrl ? (
                        <a className="text-blue-700 hover:underline" href={invoice.pdfUrl} target="_blank" rel="noopener noreferrer" aria-label={t("pdfInvoice", { number: invoice.number })}>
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
                          {t("creditNote", { date: note.issuedAt.toLocaleDateString(f.intl), tax: describeTax({ ...note, taxTreatment: invoice.taxTreatment }, taxI18n) })}
                          {note.pdfUrl ? (
                            <>
                              {" · "}
                              <a className="text-blue-700 hover:underline" href={note.pdfUrl} target="_blank" rel="noopener noreferrer" aria-label={t("pdfCreditNote", { number: note.number })}>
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
