import type { CapacityTotals, CapacityVerdict, HostMetrics, WorkerCapacity } from "@/lib/capacity";
import { GIB } from "@/lib/capacity";

// The capacity section of /admin/workers: what the pool can take right now.
//
// The numbers come from the host metrics a worker sends with every claim and heartbeat
// (worker/host-metrics.mjs, validated by src/lib/capacity.ts). The labels are English like
// the ops mail: the admin.workers message namespace has no keys for this new section yet, so
// the whole panel stays in this one file.

/** One worker as the panel shows it. */
export type CapacityRow = {
  id: string;
  name: string;
  status: string;
  lastSeenAt: Date | null;
  metrics: HostMetrics | null;
  metricsAt: Date | null;
  activeRuns: number;
  capacity: WorkerCapacity;
  /** The pool-level reading of this row: "worker down" wins over the host verdict. */
  verdict: CapacityVerdict;
};

const CHIP = "inline-flex items-center rounded-[2px] border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.06em]";

const TONE: Record<CapacityVerdict, string> = {
  healthy: "border-emerald-200 bg-emerald-50 text-emerald-700",
  "capacity short": "border-amber-200 bg-amber-50 text-amber-700",
  "worker down": "border-red-200 bg-red-50 text-red-700",
  "host pressure": "border-red-200 bg-red-50 text-red-700",
};

const LABEL = "text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500";
const CELL = "whitespace-nowrap border-b border-slate-100 px-3 py-2 text-slate-700";

function gib(bytes: number): string {
  return String(Math.round(bytes / GIB));
}

function ageMinutes(date: Date | null, now: Date): string {
  if (!date) return "never";
  const seconds = Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000));
  if (seconds < 90) return `${seconds}s ago`;
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 48 * 3600) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86400)}d ago`;
}

function Verdict({ verdict }: { verdict: CapacityVerdict }) {
  return <span className={`${CHIP} ${TONE[verdict]}`}>{verdict}</span>;
}

function Total({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-[2px] border border-slate-200 bg-slate-50 px-3 py-2">
      <p className={LABEL}>{label}</p>
      <p className={`mt-1 text-lg font-semibold tabular-nums ${tone ?? "text-slate-900"}`}>{value}</p>
    </div>
  );
}

export function CapacityPanel({ rows, totals, now }: { rows: CapacityRow[]; totals: CapacityTotals; now: Date }) {
  const tone = totals.verdict === "healthy" ? "text-emerald-700" : totals.verdict === "capacity short" ? "text-amber-700" : "text-red-700";
  return (
    <section className="mt-8 rounded-[2px] border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-5 py-4">
        <h2 className="text-sm font-semibold text-slate-900">Capacity</h2>
        <p className="mt-1 text-xs leading-5 text-slate-500">
          What the pool can start right now. A worker's slots are its declared run limit, capped by the host memory: floor((RAM available -{" "}
          reserve) / per-run memory). A host under pressure (load above 90 percent of its CPUs, or less than one run of free memory) takes no new run.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 border-b border-slate-200 p-5 sm:grid-cols-5">
        <Total label="Total slots" value={String(totals.slots)} />
        <Total label="Active runs" value={String(totals.active)} />
        <Total label="Queued runs" value={String(totals.queued)} />
        <Total label="Free slots" value={String(totals.free)} />
        <div className="rounded-[2px] border border-slate-200 bg-slate-50 px-3 py-2">
          <p className={LABEL}>Verdict</p>
          <p className={`mt-1 text-sm font-semibold uppercase tracking-[0.06em] ${tone}`}>{totals.verdict}</p>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="px-5 py-4 text-sm text-slate-500">No workers are registered, so the pool has no capacity.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200">
                <th className={`${LABEL} px-3 py-2`}>Worker</th>
                <th className={`${LABEL} px-3 py-2`}>Status</th>
                <th className={`${LABEL} px-3 py-2`}>Last heartbeat</th>
                <th className={`${LABEL} px-3 py-2`}>Active / limit</th>
                <th className={`${LABEL} px-3 py-2`}>Free slots</th>
                <th className={`${LABEL} px-3 py-2`}>CPUs</th>
                <th className={`${LABEL} px-3 py-2`}>Load1</th>
                <th className={`${LABEL} px-3 py-2`}>RAM available / total</th>
                <th className={`${LABEL} px-3 py-2`}>Verdict</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className={`${CELL} font-medium text-slate-900`}>{row.name}</td>
                  <td className={CELL}>{row.status.toLowerCase()}</td>
                  <td className={CELL} title={row.metricsAt ? `Host metrics from ${row.metricsAt.toISOString()}` : "No host metrics yet"}>
                    {ageMinutes(row.lastSeenAt, now)}
                  </td>
                  <td className={`${CELL} tabular-nums`}>
                    {row.activeRuns} / {row.capacity.limit}
                  </td>
                  <td className={`${CELL} tabular-nums`}>{row.capacity.freeSlots}</td>
                  <td className={`${CELL} tabular-nums`}>{row.metrics ? row.metrics.cpuCount : "no metrics"}</td>
                  <td className={`${CELL} tabular-nums`}>{row.metrics ? row.metrics.load1.toFixed(2) : "no metrics"}</td>
                  <td className={`${CELL} tabular-nums`}>
                    {row.metrics ? `${gib(row.metrics.memAvailableBytes)} / ${gib(row.metrics.memTotalBytes)} GiB` : "no metrics"}
                  </td>
                  <td className={CELL}>
                    <Verdict verdict={row.verdict} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="px-5 py-3 text-[11px] leading-5 text-slate-500">
        Slots count workers seen in the last 3 minutes. A worker with no host metrics keeps its declared limit; an older worker does not need to send them.
      </p>
    </section>
  );
}
