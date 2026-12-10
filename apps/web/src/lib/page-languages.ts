// Which languages a public page really exists in, and everything that follows from it: the address
// of the page for a reader, the links that lead there, and what the page tells search engines.
//
// Four kinds of page have an address per language ("Language addresses" in src/i18n/config.ts).
// A language only gets its address for a page when its message file has its own text for that
// page. One message per page decides it (the marker): the language counts when its file has that
// message and it differs from English. For a guide the marker is its title, which is also what
// loadGuide in src/lib/guide-content.ts goes by, so translate a page whole.
//
// One rule, used everywhere: the hreflang alternates, the canonical address, the sitemap, the
// links on a page and the redirect of a language address without text (src/i18n/page.ts). An
// English fallback is therefore never offered as a translation.

import { DEFAULT_LOCALE, LOCALES, isLocalizedPath, localePath, splitHref, type Locale } from "@/i18n/config";
import { ownText } from "@/i18n/messages";
import { GUIDES_PATH, guideBySlug } from "@/lib/guides";
import { SITE_URL } from "@/lib/site";

/** The message that decides whether a language has its own text for a page, or null for a page without language addresses. */
export function markerOf(path: string): string | null {
  if (path === "/") return "meta.description";
  if (path === "/sample-report") return "sampleReport.metaTitle";
  if (path === GUIDES_PATH) return "guides.metaTitle";
  const guide = path.startsWith(`${GUIDES_PATH}/`) ? guideBySlug(path.slice(GUIDES_PATH.length + 1)) : null;
  return guide ? `guides.items.${guide.key}.title` : null;
}

const known = new Map<string, readonly Locale[]>();

/** The languages a page has its own text in, English first. A page without language addresses has English only. */
export function pageLocales(path: string): readonly Locale[] {
  const marker = isLocalizedPath(path) ? markerOf(path) : null;
  if (!marker) return [DEFAULT_LOCALE];
  let locales = known.get(path);
  if (!locales) {
    locales = LOCALES.filter((locale) => locale === DEFAULT_LOCALE || ownText(locale, marker) !== null);
    // The message files only change under a running app in development.
    if (process.env.NODE_ENV === "production") known.set(path, locales);
  }
  return locales;
}

export function hasOwnText(locale: Locale, path: string): boolean {
  return pageLocales(path).includes(locale);
}

/** The address of a page for someone who reads `locale`: its language address when that language has its own text, else the English one. */
export function pagePath(locale: Locale, path: string): string {
  return hasOwnText(locale, path) ? localePath(locale, path) : path;
}

/** The same as a full address, for structured data and the sitemap. */
export function pageUrl(locale: Locale, path: string): string {
  return `${SITE_URL}${pagePath(locale, path)}`;
}

/**
 * The same for a link, which may carry a query or an anchor ("/#pricing", "/guides/x#part"). A link
 * to a page without language addresses ("/start", "mailto:...") comes back unchanged.
 */
export function hrefFor(locale: Locale, href: string): string {
  const { path, rest } = splitHref(href);
  return isLocalizedPath(path) ? `${pagePath(locale, path)}${rest}` : href;
}

/** Every address of a page by language, plus "x-default": the address for a reader whose language we do not have. */
export function languageAddresses(path: string): Record<string, string> {
  const addresses: Record<string, string> = {};
  for (const locale of pageLocales(path)) addresses[locale] = localePath(locale, path);
  addresses["x-default"] = path;
  return addresses;
}

/**
 * What a page shown in `locale` tells search engines about its addresses: its own (canonical) and
 * one per language (hreflang). Paths, which the metadata resolves against the site's address.
 */
export function pageAlternates(locale: Locale, path: string): { canonical: string; languages: Record<string, string> } {
  return { canonical: pagePath(locale, path), languages: languageAddresses(path) };
}
