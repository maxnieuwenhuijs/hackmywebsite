// Referral programme: the rules and the maths (docs/REFERRAL-PLAN.md).
//
// Pure on purpose: no database, no next/*, no imports of other app modules, so the unit tests load
// this file directly (tests/unit/referrals.test.mjs). Where the rules are applied:
//
//   attribution   auth.ts, once when a new account is created from the hmw_ref cookie
//   click + cookie src/app/r/[code]/route.ts
//   fee row       wallet.ts settleRun(), inside the settlement transaction (one row per run)
//   admin         src/app/admin/referrals (add referrer, links, payout, void, CSV, mail)
//
// Owner decisions of 2026-12-14 (docs/REFERRAL-PLAN.md is the background):
//   - fee = floor(20% of the clean fee that is kept) on a clean run, floor(20% of the net charge) on
//     a normal run; nothing on a zero, waived, free, failed or inconclusive run;
//   - the attribution window is 12 calendar months from the first paid run of the account; the first
//     paid run itself counts and starts the clock;
//   - attribution is new customers only, first touch, once at account creation. Existing accounts are
//     never attributed and an account whose e-mail is the referrer's own is a self-referral;
//   - payout minimum is EUR 50 of pending fees; payouts are marked paid by an admin (method + reference).

import { randomBytes } from "node:crypto";

/** The first-party cookie a referral link sets (src/app/r/[code]/route.ts). */
export const REFERRAL_COOKIE = "hmw_ref";
/** How long the cookie lives, in days. The attribution happens when the account is created. */
export const REFERRAL_COOKIE_DAYS = 90;
/** The referrer's share of the fee base, in percent. */
export const FEE_PCT = 20;
/** The smallest pending total that may be paid out, in euro cents (EUR 50). */
export const PAYOUT_MIN_CENTS = 5_000;
/** How long after the first paid run an attributed account still earns its referrer a fee. */
export const REFERRAL_WINDOW_MONTHS = 12;
/** The outbox kind of every mail to a referrer (email-sender queueEmail). */
export const REFERRAL_MAIL_KIND = "referral";
/** Prefix of a referrer code in the admin; link codes carry only the name slug and a suffix. */
export const REFERRER_CODE_PREFIX = "hmw-ref";

export type ReferrerStatus = "ACTIVE" | "DISABLED";
export type ReferralFeeStatus = "PENDING" | "PAID" | "VOID";

// ---------------------------------------------------------------- text, codes and links

function cleanText(value: unknown): string {
  return String(value ?? "").trim();
}

/** An e-mail address in the form it is stored and compared in: trimmed and lower case. */
export function normalizeEmail(value: unknown): string {
  return cleanText(value).toLowerCase();
}

/** A referrer's name as stored: single spaces, trimmed, at most 100 characters. */
export function normalizeReferrerName(value: unknown): string {
  return cleanText(value).replace(/\s+/g, " ").slice(0, 100);
}

/**
 * A referral code in the form it is looked up and compared in, or null when it cannot be a code.
 * Lower case, trimmed, letters, digits and dashes, 2 to 64 characters. Used for both the cookie
 * value and the [code] segment of /r/[code], so a hostile value never reaches a database lookup
 * or a cookie.
 */
export function normalizeReferralCode(value: unknown): string | null {
  const code = cleanText(value).toLowerCase();
  return /^[a-z0-9][a-z0-9-]{1,63}$/.test(code) ? code : null;
}

/** A name as part of a code: lower case letters, digits and dashes, or "partner" when nothing is left. */
export function referralSlug(name: unknown): string {
  const slug = String(name ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/g, "");
  return slug || "partner";
}

const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** `length` random characters of the code alphabet (no 0/o/1/l/i to read aloud or type). */
export function randomCodeSuffix(length: number): string {
  const size = Math.max(1, Math.min(24, Math.floor(Number(length) || 1)));
  const bytes = randomBytes(size);
  let out = "";
  for (let index = 0; index < size; index += 1) out += CODE_ALPHABET[bytes[index] % CODE_ALPHABET.length];
  return out;
}

function cleanSuffix(value: unknown, length: number): string {
  const tail = String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, length);
  return tail || randomCodeSuffix(length);
}

/**
 * The code of a referrer: `hmw-ref-<slug>-<4 chars>`, unique in the database. `suffix` is for tests;
 * the admin retries with a fresh suffix when the code is already taken.
 */
export function referrerCode(name: unknown, suffix?: string): string {
  return `${REFERRER_CODE_PREFIX}-${referralSlug(name)}-${cleanSuffix(suffix, 4)}`;
}

/**
 * The code of a referral link: `<slug>-<6 chars>`, unique in the database. Short enough for a link
 * a partner can read out. `suffix` is for tests.
 */
export function linkCode(name: unknown, suffix?: string): string {
  return `${referralSlug(name)}-${cleanSuffix(suffix, 6)}`;
}

/** The public address of a referral link: `<base>/r/<code>`. An empty base gives the app-relative path. */
export function referralLinkUrl(baseUrl: string | null | undefined, code: unknown): string {
  const base = cleanText(baseUrl).replace(/\/+$/, "");
  const clean = normalizeReferralCode(code) ?? cleanText(code);
  return `${base}/r/${encodeURIComponent(clean)}`;
}

export type ReferralCookieAttributes = {
  httpOnly: true;
  sameSite: "lax";
  path: "/";
  maxAge: number;
  secure: boolean;
};

/**
 * The attributes of the hmw_ref cookie: HttpOnly, SameSite=Lax, Path=/, 90 days, and Secure in
 * production. The route sets the cookie only for an active link (never gated on consent).
 */
export function referralCookieOptions(secure: boolean): ReferralCookieAttributes {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: REFERRAL_COOKIE_DAYS * 24 * 60 * 60,
    secure: Boolean(secure),
  };
}

// ---------------------------------------------------------------- attribution

export type AttributionReason =
  | "attributed"
  | "not-new-account"
  | "already-attributed"
  | "no-code"
  | "unknown-link"
  | "link-inactive"
  | "referrer-inactive"
  | "self-referral"
  | "no-user-email";

export type AttributionLink = {
  id: string;
  code: string;
  referrerId: string;
  active: boolean;
  referrer?: { id: string; email: string; status: string } | null;
};

export type AttributionInput = {
  /** True only when the user row was created by this sign-in. An existing account is never attributed. */
  newAccount: boolean;
  userEmail?: string | null;
  /** The value of the hmw_ref cookie at account creation. */
  cookieCode?: string | null;
  /** The attribution already on the user row: a second referrer never replaces the first. */
  existingReferrerId?: string | null;
  /** The link found for the cookie code, with its referrer; null/undefined when the code is unknown. */
  link?: AttributionLink | null;
};

export type AttributionDecision = {
  attribute: boolean;
  reason: AttributionReason;
  referrerId?: string;
  linkId?: string;
};

/**
 * The attribution rule, pure: a new account, no earlier attribution, a valid cookie, an ACTIVE link of
 * an ACTIVE referrer, and not the referrer's own e-mail address. First touch only: the cookie is
 * written once per visitor and this runs only at account creation; an existing account is never
 * re-attributed. Every failure reason is returned, never thrown.
 */
export function attributionDecision(input: AttributionInput): AttributionDecision {
  const no = (reason: AttributionReason): AttributionDecision => ({ attribute: false, reason });
  const data = input && typeof input === "object" ? input : ({ newAccount: false } as AttributionInput);
  if (data.newAccount !== true) return no("not-new-account");
  if (cleanText(data.existingReferrerId)) return no("already-attributed");
  const code = normalizeReferralCode(data.cookieCode);
  if (!code) return no("no-code");
  const link = data.link && typeof data.link === "object" ? data.link : null;
  if (!link || typeof link.id !== "string" || !link.id || typeof link.referrerId !== "string" || !link.referrerId) return no("unknown-link");
  if (normalizeReferralCode(link.code) !== code) return no("unknown-link");
  if (link.active !== true) return no("link-inactive");
  const referrer = link.referrer;
  if (!referrer || typeof referrer.id !== "string" || referrer.id !== link.referrerId) return no("unknown-link");
  if (String(referrer.status || "").toUpperCase() !== "ACTIVE") return no("referrer-inactive");
  const userEmail = normalizeEmail(data.userEmail);
  if (!userEmail) return no("no-user-email");
  if (userEmail === normalizeEmail(referrer.email)) return no("self-referral");
  return { attribute: true, reason: "attributed", referrerId: referrer.id, linkId: link.id };
}

// ---------------------------------------------------------------- fee

/**
 * The referral fee on a base amount in euro cents: floor(20% of the base), 0 when the base is zero,
 * negative or not a number. Rounding is down to the whole cent.
 */
export function feeCents(baseCents: number): number {
  const base = Number(baseCents);
  if (!Number.isFinite(base) || base <= 0) return 0;
  return Math.floor((base * FEE_PCT) / 100);
}

export type ReferralFeeBasePlan = {
  /** True for a clean COMPLETE result whose clean-result rule applied. */
  clean?: boolean | null;
  /** Settlement.keepCents: what we keep of a clean result (the clean fee, capped at the charge). */
  keepCents?: number | null;
  /** Settlement.netChargeCents: what leaves the wallet now (before a reviewed clean credit is decided). */
  netChargeCents?: number | null;
};

/**
 * What the fee is calculated on, from the settlement plan:
 *   clean run  -> keepCents, the clean fee that is kept (NOT the package price: a clean Pentest or
 *                 Deep run goes through the clean-credit review, where the full charge stands until
 *                 an admin decides, and the referrer still earns 20% of the clean fee only);
 *   otherwise  -> netChargeCents, what the customer actually pays (the package price for COMPLETE,
 *                 the metered charge for PARTIAL/CANCELLED, 0 for FAILED/INCONCLUSIVE/waived/free).
 * Never negative.
 */
export function referralFeeBaseCents(plan: ReferralFeeBasePlan | null | undefined): number {
  if (!plan || typeof plan !== "object") return 0;
  const value = plan.clean === true ? Number(plan.keepCents) : Number(plan.netChargeCents);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function asDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? new Date(value.getTime()) : null;
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  return null;
}

/** The same day `months` calendar months later (UTC), clamped to the last day of a shorter month. */
export function addMonths(date: Date | string | number, months: number): Date {
  const source = asDate(date);
  if (!source) throw new RangeError("addMonths needs a valid date");
  const add = Math.trunc(Number(months) || 0);
  const target = new Date(
    Date.UTC(source.getUTCFullYear(), source.getUTCMonth() + add, 1, source.getUTCHours(), source.getUTCMinutes(), source.getUTCSeconds(), source.getUTCMilliseconds()),
  );
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(source.getUTCDate(), lastDay));
  return target;
}

/** The last moment a paid run still earns a fee: 12 calendar months after the first paid run. */
export function referralWindowEnd(firstPaidAt: Date | string | number): Date {
  return addMonths(firstPaidAt, REFERRAL_WINDOW_MONTHS);
}

/** True while a paid run at `at` is inside the window that started at `firstPaidAt` (boundary inclusive). */
export function referralWindowOpen(firstPaidAt: Date | string | number | null | undefined, at: Date | string | number): boolean {
  const start = asDate(firstPaidAt);
  const paid = asDate(at);
  if (!start || !paid) return false;
  return paid.getTime() <= referralWindowEnd(start).getTime();
}

export type ReferralFeeReason = "eligible" | "no-referrer" | "no-charge" | "self-referral" | "outside-window" | "zero-fee";

export type ReferralFeeInput = {
  /** User.referrerId: no referrer, no fee. */
  referrerId?: string | null;
  /** The referrer's e-mail (or the account's own) to exclude a self-referral. */
  referrerEmail?: string | null;
  userEmail?: string | null;
  /** referralFeeBaseCents(plan): the clean fee kept, or the net charge the customer pays. */
  baseCents: number;
  /** User.referralFirstPaidAt, as it is before this settlement. */
  firstPaidAt?: Date | string | null;
  /** When this run settled (Run.finishedAt). */
  paidAt: Date | string;
};

export type ReferralFeeDecision = {
  eligible: boolean;
  reason: ReferralFeeReason;
  baseCents: number;
  feeCents: number;
  /** The first paid run to store on User.referralFirstPaidAt; null when it was already set or no run was paid. */
  firstPaidAt: Date | null;
  /** The first paid run the 12-month window is measured from (existing value or this run); null when no fee applies. */
  windowStart: Date | null;
};

/**
 * The fee rule for one settled run, pure:
 *   - no referrer -> no fee;
 *   - base <= 0 (FAILED, INCONCLUSIVE, waived, free, a clean run that kept nothing) -> no fee and the
 *     run does not start the window: it was not a paid run;
 *   - the user's own e-mail as the referrer's -> no fee;
 *   - the first paid run stamps referralFirstPaidAt and earns a fee; a later paid run earns one only
 *     while it is at or before referralWindowEnd(firstPaidAt) (boundary inclusive);
 *   - a base so small that 20% floors to 0 -> no fee (but it still counts as the first paid run).
 * Nothing is thrown; the caller writes User.referralFirstPaidAt when `firstPaidAt` is a Date and one
 * ReferralFee when `eligible`.
 */
export function referralFeeForRun(input: ReferralFeeInput): ReferralFeeDecision {
  const none = (reason: ReferralFeeReason, extra: Partial<ReferralFeeDecision> = {}): ReferralFeeDecision => ({
    eligible: false,
    reason,
    baseCents: 0,
    feeCents: 0,
    firstPaidAt: null,
    windowStart: null,
    ...extra,
  });
  const data = input && typeof input === "object" ? input : ({} as ReferralFeeInput);
  if (!cleanText(data.referrerId)) return none("no-referrer");
  const base = Math.max(0, Math.floor(Number(data.baseCents) || 0));
  if (base <= 0) return none("no-charge");
  const userEmail = normalizeEmail(data.userEmail);
  const referrerEmail = normalizeEmail(data.referrerEmail);
  if (userEmail && referrerEmail && userEmail === referrerEmail) return none("self-referral");
  const paidAt = asDate(data.paidAt);
  if (!paidAt) return none("no-charge");
  const existing = asDate(data.firstPaidAt);
  const windowStart = existing ?? paidAt;
  const stamp = existing ? null : paidAt;
  if (!referralWindowOpen(windowStart, paidAt)) return none("outside-window", { baseCents: base, firstPaidAt: stamp, windowStart });
  const fee = feeCents(base);
  if (fee <= 0) return none("zero-fee", { baseCents: base, firstPaidAt: stamp, windowStart });
  return { eligible: true, reason: "eligible", baseCents: base, feeCents: fee, firstPaidAt: stamp, windowStart };
}

// ---------------------------------------------------------------- payouts

/** The fields of a fee row the payout rules look at (works with a Prisma row or a test object). */
export type FeeLike = {
  id?: string | null;
  status?: string | null;
  feeCents?: number | null;
  baseCents?: number | null;
  payoutId?: string | null;
  voidedAt?: Date | string | null;
};

function feeAmount(value: unknown): number {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? Math.floor(amount) : 0;
}

/**
 * A fee that is still waiting to be paid: status PENDING, not voided and not already assigned to a
 * payout. Nothing else counts toward the pending total or a new payout.
 */
export function isPendingFee(fee: FeeLike | null | undefined): boolean {
  if (!fee || typeof fee !== "object") return false;
  return String(fee.status || "").toUpperCase() === "PENDING" && !fee.payoutId && !fee.voidedAt;
}

export type PayoutSummary = {
  /** Fees waiting to be paid, not yet in a payout: the amount a payout may cover. */
  pendingCents: number;
  pendingCount: number;
  /** Fees already paid out. */
  paidCents: number;
  paidCount: number;
  /** Voided fees: never paid. */
  voidCents: number;
  voidCount: number;
  /** Net revenue of the attributed runs: the fee base of every fee that was not voided. */
  netRevenueCents: number;
  /** Attributed paid runs: every fee row that was not voided. */
  paidRuns: number;
  /** True when the pending total reaches PAYOUT_MIN_CENTS. */
  canPayOut: boolean;
  /** What is still missing to reach the payout minimum (0 when it can be paid). */
  shortfallCents: number;
};

/** Per-referrer totals over its fee rows: pending, paid, voided, and the payout minimum. */
export function payoutTotals(fees: FeeLike[] | null | undefined): PayoutSummary {
  const rows = Array.isArray(fees) ? fees : [];
  let pendingCents = 0;
  let pendingCount = 0;
  let paidCents = 0;
  let paidCount = 0;
  let voidCents = 0;
  let voidCount = 0;
  let netRevenueCents = 0;
  let paidRuns = 0;
  for (const fee of rows) {
    if (!fee || typeof fee !== "object") continue;
    const amount = feeAmount(fee.feeCents);
    const status = String(fee.status || "").toUpperCase();
    const voided = status === "VOID" || Boolean(fee.voidedAt);
    if (voided) {
      voidCents += amount;
      voidCount += 1;
      continue;
    }
    netRevenueCents += feeAmount(fee.baseCents);
    paidRuns += 1;
    if (isPendingFee(fee)) {
      pendingCents += amount;
      pendingCount += 1;
    } else if (status === "PAID" || Boolean(fee.payoutId)) {
      paidCents += amount;
      paidCount += 1;
    }
  }
  return {
    pendingCents,
    pendingCount,
    paidCents,
    paidCount,
    voidCents,
    voidCount,
    netRevenueCents,
    paidRuns,
    canPayOut: pendingCents >= PAYOUT_MIN_CENTS,
    shortfallCents: Math.max(0, PAYOUT_MIN_CENTS - pendingCents),
  };
}

export type PayoutPlan = {
  eligible: boolean;
  reason: "ok" | "none" | "below-minimum";
  /** The total of the pending fees a payout would cover. */
  amountCents: number;
  /** The ids of the PENDING fees that are not in a payout yet; empty when nothing is pending. */
  feeIds: string[];
  shortfallCents: number;
};

/**
 * The payout a "mark paid" may create right now: all pending fees of one referrer that are not in a
 * payout, if their total reaches PAYOUT_MIN_CENTS. A fee already assigned to a payout is never
 * selected again, so a payout cannot be paid twice.
 */
export function payoutPlan(fees: FeeLike[] | null | undefined): PayoutPlan {
  const rows = Array.isArray(fees) ? fees : [];
  const pending = rows.filter((fee) => isPendingFee(fee));
  const amountCents = pending.reduce((sum, fee) => sum + feeAmount(fee.feeCents), 0);
  const feeIds = pending
    .map((fee) => cleanText(fee.id))
    .filter(Boolean)
    .sort();
  if (feeIds.length === 0) {
    return { eligible: false, reason: "none", amountCents: 0, feeIds: [], shortfallCents: PAYOUT_MIN_CENTS };
  }
  if (amountCents < PAYOUT_MIN_CENTS) {
    return { eligible: false, reason: "below-minimum", amountCents, feeIds, shortfallCents: PAYOUT_MIN_CENTS - amountCents };
  }
  return { eligible: true, reason: "ok", amountCents, feeIds, shortfallCents: 0 };
}

/** Euro cents as a plain decimal, for the CSV: 12345 -> "123.45". */
export function csvCents(cents: number): string {
  const value = Math.round(Number(cents) || 0);
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** One CSV cell: quoted when it holds a comma, quote, newline or carriage return; a leading = + - @ is tamed. */
export function csvCell(value: unknown): string {
  let text = cleanText(value);
  // Spreadsheet formula injection: a cell that starts with one of these would run when opened.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Rows of cells as CSV lines (CRLF, RFC 4180). */
export function csvText(rows: unknown[][]): string {
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
