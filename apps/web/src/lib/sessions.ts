import { randomUUID } from "node:crypto";
import { cookies, headers } from "next/headers";
import { decode } from "next-auth/jwt";
import { prisma } from "@/lib/db";
import { ACTIVITY_STEP_MS, SESSION_COOKIE_SECONDS, isActivity, sessionState, type SessionState, type SessionTimes } from "@/lib/session-core";
import { staffRoleFor } from "@/lib/staff-roles";

// One sign-in and its two clocks (src/lib/session-core.ts): how long without activity, how long at most.
//
// The session is a signed cookie (JWT, src/auth.ts). A page cannot renew that cookie while it renders, so
// the cookie only names its row in the table Session, and the row says when the session was last used.
//
//   startSession()    at a sign-in: the row
//   readSession()     on every request (src/auth.ts): is the sign-in this cookie names still good?
//   noteActivity()    the same request: somebody opened a page or sent a form, so the first clock starts again
//   currentSession()  the sign-in of this request's cookie, also when it is over. The login page says why.
//   keepSession()     the open page saw somebody typing or scrolling (POST /api/session)

/** The name Auth.js gives its cookie: with the prefix on https, without it on a local http address. */
const SESSION_COOKIES = ["__Secure-authjs.session-token", "authjs.session-token"];

/** A new sign-in of this account. Returns the id the cookie carries as its claim `sid`. */
export async function startSession(userId: string, signedInAt: number): Promise<string> {
  const sid = randomUUID();
  await prisma.session.create({
    data: {
      sessionToken: sid,
      userId,
      lastSeenAt: new Date(signedInAt),
      expires: new Date(signedInAt + SESSION_COOKIE_SECONDS * 1000),
    },
  });
  return sid;
}

/** The claims of our own cookie that say which sign-in it is. Anything else in them is not trusted here. */
type SessionClaims = { sid?: unknown; id?: unknown; signedInAt?: unknown };

export type SessionReading = SessionTimes & {
  sid: string;
  user: { id: string; email: string };
  /** "active", or the clock that ended it. */
  state: SessionState;
};

/**
 * The sign-in these claims name. Null when there is none: the account is gone, somebody signed out
 * (which ends every session of the account), or the cookie is from before sessions had a row.
 */
export async function readSession(claims: SessionClaims | null | undefined): Promise<SessionReading | null> {
  if (typeof claims?.sid !== "string" || typeof claims.signedInAt !== "number") return null;
  const row = await prisma.session.findUnique({
    where: { sessionToken: claims.sid },
    select: { lastSeenAt: true, user: { select: { id: true, email: true, sessionsValidFrom: true } } },
  });
  // A deleted account keeps its row without an address.
  if (!row?.user.email || row.user.id !== claims.id) return null;
  if (row.user.sessionsValidFrom && claims.signedInAt < row.user.sessionsValidFrom.getTime()) return null;

  const times: SessionTimes = {
    staff: staffRoleFor(row.user.email, process.env) !== null,
    signedInAt: claims.signedInAt,
    lastSeenAt: row.lastSeenAt.getTime(),
  };
  return { ...times, sid: claims.sid, user: { id: row.user.id, email: row.user.email }, state: sessionState(times, Date.now()) };
}

/** What the session cookie of this request says, or null: no cookie, or one this server did not sign. */
async function cookieClaims(): Promise<SessionClaims | null> {
  const secret = process.env.AUTH_SECRET;
  if (!secret) return null;
  const jar = await cookies();
  for (const name of SESSION_COOKIES) {
    const token = jar.get(name)?.value;
    if (!token) continue;
    try {
      return await decode({ token, secret, salt: name });
    } catch {
      // Altered, or past the end of its own life.
    }
  }
  return null;
}

/** The sign-in behind this request, also when it is over: its state says so. */
export async function currentSession(): Promise<SessionReading | null> {
  return readSession(await cookieClaims());
}

/** Start the first clock again, when the session is still good. Written down at most once a minute. */
export async function keepSession(session: SessionReading): Promise<SessionReading> {
  const now = Date.now();
  if (session.state !== "active" || now - session.lastSeenAt < ACTIVITY_STEP_MS) return session;
  await prisma.session.updateMany({
    where: { sessionToken: session.sid, lastSeenAt: { lt: new Date(now) } },
    data: { lastSeenAt: new Date(now) },
  });
  return { ...session, lastSeenAt: now };
}

/**
 * The same for the request that is running, unless it is one a page makes by itself (isActivity).
 * Never throws: a page does not fail over its clock.
 */
export async function noteActivity(session: SessionReading): Promise<void> {
  try {
    if (isActivity(await headers())) await keepSession(session);
  } catch (error) {
    console.error(`[sessions] activity was not written down: ${error instanceof Error ? error.message : error}`);
  }
}
