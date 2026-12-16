import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/authz";
import { checkRateLimit, getRequestIp, rateLimitResponse } from "@/lib/rate-limit";
import { reportContextSource } from "@/lib/report-bundle";
import { requestMetaFrom } from "@/lib/request-meta";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/assessments/report-context with { runId, keyId }.
//
// The signed-in owner of the run asks for the sealed report of an earlier test on the new-test form,
// so their browser can open it with the passphrase and take the context out of it. The passphrase
// is never sent; nothing is decrypted here. The response carries the ciphertext and the wrapped
// private key of the key id the customer typed (when the account has it), the same material the
// delivery page hands to the owner. Only a report of at most 90 days old is handed out; every
// request is audit-logged (report.context).
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const limit = checkRateLimit({
    key: `report-context:${user.id}:${getRequestIp(request)}`,
    limit: 20,
    windowMs: 10 * 60 * 1000,
  });
  if (!limit.allowed) return rateLimitResponse(limit);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  const input = body as { runId?: unknown; keyId?: unknown };
  const meta = requestMetaFrom(request);
  try {
    const result = await reportContextSource({
      user: { id: user.id, email: user.email ?? null },
      runId: String(input.runId ?? ""),
      keyId: String(input.keyId ?? ""),
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    if (!result.ok) return NextResponse.json({ error: result.error, reason: result.reason }, { status: result.status });
    return NextResponse.json(result.body, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[report-context] failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "The report cannot be read right now. Try again in a moment." }, { status: 500 });
  }
}
