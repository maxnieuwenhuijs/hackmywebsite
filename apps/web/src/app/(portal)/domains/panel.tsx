import Link from "next/link";
import type { Domain, DomainVerification, OwnershipProof } from "@prisma/client";
import { Icon } from "@/components/icon";
import { prisma } from "@/lib/db";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import {
  MAX_DOMAINS_PER_ACCOUNT,
  METHOD_NAMES,
  countAssessments,
  domainState,
  formatClock,
  formatDay,
  latestAttempts,
  mailboxState,
  methodLabel,
  methodPhrase,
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
import { CopyValue, INPUT, Label, StateChip, formatMoment } from "./ui";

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
function RunsNote({ kind, ids, children }: { kind: "parked" | "resumed" | "cancelled" | "stopping"; ids: string[]; children: React.ReactNode }) {
  return (
    <div data-runs={kind} className="border-b border-slate-200 px-5 py-4 text-sm leading-6 text-slate-600">
      <p>{children}</p>
      <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
        {ids.map((id, index) => (
          <Link key={id} className="text-blue-700 hover:underline" href={`/assessments/${id}`}>
            {ids.length === 1 ? "Open the assessment" : `Assessment ${index + 1}`}
          </Link>
        ))}
      </p>
    </div>
  );
}

/** One line that says what the proof on record is, in words. */
function evidenceLine(proof: OwnershipProof): string {
  const evidence = record(proof.evidence);
  if (proof.method === "dns") return `The TXT record ${text(evidence.recordName) ?? ""} carried your value.`;
  if (proof.method === "file") return `The file at ${text(evidence.finalUrl) ?? text(evidence.url) ?? "your site"} contained your value.`;
  if (proof.method === "meta") return `The home page at ${text(evidence.finalUrl) ?? text(evidence.url) ?? "your site"} had your meta tag in its head.`;
  if (proof.method === "email") return `The code we mailed to ${text(evidence.mailbox) ?? "a role mailbox"} was entered.`;
  if (proof.method === "manual") {
    const signer = record(evidence.signer);
    return `Signed by ${text(signer.name) ?? "the signer"}, ${text(signer.title) ?? ""} at ${text(signer.organisation) ?? ""}, and approved by our staff.`;
  }
  return "Accepted without proof on a local development system.";
}

function CheckNow({ domainId, method, label = "Check now" }: { domainId: string; method: string; label?: string }) {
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
function LastCheck({ attempt }: { attempt: DomainVerification | undefined }) {
  if (!attempt || attempt.usedAt || !attempt.lastError) return null;
  const split = attempt.lastError.indexOf(":");
  const key = split > 0 ? attempt.lastError.slice(0, split) : attempt.lastError;
  const detail = split > 0 ? attempt.lastError.slice(split + 1).trim() : "";
  return (
    <div data-last-result={key} className="mt-3 text-xs leading-5 text-slate-500">
      <p>{`Checked ${attempt.attempts} time${attempt.attempts === 1 ? "" : "s"}. Last result: ${errorMessage(key)}`}</p>
      {detail ? <p className="mt-1 break-all">{`What we received: ${detail}`}</p> : null}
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
    <section aria-label={`Verification of ${host}`} className="mt-6 rounded-[2px] border border-slate-200 bg-white">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Domain</p>
          <h2 className="mt-1 break-all text-lg font-semibold text-slate-900">{host}</h2>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-500">
            {state === "verified" && domain.expiresAt
              ? `Proven by ${methodPhrase(domain.verifiedMethod)}. Valid until ${formatDay(domain.expiresAt)}. Covers ${host} and www.${host}.`
              : state === "expired"
                ? `The verification expired${domain.expiresAt ? ` on ${formatDay(domain.expiresAt)}` : ""}. New assessments for this domain cannot start until you verify it again.`
                : state === "revoked"
                  ? `Our staff withdrew the verification.${text(revoked.revokedReason) ? ` Reason: ${text(revoked.revokedReason)}` : ""} You can verify the domain again below.`
                  : manualOpen
                    ? "Your signed authorization is waiting for review. You can also use another method in the meantime."
                    : "Not verified yet. Choose one method below. One proof is enough."}
          </p>
        </div>
        <StateChip state={state === "pending" && manualOpen ? "review" : state} />
      </div>

      {parked.length > 0 ? (
        <RunsNote kind="parked" ids={parked.map((run) => run.id)}>
          {`${countAssessments(parked.length)} for this domain ${parked.length === 1 ? "waits" : "wait"} for a valid proof. Verify the domain and ${parked.length === 1 ? "it returns" : "they return"} to ${parked.length === 1 ? "its" : "their"} place in the queue. A run that waits longer than ${PARKED_RUN_DAYS} days is cancelled, and nothing is charged for it.`}
        </RunsNote>
      ) : null}
      {resumedRuns.length > 0 ? (
        <RunsNote kind="resumed" ids={resumedRuns}>
          {`${countAssessments(resumedRuns.length)} that waited for this proof ${resumedRuns.length === 1 ? "is" : "are"} back in the queue, in ${resumedRuns.length === 1 ? "its" : "their"} old place.`}
        </RunsNote>
      ) : null}
      {cancelledRuns.length > 0 ? (
        <RunsNote kind="cancelled" ids={cancelledRuns}>
          {`${countAssessments(cancelledRuns.length)} for this domain ${cancelledRuns.length === 1 ? "was" : "were"} cancelled when the verification was withdrawn. Nothing was charged, and what was held for ${cancelledRuns.length === 1 ? "it" : "them"} is back on your balance.`}
        </RunsNote>
      ) : null}
      {stoppingRuns.length > 0 ? (
        <RunsNote kind="stopping" ids={stoppingRuns}>
          {`${countAssessments(stoppingRuns.length)} that ${stoppingRuns.length === 1 ? "was" : "were"} running when the verification was withdrawn ${stoppingRuns.length === 1 ? "is" : "are"} being stopped. Nothing is charged for ${stoppingRuns.length === 1 ? "it" : "them"}, and what is held for ${stoppingRuns.length === 1 ? "it" : "them"} returns to your balance when ${stoppingRuns.length === 1 ? "it has" : "they have"} stopped.`}
        </RunsNote>
      ) : null}

      {proof ? (
        <div className="border-b border-slate-200 px-5 py-4">
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Proof on record</p>
          <dl className="mt-3 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
            {[
              ["Method", methodLabel(proof.method)],
              ["Verified", formatMoment(proof.verifiedAt)],
              ["Valid until", formatDay(proof.validUntil)],
              ["Account", proof.accountEmail],
              ["Covers", `${host} and www.${host}`],
              ["Reference", proof.id],
            ].map(([label, value]) => (
              <div key={label} className="flex gap-3">
                <dt className="w-24 shrink-0 text-slate-500">{label}</dt>
                <dd className="min-w-0 break-all text-slate-800">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-sm leading-6 text-slate-600">{evidenceLine(proof)}</p>
          {proof.revokedAt ? (
            <p className="mt-1 text-sm leading-6 text-slate-600">
              {proof.revokedBy?.startsWith("customer:")
                ? `Given up on ${formatDay(proof.revokedAt)}, when the domain was removed from your account.`
                : `Withdrawn by our staff on ${formatDay(proof.revokedAt)}.`}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="px-5 py-4">
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{state === "pending" ? "Choose a method" : "Verify again"}</p>
        {state === "verified" ? <p className="mt-1 text-sm leading-6 text-slate-500">A new proof adds a fresh 90 days from the day it succeeds.</p> : null}

        <nav aria-label="Verification methods" className="mt-3 flex flex-wrap gap-2">
          {TABS.map(([id, label, icon]) => (
            <Link
              key={id}
              href={tabHref(id)}
              aria-current={id === method ? "page" : undefined}
              className={`inline-flex items-center gap-2 rounded-[2px] border px-3 py-2 text-sm ${id === method ? "border-blue-700 bg-blue-50/50 text-slate-900" : "border-slate-300 text-slate-600 hover:border-slate-500 hover:text-slate-900"}`}
            >
              <Icon name={icon} size={16} />
              {label}
            </Link>
          ))}
        </nav>

        <div className="mt-5 max-w-3xl" data-method={method}>
          {method === "dns" ? (
            <>
              <p className="text-sm leading-6 text-slate-600">Add this TXT record where you manage the DNS of {host}.</p>
              <dl className="mt-3 space-y-3 text-sm">
                <div>
                  <dt className="text-xs font-medium text-slate-700">Type</dt>
                  <dd className="mt-1 font-mono text-xs text-slate-800">TXT</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-slate-700">Name</dt>
                  <dd>
                    <CopyValue testId="txt-name">{info.txtName}</CopyValue>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-slate-700">Value</dt>
                  <dd>
                    <CopyValue testId="publish-value">{info.value}</CopyValue>
                  </dd>
                </div>
              </dl>
              <p className="mt-3 text-xs leading-5 text-slate-500">
                Some providers add the domain themselves. In that case enter only <span className="font-mono">{TXT_LABEL}</span> as the name. DNS changes can take a
                while to show up. The value never changes on its own, so you can leave this page and check again later. Keep the record in place: we look for it again
                when an assessment starts.
              </p>
              <CheckNow domainId={domain.id} method="dns" />
              <LastCheck attempt={attempts.dns} />
            </>
          ) : null}

          {method === "file" ? (
            <>
              <p className="text-sm leading-6 text-slate-600">Create a text file that contains exactly this line:</p>
              <CopyValue testId="publish-value">{info.value}</CopyValue>
              <p className="mt-3 text-sm leading-6 text-slate-600">and serve it over HTTPS at this address:</p>
              <CopyValue testId="file-url">{info.fileUrl}</CopyValue>
              <p className="mt-3 text-xs leading-5 text-slate-500">
                The address must answer with status 200. We follow a redirect to the www form of the same host and no other redirect. When {host} gives no answer
                over HTTPS at all, we fetch the file from www.{host} instead. Keep the file in place: we fetch it again when an assessment starts.
              </p>
              <CheckNow domainId={domain.id} method="file" />
              <LastCheck attempt={attempts.file} />
            </>
          ) : null}

          {method === "meta" ? (
            <>
              <p className="text-sm leading-6 text-slate-600">Add this tag inside the head of the home page at {info.pageUrl}</p>
              <CopyValue testId="meta-tag">{info.metaTag}</CopyValue>
              <p className="mt-3 text-xs leading-5 text-slate-500">
                The tag must be in the head itself. A tag in the page body, in a comment or inside a script does not count. When {host} gives no answer over HTTPS
                at all, we read the home page of www.{host} instead. Keep it in place: we fetch the page again when an assessment starts.
              </p>
              <CheckNow domainId={domain.id} method="meta" />
              <LastCheck attempt={attempts.meta} />
            </>
          ) : null}

          {method === "email" && providerDomain ? (
            <p data-mailbox-off="provider" className="text-sm leading-6 text-slate-600">
              {errorMessage("mailbox-provider")}
            </p>
          ) : null}

          {method === "email" && mailbox?.off ? (
            <p data-mailbox-off="switched-off" className="text-sm leading-6 text-slate-600">
              {mailbox.off.by === "staff"
                ? `Our staff switched mailbox codes off for ${host}. Nobody gets a code for this domain, in any account. Verify with DNS, a file or a meta tag instead.`
                : `Mailbox codes are switched off for ${host}. Nobody gets a code for this domain, in any account, until a verified owner switches them on again. Verify with DNS, a file or a meta tag instead.`}
            </p>
          ) : null}

          {method === "email" && mailbox?.paused && !mailbox.off ? (
            <div data-mailbox-off="paused" className="text-sm leading-6 text-slate-600">
              <p>{`Mailbox codes are paused until ${formatClock(mailbox.paused.until)}. Verify with DNS, a file or a meta tag instead.`}</p>
              {pauseEnd && pauseEndsAnotherDay ? <p className="mt-1 text-xs leading-5 text-slate-500">{`The pause ends on ${formatDay(pauseEnd)}.`}</p> : null}
            </div>
          ) : null}

          {method === "email" && !providerDomain && !mailbox?.paused && !mailbox?.off ? (
            <>
              <p className="text-sm leading-6 text-slate-600">
                We mail an eight-digit code to one role mailbox at {host}: {ROLE_MAILBOXES.map((name) => `${name}@`).join(", ")}. No other address can receive it.
                The mail names your account ({accountEmail}) and says that the code authorizes security testing of {host}.
              </p>
              <form action={sendEmailCodeAction} className="mt-4 flex flex-wrap items-end gap-3">
                <input type="hidden" name="domainId" value={domain.id} />
                <div className="min-w-0 flex-1 sm:max-w-sm">
                  <Label htmlFor="mailbox">Role mailbox</Label>
                  <input id="mailbox" name="email" type="email" required list="role-mailboxes" defaultValue={`security@${host}`} className={INPUT} />
                  <datalist id="role-mailboxes">
                    {ROLE_MAILBOXES.map((name) => (
                      <option key={name} value={`${name}@${host}`} />
                    ))}
                  </datalist>
                </div>
                <button className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} type="submit">
                  Send code
                  <Icon name="send" size={16} />
                </button>
              </form>
              {openCode ? (
                <p className="mt-3 text-xs leading-5 text-slate-500">
                  A code went to {text(record(openCode.evidence).mailbox) ?? "the mailbox"} on {formatMoment(openCode.createdAt)}. It expires on{" "}
                  {formatMoment(openCode.expiresAt)}. {openCode.attempts} of {CODE_MAX_ATTEMPTS} tries used.
                </p>
              ) : (
                <p className="mt-3 text-xs leading-5 text-slate-500">
                  {`A code expires after ${CODE_TTL_MINUTES} minutes and locks after ${CODE_MAX_ATTEMPTS} wrong tries. A new code replaces the previous one. ${MAILBOX_WRONG_TRIES_PER_DAY} wrong codes for this domain within 24 hours, in any account, pause mailbox codes for ${MAILBOX_PAUSE_MINUTES} minutes.`}
                </p>
              )}
              <form action={verifyDomainAction} className="mt-4 flex flex-wrap items-end gap-3">
                <input type="hidden" name="domainId" value={domain.id} />
                <input type="hidden" name="method" value="email" />
                <div>
                  <Label htmlFor="code">Code from the mail</Label>
                  <input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={9} placeholder="00000000" className={`${INPUT} w-44 font-mono`} />
                </div>
                <button className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`} type="submit">
                  Verify
                  <Icon name="arrow_forward" size={16} />
                </button>
              </form>
            </>
          ) : null}

          {method === "email" && !providerDomain && owner ? (
            <div data-mailbox-switch={mailbox?.off ? `off-by-${mailbox.off.by}` : "on"} className="mt-6 border-t border-slate-200 pt-4">
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Mailbox codes for this domain</p>
              {!mailbox?.off ? (
                <>
                  <p className="mt-1 text-sm leading-6 text-slate-600">
                    {`As a verified owner you can switch mailbox codes off for ${host}. Then nobody gets a code for this domain, in any account, until you switch them on again. A DNS record, a file and a meta tag keep working.`}
                  </p>
                  <form action={switchMailboxAction} className="mt-3">
                    <input type="hidden" name="domainId" value={domain.id} />
                    <input type="hidden" name="switch" value="off" />
                    <button className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} type="submit">
                      Switch mailbox codes off
                      <Icon name="toggle_off" size={16} />
                    </button>
                  </form>
                </>
              ) : mailbox.off.by === "owner" ? (
                <>
                  <p className="mt-1 text-sm leading-6 text-slate-600">
                    {`Switched off on ${formatMoment(mailbox.off.since)}. When you switch them on again, any account that holds ${host} can request a code once more, within the usual limits.`}
                  </p>
                  <form action={switchMailboxAction} className="mt-3">
                    <input type="hidden" name="domainId" value={domain.id} />
                    <input type="hidden" name="switch" value="on" />
                    <button className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} type="submit">
                      Switch mailbox codes on
                      <Icon name="toggle_on" size={16} />
                    </button>
                  </form>
                </>
              ) : (
                <p className="mt-1 text-sm leading-6 text-slate-600">{`Switched off by our staff on ${formatMoment(mailbox.off.since)}. Only our staff can switch them on again: contact support.`}</p>
              )}
            </div>
          ) : null}

          {method === "manual" ? (
            <>
              <p className="text-sm leading-6 text-slate-600">
                For hosts where a DNS record, a file and a role mailbox are not possible. A person who may authorize security testing of {host} signs a statement, you
                upload it, and our staff confirm the signer through a separate channel before they decide. This takes longer than the other methods.
              </p>
              {manualOpen ? (
                <div className="mt-4 rounded-[2px] border border-slate-200 bg-slate-50 p-4 text-sm leading-6 text-slate-600">
                  <p className="font-medium text-slate-900">Waiting for review</p>
                  <p className="mt-1">
                    Uploaded on {formatMoment(manualOpen.createdAt)}: {manualEvidence(manualOpen)?.document.fileName} (
                    {fileSize(manualEvidence(manualOpen)?.document.bytes ?? 0)}), signed by {manualEvidence(manualOpen)?.signer.name}. You get a notification and a mail
                    when it is decided.
                  </p>
                </div>
              ) : (
                <>
                  {manualRejected ? (
                    <div className="mt-4 rounded-[2px] border border-slate-200 bg-slate-50 p-4 text-sm leading-6 text-slate-600">
                      <p className="font-medium text-slate-900">The last document was not accepted</p>
                      <p className="mt-1">{(manualRejected.lastError || "").replace(/^rejected:\s*/, "")}</p>
                    </div>
                  ) : null}
                  <ol className="mt-4 space-y-2">
                    <Step number={1}>
                      <a className="text-blue-700 hover:underline" href={`/api/domains/${domain.id}/letter`}>
                        Download the statement
                      </a>{" "}
                      for {host}. It names your account and carries a reference that belongs to this domain.
                    </Step>
                    <Step number={2}>Have it signed by a person who may authorize testing, with name, title, organisation, business email and phone.</Step>
                    <Step number={3}>Upload a scan or photo of the signed statement (PDF, PNG or JPG, at most 10 MB) with the same details.</Step>
                  </ol>
                  <form method="post" action={`/api/domains/${domain.id}/authorization`} encType="multipart/form-data" className="mt-5 grid gap-4 sm:grid-cols-2">
                    <div>
                      <Label htmlFor="signerName">Name of the signer</Label>
                      <input id="signerName" name="signerName" required maxLength={120} autoComplete="off" className={INPUT} />
                    </div>
                    <div>
                      <Label htmlFor="signerTitle">Job title</Label>
                      <input id="signerTitle" name="signerTitle" required maxLength={120} autoComplete="off" className={INPUT} />
                    </div>
                    <div>
                      <Label htmlFor="organisation">Organisation</Label>
                      <input id="organisation" name="organisation" required maxLength={160} autoComplete="off" className={INPUT} />
                    </div>
                    <div>
                      <Label htmlFor="signerEmail">Business email of the signer</Label>
                      <input id="signerEmail" name="signerEmail" type="email" required maxLength={190} autoComplete="off" className={INPUT} />
                    </div>
                    <div>
                      <Label htmlFor="signerPhone">Phone of the signer</Label>
                      <input id="signerPhone" name="signerPhone" type="tel" required maxLength={40} autoComplete="off" placeholder="+31 20 123 4567" className={INPUT} />
                    </div>
                    <div>
                      <Label htmlFor="document">Signed statement</Label>
                      <input id="document" name="document" type="file" required accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg" className={`${INPUT} py-2`} />
                    </div>
                    <label className="flex items-start gap-3 text-xs leading-5 text-slate-600 sm:col-span-2">
                      <input name="confirm" type="checkbox" required className="mt-0.5" />
                      <span>
                        I confirm that the signer may authorize security testing of {host}, and I understand that your staff will contact the signer to check this.
                      </span>
                    </label>
                    <div className="sm:col-span-2">
                      <button className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`} type="submit">
                        Upload for review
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
                Verify without proof (local development only)
              </button>
            </form>
          ) : null}
        </div>
      </div>

      <div id="remove-domain" data-remove={confirmRemove ? "confirm" : "offer"} className="border-t border-slate-200 px-5 py-4">
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Remove this domain</p>
        {!confirmRemove ? (
          <>
            <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-500">
              {`Take ${host} out of your account when you no longer need it. You are asked to confirm first. What was proven and authorized stays on file.`}
            </p>
            <Link className={`${BTN_SECONDARY} mt-3 px-4 py-2.5 text-sm`} href={`/domains?domain=${domain.id}&remove=confirm#remove-domain`}>
              Remove domain
              <Icon name="delete" size={16} />
            </Link>
          </>
        ) : openRuns.length > 0 ? (
          <div data-remove-blocked className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">
            <p>
              {`${host} cannot be removed while ${countAssessments(openRuns.length)} for it ${openRuns.length === 1 ? "is" : "are"} queued, running or waiting for a proof. Cancel ${openRuns.length === 1 ? "it" : "them"} or wait until ${openRuns.length === 1 ? "it has" : "they have"} finished, then remove the domain.`}
            </p>
            <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              {openRuns.map((run, index) => (
                <Link key={run.id} className="text-blue-700 hover:underline" href={`/assessments/${run.id}`}>
                  {openRuns.length === 1 ? "Open the assessment" : `Assessment ${index + 1}`}
                </Link>
              ))}
              <Link className="text-blue-700 hover:underline" href={`/domains?domain=${domain.id}`}>
                Keep the domain
              </Link>
            </p>
          </div>
        ) : (
          <form action={removeDomainAction} aria-label={`Remove ${host}`} className="mt-1 max-w-2xl">
            <input type="hidden" name="domainId" value={domain.id} />
            <input type="hidden" name="confirm" value="remove" />
            <p className="text-sm font-semibold text-slate-900">{`Remove ${host} from your account?`}</p>
            <p className="mt-1 text-sm leading-6 text-slate-600">
              {`The domain leaves your list and frees its place: an account can hold ${MAX_DOMAINS_PER_ACCOUNT} domains. Its verification ends now, so no new assessment can be started for it. We keep the ownership proofs and the authorization records of earlier assessments, because they show who allowed which test. You can add the domain again later and verify it once more, with a new value to publish.`}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-4">
              <button className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} type="submit">
                {`Remove ${host}`}
                <Icon name="delete" size={16} />
              </button>
              <Link className="text-sm font-medium text-blue-700 hover:underline" href={`/domains?domain=${domain.id}`}>
                Keep the domain
              </Link>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
