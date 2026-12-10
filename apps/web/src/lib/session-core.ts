// How long a sign-in lasts (owner decision of 10 December 2026), the parts without a database or a request.
//
//            without activity   at most, from the sign-in
// customer   60 minutes         24 hours
// staff      30 minutes         12 hours
//
// Activity moves the first clock on, never the second. Staff is anyone on ADMIN_EMAILS, OPS_EMAILS or
// SUPPORT_EMAILS, read on every request, so an address that joins or leaves a list changes clocks at once.
//
// No imports on purpose: tests/unit/session-core.test.mjs loads this file directly.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const CUSTOMER_IDLE_MINUTES = 60;
export const STAFF_IDLE_MINUTES = 30;
export const CUSTOMER_MAX_HOURS = 24;
export const STAFF_MAX_HOURS = 12;

/** How long the cookie itself lasts: as long as the longest sign-in. The clocks above are kept by the server. */
export const SESSION_COOKIE_SECONDS = (Math.max(CUSTOMER_MAX_HOURS, STAFF_MAX_HOURS) * HOUR) / 1000;

/** Activity is written down at most once in this time, so a busy page does not write on every request. */
export const ACTIVITY_STEP_MS = MINUTE;

export type SessionLimits = { idleMs: number; maxMs: number };

export function sessionLimits(staff: boolean): SessionLimits {
  return staff
    ? { idleMs: STAFF_IDLE_MINUTES * MINUTE, maxMs: STAFF_MAX_HOURS * HOUR }
    : { idleMs: CUSTOMER_IDLE_MINUTES * MINUTE, maxMs: CUSTOMER_MAX_HOURS * HOUR };
}

export type SessionTimes = {
  staff: boolean;
  /** Epoch milliseconds of the sign-in. */
  signedInAt: number;
  /** Epoch milliseconds of the last activity that was written down. */
  lastSeenAt: number;
};

/** The moment this session ends when nothing happens any more, and which clock ends it. */
export function sessionEnd(times: SessionTimes): { at: number; why: "idle" | "max" } {
  const limits = sessionLimits(times.staff);
  const idleEnd = times.lastSeenAt + limits.idleMs;
  const maxEnd = times.signedInAt + limits.maxMs;
  return idleEnd < maxEnd ? { at: idleEnd, why: "idle" } : { at: maxEnd, why: "max" };
}

export type SessionState = "active" | "idle" | "max";

/** Is the session still good? When both clocks have run out, the one that ran out first is the reason. */
export function sessionState(times: SessionTimes, now: number): SessionState {
  const end = sessionEnd(times);
  return now < end.at ? "active" : end.why;
}

type HeaderBag = { get(name: string): string | null };

/**
 * Does this request show that somebody is there? Opening a page and sending a form do. What an open page
 * fetches by itself does not: the progress of a test every few seconds, or the refresh after it changed,
 * would keep a forgotten screen signed in for as long as the test runs. Browsers mark such a request with
 * "sec-fetch-dest: empty". A form of ours is sent that way too, but then it names its server action.
 * What a person does between two pages, typing and scrolling, the page reports itself (session-watch.tsx).
 */
export function isActivity(headers: HeaderBag): boolean {
  return headers.get("sec-fetch-dest") !== "empty" || Boolean(headers.get("next-action"));
}
