import { runRetention as runReportRetention, type RetentionResult } from "@/lib/report-bundle";
import { purgeRequestLogs } from "@/lib/request-log";

// The retention job (scheduler name "retention"): what the sealed reports need (report-bundle.ts
// > runRetention: old delivery codes, old notification links, a report of files without a row and
// rows without a file) and the request logs of runs (request-log.ts > purgeRequestLogs: the full log
// goes 90 days after the run's last upload, the summary stays, D11). Each part is safe to run twice
// at once.

export async function runRetention(): Promise<RetentionResult & { purgedRequestLogs: number }> {
  const reports = await runReportRetention();
  const purgedRequestLogs = await purgeRequestLogs();
  return { ...reports, purgedRequestLogs };
}
