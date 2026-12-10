import { cache } from "react";
import { cookies, headers } from "next/headers";
import { DEFAULT_LOCALE, LOCALE_COOKIE, REQUEST_LOCALE_HEADER, isLocale, localeFromAcceptLanguage, type Locale } from "./config";
import { englishMessages, messagesFor } from "./messages";
import { createFormatters, createTranslator, type Translate } from "./translator";

/**
 * The language in the address of this request ("/nl/guides/..."), or null when the address names
 * none. The proxy sets the header on a language address and removes it from every other page
 * request (src/proxy.ts), so on a page it never comes from the visitor.
 */
export const getAddressLocale = cache(async (): Promise<Locale | null> => {
  try {
    const value = (await headers()).get(REQUEST_LOCALE_HEADER);
    return isLocale(value) ? value : null;
  } catch {
    return null;
  }
});

/**
 * The visitor's own language: the hmw-locale cookie, set by the language picker, when it names one
 * of our locales; otherwise the first language of Accept-Language that we offer; otherwise English.
 * It is what a page without a language address is shown in.
 */
export const getVisitorLocale = cache(async (): Promise<Locale> => {
  try {
    const cookie = (await cookies()).get(LOCALE_COOKIE)?.value;
    if (isLocale(cookie)) return cookie;
    return localeFromAcceptLanguage((await headers()).get("accept-language")) || DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
});

// The locale of a request, for server components, route handlers and server actions:
// 1. the language in the address, on the public pages that have an address per language;
// 2. otherwise the visitor's own language (cookie, then browser, then English).
// The address comes first so that an address always shows one language, whoever asks: a search
// engine indexes "/nl/..." as Dutch and a shared link opens in the language it was shared in.
export const getLocale = cache(async (): Promise<Locale> => (await getAddressLocale()) ?? (await getVisitorLocale()));

/** A translator for the request's locale, optionally scoped to a namespace ("home", "portal.wallet"). */
export async function getT(namespace?: string): Promise<Translate> {
  const locale = await getLocale();
  return createTranslator(locale, messagesFor(locale), englishMessages, namespace);
}

/** Amount, number and date formatting in the request's locale. */
export async function getFormat() {
  return createFormatters(await getLocale());
}

/** Translator and formatters in one call. */
export async function getI18n(namespace?: string) {
  const locale = await getLocale();
  return { locale, t: createTranslator(locale, messagesFor(locale), englishMessages, namespace), f: createFormatters(locale) };
}
