import Link from "next/link";
import { ClientMessages } from "@/i18n/client-messages";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { supportEmail } from "@/lib/email-sender";
import { CLEAN_REVIEW_THRESHOLD_CENTS, cleanFeeCents } from "@/lib/pricing";
import { durationBand, isOpenStatus, isWorkingStatus, parseStopReason, planThresholds, spendPct } from "@/lib/assessments";
import { isDemoEmail } from "@/lib/demo-account-core";
import { packageForTier } from "@/lib/packages";
import { reportLanguageName } from "@/lib/report-languages";
import { meterCents } from "@/lib/retests";
import { getI18n, getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { etaTextIn, queueSentence } from "@/lib/queue";
import { STOP_GRACE_MS } from "@/lib/run-lifecycle";
import { thoughtFromEvent } from "@/lib/swarm-agents";
import { Icon } from "@/components/icon";
import { FindingIcon } from "@/components/finding-icon";
import { findingKind } from "@/lib/finding-kinds";
import { enrichRunFindings, formatPercent, type EnrichedFinding } from "@/lib/vuln-intel";
import { DemoReportCard, FinalReportCard } from "@/components/portal/final-report-card";
import { finalReportState } from "@/lib/report-bundle";
import { SwarmThinking } from "@/components/portal/swarm-thinking";
import { FindingsControls } from "@/components/portal/findings-controls";
import { IconLines, MoreInfo } from "@/components/portal/more-info";
import { BTN_SECONDARY } from "@/lib/ui";
import { cancelAssessmentAction } from "../actions";
import { AllowlistNote } from "../allowlist-note";
import { MeasuredSource } from "../measured-source";
import { findingWord } from "../../run-status";
import { ReviewCard } from "../review-card";
import { runLive, type RunLive } from "../live";
import { StatusChip } from "../status-chip";

export const dynamic = "force-dynamic";

type RunFinding = { title?: string; severity?: string; status?: string; endpoint?: string };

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

// The title and the summary the portal itself gives a progress update (reportProgress in src/lib/worker-service.ts)
// are stored in English. The page says the same in the visitor's language: "Update 1 of 3", "4 found".
const PORTAL_UPDATE_TITLE = /^Progress update \d+ of \d+$/;
const PORTAL_UPDATE_SUMMARY = /^(\d+) findings? so far at \d+% of the budget\./;

/**
 * What a stop order means for the customer. A cancel or a stop by staff ends the run.
 * A pause for a review and a stop for lack of progress send it back to the queue.
 */
function stopSentence(run: RunView, t: Translate): string {
  const kind = parseStopReason(run.stopReason).kind;
  if (kind === "hold" || kind === "stall" || kind === "timeout") return t(`stopSentence.${kind}`);
  return t("stopSentence.other");
}

/** One honest sentence about where the run stands. */
function statusSentence(run: RunView, live: RunLive, t: Translate, tq?: Translate, short?: (key: string) => string): string {
  // A run that was queued as a free retest before that offer ended (src/lib/retests.ts) holds nothing, so nothing
  // of a hold comes back either. Its texts say so without naming the retest.
  const back = run.retestOfRunId ? "no" : "yes";
  const review = run.review?.status === "waiting" ? "Review" : "";
  switch (run.status) {
    case "QUEUED":
      if (live.queue?.state === "held") return run.retestOfRunId ? t("status.heldRetest") : t("status.held");
      // The queue card right below says it in full, with the way out: up here a short line will do.
      if (live.queue?.state === "blocked") {
        return short ? short(live.queue.blocker === "report-key" ? "blockedKey" : "blockedProof") : queueSentence(live.queue, tq);
      }
      // The start message is sent for the first start only, so it is promised for that one only.
      return run.attempts === 0 ? t("status.queued") : t("status.queuedAgain");
    case "PENDING_VERIFICATION":
      return t("status.pending");
    case "RUNNING":
      if (run.stopRequestedAt) return stopSentence(run, t);
      return t("status.running");
    case "REPORTING":
      if (run.stopRequestedAt) return stopSentence(run, t);
      return t("status.reporting");
    case "COMPLETE":
      return t(`status.complete${review}`);
    case "PARTIAL":
      return t(`status.partial${review}`);
    case "CANCELLED":
      return run.chargedCents > 0 ? t("status.cancelledCharged") : t("status.cancelled", { back });
    case "FAILED":
      return t("status.failed", { back });
    case "INCONCLUSIVE":
      return t("status.inconclusive", { back });
    default:
      return t("status.closed");
  }
}

/** A fragment from the test list as a sentence of its own: the first letter up, in the visitor's language. */
function sentenceCase(text: string, locale: string): string {
  return text ? text.charAt(0).toLocaleUpperCase(locale) + text.slice(1) : text;
}

/** The icon in front of the status sentence. */
function statusIcon(run: RunView): string {
  if (run.stopRequestedAt && (run.status === "RUNNING" || run.status === "REPORTING")) return "stop_circle";
  const icons: Record<string, string> = {
    QUEUED: "schedule",
    PENDING_VERIFICATION: "verified_user",
    RUNNING: "radar",
    REPORTING: "fact_check",
    COMPLETE: "task_alt",
    PARTIAL: "task_alt",
    CANCELLED: "cancel",
    FAILED: "error",
    INCONCLUSIVE: "help",
  };
  return icons[run.status] ?? "info";
}

/** A card heading with its icon in front. The icon stays out of the heading, so its name is the text alone. */
function CardTitle({ icon, children }: { icon: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <Icon name={icon} size={17} className="shrink-0 text-blue-700" />
      <h2 className="text-sm font-semibold text-slate-900">{children}</h2>
    </div>
  );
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
async function CleanResultCard({ runId, chargedCents, support, premium, tier }: { runId: string; chargedCents: number; support: string; premium: boolean; tier: string }) {
  const { t, f } = await getI18n("portal.run.clean");
  const more = (await getT("portal.explainer"))("more");
  const [credit, review] = await Promise.all([
    prisma.ledgerEntry.findFirst({ where: { runId, kind: "CLEAN_CREDIT" }, orderBy: { createdAt: "desc" }, select: { amountCents: true } }),
    prisma.refund.findFirst({ where: { runId, reason: "clean_result" }, orderBy: { createdAt: "desc" }, select: { amountCents: true, status: true } }),
  ]);
  const state = review?.status === "pending_review" ? "review" : review?.status === "declined" ? "declined" : credit ? "credited" : "none";
  const chip =
    state === "review"
      ? { dot: "bg-amber-400", text: t("chipReview") }
      : state === "declined"
        ? { dot: "bg-slate-300", text: t("chipDeclined") }
        : state === "credited"
          ? { dot: "bg-emerald-500", text: t("chipCredited") }
          : { dot: "bg-emerald-500", text: t("title") };
  return (
    <div className="mt-6 rounded-[2px] border border-slate-200 bg-white p-5" data-clean-result={state}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle icon="verified">{t("title")}</CardTitle>
        <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2 py-1 text-xs font-semibold uppercase tracking-[0.06em] text-slate-700">
          <span className={`h-1.5 w-1.5 rounded-full ${chip.dot}`} />
          {chip.text}
        </span>
      </div>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
        {state === "review" && review
          ? t("review", { credit: f.eur(review.amountCents), threshold: f.eur(CLEAN_REVIEW_THRESHOLD_CENTS), charged: f.eur(chargedCents) })
          : state === "declined" && review
            ? t("declined", { credit: f.eur(review.amountCents), charged: f.eur(chargedCents), support })
            : state === "credited" && credit
              ? t("credited", { credit: f.eur(credit.amountCents), charged: f.eur(chargedCents) })
              : chargedCents === 0
                ? t("nothing")
                : t("small", { charged: f.eur(chargedCents) })}
      </p>
      <MoreInfo className="mt-3" label={more}>
        {t("intro", { fee: f.eur(cleanFeeCents(tier, premium)) })}
      </MoreInfo>
    </div>
  );
}

export default async function AssessmentDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ reissued?: string; reissue?: string; error?: string; cancel?: string; sev?: string; sort?: string }>;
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
  const findings: RunFinding[] = Array.isArray(run.findings) ? (run.findings as RunFinding[]) : [];
  // KEV/EPSS badges are a bonus on top of the list. Without a CVE in any finding this makes no
  // request at all, and if enrichment fails the list below renders exactly as it did before.
  let findingsWithIntel: EnrichedFinding<RunFinding>[] = findings.map((finding) => ({ ...finding, cves: [], kev: null, epss: null }));
  try {
    findingsWithIntel = await enrichRunFindings(findings);
  } catch {
    // The badges are optional; the findings list keeps its plain shape.
  }
  // The live list is sorted strongest first and can be narrowed to one severity, so a run that is
  // still producing findings stays readable. The choice lives in the query, so a page refresh keeps it.
  const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
  // The same colour the finding rows use for their severity dot, so the filter reads at a glance.
  const SEVERITY_DOT: Record<string, string> = {
    critical: "bg-red-600",
    high: "bg-red-500",
    medium: "bg-amber-400",
    low: "bg-blue-400",
    info: "bg-slate-300",
  };
  const severityOf = (finding: { severity?: string }) => (finding.severity || "info").toLowerCase();
  const severityFilter = typeof query.sev === "string" ? query.sev.toLowerCase() : "all";
  const sortOrder = query.sort === "weak" || query.sort === "status" ? query.sort : "strong";
  const severityChoices = [...new Set(findingsWithIntel.map(severityOf))].sort(
    (left, right) => (SEVERITY_RANK[left] ?? 9) - (SEVERITY_RANK[right] ?? 9),
  );
  const shownFindings = findingsWithIntel
    .filter((finding) => severityFilter === "all" || severityOf(finding) === severityFilter)
    .slice()
    .sort((left, right) => {
      if (sortOrder === "status") return String(left.status || "").localeCompare(String(right.status || ""));
      const distance = (SEVERITY_RANK[severityOf(left)] ?? 9) - (SEVERITY_RANK[severityOf(right)] ?? 9);
      return sortOrder === "weak" ? -distance : distance;
    });
  const thresholds = planThresholds(run.briefingPlan, run.customerBudgetCents);
  const expected = thresholds.length;
  // Rounded down, like the briefing thresholds: "50% of cap" means the 50% briefing is due.
  const spentPct = spendPct(meterCents(run), run.customerBudgetCents);
  const open = isOpenStatus(run.status);
  const working = isWorkingStatus(run.status);
  const waiting = open && !working;
  // The live findings belong to the 48-hour delivery window. Once the code expired (or was used up
  // or locked), they disappear from the page and the sealed report plus a new code are the way in.
  const reportState = await finalReportState(run.id, user.id);
  const deliveryActive = reportState?.delivery?.state === "active";
  // The test of the demo account has no delivery: it shows what a customer sees during those hours.
  const demo = isDemoEmail(user.email);
  const showLiveFindings = demo || open || deliveryActive;
  const stop = run.stopRequestedAt ? parseStopReason(run.stopReason) : null;
  const stopDeadline = run.stopRequestedAt ? new Date(run.stopRequestedAt.getTime() + STOP_GRACE_MS) : null;
  const band = durationBand(run.customerBudgetCents);
  const sold = packageForTier(run.tier);
  const isImportantFinding = (severity: string | undefined) => severity === "critical" || severity === "high";
  const support = supportEmail();
  const { t, f } = await getI18n("portal.run");
  const root = await getT();
  const tq: Translate = (key, values) => root(`queue.${key}`, values);
  // A finding that came without a title is stored under this one (cleanFindings in src/lib/assessments.ts).
  const titleOf = (finding: { title?: string }) => (finding.title && finding.title !== "Untitled finding" ? finding.title : t("findings.untitled"));
  const formatEur = (cents: number) => f.eur(cents);
  const time = (d: Date) => f.time(d, { hour: "2-digit", minute: "2-digit" });

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900" href="/assessments"><Icon name="arrow_back" size={15} /> {t("back")}</Link>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-slate-900">{run.host}</h1>
          <p className="mt-1 font-mono text-[11px] text-slate-500">{run.id}</p>
        </div>
        <StatusChip status={run.status} large />
      </div>

      {query.reissued ? <Notice tone="ok">{t("notice.reissued")}</Notice> : null}
      {query.reissue === "limited" ? (
        <Notice tone="problem">{t("notice.reissueLimited")}</Notice>
      ) : null}
      {query.error === "report" ? <Notice tone="problem">{t("notice.noReport")}</Notice> : null}
      {query.cancel === "done" ? <Notice tone="ok">{run.retestOfRunId ? t("notice.cancelDoneRetest") : t("notice.cancelDone")}</Notice> : null}
      {query.cancel === "requested" ? <Notice tone="info">{t("notice.cancelRequested")}</Notice> : null}
      {query.cancel === "stopped" ? (
        <Notice tone="ok">
          {t("notice.stopped")}{" "}
          {run.chargedCents > 0
            ? t("notice.stoppedCharged")
            : run.retestOfRunId ? t("notice.stoppedNothing") : t("notice.stoppedNothingHold")}
        </Notice>
      ) : null}
      {query.cancel === "confirm" ? <Notice tone="problem">{t("notice.cancelConfirm")}</Notice> : null}
      {query.cancel === "closed" ? <Notice tone="info">{t("notice.cancelClosed")}</Notice> : null}
      {query.cancel === "rate" ? <Notice tone="problem">{t("notice.cancelRate")}</Notice> : null}

      {/* Where the run stands, in one sentence, comes first. How a run goes is one click away. */}
      <div className="mt-6 rounded-[2px] border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between text-xs text-slate-500"><span>{t("progress")}</span><span>{t("ofCap", { pct: spentPct })}</span></div>
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-linear-to-r from-blue-600 to-blue-500 transition-all duration-700" style={{ width: `${spentPct}%` }} /></div>
        <p className="mt-3 flex items-start gap-2 text-sm leading-6 text-slate-700">
          <Icon name={statusIcon(run)} size={18} className="mt-0.5 shrink-0 text-blue-700" />
          {/* Nothing was mailed for the test of the demo account: its report opens right here. */}
          <span>{demo ? root("demo.report.ready") : statusSentence(run, live, t, tq, (key) => sentenceCase(root(`portal.assessments.queue.${key}`), f.intl))}</span>
        </p>
        <MoreInfo className="mt-3" label={t("explainer.title")}>
          <IconLines
            lines={[
              ["summarize", t("explainer.updates", { thresholds: thresholds.map((pct) => `${pct}%`).join(", ") })],
              ["fact_check", t("explainer.checked")],
              ["lock_open", t("explainer.delivered")],
            ]}
          />
        </MoreInfo>
      </div>

      {run.status === "COMPLETE" && run.cleanCert === true ? <CleanResultCard runId={run.id} chargedCents={run.chargedCents} support={support} premium={run.premium} tier={run.tier} /> : null}
      <ReviewCard run={run} />

      {/* The next step: the place in the queue while the run waits, the report once it has ended. */}
      {open ? null : (
        <div className="mt-6">
          {demo ? <DemoReportCard /> : <FinalReportCard runId={run.id} userId={user.id} />}
        </div>
      )}

      {waiting && live.queue ? (
        <div className="mt-6 rounded-[2px] border border-slate-200 bg-white p-5">
          <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
            <Icon name="schedule" size={16} className="text-blue-700" />
            {t("queue.title")}
          </p>
          {live.queue.state === "in-line" && live.queue.position !== null ? (
            <>
              <p className="mt-2 text-xl font-semibold text-slate-900">
                {t("queue.position", { position: live.queue.position, total: live.queue.total })}
              </p>
              <p className="mt-1 text-sm text-slate-600">
                {live.queue.workers === 0
                  ? t("queue.offline")
                  : live.queue.etaText
                    ? t("queue.eta", { eta: etaTextIn(live.queue.eta, tq) ?? live.queue.etaText })
                    : t("queue.soon")}
              </p>
              <MoreInfo className="mt-3" label={root("portal.explainer.more")}>
                {t("queue.fifo", {
                  test: sold ? root(`packages.${run.tier}.testName`) : t("queue.bandRun", { band: root(`tiers.bands.${band.id}.label`) }),
                  typical: root(`tiers.bands.${band.id}.typical`),
                })}
              </MoreInfo>
            </>
          ) : (
            <>
              <p className="mt-2 text-sm leading-6 text-slate-700">{queueSentence(live.queue, tq)}</p>
              {live.queue.state === "parked" ? (
                <Link className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href="/domains">
                  {t("queue.verify")} <Icon name="arrow_forward" size={15} />
                </Link>
              ) : null}
              {live.queue.state === "blocked" && live.queue.blocker === "report-key" ? (
                <Link className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href="/report-key">
                  {t("queue.setKey")} <Icon name="arrow_forward" size={15} />
                </Link>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      <div className="mt-6">
        <ClientMessages namespaces={["portal.swarm", "sampleReport.severity"]}>
          <SwarmThinking
            runId={run.id}
            initialThoughts={thoughts}
            initialStatus={run.status}
            initialTotal={live.total}
            initialVersion={live.version}
          />
        </ClientMessages>
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          [t("stats.package"), sold ? root(`packages.${run.tier}.name`) : run.tier, "", "inventory_2"],
          [t("stats.price"), run.retestOfRunId ? t("stats.free") : formatEur(run.customerBudgetCents), run.retestOfRunId ? t("stats.priceRetest") : open ? t("stats.priceHeld") : t("stats.priceReleased"), "sell"],
          [t("stats.charged"), formatEur(run.chargedCents), run.retestOfRunId ? t("stats.chargedRetest") : waiting ? t("stats.chargedNothing") : working ? t("stats.chargedSoFar") : t("stats.chargedFinal"), "payments"],
          [t("stats.updates"), `${run.briefingsSent} / ${expected}`, thresholds.map((pct) => `${pct}%`).join(" · "), "summarize"],
        ].map(([label, value, note, icon]) => (
          <div key={label} className="rounded-[2px] border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{label}</p>
              <Icon name={icon} size={17} className="text-slate-400" />
            </div>
            <p className="mt-2 text-xl font-semibold text-slate-900">{value}</p>
            {note ? <p className="mt-1 text-xs text-slate-500">{note}</p> : null}
          </div>
        ))}
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-[1fr_380px]">
        <section className="space-y-6">
          {showLiveFindings ? (
          <div className="rounded-[2px] border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              {/* The heading stays two levels under the card: the e2e helpers find the card from it. */}
              <div className="grid grid-cols-[auto_1fr] items-center gap-x-2">
                <Icon name="bug_report" size={17} className="text-blue-700" />
                <h2 className="text-sm font-semibold text-slate-900">{t("findings.title")}</h2>
                <p className="col-start-2 mt-1 text-xs text-slate-500">{t("findings.subtitle")}</p>
              </div>
              <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{t("findings.found", { count: findings.length })}</span>
            </div>
            {findings.length > 0 ? (
              <FindingsControls
                sort={sortOrder}
                severity={severityFilter}
                sortLabel={t("findings.sort")}
                severityLabel={t("findings.severity")}
                countLabel={
                  shownFindings.length === findings.length
                    ? ""
                    : t("findings.shownOf", { shown: String(shownFindings.length), total: String(findings.length) })
                }
                sortOptions={[
                  { value: "strong", label: t("findings.sortStrong"), icon: "arrow_downward", tone: "text-blue-700" },
                  { value: "weak", label: t("findings.sortWeak"), icon: "arrow_upward", tone: "text-blue-700" },
                  { value: "status", label: t("findings.sortStatus"), icon: "sort", tone: "text-slate-500" },
                ]}
                severityOptions={[
                  { value: "all", label: t("findings.all") },
                  ...severityChoices.map((severity) => ({
                    value: severity,
                    label: findingWord(root, "severity", severity),
                    dot: SEVERITY_DOT[severity] ?? "bg-slate-300",
                  })),
                ]}
              />
            ) : null}
            {findings.length > 0 && shownFindings.length === 0 ? (
              <p className="px-5 py-6 text-sm text-slate-500">{t("findings.noMatches")}</p>
            ) : null}
            {findings.length === 0 ? (
              <p className="px-5 py-8 text-sm text-slate-500">
                {open ? t("findings.emptyOpen") : t("findings.empty")}
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {shownFindings.map((finding, index) => (
                  <div key={`${finding.title}-${index}`} className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
                    <div className="flex min-w-0 items-start gap-3">
                      <FindingIcon title={finding.title} endpoint={finding.endpoint} />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900">{titleOf(finding)}</p>
                      <p className="mt-0.5 text-[11px] text-slate-500">{root(`findingKinds.${findingKind(finding).id}`)}</p>
                      <p className="mt-1 break-all font-mono text-[11px] text-slate-500">{finding.endpoint || t("findings.noEndpoint")}</p>
                    </div>
                    </div>
                    <div className="flex flex-wrap items-start justify-end gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2 py-1 text-xs font-medium capitalize text-slate-700">
                        <span className={`h-1.5 w-1.5 rounded-full ${isImportantFinding(finding.severity) ? "bg-red-500" : finding.severity === "medium" ? "bg-amber-400" : "bg-slate-300"}`} />
                        {findingWord(root, "severity", finding.severity || "info")}
                      </span>
                      <span className="rounded-[2px] border border-slate-200 bg-slate-50 px-2 py-1 text-xs capitalize text-slate-600">{findingWord(root, "status", (finding.status || "confirmed").toLowerCase())}</span>
                      {finding.kev ? (
                        <span
                          className="inline-flex items-center gap-1.5 rounded-[2px] border border-red-200 bg-red-50 px-2 py-1 text-xs font-medium text-red-700"
                          title={finding.kev.name}
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
                          {root("intel.kevBadge")}
                        </span>
                      ) : null}
                      {finding.epss ? (
                        <span className="rounded-[2px] border border-slate-200 bg-white px-2 py-1 text-xs text-slate-500">
                          {root("intel.epssBadge", { pct: formatPercent(finding.epss.score, f.intl) })}
                        </span>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          ) : (
            <div className="rounded-[2px] border border-slate-200 bg-white p-5">
              <div className="flex items-center gap-2">
                <Icon name="lock" size={17} className="shrink-0 text-blue-700" />
                <h2 className="text-sm font-semibold text-slate-900">{t("findings.title")}</h2>
              </div>
              <p className="mt-2 text-sm leading-6 text-slate-500">{t("findings.locked")}</p>
            </div>
          )}

          <div className="rounded-[2px] border border-slate-200 bg-white">
            <div className="flex items-center gap-2 border-b border-slate-200 px-5 py-4">
              <Icon name="summarize" size={17} className="shrink-0 text-blue-700" />
              <h2 className="text-sm font-semibold text-slate-900">{t("updates.title")}</h2>
            </div>
            {run.briefings.length === 0 ? (
              <p className="px-5 py-8 text-sm text-slate-500">{t("updates.empty")}</p>
            ) : (
              <div className="space-y-4 p-5">
                {run.briefings.map((briefing) => {
                  const seq = t("updates.seq", { seq: briefing.seq, total: expected });
                  const title = PORTAL_UPDATE_TITLE.test(briefing.title) ? null : briefing.title;
                  const counted = PORTAL_UPDATE_SUMMARY.exec(briefing.summary ?? "");
                  const summary = counted ? t("findings.found", { count: Number(counted[1]) }) : briefing.summary;
                  return (
                    <article key={briefing.id} className="rounded-[2px] border border-slate-200 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm font-semibold text-slate-900">{title ?? seq}</p>
                        {title ? <span className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{seq}</span> : null}
                      </div>
                      {summary ? <p className="mt-2 text-sm leading-6 text-slate-600">{summary}</p> : null}
                      {showLiveFindings && Array.isArray(briefing.findings) && briefing.findings.length > 0 ? (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {(briefing.findings as Array<{ title?: string; severity?: string }>).slice(0, 6).map((finding, index) => (
                            <span key={`${briefing.id}-${index}`} className="rounded-[2px] border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-600">
                              {titleOf(finding)} · {findingWord(root, "severity", finding.severity || "info")}
                            </span>
                          ))}
                        </div>
                      ) : null}
                      <p className="mt-3 text-[11px] text-slate-400">{t("updates.meta", { pct: briefing.thresholdPct, date: f.dateTime(briefing.createdAt) })}</p>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        <aside className="space-y-4">
          <div className="rounded-[2px] border border-slate-200 bg-white p-5">
            <CardTitle icon="language">{t("target.title")}</CardTitle>
            <p className="mt-2 break-all text-sm text-slate-600">{run.url}</p>
            <IconLines
              className="mt-3"
              lines={[
                ["verified_user", t("target.domain", { host: run.domain.hostname })],
                ["event", t("target.proof", { date: run.domain.expiresAt ? f.date(run.domain.expiresAt) : t("target.notRecorded") })],
                ["translate", t("target.language", { language: reportLanguageName(run.language) })],
                ...(authorization
                  ? [["gavel", t("target.authorized", { date: f.date(authorization.acceptedAt), aggressive: authorization.aggressive ? "yes" : "no" })] as [string, string]]
                  : []),
              ]}
            />
          </div>

          <div className="rounded-[2px] border border-slate-200 bg-white p-5">
            <CardTitle icon="router">{t("source")}</CardTitle>
            <div className="mt-2">
              <AllowlistNote assignedIp={run.egressIp} assignedRange={run.egressRange} />
              <MeasuredSource measured={run.sourceIpMeasured} assigned={run.egressIp} />
            </div>
          </div>

          {open ? <FinalReportCard runId={run.id} userId={user.id} /> : null}

          {open ? (
            <div className="rounded-[2px] border border-slate-200 bg-white p-5">
              <CardTitle icon="stop_circle">{t("stop.title")}</CardTitle>
              {stop ? (
                <p className="mt-2 text-sm leading-6 text-slate-500">
                  {t("stop.first", { kind: ["cancel", "hold", "stall"].includes(stop.kind) ? stop.kind : "other", hasTime: run.stopRequestedAt ? "yes" : "no", time: run.stopRequestedAt ? time(run.stopRequestedAt) : "" })}{" "}
                  {t("stop.second", { back: stop.kind === "hold" || stop.kind === "stall" ? "yes" : "no", hasDeadline: stopDeadline ? "yes" : "no", deadline: stopDeadline ? time(stopDeadline) : "" })}
                </p>
              ) : (
                <form action={cancelAssessmentAction} className="mt-2">
                  <input type="hidden" name="runId" value={run.id} />
                  <p className="text-sm leading-6 text-slate-500">
                    {waiting
                      ? run.retestOfRunId ? t("stop.waitingRetest") : t("stop.waiting")
                      : run.retestOfRunId ? t("stop.workingRetest") : t("stop.working", { charged: formatEur(run.chargedCents) })}
                  </p>
                  <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
                    <input type="checkbox" name="confirm" required />
                    <span>{waiting ? t("stop.confirmCancel") : run.retestOfRunId ? t("stop.confirmRetest") : t("stop.confirmStop")}</span>
                  </label>
                  <button className={`${BTN_SECONDARY} mt-3 px-3 py-2 text-xs`} type="submit">
                    <Icon name="stop_circle" size={15} />
                    {waiting ? t("stop.cancel") : t("stop.stop")}
                  </button>
                </form>
              )}
              <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-5 text-slate-400">
                <Icon name="mail" size={14} className="mt-0.5 shrink-0" />
                <span>
                  {t("stop.questions")}{" "}
                  <a className="text-blue-700 hover:underline" href={`mailto:${support}?subject=Run%20${run.id}`}>
                    {support}
                  </a>{" "}
                  {t("stop.withId")}
                </span>
              </p>
            </div>
          ) : null}

          {open ? null : (
            <div className="rounded-[2px] border border-slate-200 bg-white p-5">
              <CardTitle icon="replay">{t("again.title")}</CardTitle>
              <p className="mt-2 text-sm leading-6 text-slate-500">
                {t("again.body")}
              </p>
              <Link className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href="/assessments/new">
                {t("again.new")} <Icon name="arrow_forward" size={15} />
              </Link>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
