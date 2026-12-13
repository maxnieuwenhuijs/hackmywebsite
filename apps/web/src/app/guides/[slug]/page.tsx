import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { GuideCard } from "@/components/guides/guide-card";
import { GuideFigure } from "@/components/guides/guide-figure";
import { JsonLd, RichText } from "@/components/guides/rich-text";
import { Icon } from "@/components/icon";
import { SiteHeader } from "@/components/site-header";
import { englishMessages } from "@/i18n/messages";
import { leaveAddressWithoutText } from "@/i18n/page";
import { getI18n, getT } from "@/i18n/server";
import { createTranslator } from "@/i18n/translator";
import { guideCard, guideScreens, guideValues, hasGuideText, loadGuide, type GuideSection } from "@/lib/guide-content";
import { GUIDES_PATH, guideByKey, guideBySlug, guidePath, plainText, type Guide } from "@/lib/guides";
import { hrefFor, pageAlternates, pageUrl } from "@/lib/page-languages";
import { shareImages } from "@/lib/share-image";
import { SITE_NAME, SITE_URL } from "@/lib/site";

type Props = { params: Promise<{ slug: string }> };

const H2 = "font-display scroll-mt-24 text-2xl font-semibold tracking-tight text-slate-900 sm:text-[1.75rem]";

async function readGuide(slug: string) {
  const guide = guideBySlug(slug);
  if (!guide || !hasGuideText(guide)) return null;
  const { locale, t, f } = await getI18n("guides");
  const values = guideValues(f, await getT("tiers.bands"));
  const english = createTranslator("en", englishMessages, englishMessages, "guides");
  return { guide, locale, t, f, values, content: loadGuide(guide, t, english, values, locale) };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = await readGuide((await params).slug);
  if (!page) return {};
  const { guide, locale, content } = page;
  // The address of the language shown, and the addresses of the languages that have this guide.
  const alternates = pageAlternates(locale, guidePath(guide));
  const images = shareImages(locale, (await getT("home"))("hero.title"));
  return {
    title: `${content.metaTitle} | ${SITE_NAME}`,
    description: content.metaDescription,
    alternates,
    openGraph: {
      title: content.metaTitle,
      description: content.metaDescription,
      url: alternates.canonical,
      siteName: SITE_NAME,
      type: "article",
      publishedTime: guide.published,
      modifiedTime: guide.updated,
      images,
    },
    twitter: { card: "summary_large_image", title: content.metaTitle, description: content.metaDescription, images },
  };
}

function Section({ section }: { section: GuideSection }) {
  return (
    <section aria-labelledby={section.id} className="mt-14">
      <h2 id={section.id} className={H2}>
        {section.title}
      </h2>
      {section.paragraphs.map((paragraph, index) => (
        <p key={index} className="mt-4 text-base leading-7 text-slate-700">
          <RichText text={paragraph} />
        </p>
      ))}
      {section.steps.length ? (
        <ol className="mt-6 space-y-3">
          {section.steps.map((step, index) => (
            <li key={index} className="overflow-hidden rounded-[2px] border border-slate-200 bg-white p-5">
              <div className="flex gap-4">
                <span aria-hidden="true" className="text-xs font-semibold leading-6 text-slate-400">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <div>
                  <h3 className="text-base font-semibold text-slate-900">{step.title}</h3>
                  <p className="mt-1 text-sm leading-6 text-slate-600">
                    <RichText text={step.text} />
                  </p>
                </div>
              </div>
              {step.figures.map((picture) => (
                <GuideFigure key={picture.name} picture={picture} inStep />
              ))}
            </li>
          ))}
        </ol>
      ) : null}
      {section.points.length ? (
        <ul className="mt-6 grid gap-3 sm:grid-cols-2">
          {section.points.map((point, index) => (
            <li key={index} className="rounded-[2px] border border-slate-200 bg-white p-5">
              <h3 className="text-base font-semibold text-slate-900">{point.title}</h3>
              <p className="mt-1 text-sm leading-6 text-slate-600">
                <RichText text={point.text} />
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      {section.list.length ? (
        <ul className="mt-5 space-y-3">
          {section.list.map((item, index) => (
            <li key={index} className="flex gap-3 text-base leading-7 text-slate-700">
              <Icon name="check" size={18} className="mt-1.5 shrink-0 text-blue-700" />
              <span>
                <RichText text={item} />
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {section.table ? (
        <div className="mt-6 overflow-x-auto rounded-[2px] border border-slate-200">
          <table className="w-full min-w-[600px] border-collapse text-start text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
              <tr>
                {section.table.head.map((cell, index) => (
                  <th key={index} scope="col" className="px-4 py-3 text-start font-semibold">
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {section.table.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className="border-t border-slate-100 align-top">
                  {row.map((cell, index) =>
                    index === 0 ? (
                      <th key={index} scope="row" className="px-4 py-3 text-start font-medium text-slate-900">
                        {cell}
                      </th>
                    ) : (
                      <td key={index} className="px-4 py-3 leading-6 text-slate-600">
                        <RichText text={cell} />
                      </td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {section.code.map((sample, index) => (
        <figure key={index} className="mt-5 overflow-hidden rounded-[2px] border border-slate-800 bg-slate-900">
          <figcaption className="border-b border-slate-700/70 px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-400">
            {sample.label}
          </figcaption>
          <pre dir="ltr" className="font-code overflow-x-auto p-4 text-left text-[12.5px] leading-6 text-slate-200">
            <code>{sample.code}</code>
          </pre>
        </figure>
      ))}
      {section.figures.map((picture) => (
        <GuideFigure key={picture.name} picture={picture} />
      ))}
      {section.after.map((paragraph, index) => (
        <p key={index} className="mt-4 text-base leading-7 text-slate-700">
          <RichText text={paragraph} />
        </p>
      ))}
    </section>
  );
}

export default async function GuidePage({ params }: Props) {
  const page = await readGuide((await params).slug);
  if (!page) notFound();
  const { guide, locale, t, f, values, content } = page;
  await leaveAddressWithoutText(guidePath(guide));
  const home = await getT("home");
  // The address of each page in the language shown here, where that language has one.
  const href = (path: string) => hrefFor(locale, path);
  const url = pageUrl(locale, guidePath(guide));
  // A guide this language has no text for is shown in English, at the English address: say so to
  // browsers and search engines.
  const language = content.translated ? locale : "en";
  const kind = t(`kinds.${guide.kind}.label`);
  const related = guide.related
    .map((key) => guideByKey(key))
    .filter((entry): entry is Guide => entry !== null && hasGuideText(entry))
    .map((entry) => ({ guide: entry, ...guideCard(entry, t, values) }));
  const contents = [
    ...content.sections.map((section) => ({ id: section.id, title: section.title })),
    ...(content.faq.length ? [{ id: "questions", title: t("questions") }] : []),
  ];
  const howTo = guide.howToSection === undefined ? null : content.sections[guide.howToSection];
  const organisation = { "@type": "Organization", name: SITE_NAME, url: SITE_URL, logo: `${SITE_URL}/icon.svg` };
  const screens = guideScreens(guide, language).map((src) => `${SITE_URL}${src}`);

  return (
    <main className="bg-white">
      <SiteHeader />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": guide.kind === "tutorial" ? "TechArticle" : "Article",
              "@id": `${url}#article`,
              headline: content.title,
              description: content.metaDescription,
              inLanguage: language,
              datePublished: guide.published,
              dateModified: guide.updated,
              ...(screens.length ? { image: screens } : {}),
              mainEntityOfPage: url,
              author: organisation,
              publisher: organisation,
            },
            {
              "@type": "BreadcrumbList",
              itemListElement: [
                { "@type": "ListItem", position: 1, name: t("home"), item: pageUrl(locale, "/") },
                { "@type": "ListItem", position: 2, name: t("eyebrow"), item: pageUrl(locale, GUIDES_PATH) },
                { "@type": "ListItem", position: 3, name: content.title, item: url },
              ],
            },
            ...(content.faq.length
              ? [
                  {
                    "@type": "FAQPage",
                    "@id": `${url}#questions`,
                    mainEntity: content.faq.map((item) => ({
                      "@type": "Question",
                      name: plainText(item.q),
                      acceptedAnswer: { "@type": "Answer", text: plainText(item.a) },
                    })),
                  },
                ]
              : []),
            ...(howTo && howTo.steps.length
              ? [
                  {
                    "@type": "HowTo",
                    "@id": `${url}#${howTo.id}`,
                    name: content.title,
                    description: content.summary,
                    step: howTo.steps.map((step, index) => ({
                      "@type": "HowToStep",
                      position: index + 1,
                      name: plainText(step.title),
                      text: plainText(step.text),
                      ...(step.figures[0] ? { image: `${SITE_URL}${step.figures[0].wide.src}` } : {}),
                    })),
                  },
                ]
              : []),
          ],
        }}
      />

      <article lang={language}>
        <header className="border-b border-slate-200 pb-14 pt-32 sm:pt-36">
          <div className="mx-auto max-w-6xl px-6">
            <nav aria-label={t("breadcrumb")}>
              <ol className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <li>
                  <Link className="hover:text-slate-900" href={href("/")}>
                    {t("home")}
                  </Link>
                </li>
                <li aria-hidden="true">/</li>
                <li>
                  <Link className="hover:text-slate-900" href={href(GUIDES_PATH)}>
                    {t("eyebrow")}
                  </Link>
                </li>
                <li aria-hidden="true">/</li>
                <li className="font-semibold uppercase tracking-[0.06em] text-blue-700">{kind}</li>
              </ol>
            </nav>
            <h1 className="mt-5 max-w-3xl text-[clamp(1.9rem,4.6vw,3rem)] font-medium leading-[1.08] tracking-[-0.03em] text-slate-900">
              {content.title}
            </h1>
            <p className="mt-5 max-w-2xl text-lg leading-8 text-slate-600">{content.summary}</p>
            <p className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
              <time dateTime={guide.updated}>
                {t("updated", { date: new Date(guide.updated).toLocaleDateString(content.translated ? f.intl : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) })}
              </time>
              <span aria-hidden="true">·</span>
              <span>{t("minutes", { minutes: content.minutes })}</span>
            </p>
          </div>
        </header>

        <div className="mx-auto grid max-w-6xl gap-x-16 px-6 pb-20 pt-12 lg:grid-cols-[minmax(0,1fr)_15rem]">
          <div className="min-w-0 max-w-3xl">
            {content.intro.map((paragraph, index) => (
              <p key={index} className={`text-base leading-7 text-slate-700 ${index ? "mt-4" : ""}`}>
                <RichText text={paragraph} />
              </p>
            ))}

            {content.takeaways.length ? (
              <div className="mt-8 rounded-[2px] border border-blue-200 bg-blue-50/60 p-6">
                <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("inShort")}</p>
                <ul className="mt-4 space-y-2.5">
                  {content.takeaways.map((item, index) => (
                    <li key={index} className="flex gap-3 text-sm leading-6 text-slate-700">
                      <Icon name="check" size={18} className="mt-0.5 shrink-0 text-blue-700" />
                      <span>
                        <RichText text={item} />
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <details className="mt-8 rounded-[2px] border border-slate-200 p-5 lg:hidden">
              <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-semibold text-slate-900 [&::-webkit-details-marker]:hidden">
                {t("onThisPage")}
                <Icon name="expand_more" size={20} className="text-slate-400" />
              </summary>
              <ol className="mt-4 space-y-2 text-sm leading-6">
                {contents.map((entry) => (
                  <li key={entry.id}>
                    <a className="text-slate-600 hover:text-slate-900" href={`#${entry.id}`}>
                      {entry.title}
                    </a>
                  </li>
                ))}
              </ol>
            </details>

            {content.sections.map((section) => (
              <Section key={section.id} section={section} />
            ))}

            {content.faq.length ? (
              <section aria-labelledby="questions" className="mt-16">
                <h2 id="questions" className={H2}>
                  {t("questions")}
                </h2>
                <div className="mt-4">
                  {content.faq.map((item, index) => (
                    <details key={index} className="group border-b border-slate-200 py-5">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-6 text-base font-medium text-slate-900 [&::-webkit-details-marker]:hidden">
                        <h3>{item.q}</h3>
                        <Icon name="add" size={20} className="text-slate-400 transition-transform group-open:rotate-45" />
                      </summary>
                      <p className="mt-4 max-w-2xl text-sm leading-6 text-slate-600">
                        <RichText text={item.a} />
                      </p>
                    </details>
                  ))}
                </div>
              </section>
            ) : null}
          </div>

          <aside className="hidden lg:block">
            <div className="sticky top-24">
              <nav aria-label={t("onThisPage")}>
                <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">{t("onThisPage")}</p>
                <ol className="mt-4 space-y-2.5 border-s border-slate-200 ps-4 text-sm leading-5">
                  {contents.map((entry) => (
                    <li key={entry.id}>
                      <a className="text-slate-500 hover:text-slate-900" href={`#${entry.id}`}>
                        {entry.title}
                      </a>
                    </li>
                  ))}
                </ol>
              </nav>
              <Link
                href="/start"
                className="group mt-8 inline-flex items-center gap-2 rounded-[2px] bg-linear-to-r from-blue-600 to-blue-500 px-4 py-2.5 text-sm font-medium text-white shadow-[0_10px_24px_-14px_rgba(37,99,235,0.55)] hover:from-blue-700 hover:to-blue-600"
              >
                {home("cta.start")}
                <Icon name="arrow_forward" size={16} className="transition-transform group-hover:translate-x-0.5" />
              </Link>
            </div>
          </aside>
        </div>
      </article>

      {related.length ? (
        <section aria-labelledby="related" className="border-t border-slate-200 bg-slate-50 py-16 sm:py-20">
          <div className="mx-auto max-w-6xl px-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <h2 id="related" className="font-display text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">
                {t("related")}
              </h2>
              <Link className="group inline-flex items-center gap-2 text-sm text-slate-500 hover:text-slate-900" href={href(GUIDES_PATH)}>
                {t("all")}
                <Icon name="arrow_forward" size={18} className="text-blue-700 transition-transform group-hover:translate-x-0.5" />
              </Link>
            </div>
            <div className="mt-10 grid gap-4 md:grid-cols-3">
              {related.map((entry) => (
                <GuideCard
                  key={entry.guide.key}
                  guide={entry.guide}
                  href={href(guidePath(entry.guide))}
                  kind={t(`kinds.${entry.guide.kind}.label`)}
                  title={entry.title}
                  summary={entry.summary}
                  read={t("read")}
                />
              ))}
            </div>
          </div>
        </section>
      ) : null}

      <section className="bg-slate-900 py-20 text-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-8 px-6 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="font-display max-w-lg text-3xl font-semibold tracking-tight">{home("final.title")}</h2>
            <p className="mt-4 max-w-md text-base leading-7 text-slate-400">{home("final.text", { price: String(values.quick) })}</p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <Link
              className="rounded-[2px] bg-linear-to-r from-white to-blue-100 px-6 py-3.5 text-sm font-medium text-slate-900 hover:to-blue-200"
              href="/start"
            >
              {home("final.start")}
            </Link>
            <Link className="rounded-[2px] border border-slate-600 px-6 py-3.5 text-sm font-medium text-white hover:border-slate-400" href={href("/sample-report")}>
              {home("evidence.cta")}
            </Link>
          </div>
        </div>
      </section>
    </main>
  );
}
