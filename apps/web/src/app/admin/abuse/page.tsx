import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { requireAdmin } from "@/lib/authz";
import { URGENT_HOURS, deadlineState } from "@/lib/abuse";
import { prisma } from "@/lib/db";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { Explainer } from "@/components/portal/explainer";
import { getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { codeLabel, codeMessages } from "@/components/admin/i18n";
import {
  CARD,
  EmptyState,
  FIELD_LABEL,
  FlashFromParams,
  HelpLine,
  INPUT,
  LEAD,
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

const ERROR_CODES = ["missing", "range"] as const;

function deadlineChip(
  t: Translate,
  tc: Translate,
  ticket: { deadlineAt: Date | null; status: string; resolvedAt: Date | null },
  now: Date,
): { tone: Tone; text: string } {
  const state = deadlineState(ticket.deadlineAt, now, ticket.status === "closed");
  if (state.tone === "done") return { tone: "neutral", text: ticket.resolvedAt ? t("deadline.closed", { when: utc(ticket.resolvedAt) }) : t("deadline.closedNoDate") };
  if (state.tone === "none") return { tone: "wait", text: t("deadline.none") };
  const time = duration(state.msLeft ?? 0, tc);
  if (state.tone === "overdue") return { tone: "bad", text: t("deadline.overdue", { time }) };
  if (state.tone === "urgent") return { tone: "wait", text: t("deadline.due", { time }) };
  return { tone: state.tone === "soon" ? "busy" : "neutral", text: t("deadline.due", { time }) };
}

export default async function AbuseDeskPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string; page?: string; ok?: string; error?: string }>;
}) {
  await requireAdmin();
  const t = await getT("admin.abuse");
  const tc = await getT("admin.common");
  const te = await getT("admin.enums");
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
      <PageHeader eyebrow={t("eyebrow")} title={t("title")}>
        <Link href="/admin/abuse/holds" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
          <Icon name="pause_circle" size={16} />
          {t("holds")}
        </Link>
        <Link href="/admin/abuse/new" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
          <Icon name="add" size={16} />
          {t("logNotice")}
        </Link>
      </PageHeader>

      <FlashFromParams params={params} ok={{}} error={codeMessages(t, "error", ERROR_CODES)} />

      {/* The main action of the desk: find a ticket. The explanation follows it. */}
      <form method="get" className={`mt-6 flex flex-wrap items-end gap-3 ${CARD} p-5`}>
        <label className="block min-w-0 flex-1">
          <span className={FIELD_LABEL}>{tc("search")}</span>
          <input name="q" type="search" defaultValue={q} placeholder={t("search.placeholder")} className={`${INPUT} mt-1.5`} />
        </label>
        <label className="block">
          <span className={FIELD_LABEL}>{t("search.show")}</span>
          <select name="status" defaultValue={view} className={`${INPUT} mt-1.5`}>
            <option value="open">{t("search.open")}</option>
            <option value="closed">{t("search.closed")}</option>
            <option value="all">{tc("all")}</option>
          </select>
        </label>
        <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
          {tc("search")}
        </button>
        {q || view !== "open" ? (
          <Link href="/admin/abuse" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
            {tc("clear")}
          </Link>
        ) : null}
      </form>

      <p className={LEAD}>{t("lead")}</p>
      <HelpLine icon="timer" className="mt-1">
        {t("deadlineNote")}
      </HelpLine>

      <Explainer
        title={t("explainer.title")}
        open={open === 0}
        items={[
          { icon: "edit_note", title: t("explainer.log.title"), text: t("explainer.log.text") },
          { icon: "travel_explore", title: t("explainer.find.title"), text: t("explainer.find.text") },
          { icon: "front_hand", title: t("explainer.contain.title"), text: t("explainer.contain.text") },
          { icon: "task_alt", title: t("explainer.close.title"), text: t("explainer.close.text") },
        ]}
        note={t("explainer.note")}
      />

      <section className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label={t("stats.open")} id="Open" value={open} note={t("stats.openNote")} href={hrefWith("/admin/abuse", { status: "open" })} icon="inbox" />
        <Stat label={t("stats.overdue")} id="Overdue" value={overdue} note={t("stats.overdueNote")} icon="timer_off" />
        <Stat label={t("stats.urgent", { hours: URGENT_HOURS })} id={`Due within ${URGENT_HOURS} hours`} value={urgent} note={t("stats.urgentNote")} icon="timer" />
        <Stat
          label={t("stats.holds")}
          id="Open holds"
          value={openHolds}
          note={openHolds ? t("stats.holdsNote") : t("stats.holdsNoneNote")}
          href="/admin/abuse/holds"
          icon="pause_circle"
        />
      </section>

      <div className={`mt-6 overflow-hidden ${CARD}`}>
        {tickets.length === 0 ? (
          <EmptyState
            icon="gpp_maybe"
            title={q ? t("empty.noMatch") : view === "closed" ? t("empty.noClosed") : t("empty.noOpen")}
            text={q ? t("empty.noMatchText") : t("empty.noOpenText")}
          >
            <Link href="/admin/abuse/new" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
              {t("logNotice")}
            </Link>
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-4 py-3">{t("table.ticket")}</th>
                  <th className="px-4 py-3">{t("table.received")}</th>
                  <th className="px-4 py-3">{t("table.sender")}</th>
                  <th className="px-4 py-3">{t("table.sourceTarget")}</th>
                  <th className="px-4 py-3">{t("table.run")}</th>
                  <th className="px-4 py-3">{t("table.deadline")}</th>
                  <th className="px-4 py-3">{t("table.status")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {tickets.map((ticket) => {
                  const chip = deadlineChip(t, tc, ticket, now);
                  return (
                    <tr key={ticket.id} className="align-top hover:bg-slate-50" data-ticket={ticket.reference} data-overdue={chip.tone === "bad" ? "true" : "false"}>
                      <td className="px-4 py-3">
                        <Link className="font-mono text-sm font-medium text-slate-900 hover:text-blue-700" href={`/admin/abuse/${ticket.id}`}>
                          {ticket.reference}
                        </Link>
                        <p className="mt-0.5 text-xs text-slate-500">{codeLabel(te, "abuseNature", ticket.nature)}</p>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">{utc(ticket.receivedAt, tc("notSet"))}</td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        <p className="break-all">{ticket.sender}</p>
                        {ticket.providerNoticeId ? <p className="mt-0.5 text-slate-500">{t("row.notice", { id: ticket.providerNoticeId })}</p> : null}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        <p className="font-mono">{ticket.sourceIp || t("row.noSourceIp")}</p>
                        <p className="mt-0.5 break-all text-slate-500">{ticket.target || t("row.noTarget")}</p>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        {ticket.runId ? <span className="font-mono">{ticket.runId}</span> : <span className="text-slate-400">{t("row.notLinked")}</span>}
                      </td>
                      <td className="px-4 py-3">
                        <StatusChip tone={chip.tone}>{chip.text}</StatusChip>
                        {ticket.deadlineAt && ticket.status !== "closed" ? <p className="mt-1 text-[11px] text-slate-500">{utc(ticket.deadlineAt)}</p> : null}
                      </td>
                      <td className="px-4 py-3">
                        <StatusChip tone={ticket.status === "closed" ? "neutral" : ticket.firstResponseAt ? "busy" : "wait"}>
                          {ticket.status === "closed"
                            ? codeLabel(t, "resolution", ticket.resolution || "closed")
                            : ticket.firstResponseAt
                              ? t("row.acknowledged")
                              : t("row.notAcknowledged")}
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

      <Pager page={page} pageSize={PAGE_SIZE} total={total} noun={t("pagerNoun")} hrefFor={(next) => hrefWith("/admin/abuse", { status: view, q, page: next })} />

      {complaints.length > 0 ? (
        <section className={`mt-8 overflow-hidden ${CARD}`} data-complaints={complaintTotal}>
          <div className="space-y-1 border-b border-slate-200 px-5 py-4">
            <h2 className="text-sm font-semibold text-slate-900">{t("complaints.heading")}</h2>
            <HelpLine icon="mark_email_unread">
              {t("complaints.count", { count: complaintTotal, days: COMPLAINT_DAYS })}
              {complaintTotal > complaints.length ? ` ${t("complaints.newest", { shown: complaints.length })}` : ""}
            </HelpLine>
            <HelpLine icon="info">{t("complaints.signal")}</HelpLine>
            <HelpLine icon="manage_search">{t("complaints.look")}</HelpLine>
          </div>
          <ul className="divide-y divide-slate-100">
            {complaints.map((entry) => {
              const facts = complaintFacts(entry.meta);
              return (
                <li key={entry.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm" data-complaint={entry.id}>
                  <div className="min-w-0">
                    <p className="break-all text-slate-900">
                      {facts.address || t("complaints.addressNotRecorded")}
                      <span className="text-slate-500">{facts.kind ? t("complaints.kind", { kind: humanize(facts.kind).toLowerCase() }) : ""}</span>
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {utc(entry.createdAt)}. {facts.suppressed ? t("complaints.suppressed") : t("complaints.notSuppressed")}
                    </p>
                  </div>
                  {entry.userId ? (
                    <Link className={`${LINK} text-xs`} href={`/admin/customers/${entry.userId}`}>
                      {entry.user?.email || t("complaints.account")}
                    </Link>
                  ) : (
                    <span className="text-xs text-slate-400">{t("complaints.noAccount")}</span>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="border-t border-slate-100 px-5 py-3 text-xs">
            <Link className={LINK} href="/admin/audit?action=email.complaint">
              {t("complaints.all")}
            </Link>
          </p>
        </section>
      ) : null}

      <section className={`mt-8 ${CARD} p-5`}>
        <h2 className="text-sm font-semibold text-slate-900">{t("export.heading")}</h2>
        <div className="mt-1 max-w-2xl space-y-1">
          <HelpLine icon="info">{t("export.ask")}</HelpLine>
          <HelpLine icon="table_rows">{t("export.format")}</HelpLine>
          <HelpLine icon="policy">{t("export.audit")}</HelpLine>
        </div>
        <form method="get" action="/admin/abuse/export" className="mt-4 flex flex-wrap items-end gap-3">
          <label className="block">
            <span className={FIELD_LABEL}>{t("export.from")}</span>
            <input name="from" type="date" defaultValue={yearAgo} className={`${INPUT} mt-1.5`} />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>{t("export.to")}</span>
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
