"use client";

import { createContext, useContext, useMemo } from "react";
import type { Locale } from "./config";
import { createFormatters, createTranslator, type Messages, type Translate } from "./translator";

// Client components get the locale and their messages (English already merged in) through this
// provider. The root layout passes only the few namespaces every page needs; a page wraps a
// client component that needs more in <ClientMessages> (src/i18n/client-messages.tsx), which
// nests another provider. Messages travel in the page's HTML, so a page never ships text it
// does not use.
const I18nContext = createContext<{ locale: Locale; messages: Messages }>({ locale: "en", messages: {} });

function deepMerge(base: Messages, extra: Messages): Messages {
  const out: Messages = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    const current = out[key];
    out[key] = typeof value === "object" && typeof current === "object" ? deepMerge(current, value) : value;
  }
  return out;
}

export function I18nProvider({ locale, messages, children }: { locale: Locale; messages: Messages; children: React.ReactNode }) {
  const parent = useContext(I18nContext);
  const value = useMemo(() => ({ locale, messages: deepMerge(parent.messages, messages) }), [locale, messages, parent.messages]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useLocale(): Locale {
  return useContext(I18nContext).locale;
}

export function useT(namespace?: string): Translate {
  const { locale, messages } = useContext(I18nContext);
  return useMemo(() => createTranslator(locale, messages, messages, namespace), [locale, messages, namespace]);
}

export function useFormat() {
  const locale = useLocale();
  return useMemo(() => createFormatters(locale), [locale]);
}
