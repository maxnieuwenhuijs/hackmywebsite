// The one choice a visitor makes about cookies (owner decision of 14 December 2026): may we measure visits
// with Google Analytics, and remember through which advertisement or site this browser reached us?
//
// Until a visitor says yes nothing of Google is loaded and neither cookie below is set. The answer is kept in
// hmw_consent, so the question is asked once. Saying no is one click, and so is changing the answer later
// (the footer link). The cookie statement names all of it (src/lib/legal/cookies.*.ts): keep the two in step.
//
// The banner and the tag are in src/components/consent.tsx; which pages are measured is measuredPage() in
// src/lib/visitor-origin.ts. No imports on purpose: unit tests load this file directly
// (tests/unit/visitor-origin.test.mjs).

/** The answer of this browser: "analytics" (yes) or "none" (no). Read by the page and by the server. */
export const CONSENT_COOKIE = "hmw_consent";
/** How long an answer is kept before the question is asked again. */
export const CONSENT_DAYS = 180;

/** Through which advertisement or site this browser came (src/lib/visitor-origin.ts). Only after a yes. */
export const ORIGIN_COOKIE = "hmw_origin";
export const ORIGIN_DAYS = 30;

export type ConsentChoice = "analytics" | "none";

export function consentFrom(value: unknown): ConsentChoice | null {
  return value === "analytics" || value === "none" ? value : null;
}

/** A measurement id of Google Analytics 4 ("G-1A2B3C4D5E"), or null for anything else. */
export function measurementIdFrom(value: unknown): string | null {
  const id = typeof value === "string" ? value.trim() : "";
  return /^G-[A-Z0-9]{4,16}$/.test(id) ? id : null;
}

const KEPT_PARAMS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "gbraid", "wbraid"];

/**
 * The address of a page as it is reported: the page, and of its query only what says where the visitor
 * came from. Anything else in an address stays here.
 */
export function reportedAddress(origin: string, pathname: string, search: string): string {
  const given = new URLSearchParams(search);
  const kept = new URLSearchParams();
  for (const name of KEPT_PARAMS) {
    const value = given.get(name);
    if (value) kept.set(name, value.slice(0, 200));
  }
  const query = kept.toString();
  return `${origin}${pathname}${query ? `?${query}` : ""}`;
}
