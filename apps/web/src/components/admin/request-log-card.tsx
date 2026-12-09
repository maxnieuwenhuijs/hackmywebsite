import { getT } from "@/i18n/server";
import { prisma } from "@/lib/db";
import { fileState, readSummary, type RequestLogSummary } from "@/lib/request-log-core";
import { REQUEST_LOG_FILE_DAYS } from "@/lib/request-log";
import { BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { rich } from "@/components/admin/i18n";
import { LABEL, utc, utcDate } from "@/components/admin/ui";

/** A count as the console has always shown it, the same in every language: 1,234. */
const count = (value: number) => value.toLocaleString("en-GB");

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
  const t = await getT("admin.requestLog");
  const tc = await getT("admin.common");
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
  const at = (value: string | null) => (value ? utc(new Date(value)) : tc("notRecorded"));
  const address = <span className="font-mono">{measured || t("notMeasured")}</span>;

  return (
    <div className="mt-4 rounded-[2px] border border-slate-200 p-4" data-request-log={state}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-slate-900">{t("title")}</p>
          <p className="mt-1 text-xs leading-5 text-slate-500">{t("explain")}</p>
        </div>
        {state === "stored" ? (
          <div className="flex flex-wrap gap-2 print:hidden">
            <a href={exportHref} className={`${BTN_SECONDARY} px-3 py-2 text-sm`}>
              <Icon name="download" size={16} />
              {t("csv")}
            </a>
            <a href={`${exportHref}?format=json`} className={`${BTN_SECONDARY} px-3 py-2 text-sm`}>
              <Icon name="download" size={16} />
              JSON
            </a>
          </div>
        ) : null}
      </div>
      <p className="mt-3 text-sm leading-6 text-slate-700" data-measured-source={measured ? (measured === assigned ? "match" : "mismatch") : "none"}>
        {measured
          ? measured === assigned
            ? rich(t, "measuredMatch", { ip: address })
            : rich(t, "measuredOther", { ip: address, assigned: assigned || tc("noAddress") })
          : rich(t, "measuredNone", { ip: address })}
      </p>
      {!summary ? (
        <p className="mt-2 text-sm leading-6 text-slate-700">{t("none")}</p>
      ) : (
        <>
          <p className="mt-2 text-sm leading-6 text-slate-700">
            {summary.hostNames.length
              ? t("summaryNamed", { requests: count(summary.requests), hosts: count(summary.hosts), names: summary.hostNames.join(", "), from: at(summary.firstAt), until: at(summary.lastAt) })
              : t("summary", { requests: count(summary.requests), hosts: count(summary.hosts), from: at(summary.firstAt), until: at(summary.lastAt) })}
          </p>
          <dl className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className={`${LABEL} text-slate-500`}>{t("answers")}</dt>
              <dd className="mt-1 text-sm text-slate-900">
                {t("answersValue", {
                  s2: String(summary.status2xx),
                  s3: String(summary.status3xx),
                  s4: String(summary.status4xx),
                  s5: String(summary.status5xx),
                  other: String(summary.statusOther),
                })}
              </dd>
            </div>
            <div>
              <dt className={`${LABEL} text-slate-500`}>{t("received")}</dt>
              <dd className="mt-1 text-sm text-slate-900">{t("bytes", { count: count(summary.bytes) })}</dd>
            </div>
            <div>
              <dt className={`${LABEL} text-slate-500`}>{t("attempts")}</dt>
              <dd className="mt-1 text-sm text-slate-900">
                {summary.attempts
                  .map((entry) => t("attempt", { attempt: String(entry.attempt), requests: count(entry.requests), source: entry.sourceIp || t("unmeasured") }))
                  .join("; ")}
              </dd>
            </div>
            <div>
              <dt className={`${LABEL} text-slate-500`}>{t("userAgent")}</dt>
              <dd className="mt-1 break-words font-mono text-xs text-slate-900">{summary.userAgents.join(" | ") || tc("none")}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs leading-5 text-slate-500">
            {state === "stored"
              ? uploaded
                ? t("keptUntil", { days: String(REQUEST_LOG_FILE_DAYS), date: utcDate(new Date(uploaded.getTime() + REQUEST_LOG_FILE_DAYS * 24 * 60 * 60_000)) })
                : t("kept", { days: String(REQUEST_LOG_FILE_DAYS) })
              : removedAt
                ? t("removedOn", { days: String(REQUEST_LOG_FILE_DAYS), date: utcDate(removedAt) })
                : t("removed", { days: String(REQUEST_LOG_FILE_DAYS) })}
          </p>
        </>
      )}
    </div>
  );
}
