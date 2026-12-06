import { createHash } from "node:crypto";
import { isLocale } from "@/i18n/config";
import { requestLocaleOrNull, saveUserLocale } from "@/lib/user-locale";
import NextAuth, { AuthError } from "next-auth";
import { PrismaAdapter } from "@auth/prisma-adapter";
import Credentials from "next-auth/providers/credentials";
import Resend from "next-auth/providers/resend";
import { DEFAULT_RETURN_PATH, returnPathFromUrl } from "@/app/login/return-path";
import { adminActor, audit, customerActor } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { devFlag } from "@/lib/dev-flags";
import { SIGN_IN_LIMITS, SIGN_IN_LINK_MINUTES, normalizeAddress } from "@/lib/email-core";
import { emailMode, sendSignInEmail } from "@/lib/email-sender";
import { requestMetaFrom } from "@/lib/request-meta";
import { staffRoleFor, type StaffRole } from "@/lib/staff-roles";

// Sign-in.
//
// Customers sign in with a link sent by mail (D26): our own sender and template, valid for
// 30 minutes, usable once, limited per address and per network address. The link opens a
// confirmation page first (src/app/login/confirm), so a mail scanner that fetches every link
// does not use it up, and nobody is signed in to an account without seeing which one.
//
// Sessions are signed cookies (JWT) that are checked against the account on every request:
// signing out stamps User.sessionsValidFrom and every older session stops working, on every
// device. A session also ends 14 days after the sign-in, however often it is renewed.

/** How long a session lasts after the sign-in. */
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 14;

export type SignInFailure = "rate" | "send" | "undeliverable";

/** Why the sign-in mail was not sent. The login page turns `reason` into a message. */
export class SignInMailError extends AuthError {
  reason: SignInFailure;
  constructor(reason: SignInFailure) {
    super(`The sign-in mail was not sent (${reason})`);
    this.reason = reason;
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
  iat?: number;
};

/** Is this session still good? Returns the refreshed token, or null to end the session. */
async function checkSession(token: SessionToken) {
  const select = { id: true, email: true, sessionsValidFrom: true } as const;
  const id = typeof token.id === "string" ? token.id : typeof token.sub === "string" ? token.sub : null;
  const email = typeof token.email === "string" ? token.email.toLowerCase() : null;
  const account = id
    ? await prisma.user.findUnique({ where: { id }, select })
    : email
      ? await prisma.user.findUnique({ where: { email }, select })
      : null;
  if (!account?.email) return null;

  // Sessions from before this field existed fall back to the moment the cookie was issued.
  const signedInAt = typeof token.signedInAt === "number" ? token.signedInAt : typeof token.iat === "number" ? token.iat * 1000 : 0;
  if (account.sessionsValidFrom && signedInAt < account.sessionsValidFrom.getTime()) return null;
  if (Date.now() - signedInAt > SESSION_MAX_AGE_SECONDS * 1000) return null;

  token.id = account.id;
  token.email = account.email;
  token.role = roleFor(account.email);
  token.signedInAt = signedInAt;
  return token;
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

type SignInLinkRequest = { identifier: string; url: string; expires: Date; request: Request };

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
  const result = await sendSignInEmail({ to: params.identifier, url: confirm.toString(), expires: params.expires, locale });
  if (result.status === "suppressed") throw new SignInMailError("undeliverable");
  if (result.status === "failed") throw new SignInMailError("send");
  // "limited" is answered like "sent": this address already holds working links, and the
  // answer must not tell a stranger anything about the mailbox.
}

/**
 * Does this link still work? Looks the token up without using it. The login confirmation
 * page calls this so a dead link is explained instead of failing after the click.
 */
export async function signInLinkIsValid(token: string, email: string): Promise<boolean> {
  const identifier = normalizeAddress(email);
  if (!identifier || !/^[a-f0-9]{32,128}$/i.test(token)) return false;
  // Auth.js stores sha256(token + secret), never the token.
  const hashed = createHash("sha256").update(`${token}${process.env.AUTH_SECRET ?? ""}`).digest("hex");
  const row = await prisma.verificationToken.findUnique({ where: { identifier_token: { identifier, token: hashed } } });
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
  );
}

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
        const user = await prisma.user.upsert({
          where: { email },
          update: { emailVerified: new Date() },
          create: { email, emailVerified: new Date() },
        });
        // Wallet, role and name are set in the jwt callback, the same way as for a magic link.
        return { id: user.id, email: user.email, name: user.name };
      },
    }),
  );
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: PrismaAdapter(prisma),
  secret: process.env.AUTH_SECRET,
  // No trustHost here: Auth.js trusts the Host header only when AUTH_URL (or AUTH_TRUST_HOST) is set
  // or outside production. In production the sign-in link is always built from AUTH_URL.
  session: { strategy: "jwt", maxAge: SESSION_MAX_AGE_SECONDS },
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
        // A sign-in just succeeded (magic link or the local dev provider).
        const id = (user as { id?: string }).id;
        const email = normalizeAddress(user.email);
        if (!id || !email) return null;
        const account = await bootstrapAccount(id, email);
        // Remember the language this person signed in with (mail and the sealed report use it).
        const chosen = await requestLocaleOrNull();
        if (chosen) await saveUserLocale(id, chosen).catch(() => undefined);
        // One row per completed sign-in, with the caller's address and browser (audit() reads them
        // from the request). Written before the session exists: no row, no sign-in.
        await audit({
          actor: actorFor(email),
          action: "auth.sign_in",
          target: `user:${id}`,
          userId: id,
          meta: { method: provider?.provider === "dev" ? "dev" : "magic_link", firstSignIn: Boolean(isNewUser) },
        });
        session.id = id;
        session.sub = id;
        session.email = email;
        session.name = account.name;
        session.role = account.role;
        session.signedInAt = Date.now();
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
      const revoked = await prisma.user.updateMany({ where: { id }, data: { sessionsValidFrom: new Date() } });
      if (revoked.count === 0) return;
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
