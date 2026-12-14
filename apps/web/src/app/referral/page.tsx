import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/components/icon";
import { JsonLd } from "@/components/guides/rich-text";
import { Reveal } from "@/components/reveal";
import { SiteHeader } from "@/components/site-header";
import { getI18n, getT } from "@/i18n/server";
import type { Formatters, Values } from "@/i18n/translator";
import { COMPANY } from "@/lib/company";
import { PACKAGES, formatPrice } from "@/lib/packages";
import { CLEAN_FEE_CENTS, ELITE_CLEAN_FEE_CENTS } from "@/lib/pricing";
import { FEE_PCT, PAYOUT_MIN_CENTS, REFERRAL_COOKIE_DAYS, REFERRAL_WINDOW_MONTHS, feeCents } from "@/lib/referrals";

// The public referral information page (/referral). Every amount, percentage and period on it comes
// from the code that enforces them: packages.ts, pricing.ts and referrals.ts. The legal agreement
// behind the programme is /legal/referral-terms.
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("referral");
  return {
    title: t("metaTitle"),
    description: t("metaDescription", { pct: String(FEE_PCT) }),
    alternates: { canonical: "/referral" },
  };
}

/** "€249" in English as on the homepage; other locales get their own currency format, without cents for whole euros. */
function money(f: Formatters, cents: number): string {
  if (f.locale === "en") return formatPrice(cents);
  return f.number(cents / 100, { style: "currency", currency: "EUR", minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });
}

const STEP_KEYS = ["1", "2", "3", "4", "5"] as const;
const RULE_KEYS = ["newCustomers", "firstLink", "oneReferrer", "selfReferral", "paidTests", "vat", "window", "correction"] as const;
const FAQ_KEYS = ["when", "newCustomer", "clean", "window", "vat", "own"] as const;

export default async function ReferralPage() {
  const { t, f } = await getI18n("referral");
  const tp = await getI18n("packages");
  const email = COMPANY.email;
  const values: Values = {
    pct: String(FEE_PCT),
    days: String(REFERRAL_COOKIE_DAYS),
    months: String(REFERRAL_WINDOW_MONTHS),
    min: money(f, PAYOUT_MIN_CENTS),
    deep: money(f, PACKAGES.find((entry) => entry.tier === "DEEP")?.priceCents ?? 0),
  };
  const mailto = `mailto:${email}?subject=${encodeURIComponent(t("mailSubject"))}`;

  // One example per package: 20% of the price for a normal test, 20% of the clean fee that is kept
  // for a clean result, on both agent models.
  const normalRows = PACKAGES.map((entry) => ({
    tier: entry.tier,
    name: tp.t(`${entry.tier}.name`),
    price: money(f, entry.priceCents),
    fee: money(f, feeCents(entry.priceCents)),
  }));
  const cleanRows = PACKAGES.map((entry) => ({
    tier: entry.tier,
    name: tp.t(`${entry.tier}.name`),
    flashClean: money(f, CLEAN_FEE_CENTS[entry.tier]),
    flashFee: money(f, feeCents(CLEAN_FEE_CENTS[entry.tier])),
    eliteClean: money(f, ELITE_CLEAN_FEE_CENTS[entry.tier]),
    eliteFee: money(f, feeCents(ELITE_CLEAN_FEE_CENTS[entry.tier])),
  }));

  const faq = FAQ_KEYS.map((key) => ({
    "@type": "Question",
    name: t(`faq.${key}.q`),
    acceptedAnswer: { "@type": "Answer", text: t(`faq.${key}.a`, values) },
  }));

  return (
    <main className="bg-white">
      <JsonLd data={{ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faq }} />
      <SiteHeader />

      <section className="border-b border-slate-200 bg-slate-50 pb-16 pt-32 sm:pt-36">
        <div className="mx-auto max-w-4xl px-6">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
          <h1 className="mt-4 max-w-3xl text-[clamp(1.9rem,4.6vw,3rem)] font-medium leading-[1.08] tracking-[-0.03em] text-slate-900">
            {t("title", values)}
          </h1>
          <p className="mt-5 max-w-2xl text-lg leading-8 text-slate-600">{t("intro", values)}</p>
          <div className="mt-8 flex flex-wrap items-center gap-4">
            <a
              data-referral-cta
              className="inline-flex items-center gap-2 rounded-[2px] bg-linear-to-r from-blue-600 to-blue-500 px-5 py-3 text-sm font-medium text-white hover:from-blue-700 hover:to-blue-600"
              href={mailto}
            >
              {t("cta")}
              <Icon name="arrow_forward" size={16} />
            </a>
            <a className="inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href="#how">
              {t("howLink")}
            </a>
          </div>
          <p className="mt-5 text-sm text-slate-500">
            <Link className="text-blue-700 hover:underline" href="/legal/referral-terms">
              {t("termsLink")}
            </Link>
          </p>
        </div>
      </section>

      <section id="how" className="scroll-mt-20 border-b border-slate-200 py-16 sm:py-20">
        <div className="mx-auto max-w-4xl px-6">
          <Reveal>
            <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">{t("how.title")}</h2>
            <p className="mt-4 max-w-2xl text-base leading-7 text-slate-600">{t("how.intro")}</p>
          </Reveal>
          <ol className="mt-8 space-y-4">
            {STEP_KEYS.map((step, index) => (
              <Reveal as="li" key={step} delay={(index % 3) * 60}>
                <div className="flex gap-4 rounded-[2px] border border-slate-200 bg-white p-5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] bg-blue-50 font-mono text-sm font-semibold text-blue-700">
                    {step}
                  </span>
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">{t(`how.steps.${step}.title`, values)}</h3>
                    <p className="mt-1 text-sm leading-6 text-slate-600">{t(`how.steps.${step}.text`, values)}</p>
                  </div>
                </div>
              </Reveal>
            ))}
          </ol>
        </div>
      </section>

      <section id="earn" className="scroll-mt-20 border-b border-slate-200 bg-slate-50 py-16 sm:py-20">
        <div className="mx-auto max-w-4xl px-6">
          <Reveal>
            <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">{t("earn.title")}</h2>
            <p className="mt-4 max-w-2xl text-base leading-7 text-slate-600">{t("earn.intro", values)}</p>
          </Reveal>

          <div className="mt-8 overflow-x-auto rounded-[2px] border border-slate-200 bg-white">
            <table className="w-full min-w-[420px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                  <th scope="col" className="px-4 py-3 align-top font-semibold">{t("earn.package")}</th>
                  <th scope="col" className="px-4 py-3 text-right align-top font-semibold">{t("earn.price")}</th>
                  <th scope="col" className="px-4 py-3 text-right align-top font-semibold">{t("earn.fee")}</th>
                </tr>
              </thead>
              <tbody>
                {normalRows.map((row) => (
                  <tr key={row.tier} className="border-b border-slate-100 last:border-0">
                    <td className="px-4 py-3 font-medium text-slate-900">{row.name}</td>
                    <td className="px-4 py-3 text-right font-mono text-slate-600">{row.price}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900">{row.fee}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 max-w-2xl text-xs leading-5 text-slate-500">{t("earn.note", values)}</p>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">{t("earn.early", values)}</p>

          <Reveal>
            <h3 className="mt-12 font-display text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl">{t("earn.cleanTitle")}</h3>
            <p className="mt-3 max-w-2xl text-base leading-7 text-slate-600">{t("earn.cleanIntro", values)}</p>
          </Reveal>
          <div className="mt-6 overflow-x-auto rounded-[2px] border border-slate-200 bg-white">
            <table className="w-full min-w-[640px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                  <th scope="col" className="px-4 py-3 align-top font-semibold">{t("earn.package")}</th>
                  <th scope="col" className="px-4 py-3 text-right align-top font-semibold">{t("earn.cleanFeeFlash")}</th>
                  <th scope="col" className="px-4 py-3 text-right align-top font-semibold">{t("earn.yourFeeFlash")}</th>
                  <th scope="col" className="px-4 py-3 text-right align-top font-semibold">{t("earn.cleanFeeElite")}</th>
                  <th scope="col" className="px-4 py-3 text-right align-top font-semibold">{t("earn.yourFeeElite")}</th>
                </tr>
              </thead>
              <tbody>
                {cleanRows.map((row) => (
                  <tr key={row.tier} className="border-b border-slate-100 last:border-0">
                    <td className="px-4 py-3 font-medium text-slate-900">{row.name}</td>
                    <td className="px-4 py-3 text-right font-mono text-slate-600">{row.flashClean}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900">{row.flashFee}</td>
                    <td className="px-4 py-3 text-right font-mono text-slate-600">{row.eliteClean}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900">{row.eliteFee}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="border-b border-slate-200 py-16 sm:py-20">
        <div className="mx-auto max-w-4xl px-6">
          <Reveal>
            <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">{t("rules.title")}</h2>
            <p className="mt-4 max-w-2xl text-base leading-7 text-slate-600">{t("rules.intro")}</p>
          </Reveal>
          <ul className="mt-8 space-y-3">
            {RULE_KEYS.map((key) => (
              <li key={key} className="flex gap-3 text-sm leading-6 text-slate-600">
                <Icon name="check" size={16} className="mt-1 shrink-0 text-blue-700" />
                <span>{t(`rules.${key}`, values)}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="border-b border-slate-200 bg-slate-50 py-16 sm:py-20">
        <div className="mx-auto max-w-4xl px-6">
          <Reveal>
            <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">{t("payout.title")}</h2>
          </Reveal>
          <div className="mt-6 max-w-2xl space-y-4 text-sm leading-6 text-slate-600">
            <p>{t("payout.monthly", values)}</p>
            <p>{t("payout.manual", values)}</p>
            <p>{t("payout.overview", values)}</p>
          </div>
          <p className="mt-6">
            <Link className="inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href="/legal/referral-terms">
              {t("payout.terms")}
              <Icon name="arrow_forward" size={15} className="rtl:rotate-180" />
            </Link>
          </p>
        </div>
      </section>

      <section id="faq" className="scroll-mt-20 border-b border-slate-200 py-16 sm:py-20">
        <div className="mx-auto max-w-4xl px-6">
          <Reveal>
            <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">{t("faq.title")}</h2>
          </Reveal>
          <dl className="mt-8 divide-y divide-slate-100 rounded-[2px] border border-slate-200 bg-white">
            {FAQ_KEYS.map((key) => (
              <div key={key} className="p-5">
                <dt className="text-base font-semibold text-slate-900">{t(`faq.${key}.q`)}</dt>
                <dd className="mt-2 text-sm leading-6 text-slate-600">{t(`faq.${key}.a`, values)}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section id="join" className="bg-slate-900 py-16 text-white sm:py-20">
        <div className="mx-auto max-w-4xl px-6">
          <h2 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{t("join.title")}</h2>
          <p className="mt-4 max-w-2xl text-base leading-7 text-slate-300">
            {t("join.before")}{" "}
            <a className="font-medium text-white underline underline-offset-2 hover:text-blue-200" href={`mailto:${email}`}>
              {email}
            </a>{" "}
            {t("join.after")}
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-4">
            <a
              data-referral-cta
              className="rounded-[2px] bg-linear-to-r from-white to-blue-100 px-6 py-3.5 text-sm font-medium text-slate-900 hover:to-blue-200"
              href={mailto}
            >
              {t("cta")}
            </a>
            <Link className="rounded-[2px] border border-slate-600 px-6 py-3.5 text-sm font-medium text-white hover:border-slate-400" href="/legal/referral-terms">
              {t("termsLink")}
            </Link>
          </div>
        </div>
      </section>
    </main>
  );
}
