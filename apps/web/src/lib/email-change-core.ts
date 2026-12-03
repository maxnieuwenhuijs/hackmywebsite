// A change of the sign-in address of an account (scenario S3b of docs/SIMULATION-OPEN-DECISIONS.md),
// without the database: the time limits, the one-time tokens of the confirmation links, where a
// request stands, and the sentence the old address reads when the change is made.
//
// No imports but node:crypto on purpose: the unit tests load this file directly
// (tests/unit/account-lifecycle.test.mjs).

import { createHash, randomBytes } from "node:crypto";

/** A confirmation link works this long after the request. */
export const EMAIL_CHANGE_LINK_HOURS = 24;

/** A request that staff did not apply within this time lapses: it can no longer be applied. */
export const EMAIL_CHANGE_LIFETIME_DAYS = 7;

/** Requests one account may make from the portal within 24 hours, and requests for one new address. */
export const EMAIL_CHANGE_DAILY_LIMIT = 3;

/** pending: a mailbox still has to confirm. ready: both did, staff apply it next. */
export const OPEN_STATUSES = ["pending", "ready"] as const;

export type EmailChangeSource = "customer" | "staff";

/** A new one-time token for a confirmation link, and the SHA-256 that is stored instead of it. */
export function newConfirmToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashConfirmToken(token) };
}

export function hashConfirmToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** The token of a link as it arrives from the address bar or a form: 43 base64url characters, or null. */
export function cleanConfirmToken(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

/** "2026-12-02": the day of a moment in UTC, as the notices write it. */
export function isoDate(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * The sentence the old address reads when the change is made, exactly as scenario S3b gives it.
 * `maskedNewAddress` is the new address as maskAddress() in email-core.ts writes it: m***@new.test.
 */
export function addressChangedSentence(input: { maskedNewAddress: string; at: Date; abuseAddress: string }): string {
  return `The sign-in address of your account was changed to ${input.maskedNewAddress} on ${isoDate(input.at)}. If this was not you, contact ${input.abuseAddress}.`;
}

type RequestFacts = {
  status: string;
  newConfirmedAt: Date | null;
  oldConfirmedAt: Date | null;
  expiresAt: Date;
};

/** True while nobody applied, cancelled or replaced the request and it has not lapsed. */
export function requestIsOpen(request: RequestFacts, now: Date = new Date()): boolean {
  return (OPEN_STATUSES as readonly string[]).includes(request.status) && request.expiresAt.getTime() > now.getTime();
}

export type RequestStage = "waiting-both" | "waiting-new" | "waiting-old" | "ready" | "lapsed" | "applied" | "cancelled";

/** Where a request stands, in one word the pages turn into a sentence. */
export function requestStage(request: RequestFacts, now: Date = new Date()): RequestStage {
  if (request.status === "applied") return "applied";
  if (request.status === "cancelled") return "cancelled";
  if (!requestIsOpen(request, now)) return "lapsed";
  if (request.status === "ready" || (request.newConfirmedAt && request.oldConfirmedAt)) return "ready";
  if (!request.newConfirmedAt && !request.oldConfirmedAt) return "waiting-both";
  return request.newConfirmedAt ? "waiting-old" : "waiting-new";
}
