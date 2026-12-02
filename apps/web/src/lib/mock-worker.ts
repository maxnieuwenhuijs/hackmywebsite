import { createHash, randomBytes } from "node:crypto";
import type { Worker } from "@prisma/client";
import { prisma } from "@/lib/db";
import { devFlag } from "@/lib/dev-flags";
import { createReportBundleForRun } from "@/lib/report-bundle";
import { finalizeStop, finishRun } from "@/lib/run-lifecycle";
import { workerActor } from "@/lib/worker-auth";
import { appendRunEvents, claimNextRun, heartbeatRun, reportProgress } from "@/lib/worker-service";

// The demo worker: an in-process stand-in for the scanner, for a local preview only
// (DEMO_MODE=1 on a local deployment). It is registered as its own worker,
// "demo-worker", claims through the same code as a real worker and only ever touches
// the runs it claimed itself. It sends no traffic and its findings are made up.

const DEMO_WORKER = "demo-worker";
const globalForMock = globalThis as unknown as { __hmwMockStarted?: boolean };
let busy = false;

const FINDINGS = [
  { title: "Missing access-control check on a customer object", severity: "critical", status: "confirmed", endpoint: "/api/records/1005" },
  { title: "Session token signature is not verified", severity: "critical", status: "confirmed", endpoint: "/api/session" },
  { title: "Internal fetch through the avatar URL parameter", severity: "high", status: "confirmed", endpoint: "/api/avatar?url=" },
  { title: "Private file readable by another account", severity: "high", status: "confirmed", endpoint: "/api/files/1001" },
  { title: "Restricted download path is bypassable", severity: "medium", status: "confirmed", endpoint: "/download?file=" },
  { title: "Missing security headers and cookie flags", severity: "low", status: "confirmed", endpoint: "/" },
];

const THOUGHTS = [
  { at: 0, agent: "mapper", tag: "surface", important: false, text: "I mapped the public surface first: login, password reset, upload and the invoice routes. The reset flow returned a different response for a known email, so I am keeping that thread." },
  { at: 0, agent: "authz", tag: "access", important: false, text: "The login form behaves differently when the email exists. That is a useful oracle, but not enough on its own. I am checking what the session token actually validates." },
  { at: 0, agent: "injector", tag: "input", important: false, text: "The avatar endpoint accepts a full URL. I am testing whether it will fetch an internal address instead of an image." },
  { at: 0.12, agent: "chain", tag: "chain", important: true, text: "There is a pattern here: anonymous read, predictable object ids, and a role claim the client can choose. I am going to test whether those three compose into a real chain." },
  { at: 0.25, agent: "authz", tag: "warning", important: true, text: "The admin route checks the role claim in the request body, not the role on the server. A crafted session may be enough to open the console." },
  { at: 0.35, agent: "injector", tag: "warning", important: true, text: "The download filter can be bypassed with a doubled slash. I am reading one restricted test file to confirm the path traversal." },
  { at: 0.48, agent: "exploiter", tag: "warning", important: true, text: "I can read a private invoice from another account. I am stopping at read access, recording the exact response, and not touching any customer data." },
  { at: 0.58, agent: "chain", tag: "chain", important: true, text: "The file read exposes credentials. Those credentials open the admin console. This is the shortest route from anonymous visitor to administrator." },
  { at: 0.68, agent: "mapper", tag: "surface", important: false, text: "The edge route is reachable without the internal header. There is no allowlist on this path from the public internet." },
  { at: 0.78, agent: "authz", tag: "warning", important: true, text: "The admin API trusts a forged role header and the session is not bound to step-up authentication. I am keeping this as the primary access-control finding." },
  { at: 0.87, agent: "reporter", tag: "evidence", important: false, text: "I captured the request and response for every step. The chain replays from an anonymous session, so the final report can show the exact path." },
  { at: 0.95, agent: "exploiter", tag: "safety", important: false, text: "Proof was captured on my own test object. No customer data was changed and no state was left behind." },
  { at: 1, agent: "reporter", tag: "report", important: false, text: "Sealing the evidence and handing the chain to the final report. The live briefings only carry the current snapshot." },
];

function findingsFor(progress: number) {
  const count = progress >= 1 ? FINDINGS.length : Math.max(1, Math.ceil(progress * FINDINGS.length));
  return FINDINGS.slice(0, count);
}

export function startMockWorker() {
  if (!devFlag("DEMO_MODE")) return;
  if (globalForMock.__hmwMockStarted) return;
  globalForMock.__hmwMockStarted = true;
  const timer = setInterval(() => {
    void tick();
  }, 3_000);
  timer.unref?.();
  void tick();
}

/** The demo worker's own row. Its token is random and thrown away: nobody can call the worker API as the demo worker. */
async function demoWorker(): Promise<Worker> {
  const existing = await prisma.worker.findUnique({ where: { name: DEMO_WORKER } });
  if (existing) {
    if (existing.status === "DISABLED") return existing;
    const lastSeenAt = new Date();
    await prisma.worker.updateMany({ where: { id: existing.id, status: { not: "DISABLED" } }, data: { status: "ONLINE", lastSeenAt, version: "demo" } });
    return { ...existing, status: "ONLINE" as const, lastSeenAt, version: "demo" };
  }
  return prisma.worker.create({
    data: {
      name: DEMO_WORKER,
      tokenHash: createHash("sha256").update(randomBytes(32)).digest("hex"),
      status: "ONLINE",
      version: "demo",
      capabilities: { demo: true, maxConcurrentRuns: 4 },
      lastSeenAt: new Date(),
    },
  });
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const worker = await demoWorker();
    if (worker.status === "DISABLED") return;
    await claimNextRun(worker, { demo: true });

    const mine = await prisma.run.findMany({
      where: { workerId: worker.id, status: { in: ["RUNNING", "REPORTING"] } },
      orderBy: { startedAt: "asc" },
    });
    for (const run of mine) {
      try {
        await work(worker, run);
      } catch (error) {
        console.error(`[demo-worker] run ${run.id}`, error instanceof Error ? error.message : error);
      }
    }
  } catch (error) {
    console.error("[demo-worker]", error instanceof Error ? error.message : error);
  } finally {
    busy = false;
  }
}

async function work(worker: Worker, run: { id: string; stopRequestedAt: Date | null; egressAssignedAt: Date | null; startedAt: Date | null; internalCapCents: number }) {
  const actor = workerActor(worker);
  if (run.stopRequestedAt) {
    await finalizeStop(run.id, { via: "worker", workerId: worker.id, actor });
    return;
  }
  const started = (run.egressAssignedAt ?? run.startedAt ?? new Date()).getTime();
  const duration = Math.max(5_000, Number(process.env.MOCK_RUN_DURATION_MS || 15_000));
  const progress = Math.min(1, (Date.now() - started) / duration);
  const findings = findingsFor(progress);
  const coverage = { routesProbed: Math.round(progress * 42), agents: ["mapper", "authz", "injector", "chain"], complete: progress >= 1 };

  await heartbeatRun(worker, run.id, { version: "demo" });
  const due = THOUGHTS.map((thought, index) => ({ seq: index + 1, type: "thought", payload: { agent: thought.agent, tag: thought.tag, important: thought.important, text: thought.text }, at: thought.at }))
    .filter((event) => progress >= event.at)
    .map(({ seq, type, payload }) => ({ seq, type, payload }));
  // Sent again on every tick: events are stored once per (run, seq).
  if (due.length > 0) await appendRunEvents(worker, run.id, { events: due });

  const internalCostCents = Math.round(run.internalCapCents * progress);
  await reportProgress(worker, run.id, {
    internalCostCents,
    findings,
    coverage,
    agentStats: { active: progress < 1 ? 3 : 0, completed: Math.round(progress * 4), failed: 0 },
    phase: progress >= 1 ? "reporting" : "scanning",
  });
  if (progress < 1) return;

  const done = await finishRun({
    runId: run.id,
    status: "COMPLETE",
    source: "mock",
    actor,
    internalCostCents,
    findings,
    coverage,
    workerFindings: findings,
    expectWorkerId: worker.id,
  });
  if (!done.settled) return;
  try {
    await createReportBundleForRun(run.id);
  } catch (error) {
    console.error("[demo-worker] report bundle", error instanceof Error ? error.message : error);
  }
}
