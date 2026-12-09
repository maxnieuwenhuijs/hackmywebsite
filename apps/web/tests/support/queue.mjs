// The run queue is global: one first-in-first-out line for every customer.
// A test that claims runs must start from an empty queue, or it will pick up
// a run that another test left behind.

import { prisma } from "./db.mjs";

const ACTIVE = ["QUEUED", "RUNNING", "REPORTING"];

/**
 * Take every active run out of the queue (test database only) and release its hold.
 * Pass keepRunIds for runs the calling test still needs. Returns how many were removed.
 */
export async function drainQueue({ keepRunIds = [] } = {}) {
  const runs = await prisma.run.findMany({
    where: { status: { in: ACTIVE }, ...(keepRunIds.length ? { id: { notIn: keepRunIds } } : {}) },
  });
  for (const run of runs) {
    await prisma.$transaction(async (tx) => {
      const wallet = await tx.wallet.findUnique({ where: { userId: run.userId } });
      // A free retest, queued before that offer ended on 9 December 2026 (src/lib/retests.ts), holds nothing: there is nothing to release.
      if (wallet && !run.retestOfRunId) {
        await tx.wallet.update({
          where: { userId: run.userId },
          data: { heldCents: Math.max(0, wallet.heldCents - run.customerBudgetCents) },
        });
      }
      await tx.run.update({
        where: { id: run.id },
        data: {
          status: "CANCELLED",
          cancelRequested: true,
          finishedAt: new Date(),
          leaseExpiresAt: null,
          error: "Removed by test setup (drainQueue)",
        },
      });
    });
  }
  return runs.length;
}

/** Make a claimed run look abandoned: its lease ended `secondsAgo` seconds ago. */
export async function expireLease(runId, { secondsAgo = 60 } = {}) {
  const past = new Date(Date.now() - secondsAgo * 1000);
  return prisma.run.update({ where: { id: runId }, data: { leaseExpiresAt: past, heartbeatAt: past } });
}

/** Poll the database until the run reaches one of the given statuses. Returns the run row. */
export async function waitForRunStatus(runId, statuses, { timeoutMs = 20_000 } = {}) {
  const wanted = Array.isArray(statuses) ? statuses : [statuses];
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await prisma.run.findUnique({ where: { id: runId } });
    if (last && wanted.includes(last.status)) return last;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Run ${runId} did not reach ${wanted.join(" or ")} within ${timeoutMs} ms (last status: ${last?.status ?? "missing"})`);
}
