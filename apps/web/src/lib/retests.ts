import type { Run } from "@prisma/client";
import { audit, customerActor } from "@/lib/audit";
import { getTier, planThresholds, spendCents } from "@/lib/assessments";
import { prisma } from "@/lib/db";
import { notify } from "@/lib/notifications";
import { packageForTier, retestDeadline } from "@/lib/packages";
import { holdHost, holdIndex, queueSentence, queueViewForRun } from "@/lib/queue";
import { ownershipSnapshot, reportKeyFor } from "@/lib/run-lifecycle";
import type { TestAuthorization } from "@/lib/test-orders";

// The free retest included with a Pentest or a Deep test (fixed packages, phase 2, as the owner decided on
// 3 December 2026).
//
// A completed test of a package with retestDays (packages.ts) can be tested once more: the same domain and the
// same package, started by the customer from the page of that test within those days after it completed. It needs
// what every test needs at that moment: a valid ownership proof of the domain, a report key, no open review, and a
// new authorization (authorization.RETEST_AUTHORIZATION). It holds nothing and costs nothing: the run carries
// retestOfRunId, wallet.settleRun releases and charges nothing for it, and the worker's meter leaves its charge at
// zero (worker-service.reportProgress).
//
// One test has one retest. Run.retestOfRunId is unique, so of two requests at the same moment (a double click, two
// tabs) one creates the retest and the other finds it. A retest cannot be retested, and a retest that is cancelled,
// fails or ends early is still the one retest of its test.

/** The retest of a run, as its page links to it. */
export type RetestLink = { id: string; status: string; queuedAt: Date };

export type RetestOffer =
  /** No retest: the package has none, the test did not complete, or the run is a retest itself. */
  | { state: "none" }
  /** The retest can be started until `until`. */
  | { state: "available"; until: Date }
  /** The days for the retest are over. */
  | { state: "expired"; until: Date }
  /** The retest exists, whatever became of it since. */
  | { state: "used"; retest: RetestLink };

/** What the page of a run offers about its retest. Pure: the caller loads the run and its retest. */
export function retestOffer(
  run: { tier: string; status: string; finishedAt: Date | null; retestOfRunId: string | null },
  retest: RetestLink | null,
  now: Date = new Date(),
): RetestOffer {
  if (run.retestOfRunId) return { state: "none" };
  if (retest) return { state: "used", retest };
  const until = run.status === "COMPLETE" ? retestDeadline(run.tier, run.finishedAt) : null;
  if (!until) return { state: "none" };
  return until.getTime() > now.getTime() ? { state: "available", until } : { state: "expired", until };
}

/**
 * What a run has used of its price, for the bar on its page. While a run works its charge is that meter
 * (worker-service.reportProgress). A free retest is never charged, so its meter comes from its cost.
 */
export function meterCents(run: { retestOfRunId: string | null; chargedCents: number; internalCostCents: number; customerBudgetCents: number }): number {
  return run.retestOfRunId ? spendCents(run.internalCostCents, run.customerBudgetCents) : run.chargedCents;
}

/** "3 December 2026", in UTC, as the retest copy names a day. */
export function retestDay(date: Date): string {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

export type RetestRefusal =
  | "not-found"
  | "not-included"
  | "not-complete"
  | "expired"
  | "domain"
  | "domain-expired"
  | "hold"
  | "hold-domain"
  | "key"
  | "deletion";

export type RetestResult =
  | { kind: "queued"; run: Run; original: { id: string; tier: string; host: string; finishedAt: Date | null } }
  /** The test has its retest already: a double click, a second tab, or a retest started before. */
  | { kind: "exists"; runId: string }
  | { kind: "refused"; reason: RetestRefusal };

class Refused extends Error {
  constructor(readonly reason: RetestRefusal) {
    super(reason);
  }
}

function refused(reason: RetestRefusal): RetestResult {
  return { kind: "refused", reason };
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "P2002";
}

/** A transaction the database asks to run again (a deadlock between two requests at the same moment). */
function retryable(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "P2034" || /deadlock|try restarting transaction|Record has changed since last read/i.test(String((error as Error | null)?.message ?? ""));
}

/**
 * Queue the free retest of a completed test, once. The run, its authorization record and the audit row are
 * written in one transaction; no money moves. A second request for the same test, also one that arrives at
 * the same moment, gets { kind: "exists" } with the retest that was queued.
 */
export async function queueRetest(input: {
  userId: string;
  accountEmail: string | null;
  originalRunId: string;
  authorization: TestAuthorization;
}): Promise<RetestResult> {
  const original = await prisma.run.findFirst({
    where: { id: input.originalRunId, userId: input.userId },
    include: { domain: { select: { hostname: true } }, retest: { select: { id: true } } },
  });
  if (!original) return refused("not-found");
  if (original.retest) return { kind: "exists", runId: original.retest.id };
  const offer = retestOffer(original, null);
  if (offer.state === "expired") return refused("expired");
  const tier = getTier(original.tier);
  const sold = packageForTier(original.tier);
  if (offer.state !== "available" || !tier || !sold) {
    return refused(original.retestOfRunId || !sold?.retestDays ? "not-included" : "not-complete");
  }

  // The same domain with a valid ownership proof now: the domain row of the test, or the row of the same
  // hostname that the customer verified since (a domain that was removed and added again).
  const now = new Date();
  const domain = await prisma.domain.findFirst({
    where: { userId: input.userId, hostname: original.domain.hostname, status: { in: ["VERIFIED", "EXPIRED"] } },
    orderBy: { verifiedAt: "desc" },
  });
  if (!domain) return refused("domain");
  if (domain.status === "EXPIRED" || (domain.expiresAt && domain.expiresAt.getTime() <= now.getTime())) return refused("domain-expired");

  const actor = customerActor(input.accountEmail);
  // Contract D8, as for every test: no new run while an open review covers this customer or this host.
  const holds = await holdIndex();
  const accountHold = holds.users.get(input.userId) ?? null;
  const hostHold = holds.hosts.get(holdHost(domain.hostname)) ?? null;
  if (accountHold || hostHold) {
    await audit({
      actor,
      action: "run.queue.refused",
      target: `user:${input.userId}`,
      userId: input.userId,
      meta: { reason: accountHold ? "account-hold" : "host-hold", flagId: accountHold ?? hostHold, host: domain.hostname, tier: original.tier, retestOf: original.id },
    }).catch((error: unknown) => console.error("[retests] refusal was not audited:", error instanceof Error ? error.message : error));
    return refused(accountHold ? "hold" : "hold-domain");
  }
  if (!(await reportKeyFor(input.userId))) return refused("key");

  // Read before the transaction, so nothing slow happens while it is open.
  const proof = await ownershipSnapshot(domain.id);
  const authorization = input.authorization;
  const createRetest = (): Promise<Run> =>
    prisma.$transaction(async (tx) => {
      // An account whose deletion is scheduled queues nothing (S3a), checked with the write.
      const owner = await tx.user.findUnique({ where: { id: input.userId }, select: { status: true } });
      if (!owner || owner.status !== "ACTIVE") throw new Refused("deletion");
      const created = await tx.run.create({
        data: {
          userId: input.userId,
          domainId: domain.id,
          url: original.url,
          host: original.host,
          tier: tier.id,
          mode: tier.mode,
          engine: "SWARM",
          status: "QUEUED",
          // The depth of the test it retests: the same cap for the swarm and the same progress updates.
          // Nothing is held for it: customerBudgetCents is the size of the test, not money of the customer.
          customerBudgetCents: original.customerBudgetCents,
          internalCapCents: original.internalCapCents,
          briefingPlan: { thresholds: planThresholds(original.briefingPlan, original.customerBudgetCents), version: 1 },
          language: original.language,
          // Unique: the second request for this test fails here and finds the retest of the first.
          retestOfRunId: original.id,
        },
      });
      await tx.runAuthorization.create({
        data: {
          runId: created.id,
          userId: input.userId,
          accountEmail: authorization.accountEmail || (input.accountEmail ?? ""),
          hostname: domain.hostname,
          url: created.url,
          tier: tier.id,
          mode: tier.mode,
          aggressive: authorization.aggressive,
          statementVersion: authorization.statementVersion,
          statementHash: authorization.statementHash,
          statement: authorization.statement,
          ownershipProofId: proof.proofId,
          ownership: proof.snapshot,
          ip: authorization.ip,
          userAgent: authorization.userAgent,
          acceptedAt: new Date(authorization.acceptedAt),
        },
      });
      await audit({
        tx,
        actor,
        action: "run.queue",
        target: `run:${created.id}`,
        userId: input.userId,
        ip: authorization.ip,
        userAgent: authorization.userAgent,
        meta: {
          host: original.host,
          tier: tier.id,
          package: sold.name,
          mode: tier.mode,
          aggressive: authorization.aggressive,
          budgetCents: 0,
          retestOf: original.id,
          statementVersion: authorization.statementVersion,
          statementHash: authorization.statementHash,
          ownershipProofId: proof.proofId,
        },
      });
      return created;
    });

  for (let attempt = 1; ; attempt++) {
    try {
      return { kind: "queued", run: await createRetest(), original: { id: original.id, tier: original.tier, host: original.host, finishedAt: original.finishedAt } };
    } catch (error) {
      if (error instanceof Refused) return refused(error.reason);
      if (isUniqueViolation(error)) {
        const existing = await prisma.run.findUnique({ where: { retestOfRunId: original.id }, select: { id: true } });
        if (existing) return { kind: "exists", runId: existing.id };
      }
      if (attempt >= 3 || !retryable(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 40 * attempt));
    }
  }
}

/** The queued notice of a retest, in the portal and by mail. */
export async function tellRetestQueued(input: {
  userId: string;
  runId: string;
  host: string;
  original: { tier: string; finishedAt: Date | null };
}): Promise<void> {
  try {
    const view = await queueViewForRun({ id: input.runId, status: "QUEUED" }, { fresh: true });
    const sold = packageForTier(input.original.tier);
    const of = input.original.finishedAt ? ` that completed on ${retestDay(input.original.finishedAt)}` : "";
    await notify({
      userId: input.userId,
      kind: "queued",
      title: "Retest queued",
      body: `Your free retest of ${input.host} is in the queue. ${queueSentence(view)} It is the retest included with your ${sold?.testName ?? "test"}${of}, so nothing is held or charged. We notify you when the run starts.`,
      href: `/assessments/${input.runId}`,
      email: true,
    });
  } catch (error) {
    console.error("[retests] queued notification failed:", error instanceof Error ? error.message : error);
  }
}
