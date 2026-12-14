// Background jobs that keep promises nobody is waiting on: mail retries,
// stuck runs, credit expiry, lapsed verifications, retention, abuse deadlines,
// account deletions after their cooling-off period.
//
// Each job is an exported async function in the module that owns the feature.
// A job must be safe to run twice at once and safe to run on two instances:
// claim rows atomically, never assume you are alone.
//
// Two ways to run them:
//   - in process, on a timer, started from instrumentation.ts
//   - from outside, POST /api/internal/jobs/<name> with the cron secret
// Set an interval to 0 to switch one job off, or SCHEDULER_DISABLED=1 for all of them.
//
// Every run that actually ran (not "busy" or "not built") is recorded in the Setting
// table as job:<name>:lastRun, so the console can say when a job last ran and whether
// it worked. A record that cannot be written is logged and never fails the job.

import type { Prisma } from "@prisma/client";

type JobModule = Record<string, unknown>;

type JobSpec = {
  /** What it does, for logs and the admin console. */
  label: string;
  load: () => Promise<JobModule>;
  /** Name of the exported function. A missing export means the job is not built yet and is skipped. */
  fn: string;
  intervalEnv: string;
  defaultMs: number;
};

const MINUTE = 60_000;

export const JOBS = {
  email: {
    label: "Send and retry queued mail",
    load: () => import("@/lib/email-sender"),
    fn: "runEmailJobs",
    intervalEnv: "EMAIL_FLUSH_INTERVAL_MS",
    defaultMs: 30_000,
  },
  runs: {
    label: "Recover stuck runs and enforce stop orders",
    load: () => import("@/lib/run-lifecycle"),
    fn: "reconcileRuns",
    intervalEnv: "RUN_RECONCILE_INTERVAL_MS",
    defaultMs: MINUTE,
  },
  credits: {
    label: "Expire prepaid credit",
    load: () => import("@/lib/wallet"),
    fn: "expireCreditLots",
    intervalEnv: "CREDIT_EXPIRY_INTERVAL_MS",
    defaultMs: 60 * MINUTE,
  },
  verification: {
    label: "Expire lapsed domain verifications",
    load: () => import("@/lib/verification"),
    fn: "runVerificationJobs",
    intervalEnv: "VERIFICATION_SWEEP_INTERVAL_MS",
    defaultMs: 60 * MINUTE,
  },
  retention: {
    label: "Remove expired codes, request logs past 90 days and orphaned files",
    load: () => import("@/lib/retention"),
    fn: "runRetention",
    intervalEnv: "RETENTION_INTERVAL_MS",
    defaultMs: 6 * 60 * MINUTE,
  },
  abuse: {
    label: "Tell the abuse desk about new tickets and nearing deadlines",
    load: () => import("@/lib/abuse-alerts"),
    fn: "runAbuseJobs",
    intervalEnv: "ABUSE_ALERT_INTERVAL_MS",
    defaultMs: 5 * MINUTE,
  },
  opsAlerts: {
    label: "Mail the operations desk when the worker pool runs out of capacity or a worker stops",
    load: () => import("@/lib/ops-alerts"),
    fn: "runOpsAlertJob",
    intervalEnv: "OPS_ALERT_INTERVAL_MS",
    defaultMs: 5 * MINUTE,
  },
  accounts: {
    label: "Complete account deletions after their 7 days of cooling-off",
    load: () => import("@/lib/account-deletion"),
    fn: "runAccountDeletionJobs",
    intervalEnv: "ACCOUNT_DELETION_INTERVAL_MS",
    defaultMs: 60 * MINUTE,
  },
} satisfies Record<string, JobSpec>;

export type JobName = keyof typeof JOBS;

export function isJobName(value: string): value is JobName {
  return Object.prototype.hasOwnProperty.call(JOBS, value);
}

export type JobResult =
  | { job: JobName; ran: true; ms: number; result: unknown }
  | { job: JobName; ran: false; reason: "not-built" | "busy" | "error"; error?: string };

const running = new Set<JobName>();

/** Who started a run: the in-process timer, or the internal route (an outside cron, a test). */
export type JobSource = "timer" | "outside";

/** The last run of a job, as it is kept in Setting under job:<name>:lastRun. */
export type JobRunRecord = { at: string; ok: boolean; ms: number; source: JobSource; error?: string };

export function lastRunKey(name: JobName) {
  return `job:${name}:lastRun`;
}

async function recordRun(name: JobName, record: JobRunRecord) {
  try {
    const { prisma } = await import("@/lib/db");
    const key = lastRunKey(name);
    const value = record as unknown as Prisma.InputJsonObject;
    await prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
  } catch (error) {
    console.error(`[scheduler] could not record the run of ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The last recorded run of a job, or null when there is none (or it cannot be read). */
export async function lastJobRun(name: JobName): Promise<JobRunRecord | null> {
  try {
    const { prisma } = await import("@/lib/db");
    const row = await prisma.setting.findUnique({ where: { key: lastRunKey(name) } });
    const value = row?.value as Partial<JobRunRecord> | null | undefined;
    if (!value || typeof value.at !== "string" || Number.isNaN(Date.parse(value.at))) return null;
    return {
      at: value.at,
      ok: value.ok === true,
      ms: typeof value.ms === "number" ? value.ms : 0,
      source: value.source === "timer" ? "timer" : "outside",
      ...(typeof value.error === "string" ? { error: value.error } : {}),
    };
  } catch {
    return null;
  }
}

/** Run one job now. Never throws: failures come back in the result and are logged. */
export async function runJob(name: JobName, source: JobSource = "outside"): Promise<JobResult> {
  if (running.has(name)) return { job: name, ran: false, reason: "busy" };
  running.add(name);
  const started = Date.now();
  try {
    const spec: JobSpec = JOBS[name];
    const loaded = await spec.load();
    const fn = loaded[spec.fn];
    if (typeof fn !== "function") return { job: name, ran: false, reason: "not-built" };
    const result = await (fn as () => Promise<unknown>)();
    const ms = Date.now() - started;
    await recordRun(name, { at: new Date().toISOString(), ok: true, ms, source });
    return { job: name, ran: true, ms, result: result ?? null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[scheduler] job ${name} failed: ${message}`);
    await recordRun(name, { at: new Date().toISOString(), ok: false, ms: Date.now() - started, source, error: message.slice(0, 300) });
    return { job: name, ran: false, reason: "error", error: message.slice(0, 500) };
  } finally {
    running.delete(name);
  }
}

/** Interval for a job in milliseconds. 0 means off. */
export function jobInterval(name: JobName, env: Record<string, string | undefined> = process.env): number {
  const spec: JobSpec = JOBS[name];
  const raw = env[spec.intervalEnv];
  if (raw === undefined || raw === "") return spec.defaultMs;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return spec.defaultMs;
  // Guard against a typo that would hammer the database.
  return value === 0 ? 0 : Math.max(1000, Math.floor(value));
}

const globalForScheduler = globalThis as unknown as { __hmwSchedulerStarted?: boolean };

export function startScheduler() {
  if (process.env.SCHEDULER_DISABLED === "1") return;
  if (globalForScheduler.__hmwSchedulerStarted) return;
  globalForScheduler.__hmwSchedulerStarted = true;
  for (const name of Object.keys(JOBS) as JobName[]) {
    const everyMs = jobInterval(name);
    if (everyMs === 0) continue;
    const timer = setInterval(() => {
      void runJob(name, "timer");
    }, everyMs);
    timer.unref?.();
  }
}
