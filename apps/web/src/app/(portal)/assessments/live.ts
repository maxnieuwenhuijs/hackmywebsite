import { prisma } from "@/lib/db";
import { queueViewForRun, type QueueView } from "@/lib/queue";

// What an open run page has to notice without a reload. The page renders it once on
// the server and then polls /api/assessments/[id]/events: when `version` differs from
// what the page was rendered with, the page refreshes its server-rendered parts.

export type RunLive = {
  status: string;
  stopRequested: boolean;
  briefingsSent: number;
  chargedCents: number;
  findingsCount: number;
  /** Swarm notes stored for this run. */
  total: number;
  hasBundle: boolean;
  /** The delivery code exists, so the link to the sealed report can be shown. */
  hasDelivery: boolean;
  queue: Pick<QueueView, "state" | "blocker" | "position" | "total" | "workers" | "etaText" | "eta"> | null;
  version: string;
};

export async function runLive(run: {
  id: string;
  status: string;
  stopRequestedAt: Date | null;
  briefingsSent: number;
  chargedCents: number;
  /** The meter of a free retest queued before that offer ended moves with its cost while its charge stays at zero (retests.ts). */
  internalCostCents?: number;
  findings: unknown;
}): Promise<RunLive> {
  const waiting = run.status === "QUEUED" || run.status === "PENDING_VERIFICATION";
  const [total, bundle, view] = await Promise.all([
    prisma.runEvent.count({ where: { runId: run.id, type: "thought" } }),
    prisma.reportBundle.findUnique({ where: { runId: run.id }, select: { id: true, _count: { select: { deliveryCodes: true } } } }),
    waiting ? queueViewForRun(run) : Promise.resolve(null),
  ]);
  const queue = view
    ? { state: view.state, blocker: view.blocker, position: view.position, total: view.total, workers: view.workers, etaText: view.etaText, eta: view.eta }
    : null;
  const live = {
    status: run.status,
    stopRequested: Boolean(run.stopRequestedAt),
    briefingsSent: run.briefingsSent,
    chargedCents: run.chargedCents,
    findingsCount: Array.isArray(run.findings) ? run.findings.length : 0,
    total,
    hasBundle: Boolean(bundle),
    hasDelivery: Boolean(bundle && bundle._count.deliveryCodes > 0),
    queue,
  };
  const version = [
    live.status,
    live.stopRequested ? "stop" : "",
    live.briefingsSent,
    live.chargedCents,
    run.internalCostCents ?? 0,
    live.findingsCount,
    live.hasBundle ? "bundle" : "",
    live.hasDelivery ? "delivery" : "",
    queue ? `${queue.state}:${queue.blocker ?? ""}:${queue.position ?? ""}:${queue.total}:${queue.workers > 0 ? "on" : "off"}:${queue.etaText ?? ""}` : "",
  ].join("|");
  return { ...live, version };
}
