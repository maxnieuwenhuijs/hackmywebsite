import { cache } from "react";
import { cookies, headers } from "next/headers";
import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale, localeFromAcceptLanguage, type Locale } from "./config";
import { englishMessages, messagesFor } from "./messages";
import { createFormatters, createTranslator, type Translate } from "./translator";

// The locale of a request, for server components, route handlers and server actions:
// 1. the hmw-locale cookie, set by the language picker, when it names one of our locales;
// 2. otherwise the first language of Accept-Language that we offer;
// 3. otherwise English.
export const getLocale = cache(async (): Promise<Locale> => {
  try {
    const cookie = (await cookies()).get(LOCALE_COOKIE)?.value;
    if (isLocale(cookie)) return cookie;
    return localeFromAcceptLanguage((await headers()).get("accept-language")) || DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
});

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
