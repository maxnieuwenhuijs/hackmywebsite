// Background jobs are switched off in the test stack so tests stay deterministic.
// A test that needs one runs it explicitly, the same way a production cron would.

import { TEST } from "./env.mjs";

/** name: "email" | "runs" | "credits" | "verification" | "retention" | "abuse" | "accounts". Returns { status, body }. */
export async function runJob(name) {
  const response = await fetch(`${TEST.appUrl}/api/internal/jobs/${name}`, {
    method: "POST",
    headers: { "x-cron-secret": TEST.cronSecret },
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}
