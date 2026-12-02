import { readWorkerJson, withWorker } from "@/lib/worker-auth";
import { claimNextRun } from "@/lib/worker-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/worker/claim: the oldest run that may start, or { run: null }.
// The body is optional: { "scannerUserAgent": "..." } is kept with the run that is handed out.
export async function POST(request: Request) {
  return withWorker(request, async (worker) => {
    const body = await readWorkerJson(request, 64 * 1024, { optional: true });
    const scannerUserAgent = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).scannerUserAgent : undefined;
    return claimNextRun(worker, { scannerUserAgent });
  });
}
