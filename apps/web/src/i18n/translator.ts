import { formatEur } from "@/lib/pricing";
import { intlLocale, type Locale } from "./config";
import { createTranslator as createCore, withFallback, type Messages, type Translate, type Values } from "./core";

export { withFallback };
export type { Messages, Translate, Values };

export function createTranslator(locale: Locale, messages: Messages, fallback: Messages, namespace?: string): Translate {
  return createCore(intlLocale(locale), messages, fallback, namespace);
}

/** Amounts, numbers and dates per locale. English gives exactly the formats the site had before. */
export function createFormatters(locale: Locale) {
  const intl = intlLocale(locale);
  return {
    locale,
    intl,
    eur(cents: number): string {
      if (locale === "en") return formatEur(cents);
      const value = Number.isFinite(cents) ? Math.round(cents) : 0;
      return new Intl.NumberFormat(intl, { style: "currency", currency: "EUR" }).format(value / 100);
    },
    number(value: number, options?: Intl.NumberFormatOptions): string {
      return new Intl.NumberFormat(intl, options).format(value);
    },
    date(value: Date | string | number, options?: Intl.DateTimeFormatOptions): string {
      return new Date(value).toLocaleDateString(intl, options);
    },
    dateTime(value: Date | string | number, options?: Intl.DateTimeFormatOptions): string {
      return new Date(value).toLocaleString(intl, options);
    },
    time(value: Date | string | number, options?: Intl.DateTimeFormatOptions): string {
      return new Date(value).toLocaleTimeString(intl, options);
    },
    /** "33%, 66% and 75%" */
    list(values: string[]): string {
      return new Intl.ListFormat(intl, { type: "conjunction" }).format(values);
    },
  };
}
export type Formatters = ReturnType<typeof createFormatters>;
