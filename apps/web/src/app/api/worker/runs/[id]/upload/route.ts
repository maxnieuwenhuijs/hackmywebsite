import { readWorkerJson, withWorker } from "@/lib/worker-auth";
import { uploadReportBundle } from "@/lib/worker-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/worker/runs/:id/upload: the sealed report, ciphertext only.
// 25 MB of ciphertext is about 34 MB of base64, plus the envelope.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withWorker(request, async (worker) => {
    const body = await readWorkerJson(request, 36 * 1024 * 1024);
    const { id } = await params;
    return uploadReportBundle(worker, id, body);
  });
}
