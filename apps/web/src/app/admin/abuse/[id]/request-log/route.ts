import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { requestMetaFrom } from "@/lib/request-meta";
import { loadRequestLog, requestLogCsv, type StoredRequestLog } from "@/lib/request-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The request log of the run a ticket is about (scenario S2, D3), for the reply to the provider.
// GET /admin/abuse/<id>/request-log             the rows as CSV, one line per request
// GET /admin/abuse/<id>/request-log?format=json the summary and the rows
// The x-request-log header says what there is: "stored", "removed" (only the summary is left after
// 90 days, so the CSV is the header alone) or "none". The guard is the first line: staff only.

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin({ api: true });
  const { id } = await params;
  const ticket = await prisma.abuseTicket.findUnique({ where: { id }, select: { id: true, reference: true, runId: true } });
  if (!ticket) return Response.json({ error: "not found" }, { status: 404 });

  const format = new URL(request.url).searchParams.get("format") === "json" ? "json" : "csv";
  const log: StoredRequestLog = ticket.runId ? await loadRequestLog(ticket.runId) : { runId: "", summary: null, state: "none", rows: [] };
  await audit({
    actor: admin.actor,
    action: "abuse.ticket.export",
    target: `abuse:${ticket.reference}`,
    meta: { format: `request-log-${format}`, runId: ticket.runId, rows: log.rows.length, state: log.state },
    userId: admin.userId,
    ...requestMetaFrom(request),
  });

  const name = `request-log-${ticket.reference}${ticket.runId ? `-${ticket.runId}` : ""}`;
  const headers = {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-request-log": log.state,
    "content-disposition": `attachment; filename="${name}.${format}"`,
  };
  if (format === "json") {
    const body = {
      exportedAt: new Date().toISOString(),
      exportedBy: admin.email,
      reference: ticket.reference,
      runId: ticket.runId,
      state: log.state,
      summary: log.summary,
      rows: log.rows,
    };
    return new Response(JSON.stringify(body, null, 2), { headers: { ...headers, "content-type": "application/json; charset=utf-8" } });
  }
  return new Response(requestLogCsv(log.rows), { headers: { ...headers, "content-type": "text/csv; charset=utf-8" } });
}
