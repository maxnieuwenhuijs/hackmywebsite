import Link from "next/link";
import type { AccountDeletion } from "@prisma/client";
import { BLOCKER_TEXT, COOLING_OFF_DAYS, SECURITY_RETENTION_YEARS, TAX_RETENTION_YEARS, isoDay, ruleSentence, type Blocker } from "@/lib/account-deletion-core";
import type { DeletionFacts } from "@/lib/account-deletion";
import { formatUsd } from "@/lib/pricing";
import { WAITING_FOR_APPROVAL, formatThreshold, needsSecondApprover } from "@/lib/staff-roles";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { FIELD_LABEL, INPUT, LINK, StatusChip, hrefWith, utc } from "@/components/admin/ui";
import { cancelDeletionAction, decideDeletionAction, logDeletionAction, verifyDeletionAction } from "../actions";

// The deletion of an account on the customer page (S3a, src/lib/account-deletion.ts): the open request with
// its four steps (export, checks, the decision about unused credit, the deletion itself), what still holds
// it back, and earlier requests. Staff with the Ops role act; only the Admin role overrides the refund rule.
// After a deletion the section says when it happened and until when the kept records stay.

export const DELETION_OK: Record<string, string> = {
  "deletion-logged": `The deletion is scheduled ${COOLING_OFF_DAYS} days ahead. The account address was told the date, and the customer can cancel until then by signing in.`,
  "deletion-verified": "The checks are recorded.",
  "deletion-refunded": "The decision is recorded and the unused credit went back to the card.",
  "deletion-approval": `${WAITING_FOR_APPROVAL} The refund of the unused credit waits on the payments page, and the deletion waits for it.`,
  "deletion-decided": "The decision is recorded: what is left is forfeited when the account is deleted, and the ledger records why.",
  "deletion-cancelled": "The deletion is cancelled. The account is active again.",
};

export const DELETION_ERROR: Record<string, string> = {
  "deletion-export": "Download the customer's data first: the checks come after the export.",
  "deletion-open-runs": "The account has open runs. Cancel or finish them first.",
  "deletion-mailbox": "Choose how mailbox control was verified. The signed-in session only counts when the customer asked from the account.",
  "deletion-not-verified": "Record the checks first.",
  "deletion-approval-pending": "A refund of this account waits for a second approver. Approve or reject it on the payments page first.",
  "deletion-decision": "Choose refund or forfeit.",
  "deletion-reason": "Write down why, in 10 characters or more.",
  "deletion-confirm": "Tick the box first.",
  "deletion-own": "You cannot delete your own account here.",
  "deletion-staff-account": "This is a staff account. It is taken off the staff lists, not deleted here.",
  "deletion-state": "There is no open deletion for this account.",
  "deletion-already": "A deletion is already scheduled for this account.",
  "deletion-no-address": "This account has no address to tell.",
  "deletion-deleted": "This account is already deleted.",
  "deletion-refund-failed": "The decision is recorded, but a refund to the card did not go through, so the credit is back on the account. The payments page shows why. Record the decision again once it is sorted out.",
};

const RULE_WHY: Record<string, string> = {
  refund: "by the rule",
  "below-minimum": "by the rule: below $50",
  "abuse-case": "by the rule: an open abuse case",
  nothing: "by the rule: no purchased credit left",
};

function decisionLine(deletion: AccountDeletion): string {
  const amount = deletion.refundableCents ? formatUsd(deletion.refundableCents) : "$0.00";
  const what = deletion.decision === "refund" ? `refund ${amount} to the card` : "forfeit what is left";
  const why = deletion.override ? `overriding the rule (${deletion.ruleDecision}): ${deletion.decisionReason}` : (RULE_WHY[deletion.decisionReason || ""] ?? "by the rule");
  return `Decided ${utc(deletion.decidedAt)} by ${deletion.decidedBy}: ${what}, ${why}.`;
}

function keptUntil(deletion: AccountDeletion | undefined): { tax: string | null; security: string | null } {
  const outcome = deletion?.outcome && typeof deletion.outcome === "object" && !Array.isArray(deletion.outcome) ? (deletion.outcome as Record<string, unknown>) : {};
  const day = (value: unknown) => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? isoDay(new Date(value)) : null);
  return { tax: day(outcome.taxLawUntil), security: day(outcome.securityUntil) };
}

const STEP = "text-sm font-medium text-slate-900";
const NOTE = "mt-1 text-xs leading-5 text-slate-500";

export function Deletion({
  user,
  open,
  history,
  facts,
  blockers,
  can,
  ownAccount,
  staffAccount,
  now,
}: {
  user: { id: string; email: string | null; status: string; deletedAt: Date | null };
  open: AccountDeletion | null;
  history: AccountDeletion[];
  facts: DeletionFacts | null;
  blockers: Blocker[];
  can: (action: "account.delete.request" | "account.export" | "account.delete.verify" | "account.delete.decide" | "account.delete.override" | "account.delete.cancel") => boolean;
  ownAccount: boolean;
  staffAccount: boolean;
  now: Date;
}) {
  if (user.status === "DELETED") {
    const until = keptUntil(history.find((row) => row.status === "completed"));
    return (
      <div className="px-5 py-4" data-deletion="completed">
        <p className="flex flex-wrap items-center gap-2 text-sm text-slate-900">
          <StatusChip tone="neutral">Deleted</StatusChip>
          <span>{`Deleted ${utc(user.deletedAt)}. The personal data of the account is removed.`}</span>
        </p>
        <p className={NOTE}>
          {`Kept for tax law until ${until.tax ?? `${TAX_RETENTION_YEARS} years after the deletion`}: invoices, credit notes, payments, refunds and the ledger. Kept as security records until ${until.security ?? `${SECURITY_RETENTION_YEARS} years after the deletion`}: ownership proofs and run authorizations. Audit rows and abuse tickets stay as they are.`}
        </p>
        <History rows={history} />
      </div>
    );
  }

  if (!open || !facts) {
    return (
      <div className="px-5 py-4" data-deletion="none">
        {staffAccount ? (
          <p className="text-xs leading-5 text-slate-500">This is a staff account. It is taken off the staff lists, not deleted here.</p>
        ) : user.email && can("account.delete.request") && !ownAccount ? (
          <details data-log-deletion-panel>
            <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>Log a deletion request for the customer</summary>
            <form action={logDeletionAction} data-log-deletion className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
              <input type="hidden" name="userId" value={user.id} />
              <label className={FIELD_LABEL} htmlFor="deletion-log-reason">
                Why
              </label>
              <textarea
                id="deletion-log-reason"
                name="reason"
                required
                minLength={10}
                maxLength={500}
                rows={2}
                placeholder="The customer asked by mail from the account address"
                className={`mt-1.5 ${INPUT}`}
              />
              <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
                <input type="checkbox" name="confirm" required className="mt-0.5" />
                <span>{`Schedule the deletion of ${user.email} ${COOLING_OFF_DAYS} days ahead. The account address is told the date, and the customer can cancel until then by signing in.`}</span>
              </label>
              <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
                Schedule the deletion
              </button>
            </form>
          </details>
        ) : (
          <p className="text-xs leading-5 text-slate-500">No deletion is asked for.</p>
        )}
        <History rows={history} />
      </div>
    );
  }

  const due = open.scheduledFor.getTime() <= now.getTime();
  const completing = open.status === "completing";
  const acting = open.status === "requested" && !ownAccount;
  const waiting = blockers.filter((blocker) => blocker !== "not-due");
  const refundAbove = needsSecondApprover(facts.refundableCents);
  const opposite = facts.rule.decision === "refund" ? "forfeit" : "refund";

  return (
    <div className="px-5 py-4" data-deletion={open.status}>
      <p className="flex flex-wrap items-center gap-2 text-sm text-slate-900">
        <StatusChip tone={completing ? "busy" : due ? "busy" : "wait"}>{completing ? "Being deleted now" : due ? "Due" : "Scheduled"}</StatusChip>
        <span>{`Deletion on ${isoDay(open.scheduledFor)}`}</span>
      </p>
      <p className={NOTE}>
        {`Asked ${utc(open.requestedAt)} by ${open.requestedBy}${open.source === "staff" ? ", logged by staff for the customer" : ", from the customer's signed-in account"}${open.note ? `. Note: ${open.note}` : ""}. The customer can cancel until then by signing in.`}
      </p>

      <ol className="mt-4 space-y-5">
        <li data-deletion-step="export">
          <p className={STEP}>1. The customer&apos;s data</p>
          <p className={NOTE}>
            {open.exportedAt ? `Downloaded ${utc(open.exportedAt)}. ` : "Not downloaded yet. "}
            {can("account.export") ? (
              <a className={LINK} href={`/admin/customers/${user.id}/export`}>
                Download the data (JSON)
              </a>
            ) : (
              "The export needs the Ops role or higher."
            )}
          </p>
          <p className={NOTE}>Account, domains, proofs, runs, authorizations, payments, the ledger, invoices and notifications. No findings, no report and no key material.</p>
        </li>

        <li data-deletion-step="checks">
          <p className={STEP}>2. Checks</p>
          <ul className="mt-1 space-y-0.5 text-xs leading-5 text-slate-600">
            <li>
              {`Open runs: ${facts.openRuns.length}`}
              {facts.openRuns.length ? `. ${facts.openRuns.map((run) => `${run.host} (${run.status.toLowerCase().replaceAll("_", " ")})`).join(", ")}: cancel or finish them first.` : ""}
            </li>
            <li>
              {`Abuse cases: ${facts.openTickets.length} open ticket${facts.openTickets.length === 1 ? "" : "s"}${facts.openTickets.length ? ` (${facts.openTickets.map((ticket) => ticket.reference).join(", ")})` : ""}, ${facts.openHolds} open hold${facts.openHolds === 1 ? "" : "s"}.`}
            </li>
            <li>{`Invoices: ${facts.invoices}, kept for ${TAX_RETENTION_YEARS} years.`}</li>
            <li>{`Balance: ${formatUsd(facts.balanceCents)}, of which ${formatUsd(facts.purchasedLeftCents)} purchased.`}</li>
          </ul>
          {open.verifiedAt ? (
            <p className={NOTE} data-deletion-verified>
              {`Recorded ${utc(open.verifiedAt)} by ${open.verifiedBy}: mailbox control ${open.mailboxCheck === "session" ? "by the signed-in session that asked" : "by a mail from the account address"}.`}
            </p>
          ) : null}
          {acting && can("account.delete.verify") ? (
            <details className="mt-2" open={!open.verifiedAt}>
              <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>
                {open.verifiedAt ? "Record the checks again" : "Record the checks"}
              </summary>
              <form action={verifyDeletionAction} data-verify-deletion className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
                <input type="hidden" name="deletionId" value={open.id} />
                <fieldset>
                  <legend className={FIELD_LABEL}>Mailbox control</legend>
                  {open.source === "customer" ? (
                    <label className="mt-1.5 flex items-start gap-2 text-xs leading-5 text-slate-600">
                      <input type="radio" name="mailbox" value="session" defaultChecked className="mt-0.5" />
                      <span>The customer asked from the signed-in account</span>
                    </label>
                  ) : null}
                  <label className="mt-1.5 flex items-start gap-2 text-xs leading-5 text-slate-600">
                    <input type="radio" name="mailbox" value="mail" defaultChecked={open.source !== "customer"} className="mt-0.5" />
                    <span>A mail from the account address confirmed it</span>
                  </label>
                </fieldset>
                <label className={`mt-3 block ${FIELD_LABEL}`} htmlFor="deletion-verify-note">
                  Note
                </label>
                <textarea id="deletion-verify-note" name="note" maxLength={500} rows={2} placeholder="Reply from the account address on 3 Dec" className={`mt-1.5 ${INPUT}`} />
                <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
                  <input type="checkbox" name="confirm" required className="mt-0.5" />
                  <span>I checked mailbox control, the open runs, the abuse cases and the invoices above, after downloading the data.</span>
                </label>
                <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
                  Record the checks
                </button>
              </form>
            </details>
          ) : null}
        </li>

        <li data-deletion-step="decision">
          <p className={STEP}>3. Unused credit</p>
          <p className="mt-1 text-xs leading-5 text-slate-700" data-deletion-rule={facts.rule.decision}>
            {ruleSentence(facts.rule, facts.refundableCents)}
          </p>
          {open.decidedAt ? <p className={NOTE}>{decisionLine(open)}</p> : null}
          {facts.pendingApprovals > 0 ? (
            <p className={NOTE}>
              {`${WAITING_FOR_APPROVAL} `}
              <Link className={LINK} href={hrefWith("/admin/payments", { q: user.email || undefined })}>
                The request is on the payments page
              </Link>
            </p>
          ) : null}
          {!open.verifiedAt ? (
            <p className={NOTE}>The decision comes after the checks.</p>
          ) : acting && facts.pendingApprovals === 0 ? (
            <>
              {can("account.delete.decide") ? (
                <form action={decideDeletionAction} data-decide-deletion className="mt-2 max-w-md rounded-[2px] border border-slate-200 p-4">
                  <input type="hidden" name="deletionId" value={open.id} />
                  <label className="flex items-start gap-2 text-xs leading-5 text-slate-600">
                    <input type="checkbox" name="confirm" required className="mt-0.5" />
                    <span>
                      {facts.rule.decision === "refund"
                        ? `Refund ${formatUsd(facts.refundableCents)} to the card${refundAbove ? `. Above ${formatThreshold()} a second admin approves it first.` : " now."} A top-up with an invoice gets a credit note.`
                        : "Forfeit what is left when the account is deleted. The ledger records why."}
                    </span>
                  </label>
                  <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
                    {open.decidedAt ? "Record the decision again" : "Record the decision"}
                  </button>
                </form>
              ) : (
                <p className={NOTE} data-role-note>
                  The decision needs the Ops role or higher.
                </p>
              )}
              {can("account.delete.override") ? (
                <details className="mt-2">
                  <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>Override the rule</summary>
                  <form action={decideDeletionAction} data-override-deletion className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
                    <input type="hidden" name="deletionId" value={open.id} />
                    <input type="hidden" name="override" value="on" />
                    <label className={FIELD_LABEL} htmlFor="deletion-override-decision">
                      Decision
                    </label>
                    <select id="deletion-override-decision" name="decision" defaultValue={opposite} className={`mt-1.5 ${INPUT}`}>
                      <option value="refund">Refund the purchased credit to the card</option>
                      <option value="forfeit">Forfeit the credit</option>
                    </select>
                    <label className={`mt-3 block ${FIELD_LABEL}`} htmlFor="deletion-override-reason">
                      Why
                    </label>
                    <textarea
                      id="deletion-override-reason"
                      name="reason"
                      required
                      minLength={10}
                      maxLength={500}
                      rows={2}
                      placeholder="The abuse case is a false positive"
                      className={`mt-1.5 ${INPUT}`}
                    />
                    <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
                      <input type="checkbox" name="confirm" required className="mt-0.5" />
                      <span>{`As the owner, decide this case against the rule. The reason goes into the audit log, and a refund above ${formatThreshold()} still waits for a second admin.`}</span>
                    </label>
                    <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
                      Record the override
                    </button>
                  </form>
                </details>
              ) : null}
            </>
          ) : null}
        </li>

        <li data-deletion-step="completion">
          <p className={STEP}>4. The deletion</p>
          <p className={NOTE}>
            {`The accounts job deletes the account after ${isoDay(open.scheduledFor)}, once nothing holds it back: sessions end, domains, runs, reports with their files and report keys are deleted, the wallet goes to zero and the account keeps no personal data. Invoices, credit notes, payments, refunds and the ledger stay ${TAX_RETENTION_YEARS} years for tax law; ownership proofs, run authorizations, audit rows and abuse records stay ${SECURITY_RETENTION_YEARS} years.`}
          </p>
          {waiting.length ? (
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs leading-5 text-slate-600" data-deletion-waiting>
              {waiting.map((blocker) => (
                <li key={blocker}>{BLOCKER_TEXT[blocker]}</li>
              ))}
            </ul>
          ) : (
            <p className={NOTE}>{due ? "Nothing holds it back: the next run of the job deletes it." : "Nothing holds it back but the date."}</p>
          )}
        </li>
      </ol>

      {acting && can("account.delete.cancel") ? (
        <details className="mt-5">
          <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>Cancel the deletion</summary>
          <form action={cancelDeletionAction} data-cancel-deletion className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
            <input type="hidden" name="deletionId" value={open.id} />
            <label className={FIELD_LABEL} htmlFor="deletion-cancel-reason">
              Reason
            </label>
            <textarea id="deletion-cancel-reason" name="reason" required minLength={10} maxLength={500} rows={2} placeholder="The customer changed their mind by phone" className={`mt-1.5 ${INPUT}`} />
            <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
              <input type="checkbox" name="confirm" required className="mt-0.5" />
              <span>Cancel the deletion. The account is active again, and a refund that waits for a second approver is withdrawn.</span>
            </label>
            <button type="submit" className={`${BTN_SECONDARY} mt-3 px-3 py-1.5 text-xs`}>
              Cancel the deletion
            </button>
          </form>
        </details>
      ) : !acting || !can("account.delete.verify") ? (
        <p className={`${NOTE} mt-4`} data-role-note>
          {ownAccount ? "This is your own account: another member of staff handles its deletion." : completing ? "The deletion is being carried out." : "The steps of a deletion need the Ops role or higher."}
        </p>
      ) : null}

      <History rows={history} />
    </div>
  );
}

function History({ rows }: { rows: AccountDeletion[] }) {
  const closed = rows.filter((row) => row.status === "cancelled");
  if (!closed.length) return null;
  return (
    <ul className="mt-4 space-y-1 text-xs leading-5 text-slate-500" data-deletion-history>
      {closed.map((row) => (
        <li key={row.id}>{`Deletion asked ${utc(row.requestedAt)} by ${row.requestedBy}, cancelled ${utc(row.cancelledAt)} by ${row.cancelledBy || "unknown"}.`}</li>
      ))}
    </ul>
  );
}
