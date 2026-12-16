import Link from "next/link";
import { cookies } from "next/headers";
import { ClientMessages } from "@/i18n/client-messages";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { ASSESSMENT_TIERS, CONTEXT_RETENTION_DAYS, FINAL_STATUSES, availableWalletCents, durationBand } from "@/lib/assessments";
import { AUTHORIZATION_VERSION } from "@/lib/authorization";
import { AGREEMENT_DOCS } from "@/lib/legal";
import { PACKAGES, PACKAGE_CHOICE_COOKIE, packageChoiceFrom, priceForTier } from "@/lib/packages";
import { CLEAN_FEE_CENTS, ELITE_CLEAN_FEE_CENTS } from "@/lib/pricing";
import type { PackageTier, TestPackage } from "@/lib/packages";
import { getI18n } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { priceLabelText, priceText } from "../../run-status";
import { supportEmail } from "@/lib/email-sender";
import { holdHost, holdIndex, queueSnapshot } from "@/lib/queue";
import { reportLanguage } from "@/lib/report-languages";
import { reportKeyFor } from "@/lib/run-lifecycle";
import { paymentProvider } from "@/lib/stripe-payments";
import { CHOICE, CHOICE_ELITE, CHOICE_INPUT } from "@/lib/ui";
import { walletForDisplay } from "@/lib/wallet";
import { Icon } from "@/components/icon";
import { MoreInfo } from "@/components/portal/more-info";
import { ReportContextPanel, type ReportContextLabels, type ReportContextTarget } from "@/components/portal/report-context-panel";
import { ReportLanguageField } from "@/components/portal/report-language";
import { Chosen, StepFlow, StepSubmit, TickWhen } from "@/components/portal/step-flow";
import { createAssessmentAction } from "../actions";
import { AllowlistNote } from "../allowlist-note";

export const dynamic = "force-dynamic";

const ERROR_KEYS = new Set(["tier", "consent", "consent-deep", "statement", "balance", "domain", "expired", "key", "hold", "hold-domain", "rate", "failed", "checkout", "payments", "deletion"]);

/** The step an error is about. Every other error is about the last one. */
const ERROR_STEP: Record<string, number> = { domain: 1, expired: 1, "hold-domain": 1, tier: 2 };

/** The radio of each package carries a class, so the form shows what belongs to the package that is chosen (CSS only). */
const RADIO_CLASS: Record<PackageTier, string> = { RECON: "pkg-recon", PENTEST: "pkg-pentest", DEEP: "tier-deep" };
const SHOW_WHEN_CHOSEN: Record<PackageTier, string> = {
  RECON: "hidden group-has-[.pkg-recon:checked]:contents",
  PENTEST: "hidden group-has-[.pkg-pentest:checked]:contents",
  DEEP: "hidden group-has-[.tier-deep:checked]:contents",
};
/** The answers that stay in the address while the customer goes through the steps. */
const REMEMBER = { domainId: "domain", tier: "tier", premium: "premium", language: "language" };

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
  searchParams: Promise<{ error?: string; domain?: string; tier?: string; premium?: string; language?: string }>;
}) {
  const user = await requireUser();
  const { locale, t, f } = await getI18n("portal.newTest");
  const tAll = (await getI18n()).t;
  const more = tAll("portal.explainer.more");
  const params = await searchParams;
  const now = new Date();
  const [wallet, domains, key, queue, holds] = await Promise.all([
    // The figure the wallet page shows: credit that passed its date is taken off first.
    walletForDisplay(user.id),
    prisma.domain.findMany({
      where: { userId: user.id, status: "VERIFIED", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      orderBy: { hostname: "asc" },
    }),
    reportKeyFor(user.id),
    queueSnapshot(),
    holdIndex(),
  ]);
  // Contract D8: an account or a domain under an open hold cannot queue (the action refuses it too).
  const underReview = holds.users.has(user.id);
  const reviewedHost = (hostname: string) => holds.hosts.has(holdHost(hostname));
  const freeDomains = domains.filter((domain) => !reviewedHost(domain.hostname));
  // Domains with a recent earlier test get the context block in the start step: the customer can
  // take the context out of their previous report there (in their own browser, with the report key
  // and passphrase or by uploading the report file) and add it to this test. A report older than 90
  // days is gone, so no context can be taken from it and the block is not offered for it. The newest
  // sealed report per domain within the window is the one the customer can open.
  const contextCutoff = new Date(now.getTime() - CONTEXT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const [earlierRuns, earlierReports] = await Promise.all([
    domains.length
      ? prisma.run.findMany({
        where: {
          userId: user.id,
          domainId: { in: domains.map((domain) => domain.id) },
          status: { in: [...FINAL_STATUSES] },
          OR: [{ finishedAt: { gte: contextCutoff } }, { finishedAt: null, createdAt: { gte: contextCutoff } }],
        },
        orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
        select: { domainId: true, finishedAt: true, createdAt: true },
      })
      : [],
    domains.length
      ? prisma.reportBundle.findMany({
        where: {
          createdAt: { gte: contextCutoff },
          run: {
            userId: user.id,
            domainId: { in: domains.map((domain) => domain.id) },
            status: { in: [...FINAL_STATUSES] },
            OR: [{ finishedAt: { gte: contextCutoff } }, { finishedAt: null, createdAt: { gte: contextCutoff } }],
          },
        },
        orderBy: { createdAt: "desc" },
        select: { runId: true, createdAt: true, run: { select: { id: true, domainId: true, host: true, finishedAt: true } } },
      })
      : [],
  ]);
  const latestRunByDomain = new Map<string, (typeof earlierRuns)[number]>();
  for (const run of earlierRuns) if (!latestRunByDomain.has(run.domainId)) latestRunByDomain.set(run.domainId, run);
  const latestReportByDomain = new Map<string, (typeof earlierReports)[number]>();
  for (const bundle of earlierReports) if (bundle.run?.domainId && !latestReportByDomain.has(bundle.run.domainId)) latestReportByDomain.set(bundle.run.domainId, bundle);
  const domainsWithContext = new Set(latestRunByDomain.keys());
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
  const quoteHref = `mailto:${support}?subject=${encodeURIComponent(tAll("packages.onRequest.mailSubject"))}`;

  // The answers so far, as the address holds them. The only domain there is, is chosen already.
  const asked = freeDomains.find((domain) => domain.id === params.domain);
  const chosenDomain = asked ?? (freeDomains.length === 1 ? freeDomains[0] : undefined);
  // The package comes from the address. An address without one leaves it to what the visitor picked on the
  // public site: /start keeps that in a cookie, for a new customer who had a domain to prove first.
  const picked = params.tier ? null : packageChoiceFrom((await cookies()).get(PACKAGE_CHOICE_COOKIE)?.value);
  const askedTier = PACKAGES.find((entry) => entry.tier === params.tier)?.tier ?? picked?.tier ?? undefined;
  const chosenTier: PackageTier = askedTier ?? "PENTEST";
  const premium = params.premium === "1" || (picked?.premium ?? false);
  // The report opens on the language of the site. The address names the language only when the customer picked another.
  const siteLanguage = reportLanguage(locale);
  const language = reportLanguage(params.language, siteLanguage);
  // How far the steps are open: the package after a domain, and paying after a package.
  const reach = !chosenDomain ? 1 : askedTier ? 3 : 2;

  // What the customer sees in the context block: the domains with a recent earlier test, and for
  // each the newest sealed report within 90 days (if any) they can open. The browser takes the
  // context out of the report itself (or out of the report they upload); the server never has it.
  const reportContextTargets: ReportContextTarget[] = freeDomains.flatMap((domain) => {
    const run = latestRunByDomain.get(domain.id);
    if (!run) return [];
    const bundle = latestReportByDomain.get(domain.id);
    return [{
      domainId: domain.id,
      host: domain.hostname,
      report: bundle
        ? {
          runId: bundle.runId,
          host: bundle.run.host,
          finishedAt: bundle.run.finishedAt ? bundle.run.finishedAt.toISOString() : null,
          dateLabel: f.date(bundle.run.finishedAt ?? bundle.createdAt),
        }
        : null,
    }];
  });
  // Placeholders are passed back as their own names ({count}, {host}, {domain}) so the client can
  // fill them per domain and per report: t() with a template and no values would fall back to the key.
  const reportContextLabels: ReportContextLabels = {
    title: t("reportContext.title"),
    note: t("reportContext.note"),
    limit: t("priorContext.limit"),
    keyLabel: tAll("delivery.unlock.reportKey"),
    keyHelp: t("reportContext.keyHelp"),
    kitLabel: tAll("delivery.unlock.kitLabel"),
    passphraseLabel: tAll("portal.reportKey.setup.passphrase"),
    fetch: t("reportContext.fetch"),
    uploadLabel: t("reportContext.uploadLabel"),
    noReport: t("reportContext.noReport"),
    added: t("reportContext.added", { count: "{count}" }),
    include: t("reportContext.include"),
    remove: t("reportContext.remove"),
    panelTitle: t("priorContext.panelTitle"),
    findingsTitle: t("priorContext.findingsTitle", { count: "{count}" }),
    noFindings: t("priorContext.noFindings"),
    summaryTitle: t("reportContext.summaryTitle"),
    adviceTitle: t("reportContext.adviceTitle"),
    limitsTitle: t("reportContext.limitsTitle"),
    disclaimer: t("priorContext.disclaimer"),
    view: t("priorContext.view"),
    hide: t("priorContext.hide"),
    close: tAll("chat.close"),
    notOpened: tAll("delivery.unlock.notOpened"),
    enterPassphrase: tAll("delivery.unlock.enterPassphrase"),
    unreachable: tAll("delivery.unlock.unreachable"),
    errors: {
      notReport: t("reportContext.errors.notReport"),
      wrongHost: t("reportContext.errors.wrongHost", { host: "{host}", domain: "{domain}" }),
      tooOld: t("reportContext.errors.tooOld"),
    },
    crypto: {
      unsupported: tAll("delivery.unlock.crypto.unsupported"),
      malformedData: tAll("delivery.unlock.crypto.malformedData"),
      malformedKey: tAll("delivery.unlock.crypto.malformedKey"),
      wrongPassphrase: tAll("delivery.unlock.crypto.wrongPassphrase"),
      damaged: tAll("delivery.unlock.crypto.damaged"),
      wrongKey: tAll("delivery.unlock.crypto.wrongKey"),
      integrity: tAll("delivery.unlock.crypto.integrity"),
      badKit: tAll("delivery.unlock.crypto.badKit"),
      newerKit: tAll("delivery.unlock.crypto.newerKit"),
    },
    severity: {
      critical: tAll("home.severity.critical"),
      high: tAll("home.severity.high"),
      medium: tAll("home.severity.medium"),
      low: tAll("home.severity.low"),
      info: tAll("home.severity.info"),
    },
    status: {
      CONFIRMED: tAll("sampleReport.status.confirmed"),
      SUSPECTED: tAll("sampleReport.status.suspected"),
      PARTIAL: t("reportContext.statusPartial"),
    },
  };

  const notice = error ? (
    <div className="mt-6 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-700" role="alert">
      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" />
      {error}
    </div>
  ) : null;

  if (underReview || !canStart) {
    return (
      <div>
        <h1 className="text-3xl font-semibold tracking-tight text-slate-900">{t("eyebrow")}</h1>
        {notice}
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
        ) : (
          <>
            {askedTier ? (
              // The package picked on the public site is still there after these two steps.
              <p className="mt-6 flex max-w-2xl flex-wrap items-baseline gap-x-2 gap-y-1 text-sm leading-6 text-slate-600" data-picked-package={askedTier}>
                <span>{tAll("packages.yours")}</span>
                <span className="font-semibold text-slate-900">
                  {tAll(`packages.${askedTier}.name`)}
                  {premium ? " Elite" : ""}
                </span>
                <span className="font-mono text-slate-900">
                  {priceLabelText(tAll, f, { priceCents: priceForTier(askedTier, premium), fromPrice: PACKAGES.some((entry) => entry.tier === askedTier && entry.fromPrice) })}
                </span>
              </p>
            ) : null}
            <p className={`${askedTier ? "mt-3" : "mt-6"} flex max-w-2xl items-start gap-2 text-sm leading-6 text-slate-700`}>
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
        )}
      </div>
    );
  }

  /** The price of a package, and the price of its Elite variant while that box is ticked. */
  const price = (entry: TestPackage, show: (cents: number) => string) => (
    <>
      <span className="group-has-[.elite-check:checked]:hidden" data-price={entry.priceCents}>
        {show(entry.priceCents)}
      </span>
      <span className="hidden group-has-[.elite-check:checked]:inline" data-elite-price={entry.premium?.priceCents}>
        {show(entry.premium?.priceCents ?? entry.priceCents)}
      </span>
    </>
  );

  const domainStep = (
    <>
      <div className="mt-6 grid gap-3">
        {domains.map((domain) => {
          const reviewed = reviewedHost(domain.hostname);
          // Marks the radio so the start step can show the context box only for a domain that has an earlier test.
          const hasContext = domainsWithContext.has(domain.id);
          return (
            <label key={domain.id} className={`flex items-center gap-4 p-4 ${CHOICE} ${reviewed ? "opacity-60" : "cursor-pointer"}`}>
              <input
                type="radio"
                name="domainId"
                value={domain.id}
                required
                disabled={reviewed}
                defaultChecked={domain.id === chosenDomain?.id}
                className={`${CHOICE_INPUT}${hasContext ? " has-prior-context" : ""}`}
              />
              <span className="min-w-0">
                <span className="block text-base font-semibold break-all text-slate-900">{domain.hostname}</span>
                <span className="block text-xs leading-5 text-slate-500">
                  {reviewed ? t("domainReviewed") : t("proofUntil", { date: domain.expiresAt ? f.date(domain.expiresAt) : t("furtherNotice") })}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      <Link className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-blue-700 hover:underline" href="/domains?add=1">
        <Icon name="add" size={18} />
        {tAll("portal.domains.addTitle")}
      </Link>
      <MoreInfo className="mt-6" label={tAll("portal.run.source")}>
        <AllowlistNote />
        <p className="mt-2">{t("targetNote")}</p>
      </MoreInfo>
    </>
  );

  const packageStep = (
    <>
      <div className="mt-6 grid gap-3">
        {PACKAGES.map((entry) => {
          const tier = ASSESSMENT_TIERS.find((candidate) => candidate.id === entry.tier);
          return (
            <label key={entry.tier} className={`group/package flex cursor-pointer items-start gap-4 p-4 ${CHOICE}`} data-package={entry.tier}>
              <input
                type="radio"
                name="tier"
                value={entry.tier}
                required
                defaultChecked={entry.tier === chosenTier}
                className={`${CHOICE_INPUT} mt-1 ${RADIO_CLASS[entry.tier]}`}
              />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <span className="text-base font-semibold text-slate-900">{tAll(`packages.${entry.tier}.name`)}</span>
                  <span className="font-mono text-base font-medium text-slate-900">
                    {price(entry, (cents) => priceLabelText(tAll, f, { priceCents: cents, fromPrice: entry.fromPrice }))}
                    <span className="relative -top-0.5 ms-px text-[10px] text-slate-400">*</span>
                  </span>
                </span>
                <span className="mt-1 block text-sm leading-6 text-slate-600">{tAll(`packages.${entry.tier}.summary`)}</span>
                {/* What is in it, for the package that is chosen. */}
                <span className="grid grid-rows-[0fr] transition-[grid-template-rows] duration-300 group-has-[:checked]/package:grid-rows-[1fr] motion-reduce:transition-none">
                  <span className="invisible block overflow-hidden group-has-[:checked]/package:visible">
                    <span className="block space-y-1.5 pt-3">
                      {[...entry.contents.map((_, index) => tAll(`packages.${entry.tier}.contents.${index}`)), ...(tier ? [tAll("tiers.briefings")] : [])].map((item) => (
                        <span key={item} className="flex gap-2 text-[13px] leading-5 text-slate-600">
                          <Icon name="check" size={16} className="mt-0.5 shrink-0 text-blue-700" />
                          {item}
                        </span>
                      ))}
                      <span className="flex gap-2 text-[13px] leading-5 text-slate-600">
                        <Icon name="schedule" size={16} className="mt-0.5 shrink-0 text-blue-700" />
                        {t("usually", { typical: tAll(`tiers.bands.${durationBand(entry.priceCents).id}.typical`) })}
                      </span>
                    </span>
                  </span>
                </span>
              </span>
            </label>
          );
        })}
      </div>
      <label className={`mt-3 flex cursor-pointer items-start gap-4 p-4 ${CHOICE_ELITE}`} data-elite>
        <input name="premium" type="checkbox" value="on" defaultChecked={premium} className={`elite-check ${CHOICE_INPUT}`} />
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-slate-900">{tAll("packages.elite.title")}</span>
          <span className="mt-0.5 block text-xs leading-5 text-slate-600">{tAll("packages.elite.note")}</span>
        </span>
      </label>
      <p className="mt-4 text-[11px] leading-4 text-slate-500" data-clean-note>
        <span className="group-has-[.elite-check:checked]:hidden">* {cleanNote(CLEAN_FEE_CENTS)}</span>
        <span className="hidden group-has-[.elite-check:checked]:inline">* {cleanNote(ELITE_CLEAN_FEE_CENTS)}</span>
      </p>
      <p className="mt-6 flex flex-wrap items-baseline gap-x-2 text-sm text-slate-600" data-package="on-request">
        <span className="font-semibold text-slate-900">{tAll("packages.onRequest.name")}</span>
        <span>{tAll("packages.onRequest.priceLabel")}</span>
        <a className="inline-flex items-center gap-1 font-medium text-blue-700 hover:underline" href={quoteHref} data-quote>
          {t("quote")} <Icon name="arrow_forward" size={15} className="rtl:rotate-180" />
        </a>
      </p>
      <MoreInfo className="mt-4" label={more} href="/sample-report" hrefLabel={t("seeReport")}>
        <p>{t("intro")}</p>
        <p className="mt-2">{t("packageNote1")}</p>
        <p className="mt-2">{t("packageNote2")}</p>
        <p className="mt-2">{tAll("packages.onRequest.summary")}</p>
        <p className="mt-2">{`${t("fifo")} ${waiting === 0 ? t("nothingWaiting") : t("waiting", { count: waiting })} ${t("afterQueue")} ${t("followLive")}`}</p>
      </MoreInfo>
    </>
  );

  const startStep = (
    <div className="mt-6 rounded-[2px] border border-slate-200 bg-white">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 p-4 sm:p-5" data-summary>
        <div className="min-w-0">
          <p className="text-base font-semibold break-all text-slate-900">
            <Chosen field="domainId" words={Object.fromEntries(freeDomains.map((domain) => [domain.id, domain.hostname]))} />
          </p>
          <p className="mt-0.5 text-sm text-slate-600">
            {PACKAGES.map((entry) => (
              <span key={entry.tier} className={SHOW_WHEN_CHOSEN[entry.tier]}>
                {tAll(`packages.${entry.tier}.name`)}
              </span>
            ))}
            <span className="hidden group-has-[.elite-check:checked]:inline"> Elite</span>
          </p>
        </div>
        <div className="text-end">
          <p className="font-mono text-xl font-medium text-slate-900">
            {PACKAGES.map((entry) => (
              <span key={entry.tier} className={SHOW_WHEN_CHOSEN[entry.tier]}>
                {price(entry, (cents) => priceText(f, cents))}
              </span>
            ))}
          </p>
          <p className="text-xs text-slate-500">{tAll("home.pricing.exVat")}</p>
          {available > 0 ? (
            <p className="mt-0.5 text-xs text-slate-500" data-available={available}>
              {t("balance", { amount: f.eur(available) })}
            </p>
          ) : null}
        </div>
      </div>
      <ReportLanguageField className="justify-between border-t border-slate-200 p-4 sm:px-5" label={t("reportLanguage")} locale={language} />
      {/* Only for a domain with a recent earlier test: the customer can add the context of their
          previous report to this test, taken out of the report in their own browser (report key +
          passphrase, or upload the report). Without that the test starts with no context. */}
      {domainsWithContext.size > 0 ? (
        <div
          className="hidden border-t border-slate-200 p-4 text-[13px] leading-6 text-slate-700 group-has-[.has-prior-context:checked]:block sm:px-5"
          data-prior-context
        >
          <ReportContextPanel targets={reportContextTargets} labels={reportContextLabels} initialDomainId={chosenDomain?.id ?? ""} />
        </div>
      ) : null}
      <div className="border-t border-slate-200 p-4 sm:p-5">
        <label className="flex cursor-pointer items-start gap-3 text-[13px] leading-6 text-slate-700">
          <input name="consent" type="checkbox" required className="mt-0.5" />
          <span>{t("statement.standard")}</span>
        </label>
        {/* The four documents the statement accepts, by the titles it names them with. A new tab, so the form keeps its choices. */}
        <p className="ms-8 mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs leading-5 text-slate-500" data-agreement-links>
          <span>{tAll("legal.referenced")}</span>
          {AGREEMENT_DOCS.map((doc) => (
            <a key={doc.slug} className="font-medium text-blue-700 hover:underline" href={`/legal/${doc.slug}`} target="_blank" rel="noopener">
              {t(`documents.${doc.slug}`)}
            </a>
          ))}
        </p>
        <label className="mt-4 hidden cursor-pointer items-start gap-3 text-[13px] leading-6 text-slate-700 group-has-[.tier-deep:checked]:flex">
          <TickWhen field="tier" is="DEEP" name="consentDeep" className="mt-0.5" />
          <span>{t("statement.deep")}</span>
        </label>
        <MoreInfo className="mt-4" label={more}>
          {t("authorizationNote")}
        </MoreInfo>
      </div>
    </div>
  );

  const startButton = (
    <>
      {PACKAGES.map((entry) => {
        const elitePrice = entry.premium?.priceCents ?? entry.priceCents;
        const button = (cents: number) => (available >= cents ? t("fromBalance", { price: priceText(f, cents) }) : t("pay", { price: priceText(f, cents) }));
        return (
          <span key={entry.tier} className={SHOW_WHEN_CHOSEN[entry.tier]}>
            <StepSubmit disabled={available < entry.priceCents && provider === "none"} data-start={entry.tier} data-from-balance={available >= entry.priceCents ? "1" : "0"}>
              <span className="group-has-[.elite-check:checked]:hidden">{button(entry.priceCents)}</span>
              <span className="hidden items-center gap-2 group-has-[.elite-check:checked]:inline-flex">
                {button(elitePrice)}
                <span className="rounded-[2px] border border-white/40 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em]">Elite</span>
              </span>
            </StepSubmit>
          </span>
        );
      })}
      {provider === "none" && PACKAGES.some((entry) => available < entry.priceCents) ? (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-500">
          <Icon name="info" size={15} className="shrink-0 text-blue-700" />
          {t("noPayments")}
        </p>
      ) : null}
    </>
  );

  return (
    <ClientMessages namespaces={["portal.steps"]}>
      <StepFlow
        flow="new-test"
        action={createAssessmentAction}
        data-new-test
        reach={reach}
        start={params.error ? (ERROR_STEP[params.error] ?? 3) : 1}
        remember={REMEMBER}
        implied={{ language: siteLanguage }}
        chosen={{ tier: chosenTier, language, ...(chosenDomain ? { domainId: chosenDomain.id } : {}), ...(premium ? { premium: "on" } : {}) }}
        notice={notice}
        steps={[
          { id: "domain", title: t("askDomain"), body: domainStep },
          { id: "package", title: t("askPackage"), lead: t("priceShort"), body: packageStep },
          { id: "start", title: t("askStart"), body: startStep, end: startButton },
        ]}
      >
        {/* What is stored with the test: this version of the statement, in the language it is shown in. */}
        <input type="hidden" name="statementVersion" value={AUTHORIZATION_VERSION} />
        <input type="hidden" name="statementLocale" value={locale} />
      </StepFlow>
    </ClientMessages>
  );
}
