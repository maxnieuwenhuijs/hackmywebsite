import Link from "next/link";
import { requireAdmin, staffCan } from "@/lib/authz";
import { STAFF_ROLE_LABELS } from "@/lib/staff-roles";
import { prisma } from "@/lib/db";
import { WORKER_LIVE_MS, egressTables, egressVerdict, isWorkerLive } from "@/lib/queue";
import { workerPepperConfigured } from "@/lib/worker-auth";
import { Icon } from "@/components/icon";
import { BTN_SECONDARY } from "@/lib/ui";
import { setWorkerStatusAction, updateWorkerEgressAction } from "./actions";
import { RegisterWorkerForm, RotateTokenForm } from "./worker-forms";

export const dynamic = "force-dynamic";

const INPUT = "mt-1.5 w-full rounded-[2px] border border-slate-300 px-3 py-2 font-mono text-sm font-normal normal-case tracking-normal text-slate-900 outline-none focus:border-blue-700";
const LABEL = "block text-xs font-semibold uppercase tracking-[0.06em] text-slate-500";

function utc(date: Date | null): string {
  return date ? `${date.toISOString().slice(0, 19).replace("T", " ")} UTC` : "never";
}

function ago(date: Date | null, now: Date): string {
  if (!date) return "never seen";
  const seconds = Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000));
  if (seconds < 90) return `seen ${seconds} s ago`;
  if (seconds < 90 * 60) return `seen ${Math.round(seconds / 60)} min ago`;
  if (seconds < 48 * 3600) return `seen ${Math.round(seconds / 3600)} h ago`;
  return `seen ${Math.round(seconds / 86400)} days ago`;
}

/** What the last action did, in one line. `name` is a registered worker, never free text from the URL. */
function outcome(code: string, name: string | null, count: number): string | null {
  const who = name ? `Worker ${name}` : "The worker";
  switch (code) {
    case "disabled":
      return `${who} is switched off: its requests are refused from now on. ${
        count === 0 ? "It held no runs." : count === 1 ? "The run it held was taken from it." : `The ${count} runs it held were taken from it.`
      }`;
    case "enabled":
      return `${who} is switched on again. It counts as live when it calls in.`;
    case "egress-saved":
      return `The source address of ${name ?? "the worker"} is saved.`;
    case "egress-ip":
      return "Nothing was saved: the source IP is not an IPv4 address.";
    case "egress-range":
      return "Nothing was saved: the range is not an IPv4 block like 203.0.113.0/28.";
    case "egress-outside":
      return "Nothing was saved: the source IP is not inside the range.";
    case "egress-taken":
      return "Nothing was saved: another worker already sends from that source IP. Every worker needs its own.";
    case "missing":
      return "Nothing was done: this worker does not exist any more.";
    default:
      return null;
  }
}

export default async function AdminWorkersPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; worker?: string; n?: string }>;
}) {
  const admin = await requireAdmin();
  // Every role reads the fleet. Switching a worker off or on needs Ops; registering, a new token
  // and the source address are settings for the Admin role (S3d).
  const can = staffCan(admin.role);
  const query = await searchParams;
  const now = new Date();
  const [workers, tables] = await Promise.all([
    prisma.worker.findMany({
      orderBy: { name: "asc" },
      include: {
        runs: {
          where: { status: { in: ["RUNNING", "REPORTING"] } },
          orderBy: { startedAt: "desc" },
          take: 5,
          select: { id: true, host: true, status: true, leaseExpiresAt: true, stopRequestedAt: true },
        },
      },
    }),
    egressTables(),
  ]);
  const live = workers.filter((worker) => isWorkerLive(worker, now)).length;
  const named = workers.find((worker) => worker.name === query.worker)?.name ?? null;
  const count = /^\d{1,4}$/.test(query.n ?? "") ? Number(query.n) : 0;
  const done = query.done ? outcome(query.done, named, count) : null;

  /** Why this worker would be refused a run right now, or null when nothing stands in the way. */
  function blocker(worker: { status: string; egressIp: string | null; egressRange: string | null }): string | null {
    if (worker.status === "DISABLED") return "Switched off: every request of this worker is refused.";
    const verdict = egressVerdict(worker, tables);
    if (verdict.ok) return null;
    if (verdict.detail === "no-address") return "No source IP set: this worker is given no runs.";
    if (verdict.detail === "address-quarantined") return `Its source IP is ${(verdict.status ?? "quarantined").toLowerCase()}: this worker is given no runs.`;
    if (verdict.detail === "no-pool") return "Its source IP is in no egress pool: this worker is given no runs.";
    return `Its egress pool is ${(verdict.status ?? "quarantined").toLowerCase()}: this worker is given no runs.`;
  }
  /** Live and able to take a run: what a customer's queue text counts as a scanner that is online. */
  const ready = workers.filter((worker) => isWorkerLive(worker, now) && blocker(worker) === null).length;

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Workers</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">Scanner fleet.</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
            Workers claim runs over the worker API. They get the target and the scope of a run, send notes and finding titles
            in readable form, upload the report as ciphertext only, and never receive customer sessions or payment data. A
            worker counts as live when it called in the last {WORKER_LIVE_MS / 60_000} minutes. Customers are told a scanner is
            online only when a live worker can also be handed a run.
          </p>
        </div>
        <span className="rounded-[2px] border border-slate-200 bg-white px-3 py-2 text-xs font-semibold uppercase tracking-[0.06em] text-slate-600">
          {live} live, {ready} ready for a run / {workers.length} registered
        </span>
      </div>

      {done ? (
        <div className="mt-6 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-700" role="status">
          <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500" />
          {done}
        </div>
      ) : null}

      {!workerPepperConfigured() ? (
        <div className="mt-6 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-700">
          <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" />
          WORKER_TOKEN_PEPPER is not set on this server. Every worker request is refused until it is.
        </div>
      ) : null}

      <div className="mt-8 space-y-4">
        {workers.length === 0 ? (
          <div className="rounded-[2px] border border-slate-200 bg-white px-6 py-14 text-center">
            <Icon name="precision_manufacturing" size={28} className="mx-auto text-slate-300" />
            <p className="mt-3 text-sm font-medium text-slate-900">No worker registered</p>
            <p className="mx-auto mt-1 max-w-md text-sm leading-6 text-slate-500">Register one below. You get its token once, to put on the worker.</p>
          </div>
        ) : (
          workers.map((worker) => {
            const isLive = isWorkerLive(worker, now);
            const disabled = worker.status === "DISABLED";
            const problem = blocker(worker);
            return (
              <section key={worker.id} className="rounded-[2px] border border-slate-200 bg-white">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-semibold text-slate-900">{worker.name}</h2>
                      <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2 py-1 text-xs font-semibold uppercase tracking-[0.06em] text-slate-700">
                        <span className={`h-1.5 w-1.5 rounded-full ${disabled ? "bg-red-500" : isLive ? "bg-emerald-500" : "bg-slate-400"}`} />
                        {disabled ? "disabled" : isLive ? "live" : "offline"}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500" title={utc(worker.lastSeenAt)}>
                      {worker.version || "version not reported"} · {ago(worker.lastSeenAt, now)}
                    </p>
                    {problem ? <p className="mt-1 text-xs text-slate-600">{problem}</p> : null}
                  </div>
                  <div className="flex flex-wrap items-start gap-2">
                    {can("worker.rotate_token") ? <RotateTokenForm workerId={worker.id} name={worker.name} /> : null}
                    {can("worker.status") ? (
                      <form action={setWorkerStatusAction}>
                        <input type="hidden" name="workerId" value={worker.id} />
                        <input type="hidden" name="status" value={disabled ? "enable" : "disable"} />
                        <button className={`${BTN_SECONDARY} px-3 py-2 text-xs`} type="submit" aria-label={`${disabled ? "Enable" : "Disable"} ${worker.name}`}>
                          {disabled ? "Enable" : "Disable"}
                        </button>
                      </form>
                    ) : null}
                  </div>
                </div>

                <div className="grid gap-6 p-5 lg:grid-cols-2">
                  {can("worker.egress.update") ? (
                    <form action={updateWorkerEgressAction} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                      <input type="hidden" name="workerId" value={worker.id} />
                      <label className={LABEL}>
                        Source IP
                        <input name="egressIp" defaultValue={worker.egressIp ?? ""} maxLength={64} className={INPUT} />
                      </label>
                      <label className={LABEL}>
                        Range
                        <input name="egressRange" defaultValue={worker.egressRange ?? ""} maxLength={64} className={INPUT} />
                      </label>
                      <button className={`${BTN_SECONDARY} px-3 py-2 text-xs`} type="submit">Save</button>
                    </form>
                  ) : (
                    <div>
                      <p className={LABEL}>Source address</p>
                      <p className="mt-2 font-mono text-xs text-slate-700">
                        {worker.egressIp ?? "no source IP"}
                        {worker.egressRange ? ` in ${worker.egressRange}` : ""}
                      </p>
                    </div>
                  )}

                  <div>
                    <p className={LABEL}>Runs it holds now</p>
                    {worker.runs.length === 0 ? (
                      <p className="mt-2 text-sm text-slate-500">None.</p>
                    ) : (
                      <div className="mt-2 space-y-1.5">
                        {worker.runs.map((run) => (
                          <p key={run.id} className="text-xs text-slate-600">
                            <Link className="font-medium text-slate-900 hover:text-blue-700" href={`/admin/runs/${run.id}`}>{run.host}</Link>{" "}
                            · {run.status.toLowerCase()}
                            {run.stopRequestedAt ? " · stop ordered" : ""} · lease until {utc(run.leaseExpiresAt)}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </section>
            );
          })
        )}
      </div>

      <section className="mt-8 rounded-[2px] border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-semibold text-slate-900">Register a worker</h2>
        <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">
          A worker needs a source IP of its own inside an active egress pool before it is given runs: scan traffic never leaves
          from an address that is not ours to publish, and every address answers for one worker. Switching a worker off refuses
          its requests at once and puts its runs back in the queue.
        </p>
        {can("worker.register") ? (
          <div className="mt-4">
            <RegisterWorkerForm />
          </div>
        ) : (
          <p className="mt-4 text-xs leading-5 text-slate-500" data-role-note>
            You are signed in with the {STAFF_ROLE_LABELS[admin.role]} role. Registering a worker, a new token and the source address are settings for the Admin role
            {can("worker.status") ? "; you can switch a worker off and on." : "."}
          </p>
        )}
      </section>
    </div>
  );
}
