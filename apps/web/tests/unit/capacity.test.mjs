// The worker pool capacity model and the ops alert decisions. Pure: no app, no database,
// no network and no clock of its own, so the whole file runs offline.
//
// The numbers are deliberately small in the formula tests (1000 byte runs) so the expected
// capacity is readable. The defaults are checked separately.

import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_HOST_RESERVE_BYTES,
  DEFAULT_RUN_MEMORY_BYTES,
  GIB,
  WORKER_SILENT_MS,
  alertDue,
  alertCooldownMs,
  capacityConfig,
  capacityTotals,
  decideOpsAlerts,
  sanitizeWorkerMetrics,
  workerCapacity,
  workerSilent,
} from "../../src/lib/capacity.ts";

const NOW = new Date("2026-12-14T10:00:00.000Z");
const CONFIG = { perRunBytes: 1000, reserveBytes: 500 };
const SEEN = new Date(NOW.getTime() - 10_000);

/** Sane host metrics: 8 CPUs, 32 GiB of memory, 20 GiB free, a light load. */
function metrics(over = {}) {
  return {
    cpuCount: 8,
    load1: 1.5,
    load5: 1.2,
    load15: 1,
    memTotalBytes: 32 * GIB,
    memAvailableBytes: 20 * GIB,
    uptimeSeconds: 86_400,
    ...over,
  };
}

function worker(over = {}) {
  return { id: "w1", name: "worker-one", status: "ONLINE", lastSeenAt: SEEN, capabilities: null, activeRuns: 0, ...over };
}

// -------------------------------------------------------------- sanitizer

test("sane metrics are accepted field by field", () => {
  const clean = sanitizeWorkerMetrics(metrics());
  assert.deepEqual(clean, metrics());
});

test("extra fields a newer worker sends are ignored", () => {
  const clean = sanitizeWorkerMetrics({ ...metrics(), processCount: 12, hostname: "worker-box" });
  assert.equal(clean.processCount, undefined);
  assert.equal(clean.hostname, undefined);
  assert.equal(clean.cpuCount, 8);
});

test("anything that is not an object of numbers is refused", () => {
  for (const raw of [null, undefined, "metrics", 42, [], [metrics()], true]) {
    assert.equal(sanitizeWorkerMetrics(raw), null, `refused: ${JSON.stringify(raw)}`);
  }
});

test("a missing field is refused", () => {
  for (const field of ["cpuCount", "load1", "load5", "load15", "memTotalBytes", "memAvailableBytes", "uptimeSeconds"]) {
    const broken = metrics();
    delete broken[field];
    assert.equal(sanitizeWorkerMetrics(broken), null, `refused without ${field}`);
  }
});

test("a number the portal cannot believe is refused", () => {
  const cases = [
    { cpuCount: 0 },
    { cpuCount: 1025 },
    { cpuCount: 2.5 },
    { cpuCount: "8" },
    { load1: -0.1 },
    { load5: -1 },
    { load15: Number.NaN },
    { load1: Number.POSITIVE_INFINITY },
    { memTotalBytes: 0 },
    { memTotalBytes: 1e15 + 1 },
    { memAvailableBytes: 0 },
    { memAvailableBytes: 1e16 },
    { uptimeSeconds: -5 },
    { uptimeSeconds: Number.NaN },
  ];
  for (const broken of cases) {
    assert.equal(sanitizeWorkerMetrics(metrics(broken)), null, `refused: ${JSON.stringify(broken)}`);
  }
});

// -------------------------------------------------------------- environment

test("the two memory numbers have their documented defaults", () => {
  const config = capacityConfig({});
  assert.equal(config.perRunBytes, DEFAULT_RUN_MEMORY_BYTES);
  assert.equal(config.reserveBytes, DEFAULT_HOST_RESERVE_BYTES);
  assert.equal(DEFAULT_RUN_MEMORY_BYTES, 3 * GIB);
  assert.equal(DEFAULT_HOST_RESERVE_BYTES, 4 * GIB);
});

test("the environment overrides its numbers, and nonsense falls back to the default", () => {
  assert.deepEqual(capacityConfig({ HMW_RUN_MEMORY_BYTES: "2048", HMW_HOST_RESERVE_BYTES: "1024" }), { perRunBytes: 2048, reserveBytes: 1024 });
  assert.deepEqual(capacityConfig({ HMW_RUN_MEMORY_BYTES: "1.9" }), { perRunBytes: 1, reserveBytes: DEFAULT_HOST_RESERVE_BYTES });
  assert.deepEqual(capacityConfig({ HMW_RUN_MEMORY_BYTES: "-5", HMW_HOST_RESERVE_BYTES: "-1" }), {
    perRunBytes: DEFAULT_RUN_MEMORY_BYTES,
    reserveBytes: DEFAULT_HOST_RESERVE_BYTES,
  });
  // A host reserve of zero is a real choice (a dedicated machine); a per-run size of zero is not.
  assert.equal(capacityConfig({ HMW_HOST_RESERVE_BYTES: "0" }).reserveBytes, 0);
  assert.equal(capacityConfig({ HMW_RUN_MEMORY_BYTES: "0" }).perRunBytes, DEFAULT_RUN_MEMORY_BYTES);
});

// -------------------------------------------------------- per-worker capacity

test("a worker with memory to spare gets its declared limit", () => {
  const row = workerCapacity(worker({ capabilities: { maxConcurrentRuns: 2 } }), metrics(), CONFIG);
  assert.deepEqual(row, { limit: 2, capacity: 2, freeSlots: 2, verdict: "healthy" });
});

test("memory below the declared limit lowers the capacity and makes the worker capacity short", () => {
  // 3500 - 500 reserve = 3000, three runs of 1000 bytes: three slots, but four are declared.
  const row = workerCapacity(worker({ capabilities: { maxConcurrentRuns: 4 } }), metrics({ memAvailableBytes: 3500 }), CONFIG);
  assert.equal(row.limit, 4);
  assert.equal(row.capacity, 3);
  assert.equal(row.verdict, "capacity short");
});

test("free slots are the host capacity minus the runs the worker holds now", () => {
  const row = workerCapacity(worker({ capabilities: { maxConcurrentRuns: 4 }, activeRuns: 2 }), metrics({ memAvailableBytes: 3500 }), CONFIG);
  assert.deepEqual([row.capacity, row.freeSlots, row.verdict], [3, 1, "capacity short"]);
});

test("a worker at its capacity has no free slot and is capacity short", () => {
  const row = workerCapacity(worker({ capabilities: { maxConcurrentRuns: 2 }, activeRuns: 2 }), metrics(), CONFIG);
  assert.deepEqual([row.capacity, row.freeSlots, row.verdict], [2, 0, "capacity short"]);
});

test("a host above 90 percent load takes no run", () => {
  const row = workerCapacity(worker({ capabilities: { maxConcurrentRuns: 4 } }), metrics({ load1: 7.5, load5: 7, load15: 6 }), CONFIG);
  assert.deepEqual(row, { limit: 4, capacity: 0, freeSlots: 0, verdict: "host pressure" });
});

test("a host with less than one run of memory takes no run", () => {
  const row = workerCapacity(worker(), metrics({ memAvailableBytes: 999 }), CONFIG);
  assert.deepEqual(row, { limit: 1, capacity: 0, freeSlots: 0, verdict: "host pressure" });
});

test("a worker that sends no metrics keeps its declared limit instead of looking dead", () => {
  const row = workerCapacity(worker({ capabilities: { maxConcurrentRuns: 3 } }), null, CONFIG);
  assert.deepEqual(row, { limit: 3, capacity: 3, freeSlots: 3, verdict: "healthy" });
  const busy = workerCapacity(worker({ capabilities: { maxConcurrentRuns: 1 }, activeRuns: 1 }), undefined, CONFIG);
  assert.deepEqual([busy.capacity, busy.freeSlots, busy.verdict], [1, 0, "capacity short"]);
});

test("a nonsense concurrency declaration means one run at a time", () => {
  for (const value of [0, -1, 9, 2.5, "2", null]) {
    assert.equal(workerCapacity(worker({ capabilities: { maxConcurrentRuns: value } }), metrics(), CONFIG).limit, 1);
  }
  assert.equal(workerCapacity(worker({ capabilities: 3 }), metrics(), CONFIG).limit, 1);
  assert.equal(workerCapacity(worker(), metrics(), CONFIG).limit, 1);
});

// ---------------------------------------------------------------- pool totals

test("the totals sum the live workers and report a healthy pool", () => {
  const workers = [worker(), worker({ id: "w2", name: "worker-two" })];
  const totals = capacityTotals(workers, new Map(), 0, { now: NOW, config: CONFIG });
  assert.deepEqual(totals, { slots: 2, active: 0, queued: 0, free: 2, verdict: "healthy" });
});

test("active runs come off the free slots, and a queue larger than them is capacity short", () => {
  const workers = [worker({ activeRuns: 1 }), worker({ id: "w2", name: "worker-two" })];
  const busy = capacityTotals(workers, new Map(), 1, { now: NOW, config: CONFIG });
  assert.deepEqual(busy, { slots: 2, active: 1, queued: 1, free: 1, verdict: "healthy" });
  const short = capacityTotals(workers, new Map(), 3, { now: NOW, config: CONFIG });
  assert.deepEqual([short.slots, short.active, short.free, short.verdict], [2, 1, 1, "capacity short"]);
});

test("a worker that went quiet adds no slots and the pool verdict says worker down", () => {
  const workers = [worker({ lastSeenAt: SEEN }), worker({ id: "w2", name: "worker-two", lastSeenAt: new Date(NOW.getTime() - WORKER_SILENT_MS - 1) })];
  const totals = capacityTotals(workers, new Map(), 0, { now: NOW, config: CONFIG });
  assert.deepEqual(totals, { slots: 1, active: 0, queued: 0, free: 1, verdict: "worker down" });
});

test("a pool where nobody calls in is worker down, not healthy", () => {
  const workers = [worker({ status: "OFFLINE", lastSeenAt: new Date(NOW.getTime() - 60 * 60_000) })];
  const totals = capacityTotals(workers, new Map(), 0, { now: NOW, config: CONFIG });
  assert.deepEqual([totals.slots, totals.verdict], [0, "worker down"]);
});

test("a disabled worker is not part of the pool", () => {
  const workers = [worker(), worker({ id: "w2", name: "worker-two", status: "DISABLED", activeRuns: 0 })];
  const totals = capacityTotals(workers, new Map(), 0, { now: NOW, config: CONFIG });
  assert.deepEqual(totals, { slots: 1, active: 0, queued: 0, free: 1, verdict: "healthy" });
});

test("host pressure on a live worker wins over a full queue", () => {
  const workers = [worker(), worker({ id: "w2", name: "worker-two" })];
  const measured = new Map([
    ["w1", metrics()],
    ["w2", metrics({ load1: 8, load5: 8, load15: 8 })],
  ]);
  const totals = capacityTotals(workers, measured, 5, { now: NOW, config: CONFIG });
  assert.deepEqual([totals.slots, totals.free, totals.verdict], [1, 1, "host pressure"]);
});

test("an empty pool with waiting runs is capacity short, not down", () => {
  const totals = capacityTotals([], new Map(), 4, { now: NOW, config: CONFIG });
  assert.deepEqual(totals, { slots: 0, active: 0, queued: 4, free: 0, verdict: "capacity short" });
});

test("the metrics can be passed as a plain object as well", () => {
  const totals = capacityTotals([worker()], { w1: metrics({ load1: 8 }) }, 0, { now: NOW, config: CONFIG });
  assert.equal(totals.verdict, "host pressure");
});

test("workerSilent is about ONLINE workers that stopped calling in", () => {
  assert.equal(workerSilent(worker(), NOW), false);
  assert.equal(workerSilent(worker({ lastSeenAt: new Date(NOW.getTime() - WORKER_SILENT_MS - 1) }), NOW), true);
  assert.equal(workerSilent(worker({ lastSeenAt: null }), NOW), true);
  assert.equal(workerSilent(worker({ status: "OFFLINE", lastSeenAt: null }), NOW), false);
  assert.equal(workerSilent(worker({ status: "DISABLED", lastSeenAt: null }), NOW), false);
});

// ------------------------------------------------------------------- alerts

function decision(over = {}) {
  return decideOpsAlerts({
    workers: [worker()],
    metricsByWorker: new Map([["w1", metrics()]]),
    queuedRuns: 0,
    capacityShortSince: null,
    now: NOW,
    config: CONFIG,
    ...over,
  });
}

test("a healthy pool has no incident and no capacity clock", () => {
  const result = decision();
  assert.deepEqual(result.incidents, []);
  assert.equal(result.capacityShortSince, null);
  assert.equal(result.totals.verdict, "healthy");
});

test("a silent worker is an incident that names it", () => {
  const result = decision({ workers: [worker({ lastSeenAt: new Date(NOW.getTime() - 4 * 60_000) })] });
  assert.equal(result.incidents.length, 1);
  const [incident] = result.incidents;
  assert.equal(incident.kind, "worker-silent");
  assert.deepEqual(incident.workers, ["worker-one"]);
  assert.match(incident.detail, /worker-one/);
  assert.match(incident.detail, /4 minutes/);
  assert.ok(incident.advice.length > 0);
});

test("a worker that never called in is silent too", () => {
  const result = decision({ workers: [worker({ lastSeenAt: null })] });
  assert.equal(result.incidents[0].kind, "worker-silent");
  assert.match(result.incidents[0].detail, /never/);
});

test("a quiet worker that is not ONLINE is not an alert", () => {
  const result = decision({ workers: [worker({ status: "OFFLINE", lastSeenAt: new Date(NOW.getTime() - 60 * 60_000) })] });
  assert.deepEqual(result.incidents.filter((incident) => incident.kind === "worker-silent"), []);
});

test("memory below one and a half runs is host pressure", () => {
  const result = decision({ metricsByWorker: new Map([["w1", metrics({ memAvailableBytes: 1200 })]]) });
  assert.equal(result.incidents.length, 1);
  assert.equal(result.incidents[0].kind, "host-pressure");
  assert.deepEqual(result.incidents[0].workers, ["worker-one"]);
  assert.match(result.incidents[0].detail, /RAM available/);
});

test("load above 90 percent of the CPUs is host pressure", () => {
  const result = decision({ metricsByWorker: new Map([["w1", metrics({ load1: 8 })]]) });
  assert.equal(result.incidents[0].kind, "host-pressure");
});

test("host pressure is not reported for a worker that stopped calling in", () => {
  const result = decision({
    workers: [worker({ lastSeenAt: new Date(NOW.getTime() - 10 * 60_000) })],
    metricsByWorker: new Map([["w1", metrics({ memAvailableBytes: 100 })]]),
  });
  assert.deepEqual(result.incidents.map((incident) => incident.kind), ["worker-silent"]);
});

test("a queue over the free slots starts the 15 minute clock but does not alert yet", () => {
  const result = decision({ queuedRuns: 5 });
  assert.deepEqual(result.incidents, []);
  assert.ok(result.capacityShortSince instanceof Date);
  assert.equal(result.capacityShortSince.getTime(), NOW.getTime());
});

test("the clock is kept while the condition holds", () => {
  const since = new Date(NOW.getTime() - 10 * 60_000);
  const result = decision({ queuedRuns: 5, capacityShortSince: since });
  assert.deepEqual(result.incidents, []);
  assert.equal(result.capacityShortSince.getTime(), since.getTime());
});

test("after 15 minutes over capacity the capacity incident is raised", () => {
  const since = new Date(NOW.getTime() - 20 * 60_000);
  const result = decision({ queuedRuns: 5, capacityShortSince: since });
  const incident = result.incidents.find((item) => item.kind === "capacity-short");
  assert.ok(incident, "the capacity incident is raised");
  assert.equal(incident.queued, 5);
  assert.equal(incident.free, 1);
  assert.match(incident.detail, /5 queued runs/);
  assert.match(incident.detail, /15 minutes/);
  assert.equal(result.capacityShortSince.getTime(), since.getTime(), "the clock keeps counting");
});

test("the clock is cleared when the queue fits again", () => {
  const result = decision({ queuedRuns: 0, capacityShortSince: new Date(NOW.getTime() - 60 * 60_000) });
  assert.equal(result.capacityShortSince, null);
  assert.deepEqual(result.incidents, []);
});

test("cooldowns follow the incident kind and can be injected", () => {
  const now = new Date("2026-12-14T12:00:00.000Z");
  const minutes = (count) => new Date(now.getTime() - count * 60_000);
  assert.equal(alertCooldownMs("worker-silent"), 30 * 60_000);
  assert.equal(alertCooldownMs("host-pressure"), 30 * 60_000);
  assert.equal(alertCooldownMs("capacity-short"), 60 * 60_000);
  assert.equal(alertDue("worker-silent", null, now), true);
  assert.equal(alertDue("worker-silent", minutes(10), now), false);
  assert.equal(alertDue("worker-silent", minutes(30), now), true);
  assert.equal(alertDue("capacity-short", minutes(45), now), false);
  assert.equal(alertDue("capacity-short", minutes(60), now), true);
  assert.equal(alertDue("worker-silent", minutes(6), now, 5 * 60_000), true);
  assert.equal(alertDue("worker-silent", minutes(4), now, 5 * 60_000), false);
});
