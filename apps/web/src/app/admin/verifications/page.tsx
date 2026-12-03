import Link from "next/link";
import type { AuditLog, DomainVerification, OwnershipProof } from "@prisma/client";
import { StateChip, formatMoment } from "@/app/(portal)/domains/ui";
import { Icon } from "@/components/icon";
import { requireAdmin, staffCan } from "@/lib/authz";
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
  methodLabel,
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
  STATEMENT_VALIDITY,
  STATEMENT_VERSION,
} from "@/lib/verification-core";
import { manualEvidence, manualState, requestStatementVersion } from "@/lib/verification-manual";
import { approveRequestAction, mailboxLiftAction, mailboxSwitchAction, recheckDomainAction, rejectRequestAction, revokeDomainAction } from "./actions";

export const dynamic = "force-dynamic";

const DONE: Record<string, string> = {
  approved: "Signed authorization approved. The domain is verified, runs that waited for this proof are back in the queue, and the customer was told.",
  rejected: "Signed authorization rejected. The customer was told why.",
  revoked: "Verification withdrawn. The proof stays on record as revoked. Waiting runs for this domain are cancelled and running ones are told to stop, all at no charge. The customer was told.",
  rechecked: "Re-check done. The result is recorded below.",
  "mailbox-off": "Mailbox codes for this host are switched off, in every account. Codes that were open are closed. Only staff can switch them on again.",
  "mailbox-on": "Mailbox codes for this host are switched on again.",
  "mailbox-lifted": "The pause is lifted. Wrong codes of the last 24 hours still count, so the next wrong code pauses mailbox codes again.",
};

function idList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string").slice(0, 20) : [];
}

const ERRORS: Record<string, string> = {
  missing: "That request or domain does not exist.",
  decided: "That request was already decided.",
  self: "You cannot decide on a request from your own account. Ask another member of staff.",
  channel: "Choose how you checked this request: the channel through which you reached the signer, or that the document alone decided it.",
  note: "Write a note of at least 10 characters.",
  host: "This hostname is no longer accepted as a target.",
  private: "This host points at a private or reserved address right now, so it cannot be approved. Reject the request and tell the customer why.",
  lookup: "The DNS lookup for this host failed just now. Nothing was decided. Try again in a minute.",
  "not-verified": "This domain is not verified, so there is nothing to withdraw.",
  reason: "Give a reason of at least 5 characters.",
};

const TH = "px-4 py-3";
const TD = "px-4 py-3 align-top";
const TEXTAREA = "mt-1.5 w-full rounded-[2px] border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-blue-700";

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
  // Every role reads the proofs; decisions, re-checks, withdrawals and the mailbox switch need Ops (S3d).
  const can = staffCan(admin.role);
  const decide = can("domain.approve");
  const params = await searchParams;
  const one = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : undefined);
  const q = (one("q") || "").trim().toLowerCase().slice(0, 120);
  const now = new Date();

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

  const requestEvidence = request ? manualEvidence(request) : null;
  const requestVersion = requestStatementVersion(requestEvidence);
  const lastRecheck = trail.find((row) => row.action === "domain.recheck");
  const done = one("done") ? DONE[one("done") as string] : null;
  const error = one("error") ? ERRORS[one("error") as string] ?? "That did not work." : null;

  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Verifications</h1>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
        Ownership proofs behind every run. Every proof is kept with its evidence, account, address and time. Review signed authorizations here, re-check a proof,
        or withdraw one.
      </p>

      {error ? <Message tone="error">{error}</Message> : null}
      {!error && done ? <Message tone="ok">{done}</Message> : null}
      {decide ? null : (
        <p data-role-note className="mt-6 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white px-4 py-3 text-xs leading-5 text-slate-600">
          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300" aria-hidden="true" />
          <span>
            You are signed in with the {STAFF_ROLE_LABELS[admin.role]} role, which reads this page. Approving or rejecting a signed authorization, re-checking or withdrawing a
            proof and switching mailbox codes need the Ops role or higher.
          </span>
        </p>
      )}

      {request && requestEvidence ? (
        <section aria-label="Signed authorization review" className="mt-6 rounded-[2px] border border-slate-200 bg-white">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Signed authorization</p>
              <h2 className="mt-1 break-all text-lg font-semibold text-slate-900">{request.domain.hostname}</h2>
              <p className="mt-1 text-sm text-slate-500">
                Requested by {request.domain.user.email} on {formatMoment(request.createdAt)}
              </p>
            </div>
            <StateChip state={manualState(request) === "open" ? "review" : manualState(request) === "approved" ? "verified" : "rejected"} />
          </div>
          <div className="grid gap-6 px-5 py-4 lg:grid-cols-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Signer</p>
              <dl className="mt-3 space-y-2 text-sm">
                <Fact label="Name">{requestEvidence.signer.name}</Fact>
                <Fact label="Title">{requestEvidence.signer.title}</Fact>
                <Fact label="Organisation">{requestEvidence.signer.organisation}</Fact>
                <Fact label="Business email">{requestEvidence.signer.email}</Fact>
                <Fact label="Phone">{requestEvidence.signer.phone}</Fact>
              </dl>
              <p className="mt-4 text-xs leading-5 text-slate-500">
                These details come from the requester. Confirm the signer through a channel you found yourself: a published phone number or a role address of the
                organisation. Do not rely on the contact details above alone.
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Document</p>
              <dl className="mt-3 space-y-2 text-sm">
                <Fact label="File">
                  <a className="text-blue-700 hover:underline" href={`/admin/verifications/${request.id}/document`}>
                    {requestEvidence.document.fileName}
                  </a>{" "}
                  ({requestEvidence.document.contentType}, {fileSize(requestEvidence.document.bytes)})
                </Fact>
                <Fact label="SHA-256">{requestEvidence.document.sha256}</Fact>
                <Fact label="Must name">
                  {request.domain.hostname}, account {requestEvidence.accountEmail}, reference {publishInfo(request.domain).value}
                </Fact>
                <Fact label="Statement">
                  <span data-testid="statement-version">{`Version ${requestVersion}: valid for ${STATEMENT_VALIDITY[requestVersion]}.`}</span>
                </Fact>
                <Fact label="Uploaded from">
                  {request.ip || "unknown address"} · {request.userAgent || "unknown browser"}
                </Fact>
              </dl>
              <p className="mt-4 text-xs leading-5 text-slate-500">
                {requestVersion === STATEMENT_VERSION
                  ? `The document must carry the line "Statement version: ${STATEMENT_VERSION}". A statement without that line is the older text, which counts from the date of signature: reject it and ask for the current statement.`
                  : "This request is from before the statement had versions. Its words count the 90 days from the date of signature, so an approval is valid for 90 days from the day of the upload, the closest date to the signature that we hold."}
              </p>
            </div>
          </div>

          {manualState(request) === "open" && decide ? (
            <div className="grid gap-6 border-t border-slate-200 px-5 py-4 lg:grid-cols-2">
              <form action={approveRequestAction}>
                <input type="hidden" name="requestId" value={request.id} />
                <p className="text-sm font-semibold text-slate-900">Approve</p>
                <label className="mt-3 block text-xs font-medium text-slate-700" htmlFor="channel">
                  How did you confirm the signer?
                </label>
                <select id="channel" name="channel" required defaultValue="" className={TEXTAREA}>
                  <option value="" disabled>
                    Choose a channel
                  </option>
                  {Object.entries(REVIEW_CHANNELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                <label className="mt-3 block text-xs font-medium text-slate-700" htmlFor="approve-note">
                  Note: who you reached, on which number or address, and what they confirmed
                </label>
                <textarea id="approve-note" name="note" required minLength={10} maxLength={2000} rows={4} className={TEXTAREA} />
                <button className={`${BTN_PRIMARY} mt-3 px-4 py-2.5 text-sm`} type="submit">
                  Approve for 90 days
                  <Icon name="check" size={16} />
                </button>
              </form>
              <form action={rejectRequestAction}>
                <input type="hidden" name="requestId" value={request.id} />
                <p className="text-sm font-semibold text-slate-900">Reject</p>
                <label className="mt-3 block text-xs font-medium text-slate-700" htmlFor="reject-channel">
                  How did you check this request?
                </label>
                <select id="reject-channel" name="channel" required defaultValue="" className={TEXTAREA}>
                  <option value="" disabled>
                    Choose what you did
                  </option>
                  {Object.entries(REJECTION_CHANNELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                <label className="mt-3 block text-xs font-medium text-slate-700" htmlFor="reject-note">
                  Reason. The customer reads this text.
                </label>
                <textarea id="reject-note" name="note" required minLength={10} maxLength={2000} rows={4} className={TEXTAREA} />
                <button className={`${BTN_SECONDARY} mt-3 px-4 py-2.5 text-sm`} type="submit">
                  Reject
                  <Icon name="close" size={16} />
                </button>
              </form>
            </div>
          ) : manualState(request) === "open" ? (
            <div className="border-t border-slate-200 px-5 py-4 text-sm leading-6 text-slate-600">Waiting for a decision by staff with the Ops role or higher.</div>
          ) : (
            <div className="border-t border-slate-200 px-5 py-4 text-sm leading-6 text-slate-600">
              {requestEvidence.review
                ? `${requestEvidence.review.decision === "approved" ? "Approved" : "Rejected"} by ${requestEvidence.review.by} on ${formatMoment(new Date(requestEvidence.review.at))}. ${requestEvidence.review.channel ? `${requestEvidence.review.decision === "approved" ? "Confirmed by" : "Checked by"}: ${requestEvidence.review.channel}. ` : ""}Note: ${requestEvidence.review.note}`
                : `This request was closed without a decision by staff. ${(request.lastError || "").replace(/^(rejected|closed):\s*/, "")}`}
            </div>
          )}
        </section>
      ) : null}

      {detail ? (
        <section aria-label="Proof record" className="mt-6 rounded-[2px] border border-slate-200 bg-white">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Proof record</p>
              <h2 className="mt-1 break-all text-lg font-semibold text-slate-900">{detail.hostname}</h2>
              <p className="mt-1 text-sm text-slate-500">
                {detail.user.email} · {detail.verifiedMethod ? methodLabel(detail.verifiedMethod) : "no proof yet"}
                {detail.expiresAt ? ` · valid until ${formatDay(detail.expiresAt)}` : ""}
              </p>
              {idList((detail.evidence as { cancelledRuns?: unknown } | null)?.cancelledRuns).length > 0 ? (
                <p data-testid="cancelled-runs" className="mt-1 text-sm text-slate-500">
                  {`Runs cancelled or told to stop at the withdrawal: ${idList((detail.evidence as { cancelledRuns?: unknown } | null)?.cancelledRuns).join(", ")}`}
                </p>
              ) : null}
              {idList((detail.evidence as { resumedRuns?: unknown } | null)?.resumedRuns).length > 0 ? (
                <p data-testid="resumed-runs" className="mt-1 text-sm text-slate-500">
                  {`Runs put back in the queue by the last proof: ${idList((detail.evidence as { resumedRuns?: unknown } | null)?.resumedRuns).join(", ")}`}
                </p>
              ) : null}
              {detailRemoved ? (
                <p data-testid="removed-note" className="mt-1 text-sm text-slate-500">
                  {`Removed from the account by ${detailRemoved.removedBy || "the customer"} on ${detailRemoved.removedAt ? formatMoment(new Date(detailRemoved.removedAt)) : "an unknown date"}. The customer no longer sees this domain. The proofs, attempts and uploads below are kept.`}
                </p>
              ) : null}
              {alsoHeldBy.length > 0 ? (
                <p data-testid="also-held-by" className="mt-1 text-sm text-slate-500">
                  {`Also verified by ${alsoHeldBy.length === 1 ? "another account" : `${alsoHeldBy.length} other accounts`}: ${alsoHeldBy.map((other) => `${other.user.email} (${methodLabel(other.verifiedMethod)})`).join(", ")}.`}
                </p>
              ) : null}
            </div>
            <StateChip state={detailRemoved ? "removed" : domainState(detail, now)} />
          </div>

          <div className="grid gap-6 border-b border-slate-200 px-5 py-4 lg:grid-cols-2">
            <div>
              <p className="text-sm font-semibold text-slate-900">Re-check now</p>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                The same check a run start does. For every method the host and its www form must not point at a private or reserved address. DNS, file and meta
                proofs are then looked up on the internet; role-mailbox and signed-authorization proofs are checked for status and date.
              </p>
              {can("domain.recheck") ? (
                <form action={recheckDomainAction} className="mt-3">
                  <input type="hidden" name="domainId" value={detail.id} />
                  <button className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} type="submit">
                    Re-check now
                    <Icon name="sync" size={16} />
                  </button>
                </form>
              ) : null}
              {lastRecheck ? (
                <div className="mt-3" data-testid="last-recheck">
                  <p className="text-xs text-slate-500">
                    Last re-check by {lastRecheck.actor} on {formatMoment(lastRecheck.createdAt)}
                  </p>
                  <Json value={(lastRecheck.meta as { result?: unknown } | null)?.result ?? null} />
                </div>
              ) : null}
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900">Withdraw the verification</p>
              {domainState(detail, now) === "verified" && can("domain.revoke") ? (
                <form action={revokeDomainAction} className="mt-1">
                  <input type="hidden" name="domainId" value={detail.id} />
                  <label className="block text-xs leading-5 text-slate-500" htmlFor="reason">
                    The proof stays on record as revoked, the publish value changes and the customer is told. The customer reads this reason.
                  </label>
                  <textarea id="reason" name="reason" required minLength={5} maxLength={1000} rows={3} className={TEXTAREA} />
                  <button className={`${BTN_SECONDARY} mt-3 px-4 py-2.5 text-sm`} type="submit">
                    Withdraw
                    <Icon name="block" size={16} />
                  </button>
                </form>
              ) : domainState(detail, now) === "verified" ? (
                <p className="mt-1 text-xs leading-5 text-slate-500">Withdrawing a verification needs the Ops role or higher.</p>
              ) : (
                <p className="mt-1 text-xs leading-5 text-slate-500">Only a verified domain can be withdrawn.</p>
              )}
            </div>
          </div>

          {detailMailbox ? (
            <div data-testid="mailbox-guard" className="border-b border-slate-200 px-5 py-4">
              <p className="text-sm font-semibold text-slate-900">Mailbox codes for this host</p>
              <p data-testid="mailbox-state" className="mt-1 max-w-3xl text-xs leading-5 text-slate-500">
                {detailMailbox.off
                  ? `Switched off by ${detailMailbox.off.by === "staff" ? "staff" : "a verified owner"} (${detailMailbox.off.actor}) on ${formatMoment(detailMailbox.off.since)}${detailMailbox.off.reason ? `. Reason: ${detailMailbox.off.reason}` : ""}. No code is sent or accepted for ${detail.hostname}, in any account.`
                  : detailMailbox.paused
                    ? `Paused until ${formatMoment(detailMailbox.paused.until)}, pause ${detailMailbox.paused.number} within 24 hours${detailMailbox.paused.long ? ", which lasts 24 hours" : ""}. No code is sent or accepted for ${detail.hostname} until then, in any account. Who entered the wrong codes is in the audit trail below.`
                    : `On. ${MAILBOX_WRONG_TRIES_PER_DAY} wrong codes for the host within 24 hours, in any account, pause them for ${MAILBOX_PAUSE_MINUTES} minutes; a third pause within 24 hours lasts ${MAILBOX_LONG_PAUSE_HOURS} hours and opens a ticket.`}
              </p>
              {can("domain.mailbox.switch") ? (
                <div className="mt-3 grid gap-6 lg:grid-cols-2">
                  <form action={mailboxSwitchAction}>
                    <input type="hidden" name="domainId" value={detail.id} />
                    <input type="hidden" name="switch" value={detailMailbox.off ? "on" : "off"} />
                    <label className="block text-xs leading-5 text-slate-500" htmlFor="mailbox-switch-reason">
                      {detailMailbox.off
                        ? "Switch them on again for every account that holds this host. The reason is kept in the audit trail."
                        : "Switch them off for every account that holds this host, for example when a verified owner asks or after a review. Open codes are closed. Only staff can switch them on again. The reason is kept in the audit trail."}
                    </label>
                    <textarea id="mailbox-switch-reason" name="mailboxReason" required minLength={5} maxLength={1000} rows={2} className={TEXTAREA} />
                    <button className={`${BTN_SECONDARY} mt-3 px-4 py-2.5 text-sm`} type="submit">
                      {detailMailbox.off ? "Switch mailbox codes on" : "Switch mailbox codes off"}
                      <Icon name={detailMailbox.off ? "toggle_on" : "toggle_off"} size={16} />
                    </button>
                  </form>
                  {detailMailbox.paused && !detailMailbox.off ? (
                    <form action={mailboxLiftAction}>
                      <input type="hidden" name="domainId" value={detail.id} />
                      <label className="block text-xs leading-5 text-slate-500" htmlFor="mailbox-lift-reason">
                        End the pause now. Wrong codes of the last 24 hours still count, so the next wrong code pauses mailbox codes again. The reason is kept in the
                        audit trail.
                      </label>
                      <textarea id="mailbox-lift-reason" name="mailboxReason" required minLength={5} maxLength={1000} rows={2} className={TEXTAREA} />
                      <button className={`${BTN_SECONDARY} mt-3 px-4 py-2.5 text-sm`} type="submit">
                        Lift the pause
                        <Icon name="lock_open" size={16} />
                      </button>
                    </form>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="border-b border-slate-200 px-5 py-4">
            <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Proofs ({proofs.length})</p>
            {proofs.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">No proof has been recorded for this domain.</p>
            ) : (
              proofs.map((proof) => (
                <article key={proof.id} data-proof={proof.id} className="mt-4 rounded-[2px] border border-slate-200 p-4">
                  <p className="text-sm font-semibold text-slate-900">
                    {methodLabel(proof.method)} · {formatMoment(proof.verifiedAt)}
                    {proof.revokedAt ? " · revoked" : proof.validUntil <= now ? " · expired" : ""}
                  </p>
                  <dl className="mt-3 space-y-2 text-sm">
                    <Fact label="Proof id">{proof.id}</Fact>
                    <Fact label="Account">{proof.accountEmail}</Fact>
                    <Fact label="Address">{proof.ip || "not recorded"}</Fact>
                    <Fact label="User agent">{proof.userAgent || "not recorded"}</Fact>
                    <Fact label="Valid until">{formatMoment(proof.validUntil)}</Fact>
                    <Fact label="Evidence hash">{proof.evidenceHash}</Fact>
                    {proof.revokedAt ? (
                      <Fact label="Revoked">
                        {formatMoment(proof.revokedAt)} by {proof.revokedBy}: {proof.revokedReason}
                      </Fact>
                    ) : null}
                  </dl>
                  <p className="mt-4 text-xs font-medium text-slate-700">Scope</p>
                  <Json value={proof.scope} />
                  <p className="mt-4 text-xs font-medium text-slate-700">Evidence</p>
                  <Json value={proof.evidence} />
                </article>
              ))
            )}
          </div>

          <div className="grid gap-6 px-5 py-4 lg:grid-cols-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Attempts</p>
              {attempts.length === 0 ? (
                <p className="mt-3 text-sm text-slate-500">None.</p>
              ) : (
                <ul className="mt-3 divide-y divide-slate-100 text-xs text-slate-600">
                  {attempts.map((attempt) => (
                    <li key={attempt.id} className="py-2">
                      <span className="font-medium text-slate-900">{methodLabel(attempt.method)}</span> · {formatMoment(attempt.createdAt)} · {attempt.attempts} tr
                      {attempt.attempts === 1 ? "y" : "ies"} · {attempt.verifiedAt ? "succeeded" : attempt.usedAt ? "closed" : "open"}
                      {attempt.method === "manual" ? (
                        <>
                          {" · "}
                          <Link className="text-blue-700 hover:underline" href={`/admin/verifications?request=${attempt.id}`}>
                            open request
                          </Link>
                        </>
                      ) : null}
                      {attempt.lastError ? <span className="block text-slate-500">{attempt.lastError}</span> : null}
                      <span className="block text-slate-400">{attempt.ip || "no address"}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Audit trail</p>
              {trail.length === 0 ? (
                <p className="mt-3 text-sm text-slate-500">None.</p>
              ) : (
                <ul className="mt-3 divide-y divide-slate-100 text-xs text-slate-600">
                  {trail.map((row) => (
                    <li key={row.id} className="py-2">
                      <span className="font-mono text-slate-900">{row.action}</span> · {row.actor} · {formatMoment(row.createdAt)}
                      <span className="block text-slate-400">{row.ip || "no address"}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>
      ) : null}

      <section aria-label="Waiting for review" className="mt-8">
        <h2 className="text-sm font-semibold text-slate-900">Signed authorizations waiting for review ({waiting.length})</h2>
        {waiting.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">Nothing is waiting.</p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-[2px] border border-slate-200 bg-white">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                <tr>
                  <th className={TH}>Domain</th>
                  <th className={TH}>Customer</th>
                  <th className={TH}>Signer</th>
                  <th className={TH}>Uploaded</th>
                  <th className={TH}>Review</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {waiting.map((row) => {
                  const evidence = manualEvidence(row);
                  return (
                    <tr key={row.id}>
                      <td className={`${TD} font-mono text-xs text-slate-800`}>{row.domain.hostname}</td>
                      <td className={`${TD} text-xs text-slate-600`}>{row.domain.user.email}</td>
                      <td className={`${TD} text-xs text-slate-600`}>{evidence ? `${evidence.signer.name}, ${evidence.signer.organisation}` : "unreadable"}</td>
                      <td className={`${TD} text-xs text-slate-500`}>{formatMoment(row.createdAt)}</td>
                      <td className={TD}>
                        <Link className="text-xs font-medium text-blue-700 hover:underline" href={`/admin/verifications?request=${row.id}`}>
                          Review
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

      <section aria-label="Mailbox codes paused or switched off" className="mt-8">
        <h2 className="text-sm font-semibold text-slate-900">Mailbox codes paused or switched off ({guards.length})</h2>
        <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">
          {`${MAILBOX_WRONG_TRIES_PER_DAY} wrong codes for a host within 24 hours, over all codes and accounts, pause its mailbox codes for ${MAILBOX_PAUSE_MINUTES} minutes. While that count stands every further wrong code pauses them again, and a third pause within 24 hours lasts ${MAILBOX_LONG_PAUSE_HOURS} hours and opens a ticket. Only a verified owner or staff switch them off. The other four methods keep working throughout.`}
        </p>
        {guards.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">Mailbox codes are on for every host.</p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-[2px] border border-slate-200 bg-white">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                <tr>
                  <th className={TH}>Host</th>
                  <th className={TH}>State</th>
                  <th className={TH}>Since</th>
                  <th className={TH}>Details</th>
                  <th className={TH}>Record</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {guards.map((guard) => {
                  const since = guard.off?.since ?? guard.paused?.since ?? null;
                  return (
                    <tr key={guard.hostname} data-mailbox-guard={guard.hostname}>
                      <td className={`${TD} font-mono text-xs text-slate-800`}>{guard.hostname}</td>
                      <td className={`${TD} text-xs text-slate-600`}>
                        {guard.off ? `Switched off by ${guard.off.by === "staff" ? "staff" : "an owner"}` : guard.paused?.long ? "Paused for 24 hours" : "Paused"}
                      </td>
                      <td className={`${TD} text-xs text-slate-500`}>{since ? formatMoment(since) : "unknown"}</td>
                      <td className={`${TD} text-xs text-slate-600`}>
                        {guard.off
                          ? `${guard.off.actor}${guard.off.reason ? `: ${guard.off.reason}` : ""}`
                          : guard.paused
                            ? `Until ${formatMoment(guard.paused.until)}, pause ${guard.paused.number} within 24 hours`
                            : ""}
                      </td>
                      <td className={TD}>
                        {guard.domainId ? (
                          <Link className="text-xs font-medium text-blue-700 hover:underline" href={`/admin/verifications?domain=${guard.domainId}`}>
                            Evidence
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

      <section aria-label="Hosts verified by more than one account" className="mt-8">
        <h2 className="text-sm font-semibold text-slate-900">Hosts verified by more than one account ({shared.length})</h2>
        <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">
          Allowed: an agency and its client can both hold a proof for the same site. Each account proved control on its own. Look here when a notice names a site
          and you need to know who can order tests for it.
        </p>
        {shared.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">No host is verified by two accounts at the moment.</p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-[2px] border border-slate-200 bg-white">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                <tr>
                  <th className={TH}>Host</th>
                  <th className={TH}>Account</th>
                  <th className={TH}>Method</th>
                  <th className={TH}>Verified</th>
                  <th className={TH}>Valid until</th>
                  <th className={TH}>Record</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shared.flatMap((host) =>
                  host.holders.map((holder) => (
                    <tr key={holder.id} data-shared-host={host.hostname}>
                      <td className={`${TD} font-mono text-xs text-slate-800`}>{host.hostname}</td>
                      <td className={`${TD} text-xs text-slate-600`}>{holder.user.email}</td>
                      <td className={`${TD} text-xs text-slate-600`}>{methodLabel(holder.verifiedMethod)}</td>
                      <td className={`${TD} text-xs text-slate-500`}>{holder.verifiedAt ? formatMoment(holder.verifiedAt) : "unknown"}</td>
                      <td className={`${TD} text-xs text-slate-500`}>{holder.expiresAt ? formatDay(holder.expiresAt) : "unknown"}</td>
                      <td className={TD}>
                        <Link className="text-xs font-medium text-blue-700 hover:underline" href={`/admin/verifications?domain=${holder.id}`}>
                          Evidence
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

      <section aria-label="Domains" className="mt-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-900">{q ? `Domains matching "${q}"` : "Domains, most recently changed first"}</h2>
          <form method="get" action="/admin/verifications" className="flex gap-2">
            <input name="q" defaultValue={q} placeholder="Hostname or customer email" aria-label="Search domains" className="w-64 rounded-[2px] border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-blue-700" />
            <button className={`${BTN_SECONDARY} px-3 py-2 text-sm`} type="submit">
              Search
            </button>
          </form>
        </div>
        <div className="mt-3 overflow-x-auto rounded-[2px] border border-slate-200 bg-white">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
              <tr>
                <th className={TH}>Domain</th>
                <th className={TH}>Customer</th>
                <th className={TH}>Method</th>
                <th className={TH}>Status</th>
                <th className={TH}>Valid until</th>
                <th className={TH}>Record</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {domains.length === 0 ? (
                <tr>
                  <td className={`${TD} text-sm text-slate-500`} colSpan={6}>
                    No domains found.
                  </td>
                </tr>
              ) : (
                domains.map((domain) => (
                  <tr key={domain.id}>
                    <td className={`${TD} font-mono text-xs text-slate-800`}>{domain.hostname}</td>
                    <td className={`${TD} text-xs text-slate-600`}>{domain.user.email}</td>
                    <td className={`${TD} text-xs text-slate-600`}>{domain.verifiedMethod ? methodLabel(domain.verifiedMethod) : "none"}</td>
                    <td className={TD}>
                      <StateChip state={isRemovedDomain(domain) ? "removed" : domainState(domain, now)} />
                    </td>
                    <td className={`${TD} text-xs text-slate-500`}>{domain.expiresAt ? formatDay(domain.expiresAt) : "not verified"}</td>
                    <td className={TD}>
                      <Link className="text-xs font-medium text-blue-700 hover:underline" href={`/admin/verifications?domain=${domain.id}`}>
                        Evidence
                      </Link>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
