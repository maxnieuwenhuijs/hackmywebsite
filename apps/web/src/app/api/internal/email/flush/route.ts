import { secretsMatch, usableSecret } from "@/lib/email-core";
import { processEmailOutbox } from "@/lib/email-sender";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Send the queued mail that is due, right now. For an external cron and for tests.
// POST /api/internal/email/flush, header x-cron-secret.
// The full mail job (recovery, expiry, clean-up) is POST /api/internal/jobs/email.

export async function POST(request: Request) {
  const expected = process.env.CRON_SECRET;
  // A short or template secret is refused outright, and the comparison takes the same time for any guess.
  if (!usableSecret(expected) || !secretsMatch(request.headers.get("x-cron-secret"), expected)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await processEmailOutbox(50);
    return Response.json(result);
  } catch (error) {
    console.error("[email] flush failed:", error instanceof Error ? error.message : error);
    return Response.json({ error: "Flush failed" }, { status: 500 });
  }
}
