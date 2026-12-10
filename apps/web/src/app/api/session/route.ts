import { sessionEnd } from "@/lib/session-core";
import { currentSession, keepSession } from "@/lib/sessions";

// The sign-in of an open page (src/components/session-watch.tsx, src/lib/session-core.ts).
//
//   GET   how long it still lasts. Asking changes nothing: a page that checks by itself is no activity.
//   POST  somebody is typing or scrolling on the page: the time without activity starts again.
//
// Always a 200: being signed out is an answer here, not an error. Only the caller's own cookie is looked at.

export const dynamic = "force-dynamic";

async function answer(activity: boolean) {
  const session = await currentSession();
  const headers = { "cache-control": "no-store" };
  if (session?.state !== "active") return Response.json({ active: false }, { headers });
  const now = activity ? await keepSession(session) : session;
  return Response.json({ active: true, endsInMs: Math.max(0, sessionEnd(now).at - Date.now()) }, { headers });
}

export async function GET() {
  return answer(false);
}

export async function POST() {
  return answer(true);
}
