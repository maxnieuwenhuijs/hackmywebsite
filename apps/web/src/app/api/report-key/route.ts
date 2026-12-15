import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/authz";
import { isDemoEmail } from "@/lib/demo-account-core";
import { checkRateLimit, getRequestIp, rateLimitResponse } from "@/lib/rate-limit";
import { saveReportKey } from "@/lib/report-bundle";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/report-key
//   { publicKeySpki, encryptedPrivateKey, kdfSalt, kdfIters }                 first key
//   { publicKeySpki, encryptedPrivateKey, kdfSalt, kdfIters, replace: true }  replace the current key (D21)
//
// The browser made the key pair and locked the private half with the passphrase before
// calling this. The passphrase is not in the request and cannot be recovered from it.

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // The shared demo account changes nothing (requireWriter does the same for the forms of the portal).
  if (isDemoEmail(user.email)) return NextResponse.json({ error: "The demo account cannot change anything." }, { status: 403 });
  const limit = checkRateLimit({
    key: `report-key:${user.id}:${getRequestIp(request)}`,
    limit: 10,
    windowMs: 60 * 60 * 1000,
  });
  if (!limit.allowed) return rateLimitResponse(limit);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const result = await saveReportKey({ user: { id: user.id, email: user.email }, body });
  if (!result.ok) {
    return NextResponse.json(result.keyId ? { error: result.error, keyId: result.keyId } : { error: result.error }, { status: result.status });
  }
  return NextResponse.json({ keyId: result.keyId, replaced: result.replaced, sealedRuns: result.sealedRuns });
}
