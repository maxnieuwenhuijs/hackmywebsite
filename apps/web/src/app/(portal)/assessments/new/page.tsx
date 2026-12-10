import Link from "next/link";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { ASSESSMENT_TIERS, availableWalletCents, durationBand } from "@/lib/assessments";
import { AUTHORIZATION_VERSION, DEEP_AUTHORIZATION, STANDARD_AUTHORIZATION } from "@/lib/authorization";
import { AGREEMENT_DOCS, legalText } from "@/lib/legal";
import { ON_REQUEST, PACKAGES } from "@/lib/packages";
import { CLEAN_FEE_CENTS, ELITE_CLEAN_FEE_CENTS } from "@/lib/pricing";
import type { PackageTier } from "@/lib/packages";
import { getI18n } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { priceLabelText, priceText } from "../../run-status";
import { supportEmail } from "@/lib/email-sender";
import { holdHost, holdIndex, queueSnapshot } from "@/lib/queue";
import { reportKeyFor } from "@/lib/run-lifecycle";
import { paymentProvider } from "@/lib/stripe-payments";
import { walletForDisplay } from "@/lib/wallet";
import { Icon } from "@/components/icon";
import { BTN_PRIMARY } from "@/lib/ui";
import { IconLines, MoreInfo } from "@/components/portal/more-info";
import { ReportLanguageField } from "@/components/portal/report-language";
import { createAssessmentAction } from "../actions";
import { AllowlistNote, publishedScannerRanges } from "../allowlist-note";

export const dynamic = "force-dynamic";

const ERROR_KEYS = new Set(["tier", "consent", "consent-deep", "statement", "balance", "domain", "expired", "key", "hold", "hold-domain", "rate", "failed", "checkout", "payments", "deletion"]);

/** The radio of each package carries a class, so the form shows the button of the package that is chosen (CSS only). */
const RADIO_CLASS: Record<PackageTier, string> = { RECON: "pkg-recon", PENTEST: "pkg-pentest", DEEP: "tier-deep" };
const SHOW_WHEN_CHOSEN: Record<PackageTier, string> = {
  RECON: "hidden group-has-[.pkg-recon:checked]:inline-flex",
  PENTEST: "hidden group-has-[.pkg-pentest:checked]:inline-flex",
  DEEP: "hidden group-has-[.tier-deep:checked]:inline-flex",
};

function Requirement({ done, title, text, href, action, t }: { done: boolean; title: string; text: string; href: string; action: string; t: Translate }) {
  return (
    <div className="rounded-[2px] border border-slate-200 bg-white p-5">
      <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
        <span className={`h-1.5 w-1.5 rounded-full ${done ? "bg-emerald-500" : "bg-amber-400"}`} />
        {done ? t("ready") : t("needed")}
      </p>
      <p className="mt-3 text-sm font-semibold text-slate-900">{title}</p>
      <p className="mt-1 text-sm leading-6 text-slate-500">{text}</p>
      {done ? null : (
        <Link className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href={href}>
          {action} <Icon name="arrow_forward" size={15} />
        </Link>
      )}
    </div>
  );
}

export default async function NewAssessmentPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; premium?: string }>;
}) {
  const user = await requireUser();
  const { locale, t, f } = await getI18n("portal.newTest");
  const tAll = (await getI18n()).t;
  const more = tAll("portal.explainer.more");
  const params = await searchParams;
  const now = new Date();
  const [wallet, domains, key, queue, holds, published] = await Promise.all([
    // The figure the wallet page shows: credit that passed its date is taken off first.
    walletForDisplay(user.id),
    prisma.domain.findMany({
      where: { userId: user.id, status: "VERIFIED", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      orderBy: { hostname: "asc" },
    }),
    reportKeyFor(user.id),
    queueSnapshot(),
    holdIndex(),
    // A published range is something to allowlist before queueing: then the note is open.
    publishedScannerRanges(),
  ]);
  // Contract D8: an account or a domain under an open hold cannot queue (the action refuses it too).
  const underReview = holds.users.has(user.id);
  const reviewedHost = (hostname: string) => holds.hosts.has(holdHost(hostname));
  const freeDomains = domains.filter((domain) => !reviewedHost(domain.hostname));
  const available = availableWalletCents(wallet);
  const provider = paymentProvider();
  // No balance is needed: a test that the balance does not cover is paid for at checkout.
  const canStart = domains.length > 0 && Boolean(key);
  // An account under review reads the sentence once, in the notice that replaces the form.
  const error = params.error && !(underReview && params.error === "hold") ? (ERROR_KEYS.has(params.error) ? t(`errors.${params.error}`) : t("errors.generic")) : null;
  const waiting = queue.line.length + queue.working.length;
  const support = supportEmail();
  // What each package costs when nothing is found, for the note under the packages.
  const cleanNote = (fees: Record<PackageTier, number>) =>
    tAll("packages.cleanNote", { fees: PACKAGES.map(({ tier }) => `${tAll(`packages.${tier}.name`)} ${priceText(f, fees[tier])}`).join(" · ") });
  const quoteHref = `mailto:${support}?subject=${encodeURIComponent(ON_REQUEST.mailSubject)}`;

  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">{t("title")}</h1>

      {error ? (
        <div className="mt-6 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-700" role="alert">
          <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" />
          {error}
        </div>
      ) : null}

      {underReview ? (
        <div className="mt-8 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white p-5 text-sm leading-6 text-slate-700" role="status" data-under-review="account">
          <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
          <div>
            <p className="font-medium text-slate-900">{t("errors.hold")}</p>
            <p className="mt-1 text-slate-600">
              {t("reviewBody")}{" "}
              <a className="text-blue-700 hover:underline" href={`mailto:${support}`}>
                {support}
              </a>
              .
            </p>
          </div>
        </div>
      ) : !canStart ? (
        <>
          <p className="mt-6 flex max-w-2xl items-start gap-2 text-sm leading-6 text-slate-700">
            <Icon name="checklist" size={18} className="mt-0.5 shrink-0 text-blue-700" />
            <span>{t("needsTwo")}</span>
          </p>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Requirement
              done={domains.length > 0}
              title={t("reqDomain.title")}
              text={t("reqDomain.text")}
              href="/domains"
              action={t("reqDomain.action")}
              t={t}
            />
            <Requirement
              done={Boolean(key)}
              title={t("reqKey.title")}
              text={t("reqKey.text")}
              href="/report-key"
              action={t("reqKey.action")}
              t={t}
            />
          </div>
          <MoreInfo className="mt-4" label={more}>
            {t("needsWhy")}
          </MoreInfo>
        </>
      ) : (
        <form action={createAssessmentAction} className="group mt-6 space-y-6" data-new-test>
          <input type="hidden" name="statementVersion" value={AUTHORIZATION_VERSION} />

          <section className="rounded-[2px] border border-slate-200 bg-white p-5 sm:p-6">
            <h2 className="text-sm font-semibold text-slate-900">{t("target")}</h2>
            <IconLines className="mt-2" lines={[["verified_user", t("targetNote")]]} />
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {domains.map((domain) => {
                const reviewed = reviewedHost(domain.hostname);
                return (
                  <label
                    key={domain.id}
                    className={`flex items-center gap-3 rounded-[2px] border border-slate-200 p-3 text-sm has-[:checked]:border-blue-700 has-[:checked]:bg-blue-50 ${reviewed ? "bg-slate-50" : "cursor-pointer"}`}
                  >
                    <input
                      type="radio"
                      name="domainId"
                      value={domain.id}
                      required
                      disabled={reviewed}
                      defaultChecked={!reviewed && freeDomains.length === 1}
                    />
                    <span>
                      <span className="block font-medium text-slate-900">{domain.hostname}</span>
                      <span className="block text-xs text-slate-500">
                        {reviewed
                          ? t("domainReviewed")
                          : t("proofUntil", { date: domain.expiresAt ? f.date(domain.expiresAt) : t("furtherNotice") })}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
            <MoreInfo className="mt-4 border-t border-slate-100 pt-4" label={tAll("portal.run.source")} open={published.length > 0}>
              <AllowlistNote />
            </MoreInfo>
          </section>

          <section className="rounded-[2px] border border-slate-200 bg-white p-5 sm:p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900">{t("package")}</h2>
              <p className="text-xs text-slate-500" data-available={available}>
                {t("balance", { amount: f.eur(available) })}
              </p>
            </div>
            <IconLines className="mt-2" lines={[["sell", t("priceLine")]]} />
            <div className="mt-4 grid gap-3 lg:grid-cols-2 xl:grid-cols-4">
              {PACKAGES.map((entry) => {
                const tier = ASSESSMENT_TIERS.find((candidate) => candidate.id === entry.tier);
                return (
                  <label
                    key={entry.tier}
                    className="flex cursor-pointer flex-col rounded-[2px] border border-slate-200 p-4 has-[:checked]:border-blue-700 has-[:checked]:bg-blue-50"
                    data-package={entry.tier}
                  >
                    <input type="radio" name="tier" value={entry.tier} required defaultChecked={entry.tier === "PENTEST"} className={RADIO_CLASS[entry.tier]} />
                    <span className="mt-2 flex items-baseline justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900">{tAll(`packages.${entry.tier}.name`)}</span>
                      <span className="font-mono text-sm text-slate-900">
                        <span className="group-has-[.elite-check:checked]:hidden" data-price={entry.priceCents}>
                          {priceLabelText(tAll, f, entry)}
                        </span>
                        <span className="hidden group-has-[.elite-check:checked]:inline" data-elite-price={entry.premium?.priceCents}>
                          {priceLabelText(tAll, f, { priceCents: entry.premium?.priceCents ?? entry.priceCents, fromPrice: entry.fromPrice })}
                        </span>
                        <span className="relative -top-0.5 ml-px text-[10px] text-slate-400">*</span>
                      </span>
                    </span>
                    <span className="mt-2 block text-xs leading-5 text-slate-500">{tAll(`packages.${entry.tier}.summary`)}</span>
                    <ul className="mt-3 space-y-1.5">
                      {entry.contents.map((_, index) => tAll(`packages.${entry.tier}.contents.${index}`)).map((item) => (
                        <li key={item} className="flex gap-2 text-[11px] leading-5 text-slate-600">
                          <Icon name="check" size={14} className="mt-0.5 shrink-0 text-blue-700" />
                          {item}
                        </li>
                      ))}
                    </ul>
                    {tier ? <span className="mt-3 block text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{tAll("tiers.briefings")}</span> : null}
                    <span className="mt-2 block text-[11px] text-slate-400">{t("usually", { typical: tAll(`tiers.bands.${durationBand(entry.priceCents).id}.typical`) })}</span>
                  </label>
                );
              })}
              <div className="flex flex-col rounded-[2px] border border-slate-200 p-4" data-package="on-request">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900">{tAll("packages.onRequest.name")}</span>
                  <span className="text-sm text-slate-900">{tAll("packages.onRequest.priceLabel")}</span>
                </span>
                <span className="mt-2 block text-xs leading-5 text-slate-500">{tAll("packages.onRequest.summary")}</span>
                <ul className="mt-3 space-y-1.5">
                  {ON_REQUEST.contents.map((_, index) => tAll(`packages.onRequest.contents.${index}`)).map((item) => (
                    <li key={item} className="flex gap-2 text-[11px] leading-5 text-slate-600">
                      <Icon name="check" size={14} className="mt-0.5 shrink-0 text-blue-700" />
                      {item}
                    </li>
                  ))}
                </ul>
                <a className="mt-auto inline-flex items-center gap-2 pt-4 text-sm font-medium text-blue-700 hover:underline" href={quoteHref} data-quote>
                  {t("quote")} <Icon name="arrow_forward" size={15} />
                </a>
              </div>
            </div>
            <div className="mt-4 rounded-[2px] border border-blue-200 bg-blue-50/60 p-4" data-elite>
              <label className="flex items-start gap-3 text-sm leading-6 text-slate-700">
                <input name="premium" type="checkbox" value="on" defaultChecked={params.premium === "1"} className="elite-check mt-0.5" />
                <span>
                  <span className="font-semibold text-slate-900">{tAll("packages.elite.title")}</span>
                  <span className="mt-1 block text-xs leading-5 text-slate-600">{tAll("packages.elite.note")}</span>
                </span>
              </label>
            </div>
            <IconLines
              className="mt-4 border-t border-slate-100 pt-4"
              lines={[["schedule", `${t("fifo")} ${waiting === 0 ? t("nothingWaiting") : t("waiting", { count: waiting })} ${t("afterQueue")}`]]}
            />
            <MoreInfo className="mt-3" label={more} href="/sample-report" hrefLabel={t("seeReport")}>
              <p>{t("intro")}</p>
              <p className="mt-2">{t("packageNote1")}</p>
              <p className="mt-2">{t("packageNote2")}</p>
            </MoreInfo>
            <p className="mt-4 text-[11px] leading-4 text-slate-500" data-clean-note>
              <span className="group-has-[.elite-check:checked]:hidden">* {cleanNote(CLEAN_FEE_CENTS)}</span>
              <span className="hidden group-has-[.elite-check:checked]:inline">* {cleanNote(ELITE_CLEAN_FEE_CENTS)}</span>
            </p>
          </section>

          <ReportLanguageField className="rounded-[2px] border border-slate-200 bg-white p-5 sm:px-6" label={t("reportLanguage")} locale={locale} />

          <section className="rounded-[2px] border border-slate-200 bg-white p-5 sm:p-6">
            <h2 className="text-sm font-semibold text-slate-900">{t("authorization")}</h2>
            <IconLines className="mt-2" lines={[["gavel", t("authorizationNote")]]} />
            <label className="mt-4 flex items-start gap-3 text-sm leading-6 text-slate-700">
              <input name="consent" type="checkbox" required className="mt-0.5" />
              <span>{STANDARD_AUTHORIZATION}</span>
            </label>
            {/* The four documents the statement accepts, by the titles it names them with. A new tab, so the form keeps its choices. */}
            <p className="ms-8 mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs leading-5 text-slate-500" data-agreement-links>
              <span>{tAll("legal.referenced")}</span>
              {AGREEMENT_DOCS.map((doc) => (
                <a key={doc.slug} className="font-medium text-blue-700 hover:underline" href={`/legal/${doc.slug}`} target="_blank" rel="noopener">
                  {legalText(doc.slug, "en").text.title}
                </a>
              ))}
            </p>
            <label className="mt-4 hidden items-start gap-3 text-sm leading-6 text-slate-700 group-has-[.tier-deep:checked]:flex">
              <input name="consentDeep" type="checkbox" className="mt-0.5" />
              <span>{DEEP_AUTHORIZATION}</span>
            </label>
          </section>

          <div className="flex flex-wrap items-center gap-4">
            {PACKAGES.map((entry) => {
              const fromBalance = available >= entry.priceCents;
              const payable = fromBalance || provider !== "none";
              const elitePrice = entry.premium?.priceCents ?? entry.priceCents;
              const eliteFromBalance = available >= elitePrice;
              return (
                <span key={entry.tier} className={SHOW_WHEN_CHOSEN[entry.tier]}>
                  <button
                    className={`${BTN_PRIMARY} px-5 py-3 text-sm`}
                    type="submit"
                    disabled={!payable}
                    data-start={entry.tier}
                    data-from-balance={fromBalance ? "1" : "0"}
                  >
                    <span className="group-has-[.elite-check:checked]:hidden">
                      {fromBalance ? t("fromBalance", { price: priceText(f, entry.priceCents) }) : t("pay", { price: priceText(f, entry.priceCents) })}
                    </span>
                    <span className="hidden items-center gap-2 group-has-[.elite-check:checked]:inline-flex">
                      {eliteFromBalance ? t("fromBalance", { price: priceText(f, elitePrice) }) : t("pay", { price: priceText(f, elitePrice) })}
                      <span className="rounded-[2px] border border-white/40 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em]">Elite</span>
                    </span>
                    <Icon name="arrow_forward" size={16} />
                  </button>
                </span>
              );
            })}
            <p className="flex items-center gap-1.5 text-xs text-slate-500">
              <Icon name="notifications_active" size={15} className="shrink-0 text-blue-700" />
              {provider === "none" && PACKAGES.some((entry) => available < entry.priceCents)
                ? t("noPayments")
                : t("followLive")}
            </p>
          </div>
        </form>
      )}
    </div>
  );
}
