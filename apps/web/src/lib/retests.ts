import { spendCents } from "./assessments";

// The free retest of a Pentest or a Deep test, offered from 3 to 9 December 2026. The owner ended it on
// 9 December 2026: a retest costs us money too.
//
// Nothing offers or starts a retest any more. No package has one (packages.ts), no page, mail or package text
// mentions one, and the start form, its server action and queueRetest are gone. A form from a page that was
// loaded before the change names a server action that no longer exists: Next refuses it and nothing is queued.
//
// A run that was queued as a retest before then keeps Run.retestOfRunId, and stays what it was: free. Nothing was
// held for it and nothing is charged (wallet.settleRun, worker-service.reportProgress, pricing.computeSettlement),
// its page says "Free" and "nothing held" without naming a retest, and the staff run file links it to its test.

/**
 * What a run has used of its price, for the bar on its page. While a run works its charge is that meter
 * (worker-service.reportProgress). A free retest is never charged, so its meter comes from its cost.
 */
export function meterCents(run: { retestOfRunId: string | null; chargedCents: number; internalCostCents: number; customerBudgetCents: number }): number {
  return run.retestOfRunId ? spendCents(run.internalCostCents, run.customerBudgetCents) : run.chargedCents;
}
