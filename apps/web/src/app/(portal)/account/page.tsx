import { openDeletion } from "@/lib/account-deletion";
import { COOLING_OFF_DAYS, SECURITY_RETENTION_YEARS, TAX_RETENTION_YEARS, scheduledSentence } from "@/lib/account-deletion-core";
import { requireUser } from "@/lib/authz";
import { openEmailChange } from "@/lib/email-change";
import { EMAIL_CHANGE_LINK_HOURS, requestStage, type RequestStage } from "@/lib/email-change-core";
import { staffRoleFor } from "@/lib/staff-roles";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { getI18n, getT } from "@/i18n/server";
import { IconLines, MoreInfo } from "@/components/portal/more-info";
import type { Translate } from "@/i18n/translator";
import { askDeletionAction, askEmailChangeAction, withdrawDeletionAction, withdrawEmailChangeAction } from "./actions";

export const dynamic = "force-dynamic";

// The customer's own account: the sign-in address, and a change of it (S3b). The customer asks here,
// signed in, which proves the current mailbox. A link mailed to the new address proves that one, and
// staff complete the change (src/lib/email-change.ts).
//
// Deleting the account (S3a, src/lib/account-deletion.ts): "Delete account" schedules the deletion 7 days
// ahead, and until then this page says when and offers to cancel it.

const OK: Record<string, string> = {
  "email-requested": "emailRequested",
  "email-cancelled": "emailCancelled",
  "delete-requested": "deleteRequested",
  "delete-cancelled": "deleteCancelled",
};

const ERRORS: Record<string, string> = {
  "email-invalid": "emailInvalid",
  "email-same": "emailSame",
  "email-staff-account": "emailStaffAccount",
  "email-limit": "emailLimit",
  "email-no-address": "emailNoAddress",
  "email-undeliverable": "emailUndeliverable",
  "email-none": "emailNone",
  "email-closing": "emailClosing",
  "delete-confirm": "deleteConfirm",
  "delete-staff-account": "deleteStaffAccount",
  "delete-failed": "deleteFailed",
  "delete-none": "deleteNone",
};


const LABEL = "text-xs font-semibold uppercase tracking-[0.06em]";

function waitingText(stage: RequestStage, request: { oldEmail: string; newEmail: string }, t: Translate): { title: string; text: string } | null {
  switch (stage) {
    case "waiting-new":
      return {
        title: t("waiting.newTitle"),
        text: t("waiting.newText", { newEmail: request.newEmail, hours: EMAIL_CHANGE_LINK_HOURS }),
      };
    case "waiting-old":
      return {
        title: t("waiting.oldTitle"),
        text: t("waiting.oldText", { newEmail: request.newEmail, oldEmail: request.oldEmail }),
      };
    case "waiting-both":
      return {
        title: t("waiting.bothTitle"),
        text: t("waiting.bothText", { newEmail: request.newEmail, oldEmail: request.oldEmail }),
      };
    case "ready":
      return {
        title: t("waiting.readyTitle"),
        text: t("waiting.readyText"),
      };
    default:
      return null;
  }
}

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const { t, f, locale } = await getI18n("portal.account");
  const more = (await getT("portal.explainer"))("more");
  const DATE = new Intl.DateTimeFormat(f.intl, { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });
  const [open, deletion] = await Promise.all([openEmailChange(user.id), openDeletion(user.id)]);
  const now = new Date();
  const stage = open ? requestStage(open, now) : null;
  const waiting = open && stage ? waitingText(stage, open, t) : null;
  const staffAccount = staffRoleFor(user.email) !== null;
  // A deletion is scheduled: the address stays as it is until the deletion is cancelled.
  const closing = user.status !== "ACTIVE";
  const okText = params.ok && Object.hasOwn(OK, params.ok) ? t(`ok.${OK[params.ok]}`) : null;
  const errorText = params.error && Object.hasOwn(ERRORS, params.error) ? t(`errors.${ERRORS[params.error]}`) : null;

  return (
    <div>
      <div>
        <p className={`${LABEL} text-blue-700`}>{t("eyebrow")}</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">{t("title")}</h1>
      </div>

      {errorText ? (
        <div role="alert" className="mt-6 flex gap-3 rounded-[2px] border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <Icon name="error" size={18} />
          <p>{errorText}</p>
        </div>
      ) : okText ? (
        <div role="status" className="mt-6 flex gap-3 rounded-[2px] border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
          <Icon name="check_circle" size={18} />
          <p>{okText}</p>
        </div>
      ) : null}

      <section id="sign-in-address" className="mt-6 rounded-[2px] border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">{t("signInAddress")}</h2>
        </div>
        <div className="px-5 py-5">
          <p className="text-xs text-slate-500">{t("youSignInWith")}</p>
          <p className="mt-1 break-all text-sm font-semibold text-slate-900">{user.email}</p>

          {staffAccount ? (
            <p className="mt-4 max-w-xl text-sm leading-6 text-slate-600">{t("errors.emailStaffAccount")}</p>
          ) : closing ? (
            <p className="mt-4 max-w-xl text-sm leading-6 text-slate-600">{t("closingAddress")}</p>
          ) : (
            <>
              {open && waiting ? (
                <div className="mt-5 max-w-xl rounded-[2px] border border-slate-200 p-4" data-email-change={open.status}>
                  <p className="flex items-center gap-2 text-sm font-medium text-slate-900">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${stage === "ready" ? "bg-blue-500" : "bg-amber-500"}`} aria-hidden="true" />
                    {waiting.title}
                  </p>
                  <p className="mt-1 break-words text-sm leading-6 text-slate-600">{waiting.text}</p>
                  <p className="mt-1 text-xs leading-5 text-slate-500">{t("lapsesOn", { date: DATE.format(open.expiresAt) })}</p>
                  <form action={withdrawEmailChangeAction} data-cancel-email-change className="mt-3">
                    <button type="submit" className={`${BTN_SECONDARY} px-3 py-2 text-sm`}>
                      {t("cancelChange")}
                    </button>
                  </form>
                </div>
              ) : open && stage === "lapsed" ? (
                <p className="mt-4 max-w-xl break-words text-sm leading-6 text-slate-600" data-email-change="lapsed">
                  {t("lapsed", { newEmail: open.newEmail })}
                </p>
              ) : null}
              <form action={askEmailChangeAction} className="mt-5 max-w-md">
                <label htmlFor="new-email" className={`${LABEL} text-slate-500`}>
                  {open && waiting ? t("useAnother") : t("newAddress")}
                </label>
                <input
                  id="new-email"
                  name="newEmail"
                  type="email"
                  required
                  maxLength={190}
                  autoComplete="email"
                  placeholder={t("newAddressPlaceholder")}
                  className="mt-2 w-full rounded-[2px] border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none transition focus:border-blue-700"
                />
                <button type="submit" className={`${BTN_PRIMARY} mt-3 px-4 py-2.5 text-sm`}>
                  {t("sendLink")}
                </button>
              </form>
              {/* How a change of address goes: closed, under the form. */}
              <MoreInfo className="mt-5 max-w-xl" label={more}>
                <IconLines
                  lines={[
                    ["link", t("rules.link", { hours: EMAIL_CHANGE_LINK_HOURS })],
                    ...(open && waiting ? [["swap_horiz", t("rules.replaces")] as [string, string]] : []),
                    ["support_agent", t("rules.staff")],
                    ["logout", t("rules.sessions")],
                    ["receipt_long", t("rules.invoices")],
                  ]}
                />
              </MoreInfo>
            </>
          )}
        </div>
      </section>

      <section id="delete-account" className="mt-6 rounded-[2px] border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">{t("deleteTitle")}</h2>
        </div>
        <div className="px-5 py-5">
          {staffAccount ? (
            <p className="max-w-xl text-sm leading-6 text-slate-600">{t("errors.deleteStaffAccount")}</p>
          ) : deletion?.status === "completing" ? (
            <p className="max-w-xl text-sm leading-6 text-slate-600" data-deletion="completing">
              {t("completing")}
            </p>
          ) : deletion ? (
            <div className="max-w-xl" data-deletion="requested">
              <p className="flex items-start gap-2 text-sm font-medium leading-6 text-slate-900">
                <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                {locale === "en" ? scheduledSentence(deletion.scheduledFor) : t("scheduled", { date: deletion.scheduledFor.toISOString().slice(0, 10) })}
              </p>
              <p className="mt-2 text-sm leading-6 text-slate-600">
                {t("untilThen")}
              </p>
              <form action={withdrawDeletionAction} data-cancel-deletion className="mt-4">
                <button type="submit" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
                  {t("cancelDeletion")}
                </button>
              </form>
            </div>
          ) : (
            <div className="max-w-xl">
              <p className="text-sm leading-6 text-slate-600">
                {t("deletedAfter", { days: COOLING_OFF_DAYS })}
              </p>
              {/* What happens to money and data stays in view: it is what you agree to when you ask. */}
              <IconLines
                className="mt-3"
                lines={[
                  ["account_balance_wallet", t("beforeDeletion", { amount: f.eur(5000).replace(/\.00$/, "") })],
                  ["delete", t("deleted")],
                  ["inventory_2", t("kept", { taxYears: TAX_RETENTION_YEARS, securityYears: SECURITY_RETENTION_YEARS })],
                ]}
              />
              <form action={askDeletionAction} data-delete-account className="mt-4">
                <label className="flex items-start gap-2 text-sm leading-6 text-slate-700">
                  <input type="checkbox" name="confirm" required className="mt-0.5" />
                  <span>{t("confirmDelete")}</span>
                </label>
                <button type="submit" className={`${BTN_SECONDARY} mt-3 px-4 py-2.5 text-sm`}>
                  {t("deleteTitle")}
                </button>
              </form>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
