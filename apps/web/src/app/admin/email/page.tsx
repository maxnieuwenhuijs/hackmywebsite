import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { requireAdmin, staffCan } from "@/lib/authz";
import { STAFF_ROLE_LABELS } from "@/lib/staff-roles";
import { prisma } from "@/lib/db";
import { MAX_ATTEMPTS, SIGN_IN_KIND, SIGN_IN_LIMITS, backoffMinutes, effectiveExpiry } from "@/lib/email-core";
import { emailMode } from "@/lib/email-sender";
import { jobInterval, lastJobRun } from "@/lib/scheduler";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { Explainer } from "@/components/portal/explainer";
import {
  CARD,
  ConfirmFields,
  EmptyState,
  FIELD_LABEL,
  FlashFromParams,
  INPUT,
  LABEL,
  PageHeader,
  Pager,
  Stat,
  StatusChip,
  TABLE_HEAD,
  hrefWith,
  humanize,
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
const PROVIDER_REPORTS: Record<string, string> = { "email.bounce": "a bounce", "email.complaint": "a spam complaint", "email.failed": "a failed delivery" };

/** "30 seconds", "5 minutes": an interval of the job timer in words. */
function every(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 120) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.round(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/** The counts the mail job reported, as the email.flush audit row keeps them. */
function flushCounts(meta: Prisma.JsonValue | null): string {
  const value = meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>) : {};
  const sent = typeof value.sent === "number" ? value.sent : null;
  const failed = typeof value.failed === "number" ? value.failed : null;
  return sent === null || failed === null ? "" : ` (${sent} sent, ${failed} failed)`;
}

/** Filters above the table. Each one is a group of outbox states. */
const FILTERS: Array<{ key: string; label: string; states: string[] }> = [
  { key: "waiting", label: "Waiting", states: ["pending", "sending"] },
  { key: "sent", label: "Sent", states: ["sent"] },
  { key: "failed", label: "Failed", states: ["failed"] },
  { key: "returned", label: "Bounced or reported", states: ["bounced", "complained"] },
  { key: "not-sent", label: "Not sent", states: ["expired", "superseded", "suppressed"] },
];

function tone(status: string): Tone {
  if (status === "sent") return "good";
  if (status === "pending") return "wait";
  if (status === "sending") return "busy";
  if (status === "failed" || status === "bounced" || status === "complained") return "bad";
  return "neutral";
}

const OK: Record<string, string> = {
  flushed: "The mail job ran. The table shows where every mail stands now.",
  "retry-sent": "The mail was sent again and has left.",
  "retry-pending": "The mail was queued again. It did not leave on the first attempt and will be retried.",
  unsuppressed: "The address is off the suppression list and can get mail again.",
  "test-sent": "A test mail left for your own address.",
};

const ERROR: Record<string, string> = {
  "retry-missing": "That mail is no longer in the outbox.",
  "retry-state": "That mail cannot be retried: it already left, or it is not waiting or failed.",
  "retry-body": "That mail cannot be retried: its body has already been removed. Ask the customer to request it again.",
  "retry-expired": "That mail cannot be retried: what it carried has expired. Ask the customer to request a new one.",
  "retry-replaced": "That mail cannot be retried: a newer mail replaced it.",
  "retry-suppressed": "That mail cannot be retried: the address is on the suppression list.",
  "unsuppress-missing": "That address was not on the suppression list.",
  "test-pending": "The test mail did not leave on the first attempt. See the failed or waiting row for the reason.",
  "test-suppressed": "Your own address is on the suppression list, so no test mail was sent.",
  confirm: "Tick the confirmation box first.",
  reason: "Write a reason of at least 10 characters. It goes into the audit log.",
  "signin-address": "Enter one valid email address.",
};

export default async function AdminEmailPage({ searchParams }: { searchParams: Promise<Search> }) {
  const admin = await requireAdmin();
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
      where: { action: { in: Object.keys(PROVIDER_REPORTS) } },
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
  const ok: Record<string, string> = {
    ...OK,
    "signin-reset": `The sign-in limit of that address is reset: ${counted === null ? "its" : counted} sign-in mail${counted === 1 ? "" : "s"} of the last 24 hours no longer ${counted === 1 ? "counts" : "count"}. Its owner can ask for a new link now.`,
    "signin-reset-none": "No sign-in mail to that address counted toward the limit, so nothing was changed. The reset is in the audit log all the same.",
  };

  return (
    <div>
      <PageHeader
        eyebrow="Email"
        title="What we mailed, and what did not arrive."
        lead="Sign-in links, codes and notices. The content of a mail is never shown here, and it is removed from the outbox as soon as the mail has left."
      >
        <StatusChip tone={mode === "resend" ? "good" : mode === "dev-log" ? "wait" : "bad"}>
          {mode === "resend" ? "Provider: Resend" : mode === "dev-log" ? "Local log, nothing leaves this machine" : "No mail provider configured"}
        </StatusChip>
        {can("email.test") ? (
          <form action={sendTestMailAction}>
            <button type="submit" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
              <Icon name="outgoing_mail" size={16} />
              Send me a test mail
            </button>
          </form>
        ) : null}
        {can("email.flush") ? (
          <form action={flushEmailAction}>
            <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
              <Icon name="send" size={16} />
              Run the mail job now
            </button>
          </form>
        ) : null}
      </PageHeader>

      <FlashFromParams params={params} ok={ok} error={ERROR} />

      {can("email.flush") ? null : (
        <p data-role-note className={`mt-6 flex items-start gap-3 ${CARD} px-4 py-3 text-xs leading-5 text-slate-600`}>
          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300" aria-hidden="true" />
          <span>
            You are signed in with the {STAFF_ROLE_LABELS[admin.role]} role, which reads this page. Retrying mail, the mail job, the suppression list, sign-in limits and test
            mails need the Ops role or higher.
          </span>
        </p>
      )}

      <section className={`mt-6 ${CARD}`} aria-label="Mail status">
        <div className="divide-y divide-slate-100">
          <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4" data-webhook={webhookConfigured ? "configured" : "missing"}>
            <div className="min-w-0 max-w-3xl">
              <p className={`${LABEL} text-slate-500`}>Bounce and complaint reports</p>
              <div className="mt-1 text-sm leading-6 text-slate-700">
                {webhookConfigured
                  ? "The signing secret RESEND_WEBHOOK_SECRET is set, so the reports of the mail provider are accepted."
                  : "RESEND_WEBHOOK_SECRET is not set: every report of the mail provider is refused, and no address is ever blocked or flagged."}{" "}
                <span data-last-report={lastReport ? lastReport.createdAt.toISOString() : "none"}>
                  {lastReport ? `The last report arrived ${utc(lastReport.createdAt)}: ${PROVIDER_REPORTS[lastReport.action] ?? "a report"}.` : "No report has arrived yet."}
                </span>
              </div>
            </div>
            <StatusChip tone={webhookConfigured ? "good" : "bad"}>{webhookConfigured ? "Configured: yes" : "Configured: no"}</StatusChip>
          </div>
          <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4" data-mail-job={timerMs > 0 ? "timer" : "no-timer"}>
            <div className="min-w-0 max-w-3xl">
              <p className={`${LABEL} text-slate-500`}>Mail job</p>
              <div className="mt-1 text-sm leading-6 text-slate-700">
                <span className="block" data-job-timer-run={lastJob ? lastJob.at : "none"}>
                  {lastJob
                    ? `Last run by ${lastJob.source === "timer" ? "the timer" : "an outside timer"}: ${utc(new Date(lastJob.at))}, ${lastJob.ok ? "it worked" : "it failed (see the server log)"}.`
                    : "Last run by the timer: none recorded yet."}
                </span>
                <span className="block" data-job-manual-run={lastFlush ? lastFlush.createdAt.toISOString() : "none"}>
                  {lastFlush ? `Last run from this page: ${utc(lastFlush.createdAt)} by ${lastFlush.actor}${flushCounts(lastFlush.meta)}.` : "Last run from this page: never."}
                </span>
                <span className="mt-1 block text-xs leading-5 text-slate-500">
                  {timerMs > 0
                    ? `The timer is set to run it every ${every(timerMs)} on each app instance.`
                    : "The timer is switched off on this server: mail that did not leave is retried, and old mail cleaned up, only when the job is run from this page or by an outside timer."}
                </span>
              </div>
            </div>
            <StatusChip tone={timerMs > 0 ? "good" : "wait"}>{timerMs > 0 ? "Timer on" : "Timer off"}</StatusChip>
          </div>
        </div>
      </section>

      <Explainer
        title="How mail leaves"
        open={false}
        items={[
          { icon: "bolt", title: "Sent at once", text: "A mail is tried the moment it is queued. The sign-in link is tried once and never stored." },
          {
            icon: "schedule",
            title: "Retried, then stopped",
            text: `A mail that did not leave is tried again after ${waits.slice(0, -1).join(", ")} and ${waits[waits.length - 1]} minutes: ${MAX_ATTEMPTS} attempts in all. A code that has expired is never sent late.`,
          },
          { icon: "block", title: "Bounces and complaints", text: "An address that bounced or reported our mail gets no further mail until it is removed from the list below." },
        ]}
        note="Retry sends the same mail as a new attempt. It is refused when the mail already left, when its code has expired or when a newer mail replaced it. Times are UTC."
      />

      <section className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Waiting" value={count(["pending", "sending"])} note="queued or being retried" href={hrefWith("/admin/email", { status: "waiting" })} icon="schedule" />
        <Stat label="Sent" value={count(["sent"])} note={mode === "dev-log" ? "written to the local log" : "accepted by the provider"} href={hrefWith("/admin/email", { status: "sent" })} icon="mark_email_read" />
        <Stat label="Failed" value={count(["failed"])} note="did not leave, needs a look" href={hrefWith("/admin/email", { status: "failed" })} icon="error" />
        <Stat label="Bounced or reported" value={count(["bounced", "complained"])} note="left, but was refused" href={hrefWith("/admin/email", { status: "returned" })} icon="undo" />
      </section>

      <form method="get" role="search" aria-label="Search by recipient" className="mt-6 flex flex-wrap items-end gap-3">
        {filter ? <input type="hidden" name="status" value={filter.key} /> : null}
        <label className="block min-w-0 flex-1 sm:max-w-md">
          <span className={FIELD_LABEL}>Recipient</span>
          <input name="q" type="search" defaultValue={q} maxLength={190} placeholder="Part of an address" className={`${INPUT} mt-1.5`} />
        </label>
        <button type="submit" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
          <Icon name="search" size={16} />
          Search
        </button>
        {q ? (
          <Link href={hrefWith("/admin/email", { status: filter?.key })} className="pb-2.5 text-sm text-slate-500 underline hover:text-slate-900">
            Clear the search
          </Link>
        ) : null}
        <p className="w-full text-xs text-slate-500">Searches the mail list and the suppression list below.</p>
      </form>

      <nav className="mt-4 flex flex-wrap gap-2 text-sm" aria-label="Filter by state">
        <Link href={hrefWith("/admin/email", { q })} className={`${BTN_SECONDARY} px-3 py-2 ${filter ? "" : "border-slate-500 text-slate-900"}`}>
          All
        </Link>
        {FILTERS.map((entry) => (
          <Link
            key={entry.key}
            href={hrefWith("/admin/email", { status: entry.key, q })}
            className={`${BTN_SECONDARY} px-3 py-2 ${filter?.key === entry.key ? "border-slate-500 text-slate-900" : ""}`}
          >
            {entry.label}
          </Link>
        ))}
      </nav>

      <div className={`mt-4 overflow-hidden ${CARD}`} data-mail-search={q || undefined}>
        {messages.length === 0 ? (
          <EmptyState
            icon="mail"
            title={q ? "No mail to a matching address" : filter ? "No mail in this state" : "The outbox is empty"}
            text={q ? "Check the address, or clear the search." : filter ? "Choose another filter." : "The first sign-in link or code that is sent shows up here."}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-4 py-3">To</th>
                  <th className="px-4 py-3">Mail</th>
                  <th className="px-4 py-3">State</th>
                  <th className="px-4 py-3">Details</th>
                  <th className="px-4 py-3">Action</th>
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
                        <p className="mt-1 whitespace-nowrap text-xs text-slate-500">{`Queued ${utc(message.createdAt)}`}</p>
                      </td>
                      <td className="px-4 py-3">
                        <p className="text-xs text-slate-900">{message.subject}</p>
                        <p className={`mt-1 ${LABEL} text-slate-400`}>{message.kind}</p>
                      </td>
                      <td className="px-4 py-3">
                        <StatusChip tone={tone(message.status)}>{humanize(message.status)}</StatusChip>
                        <p className="mt-1.5 whitespace-nowrap text-xs text-slate-500">
                          {message.kind === SIGN_IN_KIND ? "Tried once, never retried" : `${message.attempts} of ${MAX_ATTEMPTS} attempts`}
                        </p>
                      </td>
                      <td className="max-w-[300px] px-4 py-3 text-xs leading-5 text-slate-600">
                        {message.error ? <p className="break-words text-slate-700">{message.error}</p> : null}
                        {message.status === "pending" && message.nextAttemptAt ? <p>{`Next attempt ${utc(message.nextAttemptAt)}`}</p> : null}
                        {message.sentAt ? <p>{`Left ${utc(message.sentAt)}`}</p> : null}
                        {message.providerId ? <p className="break-all font-mono text-[11px] text-slate-500">{message.providerId}</p> : null}
                        {expiry && (message.status === "pending" || message.status === "failed") ? <p>{`${expired ? "Its content expired" : "Content expires"} ${utc(expiry)}`}</p> : null}
                      </td>
                      <td className="px-4 py-3">
                        {canRetry && can("email.retry") ? (
                          <form action={retryEmailAction}>
                            <input type="hidden" name="id" value={message.id} />
                            <button type="submit" className={`${BTN_SECONDARY} px-3 py-1.5 text-xs`}>
                              Retry
                            </button>
                          </form>
                        ) : retryState ? (
                          <span className="text-xs text-slate-500">
                            {message.kind === SIGN_IN_KIND ? "The customer asks for a new link" : expired ? "Expired, must be requested again" : "Body removed, must be requested again"}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400">None</span>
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
      <Pager page={page} pageSize={PAGE_SIZE} total={total} noun="mails" hrefFor={(target) => hrefWith("/admin/email", { status: filter?.key, q, page: target })} />

      <section className="mt-10">
        <p className={`${LABEL} text-blue-700`}>Suppression list</p>
        <h2 className="mt-2 text-xl font-semibold tracking-tight text-slate-900">Addresses we do not mail.</h2>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
          A hard bounce or a spam complaint puts the recipient here. Remove an address only after its owner confirmed that the mailbox works and that our mail is wanted.
        </p>
        {q || suppressionTotal > suppressions.length ? (
          <p className="mt-2 text-xs text-slate-500" data-suppression-count={suppressionTotal}>
            {q
              ? `${suppressionTotal} address${suppressionTotal === 1 ? "" : "es"} on the list ${suppressionTotal === 1 ? "matches" : "match"} "${q}".`
              : `${suppressionTotal} addresses on the list.`}
            {suppressionTotal > suppressions.length ? ` The ${suppressions.length} newest are shown: search to find another.` : ""}
          </p>
        ) : null}
        <div className={`mt-4 overflow-hidden ${CARD}`}>
          {suppressions.length === 0 ? (
            q ? (
              <EmptyState icon="search" title="No suppressed address matches" text="We still mail every address that matches this search." />
            ) : (
              <EmptyState icon="verified" title="No suppressed addresses" text="Nothing bounced and nobody reported our mail." />
            )
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className={TABLE_HEAD}>
                  <tr>
                    <th className="px-4 py-3">Address</th>
                    <th className="px-4 py-3">Reason</th>
                    <th className="px-4 py-3">Since</th>
                    <th className="px-4 py-3">Source</th>
                    <th className="px-4 py-3">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {suppressions.map((entry) => (
                    <tr key={entry.id}>
                      <td className="px-4 py-3 text-xs text-slate-700">{entry.email}</td>
                      <td className="px-4 py-3">
                        <StatusChip tone={entry.reason === "complaint" ? "bad" : "wait"}>{humanize(entry.reason)}</StatusChip>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">{utc(entry.createdAt)}</td>
                      <td className="px-4 py-3 text-xs text-slate-500">{entry.source || "manual"}</td>
                      <td className="px-4 py-3">
                        {can("email.suppression.remove") ? (
                          <form action={removeSuppressionAction}>
                            <input type="hidden" name="email" value={entry.email} />
                            <button type="submit" className={`${BTN_SECONDARY} px-3 py-1.5 text-xs`}>
                              Remove
                            </button>
                          </form>
                        ) : (
                          <span className="text-xs text-slate-400">Ops role</span>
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
        <p className={`${LABEL} text-blue-700`}>Sign-in links</p>
        <h2 className="mt-2 text-xl font-semibold tracking-tight text-slate-900">Reset the sign-in limit for an address.</h2>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
          One address gets at most {perAddress.limit} sign-in mails per {Math.round(perAddress.windowMs / 60_000)} minutes and {daily.limit} per day. Above that the sign-in form
          still says that the link was sent, but nothing leaves, so when somebody else used up that budget the owner gets no link. A reset makes the sign-in mails of the last 24
          hours stop counting for one address, and its owner can ask for a new link at once. Links that were sent keep working until they expire. The limit per network address
          does not change.
        </p>
        {can("email.sign_in_limit.reset") ? (
          <form action={resetSignInLimitAction} className={`mt-4 max-w-xl ${CARD} p-5`}>
            <label className="block">
              <span className={FIELD_LABEL}>Address</span>
              <input name="email" type="email" required maxLength={190} autoComplete="off" placeholder="owner@example.com" className={`${INPUT} mt-1.5`} />
            </label>
            <div className="mt-4">
              <ConfirmFields
                reasonHint="The owner wrote to support: somebody keeps asking for links to this address"
                confirmLabel="Reset the sign-in limit of this address. Its owner can ask for a new link at once."
              />
            </div>
            <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2.5 text-sm`}>
              Reset the limit
            </button>
          </form>
        ) : (
          <p className="mt-4 text-xs leading-5 text-slate-500">A reset needs the Ops role or higher.</p>
        )}
      </section>
    </div>
  );
}
