import type { Translate } from "@/i18n/translator";

// Formatting helpers of the operations console without any React or server import, so client
// components and route handlers use them too. ui.tsx re-exports them.

/** "QUEUED" -> "Queued", "PENDING_VERIFICATION" -> "Pending verification". */
export function humanize(value: string): string {
  const text = value.replaceAll("_", " ").replaceAll("-", " ").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A positive page number from a query value. Anything else is page 1. */
export function pageFrom(value: string | undefined): number {
  const page = Number.parseInt(value || "1", 10);
  return Number.isFinite(page) && page > 0 && page < 100_000 ? page : 1;
}

/** Build "/path?a=1&b=2" from a base path and the filters that are set. */
export function hrefWith(path: string, params: Record<string, string | number | undefined | null>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

const UTC_DATE_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const UTC_DATE = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" });

/**
 * "02 Dec 2026, 14:05 UTC". Every time in the console is UTC and says so. Pass the translated
 * fallback (admin.common.notSet) where a missing date can show.
 */
export function utc(date: Date | null | undefined, fallback = "not set"): string {
  if (!date) return fallback;
  return `${UTC_DATE_TIME.format(date)} UTC`;
}

export function utcDate(date: Date | null | undefined, fallback = "not set"): string {
  if (!date) return fallback;
  return UTC_DATE.format(date);
}

/** Value for <input type="datetime-local">, in UTC: "2026-12-02T14:05". */
export function utcInputValue(date: Date | null | undefined): string {
  if (!date) return "";
  return date.toISOString().slice(0, 16);
}

/**
 * A short "3 h 20 min" style duration. With `t` (a translator of admin.common) the units follow
 * the locale ("3 u 20 min" in Dutch); the numbers are the same in every language.
 */
export function duration(ms: number, t?: Translate): string {
  const minutes = Math.max(0, Math.round(Math.abs(ms) / 60_000));
  // The numbers go in as text, so no locale adds a thousands separator to them.
  if (minutes < 60) return t ? t("duration.minutes", { minutes: String(minutes) }) : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return t ? t("duration.hours", { hours: String(hours), minutes: String(minutes % 60) }) : `${hours} h ${minutes % 60} min`;
  const days = Math.floor(hours / 24);
  return t ? t("duration.days", { days: String(days), hours: String(hours % 24) }) : `${days} d ${hours % 24} h`;
}
