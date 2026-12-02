import { readWorkerJson, withWorker } from "@/lib/worker-auth";
import { reportProgress } from "@/lib/worker-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/worker/runs/:id/progress: internal cost, findings snapshot, coverage and
// phase. The portal derives the spend and publishes briefings at the budget thresholds.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withWorker(request, async (worker) => {
    const body = await readWorkerJson(request, 1024 * 1024);
    const { id } = await params;
    return reportProgress(worker, id, body);
  });
}
