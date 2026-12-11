import { prisma } from "@/lib/db";
import { cleanFindings, parseStopReason, planThresholds } from "@/lib/assessments";
import { statementInEnglish } from "@/lib/authorization";
import { holdHost } from "@/lib/queue";
import { STOP_GRACE_MS } from "@/lib/run-lifecycle";

// Everything staff need to answer "who authorized this traffic, when, and what did we
// do about it" for one run (docs/ABUSE-RESPONSE.md, steps 3 to 6). Metadata only: no
// finding titles, no notes of the swarm and no report content.
//
// Used by the dossier page and by its JSON export, so both always say the same thing.
// All times are UTC, in ISO 8601.

function iso(date: Date | null | undefined): string | null {
  return date ? date.toISOString() : null;
}

/**
 * The facts of an audit row in the timeline. The note of an expert review (run.review.release, src/lib/deep-review.ts)
 * may name findings, so it stays in the audit log and in the review section of the run file, never in the dossier.
 */
function auditDetail(action: string, meta: unknown): Record<string, unknown> {
  const detail = (meta ?? {}) as Record<string, unknown>;
  if (action !== "run.review.release") return detail;
  return Object.fromEntries(Object.entries(detail).filter(([key]) => key !== "note"));
}

export type RunDossier = NonNullable<Awaited<ReturnType<typeof loadRunDossier>>>;

export async function loadRunDossier(runId: string) {
  const run = await prisma.run.findUnique({
    where: { id: runId },
    include: {
      user: { select: { id: true, email: true, name: true, createdAt: true } },
      domain: true,
      worker: { select: { id: true, name: true, status: true, version: true, egressIp: true, egressRange: true, lastSeenAt: true } },
      bundle: { select: { id: true, keyId: true, sha256: true, bytes: true, createdAt: true, _count: { select: { deliveryCodes: true } } } },
      // The free retest, offered until 9 December 2026 (src/lib/retests.ts): the run this one retests, and the retest of this run.
      retestOf: { select: { id: true, status: true, finishedAt: true } },
      retest: { select: { id: true, status: true, queuedAt: true } },
      // The expert review of a Deep test (src/lib/deep-review.ts). The reviewer's note stays out of the export.
      review: { select: { status: true, createdAt: true, releasedAt: true, releasedBy: true } },
      briefings: { orderBy: { seq: "asc" }, select: { seq: true, thresholdPct: true, createdAt: true } },
      egressAssignments: {
        orderBy: { assignedAt: "asc" },
        include: { worker: { select: { name: true } }, pool: { select: { cidr: true, region: true, provider: true } } },
      },
    },
  });
  if (!run) return null;

  const host = holdHost(run.host);
  const [authorization, flags, systemEvents, auditRows, notes] = await Promise.all([
    prisma.runAuthorization.findUnique({ where: { runId } }),
    prisma.abuseFlag.findMany({
      where: { OR: [{ runId }, { userId: run.userId }, { host: { in: [host, `www.${host}`] } }] },
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
    prisma.runEvent.findMany({ where: { runId, type: { startsWith: "system." } }, orderBy: { createdAt: "asc" }, take: 500 }),
    prisma.auditLog.findMany({ where: { target: `run:${runId}` }, orderBy: { createdAt: "asc" }, take: 500 }),
    prisma.runEvent.count({ where: { runId, type: "thought" } }),
  ]);
  const proof = authorization?.ownershipProofId
    ? await prisma.ownershipProof.findUnique({ where: { id: authorization.ownershipProofId } })
    : null;

  const stop = run.stopRequestedAt ? parseStopReason(run.stopReason) : null;
  const findings = cleanFindings(run.findings);
  const bySeverity: Record<string, number> = {};
  for (const finding of findings) bySeverity[finding.severity] = (bySeverity[finding.severity] ?? 0) + 1;

  const timeline = [
    ...systemEvents.map((event) => ({
      at: event.createdAt.toISOString(),
      source: "run" as const,
      what: event.type.replace(/^system\./, ""),
      actor: null as string | null,
      ip: null as string | null,
      detail: event.payload as Record<string, unknown>,
    })),
    ...auditRows.map((row) => ({
      at: row.createdAt.toISOString(),
      source: "audit" as const,
      what: row.action,
      actor: row.actor as string | null,
      ip: row.ip,
      detail: auditDetail(row.action, row.meta),
    })),
  ].sort((left, right) => left.at.localeCompare(right.at));

  return {
    generatedAt: new Date().toISOString(),
    run: {
      id: run.id,
      status: run.status,
      url: run.url,
      host: run.host,
      tier: run.tier,
      mode: run.mode,
      engine: run.engine,
      premium: run.premium,
      requestedModel: run.requestedModel,
      language: run.language,
      budgetCents: run.customerBudgetCents,
      chargedCents: run.chargedCents,
      // Free retest: nothing was held for this run and nothing is charged (src/lib/retests.ts).
      retestOf: run.retestOf ? { runId: run.retestOf.id, status: run.retestOf.status, finishedAt: iso(run.retestOf.finishedAt) } : null,
      retest: run.retest ? { runId: run.retest.id, status: run.retest.status, queuedAt: run.retest.queuedAt.toISOString() } : null,
      review: run.review
        ? { status: run.review.status, waitingSince: run.review.createdAt.toISOString(), releasedAt: iso(run.review.releasedAt), releasedBy: run.review.releasedBy }
        : null,
      internalCostCents: run.internalCostCents,
      internalCapCents: run.internalCapCents,
      // AI-provider usage reported by the worker (admin cost tool, src/lib/ai-costs.ts).
      inputTokens: run.inputTokens,
      outputTokens: run.outputTokens,
      cacheReadTokens: run.cacheReadTokens,
      aiModel: run.aiModel,
      aiProvider: run.aiProvider,
      apiCostUsdCents: run.apiCostUsdCents,
      apiCostEurCents: run.apiCostEurCents,
      aiUsdEurRate: run.aiUsdEurRate,
      attempts: run.attempts,
      queuedAt: run.queuedAt.toISOString(),
      startedAt: iso(run.startedAt),
      finishedAt: iso(run.finishedAt),
      lastHeartbeatAt: iso(run.heartbeatAt),
      leaseExpiresAt: iso(run.leaseExpiresAt),
      error: run.error,
      briefingThresholds: planThresholds(run.briefingPlan, run.customerBudgetCents),
      briefings: run.briefings.map((briefing) => ({ seq: briefing.seq, thresholdPct: briefing.thresholdPct, at: briefing.createdAt.toISOString() })),
      findings: { total: findings.length, bySeverity },
      swarmNotes: notes,
    },
    customer: {
      userId: run.user.id,
      email: run.user.email,
      name: run.user.name,
      accountSince: run.user.createdAt.toISOString(),
    },
    authorization: authorization
      ? {
          id: authorization.id,
          acceptedAt: authorization.acceptedAt.toISOString(),
          accountEmail: authorization.accountEmail,
          ip: authorization.ip,
          userAgent: authorization.userAgent,
          hostname: authorization.hostname,
          url: authorization.url,
          tier: authorization.tier,
          mode: authorization.mode,
          aggressive: authorization.aggressive,
          statementVersion: authorization.statementVersion,
          statementHash: authorization.statementHash,
          statement: authorization.statement,
          // Null when the customer accepted it in English: then `statement` is the English text.
          statementEnglish: statementInEnglish(authorization),
          ownershipAtQueue: authorization.ownership,
          recheckedAt: iso(authorization.recheckedAt),
          recheck: authorization.recheck,
        }
      : null,
    ownership: {
      proof: proof
        ? {
            id: proof.id,
            method: proof.method,
            hostname: proof.hostname,
            accountEmail: proof.accountEmail,
            verifiedAt: proof.verifiedAt.toISOString(),
            validUntil: proof.validUntil.toISOString(),
            evidenceHash: proof.evidenceHash,
            ip: proof.ip,
            userAgent: proof.userAgent,
            revokedAt: iso(proof.revokedAt),
            revokedBy: proof.revokedBy,
            revokedReason: proof.revokedReason,
          }
        : null,
      domainNow: {
        id: run.domain.id,
        hostname: run.domain.hostname,
        status: run.domain.status,
        method: run.domain.verifiedMethod,
        verifiedAt: iso(run.domain.verifiedAt),
        validUntil: iso(run.domain.expiresAt),
      },
    },
    worker: run.worker
      ? { id: run.worker.id, name: run.worker.name, status: run.worker.status, version: run.worker.version, lastSeenAt: iso(run.worker.lastSeenAt) }
      : null,
    scanner: {
      /** The User-Agent the scanner sent its traffic with in the newest attempt, as the worker reported it. */
      userAgent: run.scannerUserAgent,
    },
    egress: {
      ip: run.egressIp,
      range: run.egressRange,
      assignedAt: iso(run.egressAssignedAt),
      assignments: run.egressAssignments.map((assignment) => ({
        ip: assignment.ip,
        range: assignment.pool.cidr,
        region: assignment.pool.region,
        provider: assignment.pool.provider,
        worker: assignment.worker?.name ?? null,
        from: assignment.assignedAt.toISOString(),
        until: iso(assignment.releasedAt),
      })),
    },
    stop: run.stopRequestedAt
      ? {
          requestedAt: run.stopRequestedAt.toISOString(),
          deadlineAt: new Date(run.stopRequestedAt.getTime() + STOP_GRACE_MS).toISOString(),
          kind: stop?.kind ?? "cancel",
          chargeWaived: Boolean(stop?.waiveCharge),
          reason: stop?.reason ?? "",
          orderedBy: run.stopActor,
          endedAt: iso(run.finishedAt),
        }
      : null,
    holds: flags.map((flag) => ({
      id: flag.id,
      status: flag.status,
      scope: flag.runId ? "run" : flag.userId ? "customer" : "host",
      host: flag.host,
      reason: flag.reason,
      note: flag.note,
      ticketId: flag.ticketId,
      placedBy: flag.createdBy,
      placedAt: flag.createdAt.toISOString(),
      clearedBy: flag.clearedBy,
      clearedAt: iso(flag.clearedAt),
    })),
    report: run.bundle
      ? {
          bundleId: run.bundle.id,
          keyId: run.bundle.keyId,
          sha256: run.bundle.sha256,
          bytes: run.bundle.bytes,
          uploadedAt: run.bundle.createdAt.toISOString(),
          deliveryCodesIssued: run.bundle._count.deliveryCodes,
        }
      : null,
    timeline,
  };
}
