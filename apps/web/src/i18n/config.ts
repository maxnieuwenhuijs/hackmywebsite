// The 31 languages of the customer-facing site. The locale code is used internally, in the
// hmw-locale cookie and in the language addresses of the public pages ("/nl/guides/..."); the
// picker shows the ISO 639-2/3 code next to a round flag.
// See src/i18n/server.ts for how a request's locale is chosen, and "Language addresses" at the
// end of this file for which pages have an address per language.
//
// Pure and without imports on purpose: the proxy, the language picker and the unit tests load it.

export const LOCALE_COOKIE = "hmw-locale";
export const DEFAULT_LOCALE = "en";

export const LANGUAGES = [
  { locale: "en", code: "ENG", flag: "gb", name: "English" },
  { locale: "de", code: "DEU", flag: "de", name: "Deutsch" },
  { locale: "fr", code: "FRA", flag: "fr", name: "Français" },
  { locale: "nl", code: "NLD", flag: "nl", name: "Nederlands" },
  { locale: "es", code: "SPA", flag: "es", name: "Español" },
  { locale: "it", code: "ITA", flag: "it", name: "Italiano" },
  { locale: "pt", code: "POR", flag: "pt", name: "Português" },
  { locale: "pl", code: "POL", flag: "pl", name: "Polski" },
  { locale: "bg", code: "BUL", flag: "bg", name: "Български" },
  { locale: "cs", code: "CES", flag: "cz", name: "Čeština" },
  { locale: "da", code: "DAN", flag: "dk", name: "Dansk" },
  { locale: "el", code: "ELL", flag: "gr", name: "Ελληνικά" },
  { locale: "et", code: "EST", flag: "ee", name: "Eesti" },
  { locale: "fi", code: "FIN", flag: "fi", name: "Suomi" },
  { locale: "hr", code: "HRV", flag: "hr", name: "Hrvatski" },
  { locale: "hu", code: "HUN", flag: "hu", name: "Magyar" },
  { locale: "lv", code: "LAV", flag: "lv", name: "Latviešu" },
  { locale: "lt", code: "LIT", flag: "lt", name: "Lietuvių" },
  { locale: "nb", code: "NOR", flag: "no", name: "Norsk bokmål" },
  { locale: "ro", code: "RON", flag: "ro", name: "Română" },
  { locale: "sk", code: "SLK", flag: "sk", name: "Slovenčina" },
  { locale: "sl", code: "SLV", flag: "si", name: "Slovenščina" },
  { locale: "sv", code: "SWE", flag: "se", name: "Svenska" },
  { locale: "uk", code: "UKR", flag: "ua", name: "Українська" },
  { locale: "tr", code: "TUR", flag: "tr", name: "Türkçe" },
  { locale: "ru", code: "RUS", flag: "ru", name: "Русский" },
  { locale: "ja", code: "JPN", flag: "jp", name: "日本語" },
  { locale: "ko", code: "KOR", flag: "kr", name: "한국어" },
  { locale: "zh", code: "ZHO", flag: "cn", name: "中文" },
  { locale: "hi", code: "HIN", flag: "in", name: "हिन्दी" },
  { locale: "ar", code: "ARA", flag: "sa", name: "العربية" },
] as const;

export type Locale = (typeof LANGUAGES)[number]["locale"];
export const LOCALES: readonly Locale[] = LANGUAGES.map((language) => language.locale);
export const RTL_LOCALES: readonly string[] = ["ar"];

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

export function directionOf(locale: Locale): "rtl" | "ltr" {
  return RTL_LOCALES.includes(locale as string) ? "rtl" : "ltr";
}

/** The first language of an Accept-Language header that we offer, by quality, or null. */
export function localeFromAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header) return null;
  const ranked = header
    .split(",")
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const quality = q ? Number(q.slice(2)) : 1;
      return { tag: tag.trim().toLowerCase(), quality: Number.isFinite(quality) ? quality : 0, index };
    })
    .filter((entry) => entry.tag && entry.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index);
  for (const { tag } of ranked) {
    const base = tag.split("-")[0];
    if (isLocale(base)) return base;
  }
  return null;
}

/** The locale to give Intl for dates and numbers. English keeps the en-GB formats the site always had. */
export function intlLocale(locale: Locale): string {
  return locale === "en" ? "en-GB" : locale;
}

// ------------------------------------------------------------- language addresses
//
// Four kinds of page have one address per language: the homepage, the sample report, the guides
// page and every guide. English keeps the address without a prefix ("/guides/<slug>"); every other
// language puts its code in front ("/nl/guides/<slug>", and "/nl" for the homepage). Nothing else
// has a language address: the portal, /admin, /login, /delivery and the API are found at one
// address only, in the language of the cookie or the browser.
//
// src/proxy.ts maps a language address onto the page that serves it and tells that page which
// language was asked for (REQUEST_LOCALE_HEADER). Whether a language really has its own text for a
// page is not decided here: see src/lib/page-languages.ts.

/** Set by the proxy on a request for a language address, and removed from every other page request. */
export const REQUEST_LOCALE_HEADER = "x-hmw-locale";

const GUIDE_ADDRESS = /^\/guides\/[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Whether a path (no language prefix, no query, no anchor) is a page that has language addresses. */
export function isLocalizedPath(path: string): boolean {
  return path === "/" || path === "/sample-report" || path === "/guides" || GUIDE_ADDRESS.test(path);
}

/**
 * "/nl/guides/x" gives { locale: "nl", path: "/guides/x" } and "/nl" gives { locale: "nl", path: "/" }.
 * A path that is not a language address comes back as it is, with locale null: "/guides/x",
 * "/nl/login" and "/xx/guides" alike. "/en/guides/x" is read as English, so the proxy can send it
 * to the address English really has.
 */
export function splitLocalePath(pathname: string): { locale: Locale | null; path: string } {
  const match = /^\/([a-z]{2})(\/.*)?$/.exec(pathname);
  if (match && isLocale(match[1])) {
    const path = match[2] && match[2] !== "/" ? match[2] : "/";
    if (isLocalizedPath(path)) return { locale: match[1], path };
  }
  return { locale: null, path: pathname };
}

/**
 * The language in front of an address that is not a language address: "/nl/nothing-here" and
 * "/nl/login" give "nl". Such an address is not found, and the page that says so is shown in the
 * language that was asked for. No page of ours starts with a language code (a unit test checks it).
 */
export function prefixLocale(pathname: string): Locale | null {
  const match = /^\/([a-z]{2})(?:\/|$)/.exec(pathname);
  return match && isLocale(match[1]) ? match[1] : null;
}

/** The address of a page in a language: "/nl/guides/x" for Dutch, "/guides/x" for English. */
export function localePath(locale: Locale, path: string): string {
  if (locale === DEFAULT_LOCALE || !isLocalizedPath(path)) return path;
  return path === "/" ? `/${locale}` : `/${locale}${path}`;
}

/** "/guides/x#part" gives the path "/guides/x" and the rest "#part"; "/#pricing" gives "/" and "#pricing". */
export function splitHref(href: string): { path: string; rest: string } {
  const at = href.search(/[?#]/);
  return at < 0 ? { path: href, rest: "" } : { path: href.slice(0, at), rest: href.slice(at) };
}
