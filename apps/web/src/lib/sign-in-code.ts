import { cookies } from "next/headers";
import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { SIGN_IN_LINK_MINUTES, normalizeAddress } from "@/lib/email-core";
import { appBaseUrl } from "@/lib/email-sender";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  SIGN_IN_CODES_PER_IP,
  SIGN_IN_CODE_LOCK_MINUTES,
  SIGN_IN_CODE_TRIES,
  hashBrowserId,
  hashSignInCode,
  isBrowserId,
  newBrowserId,
  normalizeSignInCode,
  sameHash,
  signInCodeKey,
} from "@/lib/sign-in-code-core";

// The 6-digit code in the sign-in mail (owner decision of 10 December 2026): typed on the login page
// instead of opening the link, for somebody who reads the mail on another device. The mail carries both,
// and they are two doors to one key: using either one ends both.
//
//   rememberSignInCode()  the mail is on its way: which code this browser may type (src/auth.ts)
//   takeSignInCode()      somebody typed a code: is it the one?
//
// A code belongs to the browser that asked for the mail, by a random id in a cookie. So nobody can guess
// at, or use up, the code in a mail that somebody else asked for. Guessing at a mail one asked for oneself
// stops at five wrong codes: that code is dead and the browser waits 15 minutes. Another code takes another
// mail, at most 10 a day for one address. The link in the mail keeps working all the while.
//
// Nothing here tells whether an account exists, or that a mail was held back by a limit: the answers are
// the same.

const BROWSER_COOKIE = "hmw_signin";

function key(purpose: "code" | "browser"): Buffer {
  const secret = (process.env.AUTH_SECRET || "").trim();
  if (secret.length < 16) throw new Error("The sign-in code needs AUTH_SECRET (16 characters or more).");
  return signInCodeKey(secret, purpose);
}

/**
 * A sign-in mail was asked for in this browser. `code` is the code in the mail that just left, or null when
 * no mail left because the address had its share: the earlier mail, if any, keeps its code. For server
 * actions and route handlers only (it sets a cookie).
 */
export async function rememberSignInCode(input: { email: string; code: string | null; tokenHash: string; expires: Date }): Promise<void> {
  const jar = await cookies();
  const known = jar.get(BROWSER_COOKIE)?.value;
  const browserId = isBrowserId(known) ? known : newBrowserId();
  const { email } = input;
  const browserHash = hashBrowserId(browserId, key("browser"));
  const where = { email_browserHash: { email, browserHash } };

  if (input.code) {
    const fresh = {
      codeHash: hashSignInCode({ email, browserHash, code: input.code }, key("code")),
      tokenHash: input.tokenHash,
      expiresAt: input.expires,
    };
    // Wrong codes and a lock stay as they were: asking again does not buy more tries.
    await prisma.signInCode.upsert({ where, update: fresh, create: { email, browserHash, ...fresh } });
  } else {
    // A row without a code: whatever is typed is wrong, and counted as ever.
    const empty = { codeHash: null, tokenHash: null, expiresAt: input.expires };
    await prisma.signInCode.updateMany({ where: { email, browserHash, expiresAt: { lte: new Date() } }, data: empty });
    await prisma.signInCode.upsert({ where, update: {}, create: { email, browserHash, ...empty } });
  }
  jar.set(BROWSER_COOKIE, browserId, {
    httpOnly: true,
    sameSite: "lax",
    secure: appBaseUrl().startsWith("https://"),
    path: "/login",
    maxAge: SIGN_IN_LINK_MINUTES * 60,
  });
}

export type SignInCodeAnswer = { ok: true; email: string } | { ok: false; reason: "wrong" | "locked" | "rate" };

const WRONG = { ok: false, reason: "wrong" } as const;
const LOCKED = { ok: false, reason: "locked" } as const;

/** Check a code and use it up. "wrong" is every code that does not work: mistyped, used, expired or never sent. */
export async function takeSignInCode(input: { email: unknown; code: unknown; ip: string | null }): Promise<SignInCodeAnswer> {
  const allowed = checkRateLimit({ key: `sign-in-code:${input.ip ?? "unknown"}`, ...SIGN_IN_CODES_PER_IP }).allowed;
  if (!allowed) return { ok: false, reason: "rate" };

  const email = normalizeAddress(input.email);
  const code = normalizeSignInCode(input.code);
  const browserId = (await cookies()).get(BROWSER_COOKIE)?.value;
  if (!email || !code || !isBrowserId(browserId)) return WRONG;
  const browserHash = hashBrowserId(browserId, key("browser"));
  const now = new Date();

  // The try is counted before the code is looked at, so codes that arrive at the same moment are five tries as well.
  const counted = await prisma.signInCode.updateMany({
    where: { email, browserHash, wrongTries: { lt: SIGN_IN_CODE_TRIES }, OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }] },
    data: { wrongTries: { increment: 1 } },
  });
  const row = await prisma.signInCode.findUnique({ where: { email_browserHash: { email, browserHash } } });
  if (!row) return WRONG;
  if (row.lockedUntil && row.lockedUntil > now) return LOCKED;

  const right = sameHash(row.codeHash ?? "", hashSignInCode({ email, browserHash, code }, key("code")));
  if (right && counted.count === 1 && row.tokenHash && row.expiresAt > now) {
    // The link in the same mail and the code share this one row of Auth.js: whoever removes it is in.
    const used = await prisma.verificationToken.deleteMany({ where: { identifier: email, token: row.tokenHash } });
    await prisma.signInCode.deleteMany({ where: { id: row.id, tokenHash: row.tokenHash } });
    return used.count === 1 ? { ok: true, email } : WRONG;
  }
  if (row.wrongTries < SIGN_IN_CODE_TRIES) return WRONG;

  // Only the request that gets here first locks, so the lock is written and audited once.
  const lockedUntil = new Date(now.getTime() + SIGN_IN_CODE_LOCK_MINUTES * 60_000);
  const locked = await prisma.signInCode.updateMany({
    where: { id: row.id, wrongTries: { gte: SIGN_IN_CODE_TRIES } },
    data: { wrongTries: 0, lockedUntil, codeHash: null },
  });
  if (locked.count === 1) {
    const account = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    // Whoever typed them has proven nothing: the row names the mailbox, not a person. audit() adds the caller's address.
    await audit({
      actor: "system",
      action: "auth.code.lock",
      target: `mailbox:${email}`,
      userId: account?.id ?? null,
      meta: { wrongCodes: SIGN_IN_CODE_TRIES, minutes: SIGN_IN_CODE_LOCK_MINUTES, lockedUntil: lockedUntil.toISOString() },
    });
  }
  return LOCKED;
}
