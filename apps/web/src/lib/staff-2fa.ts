import { cookies } from "next/headers";
import { safeReturnPath } from "@/app/login/return-path";
import { adminActor, audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { appBaseUrl } from "@/lib/email-sender";
import { sessionLimits } from "@/lib/session-core";
import {
  LOCK_MINUTES,
  MAX_WRONG_CODES,
  PASS_MAX_AGE_MS,
  base32Decode,
  deriveKey,
  hashRecoveryCode,
  matchTotp,
  newRecoveryCodes,
  newTotpSecret,
  normalizeRecoveryCode,
  normalizeTotpCode,
  openText,
  sealText,
  signPass,
  verifyPass,
  type KeyPurpose,
} from "@/lib/staff-2fa-core";

// The mandatory second factor of staff (S3c, docs/SIMULATION-OPEN-DECISIONS.md).
//
// A staff address, whatever its role (ADMIN_EMAILS, OPS_EMAILS, SUPPORT_EMAILS: S3d), signs in
// by mail like everyone else (link or code), and then has to enter a 6-digit code from an
// authenticator app before the console opens (requireAdmin() in src/lib/authz.ts sends it here).
// The pages are under /login/two-factor, outside the admin layout, so the gate cannot send anyone
// round in a circle.
//
//   enroll     no second factor yet: /login/two-factor/setup. It is turned on only after one valid
//              code, and the ten recovery codes are shown once, right then.
//   challenge  a second factor, but not for this session: /login/two-factor
//   passed     a signed HttpOnly cookie binds the passed challenge to this sign-in (account and
//              sign-in time). It ends with the session: after 30 minutes without activity, and
//              after 12 hours at the latest (src/lib/session-core.ts).
//
// A code works once (the step is remembered). Five wrong codes in a row lock the account for 15
// minutes, with an audit row. Nobody switches off their own second factor: another member of
// staff with the Admin role resets it from the customer page, or scripts/reset-staff-2fa.mjs does
// on the server. A reset ends every session of that account. Customers never get here.

export const CHALLENGE_PATH = "/login/two-factor";
export const SETUP_PATH = "/login/two-factor/setup";
/** Where staff go after the second factor when no page was asked for. */
export const DEFAULT_STAFF_PATH = "/admin";

export const PASS_COOKIE = "hmw_2fa";
const SETUP_COOKIE = "hmw_2fa_setup";
const CODES_COOKIE = "hmw_2fa_codes";
/** How long a key that is being set up stays usable. */
const SETUP_MINUTES = 30;
/** How long the recovery codes stay on screen after the set-up, in the browser that set it up. */
const CODES_SHOWN_MINUTES = 15;

export type SecondFactorState = "passed" | "challenge" | "enroll";

// ---------------------------------------------------------------- addresses

/** The page to continue to: a page on our own site, the console by default. */
export function staffReturnPath(value: unknown): string {
  return safeReturnPath(value) ?? DEFAULT_STAFF_PATH;
}

function withQuery(base: string, next: string, extra: Record<string, string | undefined>): string {
  let url = `${base}?next=${encodeURIComponent(next)}`;
  for (const [name, value] of Object.entries(extra)) if (value) url += `&${name}=${encodeURIComponent(value)}`;
  return url;
}

export function challengePath(next: string, extra: Record<string, string | undefined> = {}): string {
  return withQuery(CHALLENGE_PATH, next, extra);
}

export function setupPath(next: string, extra: Record<string, string | undefined> = {}): string {
  return withQuery(SETUP_PATH, next, extra);
}

// ---------------------------------------------------------------- keys and cookies

function key(purpose: KeyPurpose): Buffer {
  const secret = (process.env.AUTH_SECRET || "").trim();
  if (secret.length < 16) throw new Error("The staff second factor needs AUTH_SECRET (16 characters or more).");
  return deriveKey(secret, purpose);
}

/** The stored key is bound to its account: a value copied into another row opens nothing. */
const totpContext = (userId: string) => `totp:${userId}`;

function cookieOptions(path: string) {
  return { httpOnly: true, sameSite: "lax" as const, secure: appBaseUrl().startsWith("https://"), path };
}

async function clearCookie(name: string, path: string) {
  (await cookies()).set({ name, value: "", ...cookieOptions(path), maxAge: 0 });
}

function readSealed<T>(value: string | undefined, purposeContext: string): T | null {
  const plain = openText(value, key("cookie"), purposeContext);
  if (!plain) return null;
  try {
    return JSON.parse(plain) as T;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- state of one session

/** Where this staff session stands. `signedInAt` is the sign-in time of the session (epoch ms). */
export async function secondFactorState(userId: string, signedInAt: number): Promise<SecondFactorState> {
  const factor = await prisma.staffTwoFactor.findUnique({ where: { userId }, select: { userId: true } });
  if (!factor) return "enroll";
  const token = (await cookies()).get(PASS_COOKIE)?.value;
  return verifyPass(token, { userId, signedInAt, now: Date.now() }, key("pass")) ? "passed" : "challenge";
}

/** Mark this session as past the second factor. For server actions only (it sets a cookie). */
export async function grantPass(userId: string, signedInAt: number): Promise<void> {
  const now = Date.now();
  const expiresAt = Math.min(now + PASS_MAX_AGE_MS, signedInAt + sessionLimits(true).maxMs);
  (await cookies()).set(PASS_COOKIE, signPass({ userId, signedInAt, expiresAt }, key("pass")), {
    ...cookieOptions("/"),
    expires: new Date(expiresAt),
  });
}

/** Forget the passed challenge of this browser (sign-out). */
export async function dropPass(): Promise<void> {
  await clearCookie(PASS_COOKIE, "/");
}

// ---------------------------------------------------------------- the challenge

export type ChallengeView = {
  /** Set while five wrong codes keep the account locked. */
  lockedUntil: Date | null;
  /** Wrong codes left before the lock. */
  triesLeft: number;
  /** False when the stored key cannot be read with this server's secret. */
  readable: boolean;
  recoveryCodesLeft: number;
};

/** What the challenge page shows. Null when the account has no second factor. */
export async function challengeView(userId: string): Promise<ChallengeView | null> {
  const factor = await prisma.staffTwoFactor.findUnique({ where: { userId } });
  if (!factor) return null;
  const recoveryCodesLeft = await prisma.staffRecoveryCode.count({ where: { userId, usedAt: null } });
  return {
    lockedUntil: factor.lockedUntil && factor.lockedUntil.getTime() > Date.now() ? factor.lockedUntil : null,
    triesLeft: Math.max(0, MAX_WRONG_CODES - factor.failedAttempts),
    readable: openText(factor.secret, key("totp-secret"), totpContext(userId)) !== null,
    recoveryCodesLeft,
  };
}

export type CodeCheck =
  | { ok: true; method: "totp" | "recovery_code"; recoveryCodesLeft: number }
  | { ok: false; reason: "none" | "format" | "wrong" | "used" | "locked" | "unreadable" };

/**
 * Check a code from the authenticator app, or a recovery code, for a staff account. Counts wrong
 * codes and locks the account at the fifth. A code of a step that was already accepted is refused
 * as "used" and not counted: it can only come from somebody who saw a valid code.
 */
export async function checkStaffCode(input: { userId: string; email: string; method: "totp" | "recovery"; code: unknown }): Promise<CodeCheck> {
  const { userId } = input;
  const factor = await prisma.staffTwoFactor.findUnique({ where: { userId } });
  if (!factor) return { ok: false, reason: "none" };
  const now = new Date();
  if (factor.lockedUntil && factor.lockedUntil > now) return { ok: false, reason: "locked" };

  if (input.method === "recovery") {
    const normalized = normalizeRecoveryCode(input.code);
    if (!normalized) return { ok: false, reason: "format" };
    // One update decides, so two requests can never both use the same code.
    const used = await prisma.staffRecoveryCode.updateMany({
      where: { userId, codeHash: hashRecoveryCode(normalized, key("recovery-code")), usedAt: null },
      data: { usedAt: now },
    });
    if (used.count !== 1) return countWrongCode(input, now);
    await prisma.staffTwoFactor.updateMany({ where: { userId }, data: { failedAttempts: 0, lastUsedAt: now } });
    const recoveryCodesLeft = await prisma.staffRecoveryCode.count({ where: { userId, usedAt: null } });
    await audit({
      actor: adminActor(input.email),
      action: "staff.2fa.verify",
      target: `user:${userId}`,
      userId,
      meta: { method: "recovery_code", recoveryCodesLeft },
    });
    return { ok: true, method: "recovery_code", recoveryCodesLeft };
  }

  const code = normalizeTotpCode(input.code);
  if (!code) return { ok: false, reason: "format" };
  const plain = openText(factor.secret, key("totp-secret"), totpContext(userId));
  const secret = plain ? base32Decode(plain) : null;
  if (!secret || secret.length === 0) return { ok: false, reason: "unreadable" };
  const step = matchTotp(secret, code, now.getTime());
  if (step === null) return countWrongCode(input, now);
  // One update decides: the step must be newer than the last one accepted, and the account not locked.
  const accepted = await prisma.staffTwoFactor.updateMany({
    where: {
      userId,
      AND: [{ OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] }, { OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }] }],
    },
    data: { lastUsedStep: step, lastUsedAt: now, failedAttempts: 0 },
  });
  if (accepted.count !== 1) {
    const current = await prisma.staffTwoFactor.findUnique({ where: { userId }, select: { lockedUntil: true } });
    return { ok: false, reason: current?.lockedUntil && current.lockedUntil > now ? "locked" : "used" };
  }
  const recoveryCodesLeft = await prisma.staffRecoveryCode.count({ where: { userId, usedAt: null } });
  await audit({ actor: adminActor(input.email), action: "staff.2fa.verify", target: `user:${userId}`, userId, meta: { method: "totp" } });
  return { ok: true, method: "totp", recoveryCodesLeft };
}

async function countWrongCode(input: { userId: string; email: string }, now: Date): Promise<CodeCheck> {
  let failedAttempts: number;
  try {
    ({ failedAttempts } = await prisma.staffTwoFactor.update({
      where: { userId: input.userId },
      data: { failedAttempts: { increment: 1 } },
      select: { failedAttempts: true },
    }));
  } catch (error) {
    // Another admin reset this second factor a moment ago: there is nothing left to count against.
    if ((error as { code?: string } | null)?.code === "P2025") return { ok: false, reason: "none" };
    throw error;
  }
  if (failedAttempts < MAX_WRONG_CODES) return { ok: false, reason: "wrong" };
  const lockedUntil = new Date(now.getTime() + LOCK_MINUTES * 60_000);
  // Only the request that reaches the limit first locks, so the lock is written and audited once.
  const locked = await prisma.staffTwoFactor.updateMany({
    where: { userId: input.userId, failedAttempts: { gte: MAX_WRONG_CODES } },
    data: { lockedUntil, failedAttempts: 0 },
  });
  if (locked.count === 1) {
    await audit({
      actor: adminActor(input.email),
      action: "staff.2fa.lock",
      target: `user:${input.userId}`,
      userId: input.userId,
      meta: { wrongCodes: MAX_WRONG_CODES, minutes: LOCK_MINUTES, lockedUntil: lockedUntil.toISOString() },
    });
  }
  return { ok: false, reason: "locked" };
}

// ---------------------------------------------------------------- the set-up

type PendingSetup = { u?: unknown; s?: unknown; k?: unknown; e?: unknown };
type ShownCodes = { u?: unknown; c?: unknown; e?: unknown };

/**
 * Start a set-up: a fresh key for this session only, in a sealed cookie. Another session of the
 * same account gets a key of its own, so nobody can read the key somebody else is setting up.
 */
export async function startSetup(userId: string, signedInAt: number): Promise<void> {
  const expiresAt = Date.now() + SETUP_MINUTES * 60_000;
  const value = sealText(JSON.stringify({ u: userId, s: signedInAt, k: newTotpSecret(), e: expiresAt }), key("cookie"), `setup:${userId}`);
  (await cookies()).set(SETUP_COOKIE, value, { ...cookieOptions(CHALLENGE_PATH), expires: new Date(expiresAt) });
}

/** The key this session is setting up, or null. */
export async function pendingSetup(userId: string, signedInAt: number): Promise<{ secret: string } | null> {
  const data = readSealed<PendingSetup>((await cookies()).get(SETUP_COOKIE)?.value, `setup:${userId}`);
  if (!data || data.u !== userId || data.s !== signedInAt || typeof data.k !== "string" || typeof data.e !== "number" || data.e < Date.now()) return null;
  return base32Decode(data.k)?.length === 20 ? { secret: data.k } : null;
}

export type SetupResult = { ok: true } | { ok: false; reason: "format" | "wrong" | "expired" | "enrolled" };

/**
 * Turn the second factor on with one valid code from the app. Stores the key encrypted and ten
 * recovery codes as hashes, audits it, passes this session and keeps the codes on screen once.
 */
export async function confirmSetup(input: { userId: string; email: string; signedInAt: number; code: unknown }): Promise<SetupResult> {
  const { userId } = input;
  const pending = await pendingSetup(userId, input.signedInAt);
  if (!pending) return { ok: false, reason: "expired" };
  const code = normalizeTotpCode(input.code);
  if (!code) return { ok: false, reason: "format" };
  const now = Date.now();
  const step = matchTotp(base32Decode(pending.secret) as Buffer, code, now);
  if (step === null) return { ok: false, reason: "wrong" };

  const codes = newRecoveryCodes();
  const recoveryKey = key("recovery-code");
  try {
    await prisma.$transaction(async (tx) => {
      // The code that turned it on is used up as well (lastUsedStep).
      await tx.staffTwoFactor.create({
        data: { userId, secret: sealText(pending.secret, key("totp-secret"), totpContext(userId)), lastUsedStep: step, lastUsedAt: new Date(now) },
      });
      await tx.staffRecoveryCode.deleteMany({ where: { userId } });
      await tx.staffRecoveryCode.createMany({
        data: codes.map((value) => ({ userId, codeHash: hashRecoveryCode(normalizeRecoveryCode(value) as string, recoveryKey) })),
      });
      await audit({
        actor: adminActor(input.email),
        action: "staff.2fa.enroll",
        target: `user:${userId}`,
        userId,
        meta: { recoveryCodes: codes.length },
        tx,
      });
    });
  } catch (error) {
    // Another session of this account turned it on first.
    if ((error as { code?: string } | null)?.code === "P2002") return { ok: false, reason: "enrolled" };
    throw error;
  }
  await clearCookie(SETUP_COOKIE, CHALLENGE_PATH);
  const shown = sealText(JSON.stringify({ u: userId, c: codes, e: now + CODES_SHOWN_MINUTES * 60_000 }), key("cookie"), `codes:${userId}`);
  (await cookies()).set(CODES_COOKIE, shown, { ...cookieOptions(CHALLENGE_PATH), maxAge: CODES_SHOWN_MINUTES * 60 });
  await grantPass(userId, input.signedInAt);
  return { ok: true };
}

/** The recovery codes of a set-up that this browser just finished, or null. */
export async function shownRecoveryCodes(userId: string): Promise<string[] | null> {
  const data = readSealed<ShownCodes>((await cookies()).get(CODES_COOKIE)?.value, `codes:${userId}`);
  if (!data || data.u !== userId || typeof data.e !== "number" || data.e < Date.now() || !Array.isArray(data.c)) return null;
  const codes = data.c.filter((value): value is string => typeof value === "string");
  return codes.length ? codes : null;
}

/** The staff member saved the codes: they are not shown again. */
export async function forgetShownRecoveryCodes(): Promise<void> {
  await clearCookie(CODES_COOKIE, CHALLENGE_PATH);
}

// ---------------------------------------------------------------- staff tools

export type SecondFactorSummary = {
  setUpAt: Date;
  lastUsedAt: Date | null;
  lockedUntil: Date | null;
  recoveryCodesLeft: number;
};

/** For the staff page of an account. Null when it has no second factor. */
export async function secondFactorSummary(userId: string): Promise<SecondFactorSummary | null> {
  const factor = await prisma.staffTwoFactor.findUnique({ where: { userId }, select: { createdAt: true, lastUsedAt: true, lockedUntil: true } });
  if (!factor) return null;
  const recoveryCodesLeft = await prisma.staffRecoveryCode.count({ where: { userId, usedAt: null } });
  return {
    setUpAt: factor.createdAt,
    lastUsedAt: factor.lastUsedAt,
    lockedUntil: factor.lockedUntil && factor.lockedUntil.getTime() > Date.now() ? factor.lockedUntil : null,
    recoveryCodesLeft,
  };
}

/**
 * Remove the second factor of another staff account: its key, its recovery codes and its lock.
 * Every session of that account ends, and it sets up a new authenticator app at its next
 * sign-in. The caller checks that `actor` is not the account itself. Returns reset: false when
 * there was nothing to remove.
 */
export async function resetStaffSecondFactor(input: { userId: string; actor: string; reason: string }): Promise<{ reset: boolean }> {
  return prisma.$transaction(async (tx) => {
    const factor = await tx.staffTwoFactor.findUnique({ where: { userId: input.userId }, select: { createdAt: true } });
    if (!factor) return { reset: false };
    const recoveryCodesLeft = await tx.staffRecoveryCode.count({ where: { userId: input.userId, usedAt: null } });
    await tx.staffRecoveryCode.deleteMany({ where: { userId: input.userId } });
    await tx.staffTwoFactor.delete({ where: { userId: input.userId } });
    await tx.user.update({ where: { id: input.userId }, data: { sessionsValidFrom: new Date() } });
    await audit({
      actor: input.actor,
      action: "staff.2fa.reset",
      target: `user:${input.userId}`,
      userId: input.userId,
      meta: { reason: input.reason, setUpAt: factor.createdAt.toISOString(), recoveryCodesLeft, sessionsEnded: true },
      tx,
    });
    return { reset: true };
  });
}
