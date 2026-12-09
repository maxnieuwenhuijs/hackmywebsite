import Link from "next/link";
import type { AccountDeletion } from "@prisma/client";
import { COOLING_OFF_DAYS, REFUND_MINIMUM_CENTS, SECURITY_RETENTION_YEARS, TAX_RETENTION_YEARS, isoDay, type Blocker, type RuleOutcome } from "@/lib/account-deletion-core";
import type { DeletionFacts } from "@/lib/account-deletion";
import { formatEur } from "@/lib/pricing";
import { formatThreshold, needsSecondApprover } from "@/lib/staff-roles";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { codeLabel, codeMessages } from "@/components/admin/i18n";
import { FIELD_LABEL, HelpLine, INPUT, LINK, MoreInfo, StatusChip, hrefWith, utc } from "@/components/admin/ui";
import { cancelDeletionAction, decideDeletionAction, logDeletionAction, verifyDeletionAction } from "../actions";

// The deletion of an account on the customer page (S3a, src/lib/account-deletion.ts): the open request with
// its four steps (export, checks, the decision about unused credit, the deletion itself), what still holds
// it back, and earlier requests. Staff with the Ops role act; only the Admin role overrides the refund rule.
// After a deletion the section says when it happened and until when the kept records stay.
//
// The rule's outcome and what holds a deletion back are said in the reader's language here
// (admin.deletion.rule and .blocker), with the same English as ruleSentence and BLOCKER_TEXT in
// src/lib/account-deletion-core.ts.

// The ?ok= and ?error= codes the actions send back to this section (actions.ts). Their messages are under
// admin.deletion.ok and .error.
const OK_CODES = ["deletion-logged", "deletion-verified", "deletion-refunded", "deletion-approval", "deletion-decided", "deletion-cancelled"] as const;
const ERROR_CODES = [
  "deletion-export",
  "deletion-open-runs",
  "deletion-mailbox",
  "deletion-not-verified",
  "deletion-approval-pending",
  "deletion-decision",
  "deletion-reason",
  "deletion-confirm",
  "deletion-own",
  "deletion-staff-account",
  "deletion-state",
  "deletion-already",
  "deletion-no-address",
  "deletion-deleted",
  "deletion-refund-failed",
] as const;

/** The messages of this section's ?ok= and ?error= codes, in the reader's language. */
export async function deletionMessages(): Promise<{ ok: Record<string, string>; error: Record<string, string> }> {
  const t = await getT("admin.deletion");
  return {
    ok: codeMessages(t, "ok", OK_CODES, { days: COOLING_OFF_DAYS }),
    error: codeMessages(t, "error", ERROR_CODES),
  };
}

/** The refund rule's outcome as staff read it (the same English as ruleSentence in the core). */
function ruleLine(t: Translate, rule: RuleOutcome, refundableCents: number): string {
  const values = { amount: formatEur(refundableCents), minimum: formatEur(REFUND_MINIMUM_CENTS) };
  if (rule.why === "refund") return t("rule.refund", values);
  if (rule.why === "below-minimum") return t("rule.belowMinimum", values);
  if (rule.why === "abuse-case") return t("rule.abuseCase", values);
  return t("rule.nothing");
}

/** Why the credit went the way it did, for a decision by the rule. */
function ruleWhy(t: Translate, why: string | null): string {
  if (why === "below-minimum") return t("why.belowMinimum", { minimum: `€${REFUND_MINIMUM_CENTS / 100}` });
  if (why === "abuse-case") return t("why.abuseCase");
  if (why === "nothing") return t("why.nothing");
  return t("why.rule");
}

function decisionLine(t: Translate, deletion: AccountDeletion): string {
  const amount = formatEur(deletion.refundableCents || 0);
  const what = deletion.decision === "refund" ? t("decision.refund", { amount }) : t("decision.forfeit");
  const why = deletion.override
    ? t("decision.override", { rule: codeLabel(t, "ruleName", deletion.ruleDecision || ""), reason: deletion.decisionReason || "" })
    : ruleWhy(t, deletion.decisionReason);
  return t("decision.line", { date: utc(deletion.decidedAt), who: deletion.decidedBy || "", what, why });
}

function keptUntil(deletion: AccountDeletion | undefined): { tax: string | null; security: string | null } {
  const outcome = deletion?.outcome && typeof deletion.outcome === "object" && !Array.isArray(deletion.outcome) ? (deletion.outcome as Record<string, unknown>) : {};
  const day = (value: unknown) => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? isoDay(new Date(value)) : null);
  return { tax: day(outcome.taxLawUntil), security: day(outcome.securityUntil) };
}

const STEP = "text-sm font-medium text-slate-900";
const NOTE = "mt-1 text-xs leading-5 text-slate-500";

export async function Deletion({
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
  const t = await getT("admin.deletion");
  const tc = await getT("admin.common");
  const te = await getT("admin.enums");

  if (user.status === "DELETED") {
    const until = keptUntil(history.find((row) => row.status === "completed"));
    return (
      <div className="px-5 py-4" data-deletion="completed">
        <p className="flex flex-wrap items-center gap-2 text-sm text-slate-900">
          <StatusChip tone="neutral">{t("completed.chip")}</StatusChip>
          <span>{t("completed.line", { date: utc(user.deletedAt, tc("notSet")) })}</span>
        </p>
        <p className={NOTE}>
          {t("completed.kept", {
            tax: until.tax ?? t("completed.yearsAfter", { years: TAX_RETENTION_YEARS }),
            security: until.security ?? t("completed.yearsAfter", { years: SECURITY_RETENTION_YEARS }),
          })}
        </p>
        <History rows={history} t={t} tc={tc} />
      </div>
    );
  }

  if (!open || !facts) {
    return (
      <div className="px-5 py-4" data-deletion="none">
        {staffAccount ? (
          <HelpLine icon="badge">{t("staffAccount")}</HelpLine>
        ) : user.email && can("account.delete.request") && !ownAccount ? (
          <details data-log-deletion-panel>
            <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>{t("log.button")}</summary>
            <form action={logDeletionAction} data-log-deletion className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
              <input type="hidden" name="userId" value={user.id} />
              <label className={FIELD_LABEL} htmlFor="deletion-log-reason">
                {t("whyLabel")}
              </label>
              <textarea
                id="deletion-log-reason"
                name="reason"
                required
                minLength={10}
                maxLength={500}
                rows={2}
                placeholder={t("log.whyHint")}
                className={`mt-1.5 ${INPUT}`}
              />
              <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
                <input type="checkbox" name="confirm" required className="mt-0.5" />
                <span>{t("log.confirm", { email: user.email, days: COOLING_OFF_DAYS })}</span>
              </label>
              <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
                {t("log.submit")}
              </button>
            </form>
          </details>
        ) : (
          <HelpLine>{t("none")}</HelpLine>
        )}
        <History rows={history} t={t} tc={tc} />
      </div>
    );
  }

  const due = open.scheduledFor.getTime() <= now.getTime();
  const completing = open.status === "completing";
  const acting = open.status === "requested" && !ownAccount;
  const waiting = blockers.filter((blocker) => blocker !== "not-due");
  const refundAbove = needsSecondApprover(facts.refundableCents);
  const opposite = facts.rule.decision === "refund" ? "forfeit" : "refund";
  const asked = open.source === "staff" ? t("asked.byStaff", { date: utc(open.requestedAt), who: open.requestedBy }) : t("asked.byCustomer", { date: utc(open.requestedAt), who: open.requestedBy });
  const openRuns = facts.openRuns.map((run) => `${run.host} (${codeLabel(te, "runStatus", run.status).toLowerCase()})`).join(", ");
  const refs = facts.openTickets.map((ticket) => ticket.reference).join(", ");

  return (
    <div className="px-5 py-4" data-deletion={open.status}>
      <p className="flex flex-wrap items-center gap-2 text-sm text-slate-900">
        <StatusChip tone={completing ? "busy" : due ? "busy" : "wait"}>{completing ? t("state.completing") : due ? t("state.due") : t("state.scheduled")}</StatusChip>
        <span>{t("on", { date: isoDay(open.scheduledFor) })}</span>
      </p>
      <p className={NOTE}>
        {asked}
        {open.note ? `. ${t("asked.note", { note: open.note })}` : ""}. {t("asked.canCancel")}
      </p>

      <ol className="mt-4 space-y-5">
        <li data-deletion-step="export">
          <p className={STEP}>{t("export.title")}</p>
          <p className={NOTE}>
            {open.exportedAt ? t("export.done", { date: utc(open.exportedAt) }) : t("export.notYet")}{" "}
            {can("account.export") ? (
              <a className={LINK} href={`/admin/customers/${user.id}/export`}>
                {t("export.download")}
              </a>
            ) : (
              t("export.needsRole")
            )}
          </p>
          <p className={NOTE}>{t("export.contents")}</p>
        </li>

        <li data-deletion-step="checks">
          <p className={STEP}>{t("checks.title")}</p>
          <ul className="mt-1 space-y-0.5 text-xs leading-5 text-slate-600">
            <li>
              {t("checks.openRuns", { count: facts.openRuns.length })}
              {facts.openRuns.length ? `. ${t("checks.openRunsList", { runs: openRuns })}` : ""}
            </li>
            <li>
              {refs
                ? t("checks.abuseRefs", { tickets: facts.openTickets.length, refs, holds: facts.openHolds })
                : t("checks.abuse", { tickets: facts.openTickets.length, holds: facts.openHolds })}
            </li>
            <li>{t("checks.invoices", { count: facts.invoices, years: TAX_RETENTION_YEARS })}</li>
            <li>{t("checks.balance", { balance: formatEur(facts.balanceCents), purchased: formatEur(facts.purchasedLeftCents) })}</li>
          </ul>
          {open.verifiedAt ? (
            <p className={NOTE} data-deletion-verified>
              {t("checks.recorded", {
                date: utc(open.verifiedAt),
                who: open.verifiedBy || tc("unknown"),
                how: open.mailboxCheck === "session" ? t("checks.bySession") : t("checks.byMail"),
              })}
            </p>
          ) : null}
          {acting && can("account.delete.verify") ? (
            <details className="mt-2" open={!open.verifiedAt}>
              <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>
                {open.verifiedAt ? t("checks.recordAgain") : t("checks.record")}
              </summary>
              <form action={verifyDeletionAction} data-verify-deletion className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
                <input type="hidden" name="deletionId" value={open.id} />
                <fieldset>
                  <legend className={FIELD_LABEL}>{t("checks.mailbox")}</legend>
                  {open.source === "customer" ? (
                    <label className="mt-1.5 flex items-start gap-2 text-xs leading-5 text-slate-600">
                      <input type="radio" name="mailbox" value="session" defaultChecked className="mt-0.5" />
                      <span>{t("checks.session")}</span>
                    </label>
                  ) : null}
                  <label className="mt-1.5 flex items-start gap-2 text-xs leading-5 text-slate-600">
                    <input type="radio" name="mailbox" value="mail" defaultChecked={open.source !== "customer"} className="mt-0.5" />
                    <span>{t("checks.mail")}</span>
                  </label>
                </fieldset>
                <label className={`mt-3 block ${FIELD_LABEL}`} htmlFor="deletion-verify-note">
                  {tc("note")}
                </label>
                <textarea id="deletion-verify-note" name="note" maxLength={500} rows={2} placeholder={t("checks.noteHint")} className={`mt-1.5 ${INPUT}`} />
                <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
                  <input type="checkbox" name="confirm" required className="mt-0.5" />
                  <span>{t("checks.confirm")}</span>
                </label>
                <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
                  {t("checks.record")}
                </button>
              </form>
            </details>
          ) : null}
        </li>

        <li data-deletion-step="decision">
          <p className={STEP}>{t("credit.title")}</p>
          <p className="mt-1 text-xs leading-5 text-slate-700" data-deletion-rule={facts.rule.decision}>
            {ruleLine(t, facts.rule, facts.refundableCents)}
          </p>
          {open.decidedAt ? <p className={NOTE}>{decisionLine(t, open)}</p> : null}
          {facts.pendingApprovals > 0 ? (
            <p className={NOTE}>
              {tc("waitingForApproval")}{" "}
              <Link className={LINK} href={hrefWith("/admin/payments", { q: user.email || undefined })}>
                {t("credit.onPayments")}
              </Link>
            </p>
          ) : null}
          {!open.verifiedAt ? (
            <HelpLine className="mt-1">{t("credit.afterChecks")}</HelpLine>
          ) : acting && facts.pendingApprovals === 0 ? (
            <>
              {can("account.delete.decide") ? (
                <form action={decideDeletionAction} data-decide-deletion className="mt-2 max-w-md rounded-[2px] border border-slate-200 p-4">
                  <input type="hidden" name="deletionId" value={open.id} />
                  <label className="flex items-start gap-2 text-xs leading-5 text-slate-600">
                    <input type="checkbox" name="confirm" required className="mt-0.5" />
                    <span>
                      {facts.rule.decision === "refund"
                        ? refundAbove
                          ? t("credit.refundApproval", { amount: formatEur(facts.refundableCents), threshold: formatThreshold() })
                          : t("credit.refundNow", { amount: formatEur(facts.refundableCents) })
                        : t("credit.forfeit")}
                    </span>
                  </label>
                  <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
                    {open.decidedAt ? t("credit.recordAgain") : t("credit.record")}
                  </button>
                </form>
              ) : (
                <p className={`${NOTE} flex items-start gap-1.5`} data-role-note>
                  <Icon name="lock" size={15} className="mt-0.5 shrink-0 text-slate-400" />
                  <span>{t("credit.needsRole")}</span>
                </p>
              )}
              {can("account.delete.override") ? (
                <details className="mt-2">
                  <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>{t("override.button")}</summary>
                  <form action={decideDeletionAction} data-override-deletion className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
                    <input type="hidden" name="deletionId" value={open.id} />
                    <input type="hidden" name="override" value="on" />
                    <label className={FIELD_LABEL} htmlFor="deletion-override-decision">
                      {t("override.decision")}
                    </label>
                    <select id="deletion-override-decision" name="decision" defaultValue={opposite} className={`mt-1.5 ${INPUT}`}>
                      <option value="refund">{t("override.refund")}</option>
                      <option value="forfeit">{t("override.forfeit")}</option>
                    </select>
                    <label className={`mt-3 block ${FIELD_LABEL}`} htmlFor="deletion-override-reason">
                      {t("whyLabel")}
                    </label>
                    <textarea
                      id="deletion-override-reason"
                      name="reason"
                      required
                      minLength={10}
                      maxLength={500}
                      rows={2}
                      placeholder={t("override.whyHint")}
                      className={`mt-1.5 ${INPUT}`}
                    />
                    <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
                      <input type="checkbox" name="confirm" required className="mt-0.5" />
                      <span>{t("override.confirm", { threshold: formatThreshold() })}</span>
                    </label>
                    <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
                      {t("override.submit")}
                    </button>
                  </form>
                </details>
              ) : null}
            </>
          ) : null}
        </li>

        <li data-deletion-step="completion">
          <p className={STEP}>{t("completion.title")}</p>
          <p className={NOTE}>{t("completion.when", { date: isoDay(open.scheduledFor) })}</p>
          <MoreInfo className="mt-1">
            <p>{t("completion.what", { taxYears: TAX_RETENTION_YEARS, securityYears: SECURITY_RETENTION_YEARS })}</p>
          </MoreInfo>
          {waiting.length ? (
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs leading-5 text-slate-600" data-deletion-waiting>
              {waiting.map((blocker) => (
                <li key={blocker}>{codeLabel(t, "blocker", blocker)}</li>
              ))}
            </ul>
          ) : (
            <HelpLine icon="check_circle" className="mt-1">
              {due ? t("completion.nextRun") : t("completion.onlyDate")}
            </HelpLine>
          )}
        </li>
      </ol>

      {acting && can("account.delete.cancel") ? (
        <details className="mt-5">
          <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>{t("cancel.button")}</summary>
          <form action={cancelDeletionAction} data-cancel-deletion className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
            <input type="hidden" name="deletionId" value={open.id} />
            <label className={FIELD_LABEL} htmlFor="deletion-cancel-reason">
              {tc("reason")}
            </label>
            <textarea id="deletion-cancel-reason" name="reason" required minLength={10} maxLength={500} rows={2} placeholder={t("cancel.reasonHint")} className={`mt-1.5 ${INPUT}`} />
            <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
              <input type="checkbox" name="confirm" required className="mt-0.5" />
              <span>{t("cancel.confirm")}</span>
            </label>
            <button type="submit" className={`${BTN_SECONDARY} mt-3 px-3 py-1.5 text-xs`}>
              {t("cancel.button")}
            </button>
          </form>
        </details>
      ) : !acting || !can("account.delete.verify") ? (
        <p className={`${NOTE} mt-4 flex items-start gap-1.5`} data-role-note>
          <Icon name={ownAccount ? "person" : completing ? "hourglass_top" : "lock"} size={15} className="mt-0.5 shrink-0 text-slate-400" />
          <span>{ownAccount ? t("roleNote.own") : completing ? t("roleNote.completing") : t("roleNote.role")}</span>
        </p>
      ) : null}

      <History rows={history} t={t} tc={tc} />
    </div>
  );
}

function History({ rows, t, tc }: { rows: AccountDeletion[]; t: Translate; tc: Translate }) {
  const closed = rows.filter((row) => row.status === "cancelled");
  if (!closed.length) return null;
  return (
    <ul className="mt-4 space-y-1 text-xs leading-5 text-slate-500" data-deletion-history>
      {closed.map((row) => (
        <li key={row.id}>
          {t("history.line", {
            asked: utc(row.requestedAt),
            who: row.requestedBy,
            cancelled: utc(row.cancelledAt, tc("notSet")),
            by: row.cancelledBy || tc("unknown"),
          })}
        </li>
      ))}
    </ul>
  );
}
