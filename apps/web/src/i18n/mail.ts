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

/** What a stored value is, from how its name ends, and how it is written for a reader. */
const WRITTEN: Record<string, (value: Values[string], f: Formatters) => string | undefined> = {
  Cents: (value, f) => (typeof value === "number" ? f.eur(value) : undefined),
  Day: (value, f) => (typeof value === "string" ? f.date(value, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : undefined),
  Pcts: (value, f) => (typeof value === "string" ? f.list(value.split(",").map((pct) => f.number(Number(pct) / 100, { style: "percent" }))) : undefined),
};

/**
 * Stored notifications keep plain values, so each reader sees them written their way. A value whose name
 * ends in "Cents", "Day" or "Pcts" is also offered without that ending, as an amount, a date or
 * percentages: { amountCents: 5000, untilDay: "2027-03-10", atPcts: "33,66" } gives {amount} = "€50.00",
 * {until} = "10 March 2027" and {at} = "33% and 66%" in English.
 */
export function withWritten(values: Values | null | undefined, f: Formatters): Values {
  const out: Values = { ...(values || {}) };
  for (const [name, value] of Object.entries(values || {})) {
    for (const [ending, write] of Object.entries(WRITTEN)) {
      const plain = name.slice(0, -ending.length);
      if (plain && name.endsWith(ending) && out[plain] === undefined) out[plain] = write(value, f);
    }
  }
  return out;
}
