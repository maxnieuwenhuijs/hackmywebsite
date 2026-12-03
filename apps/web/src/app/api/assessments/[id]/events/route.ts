import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { thoughtFromEvent } from "@/lib/swarm-agents";
import { runLive } from "@/app/(portal)/assessments/live";

export const dynamic = "force-dynamic";

// GET /api/assessments/:id/events[?after=<seq>]
// The live feed of one run for its owner: the swarm notes after `after` (oldest
// first, at most 200 per call) and the state the open run page has to follow.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const afterRaw = new URL(request.url).searchParams.get("after");
  const after = afterRaw && /^\d{1,10}$/.test(afterRaw) ? Number(afterRaw) : 0;

  const run = await prisma.run.findFirst({
    where: { id, userId: user.id },
    select: { id: true, status: true, stopRequestedAt: true, briefingsSent: true, chargedCents: true, internalCostCents: true, findings: true },
  });
  if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const [rows, live] = await Promise.all([
    prisma.runEvent.findMany({
      where: { runId: run.id, type: "thought", seq: { gt: after } },
      orderBy: { seq: "asc" },
      take: 200,
    }),
    runLive(run),
  ]);
  const events = rows.map(thoughtFromEvent).filter((event): event is NonNullable<typeof event> => Boolean(event));
  // lastSeq is where the next call continues, also when a stored note was not fit to show.
  return NextResponse.json({ ...live, events, lastSeq: rows.length > 0 ? rows[rows.length - 1].seq : after });
}
