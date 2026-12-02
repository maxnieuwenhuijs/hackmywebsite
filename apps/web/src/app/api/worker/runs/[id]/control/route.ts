import { withWorker } from "@/lib/worker-auth";
import { getRunControl } from "@/lib/worker-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/worker/runs/:id/control: { cancelRequested }, with the stop order when there is one.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withWorker(request, async (worker) => {
    const { id } = await params;
    return getRunControl(worker, id);
  });
}
