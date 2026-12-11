import Link from "next/link";
import { notFound } from "next/navigation";
import type { Prisma } from "@prisma/client";
import { getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { requireAdmin, staffCan } from "@/lib/authz";
import {
  ABUSE_RESOLUTIONS,
  CHARGE_CASES,
  STOP_RESULT_TEXT,
  deadlineState,
  isOpenRun,
  isWorkingRun,
  normalizeIp,
  normalizeTarget,
  parseUtcInput,
  readSnapshot,
  replyDrafts,
  retainUntil,
  type StopResult,
} from "@/lib/abuse";
import { abuseEmail, abusePhone } from "@/lib/abuse-contact";
import { parseStopReason } from "@/lib/assessments";
import { statementInEnglish } from "@/lib/authorization";
import { prisma } from "@/lib/db";
import { formatEur } from "@/lib/pricing";
import { runHasReport } from "@/lib/report-bundle";
import { STOP_GRACE_MS } from "@/lib/run-lifecycle";
import { STAFF_ROLE_LABELS } from "@/lib/staff-roles";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { DeadlineClock } from "@/components/admin/deadline-clock";
import { HoldDecision } from "@/components/admin/hold-forms";
import { codeLabel, codeMessages, maybeT, rich } from "@/components/admin/i18n";
import { CopyButton } from "@/components/admin/page-tools";
import { RequestLogCard } from "@/components/admin/request-log-card";
import {
  CARD,
  ConfirmFields,
  FIELD_LABEL,
  FlashFromParams,
  HelpLine,
  INPUT,
  LABEL,
  LINK,
  MoreInfo,
  PageHeader,
  StatusChip,
  duration,
  hrefWith,
  humanize,
  runTone,
  utc,
  utcDate,
  utcInputValue,
} from "@/components/admin/ui";
import {
  acknowledgeTicketAction,
  closeTicketAction,
  linkRunAction,
  quarantineSourceIpAction,
  reopenTicketAction,
  unlinkRunAction,
  updateTicketAction,
} from "../actions";
import { placeHoldAction, stopAddressAction, stopRunAction, withdrawReportAction } from "../contain-actions";
import { bareHost, holdCovers, listHolds, mustWaive, openRunsOnAddress } from "../containment";
import { RUN_FACTS, findRuns, reasonKey, ticketTimeline, trafficAround, type RunReason } from "../data";

export const dynamic = "force-dynamic";

// The texts are in the message files under admin.ticket. What staff send or store stays English:
// the reply drafts, the "action taken" lines, the default reason of a quarantine and the audit rows.

const OK_CODES = [
  "created",
  "updated",
  "unchanged",
  "linked",
  "linked-gaps",
  "unlinked",
  "acknowledged",
  "already-acknowledged",
  "ip-quarantined",
  "ip-already-quarantined",
  "stop-address-none",
  "hold-placed",
  "hold-exists",
  "hold-decided",
  "closed",
  "already-closed",
  "reopened",
  "report-withdrawn",
  "withdraw-none",
] as const;

const ERROR_CODES = [
  "closed",
  "date",
  "ip",
  "target",
  "run",
  "confirm",
  "no-ip",
  "no-run",
  "stop-address-partial",
  "stop-unrecorded",
  "reason",
  "hold-scope",
  "hold-target",
  "hold-missing",
  "resolution",
  "note",
  "no-record",
  "withdraw-unnotified",
  "withdraw-unrecorded",
] as const;

const STEPS = ["notice", "find", "record", "contain", "respond", "close", "timeline"];

function Step({
  id,
  number,
  title,
  note,
  more,
  flash,
  children,
}: {
  id: string;
  number: string;
  title: string;
  note?: React.ReactNode;
  /** A longer explanation under the note, collapsed. */
  more?: React.ReactNode;
  /** The result of the last action, when it belongs to this step. */
  flash?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className={`mt-6 scroll-mt-6 ${CARD}`}>
      <div className="border-b border-slate-200 px-5 py-4">
        <h2 className="flex items-baseline gap-3 text-sm font-semibold text-slate-900">
          <span className="text-xs font-semibold text-slate-400">{number}</span>
          {title}
        </h2>
        {note ? <p className="mt-1 text-xs leading-5 text-slate-500">{note}</p> : null}
        {more}
      </div>
      <div className="px-5 py-5">
        {flash}
        {children}
      </div>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className={`${LABEL} text-slate-500`}>{label}</dt>
      <dd className="mt-1 break-words text-sm text-slate-900">{children}</dd>
    </div>
  );
}

function pretty(value: unknown, t: Translate, max = 2500): string {
  const text = JSON.stringify(value ?? null, null, 2) ?? "null";
  return text.length > max ? `${text.slice(0, max)}\n${t("record.shortened")}` : text;
}

/** Why a run is a candidate, in words. `t` is the translator of admin.ticket. */
function reasonText(t: Translate, reason: RunReason): string {
  return t(`find.reasons.${reason.code}`, { ip: reason.ip ?? "", host: reason.host ?? "", from: reason.from ?? "", until: reason.until ?? t("values.now") });
}

/** A ticket's resolution in words: a code we do not know shows as it is, a missing one as "not recorded". */
function resolutionText(te: Translate, tc: Translate, value: string | null): string {
  return value ? (maybeT(te, `abuseResolution.${value}`) ?? value) : tc("notRecorded");
}

/** How ownership was proven, in words. A method we do not know shows as it is (as methodLabel does). */
function methodText(te: Translate, tc: Translate, method: string | null | undefined): string {
  return method ? (maybeT(te, `abuseMethod.${method.toLowerCase()}`) ?? method) : tc("notRecorded");
}

const SUMMARY = `${BTN_SECONDARY} cursor-pointer list-none px-3 py-2 text-sm [&::-webkit-details-marker]:hidden`;

export default async function AbuseTicketPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    ok?: string;
    error?: string;
    step?: string;
    charge?: string;
    n?: string;
    ip?: string;
    at?: string;
    host?: string;
    run?: string;
    tol?: string;
    find?: string;
  }>;
}) {
  const admin = await requireAdmin();
  const t = await getT("admin.ticket");
  const tc = await getT("admin.common");
  const te = await getT("admin.enums");
  const th = await getT("admin.holdCovers");
  // Every role works the ticket itself; containment (stops, holds, quarantine, withdrawing a report) needs Ops (S3d).
  const can = staffCan(admin.role);
  const contain = can("run.kill");
  const { id } = await params;
  const query = await searchParams;
  const ticket = await prisma.abuseTicket.findUnique({ where: { id } });
  if (!ticket) notFound();

  const now = new Date();
  const closed = ticket.status === "closed";
  const snapshot = readSnapshot(ticket.authorization);
  const statementEnglish = snapshot?.authorization ? statementInEnglish(snapshot.authorization) : null;
  const deadline = deadlineState(ticket.deadlineAt, now, closed);

  // The sentence for the last action. A stop says what happened to the run and who pays.
  const charge = CHARGE_CASES.find((value) => value === query.charge) ?? null;
  // Only a combination the stop can really produce is put into words.
  const chargeFor = (result: StopResult): string | null => {
    if (!charge) return null;
    if (result === "cancelled") return charge === "none" ? codeLabel(te, "chargeCase", "none") : null;
    if (result === "ended" || result === "stop-requested" || result === "already-requested") return charge === "none" ? null : codeLabel(te, "chargeCase", charge);
    return null;
  };
  const counted = /^\d{1,4}$/.test(query.n || "") ? Number(query.n) : null;
  const ok: Record<string, string> = {
    ...codeMessages(t, "ok", OK_CODES),
    ...Object.fromEntries(
      (Object.keys(STOP_RESULT_TEXT) as StopResult[])
        .filter((result) => result !== "not-stopped")
        .map((result) => [`stop-${result}`, [codeLabel(te, "stopResult", result), chargeFor(result)].filter(Boolean).join(" ")]),
    ),
    "stop-address": counted === null ? t("flash.stopAddressRuns") : t("flash.stopAddress", { count: counted }),
    "hold-released": counted === null ? t("flash.holdReleased") : counted === 0 ? t("flash.holdReleasedNone") : t("flash.holdReleasedRuns", { count: counted }),
    "hold-rejected": counted === null ? t("flash.holdRejected") : counted === 0 ? t("flash.holdRejectedNone") : t("flash.holdRejectedRuns", { count: counted }),
  };
  const error: Record<string, string> = { ...codeMessages(t, "error", ERROR_CODES), "stop-not-stopped": codeLabel(te, "stopResult", "not-stopped") };
  const flashStep = query.step && STEPS.includes(query.step) ? query.step : null;
  const flashAt = (step: string) => (flashStep === step ? <FlashFromParams params={query} ok={ok} error={error} inStep /> : null);

  // Step 2, find the run. The form starts from what the notice says and can be adjusted.
  const searchIp = query.find ? normalizeIp(query.ip) : ticket.sourceIp;
  const searchAt = query.find ? parseUtcInput(query.at) : ticket.occurredAt;
  const searchHost = query.find ? normalizeTarget(query.host) : ticket.target;
  const searchRun = query.find ? (query.run || "").trim().slice(0, 60) || null : null;
  const tolerance = [5, 15, 60, 240].includes(Number(query.tol)) ? Number(query.tol) : 15;
  const hasClue = Boolean(searchIp || searchHost || searchRun);

  const [liveRun, timeline, ipState, candidates, traffic, addressRuns] = await Promise.all([
    ticket.runId ? prisma.run.findUnique({ where: { id: ticket.runId }, select: RUN_FACTS }) : null,
    ticketTimeline(ticket.reference),
    ticket.sourceIp ? prisma.egressIpState.findUnique({ where: { ip: ticket.sourceIp } }) : null,
    hasClue && (!ticket.runId || query.find) ? findRuns({ ip: searchIp, at: searchAt, host: searchHost, runId: searchRun, toleranceMinutes: tolerance }) : [],
    searchIp && searchAt ? trafficAround(searchIp, searchAt, tolerance) : null,
    ticket.sourceIp ? openRunsOnAddress(ticket.sourceIp) : [],
  ]);

  // Step 4, contain. What a stop would do to the linked run, and the holds around this ticket.
  const runOpen = Boolean(liveRun && isOpenRun(liveRun.status));
  const runWorking = Boolean(liveRun && isWorkingRun(liveRun.status));
  const targetHost = ticket.target && ticket.target.includes(".") ? bareHost(ticket.target) : null;
  const holdHosts = [...new Set([targetHost, liveRun ? bareHost(liveRun.host) : null].filter((host): host is string => Boolean(host)))];
  const covering: Prisma.AbuseFlagWhereInput[] = [
    ...(ticket.runId ? [{ runId: ticket.runId }] : []),
    ...(ticket.userId ? [{ userId: ticket.userId }] : []),
    ...(holdHosts.length ? [{ host: { in: holdHosts.flatMap((host) => [host, `www.${host}`]) } }] : []),
  ];
  const [waive, holds, withdrawal] = await Promise.all([
    // Contract D9: without a valid authorization on file, the stop costs the customer nothing.
    liveRun && runWorking ? mustWaive(liveRun.id) : null,
    listHolds({ OR: [{ ticketId: ticket.id }, ...(covering.length ? [{ status: "open", OR: covering }] : [])] }, 50),
    // A finished run whose report is gone: who withdrew it, and when.
    liveRun && !runOpen && !liveRun.bundle
      ? prisma.auditLog.findFirst({
          where: { action: "report.withdraw", target: `run:${liveRun.id}` },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: { actor: true, createdAt: true },
        })
      : null,
  ]);
  const openHolds = holds.filter((hold) => hold.status === "open");
  // Q&A S26: the report of a finished run can be withdrawn while it is stored and released.
  const reportStored = Boolean(liveRun && !runOpen && liveRun.bundle && runHasReport(liveRun.status));
  // An open hold covers the linked run: the counter-notice may then say that it is paused.
  const runHeld = Boolean(
    liveRun &&
      runOpen &&
      openHolds.some((hold) => hold.runId === liveRun.id || hold.userId === liveRun.userId || (hold.host && bareHost(hold.host) === bareHost(liveRun.host))),
  );
  const decidedHolds = holds.filter((hold) => hold.status !== "open");
  const stopOrder = liveRun?.stopRequestedAt ? parseStopReason(liveRun.stopReason) : null;
  // Nothing is left to order on the address when each of its runs already carries a stop by our team.
  const addressOrdered = addressRuns.every((run) => run.stopRequestedAt && parseStopReason(run.stopReason).kind === "kill");
  const stopDeadline = liveRun?.stopRequestedAt && runWorking ? new Date(liveRun.stopRequestedAt.getTime() + STOP_GRACE_MS) : null;
  const holdScopes = [
    ...(liveRun && runOpen ? [{ value: "run", label: t("holds.scopeRun", { host: liveRun.host }) }] : []),
    ...(ticket.userId ? [{ value: "customer", label: t("holds.scopeCustomer", { email: liveRun?.user.email || snapshot?.account.email || t("values.thisCustomer") }) }] : []),
    ...(targetHost ? [{ value: "host", label: t("holds.scopeHost", { host: targetHost }) }] : []),
  ];

  const drafts = replyDrafts({
    ticket,
    facts: { abuseEmail: abuseEmail(), abusePhone: abusePhone(), officerName: (process.env.ABUSE_OFFICER_NAME || "").trim() || null },
    snapshot,
    // The run as it is now: when it ended, what the scanner called itself (RUN_FACTS), and whether a hold covers it.
    run: liveRun ? { ...liveRun, held: runHeld } : null,
  });
  const ipQuarantined = ipState?.status === "QUARANTINED";
  const keepUntil = retainUntil(ticket.resolvedAt);
  const resolution = resolutionText(te, tc, ticket.resolution);
  const noEmail = t("values.noEmail");
  const mono = (value: string) => <span className="font-mono">{value}</span>;

  return (
    <div>
      <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900 print:hidden" href="/admin/abuse">
        <Icon name="arrow_back" size={15} />
        {t("back")}
      </Link>
      <div className="mt-3">
        <PageHeader
          eyebrow={t("eyebrow")}
          title={ticket.reference}
          lead={t("lead", { nature: codeLabel(te, "abuseNature", ticket.nature), sender: ticket.sender, received: utc(ticket.receivedAt) })}
        >
          <Link href={`/admin/abuse/${ticket.id}/record`} className={`${BTN_SECONDARY} px-3 py-2 text-sm`}>
            <Icon name="description" size={16} />
            {t("printable")}
          </Link>
          <a href={`/admin/abuse/${ticket.id}/export`} className={`${BTN_SECONDARY} px-3 py-2 text-sm`}>
            <Icon name="download" size={16} />
            JSON
          </a>
        </PageHeader>
      </div>

      {flashStep ? null : <FlashFromParams params={query} ok={ok} error={error} />}

      <section className={`mt-6 ${CARD} p-5`} data-deadline-tone={deadline.tone}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className={`${LABEL} text-slate-500`}>{t("deadline.label")}</p>
            <p className="mt-2 flex items-center gap-2 text-2xl font-semibold tracking-tight text-slate-900">
              {closed ? (
                t("deadline.closed", { at: utc(ticket.resolvedAt, tc("notSet")) })
              ) : ticket.deadlineAt ? (
                <>
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${deadline.tone === "overdue" ? "bg-red-500" : deadline.tone === "urgent" ? "bg-amber-500" : "bg-emerald-500"}`} aria-hidden="true" />
                  <DeadlineClock deadline={ticket.deadlineAt.toISOString()} initialNow={now.toISOString()} />
                </>
              ) : (
                t("deadline.none")
              )}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {closed
                ? keepUntil
                  ? t("deadline.closedKeep", { resolution, closedBy: ticket.closedBy || tc("unknown"), date: utcDate(keepUntil) })
                  : t("deadline.closedLine", { resolution, closedBy: ticket.closedBy || tc("unknown") })
                : ticket.deadlineAt
                  ? t("deadline.answerBy", { at: utc(ticket.deadlineAt) })
                  : t("deadline.urgent")}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <StatusChip tone={ticket.firstResponseAt ? "good" : closed ? "neutral" : "wait"}>
              {ticket.firstResponseAt ? t("chips.acknowledged", { at: utc(ticket.firstResponseAt) }) : t("chips.notAcknowledged")}
            </StatusChip>
            <StatusChip tone={ticket.runId ? "good" : "wait"}>{ticket.runId ? t("chips.runLinked") : t("chips.runNotFound")}</StatusChip>
            {snapshot ? <StatusChip tone={snapshot.complete ? "good" : "bad"}>{snapshot.complete ? t("chips.recordComplete") : t("chips.recordGaps")}</StatusChip> : null}
            {ticket.runStoppedAt ? (
              <StatusChip tone="neutral">{runOpen ? t("chips.stopOrdered", { at: utc(ticket.runStoppedAt) }) : t("chips.runStopped", { at: utc(ticket.runStoppedAt) })}</StatusChip>
            ) : null}
            {openHolds.length > 0 ? <StatusChip tone="wait">{t("chips.openHolds", { count: openHolds.length })}</StatusChip> : null}
          </div>
        </div>
        {!closed ? (
          <div className="mt-4 border-t border-slate-100 pt-3">
            <HelpLine icon="schedule">
              {ticket.firstResponseAt ? t("deadline.targets") : t("deadline.targetsPassed", { elapsed: duration(now.getTime() - ticket.receivedAt.getTime(), tc) })}
            </HelpLine>
          </div>
        ) : null}
      </section>

      <Step id="notice" number="01" title={t("notice.title")} note={t("notice.note")}>
        <dl className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          <Fact label={t("fields.sender")}>{ticket.sender}</Fact>
          <Fact label={t("fields.channel")}>{codeLabel(te, "abuseChannel", ticket.channel)}</Fact>
          <Fact label={t("fields.noticeId")}>{ticket.providerNoticeId || tc("none")}</Fact>
          <Fact label={t("fields.sourceIp")}>
            <span className="font-mono">{ticket.sourceIp || t("values.notStated")}</span>
          </Fact>
          <Fact label={t("fields.target")}>{ticket.target || t("values.notStated")}</Fact>
          <Fact label={t("fields.occurredAt")}>{utc(ticket.occurredAt, t("values.notStated"))}</Fact>
          <Fact label={t("fields.received")}>{utc(ticket.receivedAt)}</Fact>
          <Fact label={t("fields.loggedBy")}>{ticket.createdBy}</Fact>
          <Fact label={t("fields.evidence")}>{ticket.evidenceRef || t("values.nothingNoted")}</Fact>
        </dl>
        {ticket.notes ? (
          <div className="mt-5">
            <p className={`${LABEL} text-slate-500`}>{t("fields.notes")}</p>
            <p className="mt-1 whitespace-pre-line text-sm leading-6 text-slate-700">{ticket.notes}</p>
          </div>
        ) : null}
        <div className="mt-5">
          <p className={`${LABEL} text-slate-500`}>{t("notice.raw")}</p>
          {ticket.rawMessage ? (
            <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-[2px] border border-slate-200 bg-slate-50 p-4 font-mono text-xs leading-5 text-slate-800">{ticket.rawMessage}</pre>
          ) : (
            <p className="mt-1 text-sm text-slate-500">{t("notice.noRaw")}</p>
          )}
        </div>
        {!closed ? (
          <details className="mt-5 print:hidden">
            <summary className={SUMMARY}>{t("notice.correct")}</summary>
            <form action={updateTicketAction} className="mt-3 rounded-[2px] border border-slate-200 p-4">
              <input type="hidden" name="id" value={ticket.id} />
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <label className="block">
                  <span className={FIELD_LABEL}>{t("fields.noticeId")}</span>
                  <input name="providerNoticeId" defaultValue={ticket.providerNoticeId || ""} maxLength={190} className={`${INPUT} mt-1.5`} />
                </label>
                <label className="block">
                  <span className={FIELD_LABEL}>{t("fields.deadlineUtc")}</span>
                  <input name="deadlineAt" type="datetime-local" defaultValue={utcInputValue(ticket.deadlineAt)} className={`${INPUT} mt-1.5`} />
                </label>
                <label className="block">
                  <span className={FIELD_LABEL}>{t("fields.occurredAtUtc")}</span>
                  <input name="occurredAt" type="datetime-local" defaultValue={utcInputValue(ticket.occurredAt)} className={`${INPUT} mt-1.5`} />
                </label>
                <label className="block">
                  <span className={FIELD_LABEL}>{t("fields.sourceIp")}</span>
                  <input name="sourceIp" defaultValue={ticket.sourceIp || ""} className={`${INPUT} mt-1.5 font-mono`} />
                </label>
                <label className="block">
                  <span className={FIELD_LABEL}>{t("fields.target")}</span>
                  <input name="target" defaultValue={ticket.target || ""} className={`${INPUT} mt-1.5`} />
                </label>
                <label className="block">
                  <span className={FIELD_LABEL}>{t("fields.runStoppedAtUtc")}</span>
                  <input name="runStoppedAt" type="datetime-local" defaultValue={utcInputValue(ticket.runStoppedAt)} className={`${INPUT} mt-1.5`} />
                </label>
                <label className="block sm:col-span-2 lg:col-span-3">
                  <span className={FIELD_LABEL}>{t("fields.actionTaken")}</span>
                  <textarea name="actionTaken" rows={2} maxLength={5000} defaultValue={ticket.actionTaken || ""} placeholder={t("notice.actionTakenHint")} className={`${INPUT} mt-1.5`} />
                </label>
                <label className="block sm:col-span-2 lg:col-span-3">
                  <span className={FIELD_LABEL}>{t("fields.evidence")}</span>
                  <input name="evidenceRef" defaultValue={ticket.evidenceRef || ""} maxLength={2000} placeholder={t("notice.evidenceHint")} className={`${INPUT} mt-1.5`} />
                </label>
                <label className="block sm:col-span-2 lg:col-span-3">
                  <span className={FIELD_LABEL}>{t("fields.notes")}</span>
                  <textarea name="notes" rows={3} maxLength={10000} defaultValue={ticket.notes || ""} className={`${INPUT} mt-1.5`} />
                </label>
              </div>
              <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                {tc("save")}
              </button>
            </form>
          </details>
        ) : null}
      </Step>

      <Step id="find" number="02" title={t("find.title")} note={t("find.note")} flash={flashAt("find")}>
        {liveRun ? (
          <div className="rounded-[2px] border border-slate-200 p-4" data-linked-run={liveRun.id}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-slate-900">
                  {rich(t, "find.linked", { host: liveRun.host, id: <span className="font-mono text-xs text-slate-500">{liveRun.id}</span> })}
                </p>
                <p className="mt-1 text-xs leading-5 text-slate-500">
                  {liveRun.worker
                    ? t("find.linkedFactsWorker", {
                        email: liveRun.user.email || noEmail,
                        tier: humanize(liveRun.tier),
                        budget: formatEur(liveRun.customerBudgetCents),
                        started: utc(liveRun.startedAt, t("values.notYet")),
                        finished: utc(liveRun.finishedAt, t("values.notYet")),
                        source: liveRun.egressIp || tc("notRecorded"),
                        worker: liveRun.worker.name,
                      })
                    : t("find.linkedFacts", {
                        email: liveRun.user.email || noEmail,
                        tier: humanize(liveRun.tier),
                        budget: formatEur(liveRun.customerBudgetCents),
                        started: utc(liveRun.startedAt, t("values.notYet")),
                        finished: utc(liveRun.finishedAt, t("values.notYet")),
                        source: liveRun.egressIp || tc("notRecorded"),
                      })}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusChip tone={runTone(liveRun.status)}>{codeLabel(te, "runStatus", liveRun.status)}</StatusChip>
                <Link className={`${LINK} text-sm`} href={`/admin/customers/${liveRun.userId}`}>
                  {t("find.customer")}
                </Link>
              </div>
            </div>
            {!closed ? (
              <form action={unlinkRunAction} className="mt-3 print:hidden">
                <input type="hidden" name="id" value={ticket.id} />
                <button type="submit" className="text-xs text-slate-500 underline hover:text-slate-900">
                  {t("find.unlink")}
                </button>
              </form>
            ) : null}
          </div>
        ) : ticket.runId ? (
          <p className="text-sm text-slate-700">{rich(t, "find.gone", { id: mono(ticket.runId) })}</p>
        ) : null}
        {ticket.runId ? <RequestLogCard ticketId={ticket.id} runId={ticket.runId} /> : null}

        {!closed ? (
          <form method="get" className={`${liveRun || ticket.runId ? "mt-5" : ""} grid gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1fr_auto] print:hidden`}>
            <input type="hidden" name="find" value="1" />
            <label className="block">
              <span className={FIELD_LABEL}>{t("fields.sourceIp")}</span>
              <input name="ip" defaultValue={searchIp || ""} placeholder="203.0.113.10" className={`${INPUT} mt-1.5 font-mono`} />
            </label>
            <label className="block">
              <span className={FIELD_LABEL}>{t("find.at")}</span>
              <input name="at" type="datetime-local" defaultValue={utcInputValue(searchAt)} className={`${INPUT} mt-1.5`} />
            </label>
            <label className="block">
              <span className={FIELD_LABEL}>{t("find.host")}</span>
              <input name="host" defaultValue={searchHost || ""} placeholder="shop.example.com" className={`${INPUT} mt-1.5`} />
            </label>
            <label className="block">
              <span className={FIELD_LABEL}>{t("find.runId")}</span>
              <input name="run" defaultValue={searchRun || ""} className={`${INPUT} mt-1.5 font-mono`} />
            </label>
            <label className="block">
              <span className={FIELD_LABEL}>{t("find.margin")}</span>
              <select name="tol" defaultValue={String(tolerance)} className={`${INPUT} mt-1.5`}>
                <option value="5">{t("find.margin5")}</option>
                <option value="15">{t("find.margin15")}</option>
                <option value="60">{t("find.margin60")}</option>
                <option value="240">{t("find.margin240")}</option>
              </select>
            </label>
            <div className="sm:col-span-2 lg:col-span-5">
              <button type="submit" className={`${BTN_SECONDARY} px-4 py-2 text-sm`}>
                <Icon name="search" size={16} />
                {tc("search")}
              </button>
            </div>
          </form>
        ) : null}

        {!closed && (!ticket.runId || query.find) ? (
          <div className="mt-5" data-candidates={candidates.length}>
            {!hasClue ? (
              <p className="text-sm text-slate-500">{t("find.enterClue")}</p>
            ) : candidates.length === 0 ? (
              <div className="rounded-[2px] border border-slate-200 p-4 text-sm leading-6 text-slate-700">
                <p className="font-medium text-slate-900">{t("find.noMatch")}</p>
                <p className="mt-1">
                  {searchAt ? t("find.noMatchAt", { minutes: String(tolerance), at: utc(searchAt) }) : t("find.noMatchAny")} {t("find.widen")}
                </p>
                {traffic ? (
                  <p className="mt-1">{t("find.traffic", { requests: traffic.requests.toLocaleString("en-GB"), ip: searchIp ?? "", samples: traffic.samples })}</p>
                ) : searchIp ? (
                  <p className="mt-1">{t("find.noTraffic", { ip: searchIp })}</p>
                ) : null}
              </div>
            ) : (
              <div className="space-y-3">
                {candidates.map((candidate) => (
                  <div key={candidate.run.id} className="rounded-[2px] border border-slate-200 p-4" data-candidate={candidate.run.id}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900">
                          {candidate.run.host} <span className="font-mono text-xs text-slate-500">{candidate.run.id}</span>
                        </p>
                        <p className="mt-1 text-xs leading-5 text-slate-500">
                          {t("find.candidateFacts", {
                            email: candidate.run.user.email || noEmail,
                            tier: humanize(candidate.run.tier),
                            started: utc(candidate.run.startedAt, t("values.notYet")),
                            finished: utc(candidate.run.finishedAt, t("values.notYet")),
                            source: candidate.run.egressIp || tc("notRecorded"),
                          })}
                        </p>
                        <ul className="mt-2 space-y-1 text-xs leading-5 text-slate-700">
                          {candidate.reasons.map((reason) => (
                            <li key={reasonKey(reason)} className="flex gap-2">
                              <Icon name="check" size={14} className="mt-0.5 shrink-0 text-blue-700" />
                              {reasonText(t, reason)}
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusChip tone={runTone(candidate.run.status)}>{codeLabel(te, "runStatus", candidate.run.status)}</StatusChip>
                        {candidate.run.id === ticket.runId ? (
                          <StatusChip tone="good">{t("find.linkedChip")}</StatusChip>
                        ) : (
                          <form action={linkRunAction}>
                            <input type="hidden" name="id" value={ticket.id} />
                            <input type="hidden" name="runId" value={candidate.run.id} />
                            <button type="submit" className={`${BTN_PRIMARY} px-3 py-2 text-sm`}>
                              {t("find.link")}
                            </button>
                          </form>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </Step>

      <Step id="record" number="03" title={t("record.title")} note={t("record.note")} flash={flashAt("record")}>
        {!snapshot ? (
          <p className="text-sm leading-6 text-slate-700">{ticket.runId ? t("record.notFrozen") : t("record.noRun")}</p>
        ) : (
          <div data-record-complete={snapshot.complete ? "true" : "false"}>
            {snapshot.gaps.length > 0 ? (
              <div className="mb-5 rounded-[2px] border border-slate-200 p-4">
                <p className="flex items-center gap-2 text-sm font-medium text-slate-900">
                  <Icon name="warning" size={16} className="shrink-0 text-red-600" />
                  {t("record.gapsTitle")}
                </p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-6 text-slate-700">
                  {snapshot.gaps.map((gap) => (
                    <li key={gap}>{gap}</li>
                  ))}
                </ul>
                <p className="mt-2 text-xs leading-5 text-slate-500">{t("record.gapsAdvice")}</p>
              </div>
            ) : null}
            <dl className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              <Fact label={t("record.account")}>{snapshot.account.email || tc("notRecorded")}</Fact>
              <Fact label={t("record.runTarget")}>{snapshot.run.host}</Fact>
              <Fact label={t("record.scope")}>
                {t("record.scopeValue", { tier: humanize(snapshot.run.tier), mode: snapshot.run.mode.toLowerCase(), cap: formatEur(snapshot.run.customerBudgetCents) })}
              </Fact>
              <Fact label={t("record.provenBy")}>{snapshot.ownership ? methodText(te, tc, snapshot.ownership.method) : t("values.nothingOnFile")}</Fact>
              <Fact label={t("record.proofRecorded")}>{snapshot.ownership ? utc(new Date(snapshot.ownership.verifiedAt)) : t("values.notOnFile")}</Fact>
              <Fact label={t("record.validUntil")}>
                {snapshot.ownership
                  ? snapshot.ownership.revokedAt
                    ? t("record.validUntilRevoked", { at: utc(new Date(snapshot.ownership.validUntil)) })
                    : utc(new Date(snapshot.ownership.validUntil))
                  : t("values.notOnFile")}
              </Fact>
              <Fact label={t("record.authorized")}>{snapshot.authorization ? utc(new Date(snapshot.authorization.acceptedAt)) : t("values.nothingOnFile")}</Fact>
              <Fact label={t("record.consent")}>
                {snapshot.authorization ? (snapshot.authorization.aggressive ? t("record.consentYes") : tc("no")) : t("values.notOnFile")}
              </Fact>
              <Fact label={t("record.scanWindow")}>
                {t("record.scanWindowValue", {
                  from: utc(snapshot.run.startedAt ? new Date(snapshot.run.startedAt) : null, t("values.notStarted")),
                  until: utc(snapshot.run.finishedAt ? new Date(snapshot.run.finishedAt) : null, t("values.notFinished")),
                })}
              </Fact>
              {snapshot.run.scannerUserAgent ? (
                <Fact label={t("record.userAgent")}>
                  <span className="font-mono text-xs">{snapshot.run.scannerUserAgent}</span>
                </Fact>
              ) : null}
            </dl>
            {snapshot.authorization ? (
              <div className="mt-5">
                <p className={`${LABEL} text-slate-500`}>{t("record.agreed", { version: String(snapshot.authorization.statementVersion) })}</p>
                <p className="mt-1 whitespace-pre-line text-sm leading-6 text-slate-700">{snapshot.authorization.statement}</p>
                {statementEnglish ? (
                  <>
                    <p className={`${LABEL} mt-4 text-slate-500`}>{t("record.agreedEnglish")}</p>
                    <p className="mt-1 whitespace-pre-line text-sm leading-6 text-slate-700" data-statement-english>
                      {statementEnglish}
                    </p>
                  </>
                ) : null}
              </div>
            ) : null}
            {snapshot.ownership ? (
              <details className="mt-5">
                <summary className={`cursor-pointer ${LABEL} text-slate-500`}>{t("record.evidence")}</summary>
                <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-[2px] border border-slate-200 bg-slate-50 p-4 font-mono text-xs leading-5 text-slate-800">
                  {pretty(snapshot.ownership.evidence, t)}
                </pre>
              </details>
            ) : null}
            <p className="mt-5 text-xs leading-5 text-slate-500">
              {rich(t, "record.frozen", {
                at: utc(new Date(snapshot.frozenAt)),
                printable: (
                  <Link className={LINK} href={`/admin/abuse/${ticket.id}/record`}>
                    {t("record.printableLink")}
                  </Link>
                ),
                redacted: (
                  <Link className={LINK} href={`/admin/abuse/${ticket.id}/record?redact=1`}>
                    {t("record.redactedLink")}
                  </Link>
                ),
              })}
            </p>
          </div>
        )}
      </Step>

      <Step
        id="contain"
        number="04"
        title={t("contain.title")}
        note={t("contain.note")}
        more={
          <MoreInfo summary={t("contain.keptSummary")} className="mt-2">
            <p>{t("contain.kept")}</p>
            <p>{t("contain.removed")}</p>
          </MoreInfo>
        }
        flash={flashAt("contain")}
      >
        {contain ? null : (
          <p data-role-note className="mb-5 flex items-start gap-3 rounded-[2px] border border-slate-200 px-4 py-3 text-xs leading-5 text-slate-600 print:hidden">
            <Icon name="lock" size={16} className="shrink-0 text-slate-400" />
            <span>{t("contain.roleNote", { role: STAFF_ROLE_LABELS[admin.role] })}</span>
          </p>
        )}
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="rounded-[2px] border border-slate-200 p-4" data-contain="run" data-run-open={runOpen ? "true" : "false"}>
            <p className="text-sm font-medium text-slate-900">{t("run.title")}</p>
            {!liveRun ? (
              <p className="mt-1 text-sm leading-6 text-slate-700">{ticket.runId ? t("run.gone") : t("run.none")}</p>
            ) : (
              <>
                <p className="mt-1 text-sm leading-6 text-slate-700">
                  {liveRun.finishedAt
                    ? rich(t, "run.stateEnded", {
                        host: liveRun.host,
                        id: <span className="font-mono text-xs text-slate-500">{liveRun.id}</span>,
                        status: codeLabel(te, "runStatus", liveRun.status).toLowerCase(),
                        ended: utc(liveRun.finishedAt),
                      })
                    : rich(t, "run.state", {
                        host: liveRun.host,
                        id: <span className="font-mono text-xs text-slate-500">{liveRun.id}</span>,
                        status: codeLabel(te, "runStatus", liveRun.status).toLowerCase(),
                      })}{" "}
                  <Link className={LINK} href={`/admin/runs/${liveRun.id}`}>
                    {t("run.file")}
                  </Link>
                </p>
                {stopOrder && liveRun.stopRequestedAt ? (
                  <p className="mt-2 text-sm leading-6 text-slate-700" data-stop-order={stopOrder.kind}>
                    {[
                      runOpen
                        ? t("run.orderOpen", { at: utc(liveRun.stopRequestedAt), actor: liveRun.stopActor || t("values.system"), kind: codeLabel(t, "orderKind", stopOrder.kind) })
                        : t("run.orderDone", { at: utc(liveRun.stopRequestedAt), actor: liveRun.stopActor || t("values.system"), kind: codeLabel(t, "orderKind", stopOrder.kind) }),
                      stopDeadline ? t("run.orderDeadline", { at: utc(stopDeadline) }) : null,
                      runOpen && stopOrder.kind === "kill" ? (stopOrder.waiveCharge ? t("run.orderWaived") : t("run.orderMetered")) : null,
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  </p>
                ) : null}
                {!runOpen ? (
                  <p className="mt-2 text-sm leading-6 text-slate-700">{t("run.ended")}</p>
                ) : !runWorking ? (
                  <p className="mt-2 text-sm leading-6 text-slate-700" data-charge="none">
                    {t("run.notStarted")}
                  </p>
                ) : stopOrder?.kind === "kill" && (stopOrder.waiveCharge || !waive) ? null : (
                  <p className="mt-2 text-sm leading-6 text-slate-700" data-charge={waive ? "waived" : "metered"}>
                    {[stopOrder ? t("run.replaces") : t("run.stopTells"), waive ? t("run.waive") : t("run.metered")].join(" ")}
                  </p>
                )}
                {contain && !closed && runOpen && !(runWorking && stopOrder?.kind === "kill" && (stopOrder.waiveCharge || !waive)) ? (
                  <details className="mt-3 print:hidden">
                    <summary className={SUMMARY}>{t("run.stop")}</summary>
                    <form action={stopRunAction} className="mt-3 rounded-[2px] border border-slate-200 p-4">
                      <input type="hidden" name="id" value={ticket.id} />
                      <ConfirmFields reasonHint={t("run.stopHint")} confirmLabel={t("run.stopConfirm", { host: liveRun.host })} />
                      <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                        {t("run.stop")}
                      </button>
                    </form>
                  </details>
                ) : null}
                {!runOpen ? (
                  <div className="mt-4 break-words border-t border-slate-100 pt-3" data-report-state={reportStored ? "stored" : liveRun.bundle ? "held-back" : withdrawal ? "withdrawn" : "none"}>
                    <p className={`${LABEL} text-slate-500`}>{t("report.title")}</p>
                    {reportStored && liveRun.bundle ? (
                      <>
                        <p className="mt-1 text-sm leading-6 text-slate-700">{t("report.stored", { at: utc(liveRun.bundle.createdAt) })}</p>
                        {!closed && can("report.withdraw") ? (
                          <details className="mt-3 print:hidden">
                            <summary className={SUMMARY}>{t("report.withdraw")}</summary>
                            <form action={withdrawReportAction} className="mt-3 rounded-[2px] border border-slate-200 p-4">
                              <input type="hidden" name="id" value={ticket.id} />
                              <ConfirmFields
                                reasonLabel={t("report.reasonLabel")}
                                reasonHint={t("report.reasonHint")}
                                reasonMaxLength={500}
                                confirmLabel={t("report.confirm", { host: liveRun.host })}
                              />
                              <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                                {t("report.withdraw")}
                              </button>
                            </form>
                          </details>
                        ) : null}
                      </>
                    ) : liveRun.bundle ? (
                      <p className="mt-1 text-sm leading-6 text-slate-700">{t("report.heldBack")}</p>
                    ) : withdrawal ? (
                      <p className="mt-1 text-sm leading-6 text-slate-700">{t("report.withdrawn", { at: utc(withdrawal.createdAt), actor: withdrawal.actor })}</p>
                    ) : (
                      <p className="mt-1 text-sm leading-6 text-slate-700">{t("report.none")}</p>
                    )}
                    {liveRun.chargedCents > 0 ? (
                      <p className="mt-2 flex items-start gap-1.5 text-xs leading-5 text-slate-500" data-refund-hint="true">
                        <Icon name="payments" size={15} className="mt-0.5 shrink-0 text-slate-400" />
                        <span className="min-w-0">
                          {rich(t, "report.refund", {
                            amount: formatEur(liveRun.chargedCents),
                            link: (
                              <Link className={LINK} href={hrefWith("/admin/payments", { q: liveRun.user.email })}>
                                {t("report.refundLink", { email: liveRun.user.email || t("values.thisCustomer") })}
                              </Link>
                            ),
                          })}
                        </span>
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
          </div>
          <div className="rounded-[2px] border border-slate-200 p-4" data-contain="address">
            <p className="text-sm font-medium text-slate-900">{t("address.title")}</p>
            {!ticket.sourceIp ? (
              <p className="mt-1 text-sm leading-6 text-slate-700">{t("address.none")}</p>
            ) : ipQuarantined ? (
              <p className="mt-1 text-sm leading-6 text-slate-700" data-ip-quarantined="true">
                {rich(t, "address.quarantined", {
                  ip: mono(ticket.sourceIp),
                  at: utc(ipState?.updatedAt, tc("notSet")),
                  link: (
                    <Link className={LINK} href="/admin/egress#addresses">
                      {t("address.manage")}
                    </Link>
                  ),
                })}
              </p>
            ) : closed ? (
              <p className="mt-1 text-sm leading-6 text-slate-700">{rich(t, "address.inService", { ip: mono(ticket.sourceIp) })}</p>
            ) : (
              <>
                <p className="mt-1 text-sm leading-6 text-slate-700">{rich(t, "address.inServiceHint", { ip: mono(ticket.sourceIp) })}</p>
                {can("egress.ip.quarantine") ? (
                  <details className="mt-3 print:hidden">
                    <summary className={SUMMARY}>{t("address.quarantine")}</summary>
                    <form action={quarantineSourceIpAction} className="mt-3 rounded-[2px] border border-slate-200 p-4">
                      <input type="hidden" name="id" value={ticket.id} />
                      <ConfirmFields
                        reasonHint={t("address.quarantineHint")}
                        // Stored in the audit log and on the egress page: stays English.
                        defaultReason={`Abuse ticket ${ticket.reference}: `}
                        confirmLabel={t("address.quarantineConfirm", { ip: ticket.sourceIp })}
                      />
                      <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                        {t("address.quarantineButton")}
                      </button>
                    </form>
                  </details>
                ) : null}
              </>
            )}
            {ticket.sourceIp ? (
              <div className="mt-4 border-t border-slate-100 pt-3" data-address-runs={addressRuns.length}>
                <p className={`${LABEL} text-slate-500`}>{t("address.runs")}</p>
                {addressRuns.length === 0 ? (
                  <p className="mt-1 text-sm leading-6 text-slate-700">{t("address.noRuns")}</p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {addressRuns.map((run) => (
                      <li key={run.id} className="flex flex-wrap items-center justify-between gap-2 text-sm" data-address-run={run.id}>
                        <span className="min-w-0">
                          <Link className={LINK} href={`/admin/runs/${run.id}`}>
                            {run.host}
                          </Link>{" "}
                          <span className="text-xs text-slate-500">
                            {run.stopRequestedAt ? t("address.runStopOrdered", { email: run.user.email || noEmail, at: utc(run.stopRequestedAt) }) : run.user.email || noEmail}
                          </span>
                        </span>
                        <StatusChip tone={runTone(run.status)}>{codeLabel(te, "runStatus", run.status)}</StatusChip>
                      </li>
                    ))}
                  </ul>
                )}
                {addressRuns.length > 0 && addressOrdered ? <p className="mt-2 text-xs leading-5 text-slate-500">{t("address.allOrdered")}</p> : null}
                {contain && !closed && addressRuns.length > 0 && !addressOrdered ? (
                  <p className="mt-2 flex items-start gap-1.5 text-xs leading-5 text-slate-500" data-quarantine-note="true">
                    <Icon name="info" size={15} className="mt-0.5 shrink-0 text-slate-400" />
                    <span className="min-w-0">{t("address.quarantineNote")}</span>
                  </p>
                ) : null}
                {contain && !closed && addressRuns.length > 0 && !addressOrdered ? (
                  <details className="mt-3 print:hidden">
                    <summary className={SUMMARY}>{t("address.stopAll")}</summary>
                    <form action={stopAddressAction} className="mt-3 rounded-[2px] border border-slate-200 p-4">
                      <input type="hidden" name="id" value={ticket.id} />
                      <p className="mb-3 text-xs leading-5 text-slate-500">{t("address.stopAllExplain")}</p>
                      <ConfirmFields
                        reasonHint={t("address.stopAllHint")}
                        confirmLabel={t("address.stopAllConfirm", { count: addressRuns.length, ip: ticket.sourceIp })}
                      />
                      <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                        {t("address.stopAllButton")}
                      </button>
                    </form>
                  </details>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        <div className="mt-5 rounded-[2px] border border-slate-200 p-4" data-contain="holds" data-open-holds={openHolds.length}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-sm font-medium text-slate-900">{t("holds.title")}</p>
            <Link className={`${LINK} text-xs print:hidden`} href="/admin/abuse/holds">
              {t("holds.all")}
            </Link>
          </div>
          {openHolds.length === 0 ? (
            <p className="mt-2 text-sm leading-6 text-slate-700">{t("holds.none")}</p>
          ) : (
            <ul className="mt-3 space-y-4">
              {openHolds.map((hold) => (
                <li key={hold.id} className="border-t border-slate-100 pt-3 first:border-t-0 first:pt-0" data-hold={hold.id}>
                  <p className="text-sm text-slate-900">{holdCovers(th, hold)}</p>
                  <p className="mt-1 text-xs leading-5 text-slate-500">
                    {t("holds.reason", { reason: hold.reason })}
                    <br />
                    {[
                      hold.ticketReference && hold.ticketId !== ticket.id
                        ? t("holds.placedFrom", { at: utc(hold.createdAt), actor: hold.createdBy || tc("unknown"), reference: hold.ticketReference })
                        : t("holds.placed", { at: utc(hold.createdAt), actor: hold.createdBy || tc("unknown") }),
                      hold.openRuns === 0 ? t("holds.noOpenRuns") : t("holds.openRuns", { count: hold.openRuns }),
                    ].join(" ")}
                  </p>
                  {closed || !can("hold.resolve") ? null : <HoldDecision flagId={hold.id} openRuns={hold.openRuns} ticketId={ticket.id} />}
                </li>
              ))}
            </ul>
          )}
          {!closed && can("hold.place") && holdScopes.length > 0 ? (
            <details className="mt-4 print:hidden">
              <summary className={SUMMARY}>{t("holds.place")}</summary>
              <form action={placeHoldAction} className="mt-3 max-w-xl rounded-[2px] border border-slate-200 p-4">
                <input type="hidden" name="ticketId" value={ticket.id} />
                <label className="block">
                  <span className={FIELD_LABEL}>{t("holds.scope")}</span>
                  <select name="scope" required defaultValue={holdScopes[0].value} className={`${INPUT} mt-1.5`}>
                    {holdScopes.map((scope) => (
                      <option key={scope.value} value={scope.value}>
                        {scope.label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="mt-4">
                  <ConfirmFields reasonHint={t("holds.hint")} reasonMaxLength={190} confirmLabel={t("holds.confirm")} />
                </div>
                <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                  {t("holds.button")}
                </button>
              </form>
            </details>
          ) : null}
          {!closed && can("hold.place") && holdScopes.length === 0 ? <p className="mt-3 text-xs leading-5 text-slate-500">{t("holds.needTarget")}</p> : null}
          {/* What a hold does: after the action, collapsed. */}
          <MoreInfo summary={t("holds.explainSummary")} className="mt-4">
            <p>{t("holds.explain")}</p>
          </MoreInfo>
          {decidedHolds.length > 0 ? (
            <div className="mt-4 border-t border-slate-100 pt-3">
              <p className={`${LABEL} text-slate-500`}>{t("holds.decided")}</p>
              <ul className="mt-2 space-y-1 text-xs leading-5 text-slate-600">
                {decidedHolds.map((hold) => (
                  <li key={hold.id} data-hold-decided={hold.status}>
                    {t("holds.decidedLine", {
                      status: codeLabel(t, "holdStatus", hold.status),
                      at: utc(hold.clearedAt, tc("notSet")),
                      actor: hold.clearedBy || tc("unknown"),
                      covers: holdCovers(th, hold),
                    })}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>

        {ticket.actionTaken ? (
          <div className="mt-5" data-action-taken="true">
            <p className={`${LABEL} text-slate-500`}>{t("fields.actionTaken")}</p>
            <p className="mt-1 whitespace-pre-line text-sm leading-6 text-slate-700">{ticket.actionTaken}</p>
          </div>
        ) : null}
      </Step>

      <Step id="respond" number="05" title={t("respond.title")} note={t("respond.note")} flash={flashAt("respond")}>
        {!closed && !ticket.firstResponseAt ? (
          <form action={acknowledgeTicketAction} className="mb-5 flex flex-wrap items-center gap-3 print:hidden">
            <input type="hidden" name="id" value={ticket.id} />
            <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
              <Icon name="mark_email_read" size={16} />
              {t("respond.acknowledge")}
            </button>
            <span className="text-xs text-slate-500">{t("respond.acknowledgeHint")}</span>
          </form>
        ) : null}
        <div className="space-y-5">
          {(
            [
              ["acknowledgement", t("respond.drafts.acknowledgement"), drafts.acknowledgement],
              ["authorized", t("respond.drafts.authorized"), drafts.authorized],
              ["counter-notice", t("respond.drafts.counterNotice"), drafts.counterNotice],
            ] as const
          ).map(([key, title, draft]) =>
            draft ? (
              <div key={key} data-draft={key}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium text-slate-900">{title}</p>
                  {/* The copied text is the draft as it goes out, so its subject line stays English. */}
                  <CopyButton text={`Subject: ${draft.subject}\n\n${draft.body}`} label={t("respond.copy")} />
                </div>
                <p className="mt-2 text-xs text-slate-500">{t("respond.subject", { subject: draft.subject })}</p>
                <textarea readOnly rows={Math.min(14, draft.body.split("\n").length + 3)} value={draft.body} className={`${INPUT} mt-2 font-mono text-xs leading-5`} />
              </div>
            ) : null,
          )}
          {!drafts.authorized ? (
            <p className="flex items-start gap-2 text-sm leading-6 text-slate-700">
              <Icon name="info" size={16} className="mt-1 shrink-0 text-slate-400" />
              <span className="min-w-0">{t("respond.noAuthorized")}</span>
            </p>
          ) : null}
        </div>
      </Step>

      <Step id="close" number="06" title={t("close.title")} note={t("close.note")} flash={flashAt("close")}>
        {closed ? (
          <div>
            <dl className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              <Fact label={t("close.resolution")}>{resolution}</Fact>
              <Fact label={t("close.closed")}>{utc(ticket.resolvedAt, tc("notSet"))}</Fact>
              <Fact label={t("close.closedBy")}>{ticket.closedBy || tc("unknown")}</Fact>
              <Fact label={t("close.senderConfirmed")}>{ticket.providerConfirmed ? tc("yes") : tc("no")}</Fact>
            </dl>
            <details className="mt-5 print:hidden">
              <summary className={SUMMARY}>{t("close.reopen")}</summary>
              <form action={reopenTicketAction} className="mt-3 max-w-xl rounded-[2px] border border-slate-200 p-4">
                <input type="hidden" name="id" value={ticket.id} />
                <label className="block">
                  <span className={FIELD_LABEL}>{t("close.reopenLabel")}</span>
                  <textarea name="reason" required minLength={10} maxLength={1000} rows={2} placeholder={t("close.reopenHint")} className={`${INPUT} mt-1.5`} />
                </label>
                <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                  {t("close.reopenButton")}
                </button>
              </form>
            </details>
          </div>
        ) : (
          <form action={closeTicketAction} className="max-w-2xl print:hidden">
            <input type="hidden" name="id" value={ticket.id} />
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className={FIELD_LABEL}>{t("close.resolution")}</span>
                <select name="resolution" required defaultValue="" className={`${INPUT} mt-1.5`}>
                  <option value="" disabled>
                    {t("close.choose")}
                  </option>
                  {ABUSE_RESOLUTIONS.map((value) => (
                    <option key={value} value={value}>
                      {codeLabel(te, "abuseResolution", value)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-start gap-2 self-end pb-2 text-sm text-slate-700">
                <input type="checkbox" name="providerConfirmed" />
                <span>{t("close.confirmedLabel")}</span>
              </label>
            </div>
            <label className="mt-4 block">
              <span className={FIELD_LABEL}>{t("close.noteLabel")}</span>
              <textarea name="note" required minLength={10} maxLength={2000} rows={3} placeholder={t("close.noteHint")} className={`${INPUT} mt-1.5`} />
            </label>
            <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
              <input type="checkbox" name="confirm" required />
              <span>{t("close.confirm", { reference: ticket.reference })}</span>
            </label>
            <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2.5 text-sm`}>
              {t("close.button")}
            </button>
          </form>
        )}
      </Step>

      <Step id="timeline" number="07" title={t("timeline.title")} note={t("timeline.note")}>
        {timeline.length === 0 ? (
          <p className="text-sm text-slate-500">{t("timeline.none")}</p>
        ) : (
          <ol className="space-y-3">
            {timeline.map((entry) => {
              const step = entry.action.replace(/^abuse\.ticket\./, "");
              return (
                <li key={entry.id} className="flex flex-wrap items-baseline justify-between gap-2 text-sm" data-timeline={entry.action}>
                  <span className="font-medium text-slate-900">{maybeT(t, `timeline.steps.${step.replaceAll(".", "_")}`) ?? humanize(step.replaceAll(".", " "))}</span>
                  <span className="text-xs text-slate-500">
                    {entry.actor}, {utc(entry.createdAt)}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        <p className="mt-4 text-xs text-slate-500">
          <Link className={LINK} href={hrefWith("/admin/audit", { target: `abuse:${ticket.reference}` })}>
            {t("timeline.open")}
          </Link>
        </p>
      </Step>
    </div>
  );
}
