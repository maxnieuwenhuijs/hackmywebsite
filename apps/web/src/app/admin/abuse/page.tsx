import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { requireAdmin } from "@/lib/authz";
import { NATURE_LABELS, URGENT_HOURS, deadlineState, type AbuseNature } from "@/lib/abuse";
import { prisma } from "@/lib/db";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { Explainer } from "@/components/portal/explainer";
import {
  CARD,
  EmptyState,
  FIELD_LABEL,
  FlashFromParams,
  INPUT,
  LINK,
  PageHeader,
  Pager,
  Stat,
  StatusChip,
  TABLE_HEAD,
  type Tone,
  duration,
  hrefWith,
  humanize,
  pageFrom,
  utc,
} from "@/components/admin/ui";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const COMPLAINT_DAYS = 30;
const COMPLAINTS_SHOWN = 8;
const VIEWS = ["open", "closed", "all"] as const;
type View = (typeof VIEWS)[number];

/** The two facts of a spam complaint the mail webhook wrote down: which mail, and to whom (masked). */
function complaintFacts(meta: unknown): { kind: string; address: string; suppressed: boolean } {
  const facts = meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>) : {};
  return {
    kind: typeof facts.kind === "string" && facts.kind ? facts.kind : "",
    address: typeof facts.address === "string" && facts.address ? facts.address : "",
    suppressed: facts.suppressed === true,
  };
}

const ERROR: Record<string, string> = {
  missing: "That ticket does not exist.",
  range: "Choose a valid date range for the export.",
};

function deadlineChip(ticket: { deadlineAt: Date | null; status: string; resolvedAt: Date | null }, now: Date): { tone: Tone; text: string } {
  const state = deadlineState(ticket.deadlineAt, now, ticket.status === "closed");
  if (state.tone === "done") return { tone: "neutral", text: `Closed ${utc(ticket.resolvedAt, "")}`.trim() };
  if (state.tone === "none") return { tone: "wait", text: "No deadline stated" };
  if (state.tone === "overdue") return { tone: "bad", text: `Overdue by ${duration(state.msLeft ?? 0)}` };
  if (state.tone === "urgent") return { tone: "wait", text: `Due in ${duration(state.msLeft ?? 0)}` };
  return { tone: state.tone === "soon" ? "busy" : "neutral", text: `Due in ${duration(state.msLeft ?? 0)}` };
}

export default async function AbuseDeskPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string; page?: string; ok?: string; error?: string }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const view: View = (VIEWS as readonly string[]).includes(params.status || "") ? (params.status as View) : "open";
  const q = (params.q || "").trim().slice(0, 190);
  const page = pageFrom(params.page);
  const now = new Date();

  const where: Prisma.AbuseTicketWhereInput = {
    ...(view === "open" ? { status: { not: "closed" } } : view === "closed" ? { status: "closed" } : {}),
    ...(q
      ? {
          OR: [
            { reference: { contains: q.toUpperCase() } },
            { sender: { contains: q } },
            { sourceIp: { contains: q } },
            { target: { contains: q.toLowerCase() } },
            { providerNoticeId: { contains: q } },
            { runId: q },
          ],
        }
      : {}),
  };

  const complaintsSince = new Date(now.getTime() - COMPLAINT_DAYS * 24 * 60 * 60 * 1000);
  const complaintWhere: Prisma.AuditLogWhereInput = { actor: "system", action: "email.complaint", createdAt: { gte: complaintsSince } };

  const [total, tickets, open, overdue, urgent, openHolds, complaintTotal, complaints] = await Promise.all([
    prisma.abuseTicket.count({ where }),
    prisma.abuseTicket.findMany({
      where,
      // Open work is sorted by deadline: what is due first comes first. An unknown deadline sorts on top.
      orderBy: view === "closed" ? [{ resolvedAt: "desc" }, { id: "desc" }] : [{ deadlineAt: "asc" }, { receivedAt: "asc" }, { id: "asc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true,
        reference: true,
        status: true,
        receivedAt: true,
        sender: true,
        providerNoticeId: true,
        deadlineAt: true,
        sourceIp: true,
        target: true,
        runId: true,
        nature: true,
        firstResponseAt: true,
        resolvedAt: true,
        resolution: true,
      },
    }),
    prisma.abuseTicket.count({ where: { status: { not: "closed" } } }),
    prisma.abuseTicket.count({ where: { status: { not: "closed" }, deadlineAt: { lt: now } } }),
    prisma.abuseTicket.count({
      where: { status: { not: "closed" }, deadlineAt: { gte: now, lte: new Date(now.getTime() + URGENT_HOURS * 60 * 60 * 1000) } },
    }),
    prisma.abuseFlag.count({ where: { status: "open" } }),
    // A recipient marked one of our mails as spam (written by the mail provider's webhook).
    prisma.auditLog.count({ where: complaintWhere }),
    prisma.auditLog.findMany({
      where: complaintWhere,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: COMPLAINTS_SHOWN,
      select: { id: true, createdAt: true, userId: true, meta: true, user: { select: { email: true } } },
    }),
  ]);

  const today = now.toISOString().slice(0, 10);
  const yearAgo = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  return (
    <div>
      <PageHeader
        eyebrow="Abuse desk"
        title="Notices, by deadline."
        lead="Every abuse notice about our scan traffic gets a ticket: who reported what, the run behind it, the authorization record, what we did and when. The provider's deadline is usually 24 hours and sometimes shorter."
      >
        <Link href="/admin/abuse/holds" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
          <Icon name="pause_circle" size={16} />
          Holds
        </Link>
        <Link href="/admin/abuse/new" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
          <Icon name="add" size={16} />
          Log a notice
        </Link>
      </PageHeader>

      <Explainer
        title="How a notice is handled"
        open={open === 0}
        items={[
          { icon: "edit_note", title: "Log and acknowledge", text: "Log the notice with its deadline. Tell the sender within one hour that we are on it." },
          { icon: "travel_explore", title: "Find the run", text: "Source IP plus time, the target host or a run id leads to the run and to the customer's authorization." },
          { icon: "front_hand", title: "Contain", text: "Stop the run, place a hold or quarantine the address when the notice asks for it, or when authorization is missing." },
          { icon: "task_alt", title: "Answer and close", text: "Reply with the facts and the record within four hours. Close when the sender confirms." },
        ]}
        note="A ticket is kept for two years after it is closed and can be exported for the provider at any time."
      />

      <FlashFromParams params={params} ok={{}} error={ERROR} />

      <section className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Open" value={open} note="Tickets that are not closed" href={hrefWith("/admin/abuse", { status: "open" })} icon="inbox" />
        <Stat label="Overdue" value={overdue} note="Past the deadline in the notice" icon="timer_off" />
        <Stat label={`Due within ${URGENT_HOURS} hours`} value={urgent} note="Answer these first" icon="timer" />
        <Stat label="Open holds" value={openHolds} note={openHolds ? "Runs under them wait for a decision" : "No run is kept waiting"} href="/admin/abuse/holds" icon="pause_circle" />
      </section>

      <form method="get" className={`mt-6 flex flex-wrap items-end gap-3 ${CARD} p-5`}>
        <label className="block min-w-0 flex-1">
          <span className={FIELD_LABEL}>Search</span>
          <input name="q" type="search" defaultValue={q} placeholder="Reference, sender, source IP, target or notice id" className={`${INPUT} mt-1.5`} />
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>Show</span>
          <select name="status" defaultValue={view} className={`${INPUT} mt-1.5`}>
            <option value="open">Open</option>
            <option value="closed">Closed</option>
            <option value="all">All</option>
          </select>
        </label>
        <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
          Search
        </button>
        {q || view !== "open" ? (
          <Link href="/admin/abuse" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
            Clear
          </Link>
        ) : null}
      </form>

      <div className={`mt-6 overflow-hidden ${CARD}`}>
        {tickets.length === 0 ? (
          <EmptyState
            icon="gpp_maybe"
            title={q ? "No ticket matches" : view === "closed" ? "No closed ticket yet" : "No open notice"}
            text={q ? "Try the bare IP address, the host name or the reference." : "When a notice arrives, log it here first. The clock starts at receipt, not at logging."}
          >
            <Link href="/admin/abuse/new" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
              Log a notice
            </Link>
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-4 py-3">Ticket</th>
                  <th className="px-4 py-3">Received</th>
                  <th className="px-4 py-3">Sender</th>
                  <th className="px-4 py-3">Source and target</th>
                  <th className="px-4 py-3">Run</th>
                  <th className="px-4 py-3">Deadline</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {tickets.map((ticket) => {
                  const chip = deadlineChip(ticket, now);
                  return (
                    <tr key={ticket.id} className="align-top hover:bg-slate-50" data-ticket={ticket.reference} data-overdue={chip.tone === "bad" ? "true" : "false"}>
                      <td className="px-4 py-3">
                        <Link className="font-mono text-sm font-medium text-slate-900 hover:text-blue-700" href={`/admin/abuse/${ticket.id}`}>
                          {ticket.reference}
                        </Link>
                        <p className="mt-0.5 text-xs text-slate-500">{NATURE_LABELS[ticket.nature as AbuseNature] || humanize(ticket.nature)}</p>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">{utc(ticket.receivedAt)}</td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        <p className="break-all">{ticket.sender}</p>
                        {ticket.providerNoticeId ? <p className="mt-0.5 text-slate-500">Notice {ticket.providerNoticeId}</p> : null}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        <p className="font-mono">{ticket.sourceIp || "no source IP"}</p>
                        <p className="mt-0.5 break-all text-slate-500">{ticket.target || "no target"}</p>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">{ticket.runId ? <span className="font-mono">{ticket.runId}</span> : <span className="text-slate-400">not linked</span>}</td>
                      <td className="px-4 py-3">
                        <StatusChip tone={chip.tone}>{chip.text}</StatusChip>
                        {ticket.deadlineAt && ticket.status !== "closed" ? <p className="mt-1 text-[11px] text-slate-500">{utc(ticket.deadlineAt)}</p> : null}
                      </td>
                      <td className="px-4 py-3">
                        <StatusChip tone={ticket.status === "closed" ? "neutral" : ticket.firstResponseAt ? "busy" : "wait"}>
                          {ticket.status === "closed" ? humanize(ticket.resolution || "closed") : ticket.firstResponseAt ? "Acknowledged" : "Not acknowledged"}
                        </StatusChip>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Pager page={page} pageSize={PAGE_SIZE} total={total} noun="tickets" hrefFor={(next) => hrefWith("/admin/abuse", { status: view, q, page: next })} />

      {complaints.length > 0 ? (
        <section className={`mt-8 overflow-hidden ${CARD}`} data-complaints={complaintTotal}>
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="text-sm font-semibold text-slate-900">Mail reported as spam</h2>
            <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-500">
              {complaintTotal === 1 ? "One recipient" : `${complaintTotal} recipients`} marked a mail of ours as spam in the last {COMPLAINT_DAYS} days
              {complaintTotal > complaints.length ? `. The ${complaints.length} newest are shown` : ""}. This is a signal, not an abuse notice: nothing is held or stopped because of
              it. Look at the account when its mails go to people who did not ask for them, for example verification codes sent to a domain it does not own.
            </p>
          </div>
          <ul className="divide-y divide-slate-100">
            {complaints.map((entry) => {
              const facts = complaintFacts(entry.meta);
              return (
                <li key={entry.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm" data-complaint={entry.id}>
                  <div className="min-w-0">
                    <p className="break-all text-slate-900">
                      {facts.address || "address not recorded"}
                      <span className="text-slate-500">{facts.kind ? `, ${humanize(facts.kind).toLowerCase()} mail` : ""}</span>
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {utc(entry.createdAt)}. {facts.suppressed ? "We no longer mail this address." : "The address was not blocked."}
                    </p>
                  </div>
                  {entry.userId ? (
                    <Link className={`${LINK} text-xs`} href={`/admin/customers/${entry.userId}`}>
                      {entry.user?.email || "Account"}
                    </Link>
                  ) : (
                    <span className="text-xs text-slate-400">no account</span>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="border-t border-slate-100 px-5 py-3 text-xs">
            <Link className={LINK} href="/admin/audit?action=email.complaint">
              All of them in the audit log
            </Link>
          </p>
        </section>
      ) : null}

      <section className={`mt-8 ${CARD} p-5`}>
        <h2 className="text-sm font-semibold text-slate-900">Export the log</h2>
        <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">
          The provider may ask for the abuse log at any time. The export holds one line per ticket with the fields the provider requires. Cells that a
          spreadsheet could run as a formula are neutralised. Every export is written to the audit log.
        </p>
        <form method="get" action="/admin/abuse/export" className="mt-4 flex flex-wrap items-end gap-3">
          <label className="block">
            <span className={FIELD_LABEL}>Received from (UTC)</span>
            <input name="from" type="date" defaultValue={yearAgo} className={`${INPUT} mt-1.5`} />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>Received to (UTC)</span>
            <input name="to" type="date" defaultValue={today} className={`${INPUT} mt-1.5`} />
          </label>
          <button type="submit" name="format" value="csv" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
            <Icon name="download" size={16} />
            CSV
          </button>
          <button type="submit" name="format" value="json" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
            <Icon name="download" size={16} />
            JSON
          </button>
        </form>
      </section>
    </div>
  );
}
