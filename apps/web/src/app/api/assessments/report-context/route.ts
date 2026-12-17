import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/authz";
import { isDemoEmail } from "@/lib/demo-account-core";
import { checkRateLimit, getRequestIp, rateLimitResponse } from "@/lib/rate-limit";
import { reportContextSource } from "@/lib/report-bundle";
import { requestMetaFrom } from "@/lib/request-meta";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/assessments/report-context with { domainId, code }.
//
// The signed-in owner asks for the sealed report of an earlier test on the new-test form, so their
// browser can open it with their passphrase and take the context out of it. The code is the pickup
// code from the email about that report; it is checked against the delivery codes of the reports of
// that domain that are still there (90 days) and does not count as a download. The passphrase is
// never sent; nothing is decrypted here. The response carries the ciphertext and the wrapped private
// key of the key the report was sealed to. Every request is audit-logged (report.context).
export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // The shared demo account starts no test (requireWriter refuses the form this is part of) and has no
  // pickup code, so it takes no report out here and leaves no line in the audit log either.
  if (isDemoEmail(user.email)) return NextResponse.json({ error: "The demo account cannot change anything." }, { status: 403 });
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
  const input = body as { domainId?: unknown; code?: unknown };
  const meta = requestMetaFrom(request);
  try {
    const result = await reportContextSource({
      user: { id: user.id, email: user.email ?? null },
      domainId: String(input.domainId ?? ""),
      code: String(input.code ?? ""),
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
