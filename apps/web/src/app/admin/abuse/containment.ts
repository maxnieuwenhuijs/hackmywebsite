import type { Prisma } from "@prisma/client";
import { OPEN_RUN_STATUSES, chargeCase, isOpenRun, isWorkingRun, stopLine, stopResult, type ChargeCase, type StopResult } from "@/lib/abuse";
import { parseStopReason } from "@/lib/assessments";
import { prisma } from "@/lib/db";
import { killRuns } from "@/lib/run-lifecycle";
import type { Translate } from "@/i18n/translator";
import { loadAuthorizationSnapshot } from "./data";

// Containment as the abuse desk uses it (docs/ABUSE-RESPONSE.md step 5): the kill switch
// for one run or for every run on an address, and what a hold covers. The switch itself
// belongs to the run lifecycle (killRuns). This file decides who pays and reads back
// what happened, in words staff can put in a reply.
// Not a server action file: callers have already passed requireAdmin().

const RUN_STATE = { id: true, host: true, status: true, stopRequestedAt: true, stopReason: true, userId: true } satisfies Prisma.RunSelect;
const OPEN = [...OPEN_RUN_STATUSES];

type RunState = { id: string; host: string; status: string; stopRequestedAt: Date | null; stopReason: string | null };

export type StoppedRun = {
  runId: string;
  host: string | null;
  result: StopResult;
  /** What the customer pays, or null when the stop changed nothing. */
  charge: ChargeCase | null;
  /** The moment that counts as "stopped at" for this run, or null when nothing was stopped. */
  at: Date | null;
  /** The sentence for the ticket's "action taken". */
  line: string;
};

/**
 * Contract D9: a stop for an abuse complaint costs the customer nothing when no valid
 * authorization is on file for the run. The record is read fresh, so a proof that was
 * revoked after the ticket was linked counts as missing.
 */
export async function mustWaive(runId: string): Promise<boolean> {
  const record = await loadAuthorizationSnapshot(runId);
  return !record?.complete;
}

/** Whether a kill order on the run waives the charge, or null when the run carries no such order. */
function orderWaives(run: { stopRequestedAt: Date | null; stopReason: string | null } | null): boolean | null {
  if (!run?.stopRequestedAt) return null;
  const order = parseStopReason(run.stopReason);
  return order.kind === "kill" ? order.waiveCharge : null;
}

function outcome(input: { when: Date; before: RunState; after: Omit<RunState, "id" | "host"> | null; reported: boolean; waived: boolean }): StoppedRun {
  const result = stopResult({ before: input.before, after: input.after, reported: input.reported });
  // For a run that was being worked on, the order that is on the run now decides who pays.
  const charge = chargeCase(result, input.waived, isWorkingRun(input.before.status) ? orderWaives(input.after) : null);
  const at =
    result === "cancelled" || result === "ended" || result === "stop-requested"
      ? input.when
      : result === "already-requested"
        ? (input.before.stopRequestedAt ?? input.after?.stopRequestedAt ?? null)
        : null;
  return {
    runId: input.before.id,
    host: input.before.host,
    result,
    charge,
    at,
    line: stopLine({ when: input.when, runId: input.before.id, host: input.before.host, result, charge }),
  };
}

/** Stop one run and report what that did. */
export async function stopRunNow(input: { runId: string; reason: string; actor: string; ticketId: string }): Promise<StoppedRun> {
  const when = new Date();
  const before = await prisma.run.findUnique({ where: { id: input.runId }, select: RUN_STATE });
  if (!before) {
    return { runId: input.runId, host: null, result: "missing", charge: null, at: null, line: stopLine({ when, runId: input.runId, host: null, result: "missing", charge: null }) };
  }
  if (!isOpenRun(before.status)) return outcome({ when, before, after: before, reported: false, waived: false });

  const waived = await mustWaive(before.id);
  const { stopped } = await killRuns({ runId: before.id, reason: input.reason, actor: input.actor, ticketId: input.ticketId, waiveCharge: waived });
  const after = await prisma.run.findUnique({ where: { id: before.id }, select: RUN_STATE });
  return outcome({ when, before, after, reported: stopped.some((item) => item.runId === before.id), waived });
}

/** The runs that leave from this address right now. */
export async function openRunsOnAddress(ip: string) {
  return prisma.run.findMany({
    where: { egressIp: ip, status: { in: OPEN } },
    orderBy: { queuedAt: "asc" },
    take: 50,
    select: { ...RUN_STATE, user: { select: { email: true } } },
  });
}

/**
 * Stop every run that leaves from one address. The order goes to the address as a
 * whole, so a run that reached it a moment ago is stopped with the rest. Who pays is
 * decided per run: a run without a valid authorization gets its own order first, so it
 * costs its customer nothing while an authorized run on the same address is charged
 * for the work done.
 */
export async function stopAddressNow(input: { ip: string; reason: string; actor: string; ticketId: string }): Promise<StoppedRun[]> {
  const when = new Date();
  const before = await prisma.run.findMany({ where: { egressIp: input.ip, status: { in: OPEN } }, orderBy: { queuedAt: "asc" }, select: RUN_STATE });
  if (before.length === 0) return [];

  const order = { reason: input.reason, actor: input.actor, ticketId: input.ticketId };
  const waive = new Map<string, boolean>();
  for (const run of before) waive.set(run.id, await mustWaive(run.id));
  const everyRunWaived = [...waive.values()].every(Boolean);
  const reported = new Map<string, string>();
  const note = (stopped: Array<{ runId: string; previousStatus: string }>) => {
    for (const item of stopped) if (!reported.has(item.runId)) reported.set(item.runId, item.previousStatus);
  };

  if (!everyRunWaived) {
    for (const run of before) {
      if (waive.get(run.id)) note((await killRuns({ ...order, runId: run.id, waiveCharge: true })).stopped);
    }
  }
  note((await killRuns({ ...order, egressIp: input.ip, waiveCharge: everyRunWaived })).stopped);
  // A run that reached the address between the look and the order is judged on its own record.
  for (const runId of reported.keys()) {
    if (waive.has(runId)) continue;
    const own = await mustWaive(runId);
    waive.set(runId, own);
    if (own && !everyRunWaived) await killRuns({ ...order, runId, waiveCharge: true });
  }

  const ids = [...new Set([...before.map((run) => run.id), ...reported.keys()])];
  const after = new Map((await prisma.run.findMany({ where: { id: { in: ids } }, select: RUN_STATE })).map((run) => [run.id, run]));
  const results = before.map((run) => outcome({ when, before: run, after: after.get(run.id) ?? null, reported: reported.has(run.id), waived: waive.get(run.id) ?? false }));
  for (const [runId, previousStatus] of reported) {
    if (before.some((run) => run.id === runId)) continue;
    const run = after.get(runId);
    if (!run) continue;
    results.push(
      outcome({
        when,
        before: { id: run.id, host: run.host, status: previousStatus, stopRequestedAt: null, stopReason: null },
        after: run,
        reported: true,
        waived: waive.get(runId) ?? false,
      }),
    );
  }
  return results;
}

// ---------------------------------------------------------------------------
// Holds
// ---------------------------------------------------------------------------

/** A hold on example.com also covers www.example.com, the same rule the queue applies. */
export function bareHost(host: string): string {
  return host.trim().toLowerCase().replace(/^www\./, "");
}

const HOLD_FIELDS = {
  id: true,
  runId: true,
  userId: true,
  host: true,
  reason: true,
  note: true,
  status: true,
  ticketId: true,
  createdBy: true,
  createdAt: true,
  clearedAt: true,
  clearedBy: true,
  run: { select: { id: true, host: true, status: true, user: { select: { id: true, email: true } } } },
  user: { select: { id: true, email: true } },
} satisfies Prisma.AbuseFlagSelect;

export type HoldRow = Prisma.AbuseFlagGetPayload<{ select: typeof HOLD_FIELDS }> & {
  /** Ticket reference when the hold came from a ticket. */
  ticketReference: string | null;
  /** Open runs the hold stands in front of right now. */
  openRuns: number;
  /** What the hold covers, in English words (kept for records). Pages show holdCovers() instead. */
  covers: string;
};

/**
 * What a hold covers, in the reader's language. `t` is a translator of admin.holdCovers.
 * An account that is being removed at this very moment can leave a run without its owner for one read.
 */
export function holdCovers(
  t: Translate,
  flag: { runId: string | null; userId: string | null; host: string | null; run: { host: string; user: { email: string | null } | null } | null; user: { email: string | null } | null },
): string {
  if (flag.runId) {
    return flag.run
      ? t("run", { runId: flag.runId, host: flag.run.host, email: flag.run.user?.email || t("noAddress") })
      : t("runGone", { runId: flag.runId });
  }
  if (flag.userId) return flag.user?.email ? t("account", { email: flag.user.email }) : t("accountGone");
  if (flag.host) return t("host", { host: bareHost(flag.host) });
  return t("gone");
}

const present = (value: string | null): value is string => Boolean(value);

/**
 * Holds with everything a person needs to decide on them. `order` is "placed" for the
 * newest hold first, or "decided" for the most recent decision first.
 */
export async function listHolds(where: Prisma.AbuseFlagWhereInput, take = 100, order: "placed" | "decided" = "placed"): Promise<HoldRow[]> {
  const flags = await prisma.abuseFlag.findMany({
    where,
    orderBy: order === "decided" ? [{ clearedAt: "desc" }, { id: "desc" }] : [{ createdAt: "desc" }, { id: "desc" }],
    take,
    select: HOLD_FIELDS,
  });
  const ticketIds = [...new Set(flags.map((flag) => flag.ticketId).filter(present))];
  const tickets = ticketIds.length ? await prisma.abuseTicket.findMany({ where: { id: { in: ticketIds } }, select: { id: true, reference: true } }) : [];
  const reference = new Map(tickets.map((ticket) => [ticket.id, ticket.reference]));

  // The open runs under all open holds, read once.
  const open = flags.filter((flag) => flag.status === "open");
  const runIds = [...new Set(open.map((flag) => flag.runId).filter(present))];
  const userIds = [...new Set(open.map((flag) => flag.userId).filter(present))];
  const hosts = [...new Set(open.map((flag) => flag.host).filter(present).map(bareHost))];
  const scopes: Prisma.RunWhereInput[] = [
    ...(runIds.length ? [{ id: { in: runIds } }] : []),
    ...(userIds.length ? [{ userId: { in: userIds } }] : []),
    ...(hosts.length ? [{ host: { in: hosts.flatMap((host) => [host, `www.${host}`]) } }] : []),
  ];
  const openRuns = scopes.length ? await prisma.run.findMany({ where: { status: { in: OPEN }, OR: scopes }, select: { id: true, userId: true, host: true }, take: 5000 }) : [];
  const under = (flag: { runId: string | null; userId: string | null; host: string | null }) =>
    openRuns.filter(
      (run) => (flag.runId && run.id === flag.runId) || (flag.userId && run.userId === flag.userId) || (flag.host && bareHost(run.host) === bareHost(flag.host)),
    ).length;

  return flags.map((flag) => ({
    ...flag,
    ticketReference: flag.ticketId ? (reference.get(flag.ticketId) ?? null) : null,
    openRuns: flag.status === "open" ? under(flag) : 0,
    // An account that is being removed at this very moment can leave a run without its owner for one read.
    covers: flag.runId
      ? `Run ${flag.runId}${flag.run ? ` (${flag.run.host}, ${flag.run.user?.email || "no address"})` : ", which no longer exists"}`
      : flag.userId
        ? `Every run of ${flag.user?.email || "an account that no longer exists"}`
        : flag.host
          ? `Every run against ${bareHost(flag.host)}, from any customer`
          : "A run or an account that no longer exists",
  }));
}

/** Open holds that stand in front of this customer: on the account, on one of its runs, or on one of its hosts. */
export async function holdsCoveringCustomer(userId: string): Promise<HoldRow[]> {
  const [runs, domains] = await Promise.all([
    prisma.run.findMany({ where: { userId }, select: { id: true, host: true }, orderBy: { createdAt: "desc" }, take: 500 }),
    prisma.domain.findMany({ where: { userId }, select: { hostname: true } }),
  ]);
  const hosts = [...new Set([...runs.map((run) => bareHost(run.host)), ...domains.map((domain) => bareHost(domain.hostname))])];
  return listHolds({
    status: "open",
    OR: [
      { userId },
      ...(runs.length ? [{ runId: { in: runs.map((run) => run.id) } }] : []),
      ...(hosts.length ? [{ host: { in: [...hosts, ...hosts.map((host) => `www.${host}`)] } }] : []),
    ],
  });
}

/** Of these accounts, the ones with an open hold on the account or on one of their runs or hosts. */
export async function accountsUnderHold(userIds: string[]): Promise<Set<string>> {
  const held = new Set<string>();
  if (userIds.length === 0) return held;
  const flags = await prisma.abuseFlag.findMany({
    where: { status: "open" },
    take: 1000,
    select: { userId: true, host: true, run: { select: { userId: true } } },
  });
  const hosts = new Set<string>();
  for (const flag of flags) {
    if (flag.userId) held.add(flag.userId);
    if (flag.run) held.add(flag.run.userId);
    if (flag.host) hosts.add(bareHost(flag.host));
  }
  if (hosts.size) {
    const names = [...hosts].flatMap((host) => [host, `www.${host}`]);
    const domains = await prisma.domain.findMany({ where: { userId: { in: userIds }, hostname: { in: names } }, select: { userId: true } });
    for (const domain of domains) held.add(domain.userId);
  }
  return new Set(userIds.filter((id) => held.has(id)));
}
