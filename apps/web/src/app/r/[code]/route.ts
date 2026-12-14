import { createHmac } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requestMetaFrom } from "@/lib/request-meta";
import { REFERRAL_COOKIE, normalizeReferralCode, referralCookieOptions } from "@/lib/referrals";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /r/<code>: a visitor opened a referral link. The public entry point of the programme.
//
// An active link of an ACTIVE referrer: record the click (the visitor's address only as a keyed
// HMAC-SHA256, never as it is; user agent capped at 300 characters), set the first-party hmw_ref
// cookie for 90 days (HttpOnly, SameSite=Lax, Path=/, Secure in production) and send the visitor to
// /start. An unknown code, an inactive link or a disabled referrer: nothing is recorded, no cookie,
// and the visitor goes home.
//
// The cookie is the touch (src/lib/referrals.ts); the account is attributed once, at its creation
// in auth.ts. First touch wins: a click on another partner's link while a valid hmw_ref cookie is
// already present is counted for that link but does not replace the cookie. The cookie is not
// gated on consent: it is a functional cookie, and nothing here reads the analytics consent.
//
// A click that cannot be stored must never cost the visitor the redirect: it is logged and the
// redirect goes on.

function ipHashOf(ip: string | null): string {
  // The same shape as the other keyed hashes of this app (src/lib/signup-origin.ts): AUTH_SECRET is
  // the key, never stored next to the value. Without a secret a local run still hashes, never stores raw.
  const secret = (process.env.AUTH_SECRET || "").trim() || "hmw-referral-click-local";
  return createHmac("sha256", `referral-click:v1:${secret}`).update(ip || "").digest("hex");
}

/** The hmw_ref cookie in a Cookie header, decoded, or "". */
function referralCookieFrom(header: string | null | undefined): string {
  if (!header) return "";
  const match = new RegExp(`(?:^|;\\s*)${REFERRAL_COOKIE}=([^;]*)`).exec(header);
  if (!match) return "";
  const raw = match[1].trim().replace(/^"|"$/g, "");
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function activeLinkOf(code: string) {
  const link = await prisma.referralLink.findUnique({
    where: { code },
    select: { id: true, code: true, active: true, referrer: { select: { status: true } } },
  });
  if (!link || !link.active || link.referrer?.status !== "ACTIVE") return null;
  return link;
}

export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code: raw } = await params;
  const code = normalizeReferralCode(raw);
  // A relative Location: behind the proxy request.url carries the internal bind address (0.0.0.0:3000),\n  // so an absolute redirect built from it sent visitors to an unreachable host. The browser resolves\n  // a relative Location against the public origin it already reached.\n  const home = "/";
  if (!code) return new NextResponse(null, { status: 302, headers: { Location: home, "Cache-Control": "no-store" } });

  const link = await activeLinkOf(code);
  if (!link) return new NextResponse(null, { status: 302, headers: { Location: home, "Cache-Control": "no-store" } });

  const { ip, userAgent } = requestMetaFrom(request);
  try {
    await prisma.referralClick.create({
      data: { linkId: link.id, ipHash: ipHashOf(ip), userAgent: userAgent ? userAgent.slice(0, 300) : null },
    });
  } catch (error) {
    console.warn(`[referral] a click on ${link.code} was not recorded: ${error instanceof Error ? error.message : "unknown error"}`);
  }

  // First touch wins: keep an existing hmw_ref that still points at an active link.
  let keepExisting = false;
  const existingCode = normalizeReferralCode(referralCookieFrom(request.headers.get("cookie")));
  if (existingCode && existingCode !== link.code) {
    keepExisting = Boolean(await activeLinkOf(existingCode));
  }

  const response = new NextResponse(null, { status: 302, headers: { Location: "/start", "Cache-Control": "no-store" } });
  if (!keepExisting) {
    response.cookies.set(REFERRAL_COOKIE, link.code, referralCookieOptions(process.env.NODE_ENV === "production"));
  }
  return response;
}
