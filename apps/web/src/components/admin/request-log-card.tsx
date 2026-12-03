import { prisma } from "@/lib/db";
import { fileState, readSummary, type RequestLogSummary } from "@/lib/request-log-core";
import { REQUEST_LOG_FILE_DAYS } from "@/lib/request-log";
import { BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { LABEL, utc, utcDate } from "@/components/admin/ui";

const plural = (count: number, word: string) => `${count.toLocaleString("en-GB")} ${word}${count === 1 ? "" : "s"}`;
const at = (value: string | null) => (value ? utc(new Date(value)) : "not recorded");

/** The newest upload of the run's log, from which the 90 days of the full file are counted. */
function lastUpload(summary: RequestLogSummary): Date | null {
  const times = summary.attempts.map((entry) => Date.parse(entry.uploadedAt)).filter((time) => !Number.isNaN(time));
  return times.length ? new Date(Math.max(...times)) : null;
}

/**
 * The request log of the run a ticket is about (scenario S2 of docs/SIMULATION-OPEN-DECISIONS.md, D3):
 * the measured source address, the summary the run keeps and the export of the rows. For staff only.
 * A run that went with its account still has the summary kept with its authorization.
 */
export async function RequestLogCard({ ticketId, runId }: { ticketId: string; runId: string }) {
  const run = await prisma.run.findUnique({ where: { id: runId }, select: { egressIp: true, sourceIpMeasured: true, requestLogSummary: true, requestLogPurgedAt: true } });
  const kept = run ? null : await prisma.runAuthorization.findUnique({ where: { runId }, select: { runRecord: true } });
  const record = kept?.runRecord && typeof kept.runRecord === "object" && !Array.isArray(kept.runRecord) ? (kept.runRecord as Record<string, unknown>) : null;
  const summary = readSummary(run ? run.requestLogSummary : record?.requestLog);
  const measured = run ? run.sourceIpMeasured : typeof record?.sourceIpMeasured === "string" ? record.sourceIpMeasured : null;
  const assigned = run ? run.egressIp : typeof record?.egressIp === "string" ? record.egressIp : null;
  const state = fileState(summary);
  const uploaded = summary ? lastUpload(summary) : null;
  const removedAt = run?.requestLogPurgedAt ?? null;
  const exportHref = `/admin/abuse/${ticketId}/request-log`;

  return (
    <div className="mt-4 rounded-[2px] border border-slate-200 p-4" data-request-log={state}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-slate-900">Request log</p>
          <p className="mt-1 text-xs leading-5 text-slate-500">What the scanner sent for this run, one row per request, as the worker logged it. No bodies, cookies or authorization headers.</p>
        </div>
        {state === "stored" ? (
          <div className="flex flex-wrap gap-2 print:hidden">
            <a href={exportHref} className={`${BTN_SECONDARY} px-3 py-2 text-sm`}>
              <Icon name="download" size={16} />
              Rows as CSV
            </a>
            <a href={`${exportHref}?format=json`} className={`${BTN_SECONDARY} px-3 py-2 text-sm`}>
              <Icon name="download" size={16} />
              JSON
            </a>
          </div>
        ) : null}
      </div>
      <p className="mt-3 text-sm leading-6 text-slate-700" data-measured-source={measured ? (measured === assigned ? "match" : "mismatch") : "none"}>
        Measured source: <span className="font-mono">{measured || "not measured"}</span>
        {measured ? (measured === assigned ? " (matches the address assigned to this run)." : ` (the run was assigned ${assigned || "no address"}).`) : "."}
      </p>
      {!summary ? (
        <p className="mt-2 text-sm leading-6 text-slate-700">No request log was uploaded for this run.</p>
      ) : (
        <>
          <p className="mt-2 text-sm leading-6 text-slate-700">
            {plural(summary.requests, "request")} to {plural(summary.hosts, "host")}
            {summary.hostNames.length ? ` (${summary.hostNames.join(", ")})` : ""}, from {at(summary.firstAt)} to {at(summary.lastAt)}.
          </p>
          <dl className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className={`${LABEL} text-slate-500`}>Answers</dt>
              <dd className="mt-1 text-sm text-slate-900">
                2xx {summary.status2xx}, 3xx {summary.status3xx}, 4xx {summary.status4xx}, 5xx {summary.status5xx}, none or other {summary.statusOther}
              </dd>
            </div>
            <div>
              <dt className={`${LABEL} text-slate-500`}>Received</dt>
              <dd className="mt-1 text-sm text-slate-900">{plural(summary.bytes, "byte")}</dd>
            </div>
            <div>
              <dt className={`${LABEL} text-slate-500`}>Attempts logged</dt>
              <dd className="mt-1 text-sm text-slate-900">{summary.attempts.map((entry) => `${entry.attempt} (${plural(entry.requests, "request")}, from ${entry.sourceIp || "an unmeasured address"})`).join("; ")}</dd>
            </div>
            <div>
              <dt className={`${LABEL} text-slate-500`}>User agent</dt>
              <dd className="mt-1 break-words font-mono text-xs text-slate-900">{summary.userAgents.join(" | ") || "none"}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs leading-5 text-slate-500">
            {state === "stored"
              ? `The full log is kept for ${REQUEST_LOG_FILE_DAYS} days after the run's last upload${uploaded ? `, until ${utcDate(new Date(uploaded.getTime() + REQUEST_LOG_FILE_DAYS * 24 * 60 * 60_000))}` : ""}. This summary is kept for two years.`
              : `The full log was removed${removedAt ? ` on ${utcDate(removedAt)}` : ""}, ${REQUEST_LOG_FILE_DAYS} days after the run's last upload. This summary is kept for two years.`}
          </p>
        </>
      )}
    </div>
  );
}
