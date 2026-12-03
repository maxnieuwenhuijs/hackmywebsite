import { requestMetaFrom } from "@/lib/request-meta";
import { canonicalIp } from "@/lib/request-log-core";
import { withWorker } from "@/lib/worker-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/worker/egress: the address the portal sees this worker's requests come from (S2, D2).
// The worker asks it through its normal route, the egress tunnel, and reports the answer as egressIp
// on its heartbeats: an observation, not a copy of its configuration. sourceIp is null when the portal
// cannot tell (no proxy that it trusts reported an address).
export async function GET(request: Request) {
  return withWorker(request, async () => ({
    sourceIp: canonicalIp(requestMetaFrom(request).ip),
    measuredAt: new Date().toISOString(),
  }));
}
