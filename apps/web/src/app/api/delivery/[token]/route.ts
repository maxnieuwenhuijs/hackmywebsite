import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/authz";
import { checkRateLimit, getRequestIp, rateLimitResponse } from "@/lib/rate-limit";
import { hashDeliveryToken } from "@/lib/report-delivery";
import { unlockDelivery } from "@/lib/report-bundle";
import { requestMetaFrom } from "@/lib/request-meta";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/delivery/<token> with { code }.
//
// Link plus code returns the ciphertext and its envelope, nothing that can open it (D20).
// The passphrase-wrapped private key is added only when the caller is signed in as the
// owner of the run. Everybody else decrypts with a recovery kit file that stays in
// their browser. The passphrase never reaches this route.

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const limit = checkRateLimit({
    key: `delivery:${getRequestIp(request)}:${hashDeliveryToken(token).slice(0, 24)}`,
    limit: 8,
    windowMs: 10 * 60 * 1000,
  });
  if (!limit.allowed) return rateLimitResponse(limit);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const code = (body as { code?: unknown }).code;
  if (typeof code !== "string" || !code.trim()) {
    return NextResponse.json({ error: "Enter the delivery code", reason: "empty" }, { status: 400 });
  }

  const meta = requestMetaFrom(request);
  try {
    const viewer = await getSessionUser();
    // A code is 14 characters. Anything much longer is a wrong code; do not hash a novel.
    const result = await unlockDelivery({ token, code: code.slice(0, 64), viewerUserId: viewer?.id ?? null, ip: meta.ip, userAgent: meta.userAgent });
    if (!result.ok) return NextResponse.json({ error: result.error, reason: result.reason }, { status: result.status });
    return NextResponse.json(result.body, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[delivery] unlock failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "The report cannot be delivered right now. Nothing was used up. Try again in a moment." }, { status: 500 });
  }
}
