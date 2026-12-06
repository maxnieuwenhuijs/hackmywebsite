// The 31 languages of the customer-facing site. The locale code is used internally and in
// the hmw-locale cookie; the picker shows the ISO 639-2/3 code next to a round flag.
// URLs never carry a locale: see src/i18n/server.ts for how a request's locale is chosen.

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
