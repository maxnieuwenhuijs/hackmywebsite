import { NextResponse } from "next/server";
import { DEV_ADMIN_COOKIE, devAdminEnabled } from "@/lib/dev-admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST() {
  // The dev admin does not exist on a real host, so neither does its sign-out.
  if (!devAdminEnabled()) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  const response = new NextResponse(null, { status: 303, headers: { location: "/" } });
  response.cookies.set(DEV_ADMIN_COOKIE, "", { path: "/", maxAge: 0 });
  return response;
}
