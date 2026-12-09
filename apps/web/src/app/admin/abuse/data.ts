import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { buildAuthorizationSnapshot, ticketReference, type AuthorizationSnapshot } from "@/lib/abuse";
import { prisma } from "@/lib/db";

// Database side of the abuse desk. Callers have already passed requireAdmin().
// Runs are read as facts only: the columns below, never findings, coverage, events
// or briefings. The rules themselves (matching, snapshots, drafts) are in @/lib/abuse.

export const RUN_FACTS = {
  id: true,
  userId: true,
  domainId: true,
  url: true,
  host: true,
  tier: true,
  mode: true,
  status: true,
  customerBudgetCents: true,
  queuedAt: true,
  startedAt: true,
  finishedAt: true,
  egressIp: true,
  egressRange: true,
  stopRequestedAt: true,
  stopReason: true,
  stopActor: true,
  // What the scanner called itself on the wire, as the worker reported it. Quoted in replies.
  scannerUserAgent: true,
  // What the customer paid, and whether a sealed report is stored. Never anything from the report.
  chargedCents: true,
  bundle: { select: { createdAt: true } },
  worker: { select: { name: true } },
  user: { select: { id: true, email: true } },
} satisfies Prisma.RunSelect;

export type RunFacts = Prisma.RunGetPayload<{ select: typeof RUN_FACTS }>;

/**
 * Why a run is a candidate: a code the ticket page puts into words, with the facts for the sentence.
 * The codes ending in "At" are the same clue when the search had a time and the run was active then.
 */
export type RunReason = {
  code: "runId" | "assigned" | "assignedAt" | "reported" | "reportedAt" | "measured" | "measuredAt" | "targeted" | "targetedAt";
  ip?: string;
  host?: string;
  /** The assignment window as "02 Dec, 14:05 UTC". `until` is null while the address is still assigned. */
  from?: string;
  until?: string | null;
};

export type RunCandidate = {
  run: RunFacts;
  /** Why this run is a candidate, strongest clue first. */
  reasons: RunReason[];
  score: number;
};

/** One key per reason: the same clue found twice is listed once. */
export const reasonKey = (reason: RunReason) => [reason.code, reason.ip, reason.host, reason.from, reason.until].join("|");

const TIME = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const when = (date: Date | null) => (date ? `${TIME.format(date)} UTC` : null);

/**
 * Step 3 of the runbook: map a source IP and a moment to the run that was using it.
 * Three independent clues, strongest first: the run id, the egress assignment of the
 * address (or the address the run itself reported), and the target host. With a time,
 * only runs that were active at that moment count, give or take `toleranceMinutes`
 * for the reporter's clock.
 */
export async function findRuns(input: {
  ip?: string | null;
  at?: Date | null;
  host?: string | null;
  runId?: string | null;
  toleranceMinutes?: number;
}): Promise<RunCandidate[]> {
  const tolerance = Math.min(24 * 60, Math.max(0, input.toleranceMinutes ?? 15)) * 60_000;
  const at = input.at ?? null;
  const from = at ? new Date(at.getTime() - tolerance) : null;
  const until = at ? new Date(at.getTime() + tolerance) : null;
  const found = new Map<string, RunCandidate>();
  const add = (run: RunFacts, reason: RunReason, score: number) => {
    const existing = found.get(run.id);
    if (existing) {
      if (!existing.reasons.some((known) => reasonKey(known) === reasonKey(reason))) existing.reasons.push(reason);
      existing.score += score;
    } else found.set(run.id, { run, reasons: [reason], score });
  };

  if (input.runId) {
    const run = await prisma.run.findUnique({ where: { id: input.runId }, select: RUN_FACTS });
    if (run) add(run, { code: "runId" }, 100);
  }

  if (input.ip) {
    const assignments = await prisma.egressAssignment.findMany({
      where: {
        ip: input.ip,
        ...(from && until ? { assignedAt: { lte: until }, OR: [{ releasedAt: null }, { releasedAt: { gte: from } }] } : {}),
      },
      orderBy: { assignedAt: "desc" },
      take: 50,
      select: { assignedAt: true, releasedAt: true, run: { select: RUN_FACTS } },
    });
    for (const assignment of assignments) {
      add(
        assignment.run,
        { code: at ? "assignedAt" : "assigned", ip: input.ip, from: when(assignment.assignedAt) ?? undefined, until: when(assignment.releasedAt) },
        at ? 60 : 30,
      );
    }
    const reported = await prisma.run.findMany({
      where: {
        egressIp: input.ip,
        ...(from && until ? { startedAt: { lte: until }, OR: [{ finishedAt: null }, { finishedAt: { gte: from } }] } : {}),
      },
      orderBy: { startedAt: "desc" },
      take: 50,
      select: RUN_FACTS,
    });
    for (const run of reported) {
      add(run, { code: at ? "reportedAt" : "reported", ip: input.ip }, at ? 50 : 25);
    }
    // S2: the address the portal measured for the run's traffic, also when it was not the assigned one.
    const measured = await prisma.run.findMany({
      where: {
        sourceIpMeasured: input.ip,
        ...(from && until ? { startedAt: { lte: until }, OR: [{ finishedAt: null }, { finishedAt: { gte: from } }] } : {}),
      },
      orderBy: { startedAt: "desc" },
      take: 50,
      select: RUN_FACTS,
    });
    for (const run of measured) {
      add(run, { code: at ? "measuredAt" : "measured", ip: input.ip }, at ? 55 : 28);
    }
  }

  if (input.host) {
    const bare = input.host.replace(/^www\./, "");
    const targeted = await prisma.run.findMany({
      where: {
        host: { in: [bare, `www.${bare}`] },
        ...(from && until ? { startedAt: { lte: until }, OR: [{ finishedAt: null }, { finishedAt: { gte: from } }] } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: RUN_FACTS,
    });
    for (const run of targeted) {
      add(run, { code: at ? "targetedAt" : "targeted", host: run.host }, at ? 40 : 20);
    }
  }

  return [...found.values()]
    .sort((a, b) => b.score - a.score || (b.run.startedAt?.getTime() ?? 0) - (a.run.startedAt?.getTime() ?? 0))
    .slice(0, 25);
}

/**
 * What the gateway counted for an address around a moment. For a false positive this
 * is the evidence: "no request left this address at that time".
 * Returns null when no traffic samples exist for the address at all.
 */
export async function trafficAround(ip: string, at: Date, toleranceMinutes = 15) {
  const tolerance = Math.max(5, toleranceMinutes) * 60_000;
  const [any, window] = await Promise.all([
    prisma.egressMetric.findFirst({ where: { ip }, select: { id: true } }),
    prisma.egressMetric.aggregate({
      where: { ip, bucketStart: { gte: new Date(at.getTime() - tolerance), lte: new Date(at.getTime() + tolerance) } },
      _sum: { requests: true, errors: true },
      _count: true,
    }),
  ]);
  if (!any) return null;
  return { samples: window._count, requests: window._sum.requests ?? 0, errors: window._sum.errors ?? 0 };
}

/**
 * The authorization record of a run, frozen: the customer's authorization for this
 * run (RunAuthorization) and the ownership proof behind it (OwnershipProof).
 * Returns null when the run does not exist.
 */
export async function loadAuthorizationSnapshot(runId: string, now = new Date()): Promise<AuthorizationSnapshot | null> {
  const run = await prisma.run.findUnique({
    where: { id: runId },
    select: { ...RUN_FACTS, domain: { select: { id: true, hostname: true, status: true, method: true, verifiedMethod: true, verifiedAt: true, expiresAt: true } } },
  });
  if (!run) return null;

  const authorization = await prisma.runAuthorization.findUnique({ where: { runId }, include: { ownershipProof: true } });
  // Normally the authorization points at its proof. Without that link, the proof that
  // was valid for this domain when the run was queued is still evidence of ownership.
  const proof =
    authorization?.ownershipProof ??
    (await prisma.ownershipProof.findFirst({
      where: { domainId: run.domainId, verifiedAt: { lte: run.queuedAt } },
      orderBy: { verifiedAt: "desc" },
    }));

  return buildAuthorizationSnapshot({
    now,
    run,
    account: { userId: run.user.id, email: run.user.email },
    authorization,
    proof,
    domain: run.domain
      ? {
          id: run.domain.id,
          hostname: run.domain.hostname,
          status: run.domain.status,
          method: run.domain.verifiedMethod || run.domain.method,
          verifiedAt: run.domain.verifiedAt,
          expiresAt: run.domain.expiresAt,
        }
      : null,
  });
}

/** Create a ticket under a fresh reference. A clash on the reference is retried. */
export async function createTicket(
  data: Omit<Prisma.AbuseTicketUncheckedCreateInput, "reference">,
  tx: Prisma.TransactionClient | typeof prisma = prisma,
) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const reference = ticketReference(new Date(), randomBytes(4));
    const taken = await tx.abuseTicket.findUnique({ where: { reference }, select: { id: true } });
    if (taken) continue;
    return tx.abuseTicket.create({ data: { ...data, reference } });
  }
  throw new Error("Could not find a free ticket reference. Try again.");
}

/** The ticket's timeline: every audit row written against it, oldest first. */
export async function ticketTimeline(reference: string) {
  return prisma.auditLog.findMany({
    where: { target: `abuse:${reference}` },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 200,
    select: { id: true, actor: true, action: true, meta: true, createdAt: true },
  });
}
