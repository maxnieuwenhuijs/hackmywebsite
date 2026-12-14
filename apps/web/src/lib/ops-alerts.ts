import {
  alertCooldownMs,
  alertDue,
  decideOpsAlerts,
  sanitizeWorkerMetrics,
  type CapacityWorker,
  type HostMetrics,
  type OpsIncident,
  type OpsIncidentKind,
} from "@/lib/capacity";
import { prisma } from "@/lib/db";
import { queueEmail } from "@/lib/email-sender";

// Mail to the operations mailbox when the worker pool runs out of capacity or a worker dies.
// The decision itself is pure and lives in src/lib/capacity.ts (decideOpsAlerts); this module
// reads the pool, applies the per-kind cooldown and sends the mail.
//
// The job (scheduler name "opsAlerts", interval OPS_ALERT_INTERVAL_MS, default five minutes,
// 0 switches it off) raises three incidents:
//
//   worker-silent    a worker whose status is ONLINE has not called in for over three minutes
//   capacity-short   the queue has been larger than the free slots for over fifteen minutes
//   host-pressure    a live worker reports less than one and a half runs of free memory,
//                    or a load1 above 90 percent of its CPU count
//
// One plain-text mail per incident kind per cooldown, to every address in OPS_ALERT_EMAIL
// (comma separated), or to the ABUSE_EMAIL from the environment when that is empty. With
// neither set the job does nothing at all.
//
// Cooldown and clock live in the Setting table, next to the job:<name>:lastRun records:
//
//   ops:alert:capacity-short:since   when the queue first exceeded the free slots (ISO string)
//   ops:alert:<kind>:lastSent        when that incident kind last mailed (ISO string)
//
// The cooldowns are thirty minutes for worker-silent and host-pressure and sixty minutes for
// capacity-short (OPS_ALERT_COOLDOWN_MS in capacity.ts).

const CAPACITY_SINCE_KEY = "ops:alert:capacity-short:since";

function lastSentKey(kind: OpsIncidentKind): string {
  return `ops:alert:${kind}:lastSent`;
}

const SUBJECTS: Record<OpsIncidentKind, string> = {
  "worker-silent": "A worker stopped calling in",
  "host-pressure": "Host pressure on the worker pool",
  "capacity-short": "The worker pool is over capacity",
};

const TITLES: Record<OpsIncidentKind, string> = {
  "worker-silent": "Worker not calling in",
  "host-pressure": "Host pressure on the worker host",
  "capacity-short": "The queue is larger than the worker pool",
};

/**
 * The addresses that get the capacity mail: OPS_ALERT_EMAIL (comma separated), else the
 * ABUSE_EMAIL from the environment. An empty list means the owner has not set either and the
 * job skips silently.
 */
export function opsAlertRecipients(env: Record<string, string | undefined> = process.env): string[] {
  const raw = (env.OPS_ALERT_EMAIL || "").trim() || (env.ABUSE_EMAIL || "").trim();
  return [...new Set(raw.split(",").map((value) => value.trim()).filter(Boolean))];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Read an ISO date from a Setting row, written either as a JSON string or as { at }. */
async function readSettingDate(key: string): Promise<Date | null> {
  try {
    const row = await prisma.setting.findUnique({ where: { key } });
    const value = row?.value;
    const text = typeof value === "string" ? value : isRecord(value) && typeof value.at === "string" ? value.at : null;
    if (!text) return null;
    const at = new Date(text);
    return Number.isNaN(at.getTime()) ? null : at;
  } catch (error) {
    console.error(`[ops] could not read Setting ${key}:`, error instanceof Error ? error.message : error);
    return null;
  }
}

/** Store the capacity clock, or remove it when the condition is over. A failed write is logged, never fatal. */
async function writeSettingDate(key: string, value: Date | null): Promise<void> {
  try {
    if (!value) {
      await prisma.setting.deleteMany({ where: { key } });
      return;
    }
    const iso = value.toISOString();
    await prisma.setting.upsert({ where: { key }, create: { key, value: iso }, update: { value: iso } });
  } catch (error) {
    console.error(`[ops] could not write Setting ${key}:`, error instanceof Error ? error.message : error);
  }
}

function sameMoment(left: Date | null, right: Date | null): boolean {
  if (!left || !right) return left === right;
  return left.getTime() === right.getTime();
}

/** The paragraphs of one incident mail: what happened, the numbers, and one line of advice. */
function mailParagraphs(incident: OpsIncident, totals: { slots: number; active: number; queued: number; free: number; verdict: string }, poolSize: number, now: Date): string[] {
  return [
    incident.detail,
    `Queued runs: ${totals.queued}. Free slots: ${totals.free} of ${totals.slots}. Active runs: ${totals.active}. Pool verdict: ${totals.verdict}.`,
    incident.advice,
    `The worker pool has ${poolSize} registered worker${poolSize === 1 ? "" : "s"}. This incident kind mails at most once every ${Math.round(alertCooldownMs(incident.kind) / 60_000)} minutes. Sent ${now.toISOString()}.`,
  ];
}

/**
 * The `opsAlerts` job. Reads the fleet and the queue, decides with capacity.ts and mails one
 * message per incident kind that is due. Safe to run twice at once: the cooldown is claimed in
 * the Setting table before the mail goes out, so a second instance of the job skips it.
 * Returns how many incidents were in effect and how many incident mails were attempted.
 */
export async function runOpsAlertJob(): Promise<{ incidents: number; mailed: number; skipped: string | null }> {
  const now = new Date();
  const recipients = opsAlertRecipients();
  if (recipients.length === 0) return { incidents: 0, mailed: 0, skipped: "no-recipient" };

  const workers = await prisma.worker.findMany({
    select: { id: true, name: true, status: true, lastSeenAt: true, capabilities: true, hostMetrics: true },
    orderBy: { name: "asc" },
  });
  const queuedRuns = await prisma.run.count({ where: { status: "QUEUED" } });
  const working = workers.length
    ? await prisma.run.groupBy({
        by: ["workerId"],
        where: { workerId: { in: workers.map((worker) => worker.id) }, status: { in: ["RUNNING", "REPORTING"] } },
        _count: { _all: true },
      })
    : [];
  const activeByWorker = new Map<string, number>();
  for (const row of working) {
    if (row.workerId) activeByWorker.set(row.workerId, row._count._all);
  }

  const metricsByWorker = new Map<string, HostMetrics | null>(workers.map((worker) => [worker.id, sanitizeWorkerMetrics(worker.hostMetrics)]));
  const capacityWorkers: CapacityWorker[] = workers.map((worker) => ({
    id: worker.id,
    name: worker.name,
    status: worker.status,
    lastSeenAt: worker.lastSeenAt,
    capabilities: worker.capabilities,
    activeRuns: activeByWorker.get(worker.id) ?? 0,
  }));

  const capacityShortSince = await readSettingDate(CAPACITY_SINCE_KEY);
  const decision = decideOpsAlerts({ workers: capacityWorkers, metricsByWorker, queuedRuns, capacityShortSince, now });
  if (!sameMoment(decision.capacityShortSince, capacityShortSince)) {
    await writeSettingDate(CAPACITY_SINCE_KEY, decision.capacityShortSince);
  }

  let mailed = 0;
  for (const incident of decision.incidents) {
    const key = lastSentKey(incident.kind);
    let lastSent: Date | null = null;
    let queued = 0;
    try {
      lastSent = await readSettingDate(key);
      if (!alertDue(incident.kind, lastSent, now)) continue;
      // Claim the cooldown before the mail goes out: two app instances running the job at the
      // same moment must not both mail the same incident. A failed send puts the old moment back.
      await writeSettingDate(key, now);
      const subject = `[ops] ${SUBJECTS[incident.kind]}: ${incident.workers.length > 0 ? incident.workers.join(", ") : `${decision.totals.queued} queued runs`}`;
      const paragraphs = mailParagraphs(incident, decision.totals, capacityWorkers.length, now);
      for (const to of recipients) {
        const sent = await queueEmail({
          kind: "ops_alert",
          to,
          subject,
          title: TITLES[incident.kind],
          paragraphs,
          cta: { label: "Open the worker fleet", href: "/admin/workers" },
        });
        if (sent.status === "suppressed") {
          console.error(`[ops] the ${incident.kind} alert was not sent: ${to} is on the mail suppression list.`);
        } else {
          queued += 1;
        }
      }
      if (queued > 0) mailed += 1;
      // A suppressed address keeps the cooldown too: retrying every five minutes cannot help.
    } catch (error) {
      // Nothing was sent: release the cooldown so the next run tries again.
      if (queued === 0) await writeSettingDate(key, lastSent);
      // One incident must not stop the others.
      console.error(`[ops] the ${incident.kind} alert failed:`, error instanceof Error ? error.message : error);
    }
  }
  return { incidents: decision.incidents.length, mailed, skipped: null };
}
