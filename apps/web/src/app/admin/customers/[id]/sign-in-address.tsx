import Link from "next/link";
import type { EmailChangeRequest } from "@prisma/client";
import { EMAIL_CHANGE_LIFETIME_DAYS, requestStage, type RequestStage } from "@/lib/email-change-core";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { FIELD_LABEL, INPUT, LINK, StatusChip, hrefWith, utc, type Tone } from "@/components/admin/ui";
import { applyEmailChangeAction, cancelEmailChangeAction, logEmailChangeAction } from "../actions";

// The sign-in address of an account on the customer page (S3b, src/lib/email-change.ts): the address, the
// open request with what proves each mailbox, and the last closed requests. Staff with the Ops role log a
// request for the customer, apply one whose two mailboxes are proven, or cancel one. Support reads.

export const ADDRESS_OK: Record<string, string> = {
  "email-logged":
    "The request is logged. A confirmation link went to the current address and one to the new address. Nothing changes until both are confirmed and the change is applied.",
  "email-changed":
    "The sign-in address is changed. Every session of the account has ended, the Stripe customer has the new address, and both addresses were told.",
  "email-cancelled": "The request is cancelled. Its links no longer work.",
};

export const ADDRESS_ERROR: Record<string, string> = {
  "email-invalid": "Enter one valid email address.",
  "email-same": "That is already the address of this account.",
  "email-staff": "That address is on a staff list. A customer account cannot use it. Nothing was changed.",
  "email-staff-account": "This is a staff account. Its address follows the staff lists and is changed there.",
  "email-taken": "That address belongs to another account. One address is one account, so nothing was changed.",
  "email-no-address": "This account has no address.",
  "email-undeliverable": "We do not send mail to the new address: earlier mail to it bounced or was reported as unwanted. Nothing was changed.",
  "email-reason": "Write down why, in 10 characters or more.",
  "email-confirm": "Tick the box first.",
  "email-own": "You cannot change the address of your own account here.",
  "email-not-ready": "This request cannot be applied: both mailboxes must be confirmed first, and the request must still be open.",
  "email-lapsed": `This request lapsed: it was not applied within ${EMAIL_CHANGE_LIFETIME_DAYS} days. Nothing was changed. Log a new one if the customer still wants the change.`,
  "email-changed-meanwhile": "The address of the account changed after the request was made. Nothing was changed. Log a new request.",
  "email-stripe": "Stripe did not accept the new address, so nothing was changed anywhere. Try again in a moment.",
  "email-not-open": "There is no open request to cancel.",
  "email-closing": "This account is scheduled for deletion or deleted, so its address is not changed.",
};

const STAGE: Record<RequestStage, { tone: Tone; label: string }> = {
  "waiting-both": { tone: "wait", label: "Waiting for both mailboxes" },
  "waiting-new": { tone: "wait", label: "Waiting for the new address" },
  "waiting-old": { tone: "wait", label: "Waiting for the current address" },
  ready: { tone: "busy", label: "Ready for staff" },
  lapsed: { tone: "neutral", label: "Lapsed" },
  applied: { tone: "good", label: "Applied" },
  cancelled: { tone: "neutral", label: "Cancelled" },
};

function oldProofLine(request: EmailChangeRequest): string {
  if (request.oldProof === "session") return `proven by the signed-in session that asked, ${utc(request.oldConfirmedAt)}`;
  if (request.oldConfirmedAt) return `confirmed by its link, ${utc(request.oldConfirmedAt)}`;
  return "link sent, not confirmed yet";
}

function newProofLine(request: EmailChangeRequest): string {
  return request.newConfirmedAt ? `confirmed by its link, ${utc(request.newConfirmedAt)}` : "link sent, not confirmed yet";
}

function outcomeReason(request: EmailChangeRequest): string | null {
  const outcome = request.outcome;
  if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) return null;
  const reason = (outcome as Record<string, unknown>).reason;
  return typeof reason === "string" ? reason : null;
}

export function SignInAddress({
  user,
  open,
  history,
  canRequest,
  canApply,
  canCancel,
  ownAccount,
  staffAccount,
  now,
}: {
  user: { id: string; email: string | null; emailVerified: Date | null };
  open: EmailChangeRequest | null;
  history: EmailChangeRequest[];
  canRequest: boolean;
  canApply: boolean;
  canCancel: boolean;
  ownAccount: boolean;
  staffAccount: boolean;
  now: Date;
}) {
  const stage = open ? requestStage(open, now) : null;
  return (
    <div className="px-5 py-4" data-email-change={open ? open.status : "none"}>
      <p className="text-sm text-slate-900">
        {user.email ? <span className="font-medium">{user.email}</span> : "No address"}
        <span className="text-xs text-slate-500">{user.emailVerified ? `, mailbox last proven ${utc(user.emailVerified)}` : ""}</span>
      </p>
      <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">
        A change needs proof of both mailboxes: the signed-in session that asked, or a link to the current address, and a link to the new
        address. Then staff with the Ops role apply it: the account and its Stripe customer get the new address together, every session ends,
        and issued invoices stay as they are.
      </p>

      {open && stage ? (
        <div className="mt-4 rounded-[2px] border border-slate-200 p-4" data-email-change-request={open.id}>
          <p className="flex flex-wrap items-center gap-2 text-sm text-slate-900">
            <StatusChip tone={STAGE[stage].tone}>{STAGE[stage].label}</StatusChip>
            <span className="break-all">New address: {open.newEmail}</span>
          </p>
          <dl className="mt-3 space-y-1 text-xs leading-5 text-slate-500">
            <div>
              <dt className="inline font-medium text-slate-700">Asked: </dt>
              <dd className="inline">
                {utc(open.createdAt)} by {open.requestedBy}
                {open.source === "staff" ? ", logged by staff for the customer" : ", from the customer's signed-in account"}
                {open.note ? `. Note: ${open.note}` : ""}
              </dd>
            </div>
            <div>
              <dt className="inline font-medium text-slate-700">Current address {open.oldEmail}: </dt>
              <dd className="inline">{oldProofLine(open)}</dd>
            </div>
            <div>
              <dt className="inline font-medium text-slate-700">New address: </dt>
              <dd className="inline">{newProofLine(open)}</dd>
            </div>
            <div>
              <dt className="inline font-medium text-slate-700">{stage === "lapsed" ? "Lapsed: " : "Lapses: "}</dt>
              <dd className="inline">{utc(open.expiresAt)}</dd>
            </div>
          </dl>

          {stage === "ready" && canApply && !ownAccount ? (
            <details className="mt-4">
              <summary className={`${BTN_PRIMARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>Change the address</summary>
              <form action={applyEmailChangeAction} data-apply-email-change className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
                <input type="hidden" name="requestId" value={open.id} />
                <label className="flex items-start gap-2 text-xs leading-5 text-slate-600">
                  <input type="checkbox" name="confirm" required className="mt-0.5" />
                  <span>
                    {`Change the sign-in address from ${open.oldEmail} to ${open.newEmail}. Both mailboxes are proven above. Every session of the account ends, sign-in links and report codes go to the new address, and the Stripe customer gets it too. Issued invoices stay as they are.`}
                  </span>
                </label>
                <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
                  Change the address
                </button>
              </form>
            </details>
          ) : null}

          {stage !== "applied" && stage !== "cancelled" && canCancel ? (
            <details className="mt-3">
              <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>Cancel the request</summary>
              <form action={cancelEmailChangeAction} data-cancel-email-change className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
                <input type="hidden" name="requestId" value={open.id} />
                <label className={FIELD_LABEL} htmlFor="email-change-cancel-reason">
                  Reason
                </label>
                <textarea
                  id="email-change-cancel-reason"
                  name="reason"
                  required
                  minLength={10}
                  maxLength={500}
                  rows={2}
                  placeholder="The customer did not recognise the request"
                  className={`mt-1.5 ${INPUT}`}
                />
                <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
                  <input type="checkbox" name="confirm" required className="mt-0.5" />
                  <span>Cancel this request. Its links stop working and the account keeps its address.</span>
                </label>
                <button type="submit" className={`${BTN_SECONDARY} mt-3 px-3 py-1.5 text-xs`}>
                  Cancel the request
                </button>
              </form>
            </details>
          ) : null}

          {!canApply && !canCancel ? (
            <p className="mt-3 text-xs leading-5 text-slate-500" data-role-note>
              Applying or cancelling a change of address needs the Ops role or higher.
            </p>
          ) : null}
        </div>
      ) : null}

      {staffAccount ? (
        <p className="mt-4 text-xs leading-5 text-slate-500">This is a staff account. Its address follows the staff lists and is changed there.</p>
      ) : user.email && canRequest && !ownAccount ? (
        <details className="mt-4" data-log-email-change-panel>
          <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>
            Log a change for the customer
          </summary>
          <form action={logEmailChangeAction} data-log-email-change className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
            <input type="hidden" name="userId" value={user.id} />
            <label className={FIELD_LABEL} htmlFor="email-change-new">
              New address
            </label>
            <input id="email-change-new" name="newEmail" type="email" required maxLength={190} placeholder="name@company.com" className={`mt-1.5 ${INPUT}`} />
            <label className={`mt-3 block ${FIELD_LABEL}`} htmlFor="email-change-reason">
              Why
            </label>
            <textarea
              id="email-change-reason"
              name="reason"
              required
              minLength={10}
              maxLength={500}
              rows={2}
              placeholder="The customer mailed support from the account address"
              className={`mt-1.5 ${INPUT}`}
            />
            <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
              <input type="checkbox" name="confirm" required className="mt-0.5" />
              <span>{`Mail a confirmation link to ${user.email} and to the new address. Nothing changes until both are confirmed and the change is applied. An open request is replaced.`}</span>
            </label>
            <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
              Send the links
            </button>
          </form>
        </details>
      ) : null}

      {history.length > 0 ? (
        <ul className="mt-4 space-y-1.5 text-xs leading-5 text-slate-500" data-email-change-history>
          {history.map((request) => {
            const stageOf = requestStage(request, now);
            const reason = stageOf === "cancelled" ? outcomeReason(request) : null;
            return (
              <li key={request.id} className="break-words">
                <span className="font-medium text-slate-700">{STAGE[stageOf].label}</span>
                {`: ${request.oldEmail} to ${request.newEmail}, asked ${utc(request.createdAt)}`}
                {request.decidedAt ? `, ${stageOf === "applied" ? "applied" : "closed"} ${utc(request.decidedAt)} by ${request.decidedBy || "unknown"}` : ""}
                {reason ? `. ${reason}` : ""}
              </li>
            );
          })}
        </ul>
      ) : null}

      <p className="mt-3 text-xs">
        <Link className={LINK} href={hrefWith("/admin/audit", { action: "account.email", target: `user:${user.id}` })}>
          Address history
        </Link>
      </p>
    </div>
  );
}
