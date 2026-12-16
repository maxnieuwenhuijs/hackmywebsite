import { randomUUID } from "node:crypto";
import { Prisma, type Run, type RunAuthorization, type RunStatus, type Worker } from "@prisma/client";
import { prisma } from "@/lib/db";
import { isPublishableRange } from "@/lib/abuse-contact";
import { audit } from "@/lib/audit";
import { sanitizeWorkerMetrics } from "@/lib/capacity";
import { notify, type NotifyInput } from "@/lib/notifications";
import { createDeliveryForBundle, removeBundleFile, validateBundleUpload, writeBundleFile } from "@/lib/report-bundle";
import {
  cleanFindings,
  dueBriefings,
  parseStopReason,
  planThresholds,
  spendCents,
  spendPct,
  type FindingSummary,
} from "@/lib/assessments";
import { QUEUE_ORDER, egressTables, egressVerdict, holdFor, holdIndex, type EgressVerdict } from "@/lib/queue";
import { checkHeartbeatEgress } from "@/lib/run-egress";
import { addressCount, scanSourceText } from "@/lib/scan-source";
import { aiUsdEurRate, modelFor, parseTokenUsage, tokenCostUsd, usdToEurCents, type TokenUsage } from "@/lib/ai-costs";
import {
  LEASE_MS,
  LOOKUP_PATIENCE_MS,
  STOP_GRACE_MS,
  appendSystemEvent,
  checkOwnershipAtStart,
  cleanScannerUserAgent,
  enforceStopDeadlines,
  finalizeStop,
  finishRun,
  parkForVerification,
  recoverExpiredLeases,
  reportKeyFor,
  requeueRun,
  type OwnershipCheck,
} from "@/lib/run-lifecycle";
import { WorkerApiError, workerActor } from "@/lib/worker-auth";

// What a worker can do to a run, behind /api/worker/**. See docs/WORKER-API.md.
// Every write is guarded by "this worker still holds this run and the run is still
// being worked on", so a worker that lost its run cannot touch the next attempt.

const WORKING: RunStatus[] = ["RUNNING", "REPORTING"];
const MAX_EVENTS_PER_BATCH = 200;
const MAX_EVENT_PAYLOAD_CHARS = 12_000;
const MAX_EVENTS_PER_RUN = 20_000;
const MAX_INT = 2_147_483_647;

type Json = Record<string, unknown>;

function isPlainObject(value: unknown): value is Json {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function shortText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim().slice(0, max);
  return text || undefined;
}

/** An object the worker sent, if it is an object of a sensible size. */
function smallObject(value: unknown, maxChars: number): Prisma.InputJsonObject | undefined {
  if (!isPlainObject(value)) return undefined;
  try {
    if (JSON.stringify(value).length > maxChars) return undefined;
  } catch {
    return undefined;
  }
  return value as Prisma.InputJsonObject;
}

function wholeCents(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_INT) {
    throw new WorkerApiError(400, "invalid_number", `${field} must be a whole number of cents, zero or more.`);
  }
  return value;
}

type AiReport = {
  tokens?: TokenUsage;
  model?: string;
  provider?: string;
};

/**
 * The optional AI-usage block of a progress or complete report. A malformed token object
 * is refused (400) instead of being stored as zero: the admin cost tool must never show a
 * cheaper run because the worker sent bad numbers. The block itself is optional; older
 * workers and the mock omit it.
 */
function aiReport(body: unknown): AiReport {
  if (!isPlainObject(body)) return {};
  const record = body as Record<string, unknown>;
  const raw = record.tokens;
  let tokens: TokenUsage | undefined;
  if (raw !== undefined && raw !== null) {
    const parsed = parseTokenUsage(raw);
    if (!parsed) {
      throw new WorkerApiError(400, "invalid_tokens", "tokens is {input, output, cacheRead}, each a whole number, zero or more.");
    }
    tokens = parsed;
  }
  return {
    tokens,
    model: shortText(record.model, 120),
    provider: shortText(record.provider, 40),
  };
}

/**
 * The run columns for a report's AI block. Token counts and the frozen provider cost only
 * go up, like internalCostCents: a late, lower report cannot rewrite the meter. The token
 * cost is calculated from the model's published rates and converted at the current setting,
 * then frozen with the rate so a later FX change does not rewrite history.
 */
function aiUsageUpdate(run: Run, report: AiReport): Prisma.RunUpdateManyMutationInput {
  const data: Prisma.RunUpdateManyMutationInput = {};
  if (report.tokens) {
    data.inputTokens = Math.max(run.inputTokens, report.tokens.input);
    data.outputTokens = Math.max(run.outputTokens, report.tokens.output);
    data.cacheReadTokens = Math.max(run.cacheReadTokens, report.tokens.cacheRead);
  }
  const modelId = report.model ?? run.aiModel ?? undefined;
  if (report.model) data.aiModel = report.model;
  if (report.provider) data.aiProvider = report.provider;
  // For an Elite run the worker reports the gate's model (Ultra) for the whole run, but only the
  // gate runs Ultra: the lanes stay on Flash. This token estimate therefore prices every token at
  // the reported model and is an upper bound for Elite runs; the worker-metered internalCostCents
  // is the real cost and the settlement uses that.
  const model = modelFor(modelId);
  const tokens = report.tokens ?? (run.inputTokens + run.outputTokens + run.cacheReadTokens > 0
    ? { input: run.inputTokens, output: run.outputTokens, cacheRead: run.cacheReadTokens }
    : undefined);
  if (model && tokens) {
    const usdCents = Math.round(tokenCostUsd(tokens, model) * 100);
    const rate = aiUsdEurRate();
    data.apiCostUsdCents = Math.max(run.apiCostUsdCents ?? 0, usdCents);
    data.apiCostEurCents = Math.max(run.apiCostEurCents ?? 0, usdToEurCents(usdCents / 100, rate));
    data.aiUsdEurRate = rate;
  }
  return data;
}

async function tell(input: NotifyInput) {
  try {
    await notify(input);
  } catch (error) {
    console.error(`[worker-api] notification ${input.kind} failed`, error instanceof Error ? error.message : error);
  }
}

async function quietly(label: string, work: () => Promise<unknown>) {
  try {
    await work();
  } catch (error) {
    console.error(`[worker-api] ${label} failed`, error instanceof Error ? error.message : error);
  }
}

async function ownedRun(worker: Worker, runId: string): Promise<Run> {
  const run = await prisma.run.findFirst({ where: { id: runId, workerId: worker.id } });
  if (!run) throw new WorkerApiError(404, "run_not_found", "Run not found for this worker");
  return run;
}

function assertWorking(run: Run) {
  if (!WORKING.includes(run.status)) {
    throw new WorkerApiError(409, "run_not_active", "Run is not active", { status: run.status, cancelRequested: true });
  }
}

/** The stop order as the worker sees it (contract D18). */
function stopOrder(run: Run): { kind: string; requestedAt: string; deadlineAt: string } | null {
  if (!run.stopRequestedAt) return null;
  return {
    kind: parseStopReason(run.stopReason).kind,
    requestedAt: run.stopRequestedAt.toISOString(),
    deadlineAt: new Date(run.stopRequestedAt.getTime() + STOP_GRACE_MS).toISOString(),
  };
}

function workerView(run: Run) {
  const stop = stopOrder(run);
  return {
    status: run.status,
    leaseExpiresAt: run.leaseExpiresAt ? run.leaseExpiresAt.toISOString() : null,
    cancelRequested: Boolean(stop) || run.cancelRequested,
    ...(stop ? { stop } : {}),
    budgetExhausted: spendCents(run.internalCostCents, run.customerBudgetCents) >= run.customerBudgetCents,
  };
}

/** Keep the run with this worker a little longer. Never extends a run that has a stop order. */
async function extendLease(run: Run, worker: Worker, now: Date, extra: Prisma.RunUpdateManyMutationInput = {}): Promise<boolean> {
  const moved = await prisma.run.updateMany({
    where: { id: run.id, workerId: worker.id, status: { in: WORKING }, stopRequestedAt: null },
    data: { heartbeatAt: now, leaseExpiresAt: new Date(now.getTime() + LEASE_MS), ...extra },
  });
  return moved.count === 1;
}

// ------------------------------------------------------------------- claim

/**
 * The address this worker's scan traffic leaves from. A worker without one gets no
 * run, and neither does a worker on a quarantined address: the rule itself lives in
 * queue.ts (egressVerdict), shared with the fleet page and the customer's queue text.
 */
async function egressFor(worker: Worker): Promise<EgressVerdict> {
  return egressVerdict(worker, await egressTables());
}

function concurrencyLimit(worker: Worker): number {
  const raw = isPlainObject(worker.capabilities) ? worker.capabilities.maxConcurrentRuns : null;
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 8 ? raw : 1;
}

/** Write a "this run cannot start because ..." row once per run. True the first time. */
async function blockOnce(run: Run, action: string): Promise<boolean> {
  const target = `run:${run.id}`;
  const seen = await prisma.auditLog.findFirst({ where: { action, target }, select: { id: true } });
  if (seen) return false;
  await audit({ actor: "system", action, target, userId: run.userId, ip: null, userAgent: null });
  return true;
}

type Gate =
  | { ok: true; authorization: RunAuthorization; key: { keyId: string; publicKeySpki: string }; ownership: Extract<OwnershipCheck, { ok: true }> }
  | { ok: false };

/**
 * Contract D8: a run is handed to a worker only with an authorization record, an
 * active report key and a valid ownership proof. Holds are checked by the caller.
 */
async function startGate(run: Run, now: Date): Promise<Gate> {
  const authorization = await prisma.runAuthorization.findUnique({ where: { runId: run.id } });
  if (!authorization) {
    // The record is written a moment after the run itself. Only a run that stays without one is put on record.
    if (now.getTime() - run.createdAt.getTime() > 30_000) await blockOnce(run, "run.blocked.no_authorization");
    return { ok: false };
  }

  const key = await reportKeyFor(run.userId);
  if (!key) {
    if (await blockOnce(run, "run.blocked.report_key")) {
      await tell({
        userId: run.userId,
        kind: "report_key_missing",
        key: "runReportKeyMissing",
        params: { host: run.host },
        href: "/report-key",
        email: true,
      });
    }
    return { ok: false };
  }

  // A look-up that failed a moment ago is not repeated on every poll of every worker.
  const last = isPlainObject(authorization.recheck) ? authorization.recheck : null;
  const failing = last?.transient === true;
  if (failing && authorization.recheckedAt && now.getTime() - authorization.recheckedAt.getTime() < 60_000) {
    return { ok: false };
  }

  const ownership = await checkOwnershipAtStart(run.domainId);
  if (ownership.ok) {
    // The look works again: the retry clock stops.
    if (run.ownershipRetrySince) await prisma.run.updateMany({ where: { id: run.id }, data: { ownershipRetrySince: null } });
    return { ok: true, authorization, key, ownership };
  }
  if (!ownership.transient) {
    // The proof is gone: the run leaves the line and the customer is told (contract D4).
    await parkForVerification(run.id, ownership);
    return { ok: false };
  }

  // We could not look, which says nothing about the proof. The run keeps its place and
  // is skipped for this claim, so the worker is given the next customer's run. Only when
  // looking has failed for half an hour (Run.ownershipRetrySince) is the run parked and
  // the customer told.
  const since = run.ownershipRetrySince ?? now;
  if (now.getTime() - since.getTime() >= LOOKUP_PATIENCE_MS) {
    await parkForVerification(run.id, { reason: "lookup-failed", detail: ownership.detail });
    return { ok: false };
  }
  if (!run.ownershipRetrySince) {
    await prisma.run.updateMany({ where: { id: run.id, status: "QUEUED", ownershipRetrySince: null }, data: { ownershipRetrySince: now } });
  }
  await prisma.runAuthorization.updateMany({
    where: { runId: run.id },
    data: {
      recheckedAt: now,
      recheck: { ok: false, transient: true, reason: ownership.reason, detail: ownership.detail.slice(0, 500), checkedAt: now.toISOString(), since: since.toISOString() },
    },
  });
  return { ok: false };
}

/**
 * Hand the oldest run that may start to this worker. Answers { run: null } when
 * there is nothing to do, with a reason when the worker itself is the cause.
 * `demo` is for the in-process demo worker, which sends no traffic and needs no egress.
 * `hostMetrics` is the optional numbers block of the claim body (worker/host-metrics.mjs).
 * `version` is what the worker says it runs: its client version and the commit it started from.
 */
export async function claimNextRun(
  worker: Worker,
  options: { demo?: boolean; scannerUserAgent?: unknown; hostMetrics?: unknown; version?: unknown } = {},
) {
  const now = new Date();
  // The User-Agent this worker's scanner sends. Kept with the run for abuse replies.
  const scannerUserAgent = cleanScannerUserAgent(options.scannerUserAgent);
  // Host metrics ride on every claim, a busy one included: they feed the capacity view on
  // /admin/workers. Nonsense is dropped, never refused, so an old worker still gets its runs.
  const hostMetrics = sanitizeWorkerMetrics(options.hostMetrics);
  // What the worker runs comes with every claim, not only with a heartbeat: /admin/workers is then
  // right for an idle worker too, and a worker that fell behind a release shows there. It is
  // written when it changed, because a claim comes every few seconds.
  const version = shortText(options.version, 100);
  const versionChanged = version !== undefined && version !== worker.version;
  if (hostMetrics || versionChanged) {
    await quietly("host metrics", () =>
      prisma.worker.updateMany({
        where: { id: worker.id, status: { not: "DISABLED" } },
        data: {
          ...(hostMetrics ? { hostMetrics: hostMetrics as unknown as Prisma.InputJsonObject, hostMetricsAt: now } : {}),
          ...(versionChanged ? { version } : {}),
        },
      }),
    );
  }
  await enforceStopDeadlines(now);
  await recoverExpiredLeases(now);

  // One active run per worker, unless the worker is registered for more.
  const busy = await prisma.run.findMany({
    where: { workerId: worker.id, status: { in: WORKING } },
    select: { id: true },
    orderBy: { startedAt: "asc" },
  });
  if (busy.length >= concurrencyLimit(worker)) {
    return { run: null, reason: "worker_busy", activeRunIds: busy.map((run) => run.id) };
  }

  const egress = options.demo ? null : await egressFor(worker);
  if (egress && !egress.ok) return { run: null, reason: egress.reason };

  const holds = await holdIndex();
  let after: { queuedAt: Date; id: string } | null = null;
  for (;;) {
    const candidates: Run[] = await prisma.run.findMany({
      where: {
        status: "QUEUED",
        stopRequestedAt: null,
        ...(after ? { OR: [{ queuedAt: { gt: after.queuedAt } }, { queuedAt: after.queuedAt, id: { gt: after.id } }] } : {}),
      },
      orderBy: QUEUE_ORDER,
      take: 25,
    });
    if (candidates.length === 0) return { run: null };

    for (const candidate of candidates) {
      after = { queuedAt: candidate.queuedAt, id: candidate.id };
      if (holdFor(candidate, holds)) continue;
      const gate = await startGate(candidate, now);
      if (!gate.ok) continue;

      const claimed = await prisma.run.updateMany({
        where: { id: candidate.id, status: "QUEUED", stopRequestedAt: null },
        data: {
          status: "RUNNING",
          workerId: worker.id,
          startedAt: candidate.startedAt ?? now,
          heartbeatAt: now,
          leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
          attempts: { increment: 1 },
          cancelRequested: false,
          internalCostCents: 0,
          chargedCents: 0,
          // Each attempt starts its own AI meter, like its internal cost meter.
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          aiModel: null,
          aiProvider: null,
          apiCostUsdCents: null,
          apiCostEurCents: null,
          aiUsdEurRate: null,
          egressIp: egress ? egress.ip : null,
          egressRange: egress ? egress.range : null,
          egressAssignedAt: now,
          // S2: this attempt's source address is measured afresh, on its own heartbeats.
          sourceIpMeasured: null,
          sourceIpMeasuredAt: null,
          sourceIpUnmeasuredBeats: 0,
          ownershipRetrySince: null,
          // The newest user agent a worker reported for this run. A claim without one keeps what is known.
          ...(scannerUserAgent ? { scannerUserAgent } : {}),
        },
      });
      // Another worker was faster: take the next one instead of going home empty-handed.
      if (claimed.count === 0) continue;

      // A hold that was placed while we were looking pauses the run again at once.
      if (holdFor(candidate, await holdIndex())) {
        await requeueRun(candidate.id, { kind: "hold", reason: "a hold was placed while the run was claimed", actor: "system", expectWorkerId: worker.id });
        continue;
      }

      const run = await prisma.run.findUniqueOrThrow({ where: { id: candidate.id }, include: { domain: true } });
      const thresholds = planThresholds(run.briefingPlan, run.customerBudgetCents);
      if (egress) {
        await quietly("egress assignment", async () => {
          await prisma.egressAssignment.create({
            data: { poolId: egress.poolId, workerId: worker.id, runId: run.id, ip: egress.ip, status: "ACTIVE", assignedAt: now },
          });
          await prisma.egressPool.updateMany({ where: { id: egress.poolId }, data: { lastAssignedAt: now } });
        });
      }
      // The start record of this attempt: the result of the ownership check, and which attempt it was.
      await quietly("start record", () =>
        prisma.runAuthorization.updateMany({
          where: { runId: run.id },
          data: { recheckedAt: now, recheck: { ...gate.ownership, attempt: run.attempts } },
        }),
      );
      await appendSystemEvent(run.id, "claimed", { attempt: run.attempts, worker: worker.name, egressIp: egress ? egress.ip : null, scannerUserAgent });
      await quietly("audit", () =>
        audit({
          actor: workerActor(worker),
          action: "run.claim",
          target: `run:${run.id}`,
          userId: run.userId,
          meta: { attempt: run.attempts, egressIp: egress ? egress.ip : null, egressRange: egress ? egress.range : null, demo: Boolean(options.demo) },
        }),
      );
      if (run.attempts <= 1) {
        const source = egress && isPublishableRange(egress.range) ? egress : null;
        await tell({
          userId: run.userId,
          kind: "started",
          key: "runStarted",
          params: {
            host: run.host,
            atPcts: thresholds.join(","),
            ...(source ? { source: scanSourceText(source), one: addressCount(source.range) === 1 ? "yes" : "no" } : {}),
          },
          lines: ["runStarted", source ? "scanSource" : null],
          href: `/assessments/${run.id}`,
          email: true,
        });
      }

      const lastEvent = await prisma.runEvent.aggregate({ where: { runId: run.id, seq: { gt: 0 } }, _max: { seq: true } });
      // The context from the customer's previous report is handed over once, here. The portal keeps
      // no copy of it after the claim; the worker keeps it only in the run's scan directory, which is
      // removed when the run ends. (We never had the report itself.)
      if (run.reportContext) {
        await quietly("clear report context", () => prisma.run.update({ where: { id: run.id }, data: { reportContext: Prisma.DbNull } }));
      }
      return {
        run: {
          id: run.id,
          url: run.url,
          host: run.host,
          tier: run.tier,
          mode: run.mode,
          engine: run.engine,
          language: run.language,
          status: run.status,
          aggressive: gate.authorization.aggressive,
          attempt: run.attempts,
          customerBudgetCents: run.customerBudgetCents,
          internalCapCents: run.internalCapCents,
          premium: run.premium,
          requestedModel: run.requestedModel,
          // The context the customer took out of their previous report in the browser (report_context.mjs
          // in the worker). Handed over once, in this claim; the portal clears its copy right after.
          priorContext: run.priorContext !== false && Boolean(run.reportContext),
          reportContext: run.priorContext !== false && run.reportContext && typeof run.reportContext === "object" ? run.reportContext : null,
          briefingPlan: run.briefingPlan,
          queuedAt: run.queuedAt.toISOString(),
          startedAt: run.startedAt ? run.startedAt.toISOString() : null,
        },
        domain: {
          hostname: run.domain.hostname,
          verifiedAt: run.domain.verifiedAt ? run.domain.verifiedAt.toISOString() : null,
          expiresAt: run.domain.expiresAt ? run.domain.expiresAt.toISOString() : null,
        },
        authorization: {
          version: gate.authorization.statementVersion,
          acceptedAt: gate.authorization.acceptedAt.toISOString(),
          aggressive: gate.authorization.aggressive,
        },
        reportKey: gate.key,
        egress: egress ? { ip: egress.ip, range: egress.range, region: egress.region } : null,
        // Events are numbered per run. After a restart the worker continues from here.
        nextEventSeq: (lastEvent._max.seq ?? 0) + 1,
        leaseExpiresAt: run.leaseExpiresAt ? run.leaseExpiresAt.toISOString() : null,
      };
    }
  }
}

// --------------------------------------------------------------- heartbeat

/**
 * Contract D2 (scenario S2): `seen.sourceIp` is the address the portal saw this request come from (the
 * route measures it, behind our own proxy), `egressIp` in the body the address the worker observes. Both
 * are compared with the address the run was given (run-egress.ts): another address ends the run at once,
 * no measured address on two heartbeats in a row ends it too, both INCONCLUSIVE.
 */
export async function heartbeatRun(worker: Worker, runId: string, body: unknown, seen: { sourceIp?: string | null } = {}) {
  const input = isPlainObject(body) ? body : {};
  const version = shortText(input.version, 100);
  const observedIp = shortText(input.egressIp, 64);
  // Optional host numbers (worker/host-metrics.mjs). Bad ones are ignored: a heartbeat is
  // never refused for its metrics, and an older worker sends none at all.
  const hostMetrics = sanitizeWorkerMetrics(input.host);
  const run = await ownedRun(worker, runId);
  assertWorking(run);
  const now = new Date();

  // The traffic must leave from the address this run was given, and the portal must see it do so.
  const egress = await checkHeartbeatEgress({ run, worker, measuredIp: seen.sourceIp ?? null, reportedIp: observedIp ?? null, now });
  if (!egress.ok) {
    throw new WorkerApiError(409, egress.code, egress.message, { status: egress.status, cancelRequested: true, reason: egress.reason });
  }

  if (run.stopRequestedAt) {
    await prisma.run.updateMany({ where: { id: run.id, workerId: worker.id, status: { in: WORKING } }, data: { heartbeatAt: now } });
  } else {
    await extendLease(run, worker, now);
  }
  await prisma.worker.updateMany({
    where: { id: worker.id, status: { not: "DISABLED" } },
    data: {
      lastSeenAt: now,
      status: "ONLINE",
      ...(version ? { version } : {}),
      ...(egress.measured ? { egressLastSeenAt: now } : {}),
      ...(hostMetrics ? { hostMetrics: hostMetrics as unknown as Prisma.InputJsonObject, hostMetricsAt: now } : {}),
    },
  });

  const fresh = (await prisma.run.findUnique({ where: { id: run.id } })) ?? run;
  return { ...workerView(fresh), heartbeatAt: (fresh.heartbeatAt ?? now).toISOString(), sourceIpMeasured: fresh.sourceIpMeasured };
}

// ----------------------------------------------------------------- control

export async function getRunControl(worker: Worker, runId: string) {
  const run = await ownedRun(worker, runId);
  if (!WORKING.includes(run.status)) return { cancelRequested: true, ended: true, status: run.status };
  const stop = stopOrder(run);
  return { cancelRequested: Boolean(stop) || run.cancelRequested, ...(stop ? { stop } : {}) };
}

// ------------------------------------------------------------------ events

export async function appendRunEvents(worker: Worker, runId: string, body: unknown) {
  const run = await ownedRun(worker, runId);
  assertWorking(run);
  const events = isPlainObject(body) ? body.events : null;
  if (!Array.isArray(events) || events.length > MAX_EVENTS_PER_BATCH) {
    throw new WorkerApiError(400, "invalid_batch", `Send an "events" array of at most ${MAX_EVENTS_PER_BATCH} events.`);
  }
  const rows: Array<{ runId: string; seq: number; type: string; payload: Prisma.InputJsonObject }> = [];
  for (const raw of events) {
    if (!isPlainObject(raw)) throw new WorkerApiError(400, "invalid_event", "Every event is an object with seq, type and payload.");
    const { seq, type, payload } = raw;
    if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 1 || seq > MAX_INT) {
      throw new WorkerApiError(400, "invalid_event", "seq must be a whole number, 1 or higher.");
    }
    if (typeof type !== "string" || !/^[a-z][a-z0-9_.-]{0,49}$/i.test(type) || type.toLowerCase().startsWith("system.")) {
      throw new WorkerApiError(400, "invalid_event", "type must be a short word. The prefix system. is reserved.");
    }
    if (!isPlainObject(payload)) throw new WorkerApiError(400, "invalid_event", "payload must be an object.");
    if (JSON.stringify(payload).length > MAX_EVENT_PAYLOAD_CHARS) {
      throw new WorkerApiError(400, "event_too_large", `An event payload may be at most ${MAX_EVENT_PAYLOAD_CHARS} characters of JSON.`);
    }
    rows.push({ runId, seq, type, payload: payload as Prisma.InputJsonObject });
  }
  if (rows.length === 0) return { accepted: 0 };

  const stored = await prisma.runEvent.count({ where: { runId, seq: { gt: 0 } } });
  if (stored + rows.length > MAX_EVENTS_PER_RUN) {
    throw new WorkerApiError(409, "event_limit", `A run keeps at most ${MAX_EVENTS_PER_RUN} events.`);
  }
  // Events are idempotent by (run, seq): a batch that is sent twice is stored once.
  const inserted = await prisma.runEvent.createMany({ data: rows, skipDuplicates: true });
  await extendLease(run, worker, new Date());
  const duplicates = rows.length - inserted.count;
  return duplicates > 0 ? { accepted: inserted.count, duplicates } : { accepted: inserted.count };
}

// ---------------------------------------------------------------- progress

const SEVERITY_ORDER = ["critical", "high", "medium", "low", "info"];

function briefingFindings(findings: FindingSummary[]): Array<{ title: string; severity: string }> {
  return [...findings]
    .sort((left, right) => SEVERITY_ORDER.indexOf(left.severity) - SEVERITY_ORDER.indexOf(right.severity))
    .slice(0, 6)
    .map((finding) => ({ title: finding.title, severity: finding.severity }));
}

/**
 * Contract D15: the worker says where the run stands (internal cost, a snapshot of
 * the findings, coverage, phase). The portal turns that into the customer's view:
 * spend against the cap, the live findings list and a briefing each time a budget
 * threshold is passed. Safe to send twice: a briefing is created once per threshold.
 */
export async function reportProgress(worker: Worker, runId: string, body: unknown) {
  if (!isPlainObject(body)) throw new WorkerApiError(400, "invalid_body", "Send an object with internalCostCents.");
  const reported = wholeCents(body.internalCostCents, "internalCostCents");
  if (reported === undefined) throw new WorkerApiError(400, "invalid_number", "internalCostCents is required.");
  const phase = body.phase === undefined || body.phase === null ? null : String(body.phase).toLowerCase();
  if (phase !== null && phase !== "scanning" && phase !== "reporting") {
    throw new WorkerApiError(400, "invalid_phase", 'phase is "scanning" or "reporting".');
  }
  const findings = Array.isArray(body.findings) ? cleanFindings(body.findings) : undefined;
  const coverage = smallObject(body.coverage, 12_000);
  const agentStats = smallObject(body.agentStats, 4_000);
  const summary = shortText(body.summary, 2_000);
  const scannerUserAgent = cleanScannerUserAgent(body.scannerUserAgent);
  const ai = aiReport(body);

  const run = await ownedRun(worker, runId);
  assertWorking(run);
  const now = new Date();
  if (scannerUserAgent && scannerUserAgent !== run.scannerUserAgent) {
    await quietly("scanner user agent", () =>
      prisma.run.updateMany({ where: { id: run.id, workerId: worker.id, status: { in: WORKING } }, data: { scannerUserAgent } }),
    );
  }

  // Cost only goes up: an older report that arrives late cannot lower the meter.
  const internalCostCents = Math.max(run.internalCostCents, reported);
  const spentCents = spendCents(internalCostCents, run.customerBudgetCents);
  // A free retest queued before that offer ended (retests.ts) is never charged: its charge stays at zero while the
  // meter runs on its cost.
  const data: Prisma.RunUpdateManyMutationInput = {
    internalCostCents,
    chargedCents: run.retestOfRunId ? 0 : spentCents,
    ...aiUsageUpdate(run, ai),
  };
  if (findings) data.findings = findings as unknown as Prisma.InputJsonArray;
  if (coverage) data.coverage = coverage;
  const saved = await prisma.run.updateMany({ where: { id: run.id, workerId: worker.id, status: { in: WORKING } }, data });
  if (saved.count === 0) throw new WorkerApiError(409, "run_not_active", "Run is not active", { cancelRequested: true });
  await extendLease(run, worker, now);

  let phaseChanged = false;
  if (phase === "reporting" && run.status === "RUNNING" && !run.stopRequestedAt) {
    const moved = await prisma.run.updateMany({ where: { id: run.id, workerId: worker.id, status: "RUNNING" }, data: { status: "REPORTING" } });
    phaseChanged = moved.count === 1;
  }

  // Briefings. Nothing new is published for a run that is being stopped.
  const thresholds = planThresholds(run.briefingPlan, run.customerBudgetCents);
  const created: Array<{ seq: number; thresholdPct: number }> = [];
  if (!run.stopRequestedAt) {
    const published = await prisma.runBriefing.findMany({ where: { runId: run.id }, select: { seq: true } });
    const due = dueBriefings({
      thresholds,
      spentCents,
      capCents: run.customerBudgetCents,
      publishedSeqs: published.map((briefing) => briefing.seq),
    });
    const current = findings ?? cleanFindings(run.findings);
    for (const item of due) {
      const inserted = await prisma.runBriefing.createMany({
        data: [
          {
            runId: run.id,
            seq: item.seq,
            thresholdPct: item.thresholdPct,
            status: "SENT",
            title: `Progress update ${item.seq} of ${thresholds.length}`,
            summary:
              summary ??
              `${current.length} finding${current.length === 1 ? "" : "s"} so far at ${item.thresholdPct}% of the budget. The swarm is still working, so this snapshot is preliminary.`,
            findings: briefingFindings(current) as unknown as Prisma.InputJsonArray,
            coverage: coverage ?? undefined,
            agentStats: agentStats ?? undefined,
            deliveredAt: now,
          },
        ],
        skipDuplicates: true,
      });
      // Only the request that really created the row announces it.
      if (inserted.count === 1) created.push(item);
    }
    if (created.length > 0) {
      const total = await prisma.runBriefing.count({ where: { runId: run.id } });
      await prisma.run.updateMany({ where: { id: run.id }, data: { briefingsSent: total } });
      for (const item of created) {
        await tell({
          userId: run.userId,
          kind: "briefing",
          key: "runBriefing",
          params: { seq: String(item.seq), host: run.host, count: current.length, pct: String(item.thresholdPct) },
          href: `/assessments/${run.id}`,
          email: true,
        });
      }
    }
  }

  // One line in the run's timeline, at most once a minute unless something happened.
  const lastNote = await prisma.runEvent.findFirst({
    where: { runId: run.id, type: "system.progress" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (created.length > 0 || phaseChanged || !lastNote || now.getTime() - lastNote.createdAt.getTime() >= 60_000) {
    await appendSystemEvent(run.id, "progress", {
      internalCostCents,
      spentPct: spendPct(spentCents, run.customerBudgetCents),
      phase: phase ?? (run.status === "REPORTING" ? "reporting" : "scanning"),
      findings: (findings ?? cleanFindings(run.findings)).length,
      briefings: created.map((item) => item.seq),
      ...(ai.tokens ? { tokens: ai.tokens } : {}),
      ...(ai.model ? { model: ai.model } : {}),
    });
  }

  const fresh = (await prisma.run.findUnique({ where: { id: run.id } })) ?? run;
  return {
    ...workerView(fresh),
    spentCents,
    spentPct: spendPct(spentCents, run.customerBudgetCents),
    briefingsSent: fresh.briefingsSent,
    briefingsCreated: created.map((item) => item.seq),
  };
}

// ------------------------------------------------------------------ upload

async function markReporting(run: Run, worker: Worker): Promise<boolean> {
  const now = new Date();
  const moved = await prisma.run.updateMany({
    where: { id: run.id, workerId: worker.id, status: { in: WORKING } },
    data: { status: "REPORTING", heartbeatAt: now, ...(run.stopRequestedAt ? {} : { leaseExpiresAt: new Date(now.getTime() + LEASE_MS) }) },
  });
  return moved.count === 1;
}

export async function uploadReportBundle(worker: Worker, runId: string, body: unknown) {
  const run = await ownedRun(worker, runId);
  assertWorking(run);
  const stop = run.stopRequestedAt ? parseStopReason(run.stopReason) : null;
  if (stop && (stop.kind === "kill" || stop.kind === "hold")) {
    throw new WorkerApiError(409, "run_stopped", "This run was stopped. Do not upload a report for it.", { cancelRequested: true, stop: stopOrder(run) });
  }

  const checked = validateBundleUpload(body);
  if (!checked.ok) throw new WorkerApiError(400, "invalid_bundle", checked.error);

  // Contract D21: a report is sealed to the key that is active now. A worker that
  // still holds an older key gets the current one back and seals again.
  const activeKey = await reportKeyFor(run.userId);
  if (!activeKey) throw new WorkerApiError(409, "no_report_key", "The customer has no active report key.");
  if (checked.keyId !== activeKey.keyId) {
    throw new WorkerApiError(409, "stale_key", "The report was sealed to a key that is not the active one. Seal it to the key in this answer and upload again.", {
      reportKey: activeKey,
    });
  }

  const existing = await prisma.reportBundle.findUnique({ where: { runId } });
  if (existing) {
    // The same bundle again (the first answer got lost): fine. A different one: no.
    if (existing.sha256 !== checked.sha256) throw new WorkerApiError(409, "bundle_exists", "A different bundle was already uploaded for this run.");
    if (!(await markReporting(run, worker))) throw new WorkerApiError(409, "run_not_active", "Run is not active", { cancelRequested: true });
    return { bundleId: existing.id, bytes: existing.bytes };
  }

  const bundleId = `report_${randomUUID()}`;
  // The file name, not a path: the report area decides where bundles live.
  const { storageKey } = await writeBundleFile(bundleId, checked.ciphertext);
  try {
    const bundle = await prisma.reportBundle.create({
      data: {
        id: bundleId,
        runId,
        keyId: checked.keyId,
        storageKey,
        envelope: checked.envelope as Prisma.InputJsonObject,
        sha256: checked.sha256,
        bytes: checked.ciphertext.length,
        plaintextDeletedAt: new Date(),
      },
    });
    if (!(await markReporting(run, worker))) {
      await prisma.reportBundle.deleteMany({ where: { id: bundle.id } }).catch(() => undefined);
      throw new WorkerApiError(409, "run_not_active", "Run is not active", { cancelRequested: true });
    }
    return { bundleId: bundle.id, bytes: bundle.bytes };
  } catch (error) {
    await removeBundleFile(storageKey);
    if (error instanceof WorkerApiError) throw error;
    // Two uploads at the same moment: the one that lost answers like a repeat.
    const winner = await prisma.reportBundle.findUnique({ where: { runId } });
    if (winner && winner.sha256 === checked.sha256) return { bundleId: winner.id, bytes: winner.bytes };
    if (winner) throw new WorkerApiError(409, "bundle_exists", "A different bundle was already uploaded for this run.");
    throw error;
  }
}

// ---------------------------------------------------------------- complete

const FINAL = ["COMPLETE", "PARTIAL", "FAILED", "CANCELLED", "INCONCLUSIVE"] as const;
type WorkerFinal = (typeof FINAL)[number];

/**
 * The worker ends its run. The charge is derived from the internal cost
 * (contract D9): a chargedCents in the body is ignored.
 */
export async function completeRun(worker: Worker, runId: string, body: unknown) {
  if (!isPlainObject(body)) throw new WorkerApiError(400, "invalid_body", "Send an object with a status.");
  const status = String(body.status ?? "").toUpperCase() as WorkerFinal;
  if (!FINAL.includes(status)) {
    throw new WorkerApiError(400, "invalid_status", `status is one of ${FINAL.join(", ")}.`);
  }
  const reportedCost = wholeCents(body.internalCostCents, "internalCostCents");
  // The list as the worker sent it decides whether the result is clean. The portal keeps the short form.
  const workerFindings = Array.isArray(body.findings) ? body.findings : undefined;
  const findings = workerFindings ? cleanFindings(workerFindings) : undefined;
  const coverage = smallObject(body.coverage, 12_000);
  const errorText = typeof body.error === "string" ? body.error.slice(0, 4000) : undefined;
  const ai = aiReport(body);

  const run = await ownedRun(worker, runId);
  assertWorking(run);
  const actor = workerActor(worker);
  const internalCostCents = Math.max(run.internalCostCents, reportedCost ?? 0);
  const finished = status === "COMPLETE" || status === "PARTIAL";

  // Freeze this attempt's AI usage before the run is settled, also on a stop order:
  // the admin cost tool reads it after the run is finished.
  const aiData = aiUsageUpdate(run, ai);
  if (Object.keys(aiData).length > 0) {
    const savedAi = await prisma.run.updateMany({ where: { id: run.id, workerId: worker.id, status: { in: WORKING } }, data: aiData });
    if (savedAi.count === 0) throw new WorkerApiError(409, "run_not_active", "Run is not active", { cancelRequested: true });
  }

  // A stop order decides how the run ends, unless the run was already done when a
  // plain cancel, stall or time limit arrived: then the finished work stands.
  const stop = run.stopRequestedAt ? parseStopReason(run.stopReason) : null;
  if (stop && !(finished && (stop.kind === "cancel" || stop.kind === "stall" || stop.kind === "timeout"))) {
    const ended = await finalizeStop(run.id, { via: "worker", workerId: worker.id, internalCostCents, actor });
    if (!ended) throw new WorkerApiError(409, "run_not_active", "Run is not active", { cancelRequested: true });
    return { status: ended.status, chargedCents: ended.chargedCents, bundleId: null };
  }

  const bundle = await prisma.reportBundle.findUnique({ where: { runId } });
  if (finished && !bundle) {
    // Contract D8: no sealed report, no completed run. The customer never pays for a report that does not exist.
    throw new WorkerApiError(409, "bundle_required", "Upload the sealed report before completing a run as COMPLETE or PARTIAL.");
  }

  // A worker that gives up without a stop order has failed the run, whatever it calls it.
  const finalStatus = status === "CANCELLED" ? "FAILED" : status;
  const done = await finishRun({
    runId: run.id,
    status: finalStatus,
    source: "worker",
    actor,
    internalCostCents,
    findings: findings as unknown,
    coverage,
    workerFindings,
    error: finished ? undefined : (errorText ?? (status === "CANCELLED" ? "The worker cancelled the run without a stop order." : "The worker reported a failure.")),
    expectWorkerId: worker.id,
  });
  if (!done.settled || !done.run) throw new WorkerApiError(409, "run_not_active", "Run is not active", { cancelRequested: true });

  if (finished && bundle) {
    // The report area tells the customer: one notice in the portal and the one mail with
    // the delivery code. Only when that could not happen does the customer hear it from here.
    let announced = false;
    try {
      const delivery = await createDeliveryForBundle(bundle.id);
      // A Deep report held for its expert review is announced by deep-review.ts, when the run is settled.
      announced = delivery.status === "ok" || delivery.status === "exists" || delivery.status === "review";
    } catch (error) {
      console.error("[worker-api] delivery failed", error instanceof Error ? error.message : error);
    }
    if (!announced) {
      await tell({
        userId: run.userId,
        kind: "complete",
        key: "runFinishedNoCode",
        params: { host: run.host },
        href: `/assessments/${run.id}`,
      });
    }
  }
  return { status: done.run.status, chargedCents: done.chargedCents, bundleId: finished && bundle ? bundle.id : null };
}
