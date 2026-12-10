import Link from "next/link";
import type { AuditLog, DomainVerification, OwnershipProof } from "@prisma/client";
import { StateChip, formatMoment, type ChipState } from "@/app/(portal)/domains/ui";
import { Icon } from "@/components/icon";
import { codeLabel, maybeT } from "@/components/admin/i18n";
import { HelpLine, LEAD, MoreInfo } from "@/components/admin/ui";
import { getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { requireAdmin, staffCan } from "@/lib/authz";
import { statementChecksum } from "@/lib/authorization-letter";
import { STAFF_ROLE_LABELS } from "@/lib/staff-roles";
import { prisma } from "@/lib/db";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import {
  MAILBOX_ACTIONS,
  domainState,
  formatDay,
  isRemovedDomain,
  mailboxGuards,
  mailboxState,
  mailboxTarget,
  otherHolders,
  publishInfo,
  sharedHosts,
} from "@/lib/verification";
import {
  MAILBOX_LONG_PAUSE_HOURS,
  MAILBOX_PAUSE_MINUTES,
  MAILBOX_WRONG_TRIES_PER_DAY,
  REJECTION_CHANNELS,
  REVIEW_CHANNELS,
} from "@/lib/verification-core";
import { manualEvidence, manualState, requestStatementVersion } from "@/lib/verification-manual";
import { approveRequestAction, mailboxLiftAction, mailboxSwitchAction, recheckDomainAction, rejectRequestAction, revokeDomainAction } from "./actions";

export const dynamic = "force-dynamic";

/** The ?done= codes with a message (admin.verifications.done.<code>). Any other code shows nothing. */
const DONE_CODES = ["approved", "rejected", "revoked", "rechecked", "mailbox-off", "mailbox-on", "mailbox-lifted"] as const;
/** The ?error= codes with their own message (admin.verifications.error.<code>). Any other code gets the general one. */
const ERROR_CODES = ["missing", "decided", "self", "channel", "note", "host", "private", "lookup", "not-verified", "reason"] as const;

function isOneOf(codes: readonly string[], code: string | undefined): code is string {
  return code !== undefined && codes.includes(code);
}

function idList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string").slice(0, 20) : [];
}

/** The name of a proof method in the reader's language. English is what methodLabel (lib/verification) gives. */
function methodName(te: Translate, method: string | null | undefined): string {
  return (method && maybeT(te, `verifyMethod.${method}`)) || te("verifyMethod.unknown");
}

/**
 * How staff checked a request. The record keeps the English label of the channel (REVIEW_CHANNELS,
 * REJECTION_CHANNELS): a known label is shown in the reader's language, anything else as it was stored.
 */
function channelName(te: Translate, stored: string): string {
  const code = Object.entries(REJECTION_CHANNELS).find(([, label]) => label === stored)?.[0];
  return code ? codeLabel(te, "rejectionChannel", code) : stored;
}

function chip(t: Translate, state: ChipState) {
  return <StateChip state={state} label={t(`chip.${state}`)} />;
}

const TH = "px-4 py-3";
const TD = "px-4 py-3 align-top";
const TEXTAREA = "mt-1.5 w-full rounded-[2px] border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-blue-700";
const EYEBROW = "text-xs font-semibold uppercase tracking-[0.06em] text-slate-500";
const FIELD = "mt-3 block text-xs font-medium text-slate-700";

function fileSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="w-32 shrink-0 text-slate-500">{label}</dt>
      <dd className="min-w-0 break-all text-slate-800">{children}</dd>
    </div>
  );
}

function Json({ value }: { value: unknown }) {
  return (
    <pre className="mt-3 max-h-96 overflow-auto rounded-[2px] border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] leading-5 text-slate-700">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

function Message({ tone, children }: { tone: "ok" | "error"; children: React.ReactNode }) {
  return (
    <div role={tone === "error" ? "alert" : "status"} data-flash={tone} className="mt-6 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-700">
      <Icon name={tone === "ok" ? "check_circle" : "error"} size={18} className={`mt-0.5 ${tone === "ok" ? "text-emerald-600" : "text-red-600"}`} />
      <p>{children}</p>
    </div>
  );
}

export default async function AdminVerificationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const admin = await requireAdmin();
  const t = await getT("admin.verifications");
  const tc = await getT("admin.common");
  const te = await getT("admin.enums");
  // Every role reads the proofs; decisions, re-checks, withdrawals and the mailbox switch need Ops (S3d).
  const can = staffCan(admin.role);
  const decide = can("domain.approve");
  const params = await searchParams;
  const one = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : undefined);
  const q = (one("q") || "").trim().toLowerCase().slice(0, 120);
  const now = new Date();
  const method = (value: string | null | undefined) => methodName(te, value);

  const [waiting, domains, request, detail, guards, shared] = await Promise.all([
    // Oldest first: the request that has waited longest is handled first.
    prisma.domainVerification.findMany({
      where: { method: "manual", usedAt: null },
      orderBy: { createdAt: "asc" },
      take: 200,
      include: { domain: { include: { user: { select: { email: true } } } } },
    }),
    prisma.domain.findMany({
      where: q ? { OR: [{ hostname: { contains: q } }, { user: { email: { contains: q } } }] } : undefined,
      orderBy: { updatedAt: "desc" },
      take: 50,
      include: { user: { select: { email: true } } },
    }),
    one("request")
      ? prisma.domainVerification.findFirst({
          where: { id: one("request"), method: "manual" },
          include: { domain: { include: { user: { select: { id: true, email: true } } } } },
        })
      : null,
    one("domain") ? prisma.domain.findUnique({ where: { id: one("domain") }, include: { user: { select: { email: true } } } }) : null,
    // Hosts for which no role-mailbox code is sent at the moment: paused after wrong codes, or switched off (S4).
    mailboxGuards(now),
    // Hosts that more than one account has verified (D19).
    sharedHosts(now),
  ]);

  const [proofs, attempts, trail]: [OwnershipProof[], DomainVerification[], AuditLog[]] = detail
    ? await Promise.all([
        prisma.ownershipProof.findMany({ where: { domainId: detail.id }, orderBy: { verifiedAt: "desc" }, take: 10 }),
        prisma.domainVerification.findMany({ where: { domainId: detail.id }, orderBy: { createdAt: "desc" }, take: 20 }),
        // The domain row's own trail, plus what belongs to its host in every account: wrong codes, pauses, switches.
        prisma.auditLog.findMany({
          where: { OR: [{ target: `domain:${detail.id}` }, { target: mailboxTarget(detail.hostname), action: { in: MAILBOX_ACTIONS } }] },
          orderBy: { createdAt: "desc" },
          take: 40,
        }),
      ])
    : [[], [], []];
  const [alsoHeldBy, detailMailbox] = detail ? await Promise.all([otherHolders(detail, now), mailboxState(detail.hostname, now)]) : [[], null];
  const detailRemoved = detail && isRemovedDomain(detail) ? (detail.evidence as { removedAt?: string; removedBy?: string }) : null;
  const detailEvidence = (detail?.evidence ?? null) as { cancelledRuns?: unknown; resumedRuns?: unknown } | null;
  const cancelledRuns = idList(detailEvidence?.cancelledRuns);
  const resumedRuns = idList(detailEvidence?.resumedRuns);
  const detailVerified = detail ? domainState(detail, now) === "verified" : false;

  const requestEvidence = request ? manualEvidence(request) : null;
  const requestVersion = requestStatementVersion(requestEvidence);
  // What the foot of every page of the signed document must carry: the checksum of the statement for this host, account and reference.
  const requestChecksum =
    request && requestEvidence?.accountEmail
      ? statementChecksum({ host: request.domain.hostname, accountEmail: requestEvidence.accountEmail, reference: publishInfo(request.domain).value }, requestVersion)
      : null;
  const requestState = request ? manualState(request) : null;
  const lastRecheck = trail.find((row) => row.action === "domain.recheck");
  const doneCode = one("done");
  const errorCode = one("error");
  const done = isOneOf(DONE_CODES, doneCode) ? t(`done.${doneCode}`) : null;
  const error = errorCode ? (isOneOf(ERROR_CODES, errorCode) ? t(`error.${errorCode}`) : t("failed")) : null;

  // One line on the state of mailbox codes for the host of the open record.
  const mailboxLine =
    detail && detailMailbox
      ? (detailMailbox.off
          ? [
              t(detailMailbox.off.by === "staff" ? "record.mailbox.offByStaff" : "record.mailbox.offByOwner", {
                actor: detailMailbox.off.actor,
                when: formatMoment(detailMailbox.off.since),
              }),
              detailMailbox.off.reason ? t("record.mailbox.offReason", { reason: detailMailbox.off.reason }) : "",
              t("record.mailbox.offEffect", { host: detail.hostname }),
            ]
          : detailMailbox.paused
            ? [
                t(detailMailbox.paused.long ? "record.mailbox.pausedLong" : "record.mailbox.paused", {
                  until: formatMoment(detailMailbox.paused.until),
                  number: detailMailbox.paused.number,
                  hours: MAILBOX_LONG_PAUSE_HOURS,
                }),
                t("record.mailbox.pausedEffect", { host: detail.hostname }),
                t("record.mailbox.pausedWho"),
              ]
            : [t("record.mailbox.on"), t("record.mailbox.onRule", { tries: MAILBOX_WRONG_TRIES_PER_DAY, minutes: MAILBOX_PAUSE_MINUTES, hours: MAILBOX_LONG_PAUSE_HOURS })]
        )
          .filter(Boolean)
          .join(" ")
      : "";

  // Right under the search while it shows search results, otherwise at the end of the page.
  const domainList = (
    <section aria-label={t("domains.region")} className="mt-8">
      <h2 className="text-sm font-semibold text-slate-900">{q ? t("domains.matching", { q }) : t("domains.recent")}</h2>
      <div className="mt-3 overflow-x-auto rounded-[2px] border border-slate-200 bg-white">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
            <tr>
              <th className={TH}>{t("col.domain")}</th>
              <th className={TH}>{t("col.customer")}</th>
              <th className={TH}>{t("col.method")}</th>
              <th className={TH}>{t("col.status")}</th>
              <th className={TH}>{t("col.validUntil")}</th>
              <th className={TH}>{t("col.record")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {domains.length === 0 ? (
              <tr>
                <td className={`${TD} text-sm text-slate-500`} colSpan={6}>
                  {t("domains.empty")}
                </td>
              </tr>
            ) : (
              domains.map((domain) => (
                <tr key={domain.id}>
                  <td className={`${TD} font-mono text-xs text-slate-800`}>{domain.hostname}</td>
                  <td className={`${TD} text-xs text-slate-600`}>{domain.user.email}</td>
                  <td className={`${TD} text-xs text-slate-600`}>{domain.verifiedMethod ? method(domain.verifiedMethod) : tc("none")}</td>
                  <td className={TD}>{chip(t, isRemovedDomain(domain) ? "removed" : domainState(domain, now))}</td>
                  <td className={`${TD} text-xs text-slate-500`}>{domain.expiresAt ? formatDay(domain.expiresAt) : t("domains.notVerified")}</td>
                  <td className={TD}>
                    <Link className="text-xs font-medium text-blue-700 hover:underline" href={`/admin/verifications?domain=${domain.id}`}>
                      {t("evidence")}
                    </Link>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );

  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{t("title")}</h1>

      {error ? <Message tone="error">{error}</Message> : null}
      {!error && done ? <Message tone="ok">{done}</Message> : null}
      {decide ? null : (
        <div data-role-note className="mt-6 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white px-4 py-3 text-xs leading-5 text-slate-600">
          <Icon name="lock" size={16} className="mt-0.5 shrink-0 text-slate-400" />
          <div>
            <p>{t("roleNote.reads", { role: STAFF_ROLE_LABELS[admin.role] })}</p>
            <p>{t("roleNote.needs")}</p>
          </div>
        </div>
      )}

      {/* The main action of the page: find a domain. The explanation follows it. */}
      <form method="get" action="/admin/verifications" role="search" aria-label={t("search.region")} className="mt-6 flex flex-wrap gap-2">
        <input
          name="q"
          defaultValue={q}
          placeholder={t("search.placeholder")}
          aria-label={t("search.label")}
          className="w-full rounded-[2px] border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-blue-700 sm:w-80"
        />
        <button className={`${BTN_SECONDARY} px-3 py-2 text-sm`} type="submit">
          {tc("search")}
        </button>
      </form>
      <p className={LEAD}>{t("lead")}</p>

      {q ? domainList : null}

      {request && requestEvidence ? (
        <section aria-label={t("review.region")} className="mt-6 rounded-[2px] border border-slate-200 bg-white">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div>
              <p className={EYEBROW}>{t("review.eyebrow")}</p>
              <h2 className="mt-1 break-all text-lg font-semibold text-slate-900">{request.domain.hostname}</h2>
              <p className="mt-1 text-sm text-slate-500">{t("review.requestedBy", { email: request.domain.user.email, when: formatMoment(request.createdAt) })}</p>
            </div>
            {chip(t, requestState === "open" ? "review" : requestState === "approved" ? "verified" : "rejected")}
          </div>

          {/* The decision first, the signer and the document to check right below it. Approve stays the first form. */}
          {requestState === "open" && decide ? (
            <div className="grid gap-6 border-b border-slate-200 px-5 py-4 lg:grid-cols-2">
              <form action={approveRequestAction}>
                <input type="hidden" name="requestId" value={request.id} />
                <p className="text-sm font-semibold text-slate-900">{t("review.approve.heading")}</p>
                <label className={FIELD} htmlFor="channel">
                  {t("review.approve.channel")}
                </label>
                <select id="channel" name="channel" required defaultValue="" className={TEXTAREA}>
                  <option value="" disabled>
                    {t("review.approve.choose")}
                  </option>
                  {Object.keys(REVIEW_CHANNELS).map((value) => (
                    <option key={value} value={value}>
                      {codeLabel(te, "reviewChannel", value)}
                    </option>
                  ))}
                </select>
                <label className={FIELD} htmlFor="approve-note">
                  {t("review.approve.note")}
                </label>
                <textarea id="approve-note" name="note" required minLength={10} maxLength={2000} rows={4} className={TEXTAREA} />
                <button className={`${BTN_PRIMARY} mt-3 px-4 py-2.5 text-sm`} type="submit">
                  {t("review.approve.submit")}
                  <Icon name="check" size={16} />
                </button>
              </form>
              <form action={rejectRequestAction}>
                <input type="hidden" name="requestId" value={request.id} />
                <p className="text-sm font-semibold text-slate-900">{t("review.reject.heading")}</p>
                <label className={FIELD} htmlFor="reject-channel">
                  {t("review.reject.channel")}
                </label>
                <select id="reject-channel" name="channel" required defaultValue="" className={TEXTAREA}>
                  <option value="" disabled>
                    {t("review.reject.choose")}
                  </option>
                  {Object.keys(REJECTION_CHANNELS).map((value) => (
                    <option key={value} value={value}>
                      {codeLabel(te, "rejectionChannel", value)}
                    </option>
                  ))}
                </select>
                <label className={FIELD} htmlFor="reject-note">
                  {t("review.reject.note")}
                </label>
                <textarea id="reject-note" name="note" required minLength={10} maxLength={2000} rows={4} className={TEXTAREA} />
                <button className={`${BTN_SECONDARY} mt-3 px-4 py-2.5 text-sm`} type="submit">
                  {t("review.reject.submit")}
                  <Icon name="close" size={16} />
                </button>
              </form>
            </div>
          ) : requestState === "open" ? (
            <div className="border-b border-slate-200 px-5 py-4">
              <HelpLine icon="lock">{t("review.waiting")}</HelpLine>
            </div>
          ) : requestEvidence.review ? (
            <div className="space-y-1 border-b border-slate-200 px-5 py-4 text-sm leading-6 text-slate-600">
              <p className="flex items-start gap-2">
                <Icon name={requestEvidence.review.decision === "approved" ? "check_circle" : "cancel"} size={18} className="mt-0.5 shrink-0 text-slate-400" />
                <span>
                  {t(requestEvidence.review.decision === "approved" ? "review.decided.approved" : "review.decided.rejected", {
                    by: requestEvidence.review.by,
                    when: formatMoment(new Date(requestEvidence.review.at)),
                  })}
                </span>
              </p>
              {requestEvidence.review.channel ? (
                <p className="pl-[26px]">
                  {t(requestEvidence.review.decision === "approved" ? "review.decided.confirmedBy" : "review.decided.checkedBy", {
                    channel: channelName(te, requestEvidence.review.channel),
                  })}
                </p>
              ) : null}
              <p className="pl-[26px]">{t("review.decided.note", { note: requestEvidence.review.note })}</p>
            </div>
          ) : (
            <div className="space-y-1 border-b border-slate-200 px-5 py-4 text-sm leading-6 text-slate-600">
              <p className="flex items-start gap-2">
                <Icon name="do_not_disturb_on" size={18} className="mt-0.5 shrink-0 text-slate-400" />
                <span>{t("review.closed")}</span>
              </p>
              {/* Why it was closed, as the record keeps it. */}
              {request.lastError ? <p className="pl-[26px]">{request.lastError.replace(/^(rejected|closed):\s*/, "")}</p> : null}
            </div>
          )}

          <div className="grid gap-6 px-5 py-4 lg:grid-cols-2">
            <div>
              <p className={EYEBROW}>{t("review.signer.heading")}</p>
              <dl className="mt-3 space-y-2 text-sm">
                <Fact label={t("review.signer.name")}>{requestEvidence.signer.name}</Fact>
                <Fact label={t("review.signer.title")}>{requestEvidence.signer.title}</Fact>
                <Fact label={t("review.signer.organisation")}>{requestEvidence.signer.organisation}</Fact>
                <Fact label={t("review.signer.email")}>{requestEvidence.signer.email}</Fact>
                <Fact label={t("review.signer.phone")}>{requestEvidence.signer.phone}</Fact>
              </dl>
              <div className="mt-4 space-y-1">
                <HelpLine icon="warning">{t("review.signer.fromRequester")}</HelpLine>
                <HelpLine icon="call">{t("review.signer.confirm")}</HelpLine>
              </div>
            </div>
            <div>
              <p className={EYEBROW}>{t("review.document.heading")}</p>
              <dl className="mt-3 space-y-2 text-sm">
                <Fact label={t("review.document.file")}>
                  <a className="text-blue-700 hover:underline" href={`/admin/verifications/${request.id}/document`}>
                    {requestEvidence.document.fileName}
                  </a>{" "}
                  ({requestEvidence.document.contentType}, {fileSize(requestEvidence.document.bytes)})
                </Fact>
                <Fact label={t("review.document.sha256")}>{requestEvidence.document.sha256}</Fact>
                <Fact label={t("review.document.mustName")}>
                  {t("review.document.mustNameValue", { host: request.domain.hostname, email: requestEvidence.accountEmail, reference: publishInfo(request.domain).value })}
                </Fact>
                <Fact label={t("review.document.statement")}>
                  <span data-testid="statement-version">
                    {t("review.document.statementValue", { version: requestVersion, validity: codeLabel(te, "statementValidity", requestVersion) })}
                  </span>
                </Fact>
                {requestChecksum ? (
                  <Fact label={t("review.document.checksum")}>
                    <span data-testid="statement-checksum" className="break-all font-mono text-xs">
                      {requestChecksum}
                    </span>
                  </Fact>
                ) : null}
                <Fact label={t("review.document.uploadedFrom")}>
                  {request.ip || t("review.document.unknownAddress")} · {request.userAgent || t("review.document.unknownBrowser")}
                </Fact>
              </dl>
              <div className="mt-4 space-y-1">
                {requestVersion === "1" ? (
                  <>
                    <HelpLine icon="history">{t("review.document.v1")}</HelpLine>
                    <HelpLine icon="event">{t("review.document.v1Validity")}</HelpLine>
                  </>
                ) : (
                  <>
                    <HelpLine icon="rule">{t("review.document.versionLine", { version: requestVersion })}</HelpLine>
                    {requestChecksum ? <HelpLine icon="fingerprint">{t("review.document.checksumLine")}</HelpLine> : null}
                    <HelpLine icon="warning">{t("review.document.versionMissing")}</HelpLine>
                  </>
                )}
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {detail ? (
        <section aria-label={t("record.region")} className="mt-6 rounded-[2px] border border-slate-200 bg-white">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div>
              <p className={EYEBROW}>{t("record.eyebrow")}</p>
              <h2 className="mt-1 break-all text-lg font-semibold text-slate-900">{detail.hostname}</h2>
              <p className="mt-1 text-sm text-slate-500">
                {detail.user.email} · {detail.verifiedMethod ? method(detail.verifiedMethod) : t("record.noProof")}
                {detail.expiresAt ? ` · ${t("record.validUntil", { day: formatDay(detail.expiresAt) })}` : ""}
              </p>
              {cancelledRuns.length > 0 ? (
                <p data-testid="cancelled-runs" className="mt-1 text-sm text-slate-500">
                  {t("record.cancelledRuns", { ids: cancelledRuns.join(", ") })}
                </p>
              ) : null}
              {resumedRuns.length > 0 ? (
                <p data-testid="resumed-runs" className="mt-1 text-sm text-slate-500">
                  {t("record.resumedRuns", { ids: resumedRuns.join(", ") })}
                </p>
              ) : null}
              {detailRemoved ? (
                <p data-testid="removed-note" className="mt-1 text-sm text-slate-500">
                  {`${t("record.removed", {
                    by: detailRemoved.removedBy || t("record.removedByCustomer"),
                    when: detailRemoved.removedAt ? formatMoment(new Date(detailRemoved.removedAt)) : t("record.unknownDate"),
                  })} ${t("record.removedKept")}`}
                </p>
              ) : null}
              {alsoHeldBy.length > 0 ? (
                <p data-testid="also-held-by" className="mt-1 text-sm text-slate-500">
                  {t("record.alsoHeldBy", {
                    count: alsoHeldBy.length,
                    list: alsoHeldBy.map((other) => `${other.user.email} (${method(other.verifiedMethod)})`).join(", "),
                  })}
                </p>
              ) : null}
            </div>
            {chip(t, detailRemoved ? "removed" : domainState(detail, now))}
          </div>

          <div className="grid gap-6 border-b border-slate-200 px-5 py-4 lg:grid-cols-2">
            <div>
              <p className="text-sm font-semibold text-slate-900">{t("record.recheck.heading")}</p>
              <HelpLine className="mt-1">{t("record.recheck.help")}</HelpLine>
              <MoreInfo className="mt-1">
                <p>{t("record.recheck.private")}</p>
                <p>{t("record.recheck.how")}</p>
              </MoreInfo>
              {can("domain.recheck") ? (
                <form action={recheckDomainAction} className="mt-3">
                  <input type="hidden" name="domainId" value={detail.id} />
                  <button className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} type="submit">
                    {t("record.recheck.submit")}
                    <Icon name="sync" size={16} />
                  </button>
                </form>
              ) : null}
              {lastRecheck ? (
                <div className="mt-3" data-testid="last-recheck">
                  <p className="text-xs text-slate-500">{t("record.recheck.last", { actor: lastRecheck.actor, when: formatMoment(lastRecheck.createdAt) })}</p>
                  <Json value={(lastRecheck.meta as { result?: unknown } | null)?.result ?? null} />
                </div>
              ) : null}
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900">{t("record.withdraw.heading")}</p>
              {detailVerified && can("domain.revoke") ? (
                <form action={revokeDomainAction} className="mt-1">
                  <input type="hidden" name="domainId" value={detail.id} />
                  <HelpLine>{t("record.withdraw.help")}</HelpLine>
                  <label className={FIELD} htmlFor="reason">
                    {t("record.withdraw.reason")}
                  </label>
                  <textarea id="reason" name="reason" required minLength={5} maxLength={1000} rows={3} className={TEXTAREA} />
                  <button className={`${BTN_SECONDARY} mt-3 px-4 py-2.5 text-sm`} type="submit">
                    {t("record.withdraw.submit")}
                    <Icon name="block" size={16} />
                  </button>
                </form>
              ) : detailVerified ? (
                <HelpLine icon="lock" className="mt-1">
                  {t("record.withdraw.needsOps")}
                </HelpLine>
              ) : (
                <HelpLine className="mt-1">{t("record.withdraw.onlyVerified")}</HelpLine>
              )}
            </div>
          </div>

          {detailMailbox ? (
            <div data-testid="mailbox-guard" className="border-b border-slate-200 px-5 py-4">
              <p className="text-sm font-semibold text-slate-900">{t("record.mailbox.heading")}</p>
              <p data-testid="mailbox-state" className="mt-1 flex max-w-3xl items-start gap-1.5 text-xs leading-5 text-slate-500">
                <Icon name={detailMailbox.off ? "toggle_off" : detailMailbox.paused ? "pause_circle" : "toggle_on"} size={15} className="mt-0.5 shrink-0 text-slate-400" />
                <span className="min-w-0">{mailboxLine}</span>
              </p>
              {can("domain.mailbox.switch") ? (
                <div className="mt-3 grid gap-6 lg:grid-cols-2">
                  <form action={mailboxSwitchAction}>
                    <input type="hidden" name="domainId" value={detail.id} />
                    <input type="hidden" name="switch" value={detailMailbox.off ? "on" : "off"} />
                    <HelpLine>{t(detailMailbox.off ? "record.mailbox.switchOnHelp" : "record.mailbox.switchOffHelp")}</HelpLine>
                    {detailMailbox.off ? null : <HelpLine icon="lock">{t("record.mailbox.switchOffNote")}</HelpLine>}
                    <label className={FIELD} htmlFor="mailbox-switch-reason">
                      {t("record.mailbox.reason")}
                    </label>
                    <textarea id="mailbox-switch-reason" name="mailboxReason" required minLength={5} maxLength={1000} rows={2} className={TEXTAREA} />
                    <button className={`${BTN_SECONDARY} mt-3 px-4 py-2.5 text-sm`} type="submit">
                      {t(detailMailbox.off ? "record.mailbox.switchOn" : "record.mailbox.switchOff")}
                      <Icon name={detailMailbox.off ? "toggle_on" : "toggle_off"} size={16} />
                    </button>
                  </form>
                  {detailMailbox.paused && !detailMailbox.off ? (
                    <form action={mailboxLiftAction}>
                      <input type="hidden" name="domainId" value={detail.id} />
                      <HelpLine>{t("record.mailbox.liftHelp")}</HelpLine>
                      <label className={FIELD} htmlFor="mailbox-lift-reason">
                        {t("record.mailbox.reason")}
                      </label>
                      <textarea id="mailbox-lift-reason" name="mailboxReason" required minLength={5} maxLength={1000} rows={2} className={TEXTAREA} />
                      <button className={`${BTN_SECONDARY} mt-3 px-4 py-2.5 text-sm`} type="submit">
                        {t("record.mailbox.lift")}
                        <Icon name="lock_open" size={16} />
                      </button>
                    </form>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="border-b border-slate-200 px-5 py-4">
            <p className={EYEBROW}>{t("record.proofs.heading", { count: proofs.length })}</p>
            {proofs.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">{t("record.proofs.empty")}</p>
            ) : (
              proofs.map((proof) => (
                <article key={proof.id} data-proof={proof.id} className="mt-4 rounded-[2px] border border-slate-200 p-4">
                  <p className="text-sm font-semibold text-slate-900">
                    {method(proof.method)} · {formatMoment(proof.verifiedAt)}
                    {proof.revokedAt ? ` · ${t("record.proofs.revoked")}` : proof.validUntil <= now ? ` · ${t("record.proofs.expired")}` : ""}
                  </p>
                  <dl className="mt-3 space-y-2 text-sm">
                    <Fact label={t("record.proofs.id")}>{proof.id}</Fact>
                    <Fact label={t("record.proofs.account")}>{proof.accountEmail}</Fact>
                    <Fact label={t("record.proofs.address")}>{proof.ip || tc("notRecorded")}</Fact>
                    <Fact label={t("record.proofs.userAgent")}>{proof.userAgent || tc("notRecorded")}</Fact>
                    <Fact label={t("record.proofs.validUntil")}>{formatMoment(proof.validUntil)}</Fact>
                    <Fact label={t("record.proofs.evidenceHash")}>{proof.evidenceHash}</Fact>
                    {proof.revokedAt ? (
                      <Fact label={t("record.proofs.revokedLabel")}>
                        {t("record.proofs.revokedValue", { when: formatMoment(proof.revokedAt), by: proof.revokedBy, reason: proof.revokedReason })}
                      </Fact>
                    ) : null}
                  </dl>
                  <p className="mt-4 text-xs font-medium text-slate-700">{t("record.proofs.scope")}</p>
                  <Json value={proof.scope} />
                  <p className="mt-4 text-xs font-medium text-slate-700">{t("record.proofs.evidence")}</p>
                  <Json value={proof.evidence} />
                </article>
              ))
            )}
          </div>

          <div className="grid gap-6 px-5 py-4 lg:grid-cols-2">
            <div>
              <p className={EYEBROW}>{t("record.attempts.heading")}</p>
              {attempts.length === 0 ? (
                <p className="mt-3 text-sm text-slate-500">{t("record.none")}</p>
              ) : (
                <ul className="mt-3 divide-y divide-slate-100 text-xs text-slate-600">
                  {attempts.map((attempt) => (
                    <li key={attempt.id} className="py-2">
                      <span className="font-medium text-slate-900">{method(attempt.method)}</span> · {formatMoment(attempt.createdAt)} ·{" "}
                      {t("record.attempts.tries", { count: attempt.attempts })} ·{" "}
                      {attempt.verifiedAt ? t("record.attempts.succeeded") : attempt.usedAt ? t("record.attempts.closed") : t("record.attempts.open")}
                      {attempt.method === "manual" ? (
                        <>
                          {" · "}
                          <Link className="text-blue-700 hover:underline" href={`/admin/verifications?request=${attempt.id}`}>
                            {t("record.attempts.openRequest")}
                          </Link>
                        </>
                      ) : null}
                      {/* Stored with the attempt, as it was written. */}
                      {attempt.lastError ? <span className="block text-slate-500">{attempt.lastError}</span> : null}
                      <span className="block text-slate-400">{attempt.ip || tc("noAddress")}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <p className={EYEBROW}>{t("record.trail.heading")}</p>
              {trail.length === 0 ? (
                <p className="mt-3 text-sm text-slate-500">{t("record.none")}</p>
              ) : (
                <ul className="mt-3 divide-y divide-slate-100 text-xs text-slate-600">
                  {trail.map((row) => (
                    <li key={row.id} className="py-2">
                      <span className="font-mono text-slate-900">{row.action}</span> · {row.actor} · {formatMoment(row.createdAt)}
                      <span className="block text-slate-400">{row.ip || tc("noAddress")}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>
      ) : null}

      <section aria-label={t("waiting.region")} className="mt-8">
        <h2 className="text-sm font-semibold text-slate-900">{t("waiting.heading", { count: waiting.length })}</h2>
        {waiting.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">{t("waiting.empty")}</p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-[2px] border border-slate-200 bg-white">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                <tr>
                  <th className={TH}>{t("col.domain")}</th>
                  <th className={TH}>{t("col.customer")}</th>
                  <th className={TH}>{t("col.signer")}</th>
                  <th className={TH}>{t("col.uploaded")}</th>
                  <th className={TH}>{t("col.review")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {waiting.map((row) => {
                  const evidence = manualEvidence(row);
                  return (
                    <tr key={row.id}>
                      <td className={`${TD} font-mono text-xs text-slate-800`}>{row.domain.hostname}</td>
                      <td className={`${TD} text-xs text-slate-600`}>{row.domain.user.email}</td>
                      <td className={`${TD} text-xs text-slate-600`}>{evidence ? `${evidence.signer.name}, ${evidence.signer.organisation}` : t("waiting.unreadable")}</td>
                      <td className={`${TD} text-xs text-slate-500`}>{formatMoment(row.createdAt)}</td>
                      <td className={TD}>
                        <Link className="text-xs font-medium text-blue-700 hover:underline" href={`/admin/verifications?request=${row.id}`}>
                          {t("waiting.review")}
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-label={t("guards.region")} className="mt-8">
        <h2 className="text-sm font-semibold text-slate-900">{t("guards.heading", { count: guards.length })}</h2>
        <HelpLine className="mt-1 max-w-2xl">{t("guards.help", { tries: MAILBOX_WRONG_TRIES_PER_DAY, minutes: MAILBOX_PAUSE_MINUTES })}</HelpLine>
        <MoreInfo className="mt-1">
          <p>{t("guards.again", { hours: MAILBOX_LONG_PAUSE_HOURS })}</p>
          <p>{t("guards.switch")}</p>
        </MoreInfo>
        {guards.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">{t("guards.empty")}</p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-[2px] border border-slate-200 bg-white">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                <tr>
                  <th className={TH}>{t("col.host")}</th>
                  <th className={TH}>{t("col.state")}</th>
                  <th className={TH}>{t("col.since")}</th>
                  <th className={TH}>{t("col.details")}</th>
                  <th className={TH}>{t("col.record")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {guards.map((guard) => {
                  const since = guard.off?.since ?? guard.paused?.since ?? null;
                  return (
                    <tr key={guard.hostname} data-mailbox-guard={guard.hostname}>
                      <td className={`${TD} font-mono text-xs text-slate-800`}>{guard.hostname}</td>
                      <td className={`${TD} text-xs text-slate-600`}>
                        {guard.off
                          ? t(guard.off.by === "staff" ? "guards.offByStaff" : "guards.offByOwner")
                          : guard.paused?.long
                            ? t("guards.pausedLong", { hours: MAILBOX_LONG_PAUSE_HOURS })
                            : t("guards.paused")}
                      </td>
                      <td className={`${TD} text-xs text-slate-500`}>{since ? formatMoment(since) : tc("unknown")}</td>
                      <td className={`${TD} text-xs text-slate-600`}>
                        {guard.off
                          ? `${guard.off.actor}${guard.off.reason ? `: ${guard.off.reason}` : ""}`
                          : guard.paused
                            ? t("guards.until", { until: formatMoment(guard.paused.until), number: guard.paused.number })
                            : ""}
                      </td>
                      <td className={TD}>
                        {guard.domainId ? (
                          <Link className="text-xs font-medium text-blue-700 hover:underline" href={`/admin/verifications?domain=${guard.domainId}`}>
                            {t("evidence")}
                          </Link>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-label={t("shared.region")} className="mt-8">
        <h2 className="text-sm font-semibold text-slate-900">{t("shared.heading", { count: shared.length })}</h2>
        <HelpLine className="mt-1 max-w-2xl">{t("shared.help")}</HelpLine>
        <MoreInfo className="mt-1">
          <p>{t("shared.more")}</p>
        </MoreInfo>
        {shared.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">{t("shared.empty")}</p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-[2px] border border-slate-200 bg-white">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                <tr>
                  <th className={TH}>{t("col.host")}</th>
                  <th className={TH}>{t("col.account")}</th>
                  <th className={TH}>{t("col.method")}</th>
                  <th className={TH}>{t("col.verified")}</th>
                  <th className={TH}>{t("col.validUntil")}</th>
                  <th className={TH}>{t("col.record")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shared.flatMap((host) =>
                  host.holders.map((holder) => (
                    <tr key={holder.id} data-shared-host={host.hostname}>
                      <td className={`${TD} font-mono text-xs text-slate-800`}>{host.hostname}</td>
                      <td className={`${TD} text-xs text-slate-600`}>{holder.user.email}</td>
                      <td className={`${TD} text-xs text-slate-600`}>{method(holder.verifiedMethod)}</td>
                      <td className={`${TD} text-xs text-slate-500`}>{holder.verifiedAt ? formatMoment(holder.verifiedAt) : tc("unknown")}</td>
                      <td className={`${TD} text-xs text-slate-500`}>{holder.expiresAt ? formatDay(holder.expiresAt) : tc("unknown")}</td>
                      <td className={TD}>
                        <Link className="text-xs font-medium text-blue-700 hover:underline" href={`/admin/verifications?domain=${holder.id}`}>
                          {t("evidence")}
                        </Link>
                      </td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {q ? null : domainList}
    </div>
  );
}
