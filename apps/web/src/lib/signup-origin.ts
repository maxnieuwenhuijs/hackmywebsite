import { createHmac } from "node:crypto";
import { cookies, headers } from "next/headers";
import { CONSENT_COOKIE, ORIGIN_COOKIE, consentFrom } from "@/lib/consent";
import { prisma } from "@/lib/db";
import { askedAddress, countedPage, ownHostsOf } from "@/lib/visit-log";
import { decodeOrigin, encodeOrigin, hasCampaignParams, isInternalReferrer, originOf, type Origin } from "@/lib/visitor-origin";

// Where a new account came from (owner request of 14 December 2026): the "sign-ups" and "customers" columns
// of /admin/origins and /admin/analytics.
//
// An account is made by its first sign-in, which may happen in another browser than the one that asked for
// the mail. So the origin is taken when the mail is asked for, and waits under a keyed hash of the address:
//
//   originForSignIn()       the login page: what this browser shows about where it came from (a form field)
//   rememberSignupOrigin()  the mail is asked for: keep the origin for this address (SignupOrigin)
//   claimSignupOrigin()     a sign-in succeeded: a new account gets its origin (UserOrigin), once
//
// What a browser shows, in this order: the hmw_origin cookie of a visitor who agreed to it (src/lib/consent.ts);
// else an advertisement or tagged link in the address of this page or of the page of ours that led here; else
// another site that led straight here; else, with no page before this one, a direct visit. A visitor who walked
// around the site first and has no cookie shows nothing: that account has no origin, which is not the same
// as "direct".
//
// None of this may ever stand between somebody and a sign-in: every function here fails quietly.

/** A waiting origin is kept this long: longer than any sign-in mail works. */
const WAITING_DAYS = 14;
/** An account counts as new for this long after it was made: its first sign-in follows within minutes. */
const NEW_ACCOUNT_MS = 24 * 60 * 60 * 1000;

function addressHash(email: string): string {
  const secret = (process.env.AUTH_SECRET || "").trim();
  if (secret.length < 16) throw new Error("The origin of a sign-up needs AUTH_SECRET (16 characters or more).");
  return createHmac("sha256", `signup-origin:v1:${secret}`).update(email).digest("hex");
}

type Found = { origin: Origin; landing: string };

/** The origin in the hmw_origin cookie, for a browser that agreed to it. */
async function fromCookie(): Promise<Found | null> {
  const jar = await cookies();
  if (consentFrom(jar.get(CONSENT_COOKIE)?.value) !== "analytics") return null;
  const value = jar.get(ORIGIN_COOKIE)?.value;
  if (!value) return null;
  // The page writes the value percent-encoded (src/components/consent.tsx). Read it either way.
  const plain = decodeOrigin(value);
  if (plain) return plain;
  try {
    return decodeOrigin(decodeURIComponent(value));
  } catch {
    return null;
  }
}

/** For the login page: what this request shows about where the visitor came from, as the value of a hidden field, or null. */
export async function originForSignIn(): Promise<string | null> {
  try {
    const bag = await headers();
    const hosts = ownHostsOf(bag);
    const { pathname, query } = askedAddress(bag);
    const here = new URLSearchParams(query);
    if (hasCampaignParams(here)) return encodeOrigin(originOf({ params: here, referrer: null, ownHosts: hosts }), countedPage(pathname));

    const referrer = bag.get("referer");
    if (!referrer) return encodeOrigin(originOf({ params: new URLSearchParams(), referrer: null, ownHosts: hosts }), countedPage(pathname));
    if (!isInternalReferrer(referrer, hosts)) return encodeOrigin(originOf({ params: new URLSearchParams(), referrer, ownHosts: hosts }), countedPage(pathname));

    // A page of ours led here: the origin is known only when that page's address still says it.
    const before = new URL(referrer);
    if (!hasCampaignParams(before.searchParams)) return null;
    return encodeOrigin(originOf({ params: before.searchParams, referrer: null, ownHosts: hosts }), countedPage(before.pathname));
  } catch {
    return null;
  }
}

/**
 * A sign-in mail is asked for with this address. `field` is the hidden field of the login form (input:
 * it is checked again). Keeps nothing for an address that already has an account.
 */
export async function rememberSignupOrigin(email: string, field: unknown): Promise<void> {
  try {
    const found = (await fromCookie()) ?? decodeOrigin(field);
    if (!found) return;
    if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) return;
    const emailHash = addressHash(email);
    const data = { ...found.origin, landing: found.landing };
    const waiting = await prisma.signupOrigin.findUnique({ where: { emailHash }, select: { channel: true } });
    // Asking again from a bare address does not erase the advertisement of a moment ago.
    if (!(waiting && found.origin.channel === "direct" && waiting.channel !== "direct")) {
      await prisma.signupOrigin.upsert({ where: { emailHash }, update: { ...data, createdAt: new Date() }, create: { emailHash, ...data } });
    }
    await prisma.signupOrigin.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - WAITING_DAYS * 24 * 60 * 60 * 1000) } } });
  } catch (error) {
    console.warn(`[origin] the origin of a sign-up was not kept: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

/** A sign-in succeeded. A new account gets the origin that waited for its address; the waiting row goes either way. */
export async function claimSignupOrigin(userId: string, email: string): Promise<void> {
  try {
    const emailHash = addressHash(email);
    const waiting = await prisma.signupOrigin.findUnique({ where: { emailHash } });
    if (!waiting) return;
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { createdAt: true, origin: { select: { userId: true } } } });
    if (user && !user.origin && Date.now() - user.createdAt.getTime() < NEW_ACCOUNT_MS) {
      const { channel, source, medium, campaign, term, landing } = waiting;
      await prisma.userOrigin.create({ data: { userId, channel, source, medium, campaign, term, landing } });
    }
    await prisma.signupOrigin.deleteMany({ where: { emailHash } });
  } catch (error) {
    console.warn(`[origin] the origin of a new account was not written: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}
