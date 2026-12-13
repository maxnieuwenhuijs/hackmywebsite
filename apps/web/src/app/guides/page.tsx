import type { Metadata } from "next";
import Link from "next/link";
import { GuideCard } from "@/components/guides/guide-card";
import { JsonLd } from "@/components/guides/rich-text";
import { Reveal } from "@/components/reveal";
import { SiteHeader } from "@/components/site-header";
import { leaveAddressWithoutText } from "@/i18n/page";
import { getI18n, getLocale, getT } from "@/i18n/server";
import { guideCard, guideValues, hasGuideText } from "@/lib/guide-content";
import { GUIDES, GUIDES_PATH, GUIDE_KINDS, guidePath } from "@/lib/guides";
import { hrefFor, pageAlternates, pageUrl } from "@/lib/page-languages";
import { shareImages } from "@/lib/share-image";
import { SITE_NAME, SITE_URL } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("guides");
  const title = t("metaTitle");
  const description = t("metaDescription");
  const locale = await getLocale();
  const alternates = pageAlternates(locale, GUIDES_PATH);
  const images = shareImages(locale, (await getT("home"))("hero.title"));
  return {
    title: `${title} | ${SITE_NAME}`,
    description,
    alternates,
    openGraph: { title, description, url: alternates.canonical, siteName: SITE_NAME, type: "website", images },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

export default async function GuidesPage() {
  await leaveAddressWithoutText(GUIDES_PATH);
  const { locale, t, f } = await getI18n("guides");
  // The address of each page in the language shown here, where that language has one.
  const href = (path: string) => hrefFor(locale, path);
  const url = pageUrl(locale, GUIDES_PATH);
  const home = await getT("home");
  const values = guideValues(f, await getT("tiers.bands"));
  const guides = GUIDES.filter(hasGuideText).map((guide) => ({ guide, ...guideCard(guide, t, values) }));

  return (
    <main className="bg-white">
      <SiteHeader />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "CollectionPage",
              "@id": url,
              name: t("metaTitle"),
              description: t("metaDescription"),
              isPartOf: { "@type": "WebSite", name: SITE_NAME, url: SITE_URL },
              mainEntity: {
                "@type": "ItemList",
                itemListElement: guides.map((entry, index) => ({
                  "@type": "ListItem",
                  position: index + 1,
                  name: entry.title,
                  url: pageUrl(locale, guidePath(entry.guide)),
                })),
              },
            },
            {
              "@type": "BreadcrumbList",
              itemListElement: [
                { "@type": "ListItem", position: 1, name: t("home"), item: pageUrl(locale, "/") },
                { "@type": "ListItem", position: 2, name: t("eyebrow"), item: url },
              ],
            },
          ],
        }}
      />

      <section className="border-b border-slate-200 pb-16 pt-32 sm:pt-36">
        <div className="mx-auto max-w-6xl px-6">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
          <h1 className="mt-4 max-w-3xl text-[clamp(1.9rem,4.6vw,3rem)] font-medium leading-[1.08] tracking-[-0.03em] text-slate-900">
            {t("title")}
          </h1>
          <p className="mt-5 max-w-2xl text-lg leading-8 text-slate-600">{t("intro")}</p>
        </div>
      </section>

      {GUIDE_KINDS.map((kind, kindIndex) => {
        const group = guides.filter((entry) => entry.guide.kind === kind);
        if (!group.length) return null;
        return (
          <section
            key={kind}
            aria-labelledby={`guides-${kind}`}
            className={`border-b border-slate-200 py-16 sm:py-20 ${kindIndex % 2 ? "bg-slate-50" : "bg-white"}`}
          >
            <div className="mx-auto max-w-6xl px-6">
              <Reveal>
                <h2 id={`guides-${kind}`} className="font-display text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">
                  {t(`kinds.${kind}.title`)}
                </h2>
                <p className="mt-4 max-w-2xl text-base leading-7 text-slate-600">{t(`kinds.${kind}.text`)}</p>
              </Reveal>
              <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {group.map((entry, index) => (
                  <Reveal key={entry.guide.key} delay={(index % 3) * 60}>
                    <GuideCard guide={entry.guide} href={href(guidePath(entry.guide))} kind={t(`kinds.${kind}.label`)} title={entry.title} summary={entry.summary} read={t("read")} />
                  </Reveal>
                ))}
              </div>
            </div>
          </section>
        );
      })}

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
