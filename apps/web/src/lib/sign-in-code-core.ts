import { createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

// The 6-digit code in the sign-in mail, the parts without a database or a request.
//
// Six digits are easy to type and easy to guess, so everything around them is strict: a code works once,
// for 30 minutes, in the browser that asked for it, and the fifth wrong code ends it. Another try needs
// another mail, and those are limited per address (SIGN_IN_LIMITS in email-core.ts).
//
// Stored is only a keyed hash, with the address and the browser bound in: a copy of the database is not
// enough to try all million codes against it, and a hash copied into another row opens nothing.
//
// No imports besides node:crypto on purpose: tests/unit/sign-in-code-core.test.mjs loads this file directly.

export const SIGN_IN_CODE_DIGITS = 6;
/** Wrong codes in a row that lock the code. */
export const SIGN_IN_CODE_TRIES = 5;
/** How long no code works after that. The link in the mail keeps working. */
export const SIGN_IN_CODE_LOCK_MINUTES = 15;
/** Codes typed from one network address, right or wrong, whatever the mailbox. */
export const SIGN_IN_CODES_PER_IP = { limit: 20, windowMs: 10 * 60_000 } as const;

/** A fresh code, every one as likely as the next, leading zeros included. */
export function newSignInCode(): string {
  return String(randomInt(10 ** SIGN_IN_CODE_DIGITS)).padStart(SIGN_IN_CODE_DIGITS, "0");
}

/** Six digits as typed or pasted, spaces and a dash allowed, or null. */
export function normalizeSignInCode(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 40) return null;
  const digits = input.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

/** What the cookie of a browser that asks for a sign-in mail holds: 256 random bits. */
export function newBrowserId(): string {
  return randomBytes(32).toString("base64url");
}

export function isBrowserId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

const HKDF_SALT = "hackmywebsite.ai sign-in code";

/** One 256-bit key per purpose, derived from the server secret. */
export function signInCodeKey(authSecret: string, purpose: "code" | "browser"): Buffer {
  return Buffer.from(hkdfSync("sha256", authSecret, HKDF_SALT, purpose, 32));
}

/** What is stored of a browser id. */
export function hashBrowserId(browserId: string, key: Buffer): string {
  return createHmac("sha256", key).update(browserId).digest("hex");
}

/** What is stored of a code. */
export function hashSignInCode(input: { email: string; browserHash: string; code: string }, key: Buffer): string {
  return createHmac("sha256", key).update(`${input.email}\n${input.browserHash}\n${input.code}`).digest("hex");
}

/** Constant-time comparison of two stored hashes. */
export function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}
