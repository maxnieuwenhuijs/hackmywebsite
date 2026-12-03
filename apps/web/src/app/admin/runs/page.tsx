import Link from "next/link";
import type { Prisma, RunStatus } from "@prisma/client";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { formatEur } from "@/lib/pricing";
import { OPEN_STATUSES, parseStopReason } from "@/lib/assessments";
import { queueSnapshot, queueViewFrom } from "@/lib/queue";
import { StatusChip } from "@/app/(portal)/assessments/status-chip";
import { BTN_PRIMARY } from "@/lib/ui";

export const dynamic = "force-dynamic";

const STATUSES: RunStatus[] = ["QUEUED", "PENDING_VERIFICATION", "RUNNING", "REPORTING", "COMPLETE", "PARTIAL", "INCONCLUSIVE", "FAILED", "CANCELLED"];
const WINDOW_MS = 15 * 60_000;

function utc(date: Date | null): string {
  return date ? `${date.toISOString().slice(0, 16).replace("T", " ")} UTC` : "";
}

/** A moment typed by staff, read as UTC unless it says otherwise. */
function parseMoment(raw: string): Date | null {
  const value = raw.trim().replace(" ", "T");
  if (!value) return null;
  const date = new Date(/([zZ]|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export default async function AdminRunsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; ip?: string; at?: string; status?: string; review?: string }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const q = (params.q || "").trim().slice(0, 200);
  const ip = (params.ip || "").trim().slice(0, 64);
  const atRaw = (params.at || "").trim().slice(0, 40);
  const at = parseMoment(atRaw);
  const status = (params.status || "").trim().toUpperCase();
  // Deep tests whose report waits for its expert review (src/lib/deep-review.ts): the overview links here.
  const reviewWaiting = params.review === "waiting";

  const filters: Prisma.RunWhereInput[] = [];
  if (q) {
    filters.push({ OR: [{ id: q }, { host: { contains: q.toLowerCase() } }, { user: { email: { contains: q.toLowerCase() } } }] });
  }
  if (at) {
    const from = new Date(at.getTime() - WINDOW_MS);
    const until = new Date(at.getTime() + WINDOW_MS);
    const active: Prisma.RunWhereInput = { startedAt: { lte: until }, OR: [{ finishedAt: null }, { finishedAt: { gte: from } }] };
    if (ip) {
      // Which run was sending from this address at that moment: the question of every abuse notice.
      filters.push({
        OR: [
          { egressAssignments: { some: { ip, assignedAt: { lte: until }, OR: [{ releasedAt: null }, { releasedAt: { gte: from } }] } } },
          { egressIp: ip, ...active },
        ],
      });
    } else {
      filters.push(active);
    }
  } else if (ip) {
    filters.push({ OR: [{ egressIp: ip }, { egressAssignments: { some: { ip } } }] });
  }
  if (status === "OPEN") filters.push({ status: { in: [...OPEN_STATUSES] } });
  else if ((STATUSES as string[]).includes(status)) filters.push({ status: status as RunStatus });
  if (reviewWaiting) filters.push({ review: { status: "waiting" } });

  const searching = filters.length > 0;
  const [runs, snapshot] = await Promise.all([
    prisma.run.findMany({
      where: searching ? { AND: filters } : undefined,
      orderBy: { queuedAt: "desc" },
      take: 100,
      include: { user: { select: { email: true } }, worker: { select: { name: true } }, review: { select: { status: true } } },
    }),
    queueSnapshot(),
  ]);

  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Runs</p>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">Queue, workers and stops.</h1>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
        Every run with its customer, worker and source address. Open a run for its authorization record, the proof of
        ownership and the controls to stop or hold it. All times are UTC.
      </p>

      <form method="get" className="mt-6 grid gap-3 rounded-[2px] border border-slate-200 bg-white p-4 sm:grid-cols-2 xl:grid-cols-[1.4fr_1fr_1fr_0.8fr_auto]">
        <label className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
          Run id, host or customer
          <input name="q" defaultValue={q} placeholder="example.com" className="mt-1.5 w-full rounded-[2px] border border-slate-300 px-3 py-2 text-sm font-normal normal-case tracking-normal text-slate-900 outline-none focus:border-blue-700" />
        </label>
        <label className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
          Source IP
          <input name="ip" defaultValue={ip} placeholder="203.0.113.10" className="mt-1.5 w-full rounded-[2px] border border-slate-300 px-3 py-2 font-mono text-sm font-normal normal-case tracking-normal text-slate-900 outline-none focus:border-blue-700" />
        </label>
        <label className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
          Moment (UTC)
          <input name="at" defaultValue={atRaw} placeholder="2026-12-02 14:30" className="mt-1.5 w-full rounded-[2px] border border-slate-300 px-3 py-2 font-mono text-sm font-normal normal-case tracking-normal text-slate-900 outline-none focus:border-blue-700" />
        </label>
        <label className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
          Status
          <select name="status" defaultValue={status} className="mt-1.5 w-full rounded-[2px] border border-slate-300 bg-white px-3 py-2 text-sm font-normal normal-case tracking-normal text-slate-900 outline-none focus:border-blue-700">
            <option value="">Any</option>
            <option value="OPEN">Open</option>
            {STATUSES.map((item) => (
              <option key={item} value={item}>{item.replaceAll("_", " ").toLowerCase()}</option>
            ))}
          </select>
        </label>
        <div className="flex items-end gap-3">
          <button className={`${BTN_PRIMARY} px-4 py-2 text-sm`} type="submit">Search</button>
          {searching ? <Link className="pb-2 text-sm text-slate-500 hover:text-slate-900" href="/admin/runs">Clear</Link> : null}
        </div>
      </form>
      {atRaw && !at ? <p className="mt-2 text-xs text-slate-500">That moment could not be read. Use a form like 2026-12-02 14:30.</p> : null}
      {at ? (
        <p className="mt-2 text-xs text-slate-500">
          Runs that were being worked on within 15 minutes of {utc(at)}
          {ip ? `, from ${ip}` : ""}.
        </p>
      ) : null}
      {reviewWaiting ? (
        <p className="mt-2 text-xs text-slate-500" data-filter="review-waiting">
          Deep tests whose report waits for its expert review. Open one to review its findings and release the report.
        </p>
      ) : null}

      <div className="mt-6 overflow-x-auto rounded-[2px] border border-slate-200 bg-white">
        <table className="w-full min-w-[980px] text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
            <tr>
              <th className="px-4 py-3">Queued</th>
              <th className="px-4 py-3">Customer</th>
              <th className="px-4 py-3">Target</th>
              <th className="px-4 py-3">Depth</th>
              <th className="px-4 py-3">Budget</th>
              <th className="px-4 py-3">Used</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Worker and source</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {runs.length === 0 ? (
              <tr><td className="px-4 py-10 text-sm text-slate-500" colSpan={8}>{searching ? "No run matches this search." : "No runs yet."}</td></tr>
            ) : (
              runs.map((run) => {
                const view = run.status === "QUEUED" ? queueViewFrom(snapshot, run) : null;
                const stop = run.stopRequestedAt ? parseStopReason(run.stopReason) : null;
                return (
                  <tr key={run.id} className="align-top hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">{utc(run.queuedAt)}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">{run.user.email}</td>
                    <td className="px-4 py-3">
                      <Link className="font-medium text-slate-900 hover:text-blue-700" href={`/admin/runs/${run.id}`}>{run.host}</Link>
                      <p className="mt-1 font-mono text-[10px] text-slate-400">{run.id}</p>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">{run.tier}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">{run.retestOfRunId ? "free retest" : formatEur(run.customerBudgetCents)}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">{formatEur(run.chargedCents)}</td>
                    <td className="px-4 py-3">
                      <StatusChip status={run.status} />
                      <p className="mt-1.5 text-xs text-slate-500">
                        {[
                          view?.state === "in-line" && view.position !== null ? `position ${view.position} of ${view.total}` : null,
                          view?.state === "held" ? "on hold" : null,
                          stop && !run.finishedAt ? `stop ordered (${stop.kind})` : null,
                          stop && run.finishedAt ? `stopped (${stop.kind})` : null,
                          run.attempts > 1 ? `attempt ${run.attempts}` : null,
                          run.review?.status === "waiting" ? "expert review waiting" : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {run.worker?.name || "none"}
                      <p className="mt-1 font-mono text-[11px] text-slate-500">{run.egressIp || ""}</p>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-slate-500">Showing at most 100 runs, newest first. Narrow the search to find an older one.</p>
    </div>
  );
}
