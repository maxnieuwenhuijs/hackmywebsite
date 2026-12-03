import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

// The second factor of staff accounts (S3c), the parts without a database or a request.
//
// - Codes as RFC 6238 defines them: HMAC-SHA1, 6 digits, 30-second steps. A code is accepted
//   one step either side of now, so a phone clock that is a little off still works. The step
//   that matched is returned, so the caller can refuse it next time: a code works once.
// - The authenticator key is stored encrypted with AES-256-GCM. The encryption key comes from
//   AUTH_SECRET through HKDF, one key per purpose, and the account is bound in as associated
//   data: a value copied into another account's row opens nothing.
// - A passed challenge is a signed value for one session: the account and the moment of its
//   sign-in, with an expiry of at most 12 hours. A new sign-in needs a new code.
// - Recovery codes are random, shown once and stored as keyed hashes (HMAC-SHA256).
//
// No imports besides node:crypto on purpose: tests/unit/staff-2fa-core.test.mjs loads this file directly.

export const TOTP_ISSUER = "hackmywebsite.ai";
export const TOTP_DIGITS = 6;
export const TOTP_STEP_SECONDS = 30;
/** Steps accepted before and after the current one. */
export const TOTP_WINDOW_STEPS = 1;
/** Wrong codes in a row that lock the account. */
export const MAX_WRONG_CODES = 5;
export const LOCK_MINUTES = 15;
export const RECOVERY_CODE_COUNT = 10;
/** A passed challenge lasts until the session ends, and never longer than this. */
export const PASS_MAX_AGE_MS = 12 * 60 * 60 * 1000;

// ---------------------------------------------------------------- base32 (RFC 4648, no padding)

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** The bytes of a base32 text, in any case and with spaces. Null for a character outside the alphabet. */
export function base32Decode(text: string): Buffer | null {
  const clean = text.toUpperCase().replace(/[\s=-]/g, "");
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) return null;
    value = ((value << 5) | index) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

// ---------------------------------------------------------------- codes

/** The 30-second step a moment falls in. */
export function totpStep(nowMs: number): number {
  return Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
}

/** The code for one step (RFC 4226 dynamic truncation). */
export function totpCodeForStep(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", secret).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

/** Six digits as typed, spaces and a dash allowed, or null. */
export function normalizeTotpCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const digits = input.replace(/[\s-]/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
}

/** The step whose code `code` is, at most one step from now, or null. */
export function matchTotp(secret: Buffer, code: string, nowMs: number): number | null {
  const given = normalizeTotpCode(code);
  if (!given) return null;
  const now = totpStep(nowMs);
  const typed = Buffer.from(given, "utf8");
  let match: number | null = null;
  // Every candidate is compared, in constant time, so the answer takes as long whichever one matched.
  for (let step = now - TOTP_WINDOW_STEPS; step <= now + TOTP_WINDOW_STEPS; step++) {
    const equal = timingSafeEqual(Buffer.from(totpCodeForStep(secret, step), "utf8"), typed);
    if (equal && match === null) match = step;
  }
  return match;
}

// ---------------------------------------------------------------- the authenticator key

/** 160 random bits as base32: what the authenticator app stores. */
export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

/** "ABCD EFGH ..." for typing a key in by hand. */
export function groupKey(secret: string): string {
  return (secret.replace(/\s+/g, "").match(/.{1,4}/g) ?? []).join(" ");
}

/** The setup link an authenticator app understands (Key Uri Format). */
export function otpauthUri(secret: string, account: string): string {
  const label = `${encodeURIComponent(TOTP_ISSUER)}:${encodeURIComponent(account)}`;
  const query = new URLSearchParams({
    secret,
    issuer: TOTP_ISSUER,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}

// ---------------------------------------------------------------- keys and sealed values

export type KeyPurpose = "totp-secret" | "pass" | "cookie" | "recovery-code";

const HKDF_SALT = "hackmywebsite.ai staff second factor";

/** One 256-bit key per purpose, derived from the server secret. */
export function deriveKey(authSecret: string, purpose: KeyPurpose): Buffer {
  return Buffer.from(hkdfSync("sha256", authSecret, HKDF_SALT, purpose, 32));
}

/** AES-256-GCM with a fresh nonce: "v1.<nonce>.<tag>.<ciphertext>". `context` must be given again to open it. */
export function sealText(plain: string, key: Buffer, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

/** The plain text of a sealed value, or null when it was altered, sealed for another context or with another key. */
export function openText(sealed: string | null | undefined, key: Buffer, context: string): string | null {
  if (typeof sealed !== "string" || sealed.length > 4096) return null;
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return null;
  try {
    const iv = Buffer.from(parts[1], "base64url");
    const tag = Buffer.from(parts[2], "base64url");
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(parts[3], "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the passed challenge

export type Pass = { userId: string; signedInAt: number; expiresAt: number };

function passSignature(payload: string, key: Buffer): Buffer {
  return createHmac("sha256", key).update(payload).digest();
}

/** "v1.<account>.<sign-in time>.<expiry>.<signature>" */
export function signPass(pass: Pass, key: Buffer): string {
  const payload = `v1.${pass.userId}.${Math.floor(pass.signedInAt)}.${Math.floor(pass.expiresAt)}`;
  return `${payload}.${passSignature(payload, key).toString("base64url")}`;
}

/** True when the token was issued by this server for this account and this very sign-in, and has not expired. */
export function verifyPass(token: string | null | undefined, expected: { userId: string; signedInAt: number; now: number }, key: Buffer): boolean {
  if (typeof token !== "string" || token.length > 400) return false;
  const parts = token.split(".");
  if (parts.length !== 5 || parts[0] !== "v1") return false;
  const [, userId, signedInRaw, expiresRaw, signature] = parts;
  if (!/^\d{1,16}$/.test(signedInRaw) || !/^\d{1,16}$/.test(expiresRaw)) return false;
  const wanted = passSignature(parts.slice(0, 4).join("."), key);
  const given = Buffer.from(signature, "base64url");
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return false;
  if (userId !== expected.userId || Number(signedInRaw) !== Math.floor(expected.signedInAt)) return false;
  const expiresAt = Number(expiresRaw);
  // Expired, or dated further ahead than this server ever issues.
  return expiresAt > expected.now && expiresAt <= expected.now + PASS_MAX_AGE_MS + 60_000;
}

// ---------------------------------------------------------------- recovery codes

// Lower case letters and digits without the ones that are easy to mix up: no 0, 1, i, l or o.
const RECOVERY_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const RECOVERY_LENGTH = 10;
const RECOVERY_PATTERN = new RegExp(`^[${RECOVERY_ALPHABET}]{${RECOVERY_LENGTH}}$`);

/** Fresh codes, "xxxxx-xxxxx", about 50 bits each, all different. */
export function newRecoveryCodes(count: number = RECOVERY_CODE_COUNT): string[] {
  const codes = new Set<string>();
  while (codes.size < count) {
    let raw = "";
    for (let index = 0; index < RECOVERY_LENGTH; index++) raw += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
    codes.add(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  return [...codes];
}

/** A recovery code as typed, in any case, with or without its dash and spaces. Null when it cannot be one. */
export function normalizeRecoveryCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const clean = input.toLowerCase().replace(/[\s-]/g, "");
  return RECOVERY_PATTERN.test(clean) ? clean : null;
}

/** What is stored for a recovery code: a keyed hash, so a copy of the database alone is not enough to try codes. */
export function hashRecoveryCode(normalized: string, key: Buffer): string {
  return createHmac("sha256", key).update(normalized).digest("hex");
}
