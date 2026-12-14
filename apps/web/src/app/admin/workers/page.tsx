import Link from "next/link";
import { requireAdmin, staffCan } from "@/lib/authz";
import { STAFF_ROLE_LABELS } from "@/lib/staff-roles";
import { prisma } from "@/lib/db";
import { capacityConfig, capacityTotals, sanitizeWorkerMetrics, workerCapacity, workerSilent } from "@/lib/capacity";
import { WORKER_LIVE_MS, egressTables, egressVerdict, isWorkerLive } from "@/lib/queue";
import { workerPepperConfigured } from "@/lib/worker-auth";
import { Icon } from "@/components/icon";
import { codeLabel } from "@/components/admin/i18n";
import { CARD, EmptyState, HelpLine, LEAD, MoreInfo, Notice, PageHeader } from "@/components/admin/ui";
import { getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { setWorkerStatusAction, updateWorkerEgressAction } from "./actions";
import { CapacityPanel } from "./capacity-panel";
import { RegisterWorkerForm, RotateTokenForm } from "./worker-forms";

export const dynamic = "force-dynamic";

const INPUT = "mt-1.5 w-full rounded-[2px] border border-slate-300 px-3 py-2 font-mono text-sm font-normal normal-case tracking-normal text-slate-900 outline-none focus:border-blue-700";
const LABEL = "block text-xs font-semibold uppercase tracking-[0.06em] text-slate-500";

/** Worker times to the second, as this page has always shown them: 2026-12-09 14:03:27 UTC. */
function utcSeconds(date: Date | null, fallback: string): string {
  return date ? `${date.toISOString().slice(0, 19).replace("T", " ")} UTC` : fallback;
}

function ago(t: Translate, date: Date | null, now: Date): string {
  if (!date) return t("seen.never");
  const seconds = Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000));
  if (seconds < 90) return t("seen.seconds", { n: seconds });
  if (seconds < 90 * 60) return t("seen.minutes", { n: Math.round(seconds / 60) });
  if (seconds < 48 * 3600) return t("seen.hours", { n: Math.round(seconds / 3600) });
  return t("seen.days", { n: Math.round(seconds / 86400) });
}

// What the last action did (?done=). The first three report a change, the others that nothing changed.
const DONE_OK = ["disabled", "enabled", "egress-saved"] as const;
const DONE_REFUSED = ["egress-ip", "egress-range", "egress-outside", "egress-taken", "missing"] as const;

/** What the last action did, in one line. `name` is a registered worker, never free text from the URL. */
function outcome(t: Translate, code: string, name: string | null, count: number): { kind: "ok" | "error"; text: string } | null {
  const values = { hasName: name ? "yes" : "no", name: name ?? "", count };
  switch (code) {
    case "disabled":
      return { kind: "ok", text: t("done.disabled", values) };
    case "enabled":
      return { kind: "ok", text: t("done.enabled", values) };
    case "egress-saved":
      return { kind: "ok", text: t("done.egress-saved", values) };
    case "egress-ip":
      return { kind: "error", text: t("done.egress-ip") };
    case "egress-range":
      return { kind: "error", text: t("done.egress-range") };
    case "egress-outside":
      return { kind: "error", text: t("done.egress-outside") };
    case "egress-taken":
      return { kind: "error", text: t("done.egress-taken") };
    case "missing":
      return { kind: "error", text: t("done.missing") };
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
  const t = await getT("admin.workers");
  const tc = await getT("admin.common");
  const te = await getT("admin.enums");
  // Every role reads the fleet. Switching a worker off or on needs Ops; registering, a new token
  // and the source address are settings for the Admin role (S3d).
  const can = staffCan(admin.role);
  const query = await searchParams;
  const now = new Date();
  const [workers, tables, working, queuedRuns] = await Promise.all([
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
    prisma.run.groupBy({ by: ["workerId"], where: { status: { in: ["RUNNING", "REPORTING"] } }, _count: { _all: true } }),
    prisma.run.count({ where: { status: "QUEUED" } }),
  ]);
  const live = workers.filter((worker) => isWorkerLive(worker, now)).length;
  const named = workers.find((worker) => worker.name === query.worker)?.name ?? null;
  const count = /^\d{1,4}$/.test(query.n ?? "") ? Number(query.n) : 0;
  const knownCode = [...DONE_OK, ...DONE_REFUSED].find((code) => code === query.done);
  const done = knownCode ? outcome(t, knownCode, named, count) : null;

  /** Why this worker would be refused a run right now, or null when nothing stands in the way. */
  function blocker(worker: { status: string; egressIp: string | null; egressRange: string | null }): string | null {
    if (worker.status === "DISABLED") return t("blocker.disabled");
    const verdict = egressVerdict(worker, tables);
    if (verdict.ok) return null;
    const status = codeLabel(te, "egressStatus", verdict.status ?? "QUARANTINED").toLowerCase();
    if (verdict.detail === "no-address") return t("blocker.noAddress");
    if (verdict.detail === "address-quarantined") return t("blocker.address", { status });
    if (verdict.detail === "no-pool") return t("blocker.noPool");
    return t("blocker.pool", { status });
  }
  /** Live and able to take a run: what a customer's queue text counts as a scanner that is online. */
  const ready = workers.filter((worker) => isWorkerLive(worker, now) && blocker(worker) === null).length;

  // Capacity: the host numbers each worker sent (validated again on read, an old worker has
  // none) against the worker's declared run limit, summed over the pool and compared with the queue.
  const capacityConfigForPage = capacityConfig();
  const activeByWorker = new Map<string, number>();
  for (const row of working) {
    if (row.workerId) activeByWorker.set(row.workerId, row._count._all);
  }
  const metricsByWorker = new Map(workers.map((worker) => [worker.id, sanitizeWorkerMetrics(worker.hostMetrics)]));
  const capacityWorkers = workers.map((worker) => ({
    id: worker.id,
    name: worker.name,
    status: worker.status,
    lastSeenAt: worker.lastSeenAt,
    capabilities: worker.capabilities,
    activeRuns: activeByWorker.get(worker.id) ?? 0,
  }));
  const totals = capacityTotals(capacityWorkers, metricsByWorker, queuedRuns, { now, config: capacityConfigForPage });
  const capacityRows = workers.map((worker, index) => {
    const source = capacityWorkers[index];
    const metrics = metricsByWorker.get(worker.id) ?? null;
    const capacity = workerCapacity(source, metrics, capacityConfigForPage);
    return {
      id: worker.id,
      name: worker.name,
      status: worker.status,
      lastSeenAt: worker.lastSeenAt,
      metrics,
      metricsAt: worker.hostMetricsAt,
      activeRuns: source.activeRuns,
      capacity,
      // A silent worker is down even while its old numbers still sit on the row.
      verdict: workerSilent(source, now) ? ("worker down" as const) : capacity.verdict,
    };
  });

  return (
    <div>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")}>
        <span className="rounded-[2px] border border-slate-200 bg-white px-3 py-2 text-xs font-semibold uppercase tracking-[0.06em] text-slate-600">
          {t("count", { live, ready, registered: workers.length })}
        </span>
        {can("worker.register") ? (
          <a href="#register" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
            <Icon name="add" size={16} />
            {t("registerLink")}
          </a>
        ) : null}
      </PageHeader>

      {done ? <Notice kind={done.kind}>{done.text}</Notice> : null}

      {!workerPepperConfigured() ? (
        <div className={`mt-6 flex items-start gap-3 ${CARD} px-4 py-3 text-sm leading-6 text-slate-700`}>
          <Icon name="warning" size={18} className="mt-0.5 shrink-0 text-red-600" />
          <p>{t("pepperMissing")}</p>
        </div>
      ) : null}

      <p className={LEAD}>
        {t("lead")}
        <br />
        {t("live", { minutes: WORKER_LIVE_MS / 60_000 })}
      </p>
      <MoreInfo className="mt-2">
        <p>{t("more.target")}</p>
        <p>{t("more.data")}</p>
        <p>{t("more.online")}</p>
      </MoreInfo>

      <CapacityPanel rows={capacityRows} totals={totals} now={now} />

      <div className="mt-8 space-y-4">
        {workers.length === 0 ? (
          <div className={CARD}>
            <EmptyState icon="precision_manufacturing" title={t("empty.title")} text={t("empty.text")} />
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
                        {disabled ? t("chip.disabled") : isLive ? t("chip.live") : t("chip.offline")}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500" title={utcSeconds(worker.lastSeenAt, t("seen.never"))}>
                      {worker.version || t("versionUnknown")} · {ago(t, worker.lastSeenAt, now)}
                    </p>
                    {problem ? (
                      <HelpLine icon={disabled ? "block" : "warning"} className="mt-1">
                        {problem}
                      </HelpLine>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-start gap-2">
                    {can("worker.rotate_token") ? <RotateTokenForm workerId={worker.id} name={worker.name} /> : null}
                    {can("worker.status") ? (
                      <form action={setWorkerStatusAction}>
                        <input type="hidden" name="workerId" value={worker.id} />
                        <input type="hidden" name="status" value={disabled ? "enable" : "disable"} />
                        <button
                          className={`${BTN_SECONDARY} px-3 py-2 text-xs`}
                          type="submit"
                          aria-label={disabled ? t("enableLabel", { name: worker.name }) : t("disableLabel", { name: worker.name })}
                        >
                          {disabled ? t("enable") : t("disable")}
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
                        {t("sourceIp")}
                        <input name="egressIp" defaultValue={worker.egressIp ?? ""} maxLength={64} className={INPUT} />
                      </label>
                      <label className={LABEL}>
                        {t("range")}
                        <input name="egressRange" defaultValue={worker.egressRange ?? ""} maxLength={64} className={INPUT} />
                      </label>
                      <button className={`${BTN_SECONDARY} px-3 py-2 text-xs`} type="submit">
                        {tc("save")}
                      </button>
                    </form>
                  ) : (
                    <div>
                      <p className={LABEL}>{t("sourceAddress")}</p>
                      <p className="mt-2 font-mono text-xs text-slate-700">
                        {worker.egressIp ?? t("noSourceIp")}
                        {worker.egressRange ? ` ${t("inRange", { range: worker.egressRange })}` : ""}
                      </p>
                    </div>
                  )}

                  <div>
                    <p className={LABEL}>{t("runs.heading")}</p>
                    {worker.runs.length === 0 ? (
                      <p className="mt-2 text-sm text-slate-500">{t("runs.none")}</p>
                    ) : (
                      <div className="mt-2 space-y-1.5">
                        {worker.runs.map((run) => (
                          <p key={run.id} className="text-xs text-slate-600">
                            <Link className="font-medium text-slate-900 hover:text-blue-700" href={`/admin/runs/${run.id}`}>
                              {run.host}
                            </Link>{" "}
                            · {codeLabel(te, "runStatus", run.status).toLowerCase()}
                            {run.stopRequestedAt ? ` · ${t("runs.stopOrdered")}` : ""} · {t("runs.leaseUntil", { time: utcSeconds(run.leaseExpiresAt, tc("notSet")) })}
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

      <section id="register" className="mt-8 rounded-[2px] border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-semibold text-slate-900">{t("register.heading")}</h2>
        <HelpLine icon="lan" className="mt-1">
          {t("register.needs")}
        </HelpLine>
        <MoreInfo className="mt-1">
          <p>{t("register.why")}</p>
          <p>{t("register.off")}</p>
        </MoreInfo>
        {can("worker.register") ? (
          <div className="mt-4">
            <RegisterWorkerForm />
          </div>
        ) : (
          <div className="mt-4 space-y-1" data-role-note>
            <HelpLine icon="lock">{t("roleNote.signedIn", { role: STAFF_ROLE_LABELS[admin.role] })}</HelpLine>
            <HelpLine icon="settings">{t("roleNote.settings")}</HelpLine>
            {can("worker.status") ? <HelpLine icon="power_settings_new">{t("roleNote.canSwitch")}</HelpLine> : null}
          </div>
        )}
      </section>
    </div>
  );
}
