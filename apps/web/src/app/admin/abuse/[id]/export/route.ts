import { logRow, readSnapshot, retainUntil } from "@/lib/abuse";
import { publicBaseUrl } from "@/lib/abuse-contact";
import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { requestMetaFrom } from "@/lib/request-meta";
import { loadRequestLogSummary } from "@/lib/request-log";
import { ticketTimeline } from "../../data";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// One ticket as a single JSON document: the log fields, the notice in full, the frozen
// authorization record and the timeline. This is what goes to the provider "on first
// demand". GET /admin/abuse/<id>/export. The guard is the first line.

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin({ api: true });
  const { id } = await params;
  const ticket = await prisma.abuseTicket.findUnique({ where: { id } });
  if (!ticket) return Response.json({ error: "not found" }, { status: 404 });

  const timeline = await ticketTimeline(ticket.reference);
  // The summary of the linked run's request log (S2). The rows have their own export (./request-log).
  const requestLog = ticket.runId ? await loadRequestLogSummary(ticket.runId) : null;
  await audit({
    actor: admin.actor,
    action: "abuse.ticket.export",
    target: `abuse:${ticket.reference}`,
    meta: { format: "json" },
    userId: admin.userId,
    ...requestMetaFrom(request),
  });

  const body = {
    exportedAt: new Date().toISOString(),
    exportedBy: admin.email,
    reference: ticket.reference,
    status: ticket.status,
    log: logRow(ticket, publicBaseUrl()),
    occurredAt: ticket.occurredAt?.toISOString() ?? null,
    senderDomain: ticket.senderDomain,
    rawMessage: ticket.rawMessage,
    authorizationRecord: readSnapshot(ticket.authorization),
    requestLog,
    retainUntil: retainUntil(ticket.resolvedAt)?.toISOString() ?? null,
    timeline: timeline.map((entry) => ({ at: entry.createdAt.toISOString(), actor: entry.actor, action: entry.action, details: entry.meta })),
  };
  return new Response(JSON.stringify(body, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-disposition": `attachment; filename="abuse-ticket-${ticket.reference}.json"`,
    },
  });
}
