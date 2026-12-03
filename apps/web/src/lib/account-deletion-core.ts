// The deletion of an account (scenario S3a of docs/SIMULATION-OPEN-DECISIONS.md, decisions D4 and D11),
// without the database: the cooling-off period, the refund rule, the retention periods, the sentences the
// customer reads, and what still holds a deletion back.
//
// No imports on purpose: the unit tests load this file directly (tests/unit/account-lifecycle.test.mjs).

/** A deletion is completed this many days after it was asked for, not before. Until then it can be cancelled. */
export const COOLING_OFF_DAYS = 7;

/** Unused purchased credit goes back to the card from this amount up, when no abuse case is open (US dollars, like the wallet). */
export const REFUND_MINIMUM_CENTS = 5_000;

/** What a deletion keeps, how long, and on which legal basis (D11). */
export const TAX_LAW = "tax_law";
export const TAX_RETENTION_YEARS = 7;
export const SECURITY = "security";
export const SECURITY_RETENTION_YEARS = 2;

/** The confirmation mail, exactly as scenario S3a gives it. */
export const DELETED_TEXT = "Your account has been deleted. Invoices are kept for tax law; security logs for two years. Your reports are gone.";

/** How staff verified that the request comes from the owner of the account address. */
export const MAILBOX_CHECKS = ["session", "mail"] as const;
export type MailboxCheck = (typeof MAILBOX_CHECKS)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

/** The end of the cooling-off period of a request made at `requestedAt`. */
export function deletionDate(requestedAt: Date): Date {
  return new Date(requestedAt.getTime() + COOLING_OFF_DAYS * DAY_MS);
}

/** "2026-12-09": the day of a moment in UTC, as the customer reads it. */
export function isoDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** What the Account page says while a deletion is scheduled, exactly as scenario S3a gives it. */
export function scheduledSentence(scheduledFor: Date): string {
  return `Your account is scheduled for deletion on ${isoDay(scheduledFor)}. Sign in before then to cancel.`;
}

/** The same moment `years` calendar years later, in UTC. */
export function retainUntil(at: Date, years: number): Date {
  const until = new Date(at.getTime());
  until.setUTCFullYear(until.getUTCFullYear() + years);
  return until;
}

function usd(cents: number): string {
  const value = Math.round(Math.abs(cents));
  const [whole, fraction] = (value / 100).toFixed(2).split(".");
  return `${cents < 0 ? "-" : ""}$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction}`;
}

export type CreditDecision = "refund" | "forfeit";

export type RuleOutcome = {
  decision: CreditDecision;
  /** refund: at least $50 and no abuse case. The others say why the credit is forfeited. */
  why: "refund" | "below-minimum" | "abuse-case" | "nothing";
};

/**
 * The refund rule of S3a: unused purchased credit goes back to the original payment method when it is at
 * least $50 and no abuse case is open for the account; otherwise it is forfeited. `refundableCents` is what
 * of the purchased credit can go back to the card now. The owner may override the outcome.
 */
export function refundRule(input: { refundableCents: number; openAbuseCase: boolean }): RuleOutcome {
  if (input.refundableCents <= 0) return { decision: "forfeit", why: "nothing" };
  if (input.openAbuseCase) return { decision: "forfeit", why: "abuse-case" };
  if (input.refundableCents < REFUND_MINIMUM_CENTS) return { decision: "forfeit", why: "below-minimum" };
  return { decision: "refund", why: "refund" };
}

/** The rule's outcome as staff read it on the customer page. */
export function ruleSentence(outcome: RuleOutcome, refundableCents: number): string {
  switch (outcome.why) {
    case "refund":
      return `The rule: refund ${usd(refundableCents)} to the card. The purchased credit left is at least ${usd(REFUND_MINIMUM_CENTS)} and no abuse case is open.`;
    case "below-minimum":
      return `The rule: forfeit ${usd(refundableCents)}. The purchased credit left is below ${usd(REFUND_MINIMUM_CENTS)}.`;
    case "abuse-case":
      return `The rule: forfeit ${usd(refundableCents)}. An abuse case is open for this account.`;
    default:
      return "The rule: nothing to refund. No purchased credit is left.";
  }
}

/** Why credit leaves the wallet when the deletion is completed, for the meta of the ledger row. */
export function forfeitReason(input: { decision: CreditDecision | null; why: RuleOutcome["why"] | null; override: boolean; staffReason?: string | null }): string {
  const lead = "Forfeited when the account was deleted:";
  if (input.decision === "forfeit" && input.override && input.staffReason) return `${lead} ${input.staffReason}`;
  if (input.decision === "forfeit" && input.why === "below-minimum") return `${lead} the purchased credit left was below ${usd(REFUND_MINIMUM_CENTS)}`;
  if (input.decision === "forfeit" && input.why === "abuse-case") return `${lead} an abuse case was open for the account`;
  return `${lead} credit that was not bought is not refunded`;
}

export type Blocker = "not-due" | "open-runs" | "abuse-case" | "not-verified" | "no-decision" | "approval" | "refund-pending" | "refund-left" | "files";

/**
 * What still holds a deletion back, most important first; an empty list means it can be completed now.
 * The cooling-off period must be over, no run may be open, no abuse case may be open (nothing is deleted
 * during an abuse case, docs/ABUSE-RESPONSE.md step 5), staff must have recorded their checks and the
 * decision, and a refund that was decided must have gone through: nothing waits for a second approver or
 * for the card, and no purchased credit is left.
 */
export function deletionBlockers(facts: {
  now: Date;
  scheduledFor: Date;
  openRuns: number;
  openAbuseCase: boolean;
  verified: boolean;
  decision: CreditDecision | null;
  pendingApprovals: number;
  pendingRefunds: number;
  purchasedLeftCents: number;
}): Blocker[] {
  const blockers: Blocker[] = [];
  if (facts.scheduledFor.getTime() > facts.now.getTime()) blockers.push("not-due");
  if (facts.openRuns > 0) blockers.push("open-runs");
  if (facts.openAbuseCase) blockers.push("abuse-case");
  if (!facts.verified) blockers.push("not-verified");
  if (!facts.decision) blockers.push("no-decision");
  if (facts.pendingApprovals > 0) blockers.push("approval");
  if (facts.pendingRefunds > 0) blockers.push("refund-pending");
  if (facts.decision === "refund" && facts.pendingApprovals === 0 && facts.pendingRefunds === 0 && facts.purchasedLeftCents > 0) blockers.push("refund-left");
  return blockers;
}

/** Each blocker in words, for the customer page in the console. */
export const BLOCKER_TEXT: Record<Blocker, string> = {
  "not-due": "The 7 days of cooling-off are not over yet.",
  "open-runs": "The account has open runs. Cancel or finish them first.",
  "abuse-case": "An abuse case is open for the account. Nothing is deleted while it is open.",
  "not-verified": "The checks are not recorded yet.",
  "no-decision": "The decision about unused credit is not recorded yet.",
  approval: "A refund waits for a second approver on the payments page.",
  "refund-pending": "A card refund is still being sent.",
  "refund-left": "Purchased credit is still on the account: the refund did not go through. Record the decision again.",
  files: "A report file could not be removed from the disk. Nothing else was deleted; the job tries again.",
};
