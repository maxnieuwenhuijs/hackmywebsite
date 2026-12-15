import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { isLocale } from "@/i18n/config";
import { requestLocaleOrNull, saveUserLocale } from "@/lib/user-locale";
import NextAuth, { AuthError, CredentialsSignin } from "next-auth";
import { PrismaAdapter } from "@auth/prisma-adapter";
import Credentials from "next-auth/providers/credentials";
import Resend from "next-auth/providers/resend";
import { DEFAULT_RETURN_PATH, returnPathFromUrl } from "@/app/login/return-path";
import { adminActor, audit, customerActor } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { ensureDemoAccount } from "@/lib/demo-account";
import { DEMO_SIGN_IN_LIMIT, demoCredentialsOk, isDemoEmail } from "@/lib/demo-account-core";
import { devFlag } from "@/lib/dev-flags";
import { SIGN_IN_LIMITS, SIGN_IN_LINK_MINUTES, normalizeAddress } from "@/lib/email-core";
import { emailMode, sendSignInEmail } from "@/lib/email-sender";
import { checkRateLimit } from "@/lib/rate-limit";
import { requestMetaFrom } from "@/lib/request-meta";
import { SESSION_COOKIE_SECONDS } from "@/lib/session-core";
import { noteActivity, readSession, startSession } from "@/lib/sessions";
import { rememberSignInCode, takeSignInCode } from "@/lib/sign-in-code";
import { newSignInCode } from "@/lib/sign-in-code-core";
import { claimSignupOrigin } from "@/lib/signup-origin";
import { REFERRAL_COOKIE, attributionDecision, normalizeReferralCode } from "@/lib/referrals";
import { staffRoleFor, type StaffRole } from "@/lib/staff-roles";

// Sign-in.
//
// Customers sign in with a link sent by mail (D26): our own sender and template, valid for
// 30 minutes, usable once, limited per address and per network address. The link opens a
// confirmation page first (src/app/login/confirm), so a mail scanner that fetches every link
// does not use it up, and nobody is signed in to an account without seeing which one.
// The same mail carries a 6-digit code to type on the login page instead (src/lib/sign-in-code.ts).
//
// Sessions are signed cookies (JWT) that are checked against the account on every request:
// signing out stamps User.sessionsValidFrom and every older session stops working, on every
// device. A session also ends after a while without activity, and at the latest some hours after
// the sign-in, sooner for staff than for customers (src/lib/session-core.ts, src/lib/sessions.ts).

export type SignInFailure = "rate" | "send" | "undeliverable";

/** Why the sign-in mail was not sent. The login page turns `reason` into a message. */
export class SignInMailError extends AuthError {
  reason: SignInFailure;
  constructor(reason: SignInFailure) {
    super(`The sign-in mail was not sent (${reason})`);
    this.reason = reason;
  }
}

/** Why a typed code did not sign anyone in. The login page turns `code` into a message. */
export class SignInCodeError extends CredentialsSignin {
  constructor(reason: "wrong" | "locked" | "rate") {
    super(`The sign-in code was refused (${reason})`);
    this.code = reason;
  }
}

/** Why the demo name and password did not sign anyone in. The demo page turns `code` into a message. */
export class DemoSignInError extends CredentialsSignin {
  constructor(reason: "wrong" | "rate" | "unavailable") {
    super(`The demo sign-in was refused (${reason})`);
    this.code = reason;
  }
}

// ---------------------------------------------------------------- the account behind a session

type Role = StaffRole | "USER";

/** The role of an address: its staff role from ADMIN_EMAILS, OPS_EMAILS or SUPPORT_EMAILS (S3d), or USER. */
function roleFor(email: string): Role {
  return staffRoleFor(email, process.env) ?? "USER";
}

/** Who signed in or out, for the audit trail: "admin:<email>" for staff of every role, "customer:<email>" otherwise. */
function actorFor(email: string | null): string {
  return email && roleFor(email) !== "USER" ? adminActor(email) : customerActor(email);
}

/**
 * Runs at every sign-in, also the first one: the account gets its wallet, its role from
 * the staff lists and a display name. Safe to repeat.
 */
async function bootstrapAccount(id: string, email: string) {
  const role = roleFor(email);
  const current = await prisma.user.findUnique({ where: { id }, select: { name: true, role: true } });
  const name = current?.name?.trim() || email.split("@")[0].slice(0, 60);
  if (!current || current.role !== role || current.name !== name) {
    await prisma.user.update({ where: { id }, data: { role, name } });
  }
  try {
    await prisma.wallet.upsert({ where: { userId: id }, update: {}, create: { userId: id, balanceCents: 0 } });
  } catch (error) {
    // Two sign-ins at the same moment both tried to create it: the wallet exists, which is all we need.
    if ((error as { code?: string } | null)?.code !== "P2002") throw error;
  }
  return { role, name };
}

type SessionToken = Record<string, unknown> & {
  id?: string;
  sub?: string;
  email?: string | null;
  role?: string;
  signedInAt?: number;
  /** Names the row of this sign-in (src/lib/sessions.ts). It stays inside the cookie: no page or answer shows it. */
  sid?: string;
};

/** Is this session still good? Returns the refreshed token, or null to end the session. */
async function checkSession(token: SessionToken) {
  const session = await readSession(token);
  if (session?.state !== "active") return null;
  await noteActivity(session);
  token.email = session.user.email;
  token.role = roleFor(session.user.email);
  return token;
}

/** The account of an address that has just been proven with a code: a new one for a new address, as with the link. */
async function accountForProvenAddress(email: string) {
  const known = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  const now = new Date();
  const user = await prisma.user.upsert({ where: { email }, update: { emailVerified: now }, create: { email, emailVerified: now } });
  return { id: user.id, email, name: user.name, firstSignIn: !known };
}

/** The hmw_ref cookie of this request, normalised, or "" when there is none (or no cookie context). */
async function referralCodeFromCookie(): Promise<string> {
  try {
    return normalizeReferralCode((await cookies()).get(REFERRAL_COOKIE)?.value) ?? "";
  } catch {
    return "";
  }
}

/**
 * A new account gets the referrer of the link that was clicked in its browser before the sign-in
 * (src/lib/referrals.ts: the pure attribution rule). Runs once, only when the account was created by
 * this sign-in: an existing account is never attributed, and a second sign-in never replaces the
 * referrer the account already has (the update is a compare-and-set on referrerId null). The referral
 * programme must never stand between somebody and a sign-in: every failure here is only a warning.
 */
async function claimReferralAttribution(userId: string, email: string, isNewAccount: boolean) {
  try {
    if (!isNewAccount) return;
    const code = await referralCodeFromCookie();
    if (!code) return;
    const link = await prisma.referralLink.findUnique({
      where: { code },
      select: { id: true, code: true, referrerId: true, active: true, referrer: { select: { id: true, email: true, status: true } } },
    });
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, referrerId: true } });
    if (!user) return;
    const decision = attributionDecision({
      newAccount: true,
      userEmail: user.email || email,
      cookieCode: code,
      existingReferrerId: user.referrerId,
      link,
    });
    if (!decision.attribute || !decision.referrerId || !decision.linkId) {
      if (decision.reason === "self-referral") {
        await audit({ actor: "system", action: "referral.self_refused", target: `user:${userId}`, userId, meta: { code } });
      }
      return;
    }
    const claimed = await prisma.user.updateMany({
      where: { id: userId, referrerId: null },
      data: { referrerId: decision.referrerId, referralLinkId: decision.linkId, referredAt: new Date() },
    });
    if (claimed.count === 1) {
      await audit({
        actor: "system",
        action: "referral.attributed",
        target: `user:${userId}`,
        userId,
        meta: { referrerId: decision.referrerId, linkId: decision.linkId },
      });
    }
  } catch (error) {
    console.warn(`[referral] attribution failed: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

// ---------------------------------------------------------------- the sign-in mail

// The sign-in mail is requested through two doors: the form on /login (a server action) and the
// Auth.js endpoint (a route handler). Both end up in sendSignInLink below, so the limits hold
// whichever door is used. The bundler may load a module once for each door, which would give each
// its own counter: keeping the counters on globalThis makes it one budget per network address
// for the whole process.
const globalForSignIn = globalThis as unknown as { __hmwSignInByIp?: Map<string, { count: number; resetAt: number }> };

function signInAllowedFrom(ip: string | null): boolean {
  if (devFlag("RATE_LIMIT_DISABLED")) return true;
  const windows = (globalForSignIn.__hmwSignInByIp ??= new Map());
  const now = Date.now();
  if (windows.size > 20_000) {
    for (const [key, window] of windows) if (window.resetAt <= now) windows.delete(key);
  }
  const key = ip || "unknown";
  const current = windows.get(key);
  if (!current || current.resetAt <= now) {
    windows.set(key, { count: 1, resetAt: now + SIGN_IN_LIMITS.perIp.windowMs });
    return true;
  }
  if (current.count >= SIGN_IN_LIMITS.perIp.limit) return false;
  current.count += 1;
  return true;
}

/** Auth.js stores sha256(token + secret) of a link, never the token. */
function hashLinkToken(token: string): string {
  return createHash("sha256").update(`${token}${process.env.AUTH_SECRET ?? ""}`).digest("hex");
}

type SignInLinkRequest = { identifier: string; token: string; url: string; expires: Date; request: Request };

/**
 * Auth.js calls this to send the link, does some work of its own and only then awaits the result.
 * A refusal that is ready at once (the rate limit) would be reported as an unhandled rejection in
 * between, so the promise gets a handler here. Auth.js still receives the same promise, rejection included.
 */
function sendSignInLink(params: SignInLinkRequest): Promise<void> {
  const work = deliverSignInLink(params);
  work.catch(() => undefined);
  return work;
}

async function deliverSignInLink(params: SignInLinkRequest) {
  const { ip } = requestMetaFrom(params.request);
  if (!signInAllowedFrom(ip)) throw new SignInMailError("rate");

  // Same query string as the Auth.js callback, on the confirmation page instead.
  const callback = new URL(params.url);
  const confirm = new URL("/login/confirm", callback.origin);
  confirm.search = callback.search;

  // The language of the visitor who asked: used for an address without an account or without a choice.
  const cookieLocale = /(?:^|;\s*)hmw-locale=([^;]+)/.exec(params.request.headers.get("cookie") || "")?.[1];
  const locale = isLocale(cookieLocale) ? cookieLocale : null;
  const code = newSignInCode();
  const result = await sendSignInEmail({ to: params.identifier, url: confirm.toString(), code, expires: params.expires, locale });
  if (result.status === "suppressed") throw new SignInMailError("undeliverable");
  if (result.status === "failed") throw new SignInMailError("send");
  // "limited" is answered like "sent": this address already holds working links, and the
  // answer must not tell a stranger anything about the mailbox.
  await rememberSignInCode({
    email: params.identifier,
    code: result.status === "sent" ? code : null,
    tokenHash: hashLinkToken(params.token),
    expires: params.expires,
  });
}

/**
 * Does this link still work? Looks the token up without using it. The login confirmation
 * page calls this so a dead link is explained instead of failing after the click.
 */
export async function signInLinkIsValid(token: string, email: string): Promise<boolean> {
  const identifier = normalizeAddress(email);
  if (!identifier || !/^[a-f0-9]{32,128}$/i.test(token)) return false;
  const row = await prisma.verificationToken.findUnique({ where: { identifier_token: { identifier, token: hashLinkToken(token) } } });
  return Boolean(row && row.expires.getTime() > Date.now());
}

// ---------------------------------------------------------------- providers

const providers = [];

// The link needs a real mail provider. Without a key there is no magic link (the login page says so).
if (emailMode() === "resend") {
  providers.push(
    Resend({
      name: "Email",
      maxAge: SIGN_IN_LINK_MINUTES * 60,
      normalizeIdentifier(identifier: string) {
        const address = normalizeAddress(identifier);
        if (!address) throw new Error("Invalid email address");
        return address;
      },
      sendVerificationRequest: sendSignInLink,
    }),
    // The code in that same mail, typed on the login page.
    Credentials({
      id: "mail-code",
      name: "Code from the sign-in mail",
      credentials: { email: { label: "Email", type: "email" }, code: { label: "Code" } },
      async authorize(credentials, request) {
        const answer = await takeSignInCode({ email: credentials?.email, code: credentials?.code, ip: requestMetaFrom(request).ip });
        if (!answer.ok) throw new SignInCodeError(answer.reason);
        // Wallet, role and name are set in the jwt callback, the same way as for a magic link.
        const user = await accountForProvenAddress(answer.email);
        return user;
      },
    }),
  );
}

// The shared demo account (src/lib/demo-account.ts): its name and password, typed on /demo.
providers.push(
  Credentials({
    id: "demo",
    name: "Demo account",
    credentials: { username: { label: "Username" }, password: { label: "Password", type: "password" } },
    async authorize(credentials, request) {
      const ip = requestMetaFrom(request).ip ?? "unknown";
      if (!checkRateLimit({ key: `demo-sign-in:${ip}`, ...DEMO_SIGN_IN_LIMIT }).allowed) throw new DemoSignInError("rate");
      if (!demoCredentialsOk(credentials?.username, credentials?.password)) throw new DemoSignInError("wrong");
      const account = await ensureDemoAccount();
      if (!account) throw new DemoSignInError("unavailable");
      return account;
    },
  }),
);

// Local deployments only (dev-flags): sign in as any address without mail.
if (devFlag("ALLOW_DEV_LOGIN")) {
  providers.push(
    Credentials({
      id: "dev",
      name: "Local development",
      credentials: { email: { label: "Email", type: "email" } },
      async authorize(credentials) {
        const email = normalizeAddress(credentials?.email);
        if (!email) return null;
        const known = await prisma.user.findUnique({ where: { email }, select: { id: true } });
        const user = await prisma.user.upsert({
          where: { email },
          update: { emailVerified: new Date() },
          create: { email, emailVerified: new Date() },
        });
        // Wallet, role and name are set in the jwt callback, the same way as for a magic link.
        const answer = { id: user.id, email: user.email, name: user.name, firstSignIn: !known };
        return answer;
      },
    }),
  );
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: PrismaAdapter(prisma),
  secret: process.env.AUTH_SECRET,
  // No trustHost here: Auth.js trusts the Host header only when AUTH_URL (or AUTH_TRUST_HOST) is set
  // or outside production. In production the sign-in link is always built from AUTH_URL.
  session: { strategy: "jwt", maxAge: SESSION_COOKIE_SECONDS },
  // Our own pages for every state. Auth.js adds ?error=<code> or ?provider=...&type=email itself.
  pages: { signIn: "/login", verifyRequest: "/login", error: "/login", signOut: "/dashboard" },
  providers,
  logger: {
    error(error) {
      // Expected outcomes are one calm line, not a stack trace an attacker can multiply.
      if (error instanceof SignInMailError) {
        console.warn(`[auth] sign-in mail not sent: ${error.reason}`);
        return;
      }
      if (error instanceof SignInCodeError) {
        console.warn(`[auth] sign-in code refused: ${error.code}`);
        return;
      }
      if (error instanceof DemoSignInError) {
        console.warn(`[auth] demo sign-in refused: ${error.code}`);
        return;
      }
      const name = error instanceof AuthError ? error.type : error.name;
      if (name === "Verification") {
        console.warn("[auth] a sign-in link was opened again or after it expired");
        return;
      }
      if (name === "JWTSessionError") {
        console.warn("[auth] a session cookie could not be read: altered, or signed with another secret");
        return;
      }
      console.error(`[auth][error] ${name}: ${error.message}`);
      const cause = (error as { cause?: { err?: unknown } }).cause?.err;
      if (cause instanceof Error) console.error(`[auth][cause] ${cause.stack ?? cause.message}`);
    },
  },
  callbacks: {
    // Nothing is written here: this also runs when a link is merely requested, before anyone proved anything.
    async signIn({ user }) {
      return Boolean(user?.email);
    },
    // Where Auth.js may send a browser after sign-in or sign-out: a page on our own site, nothing else.
    // The page comes from the address bar (/login?next=...) and travels through the sign-in mail.
    async redirect({ url, baseUrl }) {
      return `${baseUrl}${returnPathFromUrl(url, baseUrl) ?? DEFAULT_RETURN_PATH}`;
    },
    async jwt({ token, user, account: provider, isNewUser }) {
      const session = token as SessionToken;
      if (user) {
        // A sign-in just succeeded (magic link, its code or the local dev provider).
        const id = (user as { id?: string }).id;
        const email = normalizeAddress(user.email);
        if (!id || !email) return null;
        const account = await bootstrapAccount(id, email);
        const isNewAccount = Boolean(isNewUser || (user as { firstSignIn?: boolean }).firstSignIn);
        // The demo account is shared: nobody who signs in to it says where it came from or which language it has.
        if (!isDemoEmail(email)) {
          // A new account gets the origin that waited for its address (src/lib/signup-origin.ts). Never in the way.
          await claimSignupOrigin(id, email);
          // A NEW account gets the referrer of the hmw_ref cookie (src/lib/referrals.ts); an existing
          // account is never attributed again. Never in the way of a sign-in.
          await claimReferralAttribution(id, email, isNewAccount);
          // Remember the language this person signed in with (mail and the sealed report use it).
          const chosen = await requestLocaleOrNull();
          if (chosen) await saveUserLocale(id, chosen).catch(() => undefined);
        }
        // One row per completed sign-in, with the caller's address and browser (audit() reads them
        // from the request). Written before the session exists: no row, no sign-in.
        await audit({
          actor: actorFor(email),
          action: "auth.sign_in",
          target: `user:${id}`,
          userId: id,
          meta: {
            method:
              provider?.provider === "dev" || provider?.provider === "demo"
                ? provider.provider
                : provider?.provider === "mail-code" ? "mail_code" : "magic_link",
            firstSignIn: isNewAccount,
          },
        });
        session.id = id;
        session.sub = id;
        session.email = email;
        session.name = account.name;
        session.role = account.role;
        session.signedInAt = Date.now();
        session.sid = await startSession(id, session.signedInAt);
        return token;
      }
      // Every later request: the session must still belong to a live account and must not be revoked.
      return (await checkSession(session)) ? token : null;
    },
    async session({ session, token }) {
      const claims = token as SessionToken;
      if (session.user) {
        const user = session.user as { id?: string; role?: string; signedInAt?: number };
        user.id = claims.id as string;
        user.role = claims.role || "USER";
        // Epoch milliseconds of the sign-in. authz compares it with User.sessionsValidFrom as a second check.
        user.signedInAt = claims.signedInAt;
      }
      return session;
    },
  },
  events: {
    // Signing out ends every session of the account, on every device (D26).
    async signOut(message) {
      const token = ("token" in message ? message.token : null) as SessionToken | null;
      const id = typeof token?.id === "string" ? token.id : typeof token?.sub === "string" ? token.sub : null;
      if (!id) return;
      // The demo account is shared: signing out ends this visitor's session only, and the others stay.
      if (typeof token?.email === "string" && isDemoEmail(token.email)) {
        if (typeof token.sid === "string") await prisma.session.deleteMany({ where: { sessionToken: token.sid, userId: id } });
        await audit({ actor: actorFor(token.email), action: "auth.sign_out", target: `user:${id}`, userId: id, meta: { scope: "this session" } });
        return;
      }
      const revoked = await prisma.user.updateMany({ where: { id }, data: { sessionsValidFrom: new Date() } });
      if (revoked.count === 0) return;
      await prisma.session.deleteMany({ where: { userId: id } });
      const email = typeof token?.email === "string" ? token.email : null;
      await audit({
        actor: actorFor(email),
        action: "auth.sign_out",
        target: `user:${id}`,
        userId: id,
        meta: { scope: "all sessions of the account" },
      });
    },
  },
});
