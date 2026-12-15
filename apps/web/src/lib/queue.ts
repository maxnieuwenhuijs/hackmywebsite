import { prisma } from "@/lib/db";
import { DEMO_EMAIL } from "@/lib/demo-account-core";
import { devFlag } from "@/lib/dev-flags";
import {
  DURATION_BANDS,
  durationBand,
  etaWindow,
  durationParts,
  formatWindow,
  ipv4InCidr,
  medianDurationMinutes,
  type EtaWindow,
} from "@/lib/assessments";
import type { Translate } from "@/i18n/translator";

// The waiting line (contract D14): first in, first out, with a position and an
// estimate for every run in it. The worker claim in worker-service.ts walks the same
// order, so what a customer is told here is what the worker will do.

/** A worker counts as live when it called the worker API in the last two minutes. */
export const WORKER_LIVE_MS = 2 * 60_000;

export function isWorkerLive(worker: { status: string; lastSeenAt: Date | null }, now = new Date()): boolean {
  if (worker.status === "DISABLED" || !worker.lastSeenAt) return false;
  return now.getTime() - worker.lastSeenAt.getTime() <= WORKER_LIVE_MS;
}

// ------------------------------------------------------------- source address

type EgressPoolRow = { id: string; cidr: string; region: string | null; status: string; ptr: string | null };

/** The egress pools and the per-address states, read once for a whole decision. */
export type EgressTables = { pools: EgressPoolRow[]; ipStatus: Map<string, string> };

export async function egressTables(): Promise<EgressTables> {
  const [pools, states] = await Promise.all([
    prisma.egressPool.findMany({ select: { id: true, cidr: true, region: true, status: true, ptr: true } }),
    prisma.egressIpState.findMany({ select: { ip: true, status: true } }),
  ]);
  return { pools, ipStatus: new Map(states.map((state) => [state.ip, state.status])) };
}

export type EgressVerdict =
  | { ok: true; ip: string; range: string; name: string | null; region: string | null; poolId: string }
  | { ok: false; reason: "egress_not_configured" | "egress_quarantined"; detail: "no-address" | "address-quarantined" | "no-pool" | "pool-quarantined"; status?: string };

/**
 * May this worker send scan traffic, and from where? One rule for the claim, for the
 * fleet page and for the customer's queue text: a source address of its own, inside an
 * active egress pool, and neither the address nor the pool in quarantine. There is no
 * fallback to whatever address the machine happens to have (docs/EGRESS-PLAN.md).
 */
export function egressVerdict(worker: { egressIp: string | null; egressRange: string | null }, tables: EgressTables): EgressVerdict {
  const ip = (worker.egressIp || "").trim();
  if (!ip) return { ok: false, reason: "egress_not_configured", detail: "no-address" };
  const state = tables.ipStatus.get(ip);
  if (state && state !== "ACTIVE") return { ok: false, reason: "egress_quarantined", detail: "address-quarantined", status: state };
  const pool = tables.pools.find((item) => ipv4InCidr(ip, item.cidr)) ?? tables.pools.find((item) => item.cidr === worker.egressRange);
  if (!pool) return { ok: false, reason: "egress_not_configured", detail: "no-pool" };
  if (pool.status !== "ACTIVE") return { ok: false, reason: "egress_quarantined", detail: "pool-quarantined", status: pool.status };
  return { ok: true, ip, range: pool.cidr, name: pool.ptr, region: pool.region, poolId: pool.id };
}

/**
 * Scanners that are online for a customer: seen in the last two minutes AND able to be
 * handed a run right now. A worker that calls in but is switched off, has no usable
 * source address or sits on a quarantined address or pool starts nothing, so it does
 * not make the queue move and must not make the estimate look better.
 * The in-process demo worker sends no traffic and needs no address; it counts only
 * where it can run at all (DEMO_MODE on a local deployment).
 */
export async function liveWorkerCount(now = new Date()): Promise<number> {
  const seen = await prisma.worker.findMany({
    where: { status: { not: "DISABLED" }, lastSeenAt: { gte: new Date(now.getTime() - WORKER_LIVE_MS) } },
    select: { egressIp: true, egressRange: true, capabilities: true },
  });
  if (seen.length === 0) return 0;
  const tables = await egressTables();
  const demoAllowed = devFlag("DEMO_MODE");
  return seen.filter((worker) => {
    const capabilities = worker.capabilities;
    const demo = Boolean(capabilities) && typeof capabilities === "object" && !Array.isArray(capabilities) && (capabilities as Record<string, unknown>).demo === true;
    return demo ? demoAllowed : egressVerdict(worker, tables).ok;
  }).length;
}

/** The order in which runs are served. Used by the claim and by every position shown. */
export const QUEUE_ORDER = [{ queuedAt: "asc" as const }, { id: "asc" as const }];

// ------------------------------------------------------------------ holds

/** Open holds (contract D19) by what they cover. The value is the id of the hold. */
export type HoldIndex = { runs: Map<string, string>; users: Map<string, string>; hosts: Map<string, string> };

/** A hold on example.com also covers www.example.com, like a verification does. */
export function holdHost(host: string): string {
  return host.trim().toLowerCase().replace(/^www\./, "");
}

export async function holdIndex(): Promise<HoldIndex> {
  const flags = await prisma.abuseFlag.findMany({
    where: { status: "open" },
    select: { id: true, runId: true, userId: true, host: true },
    orderBy: { createdAt: "asc" },
  });
  const index: HoldIndex = { runs: new Map(), users: new Map(), hosts: new Map() };
  for (const flag of flags) {
    if (flag.runId && !index.runs.has(flag.runId)) index.runs.set(flag.runId, flag.id);
    if (flag.userId && !index.users.has(flag.userId)) index.users.set(flag.userId, flag.id);
    if (flag.host && !index.hosts.has(holdHost(flag.host))) index.hosts.set(holdHost(flag.host), flag.id);
  }
  return index;
}

/** The id of an open hold that covers this run, or null. */
export function holdFor(run: { id: string; userId: string; host: string }, index: HoldIndex): string | null {
  return index.runs.get(run.id) ?? index.users.get(run.userId) ?? index.hosts.get(holdHost(run.host)) ?? null;
}

// ------------------------------------------------------- duration history

const DAY_MS = 24 * 60 * 60_000;
let historyCache: { at: number; medians: Map<string, number> } | null = null;

/** Median duration per budget band in minutes: the seed, refined by the last 90 days. */
async function bandMedians(): Promise<Map<string, number>> {
  if (historyCache && Date.now() - historyCache.at < 5 * 60_000) return historyCache.medians;
  const finished = await prisma.run.findMany({
    where: {
      status: { in: ["COMPLETE", "PARTIAL"] },
      startedAt: { not: null },
      finishedAt: { gte: new Date(Date.now() - 90 * DAY_MS) },
      // The test of the shared demo account never ran here: its times say nothing about a real one.
      user: { OR: [{ email: null }, { email: { not: DEMO_EMAIL } }] },
    },
    select: { customerBudgetCents: true, startedAt: true, finishedAt: true },
    orderBy: { finishedAt: "desc" },
    take: 500,
  });
  const history = new Map<string, number[]>();
  for (const run of finished) {
    if (!run.startedAt || !run.finishedAt) continue;
    const minutes = (run.finishedAt.getTime() - run.startedAt.getTime()) / 60_000;
    const band = durationBand(run.customerBudgetCents).id;
    history.set(band, [...(history.get(band) ?? []), minutes]);
  }
  const medians = new Map<string, number>();
  for (const band of DURATION_BANDS) medians.set(band.id, medianDurationMinutes(band, history.get(band.id) ?? []));
  historyCache = { at: Date.now(), medians };
  return medians;
}

// --------------------------------------------------------------- snapshot

type LineRun = { id: string; userId: string; host: string; customerBudgetCents: number };

/** Why a queued run that is not held cannot start right now. */
export type QueueBlocker = "report-key" | "ownership-check";

export type QueueSnapshot = {
  /** Runs a worker can take, in the order it will take them. */
  line: LineRun[];
  /** Queued runs that are skipped because a hold covers them. */
  heldIds: Set<string>;
  /** Queued runs that are skipped for another reason, with that reason. */
  blocked: Map<string, QueueBlocker>;
  /** Runs a worker is busy with right now. */
  working: Array<{ id: string; customerBudgetCents: number }>;
  /** Live workers. Zero means the scanner is offline. */
  workers: number;
  medians: Map<string, number>;
};

let snapshotCache: { at: number; snapshot: Promise<QueueSnapshot> } | null = null;

async function loadSnapshot(): Promise<QueueSnapshot> {
  const [queued, working, holds, workers, medians] = await Promise.all([
    prisma.run.findMany({
      where: { status: "QUEUED" },
      orderBy: QUEUE_ORDER,
      select: { id: true, userId: true, host: true, customerBudgetCents: true, stopRequestedAt: true, ownershipRetrySince: true },
    }),
    prisma.run.findMany({
      where: { status: { in: ["RUNNING", "REPORTING"] } },
      select: { id: true, customerBudgetCents: true },
    }),
    holdIndex(),
    liveWorkerCount(),
    bandMedians(),
  ]);
  // Customers in the queue who have a report key. A run without one is skipped at the
  // claim (worker-service startGate), so it is not in anybody's way. The conditions are
  // those of activeReportKey() in report-bundle.ts, asked once for the whole queue.
  const owners = [...new Set(queued.map((run) => run.userId))];
  const keyed = owners.length
    ? await prisma.userKey.findMany({
        where: { userId: { in: owners }, revokedAt: null, encryptedPrivateKey: { not: null }, kdfSalt: { not: null }, kdfIters: { not: null } },
        select: { userId: true },
        distinct: ["userId"],
      })
    : [];
  const hasKey = new Set(keyed.map((key) => key.userId));

  const line: LineRun[] = [];
  const heldIds = new Set<string>();
  const blocked = new Map<string, QueueBlocker>();
  for (const run of queued) {
    if (run.stopRequestedAt || holdFor(run, holds)) heldIds.add(run.id);
    else if (!hasKey.has(run.userId)) blocked.set(run.id, "report-key");
    else if (run.ownershipRetrySince) blocked.set(run.id, "ownership-check");
    else line.push({ id: run.id, userId: run.userId, host: run.host, customerBudgetCents: run.customerBudgetCents });
  }
  return { line, heldIds, blocked, working, workers, medians };
}

/**
 * The line as it is now. Many viewers poll at once, so the answer is shared for two
 * seconds. Pass fresh: true when the caller has just changed the queue itself.
 */
export async function queueSnapshot(options: { fresh?: boolean } = {}): Promise<QueueSnapshot> {
  if (!options.fresh && snapshotCache && Date.now() - snapshotCache.at < 2_000) return snapshotCache.snapshot;
  const snapshot = loadSnapshot();
  snapshotCache = { at: Date.now(), snapshot };
  snapshot.catch(() => {
    if (snapshotCache?.snapshot === snapshot) snapshotCache = null;
  });
  return snapshot;
}

// ------------------------------------------------------------------- view

export type QueueView = {
  /**
   * in-line: waiting for its turn. held: paused for review. parked: waiting for a new
   * ownership proof. blocked: queued, but it cannot start until something is fixed.
   */
  state: "in-line" | "held" | "parked" | "blocked" | "none";
  /** What keeps a blocked run from starting. */
  blocker: QueueBlocker | null;
  position: number | null;
  /** Runs in the line. */
  total: number;
  /** Runs that are worked on before this one: those in front plus those a worker is busy with. */
  ahead: number;
  /** Live workers. */
  workers: number;
  eta: EtaWindow | null;
  /** "2 to 4.5 hours", or null when the run is next. */
  etaText: string | null;
};

const NOT_WAITING: QueueView = { state: "none", blocker: null, position: null, total: 0, ahead: 0, workers: 0, eta: null, etaText: null };

function medianFor(snapshot: QueueSnapshot, budgetCents: number): number {
  const band = durationBand(budgetCents);
  return snapshot.medians.get(band.id) ?? band.medianMinutes;
}

export function queueViewFrom(snapshot: QueueSnapshot, run: { id: string; status: string }): QueueView {
  if (run.status === "PENDING_VERIFICATION") return { ...NOT_WAITING, state: "parked", total: snapshot.line.length, workers: snapshot.workers };
  if (run.status !== "QUEUED") return NOT_WAITING;
  if (snapshot.heldIds.has(run.id)) return { ...NOT_WAITING, state: "held", total: snapshot.line.length, workers: snapshot.workers };
  const blocker = snapshot.blocked.get(run.id);
  if (blocker) return { ...NOT_WAITING, state: "blocked", blocker, total: snapshot.line.length, workers: snapshot.workers };
  const index = snapshot.line.findIndex((item) => item.id === run.id);
  if (index < 0) return { ...NOT_WAITING, state: "in-line", total: snapshot.line.length, workers: snapshot.workers };

  // Contract D14: ceil(ahead / workers) x median duration of the budget band. When the
  // runs ahead are in different bands, the median used is the average of their medians,
  // which is the same number whenever they share a band.
  const before = [...snapshot.line.slice(0, index), ...snapshot.working];
  const ahead = before.length;
  const medianMinutes = ahead === 0 ? 0 : before.reduce((sum, item) => sum + medianFor(snapshot, item.customerBudgetCents), 0) / ahead;
  const eta = etaWindow({ ahead, workers: snapshot.workers, medianMinutes });
  return {
    state: "in-line",
    blocker: null,
    position: index + 1,
    total: snapshot.line.length,
    ahead,
    workers: snapshot.workers,
    eta,
    etaText: formatWindow(eta),
  };
}

export async function queueViewForRun(run: { id: string; status: string }, options: { fresh?: boolean } = {}): Promise<QueueView> {
  if (run.status !== "QUEUED" && run.status !== "PENDING_VERIFICATION") return NOT_WAITING;
  let view = queueViewFrom(await queueSnapshot(options), run);
  // A run that was queued a moment ago may be missing from a shared snapshot.
  if (run.status === "QUEUED" && view.state === "in-line" && view.position === null && !options.fresh) {
    view = queueViewFrom(await queueSnapshot({ fresh: true }), run);
  }
  return view;
}

/** "45 minutes" in one language. `t` is scoped to queue.duration. */
function minutesIn(minutes: number, t: Translate): string {
  const { value, unit } = durationParts(Math.max(0, minutes));
  return t(unit, { value });
}

/**
 * The estimate of formatWindow() in one language: "2 to 4.5 hours". `t` is scoped to the queue namespace.
 * English gives exactly formatWindow()'s text. Null for a window of zero.
 */
export function etaTextIn(window: Pick<EtaWindow, "lowMinutes" | "highMinutes"> | null | undefined, t: Translate): string | null {
  if (!window || window.highMinutes <= 0) return null;
  const d: Translate = (key, values) => t(`duration.${key}`, values);
  const low = durationParts(window.lowMinutes);
  const high = durationParts(window.highMinutes);
  if (low.unit === high.unit) {
    if (low.value === high.value) return minutesIn(window.highMinutes, d);
    return d(`${high.unit}Range`, { low: low.value, value: high.value });
  }
  return d("range", { low: minutesIn(window.lowMinutes, d), high: minutesIn(window.highMinutes, d) });
}

/**
 * One sentence for the customer about where a waiting run stands. With `t` (scoped to the queue
 * namespace) in that language; without it the English text below.
 */
export function queueSentence(
  view: Pick<QueueView, "state" | "position" | "total" | "workers" | "etaText"> & { blocker?: QueueBlocker | null; eta?: EtaWindow | null },
  t?: Translate,
): string {
  if (t) {
    if (view.state === "held") return t("sentence.held");
    if (view.state === "parked") return t("sentence.parked");
    if (view.state === "blocked") return view.blocker === "report-key" ? t("sentence.blockedKey") : t("sentence.blockedProof");
    if (view.state !== "in-line" || view.position === null) return t("sentence.waiting");
    const place = t("sentence.place", { position: String(view.position), total: String(view.total) });
    if (view.workers === 0) return t("sentence.offline", { place });
    const eta = view.eta !== undefined ? etaTextIn(view.eta, t) : view.etaText;
    if (!eta) return t("sentence.soon", { place });
    return t("sentence.eta", { place, eta });
  }
  if (view.state === "held") return "This run is paused for a review by our abuse desk. It keeps its hold and is not charged while it waits.";
  if (view.state === "parked") return "This run waits for a new ownership proof of its domain. It keeps its place in the queue for 7 days.";
  if (view.state === "blocked") {
    return view.blocker === "report-key"
      ? "This run cannot start yet: there is no report passphrase on your account, and the report has to be sealed to it. Set a passphrase and the run starts by itself. Without one it is cancelled after 7 days, at no charge."
      : "We could not check the ownership proof of the domain just now and keep trying. The run keeps its place and starts when the check works again.";
  }
  if (view.state !== "in-line" || view.position === null) return "Waiting for a worker.";
  const place = `Position ${view.position} of ${view.total} in the queue.`;
  if (view.workers === 0) return `${place} Estimated start: not known while the scanner is offline. Your place is kept.`;
  if (!view.etaText) return `${place} Estimated start: as soon as the worker picks it up, usually within a minute.`;
  return `${place} Estimated start: in ${view.etaText}.`;
}
