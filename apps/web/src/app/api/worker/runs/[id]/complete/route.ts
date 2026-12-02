import { readWorkerJson, withWorker } from "@/lib/worker-auth";
import { completeRun } from "@/lib/worker-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/worker/runs/:id/complete: end the run. The charge follows from the internal cost.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withWorker(request, async (worker) => {
    const body = await readWorkerJson(request, 2 * 1024 * 1024);
    const { id } = await params;
    return completeRun(worker, id, body);
  });
}
