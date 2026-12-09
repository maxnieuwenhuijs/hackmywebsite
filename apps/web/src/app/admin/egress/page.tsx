import Link from "next/link";
import { requireAdmin, staffCan } from "@/lib/authz";
import { cidrAddresses, ipInCidr, normalizeIp } from "@/lib/abuse";
import { isPublishableRange } from "@/lib/abuse-contact";
import { prisma } from "@/lib/db";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { Explainer } from "@/components/portal/explainer";
import { codeLabel, codeMessages, rich } from "@/components/admin/i18n";
import {
  CARD,
  ConfirmFields,
  EmptyState,
  FIELD_LABEL,
  FlashFromParams,
  HelpLine,
  INPUT,
  LABEL,
  LINK,
  PageHeader,
  Stat,
  StatusChip,
  TABLE_HEAD,
  egressTone,
  utc,
} from "@/components/admin/ui";
import { getT } from "@/i18n/server";
import { quarantineIpAction, quarantinePoolAction, releaseIpAction, releasePoolAction } from "./actions";

export const dynamic = "force-dynamic";

const HOUR = 60 * 60 * 1000;

const OK_CODES = [
  "pool-created",
  "pool-updated",
  "pool-unchanged",
  "pool-quarantined",
  "pool-released",
  "ip-quarantined",
  "ip-released",
  "ip-already-quarantined",
  "ip-already-active",
] as const;

const ERROR_CODES = ["reason", "confirm", "ip", "ticket", "missing", "state"] as const;

function bytes(value: number) {
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)} GB`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)} MB`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)} KB`;
  return `${value} B`;
}

const number = (value: number) => value.toLocaleString("en-GB");

export default async function EgressAdminPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string; ip?: string; ticket?: string }>;
}) {
  const admin = await requireAdmin();
  const t = await getT("admin.egress");
  const tc = await getT("admin.common");
  const te = await getT("admin.enums");
  // Every role reads this page. Quarantine and release need Ops, adding and editing a range Admin (S3d).
  const can = staffCan(admin.role);
  const params = await searchParams;
  const now = new Date();
  const since = new Date(now.getTime() - 24 * HOUR);

  const [pools, states, metrics, assignments] = await Promise.all([
    prisma.egressPool.findMany({
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        cidr: true,
        region: true,
        provider: true,
        status: true,
        ptr: true,
        notes: true,
        lastAssignedAt: true,
        // The real number of runs on the range, not the length of a truncated list.
        _count: { select: { assignments: { where: { releasedAt: null } } } },
      },
    }),
    prisma.egressIpState.findMany({ orderBy: { updatedAt: "desc" } }),
    prisma.egressMetric.findMany({
      where: { bucketStart: { gte: since } },
      select: { poolId: true, ip: true, bucketStart: true, requests: true, errors: true, bytesIn: true, bytesOut: true, blocklistHits: true },
    }),
    prisma.egressAssignment.findMany({
      where: { releasedAt: null },
      orderBy: { assignedAt: "desc" },
      take: 500,
      select: { id: true, ip: true, poolId: true, assignedAt: true, run: { select: { id: true, host: true, status: true } }, worker: { select: { name: true } } },
    }),
  ]);

  // 24 hourly bars, oldest first. The newest bar is the hour that is running now.
  const firstHour = Math.floor(now.getTime() / HOUR) * HOUR - 23 * HOUR;
  const hours = Array.from({ length: 24 }, (_, index) => ({ start: new Date(firstHour + index * HOUR), requests: 0 }));
  const perPool = new Map<string, { requests: number; errors: number; bytes: number; blocklistHits: number }>();
  const perIp = new Map<string, { requests: number; blocklistHits: number }>();
  const totals = { requests: 0, errors: 0, bytes: 0, blocklistHits: 0 };
  for (const metric of metrics) {
    const transferred = Number(metric.bytesIn) + Number(metric.bytesOut);
    totals.requests += metric.requests;
    totals.errors += metric.errors;
    totals.bytes += transferred;
    totals.blocklistHits += metric.blocklistHits;
    const pool = perPool.get(metric.poolId) || { requests: 0, errors: 0, bytes: 0, blocklistHits: 0 };
    pool.requests += metric.requests;
    pool.errors += metric.errors;
    pool.bytes += transferred;
    pool.blocklistHits += metric.blocklistHits;
    perPool.set(metric.poolId, pool);
    const address = perIp.get(metric.ip) || { requests: 0, blocklistHits: 0 };
    address.requests += metric.requests;
    address.blocklistHits += metric.blocklistHits;
    perIp.set(metric.ip, address);
    const slot = Math.floor((metric.bucketStart.getTime() - firstHour) / HOUR);
    if (slot >= 0 && slot < 24) hours[slot].requests += metric.requests;
  }
  const peak = Math.max(1, ...hours.map((hour) => hour.requests));
  const hourLabel = (date: Date) => `${String(date.getUTCHours()).padStart(2, "0")}:00`;

  const stateByIp = new Map(states.map((state) => [state.ip, state]));
  const quarantined = states.filter((state) => state.status === "QUARANTINED");
  const assignmentByIp = new Map<string, (typeof assignments)[number]>();
  for (const assignment of assignments) if (!assignmentByIp.has(assignment.ip)) assignmentByIp.set(assignment.ip, assignment);
  const ticketIds = [...new Set(quarantined.map((state) => state.ticketId).filter((id): id is string => Boolean(id)))];
  const tickets = ticketIds.length
    ? await prisma.abuseTicket.findMany({ where: { id: { in: ticketIds } }, select: { id: true, reference: true } })
    : [];
  const ticketById = new Map(tickets.map((ticket) => [ticket.id, ticket]));

  const assigned = pools.reduce((sum, pool) => sum + pool._count.assignments, 0);
  const quarantinedPools = pools.filter((pool) => pool.status === "QUARANTINED").length;
  const prefillIp = normalizeIp(params.ip) || "";
  const prefillTicket = (params.ticket || "").trim().toUpperCase().slice(0, 40);
  const canQuarantine = can("egress.ip.quarantine");

  /**
   * Quarantine one address: the main action of this page, so for staff who may use it, it sits right
   * under the header. For the other roles only its explanation shows, under the quarantined addresses.
   */
  const quarantineBlock = (atTop: boolean) => {
    const Heading = atTop ? "h2" : "h3";
    return (
      <div id="quarantine" className={atTop ? `mt-6 ${CARD} px-5 py-5` : "border-t border-slate-200 bg-slate-50 px-5 py-5"}>
        <Heading className="text-sm font-semibold text-slate-900">{t("block.heading")}</Heading>
        <div className="mt-1 max-w-3xl space-y-0.5">
          <HelpLine icon="block">{t("block.noNewRun")}</HelpLine>
          <HelpLine icon="warning">{t("block.goesOn")}</HelpLine>
          {canQuarantine ? null : <HelpLine icon="lock">{t("block.needsOps")}</HelpLine>}
        </div>
        {canQuarantine ? (
          <form action={quarantineIpAction} className="mt-3 grid gap-4 lg:grid-cols-[220px_200px_1fr]">
            <label className="block">
              <span className={FIELD_LABEL}>{t("block.ip")}</span>
              <input name="ip" required defaultValue={prefillIp} placeholder="203.0.113.10" className={`${INPUT} mt-1.5 font-mono`} />
            </label>
            <label className="block">
              <span className={FIELD_LABEL}>{t("block.ticket")}</span>
              <input name="ticket" defaultValue={prefillTicket} placeholder="AB-20261202-7K3Q" className={`${INPUT} mt-1.5 font-mono`} />
            </label>
            <div>
              <ConfirmFields reasonHint={t("block.hint")} confirmLabel={t("block.confirm")} />
              <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                {t("quarantine")}
              </button>
            </div>
          </form>
        ) : null}
      </div>
    );
  };

  return (
    <div>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} lead={t("lead")}>
        {can("egress.pool.create") ? (
          <Link href="/admin/egress/pools/new" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
            <Icon name="add" size={16} />
            {t("addRange")}
          </Link>
        ) : null}
      </PageHeader>

      <FlashFromParams params={params} ok={codeMessages(t, "ok", OK_CODES)} error={codeMessages(t, "error", ERROR_CODES)} />

      {canQuarantine ? quarantineBlock(true) : null}

      <Explainer
        title={t("states.title")}
        open={false}
        items={[
          { icon: "check_circle", title: codeLabel(te, "egressStatus", "ACTIVE"), text: t("states.ACTIVE") },
          { icon: "schedule", title: codeLabel(te, "egressStatus", "RESERVED"), text: t("states.RESERVED") },
          { icon: "block", title: codeLabel(te, "egressStatus", "QUARANTINED"), text: t("states.QUARANTINED") },
          { icon: "power_settings_new", title: codeLabel(te, "egressStatus", "OFFLINE"), text: t("states.OFFLINE") },
        ]}
        note={t("states.note")}
      />

      <section className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat id="Runs on our ranges" label={t("stats.runs")} value={number(assigned)} note={t("stats.runsNote")} icon="link" />
        <Stat
          id="Requests, 24 h"
          label={t("stats.requests")}
          value={number(totals.requests)}
          note={t("stats.requestsNote", { bytes: bytes(totals.bytes) })}
          icon="swap_horiz"
        />
        <Stat
          id="Errors, 24 h"
          label={t("stats.errors")}
          value={number(totals.errors)}
          note={t("stats.errorsNote", { count: number(totals.blocklistHits) })}
          icon="error"
        />
        <Stat
          id="Out of service"
          label={t("stats.out")}
          value={number(quarantined.length + quarantinedPools)}
          note={t("stats.outNote", { addresses: quarantined.length, ranges: quarantinedPools })}
          icon="block"
        />
      </section>

      <section className={`mt-6 ${CARD} p-5`} aria-label={t("chart.label")}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">{t("chart.heading")}</h2>
          <span className={`${LABEL} text-slate-500`}>{t("chart.window")}</span>
        </div>
        {totals.requests === 0 ? (
          <p className="mt-4 text-sm text-slate-500">{t("chart.empty")}</p>
        ) : (
          <>
            <div className="mt-4 flex h-32 items-end gap-1" data-chart-bars={hours.length}>
              {hours.map((hour) => (
                <div
                  key={hour.start.toISOString()}
                  className="flex h-full flex-1 items-end"
                  title={t("chart.bar", { hour: hourLabel(hour.start), count: number(hour.requests) })}
                >
                  <div
                    className="w-full rounded-t-[2px] bg-blue-500/80"
                    style={{ height: hour.requests === 0 ? "2px" : `${Math.max(4, Math.round((hour.requests / peak) * 100))}%` }}
                  />
                </div>
              ))}
            </div>
            <div className="mt-2 flex justify-between text-[11px] text-slate-400">
              <span>{hourLabel(hours[0].start)}</span>
              <span>{hourLabel(hours[11].start)}</span>
              <span>{t("chart.now", { hour: hourLabel(hours[23].start) })}</span>
            </div>
          </>
        )}
      </section>

      <section id="addresses" className={`mt-6 overflow-hidden ${CARD}`}>
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">{t("addresses.heading")}</h2>
          <p className="mt-1 text-xs text-slate-500">{t("addresses.intro")}</p>
        </div>
        {quarantined.length === 0 ? (
          <p className="px-5 py-6 text-sm text-slate-500">{t("addresses.empty")}</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {quarantined.map((state) => {
              const pool = pools.find((item) => item.id === state.poolId) || pools.find((item) => ipInCidr(state.ip, item.cidr));
              const ticket = state.ticketId ? ticketById.get(state.ticketId) : null;
              return (
                <div key={state.ip} className="px-5 py-4" data-quarantined-ip={state.ip}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-medium text-slate-900">{state.ip}</span>
                        <StatusChip tone="bad">{codeLabel(te, "egressStatus", "QUARANTINED")}</StatusChip>
                        <span className="text-xs text-slate-500">{pool ? pool.cidr : t("addresses.outside")}</span>
                      </div>
                      <p className="mt-2 text-sm leading-6 text-slate-700">{state.reason || t("addresses.noReason")}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        {state.updatedBy
                          ? t("addresses.sinceBy", { time: utc(state.updatedAt), who: state.updatedBy })
                          : t("addresses.since", { time: utc(state.updatedAt) })}
                        {ticket
                          ? rich(t, "addresses.ticket", {
                              link: (
                                <Link className={LINK} href={`/admin/abuse/${ticket.id}`}>
                                  {ticket.reference}
                                </Link>
                              ),
                            })
                          : null}
                      </p>
                    </div>
                    {can("egress.ip.release") ? (
                      <details className="w-full sm:w-80">
                        <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-2 text-sm [&::-webkit-details-marker]:hidden`}>
                          {t("addresses.release")}
                        </summary>
                        <form action={releaseIpAction} className="mt-3 rounded-[2px] border border-slate-200 p-4">
                          <input type="hidden" name="ip" value={state.ip} />
                          <ConfirmFields
                            reasonLabel={t("addresses.releaseReason")}
                            reasonHint={t("addresses.releaseHint")}
                            confirmLabel={t("addresses.releaseConfirm", { ip: state.ip })}
                          />
                          <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                            {t("release")}
                          </button>
                        </form>
                      </details>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {canQuarantine ? null : quarantineBlock(false)}
      </section>

      <section className={`mt-6 overflow-hidden ${CARD}`}>
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">{t("ranges.heading")}</h2>
          <p className="mt-1 text-xs text-slate-500">{t("ranges.intro")}</p>
        </div>
        {pools.length === 0 ? (
          <EmptyState icon="dns" title={t("ranges.emptyTitle")} text={t("ranges.emptyText")}>
            {can("egress.pool.create") ? (
              <Link href="/admin/egress/pools/new" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
                {t("addRange")}
              </Link>
            ) : null}
          </EmptyState>
        ) : (
          <div className="divide-y divide-slate-100">
            {pools.map((pool) => {
              const traffic = perPool.get(pool.id) || { requests: 0, errors: 0, bytes: 0, blocklistHits: 0 };
              const addresses = cidrAddresses(pool.cidr, 256);
              const isQuarantined = pool.status === "QUARANTINED";
              return (
                <div key={pool.id} id={`pool-${pool.id}`} className="px-5 py-5" data-pool={pool.cidr}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-medium text-slate-900">{pool.cidr}</span>
                        <StatusChip tone={egressTone(pool.status)}>{codeLabel(te, "egressStatus", pool.status)}</StatusChip>
                        {pool.status === "ACTIVE" && !isPublishableRange(pool.cidr) ? <span className="text-xs text-slate-500">{t("ranges.documentation")}</span> : null}
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        {t("ranges.provider", { provider: pool.provider, region: pool.region, ptr: pool.ptr || tc("notSet") })}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">{t("ranges.runs", { count: number(pool._count.assignments) })}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        {t("ranges.traffic", {
                          requests: number(traffic.requests),
                          errors: number(traffic.errors),
                          bytes: bytes(traffic.bytes),
                          hits: number(traffic.blocklistHits),
                        })}
                      </p>
                      {pool.notes ? <p className="mt-2 max-w-2xl whitespace-pre-line text-xs leading-5 text-slate-600">{pool.notes}</p> : null}
                    </div>
                    <div className="flex flex-wrap items-start gap-2">
                      {can("egress.pool.update") ? (
                        <Link href={`/admin/egress/pools/${pool.id}`} className={`${BTN_SECONDARY} px-3 py-2 text-sm`}>
                          {t("ranges.edit")}
                        </Link>
                      ) : null}
                      {can("egress.pool.quarantine") ? (
                        <details className="w-full sm:w-80">
                          <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-2 text-sm [&::-webkit-details-marker]:hidden`}>
                            {isQuarantined ? t("ranges.releaseRange") : t("ranges.quarantineRange")}
                          </summary>
                          <form action={isQuarantined ? releasePoolAction : quarantinePoolAction} className="mt-3 rounded-[2px] border border-slate-200 p-4">
                            <input type="hidden" name="id" value={pool.id} />
                            <ConfirmFields
                              reasonLabel={isQuarantined ? t("ranges.releaseReason") : undefined}
                              reasonHint={isQuarantined ? t("ranges.releaseHint") : t("ranges.quarantineHint")}
                              confirmLabel={
                                isQuarantined
                                  ? t("ranges.releaseConfirm", { cidr: pool.cidr })
                                  : t("ranges.quarantineConfirm", { cidr: pool.cidr })
                              }
                            />
                            <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                              {isQuarantined ? t("release") : t("quarantine")}
                            </button>
                          </form>
                        </details>
                      ) : null}
                    </div>
                  </div>

                  <details className="mt-4" open={addresses.length <= 16}>
                    <summary className={`cursor-pointer ${LABEL} text-slate-500`}>{t("ranges.addresses", { count: addresses.length })}</summary>
                    <div className="mt-3 overflow-x-auto rounded-[2px] border border-slate-200">
                      <table className="w-full min-w-[560px] text-left text-sm">
                        <thead className={TABLE_HEAD}>
                          <tr>
                            <th className="px-4 py-2.5">{t("ranges.address")}</th>
                            <th className="px-4 py-2.5">{tc("state")}</th>
                            <th className="px-4 py-2.5">{t("ranges.requests")}</th>
                            <th className="px-4 py-2.5">{t("ranges.inUseBy")}</th>
                            <th className="px-4 py-2.5"></th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {addresses.map((ip) => {
                            const state = stateByIp.get(ip);
                            const blocked = state?.status === "QUARANTINED";
                            const use = assignmentByIp.get(ip);
                            const traffic24 = perIp.get(ip);
                            return (
                              <tr key={ip}>
                                <td className="px-4 py-2.5 font-mono text-xs text-slate-900">{ip}</td>
                                <td className="px-4 py-2.5">
                                  <StatusChip tone={blocked ? "bad" : isQuarantined ? "bad" : egressTone(pool.status)}>
                                    {blocked
                                      ? codeLabel(te, "egressStatus", "QUARANTINED")
                                      : isQuarantined
                                        ? t("ranges.rangeQuarantined")
                                        : codeLabel(te, "egressStatus", pool.status)}
                                  </StatusChip>
                                </td>
                                <td className="px-4 py-2.5 text-xs text-slate-700">{traffic24 ? number(traffic24.requests) : "0"}</td>
                                <td className="px-4 py-2.5 text-xs text-slate-700">
                                  {use ? `${use.run.host}${use.worker ? `, ${use.worker.name}` : ""}` : <span className="text-slate-400">{t("ranges.nobody")}</span>}
                                </td>
                                <td className="px-4 py-2.5 text-right text-xs">
                                  {!canQuarantine ? null : blocked ? (
                                    <a className={LINK} href="#addresses">
                                      {t("release")}
                                    </a>
                                  ) : (
                                    <Link className={LINK} href={`/admin/egress?ip=${encodeURIComponent(ip)}#quarantine`}>
                                      {t("quarantine")}
                                    </Link>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </details>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
