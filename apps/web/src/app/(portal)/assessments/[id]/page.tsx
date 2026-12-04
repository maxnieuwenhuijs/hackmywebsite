import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { supportEmail } from "@/lib/email-sender";
import { CLEAN_FEE_CENTS, CLEAN_REVIEW_THRESHOLD_CENTS, formatEur } from "@/lib/pricing";
import { durationBand, isOpenStatus, isWorkingStatus, parseStopReason, planThresholds, spendPct } from "@/lib/assessments";
import { packageForTier, packageName } from "@/lib/packages";
import { queueSentence } from "@/lib/queue";
import { STOP_GRACE_MS } from "@/lib/run-lifecycle";
import { thoughtFromEvent } from "@/lib/swarm-agents";
import { Icon } from "@/components/icon";
import { FindingIcon } from "@/components/finding-icon";
import { findingKind } from "@/lib/finding-kinds";
import { FinalReportCard } from "@/components/portal/final-report-card";
import { SwarmThinking } from "@/components/portal/swarm-thinking";
import { Explainer } from "@/components/portal/explainer";
import { BTN_SECONDARY } from "@/lib/ui";
import { cancelAssessmentAction } from "../actions";
import { AllowlistNote } from "../allowlist-note";
import { MeasuredSource } from "../measured-source";
import { RetestCard, meterCents } from "../retest-card";
import { ReviewCard } from "../review-card";
import { runLive, type RunLive } from "../live";
import { StatusChip } from "../status-chip";

export const dynamic = "force-dynamic";

type RunView = {
  id: string;
  host: string;
  status: string;
  chargedCents: number;
  attempts: number;
  stopRequestedAt: Date | null;
  stopReason: string | null;
  retestOfRunId: string | null;
  review?: { status: string } | null;
};

/**
 * What a stop order means for the customer. A cancel or a stop by staff ends the run.
 * A pause for a review and a stop for lack of progress send it back to the queue.
 */
function stopSentence(run: RunView): string {
  const kind = parseStopReason(run.stopReason).kind;
  if (kind === "hold") return "This run is being paused for a review by our abuse desk. The scanner is told to stop, and the run waits in the queue until the review is closed. The interrupted attempt is not charged.";
  if (kind === "stall") return "The scanner showed no progress and is told to stop. The run goes back to the queue and is tried again. The interrupted attempt is not charged.";
  if (kind === "timeout") return "This run passed its time limit and is told to stop. If the scanner hands in a report in time you get a partial result, otherwise the run ends at no charge.";
  return "A stop was requested. The worker is told to stop and the run ends within ten minutes.";
}

/** One honest sentence about where the run stands. */
function statusSentence(run: RunView, live: RunLive): string {
  // A free retest (src/lib/retests.ts) holds nothing, so nothing of a hold comes back either.
  const back = run.retestOfRunId ? "" : " and the hold is back on your balance";
  switch (run.status) {
    case "QUEUED":
      if (live.queue?.state === "held") return run.retestOfRunId ? "This retest is paused for a review by our abuse desk. It is not charged while it waits." : "This run is paused for a review by our abuse desk. It keeps its hold and is not charged while it waits.";
      if (live.queue?.state === "blocked") return queueSentence(live.queue);
      // The start message is sent for the first start only, so it is promised for that one only.
      return run.attempts === 0
        ? "Waiting for a worker. You will get a notification when it starts."
        : "Waiting for a worker. The run was interrupted and starts again from the beginning when it is its turn.";
    case "PENDING_VERIFICATION":
      return "This run waits for a new ownership proof of its domain. Verify the domain again and it takes its place in the queue back.";
    case "RUNNING":
      if (run.stopRequestedAt) return stopSentence(run);
      return "The swarm is running. Briefings appear below as the budget thresholds are reached.";
    case "REPORTING":
      if (run.stopRequestedAt) return stopSentence(run);
      return "The scan is done. The findings are checked against the evidence and the report is written and sealed to your key.";
    case "COMPLETE":
      return run.review?.status === "waiting" ? "The final report is sealed. A person on our team is reviewing the findings before the report is released to you, and you get a message when it is released." : "The final report is sealed. A code and a link to open it were sent to you by email.";
    case "PARTIAL":
      return run.review?.status === "waiting" ? "The run ended early with a partial result. The report covers what was tested and is sealed. A person on our team is reviewing the findings before the report is released to you, and you get a message when it is released." : "The run ended early with a partial result. The report covers what was tested. It is sealed, and a code and a link to open it were sent to you by email.";
    case "CANCELLED":
      return run.chargedCents > 0
        ? "The run was cancelled. The work done before the stop was charged and the rest of the hold is back on your balance."
        : `The run was cancelled. Nothing was charged${back}.`;
    case "FAILED":
      return `The run ended before a report could be sealed. Nothing was charged${back}.`;
    case "INCONCLUSIVE":
      return `The run ended without a usable result. Nothing was charged${back}.`;
    default:
      return "This run is closed.";
  }
}

function Notice({ tone, children }: { tone: "ok" | "problem" | "info"; children: React.ReactNode }) {
  const dot = tone === "ok" ? "bg-emerald-500" : tone === "problem" ? "bg-red-500" : "bg-blue-500";
  return (
    <div className="mt-6 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-700" role="status">
      <span className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
      <div>{children}</div>
    </div>
  );
}

/**
 * A clean result and what it did to the price (the rule and the amounts are the money
 * side's: pricing.isCleanResult and wallet.settleRun). A credit above the review
 * threshold waits for a decision by staff, and this card says so until it is decided.
 */
async function CleanResultCard({ runId, chargedCents, support }: { runId: string; chargedCents: number; support: string }) {
  const [credit, review] = await Promise.all([
    prisma.ledgerEntry.findFirst({ where: { runId, kind: "CLEAN_CREDIT" }, orderBy: { createdAt: "desc" }, select: { amountCents: true } }),
    prisma.refund.findFirst({ where: { runId, reason: "clean_result" }, orderBy: { createdAt: "desc" }, select: { amountCents: true, status: true } }),
  ]);
  const state = review?.status === "pending_review" ? "review" : review?.status === "declined" ? "declined" : credit ? "credited" : "none";
  const chip =
    state === "review"
      ? { dot: "bg-amber-400", text: "Credit under review" }
      : state === "declined"
        ? { dot: "bg-slate-300", text: "Credit not applied" }
        : state === "credited"
          ? { dot: "bg-emerald-500", text: "Credited back" }
          : { dot: "bg-emerald-500", text: "Clean result" };
  return (
    <div className="mt-6 rounded-[2px] border border-slate-200 bg-white p-5" data-clean-result={state}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-slate-900">Clean result</h2>
        <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2 py-1 text-xs font-semibold uppercase tracking-[0.06em] text-slate-700">
          <span className={`h-1.5 w-1.5 rounded-full ${chip.dot}`} />
          {chip.text}
        </span>
      </div>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
        Coverage was complete and nothing of medium severity or higher was confirmed. For a clean result we keep at most{" "}
        {formatEur(CLEAN_FEE_CENTS)} and credit the rest of the charge back.
      </p>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
        {state === "review" && review
          ? `The credit of ${formatEur(review.amountCents)} is under review: a credit above ${formatEur(CLEAN_REVIEW_THRESHOLD_CENTS)} is checked by our team before it is added. Until that is decided the charge of ${formatEur(chargedCents)} stands. You get a message when it is decided, and you do not need to do anything.`
          : state === "declined" && review
            ? `We checked this result and did not apply the credit of ${formatEur(review.amountCents)}, so the charge of ${formatEur(chargedCents)} stands. Email ${support} and we go through it with you.`
            : state === "credited" && credit
              ? `We credited ${formatEur(credit.amountCents)} back to your balance. This run cost you ${formatEur(chargedCents)}.`
              : chargedCents === 0
                ? "Nothing was charged for this run, so there was nothing to credit back."
                : `This run cost ${formatEur(chargedCents)}, which is not more than what we keep, so there was nothing to credit back.`}
      </p>
    </div>
  );
}

export default async function AssessmentDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ reissued?: string; reissue?: string; error?: string; cancel?: string; retest?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  const run = await prisma.run.findFirst({
    where: { id, userId: user.id },
    include: { briefings: { orderBy: { seq: "asc" } }, domain: true, review: { select: { status: true, releasedAt: true } } },
  });
  if (!run) notFound();

  const [recent, live, authorization] = await Promise.all([
    // The newest hundred notes, shown oldest first. The page asks for newer ones by itself.
    prisma.runEvent.findMany({ where: { runId: run.id, type: "thought" }, orderBy: { seq: "desc" }, take: 100 }),
    runLive(run),
    prisma.runAuthorization.findUnique({ where: { runId: run.id }, select: { acceptedAt: true, statementVersion: true, aggressive: true } }),
  ]);
  const thoughts = recent.reverse().map(thoughtFromEvent).filter((event): event is NonNullable<typeof event> => Boolean(event));
  const findings = Array.isArray(run.findings)
    ? (run.findings as Array<{ title?: string; severity?: string; status?: string; endpoint?: string }>)
    : [];
  const thresholds = planThresholds(run.briefingPlan, run.customerBudgetCents);
  const expected = thresholds.length;
  // Rounded down, like the briefing thresholds: "50% of cap" means the 50% briefing is due.
  const spentPct = spendPct(meterCents(run), run.customerBudgetCents);
  const open = isOpenStatus(run.status);
  const working = isWorkingStatus(run.status);
  const waiting = open && !working;
  const stop = run.stopRequestedAt ? parseStopReason(run.stopReason) : null;
  const stopDeadline = run.stopRequestedAt ? new Date(run.stopRequestedAt.getTime() + STOP_GRACE_MS) : null;
  const band = durationBand(run.customerBudgetCents);
  const sold = packageForTier(run.tier);
  const isImportantFinding = (severity: string | undefined) => severity === "critical" || severity === "high";
  const support = supportEmail();

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900" href="/assessments"><Icon name="arrow_back" size={15} /> All assessments</Link>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-slate-900">{run.host}</h1>
          <p className="mt-1 font-mono text-[11px] text-slate-500">{run.id}</p>
        </div>
        <StatusChip status={run.status} large />
      </div>

      {query.reissued ? <Notice tone="ok">A new delivery code was created. The old code no longer works.</Notice> : null}
      {query.reissue === "limited" ? (
        <Notice tone="problem">No new code was created: the limit of new codes per hour is reached for this report. The card under Final report says when the next one is possible.</Notice>
      ) : null}
      {query.error === "report" ? <Notice tone="problem">This run has no sealed report yet.</Notice> : null}
      {query.cancel === "done" ? <Notice tone="ok">{run.retestOfRunId ? "The retest was cancelled before it started. Nothing was charged." : "The assessment was cancelled before it started. Nothing was charged and the hold is back on your balance."}</Notice> : null}
      {query.cancel === "requested" ? <Notice tone="info">The stop is on its way to the worker. The run ends as soon as it confirms, at the latest in ten minutes.</Notice> : null}
      {query.cancel === "stopped" ? (
        <Notice tone="ok">
          The assessment is stopped.{" "}
          {run.chargedCents > 0
            ? "The work done before the stop was charged and the rest of the hold is back on your balance."
            : run.retestOfRunId ? "Nothing was charged." : "Nothing was charged and the hold is back on your balance."}
        </Notice>
      ) : null}
      {query.cancel === "confirm" ? <Notice tone="problem">Tick the box to confirm that you want to stop this assessment.</Notice> : null}
      {query.cancel === "closed" ? <Notice tone="info">This run was already closed. Nothing changed.</Notice> : null}
      {query.cancel === "rate" ? <Notice tone="problem">Too many requests. Try again in a while.</Notice> : null}

      <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          ["Package", packageName(run.tier), `${run.tier.toLowerCase()} mode`],
          ["Price", run.retestOfRunId ? "Free" : formatEur(run.customerBudgetCents), run.retestOfRunId ? "retest included with an earlier test" : open ? "held while the run is open" : "hold released"],
          ["Charged", formatEur(run.chargedCents), run.retestOfRunId ? "nothing is charged for a retest" : waiting ? "nothing yet" : working ? "used so far" : "final amount"],
          ["Briefings", `${run.briefingsSent} / ${expected}`, thresholds.map((pct) => `${pct}%`).join(" · ")],
        ].map(([label, value, note]) => (
          <div key={label} className="rounded-[2px] border border-slate-200 bg-white p-5">
            <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{label}</p>
            <p className="mt-2 text-xl font-semibold text-slate-900">{value}</p>
            <p className="mt-1 text-xs text-slate-500">{note}</p>
          </div>
        ))}
      </div>

      <div className="mt-6 rounded-[2px] border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between text-xs text-slate-500"><span>Progress</span><span>{spentPct}% of cap</span></div>
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-linear-to-r from-blue-600 to-blue-500 transition-all duration-700" style={{ width: `${spentPct}%` }} /></div>
        <p className="mt-3 text-xs text-slate-500">{statusSentence(run, live)}</p>
      </div>

      {run.status === "COMPLETE" && run.cleanCert === true ? <CleanResultCard runId={run.id} chargedCents={run.chargedCents} support={support} /> : null}
      <ReviewCard run={run} />
      <RetestCard run={run} userId={user.id} error={query.retest} />

      {waiting && live.queue ? (
        <div className="mt-6 rounded-[2px] border border-slate-200 bg-white p-5">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Queue</p>
          {live.queue.state === "in-line" && live.queue.position !== null ? (
            <>
              <p className="mt-2 text-xl font-semibold text-slate-900">
                Position {live.queue.position} of {live.queue.total}
              </p>
              <p className="mt-1 text-sm text-slate-600">
                {live.queue.workers === 0
                  ? "Estimated start: not known while the scanner is offline. Your place is kept."
                  : live.queue.etaText
                    ? `Estimated start: in ${live.queue.etaText}.`
                    : "Estimated start: as soon as the worker picks it up, usually within a minute."}
              </p>
              <p className="mt-3 text-xs leading-5 text-slate-500">
                The queue is first in, first out. The estimate is based on how long the runs in front of yours usually take, and it
                moves as they finish. Once it starts, a {sold ? sold.testName : `${band.label} run`} usually takes {band.typical}.
              </p>
            </>
          ) : (
            <>
              <p className="mt-2 text-sm leading-6 text-slate-700">{queueSentence(live.queue)}</p>
              {live.queue.state === "parked" ? (
                <Link className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href="/domains">
                  Verify the domain again <Icon name="arrow_forward" size={15} />
                </Link>
              ) : null}
              {live.queue.state === "blocked" && live.queue.blocker === "report-key" ? (
                <Link className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href="/report-key">
                  Set a report passphrase <Icon name="arrow_forward" size={15} />
                </Link>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      <Explainer
        title="What happens during this run"
        open={run.status === "QUEUED"}
        items={[
          {
            icon: "summarize",
            title: "Live briefings",
            text: `At ${thresholds.map((pct) => `${pct}%`).join(", ")} of the budget you get a short update with what has been found so far, here and by email. Briefings are preliminary.`,
          },
          {
            icon: "fact_check",
            title: "Checked and sealed",
            text: "When the scan ends, the findings are checked against the evidence. The report is then encrypted to your key.",
          },
          {
            icon: "lock_open",
            title: "Delivered to you only",
            text: "We email a 48-hour code. You open the report in your browser with your passphrase.",
          },
        ]}
      />

      <div className="mt-6">
        <SwarmThinking
          runId={run.id}
          initialThoughts={thoughts}
          initialStatus={run.status}
          initialTotal={live.total}
          initialVersion={live.version}
        />
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-[1fr_380px]">
        <section className="space-y-6">
          <div className="rounded-[2px] border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div><h2 className="text-sm font-semibold text-slate-900">Live findings</h2><p className="mt-1 text-xs text-slate-500">Title, endpoint, severity and status. The evidence is in the sealed final report.</p></div>
              <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{findings.length} found</span>
            </div>
            {findings.length === 0 ? (
              <p className="px-5 py-8 text-sm text-slate-500">
                {open ? "No findings yet. The list fills as the swarm reports them." : "No findings were recorded for this run."}
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {findings.map((finding, index) => (
                  <div key={`${finding.title}-${index}`} className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
                    <div className="flex min-w-0 items-start gap-3">
                      <FindingIcon title={finding.title} endpoint={finding.endpoint} />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900">{finding.title || "Untitled finding"}</p>
                      <p className="mt-0.5 text-[11px] text-slate-500">{findingKind(finding).label}</p>
                      <p className="mt-1 break-all font-mono text-[11px] text-slate-500">{finding.endpoint || "endpoint not recorded"}</p>
                    </div>
                    </div>
                    <div className="flex gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2 py-1 text-xs font-medium capitalize text-slate-700">
                        <span className={`h-1.5 w-1.5 rounded-full ${isImportantFinding(finding.severity) ? "bg-red-500" : finding.severity === "medium" ? "bg-amber-400" : "bg-slate-300"}`} />
                        {finding.severity || "info"}
                      </span>
                      <span className="rounded-[2px] border border-slate-200 bg-slate-50 px-2 py-1 text-xs capitalize text-slate-600">{(finding.status || "confirmed").toLowerCase()}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-[2px] border border-slate-200 bg-white">
            <div className="border-b border-slate-200 px-5 py-4"><h2 className="text-sm font-semibold text-slate-900">Briefings</h2><p className="mt-1 text-xs text-slate-500">Short updates each time the budget passes a threshold.</p></div>
            {run.briefings.length === 0 ? (
              <p className="px-5 py-8 text-sm text-slate-500">No briefing yet.</p>
            ) : (
              <div className="space-y-4 p-5">
                {run.briefings.map((briefing) => (
                  <article key={briefing.id} className="rounded-[2px] border border-slate-200 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-slate-900">{briefing.title}</p>
                      <span className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Briefing {briefing.seq} of {expected}</span>
                    </div>
                    {briefing.summary ? <p className="mt-2 text-sm leading-6 text-slate-600">{briefing.summary}</p> : null}
                    {Array.isArray(briefing.findings) && briefing.findings.length > 0 ? (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {(briefing.findings as Array<{ title?: string; severity?: string }>).slice(0, 6).map((finding, index) => (
                          <span key={`${briefing.id}-${index}`} className="rounded-[2px] border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-600">{finding.title} · {finding.severity}</span>
                        ))}
                      </div>
                    ) : null}
                    <p className="mt-3 text-[11px] text-slate-400">At {briefing.thresholdPct}% of the budget · {briefing.createdAt.toLocaleString("en-GB")} · preliminary</p>
                  </article>
                ))}
              </div>
            )}
          </div>
        </section>

        <aside className="space-y-4">
          <div className="rounded-[2px] border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-900">Target</h2>
            <p className="mt-2 break-all text-sm text-slate-600">{run.url}</p>
            <p className="mt-2 text-xs text-slate-500">Verified domain: {run.domain.hostname}</p>
            <p className="mt-1 text-xs text-slate-500">Ownership proof valid until {run.domain.expiresAt?.toLocaleDateString("en-GB") || "not recorded"}</p>
            {authorization ? (
              <p className="mt-1 text-xs text-slate-500">
                Authorized by you on {authorization.acceptedAt.toLocaleDateString("en-GB")}
                {authorization.aggressive ? ", including tests that change data" : ""}. We keep this record with the run.
              </p>
            ) : null}
          </div>

          <div className="rounded-[2px] border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-900">Where the scan comes from</h2>
            <div className="mt-2">
              <AllowlistNote forRun assignedIp={run.egressIp} assignedRange={run.egressRange} />
              <MeasuredSource measured={run.sourceIpMeasured} assigned={run.egressIp} />
            </div>
          </div>

          <FinalReportCard runId={run.id} userId={user.id} />

          {open ? (
            <div className="rounded-[2px] border border-slate-200 bg-white p-5">
              <h2 className="text-sm font-semibold text-slate-900">Need to stop?</h2>
              {stop ? (
                <p className="mt-2 text-sm leading-6 text-slate-500">
                  {stop.kind === "cancel"
                    ? "A stop was requested"
                    : stop.kind === "hold"
                      ? "This run is being paused for a review"
                      : stop.kind === "stall"
                        ? "The scanner was told to stop and start over"
                        : "This run is being stopped"}
                  {run.stopRequestedAt ? ` at ${run.stopRequestedAt.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : ""}.{" "}
                  {stop.kind === "hold" || stop.kind === "stall" ? "It goes back to the queue" : "It ends"} as soon as the worker
                  confirms{stopDeadline ? `, at the latest at ${stopDeadline.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : ""}.
                </p>
              ) : (
                <form action={cancelAssessmentAction} className="mt-2">
                  <input type="hidden" name="runId" value={run.id} />
                  <p className="text-sm leading-6 text-slate-500">
                    {waiting
                      ? run.retestOfRunId ? "This retest has not started. Cancelling it costs nothing, and it uses the one free retest of its test." : "This run has not started. Cancelling it costs nothing and the full hold goes back to your balance."
                      : run.retestOfRunId ? "The worker stops within ten minutes. Stopping the retest costs nothing, and it uses the one free retest of its test." : `The worker stops within ten minutes. The work done so far is charged (${formatEur(run.chargedCents)} at this moment) and the rest of the hold is released.`}
                  </p>
                  <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
                    <input type="checkbox" name="confirm" required className="mt-0.5" />
                    <span>{waiting ? "Yes, cancel this assessment." : run.retestOfRunId ? "Yes, stop this retest." : "Yes, stop this assessment and charge the work done."}</span>
                  </label>
                  <button className={`${BTN_SECONDARY} mt-3 px-3 py-2 text-xs`} type="submit">
                    <Icon name="stop_circle" size={15} />
                    {waiting ? "Cancel assessment" : "Stop assessment"}
                  </button>
                </form>
              )}
              <p className="mt-3 text-[11px] leading-5 text-slate-400">
                Questions about this run? Mail{" "}
                <a className="text-blue-700 hover:underline" href={`mailto:${support}?subject=Run%20${run.id}`}>
                  {support}
                </a>{" "}
                with the run id.
              </p>
            </div>
          ) : null}

          {open ? null : (
            <div className="rounded-[2px] border border-slate-200 bg-white p-5">
              <h2 className="text-sm font-semibold text-slate-900">Run again?</h2>
              <p className="mt-2 text-sm leading-6 text-slate-500">
                This run is closed. A new assessment of the same domain starts from the form, with its own package and price.
              </p>
              <Link className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href="/assessments/new">
                New assessment <Icon name="arrow_forward" size={15} />
              </Link>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
