import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { requireAdmin, staffCan } from "@/lib/authz";
import { STAFF_ROLE_LABELS } from "@/lib/staff-roles";
import { prisma } from "@/lib/db";
import { MAX_ATTEMPTS, SIGN_IN_KIND, SIGN_IN_LIMITS, backoffMinutes, effectiveExpiry } from "@/lib/email-core";
import { emailMode } from "@/lib/email-sender";
import { jobInterval, lastJobRun } from "@/lib/scheduler";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { Icon } from "@/components/icon";
import { Explainer } from "@/components/portal/explainer";
import { codeLabel, codeMessages } from "@/components/admin/i18n";
import {
  CARD,
  ConfirmFields,
  EmptyState,
  FIELD_LABEL,
  FlashFromParams,
  HelpLine,
  INPUT,
  LABEL,
  LEAD,
  MoreInfo,
  PageHeader,
  Pager,
  Stat,
  StatusChip,
  TABLE_HEAD,
  hrefWith,
  pageFrom,
  utc,
  type Tone,
} from "@/components/admin/ui";
import { flushEmailAction, removeSuppressionAction, resetSignInLimitAction, retryEmailAction, sendTestMailAction } from "./actions";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const SUPPRESSIONS_SHOWN = 100;

type Search = { status?: string; page?: string; ok?: string; error?: string; q?: string; n?: string };

/** What the provider's webhook writes when it reports on a mail (src/app/api/webhooks/resend/route.ts). */
const PROVIDER_REPORT_ACTIONS = ["email.bounce", "email.complaint", "email.failed"];

/** The last report of the provider in words: "a bounce". */
function reportText(action: string, t: Translate): string {
  if (action === "email.bounce") return t("health.reportBounce");
  if (action === "email.complaint") return t("health.reportComplaint");
  if (action === "email.failed") return t("health.reportFailed");
  return t("health.reportOther");
}

/** "30 seconds", "5 minutes": an interval of the job timer in words. */
function every(ms: number, t: Translate): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 120) return t("job.seconds", { count: seconds });
  return t("job.minutes", { count: Math.round(seconds / 60) });
}

/** The counts the mail job reported, as the email.flush audit row keeps them. */
function flushCounts(meta: Prisma.JsonValue | null): { sent: number; failed: number } | null {
  const value = meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>) : {};
  const sent = typeof value.sent === "number" ? value.sent : null;
  const failed = typeof value.failed === "number" ? value.failed : null;
  return sent === null || failed === null ? null : { sent, failed };
}

/** Filters above the table. Each one is a group of outbox states; its words are in admin.email.filters. */
const FILTERS: Array<{ key: string; states: string[] }> = [
  { key: "waiting", states: ["pending", "sending"] },
  { key: "sent", states: ["sent"] },
  { key: "failed", states: ["failed"] },
  { key: "returned", states: ["bounced", "complained"] },
  { key: "not-sent", states: ["expired", "superseded", "suppressed"] },
];

function tone(status: string): Tone {
  if (status === "sent") return "good";
  if (status === "pending") return "wait";
  if (status === "sending") return "busy";
  if (status === "failed" || status === "bounced" || status === "complained") return "bad";
  return "neutral";
}

// The messages of ?ok= and ?error= (admin.email.ok / .error). "signin-reset" is added below: it
// names how many sign-in mails stopped counting (?n=).
const OK_CODES = ["flushed", "retry-sent", "retry-pending", "unsuppressed", "test-sent", "signin-reset-none"] as const;

const ERROR_CODES = [
  "retry-missing",
  "retry-state",
  "retry-body",
  "retry-expired",
  "retry-replaced",
  "retry-suppressed",
  "unsuppress-missing",
  "test-pending",
  "test-suppressed",
  "confirm",
  "reason",
  "signin-address",
] as const;

export default async function AdminEmailPage({ searchParams }: { searchParams: Promise<Search> }) {
  const admin = await requireAdmin();
  const t = await getT("admin.email");
  const tc = await getT("admin.common");
  // Every role reads the mail console; its buttons need the Ops role (S3d).
  const can = staffCan(admin.role);
  const params = await searchParams;
  const filter = FILTERS.find((entry) => entry.key === params.status) ?? null;
  const page = pageFrom(params.page);
  // Q&A L16: search on the recipient, in the mail list and in the suppression list.
  const q = (params.q || "").trim().toLowerCase().slice(0, 190);
  const where: Prisma.EmailOutboxWhereInput = {
    ...(filter ? { status: { in: filter.states } } : {}),
    ...(q ? { toAddress: { contains: q } } : {}),
  };
  const suppressionWhere: Prisma.EmailSuppressionWhereInput = q ? { email: { contains: q } } : {};

  const [grouped, total, messages, suppressions, suppressionTotal, lastReport, lastFlush, lastJob] = await Promise.all([
    prisma.emailOutbox.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.emailOutbox.count({ where }),
    // Never the body: it may hold a code while a mail is still waiting.
    prisma.emailOutbox.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true,
        kind: true,
        toAddress: true,
        subject: true,
        status: true,
        attempts: true,
        providerId: true,
        error: true,
        createdAt: true,
        sentAt: true,
        nextAttemptAt: true,
        expiresAt: true,
      },
    }),
    prisma.emailSuppression.findMany({ where: suppressionWhere, orderBy: { createdAt: "desc" }, take: SUPPRESSIONS_SHOWN }),
    prisma.emailSuppression.count({ where: suppressionWhere }),
    // Q&A L18: the last report the provider's webhook delivered, whatever it was about.
    prisma.auditLog.findFirst({
      where: { action: { in: PROVIDER_REPORT_ACTIONS } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { action: true, createdAt: true },
    }),
    // Q&A L19: the last run of the mail job from this page (email.flush rows).
    prisma.auditLog.findFirst({
      where: { action: "email.flush" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { actor: true, createdAt: true, meta: true },
    }),
    // The last run by the timer or by an outside cron (src/lib/scheduler.ts records it).
    lastJobRun("email"),
  ]);
  // Which of the rows on this page still have a body to send again.
  const withBody = new Set(
    (
      await prisma.emailOutbox.findMany({
        where: { id: { in: messages.map((message) => message.id) }, status: { in: ["failed", "pending"] }, NOT: { html: "" } },
        select: { id: true },
      })
    ).map((row) => row.id),
  );

  const count = (states: string[]) => grouped.filter((group) => states.includes(group.status)).reduce((sum, group) => sum + group._count._all, 0);
  const mode = emailMode();
  const waits = backoffMinutes();
  const now = Date.now();
  // Whether the provider's reports can be accepted at all: the webhook refuses every one without this secret. Never its value.
  const webhookConfigured = Boolean(process.env.RESEND_WEBHOOK_SECRET);
  // The same rules as startScheduler() in src/lib/scheduler.ts: all jobs off, or this job's interval 0.
  const timerMs = process.env.SCHEDULER_DISABLED === "1" ? 0 : jobInterval("email");
  const perAddress = SIGN_IN_LIMITS.perAddress;
  const daily = SIGN_IN_LIMITS.perAddressDaily;

  const counted = /^\d{1,4}$/.test(params.n || "") ? Number(params.n) : null;
  const ok = {
    ...codeMessages(t, "ok", OK_CODES),
    "signin-reset": counted === null ? t("signinResetAll") : t("ok.signin-reset", { count: counted }),
  };

  const jobAt = lastJob ? utc(new Date(lastJob.at)) : "";
  const timerRun = !lastJob
    ? t("job.timerNone")
    : lastJob.source === "timer"
      ? lastJob.ok
        ? t("job.timerOk", { at: jobAt })
        : t("job.timerFailed", { at: jobAt })
      : lastJob.ok
        ? t("job.outsideOk", { at: jobAt })
        : t("job.outsideFailed", { at: jobAt });
  const flushed = lastFlush ? flushCounts(lastFlush.meta) : null;
  const manualRun = !lastFlush
    ? t("job.manualNever")
    : flushed
      ? t("job.manualCounts", { at: utc(lastFlush.createdAt), actor: lastFlush.actor, sent: flushed.sent, failed: flushed.failed })
      : t("job.manual", { at: utc(lastFlush.createdAt), actor: lastFlush.actor });

  return (
    <div>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")}>
        <StatusChip tone={mode === "resend" ? "good" : mode === "dev-log" ? "wait" : "bad"}>
          {mode === "resend" ? t("provider.resend") : mode === "dev-log" ? t("provider.devLog") : t("provider.none")}
        </StatusChip>
        {can("email.test") ? (
          <form action={sendTestMailAction}>
            <button type="submit" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
              <Icon name="outgoing_mail" size={16} />
              {t("testMail")}
            </button>
          </form>
        ) : null}
        {can("email.flush") ? (
          <form action={flushEmailAction}>
            <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
              <Icon name="send" size={16} />
              {t("flush")}
            </button>
          </form>
        ) : null}
      </PageHeader>

      <FlashFromParams params={params} ok={ok} error={codeMessages(t, "error", ERROR_CODES)} />

      {can("email.flush") ? null : (
        <p data-role-note className={`mt-6 flex items-start gap-3 ${CARD} px-4 py-3 text-xs leading-5 text-slate-600`}>
          <Icon name="lock" size={16} className="shrink-0 text-slate-400" />
          <span>{t("roleNote", { role: STAFF_ROLE_LABELS[admin.role] })}</span>
        </p>
      )}

      {/* The main action of the page: find the mail to an address, or the mail in one state. The list follows it. */}
      <form method="get" role="search" aria-label={t("search.label")} className="mt-6 flex flex-wrap items-end gap-3">
        {filter ? <input type="hidden" name="status" value={filter.key} /> : null}
        <label className="block min-w-0 flex-1 sm:max-w-md">
          <span className={FIELD_LABEL}>{t("search.recipient")}</span>
          <input name="q" type="search" defaultValue={q} maxLength={190} placeholder={t("search.placeholder")} className={`${INPUT} mt-1.5`} />
        </label>
        <button type="submit" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
          <Icon name="search" size={16} />
          {tc("search")}
        </button>
        {q ? (
          <Link href={hrefWith("/admin/email", { status: filter?.key })} className="pb-2.5 text-sm text-slate-500 underline hover:text-slate-900">
            {t("search.clear")}
          </Link>
        ) : null}
        <HelpLine className="w-full">{t("search.help")}</HelpLine>
      </form>

      <nav className="mt-4 flex flex-wrap gap-2 text-sm" aria-label={t("stateFilter")}>
        <Link href={hrefWith("/admin/email", { q })} className={`${BTN_SECONDARY} px-3 py-2 ${filter ? "" : "border-slate-500 text-slate-900"}`}>
          {tc("all")}
        </Link>
        {FILTERS.map((entry) => (
          <Link
            key={entry.key}
            href={hrefWith("/admin/email", { status: entry.key, q })}
            className={`${BTN_SECONDARY} px-3 py-2 ${filter?.key === entry.key ? "border-slate-500 text-slate-900" : ""}`}
          >
            {codeLabel(t, "filters", entry.key)}
          </Link>
        ))}
      </nav>

      <p className={LEAD}>{t("lead")}</p>

      <div className={`mt-4 overflow-hidden ${CARD}`} data-mail-search={q || undefined}>
        {messages.length === 0 ? (
          <EmptyState
            icon="mail"
            title={q ? t("empty.searchTitle") : filter ? t("empty.filterTitle") : t("empty.noneTitle")}
            text={q ? t("empty.searchText") : filter ? t("empty.filterText") : t("empty.noneText")}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-4 py-3">{t("table.to")}</th>
                  <th className="px-4 py-3">{t("table.mail")}</th>
                  <th className="px-4 py-3">{tc("state")}</th>
                  <th className="px-4 py-3">{t("table.details")}</th>
                  <th className="px-4 py-3">{t("table.action")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 align-top">
                {messages.map((message) => {
                  const expiry = effectiveExpiry(message);
                  const expired = Boolean(expiry && expiry.getTime() <= now);
                  const retryState = message.status === "failed" || (message.status === "pending" && message.attempts > 0);
                  const canRetry = retryState && withBody.has(message.id) && !expired && message.kind !== SIGN_IN_KIND;
                  return (
                    <tr key={message.id} data-outbox-id={message.id}>
                      <td className="px-4 py-3">
                        <p className="break-all text-xs text-slate-900">{message.toAddress}</p>
                        <p className="mt-1 whitespace-nowrap text-xs text-slate-500">{t("table.queued", { at: utc(message.createdAt) })}</p>
                      </td>
                      <td className="px-4 py-3">
                        <p className="text-xs text-slate-900">{message.subject}</p>
                        <p className={`mt-1 ${LABEL} text-slate-400`}>{message.kind}</p>
                      </td>
                      <td className="px-4 py-3">
                        <StatusChip tone={tone(message.status)}>{codeLabel(t, "mailStatus", message.status)}</StatusChip>
                        <p className="mt-1.5 whitespace-nowrap text-xs text-slate-500">
                          {message.kind === SIGN_IN_KIND ? t("table.signInOnce") : t("table.attempts", { attempts: message.attempts, max: MAX_ATTEMPTS })}
                        </p>
                      </td>
                      <td className="max-w-[300px] px-4 py-3 text-xs leading-5 text-slate-600">
                        {message.error ? <p className="break-words text-slate-700">{message.error}</p> : null}
                        {message.status === "pending" && message.nextAttemptAt ? <p>{t("table.nextAttempt", { at: utc(message.nextAttemptAt) })}</p> : null}
                        {message.sentAt ? <p>{t("table.left", { at: utc(message.sentAt) })}</p> : null}
                        {message.providerId ? <p className="break-all font-mono text-[11px] text-slate-500">{message.providerId}</p> : null}
                        {expiry && (message.status === "pending" || message.status === "failed") ? (
                          <p>{expired ? t("table.contentExpired", { at: utc(expiry) }) : t("table.contentExpires", { at: utc(expiry) })}</p>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        {canRetry && can("email.retry") ? (
                          <form action={retryEmailAction}>
                            <input type="hidden" name="id" value={message.id} />
                            <button type="submit" className={`${BTN_SECONDARY} px-3 py-1.5 text-xs`}>
                              {t("table.retry")}
                            </button>
                          </form>
                        ) : retryState ? (
                          <span className="text-xs text-slate-500">
                            {message.kind === SIGN_IN_KIND ? t("table.newLink") : expired ? t("table.expired") : t("table.bodyRemoved")}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400">{t("table.none")}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <Pager page={page} pageSize={PAGE_SIZE} total={total} noun={t("pagerNoun")} hrefFor={(target) => hrefWith("/admin/email", { status: filter?.key, q, page: target })} />

      <section className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          id="Waiting"
          label={t("filters.waiting")}
          value={count(["pending", "sending"])}
          note={t("stats.waiting")}
          href={hrefWith("/admin/email", { status: "waiting" })}
          icon="schedule"
        />
        <Stat
          id="Sent"
          label={t("filters.sent")}
          value={count(["sent"])}
          note={mode === "dev-log" ? t("stats.sentLog") : t("stats.sentProvider")}
          href={hrefWith("/admin/email", { status: "sent" })}
          icon="mark_email_read"
        />
        <Stat id="Failed" label={t("filters.failed")} value={count(["failed"])} note={t("stats.failed")} href={hrefWith("/admin/email", { status: "failed" })} icon="error" />
        <Stat
          id="Bounced or reported"
          label={t("filters.returned")}
          value={count(["bounced", "complained"])}
          note={t("stats.returned")}
          href={hrefWith("/admin/email", { status: "returned" })}
          icon="undo"
        />
      </section>

      <section className={`mt-6 ${CARD}`} aria-label={t("health.label")}>
        <div className="divide-y divide-slate-100">
          <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4" data-webhook={webhookConfigured ? "configured" : "missing"}>
            <div className="min-w-0 max-w-3xl">
              <p className={`${LABEL} text-slate-500`}>{t("health.reports")}</p>
              <div className="mt-1 text-sm leading-6 text-slate-700">
                <span className="block">{webhookConfigured ? t("health.webhookSet") : t("health.webhookMissing")}</span>
                <span className="block" data-last-report={lastReport ? lastReport.createdAt.toISOString() : "none"}>
                  {lastReport ? t("health.lastReport", { at: utc(lastReport.createdAt), what: reportText(lastReport.action, t) }) : t("health.noReport")}
                </span>
              </div>
            </div>
            <StatusChip tone={webhookConfigured ? "good" : "bad"}>{webhookConfigured ? t("health.configuredYes") : t("health.configuredNo")}</StatusChip>
          </div>
          <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4" data-mail-job={timerMs > 0 ? "timer" : "no-timer"}>
            <div className="min-w-0 max-w-3xl">
              <p className={`${LABEL} text-slate-500`}>{t("job.label")}</p>
              <div className="mt-1 text-sm leading-6 text-slate-700">
                <span className="block" data-job-timer-run={lastJob ? lastJob.at : "none"}>
                  {timerRun}
                </span>
                <span className="block" data-job-manual-run={lastFlush ? lastFlush.createdAt.toISOString() : "none"}>
                  {manualRun}
                </span>
                <span className="mt-1 block text-xs leading-5 text-slate-500">
                  {timerMs > 0 ? t("job.timerEvery", { interval: every(timerMs, t) }) : t("job.timerOff")}
                </span>
              </div>
            </div>
            <StatusChip tone={timerMs > 0 ? "good" : "wait"}>{timerMs > 0 ? t("job.on") : t("job.off")}</StatusChip>
          </div>
        </div>
      </section>

      <Explainer
        title={t("explainer.title")}
        open={false}
        items={[
          { icon: "bolt", title: t("explainer.atOnceTitle"), text: t("explainer.atOnce") },
          {
            icon: "schedule",
            title: t("explainer.retriedTitle"),
            text: t("explainer.retried", { waits: waits.slice(0, -1).join(", "), last: waits[waits.length - 1], max: MAX_ATTEMPTS }),
          },
          { icon: "block", title: t("explainer.returnedTitle"), text: t("explainer.returned") },
        ]}
        note={t("explainer.note")}
      />

      <section className="mt-10">
        <p className={`${LABEL} text-blue-700`}>{t("suppression.eyebrow")}</p>
        <h2 className="mt-2 text-xl font-semibold tracking-tight text-slate-900">{t("suppression.heading")}</h2>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">{t("suppression.lead")}</p>
        <HelpLine className="mt-1">{t("suppression.removeOnly")}</HelpLine>
        {q || suppressionTotal > suppressions.length ? (
          <p className="mt-2 text-xs text-slate-500" data-suppression-count={suppressionTotal}>
            {q ? t("suppression.matches", { count: suppressionTotal, q }) : t("suppression.total", { count: suppressionTotal })}
            {suppressionTotal > suppressions.length ? ` ${t("suppression.newest", { count: suppressions.length })}` : ""}
          </p>
        ) : null}
        <div className={`mt-4 overflow-hidden ${CARD}`}>
          {suppressions.length === 0 ? (
            q ? (
              <EmptyState icon="search" title={t("suppression.emptySearchTitle")} text={t("suppression.emptySearchText")} />
            ) : (
              <EmptyState icon="verified" title={t("suppression.emptyTitle")} text={t("suppression.emptyText")} />
            )
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className={TABLE_HEAD}>
                  <tr>
                    <th className="px-4 py-3">{t("suppression.address")}</th>
                    <th className="px-4 py-3">{tc("reason")}</th>
                    <th className="px-4 py-3">{t("suppression.since")}</th>
                    <th className="px-4 py-3">{t("suppression.source")}</th>
                    <th className="px-4 py-3">{t("table.action")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {suppressions.map((entry) => (
                    <tr key={entry.id}>
                      <td className="px-4 py-3 text-xs text-slate-700">{entry.email}</td>
                      <td className="px-4 py-3">
                        <StatusChip tone={entry.reason === "complaint" ? "bad" : "wait"}>{codeLabel(t, "suppressionReason", entry.reason)}</StatusChip>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">{utc(entry.createdAt)}</td>
                      <td className="px-4 py-3 text-xs text-slate-500">{entry.source || t("suppression.manual")}</td>
                      <td className="px-4 py-3">
                        {can("email.suppression.remove") ? (
                          <form action={removeSuppressionAction}>
                            <input type="hidden" name="email" value={entry.email} />
                            <button type="submit" className={`${BTN_SECONDARY} px-3 py-1.5 text-xs`}>
                              {t("suppression.remove")}
                            </button>
                          </form>
                        ) : (
                          <span className="text-xs text-slate-400">{t("suppression.opsRole")}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <section id="sign-in-limit" className="mt-10 scroll-mt-6">
        <p className={`${LABEL} text-blue-700`}>{t("signIn.eyebrow")}</p>
        <h2 className="mt-2 text-xl font-semibold tracking-tight text-slate-900">{t("signIn.heading")}</h2>
        <HelpLine icon="speed" className="mt-2">
          {t("signIn.limits", { perAddress: perAddress.limit, minutes: Math.round(perAddress.windowMs / 60_000), daily: daily.limit })}
        </HelpLine>
        {can("email.sign_in_limit.reset") ? (
          <form action={resetSignInLimitAction} className={`mt-4 max-w-xl ${CARD} p-5`}>
            <label className="block">
              <span className={FIELD_LABEL}>{t("signIn.address")}</span>
              <input name="email" type="email" required maxLength={190} autoComplete="off" placeholder={t("signIn.placeholder")} className={`${INPUT} mt-1.5`} />
            </label>
            <div className="mt-4">
              <ConfirmFields reasonHint={t("signIn.reasonHint")} confirmLabel={t("signIn.confirm")} />
            </div>
            <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2.5 text-sm`}>
              {t("signIn.submit")}
            </button>
          </form>
        ) : (
          <HelpLine icon="lock" className="mt-4">
            {t("signIn.needsOps")}
          </HelpLine>
        )}
        <MoreInfo className="mt-4" summary={t("signIn.moreSummary")}>
          <p>{t("signIn.more.silent")}</p>
          <p>{t("signIn.more.reset")}</p>
          <p>{t("signIn.more.links")}</p>
          <p>{t("signIn.more.network")}</p>
        </MoreInfo>
      </section>
    </div>
  );
}
