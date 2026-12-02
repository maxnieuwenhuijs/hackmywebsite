import { readWorkerJson, withWorker } from "@/lib/worker-auth";
import { appendRunEvents } from "@/lib/worker-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/worker/runs/:id/events: a batch of events, stored once per (run, seq).
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withWorker(request, async (worker) => {
    const body = await readWorkerJson(request, 3 * 1024 * 1024);
    const { id } = await params;
    return appendRunEvents(worker, id, body);
  });
}
