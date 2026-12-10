import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/icon";
import { PrintButton } from "@/components/print-button";
import { SiteHeader } from "@/components/site-header";
import { getI18n } from "@/i18n/server";
import { COMPANY } from "@/lib/company";
import { legalDoc, legalText, LEGAL_DOCS } from "@/lib/legal";
import type { Clause } from "@/lib/legal/types";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const doc = legalDoc(slug);
  if (!doc) return {};
  const { locale } = await getI18n();
  const { text } = legalText(doc.slug, locale);
  return { title: `${text.title} | hackmywebsite.ai`, description: text.summary, alternates: { canonical: `/legal/${doc.slug}` } };
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";

// The word before an article number follows the language of the document, not the language of the site:
// a German visitor reads "Article 16" above the English text.
const ARTICLE = { nl: "Artikel", en: "Article" } as const;

function ClauseBody({ clause }: { clause: Clause }) {
  if (typeof clause === "string") return <p>{clause}</p>;
  return (
    <div>
      <p>{clause.text}</p>
      {"items" in clause ? (
        <ol className="mt-3 space-y-2">
          {clause.items.map((item, index) => (
            <li key={index} className="flex gap-3">
              <span className="w-5 shrink-0 text-slate-400">{LETTERS[index]}.</span>
              <span>{item}</span>
            </li>
          ))}
        </ol>
      ) : (
        <div className="mt-4 overflow-x-auto rounded-[2px] border border-slate-200 print:overflow-visible">
          <table className="w-full min-w-[560px] border-collapse text-left text-sm print:min-w-0">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                {clause.table.head.map((cell) => (
                  <th key={cell} className="px-4 py-3 align-top font-semibold">
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {clause.table.rows.map((row, index) => (
                <tr key={index} className="border-b border-slate-100 last:border-0">
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} className={`px-4 py-3 align-top ${cellIndex === 0 ? "font-medium text-slate-900" : ""}`}>
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default async function LegalDocumentPage({ params }: Props) {
  const { slug } = await params;
  const doc = legalDoc(slug);
  if (!doc) notFound();

  const { locale, t, f } = await getI18n("legal");
  const { text, language } = legalText(doc.slug, locale);
  const article = ARTICLE[language];
  const others = LEGAL_DOCS.filter((other) => other.slug !== doc.slug);

  return (
    <main className="bg-white">
      <div className="print:hidden">
        <SiteHeader />
      </div>

      <section className="border-b border-slate-200 pb-12 pt-32 sm:pt-36 print:pb-6 print:pt-0">
        <div className="mx-auto max-w-6xl px-6">
          <Link className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-blue-700 hover:text-blue-900 print:hidden" href="/legal">
            <Icon name="arrow_back" size={16} className="rtl:rotate-180" />
            {t("eyebrow")}
          </Link>
          <h1 lang={language} className="mt-4 max-w-3xl text-[clamp(1.9rem,4.6vw,3rem)] font-medium leading-[1.08] tracking-[-0.03em] text-slate-900">
            {text.title}
          </h1>
          <p lang={language} className="mt-5 max-w-2xl text-base leading-7 text-slate-600">
            {text.summary}
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-3 text-sm text-slate-500">
            <span>
              {t("version", {
                version: doc.version,
                date: f.date(`${doc.effective}T12:00:00Z`, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }),
              })}
            </span>
            <PrintButton label={t("print")} />
          </div>
          {locale !== language ? (
            <p className="mt-6 flex max-w-2xl gap-3 rounded-[2px] border border-slate-200 bg-slate-50 p-4 text-sm leading-6 text-slate-600 print:hidden">
              <Icon name="translate" size={18} className="mt-0.5 shrink-0 text-blue-700" />
              {t("languageNote")}
            </p>
          ) : null}
        </div>
      </section>

      <section className="py-14 print:py-6">
        <div className="mx-auto grid max-w-6xl gap-12 px-6 lg:grid-cols-[240px_minmax(0,1fr)]">
          <nav aria-label={t("contents")} className="hidden lg:block print:!hidden">
            <div className="sticky top-24 max-h-[calc(100vh-7rem)] overflow-y-auto pe-2">
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">{t("contents")}</p>
              <ol lang={language} className="mt-4 space-y-2 text-sm leading-5">
                {text.articles.map((item, index) => (
                  <li key={index}>
                    <a className="flex gap-2 text-slate-600 hover:text-blue-700" href={`#a${index + 1}`}>
                      <span className="w-5 shrink-0 text-slate-400">{index + 1}</span>
                      {item.title}
                    </a>
                  </li>
                ))}
              </ol>
            </div>
          </nav>

          <article lang={language} dir="ltr" className="min-w-0 max-w-3xl text-[15px] leading-7 text-slate-700">
            {text.preamble?.length ? (
              <div className="mb-10 space-y-4 border-b border-slate-200 pb-10">
                {text.preamble.map((paragraph, index) => (
                  <p key={index}>{paragraph}</p>
                ))}
              </div>
            ) : null}

            {text.articles.map((item, index) => (
              <section key={index} id={`a${index + 1}`} className="scroll-mt-24 border-b border-slate-100 py-9 first:pt-0 last:border-0 print:break-inside-avoid-page print:py-5">
                <h2 className="text-xl font-semibold tracking-tight text-slate-900">
                  <span className="text-slate-400">
                    {article} {index + 1}.
                  </span>{" "}
                  {item.title}
                </h2>
                <ol className="mt-5 space-y-4">
                  {item.clauses.map((clause, clauseIndex) => (
                    <li key={clauseIndex} className="flex gap-4">
                      <span className="w-9 shrink-0 text-sm font-medium leading-7 text-slate-400">
                        {index + 1}.{clauseIndex + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <ClauseBody clause={clause} />
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            ))}

            <p className="mt-10 border-t border-slate-200 pt-8 text-sm leading-6 text-slate-500">
              {COMPANY.name}, {t("registered", { kvk: COMPANY.kvk })}.{" "}
              <a className="text-blue-700 hover:text-blue-900" href={`mailto:${COMPANY.email}`}>
                {COMPANY.email}
              </a>
            </p>
          </article>
        </div>
      </section>

      <section className="border-t border-slate-200 bg-slate-50 py-14 print:hidden">
        <div className="mx-auto max-w-6xl px-6">
          <h2 className="text-xl font-semibold tracking-tight text-slate-900">{t("more")}</h2>
          <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {others.map((other) => (
              <Link
                key={other.slug}
                className="group flex items-center gap-3 rounded-[2px] border border-slate-200 bg-white px-4 py-3.5 text-sm text-slate-700 transition-colors hover:border-slate-400 hover:text-slate-900"
                href={`/legal/${other.slug}`}
              >
                <Icon name={other.icon} size={18} className="shrink-0 text-blue-700" />
                <span className="flex-1">{legalText(other.slug, locale).text.title}</span>
                <Icon name="arrow_forward" size={16} className="text-slate-400 group-hover:text-slate-700 rtl:rotate-180" />
              </Link>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
