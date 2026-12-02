import { isLocalDeployment } from "@/lib/dev-flags";
import { secretsMatch, testHarnessEnabled, usableSecret } from "@/lib/email-core";
import { queueEmail, type QueueEmailInput } from "@/lib/email-sender";
import { notify } from "@/lib/notifications";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Test harness for the mail contract. It lets tests/api/mail-*.test.mjs call queueEmail()
// and notify() with any input, the way the other areas call them from their own code.
//
// It exists only in the local test stack: a local deployment (dev-flags) that also sets
// HMW_TEST_STACK=1. Everywhere else, production included, this route answers 404 and
// nothing below runs. It still asks for the cron secret.

export async function POST(request: Request) {
  // The guard is a pure function with its own unit test (tests/unit/mail-core.test.mjs).
  if (!testHarnessEnabled(process.env, isLocalDeployment())) return new Response("Not found", { status: 404 });
  const expected = process.env.CRON_SECRET;
  if (!usableSecret(expected) || !secretsMatch(request.headers.get("x-cron-secret"), expected)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { op?: unknown; input?: Record<string, unknown> };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid body" }, { status: 400 });
  }
  const input = body.input && typeof body.input === "object" ? body.input : {};

  try {
    if (body.op === "queueEmail") {
      const expiresAt = typeof input.expiresAt === "string" ? new Date(input.expiresAt) : undefined;
      const result = await queueEmail({ ...(input as unknown as QueueEmailInput), expiresAt });
      return Response.json(result);
    }
    if (body.op === "notify") {
      const notification = await notify(input as unknown as Parameters<typeof notify>[0]);
      return Response.json({ id: notification.id, title: notification.title, href: notification.href });
    }
    return Response.json({ error: "Unknown op" }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Failed" }, { status: 500 });
  }
}
