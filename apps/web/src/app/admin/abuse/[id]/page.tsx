import Link from "next/link";
import { notFound } from "next/navigation";
import type { Prisma } from "@prisma/client";
import { requireAdmin, staffCan } from "@/lib/authz";
import {
  ABUSE_RESOLUTIONS,
  CHANNEL_LABELS,
  CHARGE_CASES,
  CHARGE_TEXT,
  NATURE_LABELS,
  RESOLUTION_LABELS,
  STOP_RESULT_TEXT,
  deadlineState,
  isOpenRun,
  isWorkingRun,
  methodLabel,
  normalizeIp,
  normalizeTarget,
  parseUtcInput,
  readSnapshot,
  replyDrafts,
  retainUntil,
  type AbuseChannel,
  type AbuseNature,
  type AbuseResolution,
  type StopResult,
} from "@/lib/abuse";
import { abuseEmail, abusePhone } from "@/lib/abuse-contact";
import { parseStopReason, type StopKind } from "@/lib/assessments";
import { prisma } from "@/lib/db";
import { formatEur } from "@/lib/pricing";
import { runHasReport } from "@/lib/report-bundle";
import { STOP_GRACE_MS } from "@/lib/run-lifecycle";
import { STAFF_ROLE_LABELS } from "@/lib/staff-roles";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { DeadlineClock } from "@/components/admin/deadline-clock";
import { HoldDecision } from "@/components/admin/hold-forms";
import { CopyButton } from "@/components/admin/page-tools";
import { RequestLogCard } from "@/components/admin/request-log-card";
import {
  CARD,
  ConfirmFields,
  FIELD_LABEL,
  FlashFromParams,
  INPUT,
  LABEL,
  LINK,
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
import { bareHost, listHolds, mustWaive, openRunsOnAddress } from "../containment";
import { RUN_FACTS, findRuns, ticketTimeline, trafficAround } from "../data";

export const dynamic = "force-dynamic";

const OK: Record<string, string> = {
  created: "The ticket is open. Acknowledge the notice, then find the run.",
  updated: "The facts were updated.",
  unchanged: "Nothing changed.",
  linked: "The run is linked and its authorization record is frozen on this ticket.",
  "linked-gaps": "The run is linked, but its authorization record has gaps. Read them before you answer.",
  unlinked: "The run was unlinked.",
  acknowledged: "Marked as acknowledged. Send the acknowledgement from the abuse mailbox if you have not yet.",
  "already-acknowledged": "This ticket was already acknowledged.",
  "ip-quarantined": "The source address is quarantined: no new run starts from it. A run that is already on it is not stopped by this.",
  "ip-already-quarantined": "The source address was already quarantined.",
  "stop-address-none": "No open run is recorded on this address. Nothing was stopped.",
  "hold-placed": "The hold is placed. Runs under it do not start until it is released.",
  "hold-exists": "An open hold already covers exactly this. Nothing was added.",
  "hold-decided": "That hold was already decided.",
  closed: "The ticket is closed. It stays in the log for two years.",
  "already-closed": "This ticket was already closed.",
  reopened: "The ticket is open again.",
  "report-withdrawn": "The report is withdrawn: its delivery codes, the sealed file and its record are deleted, and the customer was told why by notice and mail.",
  "withdraw-none": "This run has no report to withdraw. Nothing was changed.",
};

const ERROR: Record<string, string> = {
  closed: "This ticket is closed. Reopen it to change it.",
  date: "One of the times is not valid. Use UTC.",
  ip: "The source IP is not a valid address.",
  target: "The target is not a valid host name.",
  run: "That run does not exist.",
  confirm: "Tick the confirmation box first.",
  "no-ip": "This ticket has no source IP. Add it under the notice first.",
  "no-run": "No run is linked to this ticket. Find the run first.",
  "stop-not-stopped": STOP_RESULT_TEXT["not-stopped"],
  "stop-address-partial": 'The order did not take hold for every run on this address. Each run is listed under "Action taken" below. Look at the runs and order the stop again.',
  "stop-unrecorded":
    'The stop went through, but it could not be written on this ticket. The audit log of the run has it. Note the time and what was stopped under "Correct the facts".',
  reason: "Write a reason of at least 10 characters. It goes into the audit log.",
  "hold-scope": "Choose what the hold covers.",
  "hold-target": "This ticket does not name what that hold needs. Link the run or add the target first.",
  "hold-missing": "That hold does not exist.",
  resolution: "Choose a resolution.",
  note: "Write a closing note of at least 10 characters: what was answered, and what the sender replied.",
  "no-record": "A ticket can only be closed as authorized when a run is linked and its authorization record is complete.",
  "withdraw-unnotified": "The report is withdrawn, but the notice to the customer could not be written. Tell them from the abuse mailbox why the report is gone.",
  "withdraw-unrecorded":
    'The report is withdrawn and the customer was told, but it could not be written on this ticket. The audit log of the run has it. Note it under "Correct the facts".',
};

const STEPS = ["notice", "find", "record", "contain", "respond", "close", "timeline"];

/** What kind of stop order a run carries, in words. */
const ORDER_WORDS: Record<StopKind, string> = {
  kill: "a stop by our team",
  hold: "a pause for a review",
  cancel: "a cancellation",
  stall: "a restart because the worker showed no progress",
  timeout: "the time limit",
};

const HOLD_STATUS: Record<string, string> = { released: "Released", rejected: "Rejected" };

const runs = (count: number) => `${count} run${count === 1 ? "" : "s"}`;

function Step({
  id,
  number,
  title,
  note,
  flash,
  children,
}: {
  id: string;
  number: string;
  title: string;
  note?: React.ReactNode;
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

function pretty(value: unknown, max = 2500): string {
  const text = JSON.stringify(value ?? null, null, 2) ?? "null";
  return text.length > max ? `${text.slice(0, max)}\n... (shortened here, complete in the JSON export)` : text;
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
  const deadline = deadlineState(ticket.deadlineAt, now, closed);

  // The sentence for the last action. A stop says what happened to the run and who pays.
  const charge = CHARGE_CASES.find((value) => value === query.charge) ?? null;
  // Only a combination the stop can really produce is put into words.
  const chargeFor = (result: StopResult) => {
    if (!charge) return "";
    if (result === "cancelled") return charge === "none" ? ` ${CHARGE_TEXT.none}` : "";
    if (result === "ended" || result === "stop-requested" || result === "already-requested") return charge === "none" ? "" : ` ${CHARGE_TEXT[charge]}`;
    return "";
  };
  const counted = /^\d{1,4}$/.test(query.n || "") ? Number(query.n) : null;
  const ok: Record<string, string> = {
    ...OK,
    ...Object.fromEntries(
      (Object.keys(STOP_RESULT_TEXT) as StopResult[])
        .filter((result) => result !== "not-stopped")
        .map((result) => [`stop-${result}`, `${STOP_RESULT_TEXT[result]}${chargeFor(result)}`]),
    ),
    "stop-address": `The stop order covered ${counted === null ? "the runs" : runs(counted)} on this address. What happened to each one is listed under "Action taken" below.`,
    "hold-released": `The hold is lifted.${counted === null ? "" : counted === 0 ? " No run went back in line." : ` ${runs(counted)} went back in line.`}`,
    "hold-rejected": `The hold is rejected.${
      counted === null ? "" : counted === 0 ? " No run was stopped." : ` ${runs(counted)} under it ${counted === 1 ? "was" : "were"} stopped at no charge to the customer.`
    }`,
  };
  const flashStep = query.step && STEPS.includes(query.step) ? query.step : null;
  const flashAt = (step: string) => (flashStep === step ? <FlashFromParams params={query} ok={ok} error={ERROR} inStep /> : null);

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
    ...(liveRun && runOpen ? [{ value: "run", label: `This run only (${liveRun.host})` }] : []),
    ...(ticket.userId ? [{ value: "customer", label: `Every run of ${liveRun?.user.email || snapshot?.account.email || "this customer"}` }] : []),
    ...(targetHost ? [{ value: "host", label: `Every run against ${targetHost}, from any customer` }] : []),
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

  return (
    <div>
      <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900 print:hidden" href="/admin/abuse">
        <Icon name="arrow_back" size={15} />
        Abuse desk
      </Link>
      <div className="mt-3">
        <PageHeader
          eyebrow="Abuse ticket"
          title={ticket.reference}
          lead={
            <>
              {NATURE_LABELS[ticket.nature as AbuseNature] || humanize(ticket.nature)} reported by {ticket.sender}, received {utc(ticket.receivedAt)}.
            </>
          }
        >
          <Link href={`/admin/abuse/${ticket.id}/record`} className={`${BTN_SECONDARY} px-3 py-2 text-sm`}>
            <Icon name="description" size={16} />
            Printable record
          </Link>
          <a href={`/admin/abuse/${ticket.id}/export`} className={`${BTN_SECONDARY} px-3 py-2 text-sm`}>
            <Icon name="download" size={16} />
            JSON
          </a>
        </PageHeader>
      </div>

      {flashStep ? null : <FlashFromParams params={query} ok={ok} error={ERROR} />}

      <section className={`mt-6 ${CARD} p-5`} data-deadline-tone={deadline.tone}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className={`${LABEL} text-slate-500`}>Deadline</p>
            <p className="mt-2 flex items-center gap-2 text-2xl font-semibold tracking-tight text-slate-900">
              {closed ? (
                `Closed ${utc(ticket.resolvedAt)}`
              ) : ticket.deadlineAt ? (
                <>
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${deadline.tone === "overdue" ? "bg-red-500" : deadline.tone === "urgent" ? "bg-amber-500" : "bg-emerald-500"}`} aria-hidden="true" />
                  <DeadlineClock deadline={ticket.deadlineAt.toISOString()} initialNow={now.toISOString()} />
                </>
              ) : (
                "No deadline stated"
              )}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {closed
                ? `Resolution: ${RESOLUTION_LABELS[ticket.resolution as AbuseResolution] || ticket.resolution || "not recorded"}. Closed by ${ticket.closedBy || "unknown"}.${keepUntil ? ` Keep until ${utcDate(keepUntil)}.` : ""}`
                : ticket.deadlineAt
                  ? `The notice must be answered by ${utc(ticket.deadlineAt)}.`
                  : "Treat it as urgent and ask the sender for the exact deadline."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <StatusChip tone={ticket.firstResponseAt ? "good" : closed ? "neutral" : "wait"}>
              {ticket.firstResponseAt ? `Acknowledged ${utc(ticket.firstResponseAt)}` : "Not acknowledged yet"}
            </StatusChip>
            <StatusChip tone={ticket.runId ? "good" : "wait"}>{ticket.runId ? "Run linked" : "Run not found yet"}</StatusChip>
            {snapshot ? <StatusChip tone={snapshot.complete ? "good" : "bad"}>{snapshot.complete ? "Record complete" : "Record has gaps"}</StatusChip> : null}
            {ticket.runStoppedAt ? (
              <StatusChip tone="neutral">
                {runOpen ? "Stop ordered" : "Run stopped"} {utc(ticket.runStoppedAt)}
              </StatusChip>
            ) : null}
            {openHolds.length > 0 ? <StatusChip tone="wait">{openHolds.length === 1 ? "1 open hold" : `${openHolds.length} open holds`}</StatusChip> : null}
          </div>
        </div>
        {!closed ? (
          <p className="mt-4 border-t border-slate-100 pt-3 text-xs leading-5 text-slate-500">
            Our own targets: acknowledge within 1 hour of receipt
            {ticket.firstResponseAt ? "" : ` (${duration(now.getTime() - ticket.receivedAt.getTime())} have passed)`}, stop the run within 1 hour of confirmation, answer with the evidence within 4 hours.
          </p>
        ) : null}
      </section>

      <Step id="notice" number="01" title="The notice" note="What the sender told us. Correct a fact when the notice turns out to say something else.">
        <dl className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          <Fact label="Sender">{ticket.sender}</Fact>
          <Fact label="Channel">{CHANNEL_LABELS[ticket.channel as AbuseChannel] || humanize(ticket.channel)}</Fact>
          <Fact label="Their notice id">{ticket.providerNoticeId || "none"}</Fact>
          <Fact label="Source IP">
            <span className="font-mono">{ticket.sourceIp || "not stated"}</span>
          </Fact>
          <Fact label="Target">{ticket.target || "not stated"}</Fact>
          <Fact label="Time of the traffic">{utc(ticket.occurredAt, "not stated")}</Fact>
          <Fact label="Received">{utc(ticket.receivedAt)}</Fact>
          <Fact label="Logged by">{ticket.createdBy}</Fact>
          <Fact label="Evidence kept at">{ticket.evidenceRef || "nothing noted"}</Fact>
        </dl>
        {ticket.notes ? (
          <div className="mt-5">
            <p className={`${LABEL} text-slate-500`}>Notes</p>
            <p className="mt-1 whitespace-pre-line text-sm leading-6 text-slate-700">{ticket.notes}</p>
          </div>
        ) : null}
        <div className="mt-5">
          <p className={`${LABEL} text-slate-500`}>The notice, in full</p>
          {ticket.rawMessage ? (
            <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-[2px] border border-slate-200 bg-slate-50 p-4 font-mono text-xs leading-5 text-slate-800">{ticket.rawMessage}</pre>
          ) : (
            <p className="mt-1 text-sm text-slate-500">The text of the notice was not pasted in.</p>
          )}
        </div>
        {!closed ? (
          <details className="mt-5 print:hidden">
            <summary className={SUMMARY}>Correct the facts</summary>
            <form action={updateTicketAction} className="mt-3 rounded-[2px] border border-slate-200 p-4">
              <input type="hidden" name="id" value={ticket.id} />
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <label className="block">
                  <span className={FIELD_LABEL}>Their notice id</span>
                  <input name="providerNoticeId" defaultValue={ticket.providerNoticeId || ""} maxLength={190} className={`${INPUT} mt-1.5`} />
                </label>
                <label className="block">
                  <span className={FIELD_LABEL}>Deadline (UTC)</span>
                  <input name="deadlineAt" type="datetime-local" defaultValue={utcInputValue(ticket.deadlineAt)} className={`${INPUT} mt-1.5`} />
                </label>
                <label className="block">
                  <span className={FIELD_LABEL}>Time of the traffic (UTC)</span>
                  <input name="occurredAt" type="datetime-local" defaultValue={utcInputValue(ticket.occurredAt)} className={`${INPUT} mt-1.5`} />
                </label>
                <label className="block">
                  <span className={FIELD_LABEL}>Source IP</span>
                  <input name="sourceIp" defaultValue={ticket.sourceIp || ""} className={`${INPUT} mt-1.5 font-mono`} />
                </label>
                <label className="block">
                  <span className={FIELD_LABEL}>Target</span>
                  <input name="target" defaultValue={ticket.target || ""} className={`${INPUT} mt-1.5`} />
                </label>
                <label className="block">
                  <span className={FIELD_LABEL}>Run stopped at (UTC)</span>
                  <input name="runStoppedAt" type="datetime-local" defaultValue={utcInputValue(ticket.runStoppedAt)} className={`${INPUT} mt-1.5`} />
                </label>
                <label className="block sm:col-span-2 lg:col-span-3">
                  <span className={FIELD_LABEL}>Action taken</span>
                  <textarea name="actionTaken" rows={2} maxLength={5000} defaultValue={ticket.actionTaken || ""} placeholder="What was stopped or changed, and when" className={`${INPUT} mt-1.5`} />
                </label>
                <label className="block sm:col-span-2 lg:col-span-3">
                  <span className={FIELD_LABEL}>Evidence kept at</span>
                  <input name="evidenceRef" defaultValue={ticket.evidenceRef || ""} maxLength={2000} placeholder="Where the log excerpt and the request sample are stored" className={`${INPUT} mt-1.5`} />
                </label>
                <label className="block sm:col-span-2 lg:col-span-3">
                  <span className={FIELD_LABEL}>Notes</span>
                  <textarea name="notes" rows={3} maxLength={10000} defaultValue={ticket.notes || ""} className={`${INPUT} mt-1.5`} />
                </label>
              </div>
              <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                Save
              </button>
            </form>
          </details>
        ) : null}
      </Step>

      <Step
        id="find"
        number="02"
        title="Find the run"
        note="A source IP plus a time, the target host, or a run id. Only runs that were active at that time count, give or take the reporter's clock."
        flash={flashAt("find")}
      >
        {liveRun ? (
          <div className="rounded-[2px] border border-slate-200 p-4" data-linked-run={liveRun.id}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-slate-900">
                  Linked run: {liveRun.host} <span className="font-mono text-xs text-slate-500">{liveRun.id}</span>
                </p>
                <p className="mt-1 text-xs leading-5 text-slate-500">
                  {liveRun.user.email || "account without an address"}, {humanize(liveRun.tier)} tier, budget {formatEur(liveRun.customerBudgetCents)}. Started {utc(liveRun.startedAt, "not yet")}, finished{" "}
                  {utc(liveRun.finishedAt, "not yet")}. Source {liveRun.egressIp || "not recorded"}
                  {liveRun.worker ? `, worker ${liveRun.worker.name}` : ""}.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusChip tone={runTone(liveRun.status)}>{humanize(liveRun.status)}</StatusChip>
                <Link className={`${LINK} text-sm`} href={`/admin/customers/${liveRun.userId}`}>
                  Customer
                </Link>
              </div>
            </div>
            {!closed ? (
              <form action={unlinkRunAction} className="mt-3 print:hidden">
                <input type="hidden" name="id" value={ticket.id} />
                <button type="submit" className="text-xs text-slate-500 underline hover:text-slate-900">
                  This is the wrong run, unlink it
                </button>
              </form>
            ) : null}
          </div>
        ) : ticket.runId ? (
          <p className="text-sm text-slate-700">
            Run <span className="font-mono">{ticket.runId}</span> was linked and no longer exists. Its authorization record is kept below.
          </p>
        ) : null}
        {ticket.runId ? <RequestLogCard ticketId={ticket.id} runId={ticket.runId} /> : null}

        {!closed ? (
          <form method="get" className={`${liveRun || ticket.runId ? "mt-5" : ""} grid gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1fr_auto] print:hidden`}>
            <input type="hidden" name="find" value="1" />
            <label className="block">
              <span className={FIELD_LABEL}>Source IP</span>
              <input name="ip" defaultValue={searchIp || ""} placeholder="203.0.113.10" className={`${INPUT} mt-1.5 font-mono`} />
            </label>
            <label className="block">
              <span className={FIELD_LABEL}>At (UTC)</span>
              <input name="at" type="datetime-local" defaultValue={utcInputValue(searchAt)} className={`${INPUT} mt-1.5`} />
            </label>
            <label className="block">
              <span className={FIELD_LABEL}>Target host</span>
              <input name="host" defaultValue={searchHost || ""} placeholder="shop.example.com" className={`${INPUT} mt-1.5`} />
            </label>
            <label className="block">
              <span className={FIELD_LABEL}>Run id</span>
              <input name="run" defaultValue={searchRun || ""} className={`${INPUT} mt-1.5 font-mono`} />
            </label>
            <label className="block">
              <span className={FIELD_LABEL}>Clock margin</span>
              <select name="tol" defaultValue={String(tolerance)} className={`${INPUT} mt-1.5`}>
                <option value="5">5 min</option>
                <option value="15">15 min</option>
                <option value="60">1 hour</option>
                <option value="240">4 hours</option>
              </select>
            </label>
            <div className="sm:col-span-2 lg:col-span-5">
              <button type="submit" className={`${BTN_SECONDARY} px-4 py-2 text-sm`}>
                <Icon name="search" size={16} />
                Search
              </button>
            </div>
          </form>
        ) : null}

        {!closed && (!ticket.runId || query.find) ? (
          <div className="mt-5" data-candidates={candidates.length}>
            {!hasClue ? (
              <p className="text-sm text-slate-500">Enter a source IP, a target host or a run id to search.</p>
            ) : candidates.length === 0 ? (
              <div className="rounded-[2px] border border-slate-200 p-4 text-sm leading-6 text-slate-700">
                <p className="font-medium text-slate-900">No run of ours matches.</p>
                <p className="mt-1">
                  {searchAt ? `No run was active within ${tolerance} minutes of ${utc(searchAt)} with these details.` : "No run matches these details."} Widen the clock margin, check the time zone of
                  the notice, or search on the target alone.
                </p>
                {traffic ? (
                  <p className="mt-1">
                    The gateway counted {traffic.requests.toLocaleString("en-GB")} request{traffic.requests === 1 ? "" : "s"} from {searchIp} in that window ({traffic.samples} sample
                    {traffic.samples === 1 ? "" : "s"}).
                  </p>
                ) : searchIp ? (
                  <p className="mt-1">The gateway has no traffic samples for {searchIp} at all. If the address is not in one of our ranges, this was not our traffic.</p>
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
                          {candidate.run.user.email || "account without an address"}, {humanize(candidate.run.tier)} tier. Started {utc(candidate.run.startedAt, "not yet")}, finished{" "}
                          {utc(candidate.run.finishedAt, "not yet")}. Source {candidate.run.egressIp || "not recorded"}.
                        </p>
                        <ul className="mt-2 space-y-1 text-xs leading-5 text-slate-700">
                          {candidate.reasons.map((reason) => (
                            <li key={reason} className="flex gap-2">
                              <Icon name="check" size={14} className="mt-0.5 shrink-0 text-blue-700" />
                              {reason}
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusChip tone={runTone(candidate.run.status)}>{humanize(candidate.run.status)}</StatusChip>
                        {candidate.run.id === ticket.runId ? (
                          <StatusChip tone="good">Linked</StatusChip>
                        ) : (
                          <form action={linkRunAction}>
                            <input type="hidden" name="id" value={ticket.id} />
                            <input type="hidden" name="runId" value={candidate.run.id} />
                            <button type="submit" className={`${BTN_PRIMARY} px-3 py-2 text-sm`}>
                              Link this run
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

      <Step
        id="record"
        number="03"
        title="Authorization record"
        note="Frozen when the run was linked: the customer's authorization for this run and the ownership proof behind it. It does not change when the domain is verified again."
        flash={flashAt("record")}
      >
        {!snapshot ? (
          <p className="text-sm leading-6 text-slate-700">
            {ticket.runId
              ? "A run is linked, but no record was frozen for it. Unlink the run and link it again to freeze the record. Until then, do not tell the sender that the traffic was authorized."
              : "No run is linked, so there is no record. Without a record, do not tell the sender that the traffic was authorized. If the run cannot be found, the traffic may not be ours."}
          </p>
        ) : (
          <div data-record-complete={snapshot.complete ? "true" : "false"}>
            {snapshot.gaps.length > 0 ? (
              <div className="mb-5 rounded-[2px] border border-slate-200 p-4">
                <p className="flex items-center gap-2 text-sm font-medium text-slate-900">
                  <span className="h-2 w-2 rounded-full bg-red-500" aria-hidden="true" />
                  The record does not cover this run completely
                </p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-6 text-slate-700">
                  {snapshot.gaps.map((gap) => (
                    <li key={gap}>{gap}</li>
                  ))}
                </ul>
                <p className="mt-2 text-xs leading-5 text-slate-500">Treat this as a real incident until proven otherwise: stop the run, escalate to legal, and do not claim authorization.</p>
              </div>
            ) : null}
            <dl className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              <Fact label="Account">{snapshot.account.email || "not recorded"}</Fact>
              <Fact label="Target of the run">{snapshot.run.host}</Fact>
              <Fact label="Scope">
                {humanize(snapshot.run.tier)} tier, {snapshot.run.mode.toLowerCase()} mode, cap {formatEur(snapshot.run.customerBudgetCents)}
              </Fact>
              <Fact label="Ownership proven by">{snapshot.ownership ? methodLabel(snapshot.ownership.method) : "nothing on file"}</Fact>
              <Fact label="Proof recorded">{snapshot.ownership ? utc(new Date(snapshot.ownership.verifiedAt)) : "not on file"}</Fact>
              <Fact label="Proof valid until">
                {snapshot.ownership ? `${utc(new Date(snapshot.ownership.validUntil))}${snapshot.ownership.revokedAt ? ", revoked" : ""}` : "not on file"}
              </Fact>
              <Fact label="Customer authorized the run">{snapshot.authorization ? utc(new Date(snapshot.authorization.acceptedAt)) : "nothing on file"}</Fact>
              <Fact label="Consent to tests that change data">{snapshot.authorization ? (snapshot.authorization.aggressive ? "Yes, explicit" : "No") : "not on file"}</Fact>
              <Fact label="Scan window">
                {utc(snapshot.run.startedAt ? new Date(snapshot.run.startedAt) : null, "not started")} to {utc(snapshot.run.finishedAt ? new Date(snapshot.run.finishedAt) : null, "not finished")}
              </Fact>
              {snapshot.run.scannerUserAgent ? (
                <Fact label="User agent of the scanner">
                  <span className="font-mono text-xs">{snapshot.run.scannerUserAgent}</span>
                </Fact>
              ) : null}
            </dl>
            {snapshot.authorization ? (
              <div className="mt-5">
                <p className={`${LABEL} text-slate-500`}>What the customer agreed to (version {snapshot.authorization.statementVersion})</p>
                <p className="mt-1 whitespace-pre-line text-sm leading-6 text-slate-700">{snapshot.authorization.statement}</p>
              </div>
            ) : null}
            {snapshot.ownership ? (
              <details className="mt-5">
                <summary className={`cursor-pointer ${LABEL} text-slate-500`}>Ownership evidence</summary>
                <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-[2px] border border-slate-200 bg-slate-50 p-4 font-mono text-xs leading-5 text-slate-800">{pretty(snapshot.ownership.evidence)}</pre>
              </details>
            ) : null}
            <p className="mt-5 text-xs leading-5 text-slate-500">
              Frozen {utc(new Date(snapshot.frozenAt))}.{" "}
              <Link className={LINK} href={`/admin/abuse/${ticket.id}/record`}>
                Open the printable record
              </Link>{" "}
              to attach it to the reply, or{" "}
              <Link className={LINK} href={`/admin/abuse/${ticket.id}/record?redact=1`}>
                the version without the customer&apos;s address
              </Link>
              .
            </p>
          </div>
        )}
      </Step>

      <Step
        id="contain"
        number="04"
        title="Contain"
        note="Stop what the notice is about. The time of the stop is written on this ticket, so it is in the reply and in the log. This ticket, the authorization record, the audit log and the traffic samples are always kept. What the scanner uploaded for a run that is stopped, or paused while it was being worked on, is removed, and the report of a finished run can be withdrawn below."
        flash={flashAt("contain")}
      >
        {contain ? null : (
          <p data-role-note className="mb-5 flex items-start gap-3 rounded-[2px] border border-slate-200 px-4 py-3 text-xs leading-5 text-slate-600 print:hidden">
            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300" aria-hidden="true" />
            <span>
              You are signed in with the {STAFF_ROLE_LABELS[admin.role]} role: you see what was done here, and you log, link, answer and close the ticket. Stopping a run,
              placing or deciding a hold, quarantining the address and withdrawing a report need the Ops role or higher.
            </span>
          </p>
        )}
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="rounded-[2px] border border-slate-200 p-4" data-contain="run" data-run-open={runOpen ? "true" : "false"}>
            <p className="text-sm font-medium text-slate-900">The run</p>
            {!liveRun ? (
              <p className="mt-1 text-sm leading-6 text-slate-700">
                {ticket.runId ? "The linked run no longer exists. There is nothing to stop." : "No run is linked yet. Find the run first, in the step above."}
              </p>
            ) : (
              <>
                <p className="mt-1 text-sm leading-6 text-slate-700">
                  {liveRun.host} <span className="font-mono text-xs text-slate-500">{liveRun.id}</span> is {humanize(liveRun.status).toLowerCase()} now
                  {liveRun.finishedAt ? `, ended ${utc(liveRun.finishedAt)}` : ""}.{" "}
                  <Link className={LINK} href={`/admin/runs/${liveRun.id}`}>
                    Run file
                  </Link>
                </p>
                {stopOrder && liveRun.stopRequestedAt ? (
                  <p className="mt-2 text-sm leading-6 text-slate-700" data-stop-order={stopOrder.kind}>
                    {runOpen ? "A stop was ordered" : "It was stopped on an order of"} {utc(liveRun.stopRequestedAt)} by {liveRun.stopActor || "the system"}: {ORDER_WORDS[stopOrder.kind]}.
                    {stopDeadline ? ` The worker has until ${utc(stopDeadline)}. Then the portal ends the run itself.` : ""}
                    {runOpen && stopOrder.kind === "kill" ? (stopOrder.waiveCharge ? " The customer is not charged." : " The customer pays for the work done until the stop.") : ""}
                  </p>
                ) : null}
                {!runOpen ? (
                  <p className="mt-2 text-sm leading-6 text-slate-700">The run has ended. There is nothing left to stop.</p>
                ) : !runWorking ? (
                  <p className="mt-2 text-sm leading-6 text-slate-700" data-charge="none">
                    It has not started. A stop cancels it at once and costs the customer nothing.
                  </p>
                ) : stopOrder?.kind === "kill" && (stopOrder.waiveCharge || !waive) ? null : (
                  <p className="mt-2 text-sm leading-6 text-slate-700" data-charge={waive ? "waived" : "metered"}>
                    {stopOrder
                      ? "An order from the abuse desk replaces that one and ends the run for good. The ten minutes of the first order keep running. "
                      : "A stop tells the worker to end the run. It has ten minutes, then the portal ends the run itself. "}
                    {waive
                      ? "No valid authorization is on file for this run right now, so the stop costs the customer nothing."
                      : "A valid authorization is on file, so the customer pays for the work done until the stop and the rest of the hold on the balance is released."}
                  </p>
                )}
                {contain && !closed && runOpen && !(runWorking && stopOrder?.kind === "kill" && (stopOrder.waiveCharge || !waive)) ? (
                  <details className="mt-3 print:hidden">
                    <summary className={SUMMARY}>Stop this run</summary>
                    <form action={stopRunAction} className="mt-3 rounded-[2px] border border-slate-200 p-4">
                      <input type="hidden" name="id" value={ticket.id} />
                      <ConfirmFields
                        reasonHint="The owner of the target says the test was not ordered"
                        confirmLabel={`Stop the run against ${liveRun.host}. A stopped run does not start again.`}
                      />
                      <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                        Stop this run
                      </button>
                    </form>
                  </details>
                ) : null}
                {!runOpen ? (
                  <div className="mt-4 break-words border-t border-slate-100 pt-3" data-report-state={reportStored ? "stored" : liveRun.bundle ? "held-back" : withdrawal ? "withdrawn" : "none"}>
                    <p className={`${LABEL} text-slate-500`}>Its report</p>
                    {reportStored && liveRun.bundle ? (
                      <>
                        <p className="mt-1 text-sm leading-6 text-slate-700">
                          The sealed report of this run is stored since {utc(liveRun.bundle.createdAt)}, and the customer can open it. When the authorization behind the run
                          proves invalid, withdraw it: its delivery codes, the sealed file and its record are deleted for good, and the customer is told why.
                        </p>
                        {!closed && can("report.withdraw") ? (
                          <details className="mt-3 print:hidden">
                            <summary className={SUMMARY}>Withdraw the report</summary>
                            <form action={withdrawReportAction} className="mt-3 rounded-[2px] border border-slate-200 p-4">
                              <input type="hidden" name="id" value={ticket.id} />
                              <ConfirmFields
                                reasonLabel="Why is the report withdrawn? The customer reads this."
                                reasonHint="The owner of the site did not authorize this assessment"
                                reasonMaxLength={500}
                                confirmLabel={`Withdraw the report of the run against ${liveRun.host}. The customer can no longer open it, and this cannot be undone.`}
                              />
                              <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                                Withdraw the report
                              </button>
                            </form>
                          </details>
                        ) : null}
                      </>
                    ) : liveRun.bundle ? (
                      <p className="mt-1 text-sm leading-6 text-slate-700">
                        This run did not end with a report, so the customer cannot open what the scanner uploaded for it. The runs job removes that file, so there is nothing to
                        withdraw.
                      </p>
                    ) : withdrawal ? (
                      <p className="mt-1 text-sm leading-6 text-slate-700">
                        The report of this run was withdrawn {utc(withdrawal.createdAt)} by {withdrawal.actor}. Its delivery codes, the sealed file and its record are deleted.
                      </p>
                    ) : (
                      <p className="mt-1 text-sm leading-6 text-slate-700">No report of this run is stored, so there is nothing to withdraw.</p>
                    )}
                    {liveRun.chargedCents > 0 ? (
                      <p className="mt-2 text-xs leading-5 text-slate-500" data-refund-hint="true">
                        This run was charged {formatEur(liveRun.chargedCents)}: when that was under an invalid authorization, refund it with a refund or a correction on{" "}
                        <Link className={LINK} href={hrefWith("/admin/payments", { q: liveRun.user.email })}>
                          the payments of {liveRun.user.email || "this customer"}
                        </Link>
                        .
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
          </div>
          <div className="rounded-[2px] border border-slate-200 p-4" data-contain="address">
            <p className="text-sm font-medium text-slate-900">The source address</p>
            {!ticket.sourceIp ? (
              <p className="mt-1 text-sm leading-6 text-slate-700">The ticket has no source IP.</p>
            ) : ipQuarantined ? (
              <p className="mt-1 text-sm leading-6 text-slate-700" data-ip-quarantined="true">
                <span className="font-mono">{ticket.sourceIp}</span> is quarantined since {utc(ipState?.updatedAt)}: no new run starts from it.{" "}
                <Link className={LINK} href="/admin/egress#addresses">
                  Manage on the egress page
                </Link>
                .
              </p>
            ) : closed ? (
              <p className="mt-1 text-sm leading-6 text-slate-700">
                <span className="font-mono">{ticket.sourceIp}</span> is in service.
              </p>
            ) : (
              <>
                <p className="mt-1 text-sm leading-6 text-slate-700">
                  <span className="font-mono">{ticket.sourceIp}</span> is in service. Quarantine it when the notice is about the address itself, for example a blocklist entry: no new run
                  then starts from it.
                </p>
                {can("egress.ip.quarantine") ? (
                  <details className="mt-3 print:hidden">
                    <summary className={SUMMARY}>Quarantine this address</summary>
                    <form action={quarantineSourceIpAction} className="mt-3 rounded-[2px] border border-slate-200 p-4">
                      <input type="hidden" name="id" value={ticket.id} />
                      <ConfirmFields
                        reasonHint="Provider asks us to stop using this address until the notice is closed"
                        defaultReason={`Abuse ticket ${ticket.reference}: `}
                        confirmLabel={`Take ${ticket.sourceIp} out of service: no new run starts from it. A run that already uses it is not stopped by this.`}
                      />
                      <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                        Quarantine
                      </button>
                    </form>
                  </details>
                ) : null}
              </>
            )}
            {ticket.sourceIp ? (
              <div className="mt-4 border-t border-slate-100 pt-3" data-address-runs={addressRuns.length}>
                <p className={`${LABEL} text-slate-500`}>Open runs recorded on this address</p>
                {addressRuns.length === 0 ? (
                  <p className="mt-1 text-sm leading-6 text-slate-700">None right now.</p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {addressRuns.map((run) => (
                      <li key={run.id} className="flex flex-wrap items-center justify-between gap-2 text-sm" data-address-run={run.id}>
                        <span className="min-w-0">
                          <Link className={LINK} href={`/admin/runs/${run.id}`}>
                            {run.host}
                          </Link>{" "}
                          <span className="text-xs text-slate-500">
                            {run.user.email || "account without an address"}
                            {run.stopRequestedAt ? `, stop ordered ${utc(run.stopRequestedAt)}` : ""}
                          </span>
                        </span>
                        <StatusChip tone={runTone(run.status)}>{humanize(run.status)}</StatusChip>
                      </li>
                    ))}
                  </ul>
                )}
                {addressRuns.length > 0 && addressOrdered ? (
                  <p className="mt-2 text-xs leading-5 text-slate-500">Every run on this address has a stop order from our team.</p>
                ) : null}
                {contain && !closed && addressRuns.length > 0 && !addressOrdered ? (
                  <p className="mt-2 text-xs leading-5 text-slate-500" data-quarantine-note="true">
                    Quarantine keeps new runs off this address. It does not stop a run that is already on it: that is what the button below is for.
                  </p>
                ) : null}
                {contain && !closed && addressRuns.length > 0 && !addressOrdered ? (
                  <details className="mt-3 print:hidden">
                    <summary className={SUMMARY}>Stop every run on this address</summary>
                    <form action={stopAddressAction} className="mt-3 rounded-[2px] border border-slate-200 p-4">
                      <input type="hidden" name="id" value={ticket.id} />
                      <p className="mb-3 text-xs leading-5 text-slate-500">
                        Each run is judged on its own record. With a valid authorization on file, the customer pays for the work done until the stop. Without one, the stop costs the
                        customer nothing. A run that had not started costs nothing.
                      </p>
                      <ConfirmFields
                        reasonHint="The provider reports attack traffic from this address"
                        confirmLabel={`Stop ${runs(addressRuns.length)} on ${ticket.sourceIp}. A stopped run does not start again.`}
                      />
                      <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                        Stop every run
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
            <p className="text-sm font-medium text-slate-900">Holds</p>
            <Link className={`${LINK} text-xs print:hidden`} href="/admin/abuse/holds">
              All holds
            </Link>
          </div>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            A hold keeps runs from starting while you look into the matter. A run that is being worked on is paused and waits in line, and nothing is charged while it waits. Release lets the
            runs go on. Reject stops them for good, at no charge to the customer.
          </p>
          {openHolds.length === 0 ? (
            <p className="mt-3 text-sm leading-6 text-slate-700">No open hold covers this run, this customer or this target.</p>
          ) : (
            <ul className="mt-3 space-y-4">
              {openHolds.map((hold) => (
                <li key={hold.id} className="border-t border-slate-100 pt-3 first:border-t-0 first:pt-0" data-hold={hold.id}>
                  <p className="text-sm text-slate-900">{hold.covers}</p>
                  <p className="mt-1 text-xs leading-5 text-slate-500">
                    Reason: {hold.reason}
                    <br />
                    Placed {utc(hold.createdAt)} by {hold.createdBy || "unknown"}
                    {hold.ticketReference && hold.ticketId !== ticket.id ? `, from ticket ${hold.ticketReference}` : ""}.{" "}
                    {hold.openRuns === 0 ? "No open run is under it right now." : `${runs(hold.openRuns)} under it right now.`}
                  </p>
                  {closed || !can("hold.resolve") ? null : <HoldDecision flagId={hold.id} openRuns={hold.openRuns} ticketId={ticket.id} />}
                </li>
              ))}
            </ul>
          )}
          {!closed && can("hold.place") && holdScopes.length > 0 ? (
            <details className="mt-4 print:hidden">
              <summary className={SUMMARY}>Place a hold</summary>
              <form action={placeHoldAction} className="mt-3 max-w-xl rounded-[2px] border border-slate-200 p-4">
                <input type="hidden" name="ticketId" value={ticket.id} />
                <label className="block">
                  <span className={FIELD_LABEL}>What the hold covers</span>
                  <select name="scope" required defaultValue={holdScopes[0].value} className={`${INPUT} mt-1.5`}>
                    {holdScopes.map((scope) => (
                      <option key={scope.value} value={scope.value}>
                        {scope.label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="mt-4">
                  <ConfirmFields
                    reasonHint="The owner of the target disputes the test, waiting for their answer"
                    reasonMaxLength={190}
                    confirmLabel="Place the hold. Runs under it do not start, and a run that is being worked on is paused."
                  />
                </div>
                <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                  Place hold
                </button>
              </form>
            </details>
          ) : null}
          {!closed && can("hold.place") && holdScopes.length === 0 ? (
            <p className="mt-3 text-xs leading-5 text-slate-500">Link the run or add the target to place a hold from this ticket.</p>
          ) : null}
          {decidedHolds.length > 0 ? (
            <div className="mt-4 border-t border-slate-100 pt-3">
              <p className={`${LABEL} text-slate-500`}>Decided</p>
              <ul className="mt-2 space-y-1 text-xs leading-5 text-slate-600">
                {decidedHolds.map((hold) => (
                  <li key={hold.id} data-hold-decided={hold.status}>
                    {HOLD_STATUS[hold.status] || humanize(hold.status)} {utc(hold.clearedAt)} by {hold.clearedBy || "unknown"}: {hold.covers}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>

        {ticket.actionTaken ? (
          <div className="mt-5" data-action-taken="true">
            <p className={`${LABEL} text-slate-500`}>Action taken</p>
            <p className="mt-1 whitespace-pre-line text-sm leading-6 text-slate-700">{ticket.actionTaken}</p>
          </div>
        ) : null}
      </Step>

      <Step
        id="respond"
        number="05"
        title="Respond"
        note="The drafts are filled from this ticket. Replies go out from the abuse mailbox, not from this page. Read every line before you send it."
        flash={flashAt("respond")}
      >
        {!closed && !ticket.firstResponseAt ? (
          <form action={acknowledgeTicketAction} className="mb-5 flex flex-wrap items-center gap-3 print:hidden">
            <input type="hidden" name="id" value={ticket.id} />
            <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
              <Icon name="mark_email_read" size={16} />
              I sent the acknowledgement
            </button>
            <span className="text-xs text-slate-500">Records the time of our first response.</span>
          </form>
        ) : null}
        <div className="space-y-5">
          {(
            [
              ["acknowledgement", "Acknowledgement", drafts.acknowledgement],
              ["authorized", "Substantive response: authorized assessment", drafts.authorized],
              ["counter-notice", "Counter-notice", drafts.counterNotice],
            ] as const
          ).map(([key, title, draft]) =>
            draft ? (
              <div key={key} data-draft={key}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium text-slate-900">{title}</p>
                  <CopyButton text={`Subject: ${draft.subject}\n\n${draft.body}`} label="Copy draft" />
                </div>
                <p className="mt-2 text-xs text-slate-500">Subject: {draft.subject}</p>
                <textarea readOnly rows={Math.min(14, draft.body.split("\n").length + 3)} value={draft.body} className={`${INPUT} mt-2 font-mono text-xs leading-5`} />
              </div>
            ) : null,
          )}
          {!drafts.authorized ? (
            <p className="text-sm leading-6 text-slate-700">
              The reply that explains an authorized assessment appears here once a run is linked and its record is complete. Until then the only honest answer is the acknowledgement.
            </p>
          ) : null}
        </div>
      </Step>

      <Step
        id="close"
        number="06"
        title="Close"
        note="Close when the sender has confirmed, or when the appeal path is done. The resolution goes into the provider log."
        flash={flashAt("close")}
      >
        {closed ? (
          <div>
            <dl className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              <Fact label="Resolution">{RESOLUTION_LABELS[ticket.resolution as AbuseResolution] || ticket.resolution || "not recorded"}</Fact>
              <Fact label="Closed">{utc(ticket.resolvedAt)}</Fact>
              <Fact label="Closed by">{ticket.closedBy || "unknown"}</Fact>
              <Fact label="Sender confirmed">{ticket.providerConfirmed ? "Yes" : "No"}</Fact>
            </dl>
            <details className="mt-5 print:hidden">
              <summary className={SUMMARY}>Reopen this ticket</summary>
              <form action={reopenTicketAction} className="mt-3 max-w-xl rounded-[2px] border border-slate-200 p-4">
                <input type="hidden" name="id" value={ticket.id} />
                <label className="block">
                  <span className={FIELD_LABEL}>Why is it open again?</span>
                  <textarea name="reason" required minLength={10} maxLength={1000} rows={2} placeholder="The sender wrote back that the traffic continues" className={`${INPUT} mt-1.5`} />
                </label>
                <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
                  Reopen
                </button>
              </form>
            </details>
          </div>
        ) : (
          <form action={closeTicketAction} className="max-w-2xl print:hidden">
            <input type="hidden" name="id" value={ticket.id} />
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className={FIELD_LABEL}>Resolution</span>
                <select name="resolution" required defaultValue="" className={`${INPUT} mt-1.5`}>
                  <option value="" disabled>
                    Choose
                  </option>
                  {ABUSE_RESOLUTIONS.map((resolution) => (
                    <option key={resolution} value={resolution}>
                      {RESOLUTION_LABELS[resolution]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-start gap-2 self-end pb-2 text-sm text-slate-700">
                <input type="checkbox" name="providerConfirmed" className="mt-0.5" />
                <span>The sender confirmed that the matter is closed</span>
              </label>
            </div>
            <label className="mt-4 block">
              <span className={FIELD_LABEL}>Closing note</span>
              <textarea name="note" required minLength={10} maxLength={2000} rows={3} placeholder="What we answered, when, and what the sender replied" className={`${INPUT} mt-1.5`} />
            </label>
            <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
              <input type="checkbox" name="confirm" required className="mt-0.5" />
              <span>Close {ticket.reference}. It stays in the log for two years and can be reopened.</span>
            </label>
            <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2.5 text-sm`}>
              Close the ticket
            </button>
          </form>
        )}
      </Step>

      <Step id="timeline" number="07" title="Timeline" note="Every step on this ticket, from the audit log.">
        {timeline.length === 0 ? (
          <p className="text-sm text-slate-500">No step recorded yet.</p>
        ) : (
          <ol className="space-y-3">
            {timeline.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-baseline justify-between gap-2 text-sm" data-timeline={entry.action}>
                <span className="font-medium text-slate-900">{humanize(entry.action.replace(/^abuse\.ticket\./, "").replaceAll(".", " "))}</span>
                <span className="text-xs text-slate-500">
                  {entry.actor}, {utc(entry.createdAt)}
                </span>
              </li>
            ))}
          </ol>
        )}
        <p className="mt-4 text-xs text-slate-500">
          <Link className={LINK} href={hrefWith("/admin/audit", { target: `abuse:${ticket.reference}` })}>
            Open in the audit log
          </Link>
        </p>
      </Step>
    </div>
  );
}
