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
import { Icon } from "@/components/icon";
import { LocaleSync } from "@/components/locale-sync";
import { Logo } from "@/components/logo";

// The company behind the site, in the last column of the footer: the name, the place, and how to reach us.
// The KvK and VAT numbers are in the line under it. Only the place name is translated ("location" has no value here).
// The details themselves are in src/lib/company.ts, which the mail footer reads too.
const COMPANY: { key: "company" | "location" | "email" | "phone"; icon: string; value?: string; href?: string }[] = [
  { key: "company", icon: "apartment", value: COMPANY_DETAILS.name, href: COMPANY_DETAILS.url },
  { key: "location", icon: "location_on" },
  { key: "email", icon: "mail", value: COMPANY_DETAILS.email, href: `mailto:${COMPANY_DETAILS.email}` },
  { key: "phone", icon: "call", value: COMPANY_DETAILS.phone, href: COMPANY_DETAILS.phoneHref },
];

// The legal column of the footer: the three a visitor looks for, the referral terms for partners, and the overview with all of them.
const LEGAL_LINKS = [
  { key: "terms", href: "/legal/terms" },
  { key: "privacy", href: "/legal/privacy" },
  { key: "cookies", href: "/legal/cookies" },
  { key: "referral", href: "/legal/referral-terms" },
  { key: "all", href: "/legal" },
] as const;

/** A column heading of the footer: small and grey, as the owner liked it in the old footer. Arabic keeps its letters joined. */
const FOOTER_HEAD = "text-xs font-semibold uppercase tracking-[0.06em] text-slate-400 rtl:tracking-normal";
const FOOTER_LINK = "w-fit text-sm text-slate-600 transition-colors hover:text-blue-700";

/** A column of links under a small heading. Not a nav of its own: the menu of the site is the one in the header. */
function FooterColumn({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h2 className={FOOTER_HEAD}>{title}</h2>
      <div className="mt-4 flex flex-col gap-3">{children}</div>
    </div>
  );
}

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
        <footer className="border-t border-blue-100 bg-blue-50/40 print:hidden" data-site-footer>
          <div className="mx-auto grid max-w-6xl grid-cols-2 gap-x-6 gap-y-10 sm:gap-x-8 px-6 py-14 sm:grid-cols-4 lg:grid-cols-[1.6fr_1fr_1fr_1.3fr_1.4fr]">
            {/* The name and the one promise of the site. */}
            <div className="col-span-2 sm:col-span-4 lg:col-span-1">
              <Link className="flex w-fit" href={hrefFor(locale, "/")} aria-label="hackmywebsite.ai">
                <Logo />
              </Link>
              <p className="mt-5 flex max-w-xs items-start gap-2.5 text-sm leading-6 text-slate-600">
                <Icon name="verified_user" size={18} className="mt-0.5 shrink-0 text-slate-600" />
                {t("tagline")}
              </p>
            </div>
            <FooterColumn title={t("heads.product")}>
              {/* A plain link, like the one in the header: the page loads at the pricing section. */}
              <a className={FOOTER_LINK} href={hrefFor(locale, "/#pricing")}>
                {t("pricing")}
              </a>
              <Link className={FOOTER_LINK} href={hrefFor(locale, "/guides")}>
                {t("guides")}
              </Link>
              <Link className={FOOTER_LINK} href={hrefFor(locale, "/referral")}>
                {t("referral")}
              </Link>
              <Link className={FOOTER_LINK} href="/start">
                {t("start")}
              </Link>
              <Link className={FOOTER_LINK} href="/login">
                {t("signIn")}
              </Link>
            </FooterColumn>
            <FooterColumn title={t("heads.help")}>
              <ChatLink className={FOOTER_LINK}>{t("contact")}</ChatLink>
              <Link className={FOOTER_LINK} href="/abuse">
                {t("reportAbuse")}
              </Link>
              {/* An answer about cookies can be changed here at any time. */}
              {measurementId ? <ConsentLink className={FOOTER_LINK}>{t("cookieChoice")}</ConsentLink> : null}
            </FooterColumn>
            {/* The agreements every account and every test fall under (src/lib/legal). */}
            <FooterColumn title={t("heads.legal")}>
              {LEGAL_LINKS.map(({ key, href }) => (
                <Link key={key} className={FOOTER_LINK} href={href}>
                  {t(`legal.${key}`)}
                </Link>
              ))}
            </FooterColumn>
            {/* Who is behind the site, as on nerd.nl. */}
            <div>
              <h2 className={FOOTER_HEAD}>{t("company.company")}</h2>
              <dl className="mt-4 space-y-3 text-sm">
                {COMPANY.map(({ key, icon, value, href }) => (
                  <div key={key} className="flex items-start gap-2.5">
                    <dt className="sr-only">{t(`company.${key}`)}</dt>
                    <Icon name={icon} size={17} className="mt-0.5 shrink-0 text-slate-600" />
                    <dd className="min-w-0 break-words text-slate-600">
                      {/* The name, the address and the number read left to right, also on an Arabic page. */}
                      {href && value ? (
                        <a dir="ltr" className="transition-colors hover:text-blue-700" href={href} {...(href.startsWith("http") ? { target: "_blank", rel: "noopener" } : {})}>
                          {/* A narrow column breaks the mail address after the @, not inside the name. A copy stays whole. */}
                          {key === "email" ? (
                            <>
                              {value.split("@")[0]}@<wbr />
                              {value.split("@")[1]}
                            </>
                          ) : (
                            value
                          )}
                        </a>
                      ) : (
                        value ?? t("company.place")
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
          {/* The registered numbers, as Dutch law asks of a website. */}
          <div className="border-t border-blue-100">
            <p className="mx-auto flex max-w-6xl flex-wrap gap-x-3 gap-y-1 px-6 py-5 text-xs text-slate-500">
              <span dir="ltr">{COMPANY_DETAILS.name}</span>
              <span className="hidden sm:inline" aria-hidden="true">
                &middot;
              </span>
              <span dir="ltr">KvK {COMPANY_DETAILS.kvk}</span>
              <span className="hidden sm:inline" aria-hidden="true">
                &middot;
              </span>
              <span>
                {t("company.vat")} <span dir="ltr">{COMPANY_DETAILS.vat}</span>
              </span>
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}

