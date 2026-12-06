// Pure translation core without app imports, so the unit tests load it directly.
import { IntlMessageFormat } from "intl-messageformat";

// A small ICU translator shared by server and client. Messages are nested objects; a key is a
// dotted path. A key missing in the locale falls back to English, a key missing in English
// returns the key itself, and a message that fails to format falls back the same way: a
// translation can never crash a page.

export type Messages = { [key: string]: string | Messages };
export type Values = Record<string, string | number | Date | boolean | null | undefined>;
export type Translate = (key: string, values?: Values) => string;

function lookup(messages: Messages | undefined, path: string): string | undefined {
  let node: string | Messages | undefined = messages;
  for (const part of path.split(".")) {
    if (!node || typeof node === "string") return undefined;
    node = node[part];
  }
  return typeof node === "string" ? node : undefined;
}

const cache = new Map<string, IntlMessageFormat | null>();

function format(locale: string, message: string, values?: Values): string | undefined {
  if (!values && !message.includes("{")) return message;
  const cacheKey = `${locale}\u0000${message}`;
  let compiled = cache.get(cacheKey);
  if (compiled === undefined) {
    try {
      compiled = new IntlMessageFormat(message, locale, undefined, { ignoreTag: true });
    } catch {
      compiled = null;
    }
    if (cache.size > 5000) cache.clear();
    cache.set(cacheKey, compiled);
  }
  if (!compiled) return undefined;
  try {
    const out = compiled.format(values as Record<string, string | number | Date>);
    return Array.isArray(out) ? out.join("") : String(out);
  } catch {
    return undefined;
  }
}

export function createTranslator(intl: string, messages: Messages, fallback: Messages, namespace?: string): Translate {
  return (key, values) => {
    const path = namespace ? `${namespace}.${key}` : key;
    const own = lookup(messages, path);
    if (own !== undefined) {
      const out = format(intl, own, values);
      if (out !== undefined) return out;
    }
    const english = lookup(fallback, path);
    if (english !== undefined) {
      const out = format("en-GB", english, values);
      if (out !== undefined) return out;
    }
    return path;
  };
}

/** Deep merge: the locale's messages over the English ones, so every key exists. */
export function withFallback(messages: Messages, fallback: Messages): Messages {
  const out: Messages = { ...fallback };
  for (const [key, value] of Object.entries(messages)) {
    const base = fallback[key];
    if (typeof value === "string") {
      if (typeof base === "string") out[key] = value;
    } else if (value && typeof value === "object" && base && typeof base === "object") {
      out[key] = withFallback(value, base);
    }
  }
  return out;
}

