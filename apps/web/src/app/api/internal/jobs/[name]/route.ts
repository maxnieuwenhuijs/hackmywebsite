import { timingSafeEqual } from "node:crypto";
import { isJobName, runJob } from "@/lib/scheduler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Run one background job now. For an external cron and for tests.
// POST /api/internal/jobs/<email|runs|credits|verification|retention|abuse|accounts>, header x-cron-secret.

const PLACEHOLDERS = new Set(["replace-with-long-random", "changeme", "secret"]);

function authorized(request: Request) {
  const expected = process.env.CRON_SECRET || "";
  if (expected.length < 16 || PLACEHOLDERS.has(expected)) return false;
  const supplied = request.headers.get("x-cron-secret") || "";
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: Request, { params }: { params: Promise<{ name: string }> }) {
  if (!authorized(request)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { name } = await params;
  if (!isJobName(name)) return Response.json({ error: "Unknown job" }, { status: 404 });
  const result = await runJob(name);
  const status = result.ran ? 200 : result.reason === "error" ? 500 : result.reason === "busy" ? 409 : 501;
  return Response.json(result, { status });
}
