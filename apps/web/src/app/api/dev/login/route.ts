import { NextResponse } from "next/server";
import { adminActor, audit } from "@/lib/audit";
import {
  DEV_ADMIN_COOKIE,
  DEV_ADMIN_EMAIL,
  DEV_ADMIN_TTL_SECONDS,
  devAdminCookieOptions,
  devAdminEnabled,
  signDevAdminToken,
} from "@/lib/dev-admin";
import { requestMetaFrom } from "@/lib/request-meta";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A browser form post from another site must not be able to start a dev admin session. */
function sameOrigin(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || "";
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function POST(request: Request) {
  // Off on every real host, whatever the environment says (devFlag).
  if (!devAdminEnabled()) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  if (!sameOrigin(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const expiresAt = Date.now() + DEV_ADMIN_TTL_SECONDS * 1000;
  const token = signDevAdminToken(expiresAt);
  await audit({
    actor: adminActor(DEV_ADMIN_EMAIL),
    action: "admin.dev_login",
    meta: { expiresAt: new Date(expiresAt).toISOString() },
    ...requestMetaFrom(request),
  });

  const response = new NextResponse(null, { status: 303, headers: { location: "/admin" } });
  response.cookies.set(DEV_ADMIN_COOKIE, token, devAdminCookieOptions());
  return response;
}
