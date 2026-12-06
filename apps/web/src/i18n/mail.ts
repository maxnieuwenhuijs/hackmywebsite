// Translators outside a request: mail, the sealed report bundle, notifications rendered for a stored
// locale. No next/headers here, so worker calls, webhooks and cron jobs can use it.
import { DEFAULT_LOCALE, isLocale, type Locale } from "./config";
import { englishMessages, messagesFor } from "./messages";
import { createFormatters, createTranslator, type Formatters, type Translate, type Values } from "./translator";

export type { Locale, Translate, Formatters, Values };

/** A stored or requested locale, or English when it is not one of ours. */
export function localeOrDefault(value: unknown): Locale {
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

export type I18n = { locale: Locale; t: Translate; f: Formatters };

/** Translator and formatters for one locale, optionally scoped to a namespace ("emails.signIn"). */
export function i18nFor(locale: unknown, namespace?: string): I18n {
  const l = localeOrDefault(locale);
  return { locale: l, t: createTranslator(l, messagesFor(l), englishMessages, namespace), f: createFormatters(l) };
}

/**
 * Values whose name ends in "Cents" are also offered without the suffix, formatted as an amount in the
 * locale: { amountCents: 5000 } gives {amount} = "€50.00" in English. Stored notifications keep cents, so
 * the amount is written the reader's way.
 */
export function withAmounts(values: Values | null | undefined, f: Formatters): Values {
  const out: Values = { ...(values || {}) };
  for (const [name, value] of Object.entries(values || {})) {
    if (name.endsWith("Cents") && typeof value === "number") {
      const plain = name.slice(0, -"Cents".length);
      if (out[plain] === undefined) out[plain] = f.eur(value);
    }
  }
  return out;
}
