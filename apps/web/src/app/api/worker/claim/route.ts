import { readWorkerJson, withWorker } from "@/lib/worker-auth";
import { claimNextRun } from "@/lib/worker-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/worker/claim: the oldest run that may start, or { run: null }.
// The body is optional: { "scannerUserAgent": "..." } is kept with the run that is handed out,
// { "host": { ... } } feeds the capacity view on /admin/workers (src/lib/capacity.ts), and
// { "version": "..." } is what the worker says it runs, shown on that page.
export async function POST(request: Request) {
  return withWorker(request, async (worker) => {
    const body = await readWorkerJson(request, 64 * 1024, { optional: true });
    const record = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
    return claimNextRun(worker, { scannerUserAgent: record?.scannerUserAgent, hostMetrics: record?.host, version: record?.version });
  });
}
