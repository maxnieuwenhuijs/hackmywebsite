import { storeRequestLog } from "@/lib/request-log";
import { readWorkerJson, withWorker } from "@/lib/worker-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/worker/runs/:id/request-log: the request log of this attempt, uploaded at the end of the
// run with the report (S2, D3): { "format": "jsonl", "jsonl": "<one row per line>" }. 100,000 rows of
// a few hundred characters each, JSON-escaped, fit in the limit.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withWorker(request, async (worker) => {
    const body = await readWorkerJson(request, 48 * 1024 * 1024);
    const { id } = await params;
    return storeRequestLog(worker, id, body);
  });
}
