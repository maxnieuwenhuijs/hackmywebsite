import { resolveHoldAction } from "@/app/admin/abuse/contain-actions";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { ConfirmFields } from "@/components/admin/ui";
import { getT } from "@/i18n/server";

const SUMMARY = `${BTN_SECONDARY} cursor-pointer list-none px-3 py-2 text-sm [&::-webkit-details-marker]:hidden`;
// Closed, the two buttons sit side by side. Open, a form takes its own row.
const DETAILS = "open:w-full";
const FORM = "mt-3 max-w-sm rounded-[2px] border border-slate-200 p-4";

/**
 * The two decisions on an open hold. Release lets the runs under it go on. Reject stops
 * them for good, at no charge to the customer. Both need a written reason and a tick.
 * Pass ticketId when the forms sit on an abuse ticket, so the answer returns there.
 */
export async function HoldDecision({ flagId, openRuns, ticketId }: { flagId: string; openRuns: number; ticketId?: string }) {
  const t = await getT("admin.holdForms");
  return (
    <div className="mt-3 flex flex-wrap items-start gap-3 print:hidden">
      <details className={DETAILS}>
        <summary className={SUMMARY}>{t("release.summary")}</summary>
        <form action={resolveHoldAction} className={FORM}>
          <input type="hidden" name="flagId" value={flagId} />
          <input type="hidden" name="decision" value="release" />
          {ticketId ? <input type="hidden" name="ticketId" value={ticketId} /> : null}
          <ConfirmFields reasonLabel={t("release.reason")} reasonHint={t("release.reasonHint")} confirmLabel={t("release.confirm")} />
          <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
            {t("release.submit")}
          </button>
        </form>
      </details>
      <details className={DETAILS}>
        <summary className={SUMMARY}>{t("reject.summary")}</summary>
        <form action={resolveHoldAction} className={FORM}>
          <input type="hidden" name="flagId" value={flagId} />
          <input type="hidden" name="decision" value="reject" />
          {ticketId ? <input type="hidden" name="ticketId" value={ticketId} /> : null}
          <ConfirmFields
            reasonLabel={t("reject.reason")}
            reasonHint={t("reject.reasonHint")}
            confirmLabel={openRuns === 0 ? t("reject.confirmNone") : t("reject.confirm", { count: openRuns })}
          />
          <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
            {t("reject.submit")}
          </button>
        </form>
      </details>
    </div>
  );
}
