import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { directionOf } from "@/i18n/config";
import { I18nProvider } from "@/i18n/client";
import { messagesFor } from "@/i18n/messages";
import { GLOBAL_CLIENT_NAMESPACES, pickMessages } from "@/i18n/client-messages";
import { getLocale, getT, getVisitorLocale } from "@/i18n/server";
import { chatProvider } from "@/lib/chat-core";
import { COMPANY as COMPANY_DETAILS } from "@/lib/company";
import { measurementIdFrom } from "@/lib/consent";
import { hrefFor } from "@/lib/page-languages";
import { shareImages } from "@/lib/share-image";
import { FIRST_FONTS, FONTS_URL } from "@/lib/site-assets";
import { SITE_NAME, SITE_URL } from "@/lib/site";
import { countLanding } from "@/lib/visit-log";
import { ChatHost } from "@/components/chat/chat-host";
import { ChatLink } from "@/components/chat/chat-link";
import { Consent, ConsentLink } from "@/components/consent";
import { LocaleSync } from "@/components/locale-sync";
import { Logo } from "@/components/logo";

// The company behind the site, shown in the footer. Only the company itself is Nerd B.V.; the email address is the
// site's own. Only the place name is translated ("location" has no value here).
// The details themselves are in src/lib/company.ts, which the mail footer reads too.
const COMPANY: { key: "company" | "location" | "email" | "phone" | "kvk" | "vat"; value?: string; href?: string }[] = [
  { key: "company", value: COMPANY_DETAILS.name, href: COMPANY_DETAILS.url },
  { key: "location" },
  { key: "email", value: COMPANY_DETAILS.email, href: `mailto:${COMPANY_DETAILS.email}` },
  { key: "phone", value: COMPANY_DETAILS.phone, href: COMPANY_DETAILS.phoneHref },
  { key: "kvk", value: COMPANY_DETAILS.kvk },
  { key: "vat", value: COMPANY_DETAILS.vat },
];

// The legal links of the footer: the three a visitor looks for, the referral terms for partners, and the overview with all of them.
const LEGAL_LINKS = [
  { key: "terms", href: "/legal/terms" },
  { key: "privacy", href: "/legal/privacy" },
  { key: "cookies", href: "/legal/cookies" },
  { key: "referral", href: "/legal/referral-terms" },
  { key: "all", href: "/legal" },
] as const;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("meta");
  // The picture of a shared link, in the language of the page (src/lib/share-image.ts).
  const images = shareImages(await getLocale(), (await getT("home"))("hero.title"));
  return {
    title: t("title"),
    description: t("description"),
    metadataBase: new URL(SITE_URL),
    openGraph: {
      title: t("title"),
      description: t("ogDescription"),
      url: SITE_URL,
      siteName: SITE_NAME,
      type: "website",
      images,
    },
    twitter: { card: "summary_large_image", title: t("title"), description: t("ogDescription"), images },
  };
}

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const locale = await getLocale();
  const visitor = await getVisitorLocale();
  const t = await getT("footer");
  // Where this visitor came from, as a count without a visitor (src/lib/visit-log.ts).
  await countLanding();
  // Google Analytics is used only where its measurement id is set, and only for a visitor who agreed
  // (src/components/consent.tsx). Without the id there is no question, no cookie and no tag.
  const measurementId = measurementIdFrom(process.env.GA_MEASUREMENT_ID);
  return (
    <html lang={locale} dir={directionOf(locale)}>
      <head>
        {/* Our own files (src/lib/site-assets.ts): no other party is asked for a font. */}
        {FIRST_FONTS.map((file) => (
          <link key={file} rel="preload" href={`${FONTS_URL}/${file}`} as="font" type="font/woff2" crossOrigin="anonymous" />
        ))}
        <link href={`${FONTS_URL}/fonts.css`} rel="stylesheet" />
      </head>
      <body className="min-h-screen bg-slate-50 font-sans text-slate-900 antialiased">
        <I18nProvider locale={locale} messages={pickMessages(messagesFor(locale), GLOBAL_CLIENT_NAMESPACES)}>
          {children}
          {/* The window behind every "Questions?". Without a key it opens with the mail button only. */}
          <ChatHost available={chatProvider() !== null} />
          {measurementId ? <Consent measurementId={measurementId} /> : null}
        </I18nProvider>
        <LocaleSync shown={locale} visitor={visitor} />
        <footer className="border-t border-slate-200 bg-white print:hidden">
          <div className="mx-auto flex max-w-6xl flex-col gap-3 px-6 py-8 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between">
            <Link className="flex w-fit" href={hrefFor(locale, "/")} aria-label="hackmywebsite.ai">
              <Logo />
            </Link>
            <p>
              {t("tagline")}
            </p>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {/* A plain link, like the one in the header: the page loads at the pricing section. */}
              <a className="hover:text-slate-900" href={hrefFor(locale, "/#pricing")}>
                {t("pricing")}
              </a>
              <Link className="hover:text-slate-900" href={hrefFor(locale, "/guides")}>
                {t("guides")}
              </Link>
              <Link className="hover:text-slate-900" href={hrefFor(locale, "/referral")}>
                {t("referral")}
              </Link>
              <Link className="hover:text-slate-900" href="/start">
                {t("start")}
              </Link>
              <Link className="hover:text-slate-900" href="/login">
                {t("signIn")}
              </Link>
              <Link className="hover:text-slate-900" href="/abuse">
                {t("reportAbuse")}
              </Link>
              <ChatLink className="hover:text-slate-900">{t("contact")}</ChatLink>
            </div>
          </div>
          {/* Who is behind the site: the company's registered details, as on nerd.nl. */}
          <div className="border-t border-slate-100">
            <dl className="mx-auto grid max-w-6xl grid-cols-2 gap-x-8 gap-y-5 px-6 py-8 text-xs sm:grid-cols-3 lg:grid-cols-6">
              {COMPANY.map(({ key, value, href }) => (
                <div key={key}>
                  <dt className="font-semibold uppercase tracking-[0.06em] text-slate-400">{key === "kvk" ? "KvK" : t(`company.${key}`)}</dt>
                  <dd className="mt-1.5 text-slate-600">
                    {href ? (
                      <a className="hover:text-slate-900" href={href} {...(href.startsWith("http") ? { target: "_blank", rel: "noopener" } : {})}>
                        {value ?? t("company.place")}
                      </a>
                    ) : (
                      value ?? t("company.place")
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
          {/* The agreements every account and every test fall under (src/lib/legal). */}
          <div className="border-t border-slate-100">
            <nav className="mx-auto flex max-w-6xl flex-wrap gap-x-6 gap-y-2 px-6 py-5 text-xs text-slate-500" aria-label={t("legal.all")}>
              {LEGAL_LINKS.map(({ key, href }) => (
                <Link key={key} className="hover:text-slate-900" href={href}>
                  {t(`legal.${key}`)}
                </Link>
              ))}
              {/* An answer about cookies can be changed here at any time. */}
              {measurementId ? <ConsentLink className="hover:text-slate-900">{t("cookieChoice")}</ConsentLink> : null}
            </nav>
          </div>
        </footer>
      </body>
    </html>
  );
}

