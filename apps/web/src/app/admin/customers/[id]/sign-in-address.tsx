import Link from "next/link";
import type { EmailChangeRequest } from "@prisma/client";
import { EMAIL_CHANGE_LIFETIME_DAYS, requestStage, type RequestStage } from "@/lib/email-change-core";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { codeLabel, codeMessages } from "@/components/admin/i18n";
import { FIELD_LABEL, HelpLine, INPUT, LINK, MoreInfo, StatusChip, hrefWith, utc, type Tone } from "@/components/admin/ui";
import { applyEmailChangeAction, cancelEmailChangeAction, logEmailChangeAction } from "../actions";

// The sign-in address of an account on the customer page (S3b, src/lib/email-change.ts): the address, the
// open request with what proves each mailbox, and the last closed requests. Staff with the Ops role log a
// request for the customer, apply one whose two mailboxes are proven, or cancel one. Support reads.

// The ?ok= and ?error= codes the actions send back to this section (actions.ts). Their messages are under
// admin.signInAddress.ok and .error.
const OK_CODES = ["email-logged", "email-changed", "email-cancelled"] as const;
const ERROR_CODES = [
  "email-invalid",
  "email-same",
  "email-staff",
  "email-staff-account",
  "email-taken",
  "email-no-address",
  "email-undeliverable",
  "email-reason",
  "email-confirm",
  "email-own",
  "email-not-ready",
  "email-lapsed",
  "email-changed-meanwhile",
  "email-stripe",
  "email-not-open",
  "email-closing",
] as const;

/** The messages of this section's ?ok= and ?error= codes, in the reader's language. */
export async function addressMessages(): Promise<{ ok: Record<string, string>; error: Record<string, string> }> {
  const t = await getT("admin.signInAddress");
  return {
    ok: codeMessages(t, "ok", OK_CODES),
    error: codeMessages(t, "error", ERROR_CODES, { days: EMAIL_CHANGE_LIFETIME_DAYS }),
  };
}

const TONE: Record<RequestStage, Tone> = {
  "waiting-both": "wait",
  "waiting-new": "wait",
  "waiting-old": "wait",
  ready: "busy",
  lapsed: "neutral",
  applied: "good",
  cancelled: "neutral",
};

function stageLabel(t: Translate, stage: RequestStage): string {
  return codeLabel(t, "stage", stage);
}

function oldProofLine(t: Translate, request: EmailChangeRequest): string {
  if (request.oldProof === "session") return t("proof.session", { date: utc(request.oldConfirmedAt) });
  if (request.oldConfirmedAt) return t("proof.link", { date: utc(request.oldConfirmedAt) });
  return t("proof.waiting");
}

function newProofLine(t: Translate, request: EmailChangeRequest): string {
  return request.newConfirmedAt ? t("proof.link", { date: utc(request.newConfirmedAt) }) : t("proof.waiting");
}

function outcomeReason(request: EmailChangeRequest): string | null {
  const outcome = request.outcome;
  if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) return null;
  const reason = (outcome as Record<string, unknown>).reason;
  return typeof reason === "string" ? reason : null;
}

export async function SignInAddress({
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
  const t = await getT("admin.signInAddress");
  const tc = await getT("admin.common");
  const stage = open ? requestStage(open, now) : null;
  return (
    <div className="px-5 py-4" data-email-change={open ? open.status : "none"}>
      <p className="text-sm text-slate-900">
        {user.email ? <span className="font-medium">{user.email}</span> : t("noAddress")}
        <span className="text-xs text-slate-500">{user.emailVerified ? t("lastProven", { date: utc(user.emailVerified) }) : ""}</span>
      </p>
      <HelpLine className="mt-1 max-w-2xl">{t("explain")}</HelpLine>
      <MoreInfo className="mt-1 max-w-2xl">
        <p>{t("explainMore")}</p>
      </MoreInfo>

      {open && stage ? (
        <div className="mt-4 rounded-[2px] border border-slate-200 p-4" data-email-change-request={open.id}>
          <p className="flex flex-wrap items-center gap-2 text-sm text-slate-900">
            <StatusChip tone={TONE[stage]}>{stageLabel(t, stage)}</StatusChip>
            <span className="break-all">{t("newAddress", { email: open.newEmail })}</span>
          </p>
          <dl className="mt-3 space-y-1 text-xs leading-5 text-slate-500">
            <div>
              <dt className="inline font-medium text-slate-700">{t("asked.label")} </dt>
              <dd className="inline">
                {open.source === "staff"
                  ? t("asked.byStaff", { date: utc(open.createdAt), who: open.requestedBy })
                  : t("asked.byCustomer", { date: utc(open.createdAt), who: open.requestedBy })}
                {open.note ? `. ${t("asked.note", { note: open.note })}` : ""}
              </dd>
            </div>
            <div>
              <dt className="inline font-medium text-slate-700">{t("currentLabel", { email: open.oldEmail })} </dt>
              <dd className="inline">{oldProofLine(t, open)}</dd>
            </div>
            <div>
              <dt className="inline font-medium text-slate-700">{t("newLabel")} </dt>
              <dd className="inline">{newProofLine(t, open)}</dd>
            </div>
            <div>
              <dt className="inline font-medium text-slate-700">{stage === "lapsed" ? t("lapsedLabel") : t("lapsesLabel")} </dt>
              <dd className="inline">{utc(open.expiresAt)}</dd>
            </div>
          </dl>

          {stage === "ready" && canApply && !ownAccount ? (
            <details className="mt-4">
              <summary className={`${BTN_PRIMARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>{t("apply.button")}</summary>
              <form action={applyEmailChangeAction} data-apply-email-change className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
                <input type="hidden" name="requestId" value={open.id} />
                <label className="flex items-start gap-2 text-xs leading-5 text-slate-600">
                  <input type="checkbox" name="confirm" required className="mt-0.5" />
                  <span>{t("apply.confirm", { oldEmail: open.oldEmail, newEmail: open.newEmail })}</span>
                </label>
                <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
                  {t("apply.button")}
                </button>
              </form>
            </details>
          ) : null}

          {stage !== "applied" && stage !== "cancelled" && canCancel ? (
            <details className="mt-3">
              <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>{t("cancel.button")}</summary>
              <form action={cancelEmailChangeAction} data-cancel-email-change className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
                <input type="hidden" name="requestId" value={open.id} />
                <label className={FIELD_LABEL} htmlFor="email-change-cancel-reason">
                  {tc("reason")}
                </label>
                <textarea
                  id="email-change-cancel-reason"
                  name="reason"
                  required
                  minLength={10}
                  maxLength={500}
                  rows={2}
                  placeholder={t("cancel.reasonHint")}
                  className={`mt-1.5 ${INPUT}`}
                />
                <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
                  <input type="checkbox" name="confirm" required className="mt-0.5" />
                  <span>{t("cancel.confirm")}</span>
                </label>
                <button type="submit" className={`${BTN_SECONDARY} mt-3 px-3 py-1.5 text-xs`}>
                  {t("cancel.button")}
                </button>
              </form>
            </details>
          ) : null}

          {!canApply && !canCancel ? (
            <p className="mt-3 flex items-start gap-1.5 text-xs leading-5 text-slate-500" data-role-note>
              <Icon name="lock" size={15} className="mt-0.5 shrink-0 text-slate-400" />
              <span>{t("roleNote")}</span>
            </p>
          ) : null}
        </div>
      ) : null}

      {staffAccount ? (
        <HelpLine icon="badge" className="mt-4">
          {t("staffAccount")}
        </HelpLine>
      ) : user.email && canRequest && !ownAccount ? (
        <details className="mt-4" data-log-email-change-panel>
          <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>{t("log.button")}</summary>
          <form action={logEmailChangeAction} data-log-email-change className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
            <input type="hidden" name="userId" value={user.id} />
            <label className={FIELD_LABEL} htmlFor="email-change-new">
              {t("log.newAddress")}
            </label>
            <input id="email-change-new" name="newEmail" type="email" required maxLength={190} placeholder={t("log.newAddressHint")} className={`mt-1.5 ${INPUT}`} />
            <label className={`mt-3 block ${FIELD_LABEL}`} htmlFor="email-change-reason">
              {t("log.why")}
            </label>
            <textarea
              id="email-change-reason"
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
              <span>{t("log.confirm", { email: user.email })}</span>
            </label>
            <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
              {t("log.submit")}
            </button>
          </form>
        </details>
      ) : null}

      {history.length > 0 ? (
        <ul className="mt-4 space-y-1.5 text-xs leading-5 text-slate-500" data-email-change-history>
          {history.map((request) => {
            const stageOf = requestStage(request, now);
            const reason = stageOf === "cancelled" ? outcomeReason(request) : null;
            const who = request.decidedBy || tc("unknown");
            return (
              <li key={request.id} className="break-words">
                <span className="font-medium text-slate-700">{stageLabel(t, stageOf)}</span>
                {`: ${t("history.asked", { oldEmail: request.oldEmail, newEmail: request.newEmail, date: utc(request.createdAt) })}`}
                {request.decidedAt
                  ? `, ${stageOf === "applied" ? t("history.applied", { date: utc(request.decidedAt), who }) : t("history.closed", { date: utc(request.decidedAt), who })}`
                  : ""}
                {reason ? `. ${reason}` : ""}
              </li>
            );
          })}
        </ul>
      ) : null}

      <p className="mt-3 text-xs">
        <Link className={LINK} href={hrefWith("/admin/audit", { action: "account.email", target: `user:${user.id}` })}>
          {t("historyLink")}
        </Link>
      </p>
    </div>
  );
}
