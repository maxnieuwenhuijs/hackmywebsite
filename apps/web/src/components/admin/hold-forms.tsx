import { resolveHoldAction } from "@/app/admin/abuse/contain-actions";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { ConfirmFields } from "@/components/admin/ui";

const SUMMARY = `${BTN_SECONDARY} cursor-pointer list-none px-3 py-2 text-sm [&::-webkit-details-marker]:hidden`;
// Closed, the two buttons sit side by side. Open, a form takes its own row.
const DETAILS = "open:w-full";
const FORM = "mt-3 max-w-sm rounded-[2px] border border-slate-200 p-4";

const runs = (count: number) => `${count} run${count === 1 ? "" : "s"}`;

/**
 * The two decisions on an open hold. Release lets the runs under it go on. Reject stops
 * them for good, at no charge to the customer. Both need a written reason and a tick.
 * Pass ticketId when the forms sit on an abuse ticket, so the answer returns there.
 */
export function HoldDecision({ flagId, openRuns, ticketId }: { flagId: string; openRuns: number; ticketId?: string }) {
  return (
    <div className="mt-3 flex flex-wrap items-start gap-3 print:hidden">
      <details className={DETAILS}>
        <summary className={SUMMARY}>Release the hold</summary>
        <form action={resolveHoldAction} className={FORM}>
          <input type="hidden" name="flagId" value={flagId} />
          <input type="hidden" name="decision" value="release" />
          {ticketId ? <input type="hidden" name="ticketId" value={ticketId} /> : null}
          <ConfirmFields
            reasonLabel="Why can the runs go on?"
            reasonHint="The owner confirmed the test by phone, authorization checked"
            confirmLabel="Lift the hold. Runs under it are no longer kept waiting."
          />
          <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
            Release
          </button>
        </form>
      </details>
      <details className={DETAILS}>
        <summary className={SUMMARY}>Reject and stop the runs</summary>
        <form action={resolveHoldAction} className={FORM}>
          <input type="hidden" name="flagId" value={flagId} />
          <input type="hidden" name="decision" value="reject" />
          {ticketId ? <input type="hidden" name="ticketId" value={ticketId} /> : null}
          <ConfirmFields
            reasonLabel="Why are the runs stopped?"
            reasonHint="No authorization for this target, the owner did not order the test"
            confirmLabel={
              openRuns === 0
                ? "Reject the hold. No open run is under it right now, so nothing is stopped."
                : `Stop ${runs(openRuns)} under this hold for good. The customer is not charged. This cannot be undone.`
            }
          />
          <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2 text-sm`}>
            Reject
          </button>
        </form>
      </details>
    </div>
  );
}
