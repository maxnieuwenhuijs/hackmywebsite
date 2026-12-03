import { openDeletion } from "@/lib/account-deletion";
import { COOLING_OFF_DAYS, SECURITY_RETENTION_YEARS, TAX_RETENTION_YEARS, scheduledSentence } from "@/lib/account-deletion-core";
import { requireUser } from "@/lib/authz";
import { openEmailChange } from "@/lib/email-change";
import { EMAIL_CHANGE_LINK_HOURS, requestStage, type RequestStage } from "@/lib/email-change-core";
import { staffRoleFor } from "@/lib/staff-roles";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { askDeletionAction, askEmailChangeAction, withdrawDeletionAction, withdrawEmailChangeAction } from "./actions";

export const dynamic = "force-dynamic";

// The customer's own account: the sign-in address, and a change of it (S3b). The customer asks here,
// signed in, which proves the current mailbox. A link mailed to the new address proves that one, and
// staff complete the change (src/lib/email-change.ts).
//
// Deleting the account (S3a, src/lib/account-deletion.ts): "Delete account" schedules the deletion 7 days
// ahead, and until then this page says when and offers to cancel it.

const OK: Record<string, string> = {
  "email-requested": "We mailed a confirmation link to the new address. Open it to confirm that the address is yours.",
  "email-cancelled": "The change of your sign-in address is cancelled. Nothing was changed.",
  "delete-requested": "Your account is scheduled for deletion. We mailed the date to your address.",
  "delete-cancelled": "The deletion is cancelled. Your account stays as it is.",
};

const ERRORS: Record<string, string> = {
  "email-invalid": "Enter a valid email address.",
  "email-same": "That is already the sign-in address of your account.",
  "email-staff-account": "This is a staff account. Its address follows the staff lists and is not changed here.",
  "email-limit": "Too many changes of address were asked for in the last 24 hours. Try again tomorrow.",
  "email-no-address": "Your account has no address to change.",
  "email-undeliverable": "We do not send mail to that address: earlier mail to it bounced or was reported as unwanted. Choose another address.",
  "email-none": "There is no change of address to cancel.",
  "email-closing": "Your account is scheduled for deletion, so its address is not changed. Cancel the deletion first.",
  "delete-confirm": "Tick the box first.",
  "delete-staff-account": "This is a staff account. It is taken off the staff lists, not deleted here.",
  "delete-failed": "The deletion could not be scheduled. Try again in a moment.",
  "delete-none": "There is no deletion to cancel.",
};

const DATE = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });

const LABEL = "text-xs font-semibold uppercase tracking-[0.06em]";

function waitingText(stage: RequestStage, request: { oldEmail: string; newEmail: string }): { title: string; text: string } | null {
  switch (stage) {
    case "waiting-new":
      return {
        title: "Waiting for your new address",
        text: `We mailed a confirmation link to ${request.newEmail}. Open it to confirm that the address is yours. The link works for ${EMAIL_CHANGE_LINK_HOURS} hours.`,
      };
    case "waiting-old":
      return {
        title: "Waiting for your current address",
        text: `Our staff logged a change to ${request.newEmail}, and the new address is confirmed. Confirm the change from the link we mailed to ${request.oldEmail}.`,
      };
    case "waiting-both":
      return {
        title: "Waiting for both addresses",
        text: `Our staff logged a change to ${request.newEmail}. Confirm it from the link we mailed to ${request.oldEmail}, and confirm the new address from the link we mailed to it.`,
      };
    case "ready":
      return {
        title: "Waiting for our staff",
        text: "Both addresses are confirmed. Our staff complete the change next. You get a mail at both addresses when it is done.",
      };
    default:
      return null;
  }
}

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const [open, deletion] = await Promise.all([openEmailChange(user.id), openDeletion(user.id)]);
  const now = new Date();
  const stage = open ? requestStage(open, now) : null;
  const waiting = open && stage ? waitingText(stage, open) : null;
  const staffAccount = staffRoleFor(user.email) !== null;
  // A deletion is scheduled: the address stays as it is until the deletion is cancelled.
  const closing = user.status !== "ACTIVE";
  const okText = params.ok && Object.hasOwn(OK, params.ok) ? OK[params.ok] : null;
  const errorText = params.error && Object.hasOwn(ERRORS, params.error) ? ERRORS[params.error] : null;

  return (
    <div>
      <div>
        <p className={`${LABEL} text-blue-700`}>Account</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">Your account.</h1>
        <p className="mt-2 max-w-xl text-sm leading-6 text-slate-500">
          The address you sign in with, where sign-in links, notices and report codes go, and the deletion of your account.
        </p>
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
          <h2 className="text-sm font-semibold text-slate-900">Sign-in address</h2>
        </div>
        <div className="px-5 py-5">
          <p className="text-xs text-slate-500">You sign in with</p>
          <p className="mt-1 break-all text-sm font-semibold text-slate-900">{user.email}</p>

          {staffAccount ? (
            <p className="mt-4 max-w-xl text-sm leading-6 text-slate-600">This is a staff account. Its address follows the staff lists and is not changed here.</p>
          ) : closing ? (
            <p className="mt-4 max-w-xl text-sm leading-6 text-slate-600">Your account is scheduled for deletion, so its address is not changed. Cancel the deletion below to change it.</p>
          ) : (
            <>
              {open && waiting ? (
                <div className="mt-5 max-w-xl rounded-[2px] border border-slate-200 p-4" data-email-change={open.status}>
                  <p className="flex items-center gap-2 text-sm font-medium text-slate-900">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${stage === "ready" ? "bg-blue-500" : "bg-amber-500"}`} aria-hidden="true" />
                    {waiting.title}
                  </p>
                  <p className="mt-1 break-words text-sm leading-6 text-slate-600">{waiting.text}</p>
                  <p className="mt-1 text-xs leading-5 text-slate-500">If it is not completed, the request lapses on {DATE.format(open.expiresAt)}.</p>
                  <form action={withdrawEmailChangeAction} data-cancel-email-change className="mt-3">
                    <button type="submit" className={`${BTN_SECONDARY} px-3 py-2 text-sm`}>
                      Cancel the change
                    </button>
                  </form>
                </div>
              ) : open && stage === "lapsed" ? (
                <p className="mt-4 max-w-xl break-words text-sm leading-6 text-slate-600" data-email-change="lapsed">
                  Your request to change the address to {open.newEmail} lapsed before it was completed. Ask again below if you still need the change.
                </p>
              ) : null}
              <form action={askEmailChangeAction} className="mt-5 max-w-md">
                <label htmlFor="new-email" className={`${LABEL} text-slate-500`}>
                  {open && waiting ? "Use another address instead" : "New sign-in address"}
                </label>
                <input
                  id="new-email"
                  name="newEmail"
                  type="email"
                  required
                  maxLength={190}
                  autoComplete="email"
                  placeholder="name@company.com"
                  className="mt-2 w-full rounded-[2px] border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none transition focus:border-blue-700"
                />
                <button type="submit" className={`${BTN_PRIMARY} mt-3 px-4 py-2.5 text-sm`}>
                  Send confirmation link
                </button>
              </form>
              <ul className="mt-5 max-w-xl list-disc space-y-1.5 pl-5 text-xs leading-5 text-slate-500">
                <li>We mail a link to the new address. Opening it and pressing Confirm proves that the address is yours. The link works for {EMAIL_CHANGE_LINK_HOURS} hours.</li>
                {open && waiting ? <li>A new address replaces the change you asked for before, and its link stops working.</li> : null}
                <li>Our staff then complete the change. Until then nothing changes, and you sign in as before.</li>
                <li>When it is done, every session of your account ends and you sign in again with the new address. Your balance, domains, runs, reports and invoices stay with the account.</li>
                <li>Invoices that were issued do not change. Your next top-up uses the billing details you enter at checkout.</li>
              </ul>
            </>
          )}
        </div>
      </section>

      <section id="delete-account" className="mt-6 rounded-[2px] border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">Delete account</h2>
        </div>
        <div className="px-5 py-5">
          {staffAccount ? (
            <p className="max-w-xl text-sm leading-6 text-slate-600">This is a staff account. It is taken off the staff lists, not deleted here.</p>
          ) : deletion?.status === "completing" ? (
            <p className="max-w-xl text-sm leading-6 text-slate-600" data-deletion="completing">
              Your account is being deleted now.
            </p>
          ) : deletion ? (
            <div className="max-w-xl" data-deletion="requested">
              <p className="flex items-start gap-2 text-sm font-medium leading-6 text-slate-900">
                <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                {scheduledSentence(deletion.scheduledFor)}
              </p>
              <p className="mt-2 text-sm leading-6 text-slate-600">
                Until then nothing is deleted, and new assessments and top-ups are paused. Our staff check open runs, abuse cases and invoices, and decide
                about credit you did not use. Download the reports you want to keep before that date.
              </p>
              <form action={withdrawDeletionAction} data-cancel-deletion className="mt-4">
                <button type="submit" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
                  Cancel the deletion
                </button>
              </form>
            </div>
          ) : (
            <div className="max-w-xl">
              <p className="text-sm leading-6 text-slate-600">
                {`Your account is deleted ${COOLING_OFF_DAYS} days after you ask. Until then nothing is deleted, and you can cancel here.`}
              </p>
              <ul className="mt-3 list-disc space-y-1.5 pl-5 text-xs leading-5 text-slate-500">
                <li>
                  Before the deletion our staff check open runs, abuse cases and invoices, and decide about credit you did not use: purchased credit of
                  $50 or more goes back to your card when no abuse case is open, otherwise it is forfeited.
                </li>
                <li>Deleted: your domains, runs, reports and report keys, and the personal data of your account. Download the reports you want to keep first.</li>
                <li>{`Kept: invoices, credit notes and the ledger for ${TAX_RETENTION_YEARS} years for tax law, and security records such as ownership proofs and run authorizations for ${SECURITY_RETENTION_YEARS} years.`}</li>
              </ul>
              <form action={askDeletionAction} data-delete-account className="mt-4">
                <label className="flex items-start gap-2 text-sm leading-6 text-slate-700">
                  <input type="checkbox" name="confirm" required className="mt-1.5" />
                  <span>I want my account deleted.</span>
                </label>
                <button type="submit" className={`${BTN_SECONDARY} mt-3 px-4 py-2.5 text-sm`}>
                  Delete account
                </button>
              </form>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
