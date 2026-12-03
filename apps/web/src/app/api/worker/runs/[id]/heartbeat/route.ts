import { requestMetaFrom } from "@/lib/request-meta";
import { readWorkerJson, withWorker } from "@/lib/worker-auth";
import { heartbeatRun } from "@/lib/worker-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/worker/runs/:id/heartbeat: keep the run, and learn about a stop order.
// The address this request came from, behind our own proxy, is the run's measured source address (S2).
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withWorker(request, async (worker) => {
    // The body is optional: a heartbeat without one is still a heartbeat.
    const body = await readWorkerJson(request, 64 * 1024, { optional: true });
    const { id } = await params;
    return heartbeatRun(worker, id, body, { sourceIp: requestMetaFrom(request).ip });
  });
}
