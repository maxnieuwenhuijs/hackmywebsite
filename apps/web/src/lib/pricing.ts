// Money rules: what a run costs, what a clean result gives back, which credit is
// used first and what expires. Everything here is pure and has no imports on
// purpose, so the unit tests load this file directly and every number the
// wallet moves can be checked without a database.
//
// Amounts are integer euro cents (the owner's decision of 3 December 2026: fixed packages in
// euros, src/lib/packages.ts). The markup and internal cost never reach the customer.

export const MARKUP = 12.5;
/** The range a run's hold must lie in: a guard, the packages of packages.ts all fall inside it. */
export const MIN_BUDGET_CENTS = 5_000;
export const MAX_BUDGET_CENTS = 1_000_000;
export const MIN_TOPUP_CENTS = 5_000;
export const MAX_TOPUP_CENTS = 10_000_000;
export const TOPUP_PRESETS = [5_000, 20_000, 50_000, 100_000, 250_000];
/**
 * What we keep of a clean result, per package (2026-12-10: one fee per package, not one for
 * every test; 2026-12-14: raised to fund the 20% referral fee, decision A).
 *
 * The fee has to cover two things at once:
 *  1. the run's whole internal budget (the price of packages.ts divided by MARKUP), because a
 *     clean run may spend its entire cap before the final gate;
 *  2. the referral fee of 20% of the clean fee we keep, and at least €20 left over after it.
 *
 * The owner's rule: a fee is a multiple of €5, never below the floor (€50 on Flash, €100 on
 * Elite), and after the referral fee at least €20 of margin over the cap remains:
 *
 *   fee >= (cap + €20) / 0.80, rounded up to the next €5
 *   margin after 20% referral = 0.80 x fee - cap
 *
 *   Package     cap      fee    after 20% referral   margin
 *   Quick scan  €19.92   €50    €40.00              €20.08
 *   Pentest     €79.20   €125   €100.00             €20.80
 *   Deep        €199.20  €275   €220.00             €20.80
 */
export type CleanFeeTier = "RECON" | "PENTEST" | "DEEP";

/** The clean fee of a package on the Flash agents. */
export const CLEAN_FEE_CENTS: Record<CleanFeeTier, number> = { RECON: 5_000, PENTEST: 12_500, DEEP: 27_500 };

/**
 * Elite agents cost more, so a clean Elite run keeps a higher fee: at least €100, and the run's
 * own cap plus the €20 margin, divided by 0.80 and rounded up to the next €5. The cap follows the
 * Elite price (the base price x 1.45: lanes on Flash, the gate on Ultra) divided by the markup.
 *
 *   Package     cap       fee    after 20% referral   margin
 *   Quick scan  €28.88    €100   €80.00              €51.12  (floor)
 *   Pentest     €114.88   €170   €136.00             €21.12
 *   Deep        €288.88   €390   €312.00             €23.12
 */
export const ELITE_CLEAN_FEE_CENTS: Record<CleanFeeTier, number> = { RECON: 10_000, PENTEST: 17_000, DEEP: 39_000 };

/**
 * The clean fee of one run: its package (Run.tier) and model (Run.premium). A tier from before the
 * packages, or one we do not know, gets the Quick-scan fee.
 *
 * The invariant a unit test holds (money-pricing.test.mjs): every fee covers the internal budget of
 * its own package, so a clean run that uses its whole cap never costs us money.
 */
export function cleanFeeCents(tier: string | null | undefined, premium = false): number {
  const key: CleanFeeTier = tier === "PENTEST" || tier === "DEEP" ? tier : "RECON";
  return premium ? ELITE_CLEAN_FEE_CENTS[key] : CLEAN_FEE_CENTS[key];
}

// A clean credit above this is reviewed by hand before it is paid out. The Elite Quick scan's
// credit (the Elite price minus its clean fee) must stay automatic, so the threshold sits above it.
export const CLEAN_REVIEW_THRESHOLD_CENTS = 30_000;
export const CREDIT_EXPIRY_DAYS = 42;
/** Days after a top-up on which we remind the customer that its credit will expire. */
export const CREDIT_REMINDER_DAYS = [30, 38];
/**
 * Credit that comes back from a hold when its 42 days are over, or nearly over, stays
 * valid this many days after the release. Without it a run that ends at €0 after the
 * date would hand the hold back only for it to expire at once.
 */
export const HOLD_RELEASE_GRACE_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------- formatting

/** "€50.00", "€1,000.00", and "-€50.00" for a negative amount. */
export function formatEur(cents: number): string {
  const value = Number.isFinite(cents) ? Math.round(cents) : 0;
  const sign = value < 0 ? "-" : "";
  const [whole, fraction] = (Math.abs(value) / 100).toFixed(2).split(".");
  return `${sign}€${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction}`;
}

/** Ledger style: "+€50.00", "-€1,000.00", "€0.00". */
export function formatSignedEur(cents: number): string {
  return cents > 0 ? `+${formatEur(cents)}` : formatEur(cents);
}

/** What the customer can spend right now. */
export function availableCents(wallet: { balanceCents: number; heldCents: number } | null | undefined): number {
  if (!wallet) return 0;
  return Math.max(0, wallet.balanceCents - wallet.heldCents);
}

// ------------------------------------------------------------------- budgets

export type BudgetProblem = "invalid" | "below-minimum" | "above-maximum";

/** Why a run's hold is not acceptable, or null when it is (€50 to €10,000, whole cents). */
export function budgetProblem(cents: number): BudgetProblem | null {
  if (typeof cents !== "number" || !Number.isInteger(cents)) return "invalid";
  if (cents < MIN_BUDGET_CENTS) return "below-minimum";
  if (cents > MAX_BUDGET_CENTS) return "above-maximum";
  return null;
}

/**
 * The internal cost cap the worker gets for a run: the package price divided by the markup.
 * Throws outside the allowed range: check budgetProblem() first and show a friendly error.
 */
export function internalCapCents(customerBudgetCents: number): number {
  if (budgetProblem(customerBudgetCents)) throw new Error("budget outside allowed range");
  return Math.floor(customerBudgetCents / MARKUP);
}

export function chargeCents(internalCostCents: number): number {
  return Math.ceil(internalCostCents * MARKUP);
}

export function cleanKeepCents(chargedCents: number, cleanFeeCents = CLEAN_FEE_CENTS.RECON): number {
  return Math.min(chargedCents, cleanFeeCents);
}

export function cleanCreditCents(chargedCents: number, cleanFeeCents = CLEAN_FEE_CENTS.RECON): number {
  return Math.max(0, chargedCents - cleanKeepCents(chargedCents, cleanFeeCents));
}

// ------------------------------------------------------------------- top-ups

export type TopupAmount = { ok: true; cents: number } | { ok: false; reason: "invalid" | "below-minimum" | "above-maximum" };

/**
 * The amount of a top-up request. A preset button posts whole cents (amountCents),
 * the free field posts euros (amountEur). The browser can post anything, so this
 * is the only place that decides what is accepted: €50 to €100,000.
 */
export function parseTopupAmount(input: { amountCents?: unknown; amountEur?: unknown }): TopupAmount {
  const preset = input.amountCents === null || input.amountCents === undefined ? "" : String(input.amountCents).trim();
  const custom = input.amountEur === null || input.amountEur === undefined ? "" : String(input.amountEur).trim();
  let cents: number;
  if (preset !== "") {
    if (!/^\d{1,12}$/.test(preset)) return { ok: false, reason: "invalid" };
    cents = Number(preset);
  } else {
    if (!/^\d{1,9}(\.\d{1,2})?$/.test(custom)) return { ok: false, reason: "invalid" };
    cents = Math.round(Number(custom) * 100);
  }
  if (!Number.isInteger(cents)) return { ok: false, reason: "invalid" };
  if (cents < MIN_TOPUP_CENTS) return { ok: false, reason: "below-minimum" };
  if (cents > MAX_TOPUP_CENTS) return { ok: false, reason: "above-maximum" };
  return { ok: true, cents };
}

// ---------------------------------------------------------------- settlement

export type SettlementStatus = "COMPLETE" | "PARTIAL" | "FAILED" | "CANCELLED" | "INCONCLUSIVE";

/** The statuses that cost money: COMPLETE its price, PARTIAL and CANCELLED the work done. */
const CHARGED: SettlementStatus[] = ["COMPLETE", "PARTIAL", "CANCELLED"];

export type Settlement = {
  /**
   * The charge before any clean-result credit: the package price (the hold) for COMPLETE, the work
   * done for PARTIAL and CANCELLED, min(price, ceil(cost x 12.5)).
   */
  grossChargeCents: number;
  /** What we keep of a clean result: min(charge, cleanFeeCents). Equal to the charge when not clean. */
  keepCents: number;
  /** Credited back in the same settlement. */
  cleanCreditCents: number;
  /** A clean-result credit above the review threshold: it waits for an admin decision. */
  reviewCreditCents: number;
  /** What leaves the wallet now: gross charge minus the credit applied now. */
  netChargeCents: number;
  /** Whether the clean-result rule applied. */
  clean: boolean;
};

/**
 * What a finished run costs. `budgetCents` is the run's hold: the price of its package.
 *
 * A COMPLETE run pays that price. A PARTIAL run, and a run that was stopped while it was being
 * worked on (CANCELLED), pays the work done: min(price, ceil(cost x 12.5)). A run cancelled
 * before it started has no cost and pays nothing. FAILED and INCONCLUSIVE cost nothing, and so
 * does a run whose charge is waived (an abuse stop without valid authorization).
 * A clean COMPLETE result keeps min(charge, cleanFeeCents) and credits the rest: at once when
 * the credit is at most €300, after admin review above that. The fee is per package and model
 * (cleanFeeCents(): €50/€125/€275 on Flash, €100/€170/€390 on Elite), and the caller passes it in,
 * because a Run knows its tier and whether it used the Elite agents.
 *
 * `free` is a free retest of a Pentest or a Deep test that was queued before that offer ended (retests.ts):
 * it held nothing and costs nothing, whatever its status, so a clean retest has nothing to credit either.
 *
 * maxChargeCents is a guard for books that are already off: never charge more than is there.
 */
export function computeSettlement(input: {
  status: SettlementStatus;
  budgetCents: number;
  internalCostCents: number;
  clean?: boolean;
  waiveCharge?: boolean;
  free?: boolean;
  maxChargeCents?: number;
  /** The amount kept on a clean result: the package's clean fee (cleanFeeCents); defaults to the Quick-scan fee. */
  cleanFeeCents?: number;
}): Settlement {
  const cost = input.internalCostCents;
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) {
    throw new RangeError("internalCostCents must be a number of cents, zero or more");
  }
  if (!Number.isInteger(input.budgetCents) || input.budgetCents < 0) {
    throw new RangeError("budgetCents must be whole cents, zero or more");
  }
  const charged = CHARGED.includes(input.status) && !input.waiveCharge && !input.free;
  let gross = !charged ? 0 : input.status === "COMPLETE" ? input.budgetCents : Math.min(input.budgetCents, chargeCents(Math.ceil(cost)));
  if (typeof input.maxChargeCents === "number") gross = Math.max(0, Math.min(gross, Math.floor(input.maxChargeCents)));

  const clean = input.status === "COMPLETE" && input.clean === true && !input.waiveCharge;
  if (!clean) {
    return { grossChargeCents: gross, keepCents: gross, cleanCreditCents: 0, reviewCreditCents: 0, netChargeCents: gross, clean: false };
  }
  const keep = cleanKeepCents(gross, input.cleanFeeCents);
  const credit = gross - keep;
  if (credit > CLEAN_REVIEW_THRESHOLD_CENTS) {
    return { grossChargeCents: gross, keepCents: keep, cleanCreditCents: 0, reviewCreditCents: credit, netChargeCents: gross, clean: true };
  }
  return { grossChargeCents: gross, keepCents: keep, cleanCreditCents: credit, reviewCreditCents: 0, netChargeCents: keep, clean: true };
}

const SEVERITY_RANK: Record<string, number> = { info: 0, informational: 0, none: 0, low: 1, medium: 2, moderate: 2, high: 3, critical: 4 };
const DISMISSED = ["rejected", "dismissed", "false-positive", "false_positive", "invalid", "withdrawn"];
const SUSPECTED = ["suspected", "unconfirmed", "potential", "possible", "tentative", "unverified"];

/**
 * The clean-result rule: a COMPLETE run with a sealed bundle, complete coverage,
 * no confirmed finding of medium severity or higher and no suspected high or critical one.
 *
 * It errs on the side of "not clean": coverage must say complete === true, findings
 * must be a list, a finding without a known severity counts as medium and a finding
 * without a known status counts as confirmed.
 */
export function isCleanResult(input: { status: string; findings: unknown; coverage: unknown; hasBundle: boolean }): boolean {
  if (input.status !== "COMPLETE") return false;
  if (input.hasBundle !== true) return false;
  const coverage = input.coverage;
  if (!coverage || typeof coverage !== "object" || (coverage as { complete?: unknown }).complete !== true) return false;
  if (!Array.isArray(input.findings)) return false;
  for (const raw of input.findings) {
    if (!raw || typeof raw !== "object") return false;
    const finding = raw as { severity?: unknown; status?: unknown };
    const status = typeof finding.status === "string" ? finding.status.trim().toLowerCase() : "";
    if (DISMISSED.includes(status)) continue;
    const severity = typeof finding.severity === "string" ? finding.severity.trim().toLowerCase() : "";
    const rank = Object.prototype.hasOwnProperty.call(SEVERITY_RANK, severity) ? SEVERITY_RANK[severity] : 2;
    if (SUSPECTED.includes(status)) {
      if (rank >= 3) return false;
      continue;
    }
    if (rank >= 2) return false;
  }
  return true;
}

// --------------------------------------------------------------- credit lots

export type LotLike = {
  id: string;
  remainingCents: number;
  expiresAt: Date | string | number;
  createdAt?: Date | string | number;
  /** Its date was set when a hold released it (see planHoldRelease): no expiry reminders for it. */
  kept?: boolean;
};

function time(value: Date | string | number | undefined): number {
  if (value === undefined) return 0;
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

/** First in, first out: the credit that expires first is used first. */
export function sortLotsFifo<T extends LotLike>(lots: T[]): T[] {
  return [...lots].sort(
    (a, b) => time(a.expiresAt) - time(b.expiresAt) || time(a.createdAt) - time(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

export type LotTake = { id: string; takeCents: number; remainingCents: number };

/**
 * Take `cents` out of the lots, oldest first. `unallocatedCents` is what the lots
 * could not cover (books from before lots were tracked): the caller still charges
 * the wallet and records the gap.
 */
export function planLotConsumption(lots: LotLike[], cents: number): { takes: LotTake[]; unallocatedCents: number } {
  let left = Number.isInteger(cents) && cents > 0 ? cents : 0;
  const takes: LotTake[] = [];
  for (const lot of sortLotsFifo(lots)) {
    if (left <= 0) break;
    const has = Math.max(0, lot.remainingCents);
    if (has === 0) continue;
    const take = Math.min(has, left);
    takes.push({ id: lot.id, takeCents: take, remainingCents: has - take });
    left -= take;
  }
  return { takes, unallocatedCents: left };
}

export type LotExpiry = { id: string; expireCents: number; remainingCents: number };

/**
 * Which credit expires now.
 *
 * Held credit is reserved from the oldest lots first, the same order in which a
 * charge will use it, and reserved credit does not expire: a queued or running
 * run never loses the money that was set aside for it. Whatever an expired lot
 * holds beyond that reservation expires. The total never exceeds what is available.
 */
export function planLotExpiry(
  lots: LotLike[],
  wallet: { now: Date | number; balanceCents: number; heldCents: number },
): { expiries: LotExpiry[]; totalCents: number } {
  const now = time(wallet.now);
  let heldLeft = Math.max(0, wallet.heldCents);
  let availableLeft = Math.max(0, wallet.balanceCents - wallet.heldCents);
  const expiries: LotExpiry[] = [];
  let total = 0;
  for (const lot of sortLotsFifo(lots)) {
    const has = Math.max(0, lot.remainingCents);
    if (has === 0) continue;
    const reserved = Math.min(has, heldLeft);
    heldLeft -= reserved;
    if (time(lot.expiresAt) > now) continue;
    const expire = Math.min(has - reserved, availableLeft);
    if (expire <= 0) continue;
    availableLeft -= expire;
    total += expire;
    expiries.push({ id: lot.id, expireCents: expire, remainingCents: has - expire });
  }
  return { expiries, totalCents: total };
}

export type LotKeep = { id: string; keepCents: number; wholeLot: boolean };

/**
 * What becomes of the credit that a hold gives back when its run is settled.
 *
 * `lots` are the customer's lots after the charge of the run was taken out of them.
 * `stillHeldCents` is what other open runs still hold: as in planLotExpiry that is
 * reserved from the oldest credit first, so the credit this run gave back is the
 * `releasedCents` that come next in line. Any of it that sits in a lot whose date has
 * passed, or passes within the grace period, stays valid until `until`: the moment of
 * release plus HOLD_RELEASE_GRACE_DAYS. Credit with more time than that is left alone.
 *
 * Per lot: how much of it gets the new date, and whether that is all the lot has left
 * (then its date simply moves) or a part (then that part is split off into a lot of its
 * own, so credit that was never held keeps its own date).
 */
export function planHoldRelease(
  lots: LotLike[],
  release: { now: Date | number; stillHeldCents: number; releasedCents: number; graceDays?: number },
): { until: Date; keeps: LotKeep[]; totalCents: number } {
  const now = time(release.now);
  const days = release.graceDays ?? HOLD_RELEASE_GRACE_DAYS;
  const until = now + days * DAY_MS;
  let skip = Number.isFinite(release.stillHeldCents) ? Math.max(0, Math.floor(release.stillHeldCents)) : 0;
  let left = Number.isFinite(release.releasedCents) ? Math.max(0, Math.floor(release.releasedCents)) : 0;
  const keeps: LotKeep[] = [];
  let total = 0;
  for (const lot of sortLotsFifo(lots)) {
    if (left <= 0) break;
    const has = Math.max(0, lot.remainingCents);
    if (has === 0) continue;
    const reserved = Math.min(has, skip);
    skip -= reserved;
    const back = Math.min(has - reserved, left);
    if (back <= 0) continue;
    left -= back;
    if (time(lot.expiresAt) > until) continue;
    keeps.push({ id: lot.id, keepCents: back, wholeLot: back === has });
    total += back;
  }
  return { until: new Date(until), keeps, totalCents: total };
}

export type LotReminder = { id: string; stage: number; daysLeft: number; remainingCents: number };

/**
 * Lots whose credit is about to expire. One entry per lot with the latest stage that
 * is due: 30 (12 days left) or 38 (4 days left). The caller remembers what was sent.
 * A lot that a hold released with a new date (kept) gets no reminder: its owner was
 * told that date when it was set.
 */
export function dueLotReminders(lots: LotLike[], now: Date | number): LotReminder[] {
  const at = time(now);
  const out: LotReminder[] = [];
  for (const lot of lots) {
    if (lot.remainingCents <= 0 || lot.kept) continue;
    const expires = time(lot.expiresAt);
    if (expires <= at) continue;
    let stage = 0;
    for (const day of CREDIT_REMINDER_DAYS) {
      if (at >= expires - (CREDIT_EXPIRY_DAYS - day) * DAY_MS) stage = day;
    }
    if (!stage) continue;
    out.push({ id: lot.id, stage, daysLeft: Math.max(1, Math.ceil((expires - at) / DAY_MS)), remainingCents: lot.remainingCents });
  }
  return out;
}

/** When credit bought now stops being usable. */
export function creditExpiryDate(from: Date | number = Date.now()): Date {
  return new Date(time(from) + CREDIT_EXPIRY_DAYS * DAY_MS);
}
