import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/components/icon";
import { SiteHeader } from "@/components/site-header";
import { getI18n, getT } from "@/i18n/server";
import { COMPANY } from "@/lib/company";
import { legalText, LEGAL_DOCS } from "@/lib/legal";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("legal");
  return { title: t("metaTitle"), description: t("metaDescription"), alternates: { canonical: "/legal" } };
}

export default async function LegalOverviewPage() {
  const { locale, t, f } = await getI18n("legal");

  return (
    <main className="bg-white">
      <SiteHeader />

      <section className="border-b border-slate-200 pb-14 pt-32 sm:pt-36">
        <div className="mx-auto max-w-4xl px-6">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
          <h1 className="mt-4 text-[clamp(1.9rem,4.6vw,3rem)] font-medium leading-[1.08] tracking-[-0.03em] text-slate-900">{t("title")}</h1>
          <p className="mt-5 max-w-2xl text-base leading-7 text-slate-600">{t("intro")}</p>
        </div>
      </section>

      <section className="border-b border-slate-200 py-14">
        <div className="mx-auto grid max-w-4xl gap-4 px-6 sm:grid-cols-2">
          {LEGAL_DOCS.map((doc) => {
            const { text, language } = legalText(doc.slug, locale);
            return (
              <Link
                key={doc.slug}
                className="card-lift group flex h-full flex-col rounded-[2px] border border-slate-200 bg-white p-6 transition-colors hover:border-slate-400"
                href={`/legal/${doc.slug}`}
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-[2px] bg-linear-to-br from-blue-600 to-blue-500 text-white">
                  <Icon name={doc.icon} size={18} />
                </span>
                <h2 lang={language} className="mt-5 text-base font-semibold text-slate-900">
                  {text.title}
                </h2>
                <p lang={language} className="mt-2 flex-1 text-sm leading-6 text-slate-600">
                  {text.summary}
                </p>
                <p className="mt-5 flex items-center justify-between gap-3 text-xs text-slate-400">
                  {t("version", {
                    version: doc.version,
                    date: f.date(`${doc.effective}T12:00:00Z`, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }),
                  })}
                  <Icon name="arrow_forward" size={16} className="text-slate-400 group-hover:text-slate-700 rtl:rotate-180" />
                </p>
              </Link>
            );
          })}
        </div>
      </section>

      <section className="py-14">
        <div className="mx-auto max-w-4xl px-6">
          <h2 className="text-xl font-semibold tracking-tight text-slate-900">{t("questionsTitle")}</h2>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">
            {/* The company name ends in a full stop of its own ("B.V."): where it closes a sentence, one is enough. */}
            {t("questionsText", { company: COMPANY.name }).replace("..", ".")}{" "}
            <a className="text-blue-700 hover:text-blue-900" href={`mailto:${COMPANY.email}`}>
              {COMPANY.email}
            </a>
          </p>
        </div>
      </section>
    </main>
  );
}
