import Link from "next/link";
import type { Domain, DomainVerification, OwnershipProof } from "@prisma/client";
import { Icon } from "@/components/icon";
import { prisma } from "@/lib/db";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import {
  MAX_DOMAINS_PER_ACCOUNT,
  METHOD_NAMES,
  domainState,
  formatClock,
  latestAttempts,
  mailboxState,
  openRunsOfDomain,
  parkedRuns,
  publishInfo,
} from "@/lib/verification";
import {
  CODE_MAX_ATTEMPTS,
  CODE_TTL_MINUTES,
  MAILBOX_PAUSE_MINUTES,
  MAILBOX_WRONG_TRIES_PER_DAY,
  PARKED_RUN_DAYS,
  ROLE_MAILBOXES,
  TXT_LABEL,
  isMailProviderDomain,
} from "@/lib/verification-core";
import { latestManualRequest, manualEvidence, manualState } from "@/lib/verification-manual";
import { removeDomainAction, sendEmailCodeAction, switchMailboxAction, verifyDomainAction } from "./actions";
import { errorMessage } from "./messages";
import { CopyValue, INPUT, Label, StateChip, formatMoment as formatMomentEn } from "./ui";
import { getI18n, getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { MoreInfo } from "@/components/portal/more-info";

// The five methods, each under the one name it has everywhere.
const TABS = [
  ["dns", METHOD_NAMES.dns, "dns"],
  ["file", METHOD_NAMES.file, "description"],
  ["meta", METHOD_NAMES.meta, "code"],
  ["email", METHOD_NAMES.email, "mail"],
  ["manual", METHOD_NAMES.manual, "draw"],
] as const;

type Tab = (typeof TABS)[number][0];

export function isTab(value: string | undefined): value is Tab {
  return TABS.some(([id]) => id === value);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function fileSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function runIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && /^[a-z0-9]+$/i.test(id)).slice(0, 20) : [];
}

/** One calm line about assessments of this domain, with a link to each of them. */
function RunsNote({ kind, ids, t, children }: { kind: "parked" | "resumed" | "cancelled" | "stopping"; ids: string[]; t: Translate; children: React.ReactNode }) {
  return (
    <div data-runs={kind} className="border-b border-slate-200 px-5 py-4 text-sm leading-6 text-slate-600">
      <p>{children}</p>
      <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
        {ids.map((id, index) => (
          <Link key={id} className="text-blue-700 hover:underline" href={`/assessments/${id}`}>
            {ids.length === 1 ? t("openAssessment") : t("assessmentN", { n: index + 1 })}
          </Link>
        ))}
      </p>
    </div>
  );
}

/** One line that says what the proof on record is, in words. */
function evidenceLine(proof: OwnershipProof, t: Translate): string {
  const evidence = record(proof.evidence);
  if (proof.method === "dns") return t("evidence.dns", { name: text(evidence.recordName) ?? "" });
  if (proof.method === "file") return t("evidence.file", { url: text(evidence.finalUrl) ?? text(evidence.url) ?? t("evidence.yourSite") });
  if (proof.method === "meta") return t("evidence.meta", { url: text(evidence.finalUrl) ?? text(evidence.url) ?? t("evidence.yourSite") });
  if (proof.method === "email") return t("evidence.email", { mailbox: text(evidence.mailbox) ?? t("evidence.aRoleMailbox") });
  if (proof.method === "manual") {
    const signer = record(evidence.signer);
    return t("evidence.manual", { name: text(signer.name) ?? t("evidence.theSigner"), title: text(signer.title) ?? "", organisation: text(signer.organisation) ?? "" });
  }
  return t("evidence.dev");
}

function CheckNow({ domainId, method, label }: { domainId: string; method: string; label: string }) {
  return (
    <form action={verifyDomainAction} className="mt-4">
      <input type="hidden" name="domainId" value={domainId} />
      <input type="hidden" name="method" value={method} />
      <button className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`} type="submit">
        {label}
        <Icon name="sync" size={16} />
      </button>
    </form>
  );
}

/**
 * The last check of a method that has not succeeded yet: what it means, and what we received
 * (the status, the redirect, the content we found). The stored line is "<key>: <detail>".
 */
function LastCheck({ attempt, t }: { attempt: DomainVerification | undefined; t: Translate }) {
  if (!attempt || attempt.usedAt || !attempt.lastError) return null;
  const split = attempt.lastError.indexOf(":");
  const key = split > 0 ? attempt.lastError.slice(0, split) : attempt.lastError;
  const detail = split > 0 ? attempt.lastError.slice(split + 1).trim() : "";
  return (
    <div data-last-result={key} className="mt-3 text-xs leading-5 text-slate-500">
      <p>{t("lastCheck", { count: attempt.attempts, result: errorMessage(key, t) ?? "" })}</p>
      {detail ? <p className="mt-1 break-all">{t("received", { detail })}</p> : null}
    </div>
  );
}

function Step({ number, children }: { number: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="mt-0.5 font-mono text-[10px] text-slate-400">0{number}</span>
      <div className="min-w-0 flex-1 text-sm leading-6 text-slate-600">{children}</div>
    </li>
  );
}

/** The record of the signed authorization as a PDF: the statement that was signed and what we hold on the upload and the check. */
function RecordLink({ domainId, label }: { domainId: string; label: string }) {
  return (
    <p className="mt-2 text-sm leading-6">
      <a data-record-download className="inline-flex items-center gap-1 text-blue-700 hover:underline" href={`/api/domains/${domainId}/authorization`}>
        <Icon name="download" size={16} />
        {label}
      </a>
    </p>
  );
}

export async function DomainPanel({
  domain,
  accountEmail,
  method,
  devVerification,
  confirmRemove = false,
}: {
  domain: Domain;
  accountEmail: string;
  method: Tab;
  devVerification: boolean;
  /** The confirmation step of "Remove domain" (D18): ?remove=confirm. */
  confirmRemove?: boolean;
}) {
  const now = new Date();
  const { t, f } = await getI18n("portal.domains");
  const more = (await getT("portal.explainer"))("more");
  const formatMoment = (date: Date) => formatMomentEn(date, f.intl);
  const formatDay = (date: Date) => date.toLocaleDateString(f.intl, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const methodName = (m: string | null | undefined) => (m && Object.hasOwn(METHOD_NAMES, m) ? t(`methods.${m}`) : m === "dev" ? t("methods.dev") : t("methods.unknown"));
  const methodPhrase = (m: string | null | undefined) => (m && (Object.hasOwn(METHOD_NAMES, m) || m === "dev") ? t(`phrases.${m}`) : t("phrases.unknown"));
  const state = domainState(domain, now);
  const revoked = record(domain.evidence);
  // At a mail provider anybody can own admin@, so the role mailbox is not offered there (D23).
  const providerDomain = isMailProviderDomain(domain.hostname);
  // The runs the last verification put back in the queue, or the last withdrawal ended.
  const noted = state === "verified" ? runIds(revoked.resumedRuns) : state === "revoked" ? runIds(revoked.cancelledRuns) : [];
  const [proof, attempts, manual, openCode, parked, notedRuns, openRuns, mailbox] = await Promise.all([
    prisma.ownershipProof.findFirst({ where: { domainId: domain.id }, orderBy: { verifiedAt: "desc" } }),
    latestAttempts(domain.id),
    latestManualRequest(domain.id),
    prisma.domainVerification.findFirst({
      where: { domainId: domain.id, method: "email", usedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: "desc" },
    }),
    parkedRuns(domain.id),
    noted.length ? prisma.run.findMany({ where: { id: { in: noted }, domainId: domain.id }, select: { id: true, status: true, chargedCents: true } }) : [],
    // Assessments that keep the domain in the account: it cannot be removed while one is open.
    openRunsOfDomain(domain.id),
    // Paused after wrong codes, or switched off by an owner or by staff: for the host, in every account (S4).
    method === "email" && !providerDomain ? mailboxState(domain.hostname, now) : null,
  ]);
  // An owner holds a valid verification of the host. Only an owner (or staff) can switch mailbox codes off.
  const owner = state === "verified";
  // The end of a pause as the page shows it, rounded up to the minute; a long pause ends on another day.
  const pauseEnd = mailbox?.paused ? new Date(Math.ceil(mailbox.paused.until.getTime() / 60_000) * 60_000) : null;
  const pauseEndsAnotherDay = pauseEnd ? pauseEnd.toISOString().slice(0, 10) !== now.toISOString().slice(0, 10) : false;
  const info = publishInfo(domain);
  const host = domain.hostname;
  const manualOpen = manual && manualState(manual) === "open" ? manual : null;
  // The record download is of the newest request: under the proof it is offered only while that request is the approved one.
  const manualApproved = manual ? manualState(manual) === "approved" : false;
  // Only a document staff turned down. A request that closed when the domain was removed is no refusal.
  const manualRejected = manual && manualState(manual) === "rejected" && /^rejected:/.test(manual.lastError || "") ? manual : null;
  const tabHref = (id: string) => `/domains?domain=${domain.id}&method=${id}`;
  // Each note says what is true for a run now, not what was true when it was written:
  // a run that has started since is no longer "back in the queue".
  const runsNow = (keep: (run: (typeof notedRuns)[number]) => boolean) => noted.filter((id) => notedRuns.some((run) => run.id === id && keep(run)));
  const resumedRuns = state === "verified" ? runsNow((run) => run.status === "QUEUED") : [];
  const cancelledRuns = state === "revoked" ? runsNow((run) => run.status === "CANCELLED" && run.chargedCents === 0) : [];
  const stoppingRuns = state === "revoked" ? runsNow((run) => run.status === "RUNNING" || run.status === "REPORTING") : [];

  return (
    <section aria-label={t("panel.label", { host })} className="mt-6 rounded-[2px] border border-slate-200 bg-white">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{t("panel.domain")}</p>
          <h2 className="mt-1 break-all text-lg font-semibold text-slate-900">{host}</h2>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-500">
            {state === "verified" && domain.expiresAt
              ? t("panel.proven", { phrase: methodPhrase(domain.verifiedMethod), date: formatDay(domain.expiresAt), host })
              : state === "expired"
                ? domain.expiresAt
                  ? t("panel.expiredOn", { date: formatDay(domain.expiresAt) })
                  : t("panel.expired")
                : state === "revoked"
                  ? text(revoked.revokedReason)
                    ? t("panel.revokedReason", { reason: text(revoked.revokedReason) ?? "" })
                    : t("panel.revoked")
                  : manualOpen
                    ? t("panel.manualOpen")
                    : t("panel.notVerified")}
          </p>
        </div>
        <StateChip state={state === "pending" && manualOpen ? "review" : state} label={t(`state.${state === "pending" && manualOpen ? "review" : state}`)} />
      </div>

      {parked.length > 0 ? (
        <RunsNote kind="parked" t={t} ids={parked.map((run) => run.id)}>
          {t("runs.parked", { count: parked.length, days: PARKED_RUN_DAYS })}
        </RunsNote>
      ) : null}
      {resumedRuns.length > 0 ? (
        <RunsNote kind="resumed" t={t} ids={resumedRuns}>
          {t("runs.resumed", { count: resumedRuns.length })}
        </RunsNote>
      ) : null}
      {cancelledRuns.length > 0 ? (
        <RunsNote kind="cancelled" t={t} ids={cancelledRuns}>
          {t("runs.cancelled", { count: cancelledRuns.length })}
        </RunsNote>
      ) : null}
      {stoppingRuns.length > 0 ? (
        <RunsNote kind="stopping" t={t} ids={stoppingRuns}>
          {t("runs.stopping", { count: stoppingRuns.length })}
        </RunsNote>
      ) : null}

      {proof ? (
        <div className="border-b border-slate-200 px-5 py-4">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{t("proof.title")}</p>
          <dl className="mt-3 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
            {[
              [t("proof.method"), methodName(proof.method)],
              [t("proof.verified"), formatMoment(proof.verifiedAt)],
              [t("proof.validUntil"), formatDay(proof.validUntil)],
              [t("proof.account"), proof.accountEmail],
              [t("proof.covers"), t("proof.coversValue", { host })],
              [t("proof.reference"), proof.id],
            ].map(([label, value]) => (
              <div key={label} className="flex gap-3">
                <dt className="w-24 shrink-0 text-slate-500">{label}</dt>
                <dd className="min-w-0 break-all text-slate-800">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-sm leading-6 text-slate-600">{evidenceLine(proof, t)}</p>
          {proof.method === "manual" && manualApproved ? <RecordLink domainId={domain.id} label={t("manual.record")} /> : null}
          {proof.revokedAt ? (
            <p className="mt-1 text-sm leading-6 text-slate-600">
              {proof.revokedBy?.startsWith("customer:")
                ? t("proof.givenUp", { date: formatDay(proof.revokedAt) })
                : t("proof.withdrawn", { date: formatDay(proof.revokedAt) })}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="px-5 py-4">
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{state === "pending" ? t("panel.chooseMethod") : t("verifyAgain")}</p>
        {state === "verified" ? <p className="mt-1 text-sm leading-6 text-slate-500">{t("panel.fresh90")}</p> : null}

        <nav aria-label={t("panel.methods")} className="mt-3 flex flex-wrap gap-2">
          {TABS.map(([id, , icon]) => (
            <Link
              key={id}
              href={tabHref(id)}
              aria-current={id === method ? "page" : undefined}
              className={`inline-flex items-center gap-2 rounded-[2px] border px-3 py-2 text-sm ${id === method ? "border-blue-700 bg-blue-50/50 text-slate-900" : "border-slate-300 text-slate-600 hover:border-slate-500 hover:text-slate-900"}`}
            >
              <Icon name={icon} size={16} />
              {t(`methods.${id}`)}
            </Link>
          ))}
        </nav>

        <div className="mt-5 max-w-3xl" data-method={method}>
          {method === "dns" ? (
            <>
              <p className="text-sm leading-6 text-slate-600">{t("dns.intro", { host })}</p>
              <dl className="mt-3 space-y-3 text-sm">
                <div>
                  <dt className="text-xs font-medium text-slate-700">{t("dns.type")}</dt>
                  <dd className="mt-1 font-mono text-xs text-slate-800">TXT</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-slate-700">{t("dns.name")}</dt>
                  <dd>
                    <CopyValue testId="txt-name">{info.txtName}</CopyValue>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-slate-700">{t("dns.value")}</dt>
                  <dd>
                    <CopyValue testId="publish-value">{info.value}</CopyValue>
                  </dd>
                </div>
              </dl>
              <MoreInfo className="mt-3" label={more}>
                {t("dns.noteBefore")} <span className="font-mono">{TXT_LABEL}</span> {t("dns.noteAfter")}
              </MoreInfo>
              <CheckNow domainId={domain.id} method="dns" label={t("checkNow")} />
              <LastCheck attempt={attempts.dns} t={t} />
            </>
          ) : null}

          {method === "file" ? (
            <>
              <p className="text-sm leading-6 text-slate-600">{t("file.intro")}</p>
              <CopyValue testId="publish-value">{info.value}</CopyValue>
              <p className="mt-3 text-sm leading-6 text-slate-600">{t("file.serve")}</p>
              <CopyValue testId="file-url">{info.fileUrl}</CopyValue>
              <MoreInfo className="mt-3" label={more}>
                {t("file.note", { host })}
              </MoreInfo>
              <CheckNow domainId={domain.id} method="file" label={t("checkNow")} />
              <LastCheck attempt={attempts.file} t={t} />
            </>
          ) : null}

          {method === "meta" ? (
            <>
              <p className="text-sm leading-6 text-slate-600">{t("meta.intro", { url: info.pageUrl })}</p>
              <CopyValue testId="meta-tag">{info.metaTag}</CopyValue>
              <MoreInfo className="mt-3" label={more}>
                {t("meta.note", { host })}
              </MoreInfo>
              <CheckNow domainId={domain.id} method="meta" label={t("checkNow")} />
              <LastCheck attempt={attempts.meta} t={t} />
            </>
          ) : null}

          {method === "email" && providerDomain ? (
            <p data-mailbox-off="provider" className="text-sm leading-6 text-slate-600">
              {errorMessage("mailbox-provider", t)}
            </p>
          ) : null}

          {method === "email" && mailbox?.off ? (
            <p data-mailbox-off="switched-off" className="text-sm leading-6 text-slate-600">
              {mailbox.off.by === "staff"
                ? t("email.offStaff", { host })
                : t("email.offOwner", { host })}
            </p>
          ) : null}

          {method === "email" && mailbox?.paused && !mailbox.off ? (
            <div data-mailbox-off="paused" className="text-sm leading-6 text-slate-600">
              <p>{t("email.paused", { time: formatClock(mailbox.paused.until) })}</p>
              {pauseEnd && pauseEndsAnotherDay ? <p className="mt-1 text-xs leading-5 text-slate-500">{t("email.pauseEnds", { date: formatDay(pauseEnd) })}</p> : null}
            </div>
          ) : null}

          {method === "email" && !providerDomain && !mailbox?.paused && !mailbox?.off ? (
            <>
              <p className="text-sm leading-6 text-slate-600">
                {t("email.intro", { host, mailboxes: ROLE_MAILBOXES.map((name) => `${name}@`).join(", "), account: accountEmail })}
              </p>
              <form action={sendEmailCodeAction} className="mt-4 flex flex-wrap items-end gap-3">
                <input type="hidden" name="domainId" value={domain.id} />
                <div className="min-w-0 flex-1 sm:max-w-sm">
                  <Label htmlFor="mailbox">{t("methods.email")}</Label>
                  <input id="mailbox" name="email" type="email" required list="role-mailboxes" defaultValue={`security@${host}`} className={INPUT} />
                  <datalist id="role-mailboxes">
                    {ROLE_MAILBOXES.map((name) => (
                      <option key={name} value={`${name}@${host}`} />
                    ))}
                  </datalist>
                </div>
                <button className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} type="submit">
                  {t("email.send")}
                  <Icon name="send" size={16} />
                </button>
              </form>
              {openCode ? (
                <p className="mt-3 text-xs leading-5 text-slate-500">
                  {t("email.codeSent", { mailbox: text(record(openCode.evidence).mailbox) ?? t("email.theMailbox"), sent: formatMoment(openCode.createdAt), expires: formatMoment(openCode.expiresAt), used: openCode.attempts, max: CODE_MAX_ATTEMPTS })}
                </p>
              ) : (
                <MoreInfo className="mt-3" label={more}>
                  {t("email.rules", { ttl: CODE_TTL_MINUTES, max: CODE_MAX_ATTEMPTS, wrong: MAILBOX_WRONG_TRIES_PER_DAY, pause: MAILBOX_PAUSE_MINUTES })}
                </MoreInfo>
              )}
              <form action={verifyDomainAction} className="mt-4 flex flex-wrap items-end gap-3">
                <input type="hidden" name="domainId" value={domain.id} />
                <input type="hidden" name="method" value="email" />
                <div>
                  <Label htmlFor="code">{t("email.codeLabel")}</Label>
                  <input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={9} placeholder="00000000" className={`${INPUT} w-44 font-mono`} />
                </div>
                <button className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`} type="submit">
                  {t("email.verify")}
                  <Icon name="arrow_forward" size={16} />
                </button>
              </form>
            </>
          ) : null}

          {method === "email" && !providerDomain && owner ? (
            <div data-mailbox-switch={mailbox?.off ? `off-by-${mailbox.off.by}` : "on"} className="mt-6 border-t border-slate-200 pt-4">
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{t("email.switchTitle")}</p>
              {!mailbox?.off ? (
                <>
                  <p className="mt-1 text-sm leading-6 text-slate-600">
                    {t("email.switchOffText", { host })}
                  </p>
                  <form action={switchMailboxAction} className="mt-3">
                    <input type="hidden" name="domainId" value={domain.id} />
                    <input type="hidden" name="switch" value="off" />
                    <button className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} type="submit">
                      {t("email.switchOff")}
                      <Icon name="toggle_off" size={16} />
                    </button>
                  </form>
                </>
              ) : mailbox.off.by === "owner" ? (
                <>
                  <p className="mt-1 text-sm leading-6 text-slate-600">
                    {t("email.switchedOffOwner", { date: formatMoment(mailbox.off.since), host })}
                  </p>
                  <form action={switchMailboxAction} className="mt-3">
                    <input type="hidden" name="domainId" value={domain.id} />
                    <input type="hidden" name="switch" value="on" />
                    <button className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} type="submit">
                      {t("email.switchOn")}
                      <Icon name="toggle_on" size={16} />
                    </button>
                  </form>
                </>
              ) : (
                <p className="mt-1 text-sm leading-6 text-slate-600">{t("email.switchedOffStaff", { date: formatMoment(mailbox.off.since) })}</p>
              )}
            </div>
          ) : null}

          {method === "manual" ? (
            <>
              <p className="text-sm leading-6 text-slate-600">
                {t("manual.intro", { host })}
              </p>
              {manualOpen ? (
                <div className="mt-4 rounded-[2px] border border-slate-200 bg-slate-50 p-4 text-sm leading-6 text-slate-600">
                  <p className="font-medium text-slate-900">{t("manual.waiting")}</p>
                  <p className="mt-1">
                    {t("manual.uploaded", { date: formatMoment(manualOpen.createdAt), file: manualEvidence(manualOpen)?.document.fileName ?? "", size: fileSize(manualEvidence(manualOpen)?.document.bytes ?? 0), signer: manualEvidence(manualOpen)?.signer.name ?? "" })}
                  </p>
                  <RecordLink domainId={domain.id} label={t("manual.record")} />
                </div>
              ) : (
                <>
                  {manualRejected ? (
                    <div className="mt-4 rounded-[2px] border border-slate-200 bg-slate-50 p-4 text-sm leading-6 text-slate-600">
                      <p className="font-medium text-slate-900">{t("manual.rejected")}</p>
                      <p className="mt-1">{(manualRejected.lastError || "").replace(/^rejected:\s*/, "")}</p>
                    </div>
                  ) : null}
                  <ol className="mt-4 space-y-2">
                    <Step number={1}>
                      <a className="inline-flex items-center gap-1 text-blue-700 hover:underline" href={`/api/domains/${domain.id}/letter`}>
                        <Icon name="download" size={16} />
                        {t("manual.download")}
                      </a>{" "}
                      {t("manual.downloadAfter", { host })}
                    </Step>
                    <Step number={2}>{t("manual.step2")}</Step>
                    <Step number={3}>{t("manual.step3")}</Step>
                  </ol>
                  <form method="post" action={`/api/domains/${domain.id}/authorization`} encType="multipart/form-data" className="mt-5 grid gap-4 sm:grid-cols-2">
                    <div>
                      <Label htmlFor="signerName">{t("manual.signerName")}</Label>
                      <input id="signerName" name="signerName" required maxLength={120} autoComplete="off" className={INPUT} />
                    </div>
                    <div>
                      <Label htmlFor="signerTitle">{t("manual.signerTitle")}</Label>
                      <input id="signerTitle" name="signerTitle" required maxLength={120} autoComplete="off" className={INPUT} />
                    </div>
                    <div>
                      <Label htmlFor="organisation">{t("manual.organisation")}</Label>
                      <input id="organisation" name="organisation" required maxLength={160} autoComplete="off" className={INPUT} />
                    </div>
                    <div>
                      <Label htmlFor="signerEmail">{t("manual.signerEmail")}</Label>
                      <input id="signerEmail" name="signerEmail" type="email" required maxLength={190} autoComplete="off" className={INPUT} />
                    </div>
                    <div>
                      <Label htmlFor="signerPhone">{t("manual.signerPhone")}</Label>
                      <input id="signerPhone" name="signerPhone" type="tel" required maxLength={40} autoComplete="off" placeholder="+31 20 123 4567" className={INPUT} />
                    </div>
                    <div>
                      <Label htmlFor="document">{t("manual.document")}</Label>
                      <input id="document" name="document" type="file" required accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg" className={`${INPUT} py-2`} />
                    </div>
                    <label className="flex items-start gap-3 text-xs leading-5 text-slate-600 sm:col-span-2">
                      <input name="confirm" type="checkbox" required className="mt-0.5" />
                      <span>
                        {t("manual.confirm", { host })}
                      </span>
                    </label>
                    <div className="sm:col-span-2">
                      <button className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`} type="submit">
                        {t("manual.upload")}
                        <Icon name="upload" size={16} />
                      </button>
                    </div>
                  </form>
                </>
              )}
            </>
          ) : null}

          {devVerification ? (
            <form action={verifyDomainAction} className="mt-6 border-t border-slate-200 pt-4">
              <input type="hidden" name="domainId" value={domain.id} />
              <input type="hidden" name="method" value="dev" />
              <button className={`${BTN_SECONDARY} px-3 py-2 text-xs`} type="submit">
                {t("devVerify")}
              </button>
            </form>
          ) : null}
        </div>
      </div>

      <div id="remove-domain" data-remove={confirmRemove ? "confirm" : "offer"} className="border-t border-slate-200 px-5 py-4">
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{t("remove.title")}</p>
        {!confirmRemove ? (
          <>
            <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-500">
              {t("remove.offer", { host })}
            </p>
            <Link className={`${BTN_SECONDARY} mt-3 px-4 py-2.5 text-sm`} href={`/domains?domain=${domain.id}&remove=confirm#remove-domain`}>
              {t("remove.button")}
              <Icon name="delete" size={16} />
            </Link>
          </>
        ) : openRuns.length > 0 ? (
          <div data-remove-blocked className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">
            <p>
              {t("remove.blocked", { host, count: openRuns.length })}
            </p>
            <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              {openRuns.map((run, index) => (
                <Link key={run.id} className="text-blue-700 hover:underline" href={`/assessments/${run.id}`}>
                  {openRuns.length === 1 ? t("openAssessment") : t("assessmentN", { n: index + 1 })}
                </Link>
              ))}
              <Link className="text-blue-700 hover:underline" href={`/domains?domain=${domain.id}`}>
                {t("remove.keep")}
              </Link>
            </p>
          </div>
        ) : (
          <form action={removeDomainAction} aria-label={t("remove.confirmButton", { host })} className="mt-1 max-w-2xl">
            <input type="hidden" name="domainId" value={domain.id} />
            <input type="hidden" name="confirm" value="remove" />
            <p className="text-sm font-semibold text-slate-900">{t("remove.confirmTitle", { host })}</p>
            <p className="mt-1 text-sm leading-6 text-slate-600">
              {t("remove.confirmText", { max: MAX_DOMAINS_PER_ACCOUNT })}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-4">
              <button className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} type="submit">
                {t("remove.confirmButton", { host })}
                <Icon name="delete" size={16} />
              </button>
              <Link className="text-sm font-medium text-blue-700 hover:underline" href={`/domains?domain=${domain.id}`}>
                {t("remove.keep")}
              </Link>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
