// Capacity model for the worker pool: what the host can take now, what the queue needs,
// and when the owner should be alerted. Pure numbers and dates only: no database and no
// Next.js imports, so tests/unit/capacity.test.mjs can load it offline.
//
// Inputs are the host metrics a worker sends with every claim and heartbeat
// (worker/host-metrics.mjs) and the Worker row the portal stores. Metrics are validated by
// sanitizeWorkerMetrics() before anything is stored, and again when they are read, so a
// worker that sends nothing (an older worker) or nonsense is tolerated: its capacity falls
// back to its declared maxConcurrentRuns.
//
// The capacity formula per worker is:
//
//   capacity = min(capabilities.maxConcurrentRuns ?? 1, floor((memAvailableBytes - reserve) / perRun))
//
// with two hard zeros: no slot below one run of memory, and no slot while the load is above
// 90 percent of the CPU count. The pool totals are the sum of the live workers. The verdict
// value is one of "healthy", "capacity short", "worker down" and "host pressure".

/** One GiB in bytes. */
export const GIB = 1024 ** 3;

/** Memory one run is assumed to use. Override with HMW_RUN_MEMORY_BYTES. */
export const DEFAULT_RUN_MEMORY_BYTES = 3 * GIB;

/** Memory the host keeps for the OS, the portal and everything that is not a run. Override with HMW_HOST_RESERVE_BYTES. */
export const DEFAULT_HOST_RESERVE_BYTES = 4 * GIB;

/** A worker that called in within this window counts as live and its slots count for the pool. */
export const WORKER_SILENT_MS = 3 * 60_000;

/** The queue must be over the free slots for this long before the capacity alert goes out. */
export const CAPACITY_SHORT_HOLD_MS = 15 * 60_000;

/** Above this load per CPU a host counts as under pressure. */
export const LOAD_PRESSURE_FACTOR = 0.9;

/** A host is under memory pressure when less than this many runs of memory are available. */
export const MEMORY_PRESSURE_RUNS = 1.5;

/** The validated host metrics. Every field is a finite number in a sane range. */
export type HostMetrics = {
  cpuCount: number;
  load1: number;
  load5: number;
  load15: number;
  memTotalBytes: number;
  memAvailableBytes: number;
  uptimeSeconds: number;
};

/** The two memory numbers the capacity formula reads. Read from the environment by capacityConfig(). */
export type CapacityConfig = {
  perRunBytes: number;
  reserveBytes: number;
};

/** What a worker is worth to the pool right now, in one word. */
export type CapacityVerdict = "healthy" | "capacity short" | "worker down" | "host pressure";

/** A worker as the capacity view reads it. It is the Worker row plus the runs it holds now. */
export type CapacityWorker = {
  id: string;
  name: string;
  status: string;
  lastSeenAt?: Date | null;
  capabilities?: unknown;
  /** Runs this worker holds right now (RUNNING or REPORTING). */
  activeRuns?: number;
};

/** One worker's capacity. `capacity` is the host maximum, `freeSlots` what is left of it now. */
export type WorkerCapacity = {
  limit: number;
  capacity: number;
  freeSlots: number;
  verdict: CapacityVerdict;
};

/** The whole pool. `free` is what can be handed out now, `queued` what is waiting for a slot. */
export type CapacityTotals = {
  slots: number;
  active: number;
  queued: number;
  free: number;
  verdict: CapacityVerdict;
};

/** A metrics lookup by worker id: the admin page and the alert job both build one. */
export type MetricsByWorker =
  | ReadonlyMap<string, HostMetrics | null | undefined>
  | Record<string, HostMetrics | null | undefined>;

const MAX_CPU_COUNT = 1024;
const MAX_MEMORY_BYTES = 1e15;
/** Same bound as the claim in worker-service.ts: a worker declares one to eight concurrent runs. */
const MAX_DECLARED_RUNS = 8;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * The metrics a worker sent, or null when they cannot be believed. Rejected as nonsense:
 * a non-object, a missing or non-finite field, a CPU count of 0 or above 1024, a memory
 * size of 0 or above 1e15 bytes, a negative load and a negative uptime. Extra fields are
 * ignored, so an old worker that sends more numbers still counts.
 */
export function sanitizeWorkerMetrics(raw: unknown): HostMetrics | null {
  if (!isRecord(raw)) return null;
  const cpuCount = raw.cpuCount;
  if (typeof cpuCount !== "number" || !Number.isInteger(cpuCount) || cpuCount < 1 || cpuCount > MAX_CPU_COUNT) return null;
  const load1 = finiteNumber(raw.load1);
  const load5 = finiteNumber(raw.load5);
  const load15 = finiteNumber(raw.load15);
  if (load1 === null || load5 === null || load15 === null) return null;
  if (load1 < 0 || load5 < 0 || load15 < 0) return null;
  const memTotalBytes = finiteNumber(raw.memTotalBytes);
  const memAvailableBytes = finiteNumber(raw.memAvailableBytes);
  if (memTotalBytes === null || memAvailableBytes === null) return null;
  if (memTotalBytes <= 0 || memTotalBytes > MAX_MEMORY_BYTES) return null;
  if (memAvailableBytes <= 0 || memAvailableBytes > MAX_MEMORY_BYTES) return null;
  const uptimeSeconds = finiteNumber(raw.uptimeSeconds);
  if (uptimeSeconds === null || uptimeSeconds < 0) return null;
  return { cpuCount, load1, load5, load15, memTotalBytes, memAvailableBytes, uptimeSeconds };
}

function envBytes(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}

/**
 * The memory numbers from the environment. Injectable for tests. A missing or invalid
 * value falls back to its default, and a per-run size of zero is refused (it would divide
 * the formula by zero).
 */
export function capacityConfig(env: Record<string, string | undefined> = process.env): CapacityConfig {
  const perRunBytes = envBytes(env.HMW_RUN_MEMORY_BYTES, DEFAULT_RUN_MEMORY_BYTES);
  return {
    perRunBytes: perRunBytes > 0 ? perRunBytes : DEFAULT_RUN_MEMORY_BYTES,
    reserveBytes: envBytes(env.HMW_HOST_RESERVE_BYTES, DEFAULT_HOST_RESERVE_BYTES),
  };
}

function declaredLimit(capabilities: unknown): number {
  const raw = isRecord(capabilities) ? capabilities.maxConcurrentRuns : null;
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= MAX_DECLARED_RUNS ? raw : 1;
}

function activeRunsOf(worker: CapacityWorker): number {
  const value = worker.activeRuns ?? 0;
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/** True when this worker called in within the silence window. */
export function workerLive(worker: { lastSeenAt?: Date | null }, now: Date): boolean {
  if (!worker.lastSeenAt) return false;
  return now.getTime() - worker.lastSeenAt.getTime() <= WORKER_SILENT_MS;
}

/** True when the portal expects this worker to be calling in and it is not. */
export function workerSilent(worker: { status: string; lastSeenAt?: Date | null }, now: Date): boolean {
  return worker.status === "ONLINE" && !workerLive(worker, now);
}

/** True when the host is too loaded or too low on memory to start another run. */
export function hostPressure(metrics: HostMetrics, config: CapacityConfig = capacityConfig()): boolean {
  return metrics.memAvailableBytes < config.perRunBytes || metrics.load1 > metrics.cpuCount * LOAD_PRESSURE_FACTOR;
}

/** True when the host is close to the edge: memory for less than 1.5 runs, or load above 90 percent of the CPUs. */
export function hostPressureAlert(metrics: HostMetrics, config: CapacityConfig = capacityConfig()): boolean {
  return metrics.memAvailableBytes < Math.round(config.perRunBytes * MEMORY_PRESSURE_RUNS) || metrics.load1 > metrics.cpuCount * LOAD_PRESSURE_FACTOR;
}

function isMetricsMap(value: MetricsByWorker): value is ReadonlyMap<string, HostMetrics | null | undefined> {
  return typeof (value as ReadonlyMap<string, HostMetrics | null | undefined>).get === "function";
}

function metricsFor(metricsByWorker: MetricsByWorker, workerId: string): HostMetrics | null {
  const value = isMetricsMap(metricsByWorker) ? metricsByWorker.get(workerId) : metricsByWorker[workerId];
  return value ?? null;
}

/**
 * What this worker can take right now. With no metrics (an older worker) the declared limit
 * is used unchanged: the portal shows the numbers it has and never invents host pressure.
 * The verdict is "host pressure" when no run may start for load or memory, "capacity short"
 * when the host cannot reach the declared limit or the worker has no free slot, else "healthy".
 */
export function workerCapacity(
  worker: CapacityWorker,
  metrics: HostMetrics | null | undefined,
  config: CapacityConfig = capacityConfig(),
): WorkerCapacity {
  const limit = declaredLimit(worker.capabilities);
  const active = activeRunsOf(worker);
  if (!metrics) {
    const capacity = limit;
    return { limit, capacity, freeSlots: Math.max(0, capacity - active), verdict: active >= capacity ? "capacity short" : "healthy" };
  }
  if (hostPressure(metrics, config)) return { limit, capacity: 0, freeSlots: 0, verdict: "host pressure" };
  const byMemory = Math.floor(Math.max(0, metrics.memAvailableBytes - config.reserveBytes) / config.perRunBytes);
  const capacity = Math.max(0, Math.min(limit, byMemory));
  const freeSlots = Math.max(0, capacity - active);
  const verdict: CapacityVerdict = capacity < limit || freeSlots === 0 ? "capacity short" : "healthy";
  return { limit, capacity, freeSlots, verdict };
}

/**
 * The pool as a whole. Only workers that called in within the silence window add slots; a
 * worker whose status is ONLINE but which went quiet is counted as down and adds none (the
 * runs it still holds stay in `active` until the stop or lease machinery takes them back).
 * The verdict is, in order: "worker down" when a worker is silent (or the whole pool is
 * offline while runs wait), "host pressure" when a live host is at the edge, "capacity
 * short" when the queue is larger than the free slots, else "healthy".
 */
export function capacityTotals(
  workers: CapacityWorker[],
  metricsByWorker: MetricsByWorker,
  queuedRuns: number,
  options: { now?: Date; config?: CapacityConfig } = {},
): CapacityTotals {
  const now = options.now ?? new Date();
  const config = options.config ?? capacityConfig();
  const queued = Number.isFinite(queuedRuns) ? Math.max(0, Math.floor(queuedRuns)) : 0;
  let slots = 0;
  let active = 0;
  let live = 0;
  let silent = 0;
  let registered = 0;
  let pressured = false;
  for (const worker of workers) {
    active += activeRunsOf(worker);
    if (worker.status === "DISABLED") continue;
    registered += 1;
    if (!workerLive(worker, now)) {
      if (worker.status === "ONLINE") silent += 1;
      continue;
    }
    const row = workerCapacity(worker, metricsFor(metricsByWorker, worker.id), config);
    live += 1;
    slots += row.capacity;
    if (row.verdict === "host pressure") pressured = true;
  }
  const free = Math.max(0, slots - active);
  const capacityShort = queued > free;
  let verdict: CapacityVerdict = "healthy";
  if (silent > 0 || (registered > 0 && live === 0)) verdict = "worker down";
  else if (pressured) verdict = "host pressure";
  else if (capacityShort) verdict = "capacity short";
  return { slots, active, queued, free, verdict };
}

// ------------------------------------------------------------------ alerts
//
// The alert job (src/lib/ops-alerts.ts) reads the pool, calls decideOpsAlerts() and mails
// one plain-text message per incident kind. Everything that decides is pure and tested;
// the job only reads and writes the Setting rows that hold the cooldown and the clock.

export type OpsIncidentKind = "worker-silent" | "capacity-short" | "host-pressure";

/** How often the same incident kind may mail again. */
export const OPS_ALERT_COOLDOWN_MS: Record<OpsIncidentKind, number> = {
  "worker-silent": 30 * 60_000,
  "capacity-short": 60 * 60_000,
  "host-pressure": 30 * 60_000,
};

/** An incident that is in effect. The job turns each one into one mail per recipient. */
export type OpsIncident = {
  kind: OpsIncidentKind;
  /** Workers the incident names; empty for a pool-wide shortfall. */
  workers: string[];
  /** Queued runs at the moment of the decision. */
  queued: number;
  /** Free slots at the moment of the decision. */
  free: number;
  /** One line with the numbers, in English like the other ops mail. */
  detail: string;
  /** One line of what to do. */
  advice: string;
};

export type OpsAlertInput = {
  workers: CapacityWorker[];
  metricsByWorker: MetricsByWorker;
  queuedRuns: number;
  /** The moment the queue first exceeded the free slots (Setting), or null when it did not. */
  capacityShortSince?: Date | null;
  now: Date;
  config?: CapacityConfig;
};

export type OpsAlertDecision = {
  totals: CapacityTotals;
  incidents: OpsIncident[];
  /** What to store as the capacity-short clock: a Date while the condition holds, null when it is over. */
  capacityShortSince: Date | null;
};

function gib(bytes: number): string {
  return (bytes / GIB).toFixed(1);
}

function minutesSince(date: Date | null | undefined, now: Date): number {
  if (!date) return 0;
  return Math.max(0, Math.round((now.getTime() - date.getTime()) / 60_000));
}

/**
 * Which incidents are in effect now. The capacity-short incident only appears after the
 * queue has been over the free slots for CAPACITY_SHORT_HOLD_MS, and `capacityShortSince`
 * tells the caller what to keep: a new Date when the condition just started, the same Date
 * while it holds, null once it is over. A worker that is silent is reported even when no
 * run is waiting: a dead worker is worth a mail on its own.
 */
export function decideOpsAlerts(input: OpsAlertInput): OpsAlertDecision {
  const { now } = input;
  const config = input.config ?? capacityConfig();
  const totals = capacityTotals(input.workers, input.metricsByWorker, input.queuedRuns, { now, config });
  const incidents: OpsIncident[] = [];

  // (a) A worker the portal expects to see has gone quiet.
  const silent = input.workers.filter((worker) => workerSilent(worker, now));
  if (silent.length > 0) {
    const notes = silent.map((worker) => `${worker.name} (last heartbeat ${worker.lastSeenAt ? `${minutesSince(worker.lastSeenAt, now)} minutes ago` : "never"})`);
    incidents.push({
      kind: "worker-silent",
      workers: silent.map((worker) => worker.name),
      queued: totals.queued,
      free: totals.free,
      detail: `No heartbeat for more than ${Math.round(WORKER_SILENT_MS / 60_000)} minutes: ${notes.join(", ")}.`,
      advice: "Check the host and the worker service, then restart the stopped instance; the remaining workers keep serving the queue.",
    });
  }

  // (c) A live host is close to the edge, before it stops taking runs.
  const pressureNotes: string[] = [];
  const pressureNames: string[] = [];
  for (const worker of input.workers) {
    if (worker.status === "DISABLED" || !workerLive(worker, now)) continue;
    const metrics = metricsFor(input.metricsByWorker, worker.id);
    if (!metrics || !hostPressureAlert(metrics, config)) continue;
    pressureNames.push(worker.name);
    pressureNotes.push(
      `${worker.name} (load1 ${metrics.load1.toFixed(2)} on ${metrics.cpuCount} CPUs, RAM available ${gib(metrics.memAvailableBytes)} of ${gib(metrics.memTotalBytes)} GiB)`,
    );
  }
  if (pressureNames.length > 0) {
    incidents.push({
      kind: "host-pressure",
      workers: pressureNames,
      queued: totals.queued,
      free: totals.free,
      detail: `Host pressure: ${pressureNotes.join("; ")}. The threshold is load1 above ${LOAD_PRESSURE_FACTOR * 100} percent of the CPU count or less than ${MEMORY_PRESSURE_RUNS} runs of free memory.`,
      advice: "Free memory or stop the concurrent scans on the host; runs are refused while pressure stays this high.",
    });
  }

  // (b) The queue has been over the free slots for a while.
  const overCapacity = totals.queued > totals.free;
  const capacityShortSince = overCapacity ? (input.capacityShortSince ?? now) : null;
  const heldMs = capacityShortSince ? now.getTime() - capacityShortSince.getTime() : 0;
  if (capacityShortSince && overCapacity && heldMs >= CAPACITY_SHORT_HOLD_MS) {
    incidents.push({
      kind: "capacity-short",
      workers: [],
      queued: totals.queued,
      free: totals.free,
      detail: `${totals.queued} queued runs against ${totals.free} free slots (${totals.slots} slots, ${totals.active} active) for more than ${Math.round(CAPACITY_SHORT_HOLD_MS / 60_000)} minutes.`,
      advice: "Add a worker instance on the host (docs/OPS-CAPACITY.md) or let the queue drain; a slot appears when a run ends.",
    });
  }

  return { totals, incidents, capacityShortSince };
}

/** How long one incident kind is quiet after a mail. */
export function alertCooldownMs(kind: OpsIncidentKind): number {
  return OPS_ALERT_COOLDOWN_MS[kind];
}

/** True when this incident kind may mail now: never mailed, or its cooldown is over. */
export function alertDue(kind: OpsIncidentKind, lastSentAt: Date | null | undefined, now: Date, cooldownMs: number = alertCooldownMs(kind)): boolean {
  if (!lastSentAt) return true;
  return now.getTime() - lastSentAt.getTime() >= cooldownMs;
}
