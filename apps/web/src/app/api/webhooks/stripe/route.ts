import { handleStripeWebhook } from "@/lib/stripe-payments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Stripe calls this for every payment event. The signature is checked on the exact
// bytes Stripe sent, so the body is read as text and never parsed before that.
export async function POST(request: Request) {
  const raw = await request.text();
  if (raw.length > 1_000_000) return Response.json({ error: "Payload too large" }, { status: 413 });
  const answer = await handleStripeWebhook(raw, request.headers.get("stripe-signature"));
  return Response.json(answer.body, { status: answer.status });
}
