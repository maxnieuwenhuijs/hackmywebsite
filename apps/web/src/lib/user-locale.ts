// The language of an account (User.locale): mail, notifications and the sealed report use it.
// Set from the hmw-locale cookie at sign-in and whenever a signed-in user picks a language.
import { prisma } from "@/lib/db";
import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale, type Locale } from "@/i18n/config";
import { i18nFor, type I18n } from "@/i18n/mail";

export async function userLocale(userId: string | null | undefined): Promise<Locale> {
  if (!userId) return DEFAULT_LOCALE;
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { locale: true } });
    return isLocale(user?.locale) ? user.locale : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

/** The locale of the request that is running, or null outside a request (a worker call, a cron job). */
export async function requestLocaleOrNull(): Promise<Locale | null> {
  try {
    const { cookies } = await import("next/headers");
    const value = (await cookies()).get(LOCALE_COOKIE)?.value;
    return isLocale(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Locale for a mail: the account's own when the address belongs to one that has chosen a language,
 * else the locale of the request that triggered the mail, else English.
 */
export async function mailLocale(input: { userId?: string | null; email?: string | null }): Promise<Locale> {
  try {
    const where = input.userId ? { id: input.userId } : input.email ? { email: input.email } : null;
    if (where) {
      const user = await prisma.user.findUnique({ where, select: { locale: true } });
      if (isLocale(user?.locale)) return user.locale;
    }
  } catch {
    // fall through
  }
  return (await requestLocaleOrNull()) ?? DEFAULT_LOCALE;
}

/** Translator and formatters for the recipient of a mail. */
export async function mailI18n(input: { userId?: string | null; email?: string | null }, namespace?: string): Promise<I18n> {
  return i18nFor(await mailLocale(input), namespace);
}

/** Remember the language of an account. Unknown values are ignored. */
export async function saveUserLocale(userId: string, locale: unknown): Promise<boolean> {
  if (!isLocale(locale)) return false;
  const updated = await prisma.user.updateMany({ where: { id: userId, OR: [{ locale: null }, { locale: { not: locale } }] }, data: { locale } });
  return updated.count > 0;
}

/** First portal request of an account without a language: take the browser's chosen one, if any. */
export async function adoptCookieLocale(userId: string): Promise<void> {
  try {
    const locale = await requestLocaleOrNull();
    if (locale) await prisma.user.updateMany({ where: { id: userId, locale: null }, data: { locale } });
  } catch {
    // Not important enough to fail a page.
  }
}
