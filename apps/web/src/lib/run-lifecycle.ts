import type { Prisma, Run, RunStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notifications";
import { formatEur, isCleanResult } from "@/lib/pricing";
import { supportEmail } from "@/lib/email-sender";
import { activeReportKey, runHasReport, withdrawReportForRun } from "@/lib/report-bundle";
import { announceReviewWaiting, openReviewInTx } from "@/lib/deep-review";
import { currentOwnershipProof, recheckOwnership, type RecheckResult } from "@/lib/verification";
import { settleRun, type SettleRunInput, type SettleRunResult } from "@/lib/wallet";
import {
  STOP_PRIORITY,
  durationBand,
  encodeStopReason,
  parseStopReason,
  type StopKind,
} from "@/lib/assessments";
import { holdFor, holdHost, holdIndex } from "@/lib/queue";

// Every change of a run's state goes through this file: finishing, stopping,
// requeueing, holding and parking. Each transition is one guarded UPDATE
// (WHERE status IN ...), so two callers that race can never both win, and a run is
// settled exactly once.
//
//   QUEUED ──claim──▶ RUNNING ──upload──▶ REPORTING ──complete──▶ COMPLETE | PARTIAL
//      │                 │  lease lost, stall or hold ──▶ QUEUED (attempts are counted)
//      │                 └─ stop order ──▶ CANCELLED (metered) | FAILED (time limit)
//      ├─ ownership proof gone ──▶ PENDING_VERIFICATION ──▶ QUEUED, or CANCELLED after 7 days
//      └─ cancel ──▶ CANCELLED at €0

/** A worker keeps a run as long as it answers within this time. */
export const LEASE_MS = 10 * 60_000;
/** Contract D18: after a stop order the worker has ten minutes, then the portal ends the run itself. */
export const STOP_GRACE_MS = 10 * 60_000;
/** A run that loses its worker is tried this often, then it fails at no charge. */
export const MAX_ATTEMPTS = 3;
/** Contract D4: a run without a valid ownership proof waits this long, then it is cancelled at €0. */
export const PARKED_DAYS = 7;
const PARKED_MS = PARKED_DAYS * 24 * 60 * 60_000;
/** Contract D4: a run whose proof could not be looked up for this long is parked too, and the customer is told. */
export const LOOKUP_PATIENCE_MS = 30 * 60_000;
/** The proof of a parked run is looked at again this often, so it returns to the line by itself. */
const RESUME_LOOK_EVERY_MS = 10 * 60_000;
/** Looks per run of the "runs" job. A look can be a DNS or HTTPS request. */
const RESUME_LOOKS_PER_JOB = 25;

type FinalStatus = "COMPLETE" | "PARTIAL" | "FAILED" | "CANCELLED" | "INCONCLUSIVE";
type Source = "worker" | "admin" | "customer" | "system" | "mock";
type Db = Prisma.TransactionClient | typeof prisma;

const OPEN: RunStatus[] = ["QUEUED", "RUNNING", "REPORTING", "PENDING_VERIFICATION"];
const WORKING: RunStatus[] = ["RUNNING", "REPORTING"];
const WAITING: RunStatus[] = ["QUEUED", "PENDING_VERIFICATION"];

function isOpen(status: string) {
  return (OPEN as string[]).includes(status);
}

function isWorking(status: string) {
  return (WORKING as string[]).includes(status);
}

function sourceOf(actor: string): Source {
  if (actor.startsWith("customer:")) return "customer";
  if (actor.startsWith("admin:")) return "admin";
  if (actor.startsWith("worker:")) return "worker";
  return "system";
}

/** No sign of life from the worker's side of a run for this long means it is stuck. */
function stallMs(): number {
  const minutes = Number(process.env.RUN_STALL_MINUTES);
  return (Number.isFinite(minutes) && minutes >= 5 ? minutes : 60) * 60_000;
}

/** A notification must never undo a transition that already happened. */
async function tell(input: { userId: string; kind: string; title: string; body?: string; href?: string; email?: boolean }) {
  try {
    await notify(input);
  } catch (error) {
    console.error(`[runs] notification ${input.kind} failed`, error instanceof Error ? error.message : error);
  }
}

// ------------------------------------------------- what other areas provide
//
// Each function below is the one place this area asks another area a question.

/** The key a new report must be sealed to, or null when the customer has none. One definition for the whole app. */
export async function reportKeyFor(userId: string): Promise<{ keyId: string; publicKeySpki: string } | null> {
  const key = await activeReportKey(userId);
  return key ? { keyId: key.keyId, publicKeySpki: key.publicKeySpki } : null;
}

export type OwnershipCheck = RecheckResult;

/**
 * Contract D4: is the ownership proof still good at the moment a run starts? The
 * verification area answers (recheckOwnership): status and expiry for every method,
 * and a look on the internet for DNS, file and meta proofs.
 *
 * ok: false with transient: false means the proof is gone. transient: true means we
 * could not look, which says nothing about the proof.
 */
export async function checkOwnershipAtStart(domainId: string): Promise<OwnershipCheck> {
  try {
    return await recheckOwnership(domainId);
  } catch (error) {
    return { ok: false, transient: true, reason: "lookup-failed", detail: error instanceof Error ? error.message.slice(0, 200) : "The look-up failed." };
  }
}

/**
 * What we know about the ownership proof at the moment a run is queued, stored with
 * its authorization: the proof row itself (RunAuthorization.ownershipProofId) and a
 * copy of its facts, so the record still reads the same when the proof is later revoked.
 */
export async function ownershipSnapshot(domainId: string): Promise<{ proofId: string | null; snapshot: Prisma.InputJsonObject }> {
  const [domain, proof] = await Promise.all([prisma.domain.findUnique({ where: { id: domainId } }), currentOwnershipProof(domainId)]);
  if (!domain) return { proofId: null, snapshot: { domainId, found: false } };
  const verifiedAt = proof?.verifiedAt ?? domain.verifiedAt;
  const validUntil = proof?.validUntil ?? domain.expiresAt;
  return {
    proofId: proof?.id ?? null,
    snapshot: {
      source: proof ? "proof" : "domain",
      proofId: proof?.id ?? null,
      evidenceHash: proof?.evidenceHash ?? null,
      domainId: domain.id,
      hostname: domain.hostname,
      status: domain.status,
      method: proof?.method ?? domain.verifiedMethod ?? domain.method ?? null,
      verificationVersion: domain.verificationVersion,
      verifiedAt: verifiedAt ? verifiedAt.toISOString() : null,
      validUntil: validUntil ? validUntil.toISOString() : null,
    },
  };
}

// ------------------------------------------------------ scanner user agent

export const SCANNER_USER_AGENT_MAX = 300;

/**
 * A user agent as a worker reported it: one line of printable text, at most 300
 * characters. It is kept in Run.scannerUserAgent (the newest one reported for the run)
 * and, per attempt, in the run's "claimed" event. Staff quote it in abuse replies.
 */
export function cleanScannerUserAgent(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, SCANNER_USER_AGENT_MAX);
  return text || null;
}

// ----------------------------------------------------------- system events

/**
 * A line in the run's own timeline (claimed, requeued, stop requested, finished).
 * System events use negative sequence numbers, so they can never collide with the
 * worker's own events, which start at 1. Customers never see them.
 */
export async function appendSystemEvent(runId: string, kind: string, payload: Record<string, unknown> = {}, db: Db = prisma): Promise<void> {
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      const lowest = await db.runEvent.aggregate({ where: { runId, seq: { lt: 0 } }, _min: { seq: true } });
      const seq = (lowest._min.seq ?? 0) - 1 - attempt;
      const created = await db.runEvent.createMany({
        data: [{ runId, seq, type: `system.${kind}`, payload: { ...payload, at: new Date().toISOString() } as Prisma.InputJsonObject }],
        skipDuplicates: true,
      });
      if (created.count === 1) return;
    }
  } catch (error) {
    console.error(`[runs] system event ${kind} for ${runId} failed`, error instanceof Error ? error.message : error);
  }
}

// -------------------------------------------------------------- settlement
//
// The money of a run is settled by settleRun() in "@/lib/wallet" and nowhere else. It
// moves the run from an open status to the final one exactly once (a repeat returns
// settled: false and moves no money), releases the hold, charges and applies the
// clean-result credit. finishRun() below is its only caller in this area.

/** Thrown inside the settlement to undo it when the caller no longer owns the run. */
class Fenced extends Error {}

export type FinishInput = {
  runId: string;
  status: FinalStatus;
  source: Source;
  /** For the audit trail: "worker:<name>", "admin:<email>", "customer:<email>" or "system". */
  actor: string;
  /** Final internal cost. Left out: what the run has on record from its progress reports. */
  internalCostCents?: number;
  /** Contract D9: no charge, whatever the status. */
  waiveCharge?: boolean;
  findings?: unknown;
  coverage?: unknown;
  /**
   * The findings exactly as the worker sent them when it completed the run. The
   * clean-result rule reads this list and the coverage of the same call, never the
   * shortened list the portal keeps, so a result is only clean when the worker said so.
   */
  workerFindings?: unknown;
  /** Technical reason, for staff. Never shown to the customer. */
  error?: string | null;
  /** One plain sentence for the customer about why the run ended. */
  customerNote?: string;
  /** Only finish when this worker still holds the run in the attempt it claimed. */
  expectWorkerId?: string;
  /** Only finish when the run is still in one of these statuses when we look. */
  expectStatuses?: RunStatus[];
  notifyCustomer?: boolean;
};

/**
 * End a run: settle the money (settleRun in "@/lib/wallet"), free its egress address,
 * write the audit row and tell the customer. The only place in this area that settles.
 */
export async function finishRun(
  input: FinishInput,
): Promise<{ settled: boolean; run: Run | null; chargedCents: number; cleanCreditCents: number }> {
  const before = await prisma.run.findUnique({ where: { id: input.runId } });
  if (!before) return { settled: false, run: null, chargedCents: 0, cleanCreditCents: 0 };
  if (!isOpen(before.status)) return { settled: false, run: before, chargedCents: before.chargedCents, cleanCreditCents: 0 };
  if (input.expectStatuses && !input.expectStatuses.includes(before.status)) return { settled: false, run: before, chargedCents: 0, cleanCreditCents: 0 };
  if (input.expectWorkerId && before.workerId !== input.expectWorkerId) return { settled: false, run: before, chargedCents: 0, cleanCreditCents: 0 };

  const runData: NonNullable<SettleRunInput["runData"]> = {};
  if (input.findings !== undefined) runData.findings = input.findings;
  if (input.coverage !== undefined) runData.coverage = input.coverage;
  if (input.error !== undefined) runData.error = input.error;

  // The clean-result rule (pricing.isCleanResult) decides, on what the worker itself
  // reported at the end: a sealed bundle, complete coverage and its list of findings.
  let clean = false;
  if (input.status === "COMPLETE" && !input.waiveCharge) {
    const bundle = await prisma.reportBundle.findUnique({ where: { runId: before.id }, select: { id: true } });
    clean = isCleanResult({ status: input.status, findings: input.workerFindings, coverage: input.coverage, hasBundle: Boolean(bundle) });
  }

  // settleRun() refuses a cost that is not a number of cents, zero or more. Callers
  // validate what a worker sends (400), so what arrives here is always acceptable.
  const cost = Number(input.internalCostCents ?? before.internalCostCents);
  // Set by the settlement transaction: the report of a Deep test waits for its expert review (deep-review.ts).
  let reviewOpened = false;
  let result: SettleRunResult;
  try {
    result = await settleRun({
      runId: before.id,
      status: input.status,
      internalCostCents: Number.isFinite(cost) && cost > 0 ? Math.round(cost) : 0,
      clean,
      waiveCharge: input.waiveCharge,
      source: input.source,
      runData,
      inTx: async (tx, run) => {
        // A worker whose run was requeued and claimed again must not be able to end the new attempt.
        if (input.expectWorkerId && (run.workerId !== input.expectWorkerId || run.attempts !== before.attempts)) throw new Fenced();
        await tx.egressAssignment.updateMany({
          where: { runId: run.id, releasedAt: null },
          data: { status: "OFFLINE", releasedAt: new Date() },
        });
        await appendSystemEvent(run.id, "finished", { status: run.status, chargedCents: run.chargedCents, source: input.source }, tx);
        await audit({
          tx,
          actor: input.actor,
          action: "run.finish",
          target: `run:${run.id}`,
          userId: run.userId,
          meta: {
            status: run.status,
            previousStatus: before.status,
            chargedCents: run.chargedCents,
            internalCostCents: run.internalCostCents,
            waived: Boolean(input.waiveCharge),
            clean: run.cleanCert === true,
            source: input.source,
          },
        });
        // With the status change, so a Deep report is never without its review: no code can be issued for it now.
        reviewOpened = await openReviewInTx(tx, run);
      },
    });
  } catch (error) {
    if (error instanceof Fenced) return { settled: false, run: before, chargedCents: 0, cleanCreditCents: 0 };
    throw error;
  }
  if (!result.settled) return { settled: false, run: result.run, chargedCents: result.run.chargedCents, cleanCreditCents: 0 };

  // Only a run that ended COMPLETE or PARTIAL has a report. Whatever the scanner uploaded
  // before another ending (failed, inconclusive, cancelled, stopped by staff) is taken
  // away for good, with its delivery codes and its file. The customer is told below.
  let reportWithdrawn = false;
  if (!runHasReport(result.run.status)) {
    const why = `The run ended ${result.run.status}${input.waiveCharge ? " with the charge waived" : ""}${input.error ? `: ${input.error.slice(0, 300)}` : "."}`;
    reportWithdrawn = await withdrawReport(result.run.id, why, input.actor);
  }
  if (input.notifyCustomer !== false) await announceFinish(result.run, input.customerNote, reportWithdrawn);
  // The customer hears that a person reviews the findings, and the staff who may release it get a mail.
  if (reviewOpened) await announceReviewWaiting(result.run, { customer: input.notifyCustomer !== false });
  return { settled: true, run: result.run, chargedCents: result.chargedCents, cleanCreditCents: result.cleanCreditCents };
}

/**
 * Take the uploaded report of a run away (report-bundle.withdrawReportForRun: codes,
 * row, file and the audit row report.withdraw). Never throws: the run has ended or is
 * going back to the queue either way, the report area refuses to hand out a report of
 * a run without one, and the runs job tries again.
 */
async function withdrawReport(runId: string, reason: string, actor: string): Promise<boolean> {
  try {
    return (await withdrawReportForRun({ runId, reason, actor })).withdrawn;
  } catch (error) {
    console.error(`[runs] the report of run ${runId} was not withdrawn`, error instanceof Error ? error.message : error);
    return false;
  }
}

/** Where the money of a released hold can be looked up. No date is promised here: the wallet page shows it. */
const WALLET_NOTE = " Your wallet shows how long that credit stays valid.";

async function announceFinish(run: Run, customerNote?: string, reportWithdrawn = false) {
  const href = `/assessments/${run.id}`;
  const note = customerNote ? ` ${customerNote}` : "";
  // A run that ends with a report is announced once, by the report area: its "Sealed
  // report ready" notice and the one mail with the delivery code. A notice from here
  // would say the same thing a second time.
  if (run.status === "COMPLETE" || run.status === "PARTIAL") return;
  // The scanner had uploaded a report before the run ended this way: it is gone, and the customer hears it here.
  const noReport = reportWithdrawn
    ? " The scanner had already uploaded a report for this run. A run that ends this way has no report, so that file was removed and cannot be opened."
    : "";
  // A free retest (retests.ts) held nothing: nothing comes back, and it stays the one retest of its test.
  const free = Boolean(run.retestOfRunId);
  const nothing = free ? "The retest was free, so nothing was charged, and it was the one retest of its test." : "Nothing was charged and the full hold is back on your balance.";
  const walletNote = free ? "" : WALLET_NOTE;
  if (run.status === "CANCELLED") {
    await tell({
      userId: run.userId,
      kind: "cancelled",
      title: `Assessment cancelled for ${run.host}`,
      body:
        (run.chargedCents > 0
          ? `The run was stopped. The work done before the stop was charged: ${formatEur(run.chargedCents)}. The rest of the hold is back on your balance.`
          : `The run was cancelled. ${nothing}`) +
        note +
        noReport +
        walletNote,
      href,
      email: true,
    });
    return;
  }
  if (run.status === "INCONCLUSIVE") {
    await tell({
      userId: run.userId,
      kind: "inconclusive",
      title: `Assessment inconclusive for ${run.host}`,
      body: `The run ended without a usable result, so there is no report. ${nothing}${note}${noReport} You can queue a new assessment from the portal. If your site was down or blocked our scanner, wait until it is reachable again first.${walletNote}`,
      href,
      email: true,
    });
    return;
  }
  await tell({
    userId: run.userId,
    kind: "failed",
    title: `Assessment failed for ${run.host}`,
    body: `The run ended before a report could be sealed. ${nothing}${note}${noReport} You can queue a new assessment from the portal.${walletNote}`,
    href,
    email: true,
  });
}

// ------------------------------------------------------------------ requeue


/**
 * Put a working run back in the line: its worker is gone (lease), it showed no
 * progress (stall) or it is paused for review (hold). The interrupted attempt is
 * never charged: the spend starts again from zero.
 */
export async function requeueRun(
  runId: string,
  input: { kind: "lease" | "stall" | "hold"; reason: string; actor: string; expectWorkerId?: string },
): Promise<Run | null> {
  const run = await prisma.run.findUnique({ where: { id: runId } });
  if (!run || !isWorking(run.status)) return null;
  if (input.expectWorkerId && run.workerId !== input.expectWorkerId) return null;

  if (input.kind !== "hold" && run.attempts >= MAX_ATTEMPTS) {
    const failed = await finishRun({
      runId,
      status: "FAILED",
      source: "system",
      actor: input.actor,
      error: `Gave up after ${run.attempts} attempts: ${input.reason}`,
      customerNote: "We tried several times and could not finish it.",
    });
    return failed.settled ? failed.run : null;
  }

  const now = new Date();
  const moved = await prisma.run.updateMany({
    where: { id: runId, status: { in: WORKING }, workerId: run.workerId, attempts: run.attempts },
    data: {
      status: "QUEUED",
      workerId: null,
      leaseExpiresAt: null,
      heartbeatAt: now,
      cancelRequested: false,
      stopRequestedAt: null,
      stopReason: null,
      stopActor: null,
      internalCostCents: 0,
      chargedCents: 0,
      egressIp: null,
      egressRange: null,
      egressAssignedAt: null,
      // S2: the next attempt is measured on its own heartbeats. This one's address stays in the audit log (run.egress_measured).
      sourceIpMeasured: null,
      sourceIpMeasuredAt: null,
      sourceIpUnmeasuredBeats: 0,
    },
  });
  if (moved.count === 0) return null;

  await prisma.egressAssignment.updateMany({ where: { runId, releasedAt: null }, data: { status: "OFFLINE", releasedAt: now } });
  // The next attempt writes its own report: what the interrupted one uploaded is withdrawn, on the record.
  await withdrawReport(runId, `The attempt was interrupted (${input.kind}: ${input.reason}) and the run went back to the queue.`, input.actor);
  await appendSystemEvent(runId, "requeued", { kind: input.kind, reason: input.reason, attempt: run.attempts });
  await audit({
    actor: input.actor,
    action: "run.requeue",
    target: `run:${runId}`,
    userId: run.userId,
    meta: { kind: input.kind, reason: input.reason, attempt: run.attempts, previousStatus: run.status, lostInternalCostCents: run.internalCostCents },
  });
  if (input.kind !== "hold") {
    await tell({
      userId: run.userId,
      kind: "requeued",
      title: `Your assessment of ${run.host} is being restarted`,
      body: "Your run was interrupted on our side before it finished. It is back in the queue, ahead of newer runs, and starts again from the beginning. The interrupted attempt is not charged.",
      href: `/assessments/${runId}`,
    });
  }
  return prisma.run.findUnique({ where: { id: runId } });
}

// -------------------------------------------------------------- stop orders

export type StopRequest = {
  kind: StopKind;
  /** Words for people. Stored with the run. */
  reason: string;
  actor: string;
  waiveCharge?: boolean;
  ticketId?: string;
};

export type StopOutcome = "missing" | "not-active" | "cancelled" | "stop-requested" | "already-requested";

function stopNote(kind: StopKind, actor: string): string | undefined {
  if (kind === "kill") return `Our team stopped this run after a review. Questions about it: ${supportEmail()}.`;
  if (kind === "timeout") return "It ran past its time limit.";
  if (kind === "cancel" && actor.startsWith("admin:")) return "Our staff stopped this run.";
  return undefined;
}

/**
 * Stop one run (contract D17, D18). A run that waits ends at once and costs nothing.
 * A run that is being worked on gets a stop order: the worker reads it on its next
 * heartbeat or control call, the lease is no longer extended, and after ten minutes
 * the portal ends the run itself.
 */
export async function stopRun(runId: string, request: StopRequest, depth = 0): Promise<{ outcome: StopOutcome; previousStatus: string | null }> {
  const run = await prisma.run.findUnique({ where: { id: runId } });
  if (!run) return { outcome: "missing", previousStatus: null };
  if (!isOpen(run.status) || depth > 2) return { outcome: "not-active", previousStatus: run.status };

  const now = new Date();
  const encoded = encodeStopReason(request.kind, request.reason, request.waiveCharge);

  if (!isWorking(run.status)) {
    const marked = await prisma.run.updateMany({
      where: { id: runId, status: { in: WAITING } },
      data: { stopRequestedAt: now, stopReason: encoded, stopActor: request.actor, cancelRequested: true },
    });
    if (marked.count === 0) return stopRun(runId, request, depth + 1);
    const done = await finishRun({
      runId,
      status: "CANCELLED",
      source: sourceOf(request.actor),
      actor: request.actor,
      internalCostCents: 0,
      waiveCharge: true,
      customerNote: stopNote(request.kind, request.actor),
      expectStatuses: WAITING,
    });
    if (!done.settled) return stopRun(runId, request, depth + 1);
    await audit({
      actor: request.actor,
      action: "run.stop",
      target: `run:${runId}`,
      userId: run.userId,
      meta: { kind: request.kind, reason: request.reason, previousStatus: run.status, ticketId: request.ticketId ?? null, immediate: true },
    });
    return { outcome: "cancelled", previousStatus: run.status };
  }

  if (run.stopRequestedAt) {
    const current = parseStopReason(run.stopReason);
    const stronger =
      STOP_PRIORITY[request.kind] > STOP_PRIORITY[current.kind] ||
      (request.kind === current.kind && Boolean(request.waiveCharge) && !current.waiveCharge);
    if (!stronger) return { outcome: "already-requested", previousStatus: run.status };
    // The first order's clock keeps running: a stronger order never buys the worker more time.
    const replaced = await prisma.run.updateMany({
      where: { id: runId, status: { in: WORKING }, stopRequestedAt: { not: null } },
      data: { stopReason: encoded, stopActor: request.actor },
    });
    if (replaced.count === 0) return stopRun(runId, request, depth + 1);
  } else {
    const ordered = await prisma.run.updateMany({
      where: { id: runId, status: { in: WORKING }, stopRequestedAt: null },
      data: { stopRequestedAt: now, stopReason: encoded, stopActor: request.actor, cancelRequested: true },
    });
    if (ordered.count === 0) return stopRun(runId, request, depth + 1);
  }

  await appendSystemEvent(runId, "stop_requested", { kind: request.kind, actor: request.actor });
  await audit({
    actor: request.actor,
    action: "run.stop",
    target: `run:${runId}`,
    userId: run.userId,
    meta: {
      kind: request.kind,
      reason: request.reason,
      waived: Boolean(request.waiveCharge),
      previousStatus: run.status,
      ticketId: request.ticketId ?? null,
      immediate: false,
    },
  });

  if (request.kind === "cancel") {
    await tell({
      userId: run.userId,
      kind: "cancel_requested",
      title: `Cancellation requested for ${run.host}`,
      body: run.retestOfRunId
        ? "The worker is told to stop, and the retest ends as soon as it confirms, at the latest in ten minutes. The retest is free, so nothing is charged."
        : "The worker is told to stop. The work done so far is charged and the rest of the hold is released as soon as it confirms, at the latest in ten minutes.",
      href: `/assessments/${runId}`,
    });
  } else if (request.kind === "hold") {
    await tell({
      userId: run.userId,
      kind: "review",
      title: `Your assessment of ${run.host} is paused for a review`,
      body: `Our abuse desk is looking into this run. The scanner is told to stop and the run goes back to the queue, where it waits until the review is closed. The interrupted attempt is not charged${run.retestOfRunId ? "" : " and the hold on your balance stays in place"}. Questions: ${supportEmail()}.`,
      href: `/assessments/${runId}`,
    });
  } else if (request.kind === "kill") {
    await tell({
      userId: run.userId,
      kind: "review",
      title: `Your assessment of ${run.host} is stopped for a review`,
      body: `Our abuse desk has stopped this run. It ends within ten minutes and does not start again. You get a message when it has ended, with what was charged. Questions: ${supportEmail()}.`,
      href: `/assessments/${runId}`,
    });
  }

  // No worker left to answer: do not make anybody wait ten minutes for it.
  const leaseGone = !run.leaseExpiresAt || run.leaseExpiresAt.getTime() < now.getTime();
  if (leaseGone) await finalizeStop(runId, { via: "lease" });
  return { outcome: "stop-requested", previousStatus: run.status };
}

/**
 * Carry out a stop order: the worker confirmed it, its ten minutes are over, or its
 * lease ran out. What happens to the run depends on why it was stopped.
 */
export async function finalizeStop(
  runId: string,
  input: { via: "worker" | "deadline" | "lease"; workerId?: string; internalCostCents?: number; actor?: string },
): Promise<{ status: string; chargedCents: number } | null> {
  const run = await prisma.run.findUnique({ where: { id: runId } });
  if (!run || !isWorking(run.status) || !run.stopRequestedAt) return null;
  if (input.workerId && run.workerId !== input.workerId) return null;

  const stop = parseStopReason(run.stopReason);
  const actor = input.actor ?? "system";
  const orderedBy = run.stopActor || "system";
  const internalCostCents = Math.max(run.internalCostCents, Math.round(input.internalCostCents ?? 0));

  if (stop.kind === "hold" || stop.kind === "stall") {
    const again = await requeueRun(runId, {
      kind: stop.kind,
      reason: stop.kind === "hold" ? `paused for review: ${stop.reason}` : "no progress from the worker",
      actor,
      expectWorkerId: input.workerId,
    });
    return again ? { status: again.status, chargedCents: again.chargedCents } : null;
  }

  const done = await finishRun({
    runId,
    status: stop.kind === "timeout" ? "FAILED" : "CANCELLED",
    source: sourceOf(orderedBy),
    actor,
    internalCostCents,
    waiveCharge: stop.kind === "kill" ? stop.waiveCharge : false,
    error: stop.kind === "timeout" ? `Stopped at the time limit (${input.via}).` : undefined,
    customerNote: stopNote(stop.kind, orderedBy),
    expectWorkerId: input.workerId,
  });
  return done.settled && done.run ? { status: done.run.status, chargedCents: done.chargedCents } : null;
}

// ------------------------------------------------------- contract exports

function scopeFilter(scope: { runId?: string | null; userId?: string | null; host?: string | null }): Prisma.RunWhereInput[] {
  const filters: Prisma.RunWhereInput[] = [];
  if (scope.runId) filters.push({ id: scope.runId });
  if (scope.userId) filters.push({ userId: scope.userId });
  if (scope.host) {
    const host = holdHost(scope.host);
    filters.push({ host: { in: [host, `www.${host}`] } });
  }
  return filters;
}

/**
 * The kill switch (contract D18): stop one run by id, or every run that leaves from
 * one egress address. Returns the runs that were stopped or told to stop.
 */
export async function killRuns(input: {
  runId?: string;
  egressIp?: string;
  reason: string;
  actor: string;
  ticketId?: string;
  waiveCharge?: boolean;
}): Promise<{ stopped: Array<{ runId: string; previousStatus: string }> }> {
  const runId = input.runId?.trim() || undefined;
  const egressIp = input.egressIp?.trim() || undefined;
  if (!runId && !egressIp) throw new Error("killRuns needs a run id or an egress IP");

  const targets = await prisma.run.findMany({
    where: { status: { in: OPEN }, ...(runId ? { id: runId } : {}), ...(egressIp ? { egressIp } : {}) },
    select: { id: true },
    orderBy: { queuedAt: "asc" },
  });
  const stopped: Array<{ runId: string; previousStatus: string }> = [];
  for (const target of targets) {
    const result = await stopRun(target.id, {
      kind: "kill",
      reason: input.reason,
      actor: input.actor,
      waiveCharge: input.waiveCharge,
      ticketId: input.ticketId,
    });
    if (result.previousStatus && result.outcome !== "missing" && result.outcome !== "not-active") {
      stopped.push({ runId: target.id, previousStatus: result.previousStatus });
    }
  }
  await audit({
    actor: input.actor,
    action: "run.kill",
    target: runId ? `run:${runId}` : `ip:${egressIp}`,
    meta: {
      reason: input.reason,
      ticketId: input.ticketId ?? null,
      waived: Boolean(input.waiveCharge),
      stopped: stopped.map((item) => item.runId),
    },
  });
  return { stopped };
}

/**
 * Place a hold (contract D19) on a run, a customer or a host. Held runs are skipped
 * when a worker claims. A run that is being worked on is paused: it gets a stop order
 * and goes back to the line, where it waits until the hold is released or rejected.
 */
export async function placeHold(input: {
  runId?: string;
  userId?: string;
  host?: string;
  reason: string;
  note?: string;
  actor: string;
  ticketId?: string;
}): Promise<{ flagId: string }> {
  const runId = input.runId?.trim() || null;
  const userId = input.userId?.trim() || null;
  const host = input.host?.trim() ? holdHost(input.host) : null;
  if (!runId && !userId && !host) throw new Error("A hold needs a run, a customer or a host");
  if (runId && !(await prisma.run.findUnique({ where: { id: runId }, select: { id: true } }))) throw new Error("Run not found");

  const flag = await prisma.abuseFlag.create({
    data: {
      runId,
      userId,
      host,
      reason: input.reason.replace(/\s+/g, " ").trim().slice(0, 190) || "hold",
      note: input.note?.trim() || null,
      status: "open",
      ticketId: input.ticketId?.trim() || null,
      createdBy: input.actor,
    },
  });
  await audit({
    actor: input.actor,
    action: "run.hold.place",
    target: runId ? `run:${runId}` : userId ? `user:${userId}` : `host:${host}`,
    userId: userId ?? undefined,
    meta: { flagId: flag.id, reason: flag.reason, ticketId: flag.ticketId },
  });

  const covered = await prisma.run.findMany({
    where: { status: { in: ["QUEUED", "RUNNING", "REPORTING"] }, OR: scopeFilter({ runId, userId, host }) },
    select: { id: true, status: true, userId: true, host: true },
  });
  for (const run of covered) {
    if (isWorking(run.status)) {
      await stopRun(run.id, { kind: "hold", reason: flag.reason, actor: input.actor, ticketId: flag.ticketId ?? undefined });
    } else {
      await appendSystemEvent(run.id, "held", { flagId: flag.id });
      await tell({
        userId: run.userId,
        kind: "review",
        title: `Your assessment of ${run.host} is paused for a review`,
        body: `Our abuse desk is looking into this run before it starts. It keeps its place in the queue and its hold, and nothing is charged while it waits. You can cancel it at no cost. Questions: ${supportEmail()}.`,
        href: `/assessments/${run.id}`,
      });
    }
  }
  return { flagId: flag.id };
}

/**
 * Lift a hold. Release puts the covered runs back in the line (unless another hold
 * still covers them). Reject cancels them at no charge.
 */
export async function resolveHold(input: {
  flagId: string;
  decision: "release" | "reject";
  actor: string;
  note?: string;
}): Promise<{ affectedRunIds: string[] }> {
  const flag = await prisma.abuseFlag.findUnique({ where: { id: input.flagId } });
  if (!flag) throw new Error("Hold not found");
  const note = input.note?.trim();
  const closed = await prisma.abuseFlag.updateMany({
    where: { id: flag.id, status: "open" },
    data: {
      status: input.decision === "release" ? "released" : "rejected",
      clearedAt: new Date(),
      clearedBy: input.actor,
      ...(note ? { note: flag.note ? `${flag.note}\n${note}` : note } : {}),
    },
  });
  if (closed.count === 0) return { affectedRunIds: [] };

  await audit({
    actor: input.actor,
    action: input.decision === "release" ? "run.hold.release" : "run.hold.reject",
    target: flag.runId ? `run:${flag.runId}` : flag.userId ? `user:${flag.userId}` : `host:${flag.host}`,
    userId: flag.userId ?? undefined,
    meta: { flagId: flag.id, ticketId: flag.ticketId, note: note ?? null },
  });

  const filters = scopeFilter(flag);
  if (filters.length === 0) return { affectedRunIds: [] };
  const covered = await prisma.run.findMany({
    where: { status: { in: OPEN }, OR: filters },
    select: { id: true, status: true, userId: true, host: true, stopRequestedAt: true, stopReason: true },
  });
  const stillOpen = await holdIndex();
  const affected: string[] = [];
  for (const run of covered) {
    if (input.decision === "reject") {
      const result = await stopRun(run.id, {
        kind: "kill",
        reason: note || `Hold rejected: ${flag.reason}`,
        actor: input.actor,
        waiveCharge: true,
        ticketId: flag.ticketId ?? undefined,
      });
      if (result.outcome !== "missing" && result.outcome !== "not-active") affected.push(run.id);
      continue;
    }
    if (holdFor(run, stillOpen)) continue;
    if (run.status === "QUEUED") {
      affected.push(run.id);
      await appendSystemEvent(run.id, "hold_released", { flagId: flag.id });
      await tell({
        userId: run.userId,
        kind: "queued",
        title: `Your assessment of ${run.host} is back in the queue`,
        body: "The review is done and the run keeps its place in line. It starts when it is its turn.",
        href: `/assessments/${run.id}`,
      });
    } else if (isWorking(run.status) && run.stopRequestedAt && parseStopReason(run.stopReason).kind === "hold") {
      // The worker is already stopping. The run returns to the line when it has stopped.
      affected.push(run.id);
    }
  }
  return { affectedRunIds: affected };
}

/** Contract D4: the ownership proof is back, so the parked runs take their old place in line again. */
export async function resumeRunsForDomain(domainId: string): Promise<{ resumed: string[] }> {
  const parked = await prisma.run.findMany({
    where: { domainId, status: "PENDING_VERIFICATION" },
    select: { id: true, userId: true, host: true },
    orderBy: { queuedAt: "asc" },
  });
  const resumed: string[] = [];
  for (const run of parked) {
    const moved = await prisma.run.updateMany({
      where: { id: run.id, status: "PENDING_VERIFICATION" },
      data: { status: "QUEUED", ownershipRetrySince: null },
    });
    if (moved.count === 0) continue;
    resumed.push(run.id);
    // The start record of the parked attempt is closed: the next claim checks the proof afresh, without waiting.
    await prisma.runAuthorization.updateMany({
      where: { runId: run.id },
      data: { recheck: { resumed: true, resumedAt: new Date().toISOString() } },
    });
    await appendSystemEvent(run.id, "resumed", { domainId });
    await audit({ actor: "system", action: "run.resume", target: `run:${run.id}`, userId: run.userId, meta: { domainId } });
    await tell({
      userId: run.userId,
      kind: "queued",
      title: `Your assessment of ${run.host} is back in the queue`,
      body: "The domain is verified again. The run kept its place in line and starts when it is its turn.",
      href: `/assessments/${run.id}`,
    });
  }
  return { resumed };
}

/** Contract D6: the proof was revoked. Waiting runs end at €0, working runs are stopped without a charge. */
export async function cancelRunsForDomain(input: { domainId: string; reason: string; actor: string }): Promise<{ cancelled: string[] }> {
  const open = await prisma.run.findMany({
    where: { domainId: input.domainId, status: { in: OPEN } },
    select: { id: true },
    orderBy: { queuedAt: "asc" },
  });
  const cancelled: string[] = [];
  for (const run of open) {
    const result = await stopRun(run.id, { kind: "kill", reason: input.reason, actor: input.actor, waiveCharge: true });
    if (result.outcome !== "missing" && result.outcome !== "not-active") cancelled.push(run.id);
  }
  return { cancelled };
}

// ------------------------------------------------------------ verification

/**
 * Contract D4: the ownership check at the start of a run failed for good. The run
 * leaves the line but keeps its hold and its queue time, and the customer is told.
 */
export async function parkForVerification(runId: string, check: { reason: string; detail: string }): Promise<boolean> {
  const moved = await prisma.run.updateMany({
    where: { id: runId, status: "QUEUED" },
    data: { status: "PENDING_VERIFICATION", ownershipRetrySince: null },
  });
  if (moved.count === 0) return false;
  const run = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
  const checkedAt = new Date();
  await prisma.runAuthorization.updateMany({
    where: { runId },
    data: {
      recheckedAt: checkedAt,
      recheck: {
        ok: false,
        transient: check.reason === "lookup-failed",
        reason: check.reason,
        detail: check.detail.slice(0, 500),
        checkedAt: checkedAt.toISOString(),
        parkedAt: checkedAt.toISOString(),
      },
    },
  });
  await appendSystemEvent(runId, "parked", { reason: check.reason });
  await audit({
    actor: "system",
    action: "run.verification_needed",
    target: `run:${runId}`,
    userId: run.userId,
    meta: { reason: check.reason, detail: check.detail.slice(0, 500), domainId: run.domainId },
  });
  // What happened, and what brings the run back. A proof that is back, an address that is
  // public again or a look-up that works again is found by the runs job (resumeReverified,
  // a look per domain every ten minutes), so for those the customer does not need to verify again.
  const host = run.host;
  // A free retest (retests.ts) has no hold to release.
  const released = run.retestOfRunId ? "" : ", the hold is released";
  const verifyAgain = `Verify the domain again within ${PARKED_DAYS} days and the run keeps its place in the queue. After that it is cancelled${released} and nothing is charged.`;
  const ending = `the run is cancelled${released} and nothing is charged.`;
  const message =
    check.reason === "expired"
      ? `The ownership proof for ${host} has expired. ${verifyAgain}`
      : check.reason === "revoked"
        ? `The ownership proof for ${host} is no longer valid. ${verifyAgain}`
        : check.reason === "proof-missing"
          ? `When your run was about to start, the DNS record, file or meta tag that proves you control ${host} was not there any more. Put it back and the run returns to the queue by itself within a quarter of an hour, at its old place. If the proof is not back within ${PARKED_DAYS} days, ${ending}`
          : check.reason === "private-address"
            ? `${host} now points at a private or reserved address, which we never test. Point it at a public address again and the run returns to the queue by itself within a quarter of an hour, at its old place. If it still points at a private address after ${PARKED_DAYS} days, ${ending}`
            : check.reason === "lookup-failed"
              ? `For half an hour we could not check whether you still control ${host}: the look-up kept failing. The run returns to the queue by itself, at its old place, as soon as the check works again. If the check still fails after ${PARKED_DAYS} days, ${ending}`
              : `We could not confirm any more that you control ${host}. ${verifyAgain}`;
  await tell({
    userId: run.userId,
    kind: "verification_needed",
    // The fix for a private address is the address itself: verifying again would not help.
    title: check.reason === "private-address" ? `Point ${host} at a public address to start your assessment` : `Verify ${host} again to start your assessment`,
    body: message,
    href: "/domains",
    email: true,
  });
  return true;
}

// ---------------------------------------------------------------- reconcile

/** Stop orders whose ten minutes are over. */
export async function enforceStopDeadlines(now = new Date()): Promise<string[]> {
  const overdue = await prisma.run.findMany({
    where: { status: { in: WORKING }, stopRequestedAt: { lte: new Date(now.getTime() - STOP_GRACE_MS) } },
    select: { id: true },
  });
  const done: string[] = [];
  for (const run of overdue) {
    if (await finalizeStop(run.id, { via: "deadline" })) done.push(run.id);
  }
  return done;
}

/** Runs whose worker stopped answering: back in the line, or failed after too many attempts. */
export async function recoverExpiredLeases(now = new Date()): Promise<{ requeued: string[]; failed: string[]; stopped: string[] }> {
  const silentSince = new Date(now.getTime() - LEASE_MS);
  const expired = await prisma.run.findMany({
    where: {
      status: { in: WORKING },
      OR: [
        { leaseExpiresAt: { lt: now } },
        { leaseExpiresAt: null, heartbeatAt: null },
        { leaseExpiresAt: null, heartbeatAt: { lt: silentSince } },
      ],
    },
    select: { id: true, stopRequestedAt: true },
  });
  const result = { requeued: [] as string[], failed: [] as string[], stopped: [] as string[] };
  for (const run of expired) {
    if (run.stopRequestedAt) {
      if (await finalizeStop(run.id, { via: "lease" })) result.stopped.push(run.id);
      continue;
    }
    const after = await requeueRun(run.id, { kind: "lease", reason: "the worker stopped responding", actor: "system" });
    if (!after) continue;
    if (after.status === "QUEUED") result.requeued.push(run.id);
    else result.failed.push(run.id);
  }
  return result;
}

/** Start of the attempt that is running now. */
function attemptStart(run: { egressAssignedAt: Date | null; startedAt: Date | null; heartbeatAt: Date | null }): Date | null {
  return run.egressAssignedAt ?? run.startedAt ?? run.heartbeatAt;
}

async function stopStalledAndOverdue(now: Date): Promise<{ stalled: string[]; timedOut: string[] }> {
  const working = await prisma.run.findMany({
    where: { status: { in: WORKING }, stopRequestedAt: null },
    select: { id: true, status: true, customerBudgetCents: true, egressAssignedAt: true, startedAt: true, heartbeatAt: true },
  });
  const result = { stalled: [] as string[], timedOut: [] as string[] };
  if (working.length === 0) return result;

  const activity = await prisma.runEvent.groupBy({
    by: ["runId"],
    where: { runId: { in: working.map((run) => run.id) } },
    _max: { createdAt: true },
  });
  const lastEvent = new Map(activity.map((row) => [row.runId, row._max.createdAt]));

  for (const run of working) {
    const started = attemptStart(run);
    if (!started) continue;
    const limitMs = durationBand(run.customerBudgetCents).maxMinutes * 60_000;
    if (now.getTime() - started.getTime() > limitMs) {
      const stopped = await stopRun(run.id, { kind: "timeout", reason: "The run passed its time limit.", actor: "system" });
      if (stopped.outcome === "stop-requested") result.timedOut.push(run.id);
      continue;
    }
    // Writing the report can be quiet for a while. Only a scanning run counts as stuck.
    if (run.status !== "RUNNING") continue;
    const seen = lastEvent.get(run.id);
    const lastSign = seen && seen.getTime() > started.getTime() ? seen : started;
    if (now.getTime() - lastSign.getTime() > stallMs()) {
      const stopped = await stopRun(run.id, { kind: "stall", reason: "No progress from the worker.", actor: "system" });
      if (stopped.outcome === "stop-requested") result.stalled.push(run.id);
    }
  }
  return result;
}

/** Runs that waited seven days for something only the customer can fix. */
async function cancelOverdueWaiting(now: Date): Promise<string[]> {
  const cutoff = new Date(now.getTime() - PARKED_MS);
  const cancelled: string[] = [];

  const parked = await prisma.run.findMany({ where: { status: "PENDING_VERIFICATION" }, select: { id: true, updatedAt: true } });
  if (parked.length > 0) {
    const records = await prisma.runAuthorization.findMany({
      where: { runId: { in: parked.map((run) => run.id) } },
      select: { runId: true, recheckedAt: true, recheck: true },
    });
    const parkedAt = new Map(records.map((record) => [record.runId, parkedSince(record.recheck) ?? record.recheckedAt]));
    for (const run of parked) {
      const since = parkedAt.get(run.id) ?? run.updatedAt;
      if (since.getTime() > cutoff.getTime()) continue;
      const done = await finishRun({
        runId: run.id,
        status: "CANCELLED",
        source: "system",
        actor: "system",
        internalCostCents: 0,
        waiveCharge: true,
        error: `Ownership was not verified again within ${PARKED_DAYS} days.`,
        customerNote: `The domain was not verified again within ${PARKED_DAYS} days.`,
        expectStatuses: ["PENDING_VERIFICATION"],
      });
      if (done.settled) cancelled.push(run.id);
    }
  }

  // Runs that are queued but cannot start for want of a report key. They are selected
  // from the open runs themselves, a page at a time, so none is ever left out; the note
  // written when the run was first skipped (run.blocked.report_key) dates the seven days.
  let after: string | null = null;
  for (;;) {
    const waiting: Array<{ id: string; userId: string }> = await prisma.run.findMany({
      where: { status: "QUEUED", queuedAt: { lte: cutoff }, ...(after ? { id: { gt: after } } : {}) },
      select: { id: true, userId: true },
      orderBy: { id: "asc" },
      take: 200,
    });
    if (waiting.length === 0) break;
    after = waiting[waiting.length - 1].id;
    const noted = await prisma.auditLog.findMany({
      where: { action: "run.blocked.report_key", target: { in: waiting.map((run) => `run:${run.id}`) }, createdAt: { lte: cutoff } },
      select: { target: true },
    });
    const overdue = new Set(noted.map((row) => row.target));
    for (const run of waiting) {
      if (!overdue.has(`run:${run.id}`)) continue;
      if (await reportKeyFor(run.userId)) continue;
      const done = await finishRun({
        runId: run.id,
        status: "CANCELLED",
        source: "system",
        actor: "system",
        internalCostCents: 0,
        waiveCharge: true,
        error: `No report key was set within ${PARKED_DAYS} days.`,
        customerNote: `No report passphrase was set within ${PARKED_DAYS} days.`,
        expectStatuses: ["QUEUED"],
      });
      if (done.settled) cancelled.push(run.id);
    }
  }
  return cancelled;
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function momentIn(record: Record<string, unknown>, key: string): Date | null {
  const raw = record[key];
  if (typeof raw !== "string") return null;
  const time = Date.parse(raw);
  return Number.isNaN(time) ? null : new Date(time);
}

/** When a run was parked, from its start record. */
function parkedSince(recheck: unknown): Date | null {
  return momentIn(recordOf(recheck), "parkedAt");
}

/**
 * Parked runs whose domain has a valid proof again go back in line, also when nobody
 * told us about the new proof (a DNS record that was put back, a look-up that works
 * again). The verification flow calls resumeRunsForDomain() itself for an immediate
 * effect; this is the safety net behind it.
 *
 * A look can be a DNS or HTTPS request to the customer's own domain, so each domain is
 * looked at once in ten minutes and a job run looks at 25 domains at most, the one
 * that waited longest first.
 */
async function resumeReverified(now: Date): Promise<string[]> {
  const parked = await prisma.run.findMany({
    where: { status: "PENDING_VERIFICATION" },
    select: { id: true, domainId: true },
    orderBy: { queuedAt: "asc" },
    take: 1000,
  });
  if (parked.length === 0) return [];
  const records = await prisma.runAuthorization.findMany({
    where: { runId: { in: parked.map((run) => run.id) } },
    select: { runId: true, recheck: true },
  });
  const recheckOf = new Map(records.map((record) => [record.runId, recordOf(record.recheck)]));

  // One look per domain. A domain counts as looked at when any of its parked runs says so.
  const lastLook = new Map<string, number>();
  for (const run of parked) {
    const looked = momentIn(recheckOf.get(run.id) ?? {}, "resumeCheckedAt")?.getTime() ?? 0;
    lastLook.set(run.domainId, Math.max(lastLook.get(run.domainId) ?? 0, looked));
  }
  const due = [...lastLook.entries()]
    .filter(([, looked]) => now.getTime() - looked >= RESUME_LOOK_EVERY_MS)
    .sort((left, right) => left[1] - right[1])
    .slice(0, RESUME_LOOKS_PER_JOB);

  const resumed: string[] = [];
  for (const [domainId] of due) {
    const check = await checkOwnershipAtStart(domainId);
    if (check.ok) {
      resumed.push(...(await resumeRunsForDomain(domainId)).resumed);
      continue;
    }
    for (const run of parked) {
      if (run.domainId !== domainId || !recheckOf.has(run.id)) continue;
      await prisma.runAuthorization.updateMany({
        where: { runId: run.id },
        data: { recheck: { ...recheckOf.get(run.id), resumeCheckedAt: now.toISOString() } as Prisma.InputJsonObject },
      });
    }
  }
  return resumed;
}

/**
 * The "runs" job (scheduler.ts): everything about a run that nobody is waiting on.
 * Safe to run twice at once and on two instances: every step is a guarded transition.
 */
/**
 * A run that ended without a report must not have one (finishRun withdraws it). This is
 * the net behind it, for a withdrawal that failed and for uploads that are older than
 * that rule: every job run takes away up to fifty such reports.
 */
async function withdrawLeftoverReports(): Promise<string[]> {
  const leftovers = await prisma.reportBundle.findMany({
    where: { run: { status: { in: ["FAILED", "CANCELLED", "INCONCLUSIVE"] } } },
    select: { runId: true, run: { select: { status: true } } },
    take: 50,
  });
  const withdrawn: string[] = [];
  for (const bundle of leftovers) {
    if (await withdrawReport(bundle.runId, `The run ended ${bundle.run.status}: a run that ends this way has no report.`, "system")) withdrawn.push(bundle.runId);
  }
  return withdrawn;
}

export async function reconcileRuns(): Promise<{
  stopped: string[];
  requeued: string[];
  failed: string[];
  stalled: string[];
  timedOut: string[];
  resumed: string[];
  cancelled: string[];
  withdrawn: string[];
}> {
  const now = new Date();
  const deadline = await enforceStopDeadlines(now);
  const leases = await recoverExpiredLeases(now);
  const stuck = await stopStalledAndOverdue(now);
  const resumed = await resumeReverified(now);
  const cancelled = await cancelOverdueWaiting(now);
  const withdrawn = await withdrawLeftoverReports();
  return {
    stopped: [...deadline, ...leases.stopped],
    requeued: leases.requeued,
    failed: leases.failed,
    stalled: stuck.stalled,
    timedOut: stuck.timedOut,
    resumed,
    cancelled,
    withdrawn,
  };
}
