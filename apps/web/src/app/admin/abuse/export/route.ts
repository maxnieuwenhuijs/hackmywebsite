import { LOG_FIELDS, logRow, parseUtcDay, ticketsCsv } from "@/lib/abuse";
import { publicBaseUrl } from "@/lib/abuse-contact";
import { audit } from "@/lib/audit";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { requestMetaFrom } from "@/lib/request-meta";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The abuse log for the provider (LeaseWeb Policies C 12.3: provide it on request).
// GET /admin/abuse/export?format=csv|json&from=YYYY-MM-DD&to=YYYY-MM-DD
// One row per ticket with the minimum log fields of docs/ABUSE-RESPONSE.md.
// A route handler never passes through the admin layout: the guard is the first line.

const MAX_ROWS = 5000;

export async function GET(request: Request) {
  const admin = await requireAdmin({ api: true });
  const url = new URL(request.url);
  const format = url.searchParams.get("format") === "json" ? "json" : "csv";
  const fromRaw = url.searchParams.get("from");
  const toRaw = url.searchParams.get("to");
  const from = fromRaw ? parseUtcDay(fromRaw) : null;
  const to = toRaw ? parseUtcDay(toRaw, true) : null;
  if ((fromRaw && !from) || (toRaw && !to) || (from && to && from > to)) {
    return new Response(null, { status: 303, headers: { location: "/admin/abuse?error=range" } });
  }

  const tickets = await prisma.abuseTicket.findMany({
    where: { ...(from || to ? { receivedAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}) },
    orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
    take: MAX_ROWS,
  });

  await audit({
    actor: admin.actor,
    action: "abuse.export",
    // The log as a whole. A single ticket is exported under abuse:<reference>.
    target: "abuse:log",
    meta: { format, from: fromRaw || null, to: toRaw || null, tickets: tickets.length },
    userId: admin.userId,
    ...requestMetaFrom(request),
  });

  const base = publicBaseUrl();
  const name = `abuse-log-${fromRaw || "start"}-to-${toRaw || new Date().toISOString().slice(0, 10)}`;
  const headers = {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-disposition": `attachment; filename="${name}.${format}"`,
  };

  if (format === "json") {
    const body = {
      exportedAt: new Date().toISOString(),
      exportedBy: admin.email,
      range: { from: fromRaw || null, to: toRaw || null },
      fields: LOG_FIELDS,
      truncated: tickets.length === MAX_ROWS,
      tickets: tickets.map((ticket) => ({ ...logRow(ticket, base), status: ticket.status, occurred_at: ticket.occurredAt?.toISOString() ?? "" })),
    };
    return new Response(JSON.stringify(body, null, 2), { headers: { ...headers, "content-type": "application/json; charset=utf-8" } });
  }
  return new Response(ticketsCsv(tickets, base), { headers: { ...headers, "content-type": "text/csv; charset=utf-8" } });
}
