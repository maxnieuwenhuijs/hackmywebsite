import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ClientMessages } from "@/i18n/client-messages";
import Link from "next/link";
import { ChatLink } from "@/components/chat/chat-link";
import { Icon } from "@/components/icon";
import { FindingIcon } from "@/components/finding-icon";
import { JsonLd } from "@/components/guides/rich-text";
import { Reveal } from "@/components/reveal";
import { SiteHeader } from "@/components/site-header";
import { durationBand } from "@/lib/assessments";
import { COMPANY } from "@/lib/company";
import { ON_REQUEST, PACKAGES, PRICE_CURRENCY, formatPrice, packagePriceCents, startPath } from "@/lib/packages";
import { CLEAN_FEE_CENTS, ELITE_CLEAN_FEE_CENTS } from "@/lib/pricing";
import { FEE_PCT } from "@/lib/referrals";
import type { PackageTier } from "@/lib/packages";
import { scannerAddressForTags } from "@/lib/scanner-address";
import { SwarmRoles } from "@/components/swarm-roles";
import { MoreSpecialists, Overseer } from "@/components/swarm-team";
import { ReviewMarquee } from "@/components/review-marquee";
import { ScrollFilm } from "@/components/scroll-film";
import { ScrollScene } from "@/components/scroll-scene";
import {
  SAMPLE_FINDINGS,
  SAMPLE_META,
  SEVERITY_CHIP,
  SEVERITY_STYLE,
  severityCounts,
} from "@/lib/sample-report";
import { BTN_PRIMARY } from "@/lib/ui";
import { leaveAddressWithoutText } from "@/i18n/page";
import { getI18n, getLocale, getT } from "@/i18n/server";
import { guideCard, guideValues, hasGuideText } from "@/lib/guide-content";
import { GUIDES, GUIDES_PATH, GUIDE_KINDS, guidePath } from "@/lib/guides";
import { hrefFor, pageAlternates, pageUrl } from "@/lib/page-languages";
import { shareImages } from "@/lib/share-image";
import { SITE_NAME, SITE_URL } from "@/lib/site";
import type { Formatters, Translate } from "@/i18n/translator";

// The title and description come from the root layout. The homepage adds its own address, so a
// link with a query string or a campaign tag still counts as this page for a search engine, and
// the address of the homepage in every other language (src/lib/page-languages.ts).
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("meta");
  const locale = await getLocale();
  const alternates = pageAlternates(locale, "/");
  const images = shareImages(locale, (await getT("home"))("hero.title"));
  return {
    alternates,
    openGraph: { title: t("title"), description: t("ogDescription"), url: alternates.canonical, siteName: SITE_NAME, type: "website", images },
    twitter: { card: "summary_large_image", title: t("title"), description: t("ogDescription"), images },
  };
}

const promises = [
  { icon: "handshake", key: "permission" },
  { icon: "build", key: "fix" },
  { icon: "lock", key: "yours" },
];

const steps = [
  { icon: "verified_user", key: "prove" },
  { icon: "payments", key: "pick" },
  { icon: "hub", key: "test" },
  { icon: "lock", key: "read" },
];

// The names match the domains page (METHOD_NAMES in src/lib/verification.ts).
const ownership = [
  ["dns", "dns"],
  ["description", "file"],
  ["code", "meta"],
  ["mail", "mail"],
  ["badge", "signed"],
];

// Prices and run times come from the packages the portal sells (src/lib/packages.ts), so this page cannot drift from them.
const FAQ_KEYS = ["pentest", "firstRun", "cost", "clean", "fails", "cancel", "expire", "read", "open", "passphrase", "own", "subdomains", "client", "duration"];

// The reviews section is off for now: its cards are invented examples (src/components/review-marquee.tsx).
// Switch it on again once there are real quotes that customers approved.
const SHOW_REVIEWS: boolean = false;

type T = Translate;

/** "€249" in English as before; other locales get their own currency format, without cents for whole euros. */
function priceIn(f: Formatters, cents: number): string {
  if (f.locale === "en") return formatPrice(cents);
  return f.number(cents / 100, { style: "currency", currency: "EUR", minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });
}

const QUIET_LINK = "group inline-flex items-center gap-2 text-sm text-slate-500 hover:text-slate-900";

/** The button at the bottom of a package card: as wide as the card. */
const CARD_BUTTON = `${BTN_PRIMARY} w-full px-4 py-3 text-center text-sm`;

/** Points at the note about a clean result under the packages. Small, and up where the price ends. */
const STAR = <span className="relative -top-2.5 ml-0.5 text-sm font-normal text-slate-400">*</span>;

/** Where the packages are on this page. */
const PRICING = "#pricing";

/**
 * The same way on from every section: one button, with at most one quieter link. The link comes first
 * and the button last, where a left-to-right reader ends up.
 *
 * Above the packages the button leads down to them (href={PRICING}): a visitor who has not picked a
 * package yet has nothing to start. From the packages on it leads to the start of a test.
 */
function Cta({ label, href = "/start", dark, className = "", children }: { label: string; href?: string; dark?: boolean; className?: string; children?: ReactNode }) {
  const down = href.startsWith("#");
  const look = `group inline-flex items-center gap-2 rounded-[2px] px-5 py-3 text-sm font-medium transition-colors ${
    dark
      ? "bg-linear-to-r from-white to-blue-100 text-slate-900 hover:to-blue-200"
      : "bg-linear-to-r from-blue-600 to-blue-500 text-white shadow-[0_10px_24px_-14px_rgba(37,99,235,0.55)] hover:from-blue-700 hover:to-blue-600"
  }`;
  return (
    <div className={`flex flex-wrap items-center gap-x-8 gap-y-4 ${className}`}>
      {children}
      {down ? (
        <a href={href} className={look} data-cta="packages">
          {label}
          <Icon name="arrow_downward" size={18} className="transition-transform group-hover:translate-y-0.5" />
        </a>
      ) : (
        <Link href={href} className={look} data-cta="start">
          {label}
          <Icon name="arrow_forward" size={18} className="transition-transform group-hover:translate-x-0.5 rtl:rotate-180" />
        </Link>
      )}
    </div>
  );
}

/** A translated sentence with one value set in bold, wherever the language puts it. */
function withStrong(sentence: (marker: string) => string, value: string) {
  const MARKER = "\uE000";
  const [before, after = ""] = sentence(MARKER).split(MARKER);
  return (
    <>
      {before}
      <strong className="font-semibold text-slate-900">{value}</strong>
      {after}
    </>
  );
}

function SampleReportPreview({ t, ts, href }: { t: T; ts: T; href: string }) {
  // The sample's own words come from sampleReport.data, like the sample report page.
  const fid = (id: string) => id.replace("-", "");
  const counts = severityCounts();
  const total = SAMPLE_FINDINGS.length;
  const top = SAMPLE_FINDINGS.slice(0, 3);
  return (
    <Link
      href={href}
      className="group block rounded-[2px] border border-slate-200 bg-white p-7 transition-all duration-300 hover:-translate-y-1 hover:border-slate-300 hover:shadow-[0_24px_50px_-36px_rgba(15,23,42,0.6)] motion-reduce:transition-none"
    >
      <div className="flex items-center justify-between gap-4">
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">
          {SAMPLE_META.target} / {ts("data.meta.date")}
        </p>
        <span className={SEVERITY_CHIP}>
          <span className={`h-1.5 w-1.5 rounded-full ${SEVERITY_STYLE.critical.dot}`} />
          {t("preview.verdict")}
        </span>
      </div>
      <p className="mt-5 text-lg font-semibold tracking-tight text-slate-900">{ts("data.verdict.title")}</p>
      <div className="mt-5 flex h-2 overflow-hidden rounded-[2px] bg-slate-100">
        {counts.map(({ severity, count }) =>
          count ? (
            <span
              key={severity}
              className={SEVERITY_STYLE[severity].dot}
              style={{ width: `${(count / total) * 100}%` }}
            />
          ) : null,
        )}
      </div>
      <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
        {counts.map(({ severity, count }) => (
          <span key={severity}>
            <span className="font-medium text-slate-900">{count}</span> {t(`severity.${severity}`).toLocaleLowerCase()}
          </span>
        ))}
      </p>
      <ul className="mt-6 divide-y divide-slate-100 border-t border-slate-100">
        {top.map((finding) => (
          <li key={finding.id} className="flex items-center gap-3 py-3">
            <FindingIcon title={finding.title} endpoint={finding.where} size="sm" />
            <span className={`${SEVERITY_CHIP} shrink-0`}>
              <span className={`h-1.5 w-1.5 rounded-full ${SEVERITY_STYLE[finding.severity].dot}`} />
              {t(`severity.${finding.severity}`)}
            </span>
            <span className="flex-1 text-sm text-slate-600">{ts(`data.findings.${fid(finding.id)}.title`)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 flex items-center gap-1.5 text-xs font-medium text-blue-700">
        {t("preview.more", { count: total - top.length })}
        <Icon name="arrow_forward" size={14} className="transition-transform group-hover:translate-x-0.5" />
      </p>
    </Link>
  );
}

export default async function HomePage() {
  await leaveAddressWithoutText("/");
  const { locale, t, f } = await getI18n("home");
  // The sample report and the guides have an address per language: stay in the one shown here.
  const href = (path: string) => hrefFor(locale, path);
  const tf = await getI18n("scrollFilm");
  const tp = await getI18n("packages");
  const tb = await getI18n("tiers.bands");
  const team = await getT("swarmRoles");
  const scannerAddress = await scannerAddressForTags();
  const price = (cents: number) => priceIn(f, cents);
  // What each package costs when nothing is found, for the note under the packages.
  const cleanNote = (fees: Record<PackageTier, number>) =>
    tp.t("cleanNote", { fees: PACKAGES.map(({ tier }) => `${tp.t(`${tier}.name`)} ${price(fees[tier])}`).join(" · ") });
  const priceList = PACKAGES.map((entry) => `${tp.t(`${entry.tier}.name`)} ${entry.fromPrice ? tp.t("from", { price: price(entry.priceCents) }) : price(entry.priceCents)}`);
  const prices = t("listJoin", { list: priceList.slice(0, -1).join(", "), last: priceList[priceList.length - 1] });
  const usually = (tier: PackageTier) => tb.t(`${durationBand(packagePriceCents(tier)).id}.typical`);
  const faqValues = {
    prices,
    onRequest: tp.t("onRequest.name"),
    recon: usually("RECON"),
    pentest: usually("PENTEST"),
    deep: usually("DEEP"),
  };
  const caption = (key: string) => ({ title: tf.t(`captions.${key}.title`), text: tf.t(`captions.${key}.text`) });
  const start = t("cta.start");
  const choose = t("cta.choose");
  // The cheapest package, for "from" in the hero.
  const lowest = Math.min(...PACKAGES.map((entry) => entry.priceCents));
  // One address for a quote, with the subject in the visitor's language.
  const quoteHref = `mailto:${COMPANY.email}?subject=${encodeURIComponent(tp.t("onRequest.mailSubject"))}`;
  // The referral band near the end of the page reuses the referral page's copy (translated in every language).
  const tr = await getT("referral");
  const referralMail = `mailto:${COMPANY.email}?subject=${encodeURIComponent(tr("mailSubject"))}`;
  const url = pageUrl(locale, "/");
  const metaDescription = (await getT("meta"))("description");
  const faq = FAQ_KEYS.map((key) => ({ question: t(`faq.${key}.q`), answer: t(`faq.${key}.a`, faqValues) }));
  const tg = await getI18n("guides");
  const guideValuesNow = guideValues(f, tb.t);
  const guides = GUIDES.filter(hasGuideText).map((guide) => ({ guide, ...guideCard(guide, tg.t, guideValuesNow) }));
  return (
    <main>
      <SiteHeader />

      {/* Who we are, what we sell and what it costs, for a search engine and for a card on LinkedIn or WhatsApp. */}
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "Organization",
              "@id": `${SITE_URL}/#organization`,
              name: SITE_NAME,
              legalName: COMPANY.name,
              url: SITE_URL,
              logo: `${SITE_URL}/icon.svg`,
              email: COMPANY.email,
              telephone: COMPANY.phoneHref.replace("tel:", ""),
              vatID: COMPANY.vat,
              address: { "@type": "PostalAddress", addressLocality: "Almere", addressCountry: "NL" },
            },
            {
              "@type": "Service",
              "@id": `${url}#service`,
              name: t("hero.service"),
              description: metaDescription,
              url,
              inLanguage: locale,
              provider: { "@id": `${SITE_URL}/#organization` },
              offers: PACKAGES.map((entry) => ({
                "@type": "Offer",
                name: tp.t(`${entry.tier}.name`),
                description: tp.t(`${entry.tier}.summary`),
                url: `${SITE_URL}${startPath(entry.tier)}`,
                priceCurrency: PRICE_CURRENCY.toUpperCase(),
                ...(entry.fromPrice
                  ? { priceSpecification: { "@type": "PriceSpecification", minPrice: entry.priceCents / 100, priceCurrency: PRICE_CURRENCY.toUpperCase(), valueAddedTaxIncluded: false } }
                  : { price: entry.priceCents / 100, priceSpecification: { "@type": "PriceSpecification", price: entry.priceCents / 100, priceCurrency: PRICE_CURRENCY.toUpperCase(), valueAddedTaxIncluded: false } }),
              })),
            },
            {
              "@type": "FAQPage",
              "@id": `${url}#faq`,
              inLanguage: locale,
              mainEntity: faq.map((item) => ({ "@type": "Question", name: item.question, acceptedAnswer: { "@type": "Answer", text: item.answer } })),
            },
          ],
        }}
      />

      <section className="flex min-h-[100svh] items-center border-b border-slate-200 bg-white pb-24 pt-36">
        <div className="mx-auto w-full max-w-6xl px-6">
          <div className="max-w-3xl">
            {/* The line the site is named after: a small one above the headline, English in every language. */}
            <p lang="en" className="font-accent text-base italic text-slate-500 sm:text-lg" data-hero-line>
              You gotta hack yourself before they wreck yourself.
            </p>
            <h1 className="mt-5 font-display text-[clamp(2rem,5.2vw,3.75rem)] font-medium leading-[1.08] tracking-[-0.035em] text-slate-900">
              {t("hero.title")}
            </h1>
            <p className="mt-8 max-w-2xl text-lg leading-8 text-slate-600" data-hero-text>
              {withStrong((marker) => t("hero.text", { price: marker }), price(lowest))}
            </p>
            <div className="mt-10 flex flex-wrap items-center gap-8">
              <a
                className="rounded-[2px] bg-linear-to-r from-blue-600 to-blue-500 px-5 py-3 text-sm font-medium text-white shadow-[0_10px_24px_-14px_rgba(37,99,235,0.55)] transition-colors hover:from-blue-700 hover:to-blue-600"
                href={PRICING}
                data-hero-packages
              >
                {t("hero.packages")}
              </a>
              <a className="group inline-flex items-center gap-2 text-sm text-slate-500 hover:text-slate-900" href="#how" data-hero-how>
                {t("hero.how")}
                <Icon
                  name="arrow_downward"
                  size={18}
                  className="text-blue-700 transition-transform group-hover:translate-y-0.5"
                />
              </a>
            </div>
          </div>
        </div>
      </section>

      <ClientMessages namespaces={["scrollFilm"]}>
        <ScrollScene
          id="how"
          address={scannerAddress}
          heightVh={1000}
          captions={[
            { from: 0.01, to: 0.08, anchor: "screen", side: "right", line: 14, ...caption("website") },
            { from: 0.125, to: 0.19, anchor: "swarm", side: "right", line: 10, ...caption("test") },
            { from: 0.23, to: 0.38, anchor: "beam", side: "left", line: 8, bare: true, ...caption("us") },
            { from: 0.46, to: 0.515, anchor: "node", side: "right", line: 12, ...caption("hosted") },
            { from: 0.585, to: 0.66, anchor: "rack", side: "right", line: 8, ...caption("own") },
            {
              from: 0.7, to: 0.8, anchor: "panel", side: "right", line: 5,
              ...caption("checked"),
              itemsTitle: tf.t("captions.checked.legend"),
              items: (["critical", "high", "medium", "low"] as const).map((key) => ({ label: t(`severity.${key}`), dot: SEVERITY_STYLE[key].dot })),
            },
            { from: 0.83, to: 0.885, anchor: "sheets", side: "right", line: 6, ...caption("advice") },
            { from: 0.915, to: 0.965, anchor: "lock", side: "right", line: 18, wash: 0, ...caption("read") },
          ]}
          fallback={
            <ScrollFilm
              id="how"
              clip="journey"
              mobileClip="journey-mobile"
              frames={678}
              heightVh={1000}
              captions={[
                { from: 0.01, to: 0.08, dot: [49, 47], dotEnd: [50, 45], line: 5, side: "right", tone: "light", ...caption("website") },
                { from: 0.11, to: 0.19, dot: [51, 50], line: 10, side: "right", tone: "dark", ...caption("test") },
                { from: 0.23, to: 0.38, dot: [45, 76], line: 8, bare: true, side: "left", tone: "dark", ...caption("us") },
                { from: 0.46, to: 0.515, dot: [73, 30], line: 3, side: "right", tone: "dark", ...caption("hosted") },
                { from: 0.56, to: 0.66, dot: [55, 52], dotEnd: [58, 46], line: 8, side: "right", tone: "light", ...caption("own") },
                {
                  from: 0.7, to: 0.8, dot: [73, 58], line: 3, side: "right", tone: "light",
                  ...caption("checked"),
                  items: (["critical", "high", "medium", "low"] as const).map((key) => ({ label: t(`severity.${key}`), dot: SEVERITY_STYLE[key].dot })),
                },
                { from: 0.83, to: 0.9, dot: [62, 62], line: 6, side: "right", tone: "light", ...caption("advice") },
                { from: 0.9, to: 0.965, dot: [66, 45], line: 6, side: "right", tone: "light", ...caption("read") },
              ]}
            />
          }
        />
      </ClientMessages>

      <section className="flex min-h-[90svh] flex-col justify-center border-b border-slate-200 bg-slate-50 py-28 sm:py-36">
        <div className="mx-auto grid max-w-6xl gap-16 px-6 lg:grid-cols-[1fr_1fr] lg:items-start">
          <Reveal>
            <h2 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
              {t("side.title")}
            </h2>
            <div className="mt-6 max-w-lg space-y-4 text-base leading-7 text-slate-600">
              <p>
                {t("side.p1")}
              </p>
              <p>
                {t("side.p2")}
              </p>
              <p className="font-semibold text-slate-900">
                {t("side.p3")}
              </p>
            </div>
            <Cta label={choose} href={PRICING} className="mt-8" />
          </Reveal>
          <div className="grid gap-4">
            {promises.map((item, index) => (
              <Reveal key={item.key} delay={index * 80}>
                <div className="card-lift flex gap-5 rounded-[2px] border border-slate-200 bg-white p-6">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[2px] bg-linear-to-br from-blue-600 to-blue-500 text-white">
                    <Icon name={item.icon} />
                  </span>
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">{t(`promises.${item.key}.title`)}</h3>
                    <p className="mt-1 text-sm leading-6 text-slate-500">{t(`promises.${item.key}.text`)}</p>
                  </div>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      <section id="method" className="flex min-h-[90svh] flex-col justify-center border-b border-slate-200 bg-white py-28 sm:py-36">
        <div className="mx-auto max-w-6xl px-6">
          <Reveal>
            <h2 className="font-display max-w-xl text-3xl font-semibold tracking-tight sm:text-4xl">
              {t("method.title")}
            </h2>
            <p className="mt-6 max-w-lg text-base leading-7 text-slate-600">
              {t("method.text")}
            </p>
          </Reveal>
          <div className="mt-16 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map((step, index) => (
              <Reveal key={step.key} delay={index * 70}>
                <div className="card-lift h-full rounded-[2px] border border-slate-200 bg-white p-7">
                  <span className="inline-flex h-11 w-11 items-center justify-center rounded-[2px] border border-slate-200 text-slate-500">
                    <Icon name={step.icon} />
                  </span>
                  <h3 className="mt-8 text-base font-semibold text-slate-900">{t(`steps.${step.key}.title`)}</h3>
                  <p className="mt-2 text-sm leading-6 text-slate-500">{t(`steps.${step.key}.text`)}</p>
                </div>
              </Reveal>
            ))}
          </div>
          <Reveal delay={steps.length * 70}>
            <Cta label={choose} href={PRICING} className="mt-12" />
          </Reveal>
        </div>
      </section>

      <section className="flex min-h-[90svh] flex-col justify-center border-b border-slate-200 bg-white py-28 sm:py-36">
        <div className="mx-auto max-w-6xl px-6">
          <Reveal>
            <div className="mx-auto mt-4 max-w-2xl text-center" data-team-intro>
              <h2 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
                {t("team.title")}
              </h2>
              <p className="mx-auto mt-6 max-w-xl text-base leading-7 text-slate-600">
                {t("team.text")}
              </p>
            </div>
          </Reveal>
          <Reveal delay={60}>
            <ClientMessages namespaces={["swarmRoles"]}>
              <SwarmRoles />
            </ClientMessages>
          </Reveal>
          {/* The rest of the team: the specialists that work next to these four, and the Overseer that leads them. */}
          <Reveal delay={60}>
            <MoreSpecialists t={team} />
          </Reveal>
          <Reveal delay={60}>
            <Overseer t={team} />
          </Reveal>
          <Reveal delay={120}>
            <Cta label={choose} href={PRICING} className="mt-12">
              <Link className={QUIET_LINK} href={href("/sample-report")}>
                {t("evidence.cta")}
                <Icon name="arrow_forward" size={18} className="text-blue-700 transition-transform group-hover:translate-x-0.5" />
              </Link>
            </Cta>
          </Reveal>
        </div>
      </section>

      <section id="evidence" className="flex min-h-[90svh] flex-col justify-center border-b border-slate-200 bg-slate-50 py-28 sm:py-36">
        <div className="mx-auto grid max-w-6xl gap-16 px-6 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
          <Reveal>
            <h2 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
              {t("evidence.title")}
            </h2>
            <div className="mt-6 max-w-md space-y-4 text-base leading-7 text-slate-600">
              <p>
                {t("evidence.p1")}
              </p>
              <p>
                {t("evidence.p2", { target: SAMPLE_META.target })}
              </p>
            </div>
            <Link
              href={href("/sample-report")}
              className="group mt-8 inline-flex items-center gap-2 rounded-[2px] bg-linear-to-r from-blue-600 to-blue-500 px-5 py-3 text-sm font-medium text-white shadow-[0_10px_24px_-14px_rgba(37,99,235,0.55)] hover:from-blue-700 hover:to-blue-600"
            >
              {t("evidence.cta")}
              <Icon name="arrow_forward" size={18} className="transition-transform group-hover:translate-x-0.5" />
            </Link>
          </Reveal>
          <Reveal delay={100}>
            <SampleReportPreview t={t} ts={(await getI18n("sampleReport")).t} href={href("/sample-report")} />
          </Reveal>
        </div>
      </section>

      <section id="pricing" className="group flex min-h-[90svh] flex-col justify-center border-b border-slate-200 bg-white py-28 sm:py-36">
        <div className="mx-auto max-w-6xl px-6">
          <Reveal>
            <h2 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
              {t("pricing.title")}
            </h2>
            <p className="mt-6 max-w-xl text-base leading-7 text-slate-600">
              {t("pricing.text")}
            </p>
          </Reveal>
          <Reveal delay={80}>
            <div className="elite-edge mt-8 max-w-2xl rounded-[2px] p-4" data-elite-box>
              <label className="flex items-start gap-3 text-sm leading-6 text-slate-700">
                <input id="pricing-elite" type="checkbox" className="elite-check mt-0.5" />
                <span>
                  <span className="block font-semibold text-slate-900">{tp.t("elite.title")}</span>
                  <span className="mt-1 block text-xs leading-5 text-slate-600">{tp.t("elite.note")}</span>
                </span>
              </label>
            </div>
          </Reveal>
          <div className="mt-16 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {PACKAGES.map((entry, index) => {
              const featured = entry.tier === "PENTEST";
              return (
                <Reveal key={entry.tier} delay={index * 60}>
                  <div
                    className={`card-lift flex h-full flex-col rounded-[2px] border p-7 ${
                      featured ? "border-blue-600 bg-blue-50/40" : "border-slate-200 bg-white"
                    }`}
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <h3 className="text-base font-semibold text-slate-900">{tp.t(`${entry.tier}.name`)}</h3>
                      {featured ? (
                        <span className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">
                          {t("pricing.featured")}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-6 text-3xl font-semibold tracking-tight text-slate-900">
                      <span className="group-has-[.elite-check:checked]:hidden">
                        {entry.fromPrice ? <span className="mr-2 text-sm font-normal text-slate-500">{t("pricing.from")}</span> : null}
                        {price(entry.priceCents)}
                        {STAR}
                      </span>
                      <span className="hidden group-has-[.elite-check:checked]:inline">
                        {entry.fromPrice ? <span className="mr-2 text-sm font-normal text-slate-500">{t("pricing.from")}</span> : null}
                        {price(entry.premium?.priceCents ?? entry.priceCents)}
                        {STAR}
                      </span>
                    </p>
                    <p className="mt-1 text-xs text-slate-500">{t("pricing.exVat")}</p>
                    <p className="mt-5 text-sm leading-6 text-slate-600">{tp.t(`${entry.tier}.summary`)}</p>
                    <ul className="mt-5 space-y-2">
                      {entry.contents.map((_, i) => tp.t(`${entry.tier}.contents.${i}`)).map((item) => (
                        <li key={item} className="flex gap-2 text-sm leading-6 text-slate-500">
                          <Icon name="check" size={16} className="mt-1 shrink-0 text-blue-700" />
                          {item}
                        </li>
                      ))}
                    </ul>
                    <div className="mt-auto pt-10">
                      {/* Plain links, not <Link>: /start keeps the package in a cookie, and the router would
                          fetch a <Link> before anybody clicks it. A cookie is only set by a click. */}
                      <div className="group-has-[.elite-check:checked]:hidden">
                        <a className={CARD_BUTTON} href={startPath(entry.tier)} data-start-package={entry.tier}>
                          {t("pricing.start")}
                        </a>
                      </div>
                      <div className="hidden group-has-[.elite-check:checked]:block">
                        <a className={CARD_BUTTON} href={startPath(entry.tier, true)} data-start-package={`${entry.tier}-elite`}>
                          {t("pricing.startElite")}
                        </a>
                      </div>
                    </div>
                  </div>
                </Reveal>
              );
            })}
            <Reveal delay={PACKAGES.length * 60}>
              <div className="card-lift flex h-full flex-col rounded-[2px] border border-slate-200 bg-white p-7">
                <h3 className="text-base font-semibold text-slate-900">{tp.t("onRequest.name")}</h3>
                <p className="mt-6 text-3xl font-semibold tracking-tight text-slate-900">{tp.t("onRequest.priceLabel")}</p>
                <p className="mt-5 text-sm leading-6 text-slate-600">{tp.t("onRequest.summary")}</p>
                <ul className="mt-5 space-y-2">
                  {ON_REQUEST.contents.map((_, i) => tp.t(`onRequest.contents.${i}`)).map((item) => (
                    <li key={item} className="flex gap-2 text-sm leading-6 text-slate-500">
                      <Icon name="check" size={16} className="mt-1 shrink-0 text-blue-700" />
                      {item}
                    </li>
                  ))}
                </ul>
                <div className="mt-auto pt-10">
                  <a className={CARD_BUTTON} href={quoteHref} data-quote>
                    {t("pricing.quote")}
                  </a>
                  {/* The same address and number as text: a mail link does nothing on a computer without a mail program. */}
                  <p className="mt-3 text-xs leading-5 text-slate-500" data-quote-contact>
                    <a className="hover:text-slate-900" href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a>
                    <br />
                    <a className="hover:text-slate-900" href={COMPANY.phoneHref} dir="ltr">{COMPANY.phone}</a>
                  </p>
                </div>
              </div>
            </Reveal>
          </div>
          <div className="mt-10 max-w-3xl space-y-1 text-xs leading-5 text-slate-500">
            <p data-clean-note>
              <span className="group-has-[.elite-check:checked]:hidden">* {cleanNote(CLEAN_FEE_CENTS)}</span>
              <span className="hidden group-has-[.elite-check:checked]:inline">* {cleanNote(ELITE_CLEAN_FEE_CENTS)}</span>
            </p>
            <p>{t("pricing.footnote")}</p>
          </div>
        </div>
      </section>

      <section className="flex min-h-[90svh] flex-col justify-center border-b border-slate-200 bg-slate-900 py-28 text-white sm:py-36">
        <div className="mx-auto max-w-6xl px-6">
          <div className="grid gap-16 lg:grid-cols-[1.1fr_0.9fr] lg:items-center">
            <Reveal>
              <h2 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
                {t("sealed.title")}
              </h2>
              <p className="mt-6 max-w-lg text-base leading-7 text-slate-400">
                {t("sealed.text")}
              </p>
              <Cta label={start} dark className="mt-8" />
            </Reveal>
            <Reveal delay={100}>
              {/* Three plain facts, one under the other: how you get in, whose key it is, how it is kept. */}
              <ul className="divide-y divide-slate-700/70 rounded-[2px] border border-slate-700/70 bg-white/[0.03]">
                {[
                  ["mail", t("sealed.codeValue"), t("sealed.codeLabel")],
                  ["key", t("sealed.keyValue"), t("sealed.keyLabel")],
                  ["lock", t("sealed.atRestValue"), t("sealed.atRestLabel")],
                ].map(([icon, title, line]) => (
                  <li key={icon} className="flex items-center gap-5 p-6">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[2px] border border-slate-700 bg-slate-800 text-blue-300">
                      <Icon name={icon} size={20} />
                    </span>
                    <div>
                      <p className="text-base font-semibold text-white">{title}</p>
                      <p className="mt-1 text-sm leading-6 text-slate-400">{line}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </Reveal>
          </div>
        </div>
      </section>

      <section className="flex min-h-[90svh] flex-col justify-center border-b border-slate-200 bg-white py-28 sm:py-36">
        <div className="mx-auto max-w-6xl px-6">
          <Reveal>
            <h2 className="font-display max-w-xl text-3xl font-semibold tracking-tight sm:text-4xl">
              {t("ownSites.title")}
            </h2>
            <p className="mt-6 max-w-lg text-base leading-7 text-slate-600">
              {t("ownSites.text")}
            </p>
          </Reveal>
          <div className="mt-16 grid gap-6 sm:grid-cols-2 lg:grid-cols-5">
            {ownership.map(([icon, key], index) => (
              <Reveal key={key} delay={index * 60}>
                <div className="card-lift h-full rounded-[2px] border border-slate-200 bg-white p-7">
                  <Icon name={icon} size={22} className="text-slate-500" />
                  <h3 className="mt-8 text-base font-semibold text-slate-900">{t(`ownership.${key}.title`)}</h3>
                  <p className="mt-2 text-sm leading-6 text-slate-500">{t(`ownership.${key}.text`)}</p>
                </div>
              </Reveal>
            ))}
          </div>
          <Reveal delay={ownership.length * 60}>
            <Cta label={start} className="mt-12" />
          </Reveal>
        </div>
      </section>

      <section className="flex min-h-[90svh] flex-col justify-center border-b border-slate-200 bg-slate-50 py-28 sm:py-36">
        <div className="mx-auto grid max-w-6xl gap-16 px-6 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
          <Reveal>
            <h2 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
              {t("live.title")}
            </h2>
            <p className="mt-6 max-w-sm text-base leading-7 text-slate-600">
              {t("live.text")}
            </p>
            <ul className="mt-8 space-y-3 text-sm text-slate-600">
              <li className="flex items-center gap-3"><span className="h-1.5 w-1.5 rounded-full bg-blue-500" />{t("live.b1")}</li>
              <li className="flex items-center gap-3"><span className="h-1.5 w-1.5 rounded-full bg-blue-500" />{t("live.b2")}</li>
              <li className="flex items-center gap-3"><span className="h-1.5 w-1.5 rounded-full bg-blue-500" />{t("live.b3")}</li>
            </ul>
            <Cta label={start} className="mt-10" />
          </Reveal>
          <Reveal delay={100}>
            <div className="rounded-[2px] border border-slate-200 bg-white p-6 shadow-[0_24px_60px_-30px_rgba(15,23,42,0.25)]">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold text-slate-900">example.com</p>
                  <p className="mt-0.5 text-xs text-slate-500">{t("live.running")}</p>
                </div>
                <span className="inline-flex items-center gap-2 rounded-[2px] border border-slate-200 px-2.5 py-1 text-xs text-slate-600">
                  <span className="relative flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                  </span>
                  {t("live.badge")}
                </span>
              </div>
              <div className="mt-6">
                <div className="flex justify-between text-xs text-slate-500">
                  <span>{t("live.used")}</span>
                  <span className="text-slate-900">{t("live.usedOf", { used: price(33_600), total: price(99_000) })}</span>
                </div>
                <div className="mt-2 h-1.5 rounded-full bg-slate-100">
                  <div className="h-1.5 w-[34%] rounded-full bg-linear-to-r from-blue-600 to-blue-400" />
                </div>
              </div>
              <ol className="relative mt-7 space-y-5 border-l border-slate-200 pl-6">
                {[
                  ["10:02", t("live.e1"), "bg-blue-500", ""],
                  ["10:31", t("live.e2"), "bg-blue-500", ""],
                  ["10:47", t("live.e3"), "bg-amber-300", t("live.e3tag")],
                  ["11:09", t("live.e4"), "bg-red-500", t("live.e4tag")],
                  ["11:14", t("live.e5"), "bg-slate-300", t("live.e5tag")],
                ].map(([time, text, dot, tag]) => (
                  <li key={time} className="relative">
                    <span className={`absolute -left-[29px] top-1.5 h-2 w-2 rounded-full ring-4 ring-white ${dot}`} />
                    <div className="flex items-start justify-between gap-4">
                      <p className="text-sm text-slate-700">
                        <span className="mr-2 text-xs text-slate-400">{time}</span>
                        {text}
                      </p>
                      {tag ? <span className="shrink-0 text-xs text-slate-500">{tag}</span> : null}
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </Reveal>
        </div>
      </section>

      {SHOW_REVIEWS ? (
      <section data-reviews className="flex min-h-[90svh] flex-col justify-center overflow-hidden border-b border-slate-200 bg-slate-50 py-28 sm:py-36">
        <div className="mx-auto max-w-6xl px-6 text-center">
          <Reveal>
            <h2 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">{t("reviews.title")}</h2>
            <p className="mx-auto mt-6 max-w-lg text-base leading-7 text-slate-600">
              {t("reviews.text")}
            </p>
          </Reveal>
        </div>
        <div className="mt-14">
          <ClientMessages namespaces={["reviews.roles"]}>
            <ReviewMarquee />
          </ClientMessages>
        </div>
        <Reveal>
          <Cta label={start} className="mt-14 justify-center px-6" />
        </Reveal>
      </section>
      ) : null}

      {/* Every guide by name, so a visitor and a search engine reach each page from here. */}
      <section id="guides" className="flex min-h-[90svh] flex-col justify-center border-b border-slate-200 bg-white py-28 sm:py-36">
        <div className="mx-auto max-w-6xl px-6">
          <Reveal>
            <h2 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">{t("guides.title")}</h2>
            <p className="mt-6 max-w-xl text-base leading-7 text-slate-600">{t("guides.text")}</p>
          </Reveal>
          <div className="mt-14 grid gap-x-12 gap-y-12 md:grid-cols-3">
            {GUIDE_KINDS.map((kind, index) => (
              <Reveal key={kind} delay={index * 70}>
                <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">{t(`guides.kinds.${kind}`)}</h3>
                <ul className="mt-5 divide-y divide-slate-200 border-y border-slate-200">
                  {guides
                    .filter((entry) => entry.guide.kind === kind)
                    .map((entry) => (
                      <li key={entry.guide.key}>
                        <Link href={href(guidePath(entry.guide))} className="group flex items-start gap-3 py-4">
                          <Icon name={entry.guide.icon} size={18} className="mt-0.5 shrink-0 text-slate-400 transition-colors group-hover:text-blue-700" />
                          <span>
                            <span className="block text-sm font-medium leading-6 text-slate-900 transition-colors group-hover:text-blue-700">{entry.title}</span>
                            <span className="mt-1 block text-sm leading-6 text-slate-500">{entry.summary}</span>
                          </span>
                        </Link>
                      </li>
                    ))}
                </ul>
              </Reveal>
            ))}
          </div>
          <Reveal>
            <Cta label={start} className="mt-12">
              <Link className={QUIET_LINK} href={href(GUIDES_PATH)}>
                {t("guides.all")}
                <Icon name="arrow_forward" size={18} className="text-blue-700 transition-transform group-hover:translate-x-0.5" />
              </Link>
            </Cta>
          </Reveal>
        </div>
      </section>

      <section id="faq" className="flex min-h-[90svh] flex-col justify-center border-b border-slate-200 bg-white py-28 sm:py-36">
        <div className="mx-auto max-w-6xl px-6">
          <Reveal>
            <h2 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">{t("questions")}</h2>
          </Reveal>
          <div className="mt-12 grid gap-x-12 md:grid-cols-2 md:items-start">
            {faq.map(({ question, answer }, index) => (
              <Reveal key={question} delay={index * 40}>
                <details className="group border-b border-slate-200 py-5">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-6 text-base font-medium text-slate-900 [&::-webkit-details-marker]:hidden">
                    {question}
                    <Icon
                      name="add"
                      size={20}
                      className="text-slate-400 transition-transform group-open:rotate-45"
                    />
                  </summary>
                  <p className="mt-4 max-w-2xl text-sm leading-6 text-slate-500">{answer}</p>
                </details>
              </Reveal>
            ))}
          </div>
          <Reveal>
            <Cta label={start} className="mt-12">
              <ChatLink className={QUIET_LINK}>{t("final.talk")}</ChatLink>
            </Cta>
          </Reveal>
        </div>
      </section>

      <section className="border-b border-slate-200 bg-slate-50 py-16 sm:py-20" data-referral-band>
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-8 px-6 lg:flex-row lg:items-center">
          <Reveal>
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{tr("eyebrow")}</p>
              <h2 className="mt-2 font-display text-2xl font-semibold tracking-tight sm:text-3xl">
                {tr("title", { pct: String(FEE_PCT) })}
              </h2>
              <p className="mt-3 text-sm leading-6 text-slate-600">{tr("intro", { pct: String(FEE_PCT) })}</p>
            </div>
          </Reveal>
          <Reveal delay={80}>
            <div className="flex flex-wrap items-center gap-4">
              <Link className={BTN_PRIMARY} href={href("/referral")}>
                {tr("howLink")}
              </Link>
              <a
                className="text-sm font-medium text-slate-600 underline-offset-4 hover:text-slate-900 hover:underline"
                href={referralMail}
              >
                {tr("cta")}
              </a>
            </div>
          </Reveal>
        </div>
      </section>

      <section className="relative flex min-h-[90svh] flex-col items-center justify-center overflow-hidden bg-slate-900 py-28 text-center text-white sm:py-36">
        <div className="pointer-events-none absolute left-1/2 top-1/2 h-[36rem] w-[36rem] -translate-x-1/2 -translate-y-1/2 rounded-full bg-blue-500/15 blur-3xl" />
        <div className="relative mx-auto flex max-w-2xl flex-col items-center px-6">
          <Reveal>
            <h2 className="font-display text-4xl font-semibold tracking-tight sm:text-5xl">
              {t("final.title")}
            </h2>
            <p className="mx-auto mt-6 max-w-md text-base leading-7 text-slate-400">
              {t("final.text", { price: price(packagePriceCents("RECON")) })}
            </p>
          </Reveal>
          <Reveal delay={80}>
            <div className="mt-10 flex flex-wrap justify-center gap-4">
              <Link
                className="rounded-[2px] bg-linear-to-r from-white to-blue-100 px-7 py-3.5 text-sm font-medium text-slate-900 hover:to-blue-200"
                href="/start"
              >
                {t("final.start")}
              </Link>
              <ChatLink className="rounded-[2px] border border-slate-600 px-7 py-3.5 text-sm font-medium text-white hover:border-slate-400">
                {t("final.talk")}
              </ChatLink>
            </div>
          </Reveal>
        </div>
      </section>
    </main>
  );
}




