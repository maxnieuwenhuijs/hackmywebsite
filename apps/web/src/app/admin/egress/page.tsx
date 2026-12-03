import Link from "next/link";
import { requireAdmin, staffCan } from "@/lib/authz";
import { cidrAddresses, ipInCidr, normalizeIp } from "@/lib/abuse";
import { isPublishableRange } from "@/lib/abuse-contact";
import { prisma } from "@/lib/db";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { Explainer } from "@/components/portal/explainer";
import {
  CARD,
  ConfirmFields,
  EmptyState,
  FIELD_LABEL,
  FlashFromParams,
  INPUT,
  LABEL,
  LINK,
  PageHeader,
  Stat,
  StatusChip,
  TABLE_HEAD,
  egressTone,
  humanize,
  utc,
} from "@/components/admin/ui";
import { quarantineIpAction, quarantinePoolAction, releaseIpAction, releasePoolAction } from "./actions";

export const dynamic = "force-dynamic";

const HOUR = 60 * 60 * 1000;

const OK: Record<string, string> = {
  "pool-created": "The range was added.",
  "pool-updated": "The range was updated.",
  "pool-unchanged": "Nothing changed.",
  "pool-quarantined": "The range is quarantined: workers on it are given no new run. Runs that already use it keep going until they are stopped from an abuse ticket.",
  "pool-released": "The range is active again.",
  "ip-quarantined": "The address is quarantined: a worker on it is given no new run. A run that already uses it keeps going until it is stopped from an abuse ticket.",
  "ip-released": "The address is active again.",
  "ip-already-quarantined": "That address was already quarantined. Nothing changed.",
  "ip-already-active": "That address was not quarantined. Nothing changed.",
};

const ERROR: Record<string, string> = {
  reason: "Write a reason of at least 10 characters. It goes into the audit log.",
  confirm: "Tick the confirmation box first.",
  ip: "That is not a valid IP address.",
  ticket: "No abuse ticket has that reference.",
  missing: "That range no longer exists.",
  state: "The range is not in the state this action needs. Reload the page.",
};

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
  const prefillIp = normalizeIp(params.ip) || "";
  const prefillTicket = (params.ticket || "").trim().toUpperCase().slice(0, 40);

  return (
    <div>
      <PageHeader
        eyebrow="Egress"
        title="Where every scan leaves from."
        lead="The address ranges our assessments use, what went out in the last 24 hours, and which addresses are out of service. No request content is stored here."
      >
        {can("egress.pool.create") ? (
          <Link href="/admin/egress/pools/new" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
            <Icon name="add" size={16} />
            Add a range
          </Link>
        ) : null}
      </PageHeader>

      <Explainer
        title="What the states mean"
        open={false}
        items={[
          { icon: "check_circle", title: "Active", text: "In service. An active range is listed on the public abuse page, unless it is a documentation range." },
          { icon: "schedule", title: "Reserved", text: "Ours, but not in service yet. The safe state for a new range until reverse DNS is set." },
          { icon: "block", title: "Quarantined", text: "No new run starts from it. Every quarantine has a written reason: a blocklist hit, an abuse notice, a provider request." },
          { icon: "power_settings_new", title: "Offline", text: "Out of service without a complaint behind it, for example a retired range." },
        ]}
        note='Only an active range hands out work: a worker on a quarantined address, or on a range that is reserved, quarantined or offline, is given no new run. Quarantine does not stop a run that is already using the address. Stop that run from its abuse ticket, with "Stop every run on this address".'
      />

      <FlashFromParams params={params} ok={OK} error={ERROR} />

      <section className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Runs on our ranges" value={number(assigned)} note="Active assignments right now" icon="link" />
        <Stat label="Requests, 24 h" value={number(totals.requests)} note={`${bytes(totals.bytes)} in and out`} icon="swap_horiz" />
        <Stat label="Errors, 24 h" value={number(totals.errors)} note={`${number(totals.blocklistHits)} blocklist hit${totals.blocklistHits === 1 ? "" : "s"}`} icon="error" />
        <Stat
          label="Out of service"
          value={number(quarantined.length + pools.filter((pool) => pool.status === "QUARANTINED").length)}
          note={`${quarantined.length} address${quarantined.length === 1 ? "" : "es"}, ${pools.filter((pool) => pool.status === "QUARANTINED").length} range${pools.filter((pool) => pool.status === "QUARANTINED").length === 1 ? "" : "s"} quarantined`}
          icon="block"
        />
      </section>

      <section className={`mt-6 ${CARD} p-5`} aria-label="Requests per hour, last 24 hours">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Requests per hour</h2>
          <span className={`${LABEL} text-slate-500`}>Last 24 hours, UTC</span>
        </div>
        {totals.requests === 0 ? (
          <p className="mt-4 text-sm text-slate-500">No traffic was reported in the last 24 hours.</p>
        ) : (
          <>
            <div className="mt-4 flex h-32 items-end gap-1" data-chart-bars={hours.length}>
              {hours.map((hour) => (
                <div
                  key={hour.start.toISOString()}
                  className="flex h-full flex-1 items-end"
                  title={`${hourLabel(hour.start)} UTC: ${number(hour.requests)} requests`}
                >
                  <div
                    className="w-full rounded-t-[1px] bg-blue-500/80"
                    style={{ height: hour.requests === 0 ? "2px" : `${Math.max(4, Math.round((hour.requests / peak) * 100))}%` }}
                  />
                </div>
              ))}
            </div>
            <div className="mt-2 flex justify-between text-[11px] text-slate-400">
              <span>{hourLabel(hours[0].start)}</span>
              <span>{hourLabel(hours[11].start)}</span>
              <span>{hourLabel(hours[23].start)} (now)</span>
            </div>
          </>
        )}
      </section>

      <section id="addresses" className={`mt-6 overflow-hidden ${CARD}`}>
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">Quarantined addresses</h2>
          <p className="mt-1 text-xs text-slate-500">Single addresses taken out of service. Their range stays in use.</p>
        </div>
        {quarantined.length === 0 ? (
          <p className="px-5 py-6 text-sm text-slate-500">No single address is quarantined.</p>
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
                        <StatusChip tone="bad">Quarantined</StatusChip>
                        <span className="text-xs text-slate-500">{pool ? pool.cidr : "not in one of our ranges"}</span>
                      </div>
                      <p className="mt-2 text-sm leading-6 text-slate-700">{state.reason || "No reason recorded."}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        Since {utc(state.updatedAt)}
                        {state.updatedBy ? ` by ${state.updatedBy}` : ""}
                        {ticket ? (
                          <>
                            , ticket{" "}
                            <Link className={LINK} href={`/admin/abuse/${ticket.id}`}>
                              {ticket.reference}
                            </Link>
                          </>
                        ) : null}
                      </p>
                    </div>
                    {can("egress.ip.release") ? (
                      <details className="w-full sm:w-80">
                        <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-2 text-sm [&::-webkit-details-marker]:hidden`}>Release this address</summary>
                        <form action={releaseIpAction} className="mt-3 rounded-[2px] border border-slate-200 p-4">
                          <input type="hidden" name="ip" value={state.ip} />
                          <ConfirmFields
                            reasonLabel="Why is it safe to use again?"
                            reasonHint="Delisted on 2 Dec, provider confirmed the notice is closed"
                            confirmLabel={`Put ${state.ip} back in service.`}
                          />
                          <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                            Release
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
        <div id="quarantine" className="border-t border-slate-200 bg-slate-50 px-5 py-5">
          <h3 className="text-sm font-semibold text-slate-900">Quarantine an address</h3>
          <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-500">
            A worker on a quarantined address is given no new run. A run that is already using the address goes on: stop it from its abuse ticket, with &quot;Stop every run on this
            address&quot;.
            {can("egress.ip.quarantine") ? "" : " Quarantine and release need the Ops role or higher."}
          </p>
          {can("egress.ip.quarantine") ? (
            <form action={quarantineIpAction} className="mt-3 grid gap-4 lg:grid-cols-[220px_200px_1fr]">
              <label className="block">
                <span className={FIELD_LABEL}>IP address</span>
                <input name="ip" required defaultValue={prefillIp} placeholder="203.0.113.10" className={`${INPUT} mt-1.5 font-mono`} />
              </label>
              <label className="block">
                <span className={FIELD_LABEL}>Abuse ticket (optional)</span>
                <input name="ticket" defaultValue={prefillTicket} placeholder="AB-20261202-7K3Q" className={`${INPUT} mt-1.5 font-mono`} />
              </label>
              <div>
                <ConfirmFields
                  reasonHint="Listed on Spamhaus SBL since this morning"
                  confirmLabel="Take this address out of service: no new run starts from it. A run that already uses it is not stopped by this."
                />
                <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                  Quarantine
                </button>
              </div>
            </form>
          ) : null}
        </div>
      </section>

      <section className={`mt-6 overflow-hidden ${CARD}`}>
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">Ranges</h2>
          <p className="mt-1 text-xs text-slate-500">One block per leased range, with every address in it.</p>
        </div>
        {pools.length === 0 ? (
          <EmptyState
            icon="dns"
            title="No range yet"
            text="Add the leased range once the provider has assigned it. Traffic figures appear when the gateway reports them. Nothing on this page is estimated."
          >
            {can("egress.pool.create") ? (
              <Link href="/admin/egress/pools/new" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
                Add a range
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
                        <StatusChip tone={egressTone(pool.status)}>{humanize(pool.status)}</StatusChip>
                        {pool.status === "ACTIVE" && !isPublishableRange(pool.cidr) ? <span className="text-xs text-slate-500">Documentation range, not published</span> : null}
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        {pool.provider}, {pool.region}. Reverse DNS: {pool.ptr || "not set"}.
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {number(pool._count.assignments)} run{pool._count.assignments === 1 ? "" : "s"} on it now. Last 24 h: {number(traffic.requests)} requests, {number(traffic.errors)} errors,{" "}
                        {bytes(traffic.bytes)}, {number(traffic.blocklistHits)} blocklist hit{traffic.blocklistHits === 1 ? "" : "s"}.
                      </p>
                      {pool.notes ? <p className="mt-2 max-w-2xl whitespace-pre-line text-xs leading-5 text-slate-600">{pool.notes}</p> : null}
                    </div>
                    <div className="flex flex-wrap items-start gap-2">
                      {can("egress.pool.update") ? (
                        <Link href={`/admin/egress/pools/${pool.id}`} className={`${BTN_SECONDARY} px-3 py-2 text-sm`}>
                          Edit
                        </Link>
                      ) : null}
                      {can("egress.pool.quarantine") ? (
                        <details className="w-full sm:w-80">
                          <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-2 text-sm [&::-webkit-details-marker]:hidden`}>
                            {isQuarantined ? "Release the range" : "Quarantine the range"}
                          </summary>
                          <form action={isQuarantined ? releasePoolAction : quarantinePoolAction} className="mt-3 rounded-[2px] border border-slate-200 p-4">
                            <input type="hidden" name="id" value={pool.id} />
                            <ConfirmFields
                              reasonLabel={isQuarantined ? "Why is it safe to use again?" : "Reason"}
                              reasonHint={isQuarantined ? "Provider closed the notice, range delisted" : "Provider notice for the whole range, deadline tomorrow 09:00 UTC"}
                              confirmLabel={
                                isQuarantined
                                  ? `Put ${pool.cidr} back in service as active.`
                                  : `Take all of ${pool.cidr} out of service: no new run starts from it. Runs that already use it are not stopped by this.`
                              }
                            />
                            <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                              {isQuarantined ? "Release" : "Quarantine"}
                            </button>
                          </form>
                        </details>
                      ) : null}
                    </div>
                  </div>

                  <details className="mt-4" open={addresses.length <= 16}>
                    <summary className={`cursor-pointer ${LABEL} text-slate-500`}>
                      {addresses.length} address{addresses.length === 1 ? "" : "es"}
                    </summary>
                    <div className="mt-3 overflow-x-auto rounded-[2px] border border-slate-200">
                      <table className="w-full min-w-[560px] text-left text-sm">
                        <thead className={TABLE_HEAD}>
                          <tr>
                            <th className="px-4 py-2.5">Address</th>
                            <th className="px-4 py-2.5">State</th>
                            <th className="px-4 py-2.5">Requests, 24 h</th>
                            <th className="px-4 py-2.5">In use by</th>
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
                                    {blocked ? "Quarantined" : isQuarantined ? "Range quarantined" : humanize(pool.status)}
                                  </StatusChip>
                                </td>
                                <td className="px-4 py-2.5 text-xs text-slate-700">{traffic24 ? number(traffic24.requests) : "0"}</td>
                                <td className="px-4 py-2.5 text-xs text-slate-700">
                                  {use ? `${use.run.host}${use.worker ? `, ${use.worker.name}` : ""}` : <span className="text-slate-400">nobody</span>}
                                </td>
                                <td className="px-4 py-2.5 text-right text-xs">
                                  {!can("egress.ip.quarantine") ? null : blocked ? (
                                    <a className={LINK} href="#addresses">
                                      Release
                                    </a>
                                  ) : (
                                    <Link className={LINK} href={`/admin/egress?ip=${encodeURIComponent(ip)}#quarantine`}>
                                      Quarantine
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
