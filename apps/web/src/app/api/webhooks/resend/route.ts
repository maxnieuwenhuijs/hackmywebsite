import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { maskAddress, verifyWebhookSignature } from "@/lib/email-core";
import { recordDeliveryEvent, supportEmail, type DeliveryEvent } from "@/lib/email-sender";
import { notify } from "@/lib/notifications";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// What Resend tells us after a mail has left: POST /api/webhooks/resend.
//
// A bounce or a complaint puts the recipient on the suppression list, so we stop mailing an
// address that does not exist or does not want our mail, and the customer who caused the mail
// gets a notice in the portal. Other event types are acknowledged and ignored.
//
// The request must carry a valid Svix signature made with RESEND_WEBHOOK_SECRET.

const MAX_BODY_BYTES = 256 * 1024;

const EVENTS: Record<string, DeliveryEvent["type"]> = {
  "email.bounced": "bounced",
  "email.complained": "complained",
  "email.failed": "failed",
};

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

async function tellCustomer(input: { userId: string; address: string; type: DeliveryEvent["type"]; permanent: boolean }) {
  const account = await prisma.user.findUnique({ where: { id: input.userId }, select: { email: true } });
  const own = account?.email?.toLowerCase() === input.address.toLowerCase();
  const support = supportEmail();
  let title: string;
  let body: string;
  if (input.type === "complained") {
    title = own ? "Our mail to your address was reported as unwanted" : `${input.address} reported our mail as unwanted`;
    body = own
      ? `We stopped mailing ${input.address}: sign-in links, codes and notices no longer reach it. If that was a mistake, write to ${support}.`
      : "We will not mail that address again. Only use a mailbox you control to prove ownership of a domain.";
  } else if (input.type === "bounced" && input.permanent) {
    title = own ? "Mail to your address bounced" : `Mail to ${input.address} bounced`;
    body = own
      ? `Mail to ${input.address} came back as undeliverable, so we stopped mailing it. Sign-in links and codes cannot reach you there. Write to ${support} from a working address.`
      : "The mailbox does not accept our mail, so it gets no further mail from us. Choose another mailbox or another way to verify.";
  } else {
    title = `Mail to ${input.address} was not delivered`;
    body = "The receiving mail server did not take it this time. If it carried a code, ask for a new one.";
  }
  // In the portal only: mailing an address that just bounced makes no sense, and no code or token is involved.
  await notify({ userId: input.userId, kind: "email_delivery", title, body, href: own ? "/notifications" : "/domains" });
}

export async function POST(request: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return Response.json({ error: "Webhook is not configured" }, { status: 503 });

  const payload = await request.text();
  if (Buffer.byteLength(payload) > MAX_BODY_BYTES) return Response.json({ error: "Payload too large" }, { status: 413 });

  const header = (name: string) => request.headers.get(`svix-${name}`) ?? request.headers.get(`webhook-${name}`);
  const check = verifyWebhookSignature({ secret, id: header("id"), timestamp: header("timestamp"), signature: header("signature"), payload });
  if (!check.ok) return Response.json({ error: "Invalid signature" }, { status: 401 });

  let event: { type?: unknown; data?: Record<string, unknown> | null };
  try {
    event = JSON.parse(payload);
  } catch {
    return Response.json({ error: "Invalid body" }, { status: 400 });
  }
  const type = EVENTS[text(event?.type)];
  if (!type) return Response.json({ received: true, handled: false });

  const data = event.data && typeof event.data === "object" ? event.data : {};
  const bounce = (data.bounce && typeof data.bounce === "object" ? data.bounce : {}) as Record<string, unknown>;
  const failed = (data.failed && typeof data.failed === "object" ? data.failed : {}) as Record<string, unknown>;
  const permanent = type !== "bounced" || text(bounce.type).toLowerCase() !== "transient";
  const detail = text(bounce.message) || text(failed.reason) || text(bounce.subType) || null;

  try {
    const result = await recordDeliveryEvent({ type, providerId: text(data.email_id) || null, detail, permanent });
    if (!result.row) return Response.json({ received: true, handled: false, reason: "unknown mail" });

    if (result.changed) {
      await audit({
        actor: "system",
        action: type === "complained" ? "email.complaint" : type === "bounced" ? "email.bounce" : "email.failed",
        target: result.row.userId ? `user:${result.row.userId}` : null,
        userId: result.row.userId,
        meta: { outboxId: result.row.id, kind: result.row.kind, address: maskAddress(result.row.toAddress), suppressed: Boolean(result.suppressed) },
      });
      if (result.row.userId) {
        await tellCustomer({ userId: result.row.userId, address: result.row.toAddress, type, permanent });
      }
    }
    return Response.json({ received: true, handled: type, suppressed: Boolean(result.suppressed) });
  } catch (error) {
    // A 500 makes Resend deliver the event again later.
    console.error("[webhook] resend:", error instanceof Error ? error.message : error);
    return Response.json({ error: "Could not process the event" }, { status: 500 });
  }
}
