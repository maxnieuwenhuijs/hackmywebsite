// What a run is sold as and how it is measured: tiers, briefing thresholds, spend,
// queue estimates, stop orders and the status vocabulary. The tiers are the technical
// side of a package (mode, consent); names, prices and contents come from packages.ts
// (contract D13).
//
// Its only imports are the money rules in pricing.ts and the packages in packages.ts, which
// have no imports themselves: the numbers a run is priced with exist once. Unit tests load
// these files directly, and client components may import this file without pulling in server code.

import { MARKUP, MAX_BUDGET_CENTS, MIN_BUDGET_CENTS, chargeCents } from "./pricing";
import { formatPrice, packageForTier, packagePriceCents } from "./packages";
import type { TestPackage } from "./packages";

// The wallet names this module has always exported. They live in pricing.ts.
export { MIN_TOPUP_CENTS, TOPUP_PRESETS, availableCents as availableWalletCents } from "./pricing";

// ------------------------------------------------------------------ tiers

export type AssessmentTierId = "RECON" | "PENTEST" | "DEEP";

export type AssessmentTier = {
  id: AssessmentTierId;
  /** The package name (packages.ts). */
  name: string;
  mode: "RECON" | "PENTEST";
  aggressive: boolean;
  /** The price of the tier's package in euro cents (packages.ts): what a test holds and costs. */
  priceCents: number;
  /** The same price under its old name, kept for the homepage until its pricing section reads packages.ts. */
  minBudgetCents: number;
  briefings: string;
  summary: string;
  includes: string[];
  consent: boolean;
};

function soldAs(tier: AssessmentTierId): TestPackage {
  const found = packageForTier(tier);
  if (!found) throw new Error(`no package for tier ${tier}`);
  return found;
}

export const ASSESSMENT_TIERS: AssessmentTier[] = [
  {
    id: "RECON",
    name: soldAs("RECON").name,
    mode: "RECON",
    aggressive: false,
    priceCents: packagePriceCents("RECON"),
    minBudgetCents: packagePriceCents("RECON"),
    briefings: "Progress updates during the test",
    summary: soldAs("RECON").summary,
    includes: ["Route and endpoint map", "Auth boundaries", "Progress updates during the test", "Sealed final report"],
    consent: false,
  },
  {
    id: "PENTEST",
    name: soldAs("PENTEST").name,
    mode: "PENTEST",
    aggressive: false,
    priceCents: packagePriceCents("PENTEST"),
    minBudgetCents: packagePriceCents("PENTEST"),
    briefings: "Progress updates during the test",
    summary: soldAs("PENTEST").summary,
    includes: ["Recon coverage", "Read-only exploitation", "Progress updates during the test", "Sealed final report"],
    consent: false,
  },
  {
    id: "DEEP",
    name: soldAs("DEEP").name,
    mode: "PENTEST",
    aggressive: true,
    priceCents: packagePriceCents("DEEP"),
    minBudgetCents: packagePriceCents("DEEP"),
    briefings: "Progress updates during the test",
    summary: soldAs("DEEP").summary,
    includes: ["Full swarm", "Consent-based writes on own objects", "Progress updates during the test", "Sealed final report"],
    consent: true,
  },
];

export function getTier(id: string): AssessmentTier | null {
  return ASSESSMENT_TIERS.find((tier) => tier.id === id) ?? null;
}

/** A price as the cards show it: "€249", "€2,490" (packages.ts). */
export function formatBudget(cents: number): string {
  return formatPrice(cents);
}

// ----------------------------------------------------------------- budget

/**
 * The range a run's hold must lie in (contract D12): a guard of the money side. A customer no
 * longer types a budget: a test holds the price of its package, which lies inside this range.
 */
export const MIN_RUN_BUDGET_CENTS = MIN_BUDGET_CENTS;
export const MAX_RUN_BUDGET_CENTS = MAX_BUDGET_CENTS;

// ------------------------------------------------------------------ spend

/** Customer price of one cent of internal cost (contract D9): the markup of the money rules. */
export const CHARGE_MULTIPLIER = MARKUP;

/**
 * What a run has used so far in customer cents: min(cap, ceil(cost x 12.5)). The same
 * formula the settlement charges with, so the meter and the final amount agree.
 */
export function spendCents(internalCostCents: number, capCents: number): number {
  if (!Number.isFinite(internalCostCents) || internalCostCents <= 0) return 0;
  if (!Number.isFinite(capCents) || capCents <= 0) return 0;
  return Math.min(capCents, chargeCents(internalCostCents));
}

/** Whole percent of the cap that is used, 0 to 100, rounded down. */
export function spendPct(spentCents: number, capCents: number): number {
  if (!Number.isFinite(spentCents) || !Number.isFinite(capCents) || capCents <= 0 || spentCents <= 0) return 0;
  return Math.max(0, Math.min(100, Math.floor((spentCents * 100) / capCents)));
}

// -------------------------------------------------------------- briefings

/** One progress update for a Quick scan, two for a Pentest, three for a Deep test: by the price a run holds. */
export function briefingThresholds(budgetCents: number): number[] {
  if (budgetCents < packagePriceCents("PENTEST")) return [50];
  if (budgetCents < packagePriceCents("DEEP")) return [33, 66];
  return [25, 50, 75];
}

export function briefingCount(budgetCents: number): number {
  return briefingThresholds(budgetCents).length;
}

/** The thresholds stored with a run when it was queued, or the ones its budget implies. */
export function planThresholds(plan: unknown, budgetCents: number): number[] {
  const raw = plan && typeof plan === "object" ? (plan as { thresholds?: unknown }).thresholds : null;
  if (Array.isArray(raw)) {
    const clean = raw.filter((value): value is number => typeof value === "number" && Number.isInteger(value) && value > 0 && value < 100);
    if (clean.length > 0 && clean.length <= 10 && clean.length === raw.length) {
      return [...new Set(clean)].sort((left, right) => left - right);
    }
  }
  return briefingThresholds(budgetCents);
}

/**
 * Briefings that are due and not published yet. A briefing's number is the place of
 * its threshold in the plan, so two reports that arrive at the same moment can never
 * create the same briefing twice (the database has a unique key on run and number).
 */
export function dueBriefings(input: {
  thresholds: number[];
  spentCents: number;
  capCents: number;
  publishedSeqs: number[];
}): Array<{ seq: number; thresholdPct: number }> {
  const published = new Set(input.publishedSeqs);
  const due: Array<{ seq: number; thresholdPct: number }> = [];
  if (!(input.capCents > 0) || !(input.spentCents > 0)) return due;
  input.thresholds.forEach((thresholdPct, index) => {
    const seq = index + 1;
    if (published.has(seq)) return;
    if (input.spentCents * 100 >= thresholdPct * input.capCents) due.push({ seq, thresholdPct });
  });
  return due;
}

// --------------------------------------------------------------- findings

export type FindingSummary = { title: string; severity: string; status: string; endpoint: string };

const SEVERITIES = ["critical", "high", "medium", "low", "info"];
const SEVERITY_ALIASES: Record<string, string> = { informational: "info", none: "info", moderate: "medium" };

/**
 * One of the five severities. A finding without a known severity counts as medium,
 * like in the clean-result rule of the money side (pricing.isCleanResult): what we
 * cannot classify is never shown as harmless.
 */
function severityOf(value: unknown): string {
  const text = shortText(value, 20).toLowerCase();
  const known = SEVERITY_ALIASES[text] ?? text;
  return SEVERITIES.includes(known) ? known : "medium";
}

function shortText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * The part of a finding the portal may keep and show: title, severity, status and
 * endpoint. Everything else a worker sends (evidence, requests, responses) is dropped
 * here, so it can only ever reach the customer inside the sealed report.
 */
export function cleanFindings(raw: unknown, limit = 200): FindingSummary[] {
  if (!Array.isArray(raw)) return [];
  const out: FindingSummary[] = [];
  for (const item of raw) {
    if (out.length >= limit) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const source = item as Record<string, unknown>;
    out.push({
      // A finding that was reported without a title is still a finding.
      title: shortText(source.title, 200) || "Untitled finding",
      severity: severityOf(source.severity),
      status: shortText(source.status, 40).toLowerCase() || "confirmed",
      endpoint: shortText(source.endpoint, 300),
    });
  }
  return out;
}

// ---------------------------------------------------- duration and queue

export type DurationBand = {
  id: string;
  fromCents: number;
  /** Inclusive upper bound, or null for the open top band. */
  toCents: number | null;
  label: string;
  /** How long a run in this band usually takes, in words. */
  typical: string;
  /** Seed for the queue estimate, from docs/HOSTING-PLAN.md section 10. */
  medianMinutes: number;
  /** Wall-clock limit of one attempt. Past it the run gets a stop order. */
  maxMinutes: number;
};

const HOUR = 60;
const DAY = 24 * HOUR;

export const DURATION_BANDS: DurationBand[] = [
  { id: "50-99", fromCents: 5_000, toCents: 9_999, label: "€50 to €99", typical: "1 to 3 hours", medianMinutes: 2 * HOUR, maxMinutes: 9 * HOUR },
  { id: "100-249", fromCents: 10_000, toCents: 24_999, label: "€100 to €249", typical: "2 to 6 hours", medianMinutes: 4 * HOUR, maxMinutes: 18 * HOUR },
  { id: "250-499", fromCents: 25_000, toCents: 49_999, label: "€250 to €499", typical: "4 to 12 hours", medianMinutes: 8 * HOUR, maxMinutes: 36 * HOUR },
  { id: "500-999", fromCents: 50_000, toCents: 99_999, label: "€500 to €999", typical: "12 to 24 hours", medianMinutes: 18 * HOUR, maxMinutes: 3 * DAY },
  { id: "1000-4999", fromCents: 100_000, toCents: 499_999, label: "€1,000 to €4,999", typical: "1 to 3 working days", medianMinutes: 2 * DAY, maxMinutes: 7 * DAY },
  { id: "5000+", fromCents: 500_000, toCents: null, label: "€5,000 and up", typical: "5 to 10 working days", medianMinutes: 7.5 * DAY, maxMinutes: 14 * DAY },
];

export function durationBand(budgetCents: number): DurationBand {
  for (const band of DURATION_BANDS) {
    if (budgetCents >= band.fromCents && (band.toCents === null || budgetCents <= band.toCents)) return band;
  }
  return budgetCents < DURATION_BANDS[0].fromCents ? DURATION_BANDS[0] : DURATION_BANDS[DURATION_BANDS.length - 1];
}

export function median(values: number[]): number | null {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((left, right) => left - right);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Fewer finished runs than this in a band and the estimate stays on the seed. */
export const MIN_HISTORY_SAMPLES = 10;

/**
 * Median duration of a band: the rolling median of finished runs once there is enough
 * history, otherwise the seed. History refines the seed and never replaces it, so a
 * burst of odd runs cannot move the estimate by more than a factor four.
 */
export function medianDurationMinutes(band: DurationBand, historyMinutes: number[] = []): number {
  const usable = historyMinutes.filter((minutes) => Number.isFinite(minutes) && minutes > 0);
  if (usable.length < MIN_HISTORY_SAMPLES) return band.medianMinutes;
  const rolling = median(usable) ?? band.medianMinutes;
  return Math.round(Math.min(band.medianMinutes * 4, Math.max(band.medianMinutes / 4, rolling)));
}

export type EtaWindow = {
  /** How many rounds of runs finish before this one starts. */
  waves: number;
  /** The plain estimate: waves x median. */
  minutes: number;
  /** 0.7 x and 1.5 x of the estimate, the window shown to the customer. */
  lowMinutes: number;
  highMinutes: number;
};

/**
 * Contract D14: ETA = ceil(ahead / workers) x median duration, shown as 0.7 x to 1.5 x.
 * `ahead` counts the runs that will be worked on before this one: the queued runs in
 * front of it plus the runs a worker is busy with right now.
 */
export function etaWindow(input: { ahead: number; workers: number; medianMinutes: number }): EtaWindow {
  const workers = Math.max(1, Math.floor(Number(input.workers)) || 1);
  const ahead = Math.max(0, Math.floor(Number(input.ahead)) || 0);
  const medianMinutes = Math.max(0, Number(input.medianMinutes) || 0);
  const waves = Math.ceil(ahead / workers);
  const minutes = waves * medianMinutes;
  return { waves, minutes, lowMinutes: Math.round(minutes * 0.7), highMinutes: Math.round(minutes * 1.5) };
}

function trimNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function durationParts(minutes: number): { value: number; unit: "minute" | "hour" | "day" } {
  // Under an hour: steps of five minutes. Then half hours, and from two days on half days.
  if (minutes < 57.5) return { value: Math.max(5, Math.round(minutes / 5) * 5), unit: "minute" };
  if (minutes < 2 * DAY) return { value: Math.max(1, Math.round((minutes / HOUR) * 2) / 2), unit: "hour" };
  return { value: Math.round((minutes / DAY) * 2) / 2, unit: "day" };
}

/** "45 minutes", "1.5 hours", "3 days". */
export function formatMinutes(minutes: number): string {
  const { value, unit } = durationParts(Math.max(0, minutes));
  return `${trimNumber(value)} ${unit}${value === 1 ? "" : "s"}`;
}

/** "2 to 4.5 hours", "45 minutes to 1.5 hours". For a window of zero: null. */
export function formatWindow(window: Pick<EtaWindow, "lowMinutes" | "highMinutes">): string | null {
  if (window.highMinutes <= 0) return null;
  const low = durationParts(window.lowMinutes);
  const high = durationParts(window.highMinutes);
  if (low.unit === high.unit) {
    if (low.value === high.value) return formatMinutes(window.highMinutes);
    return `${trimNumber(low.value)} to ${trimNumber(high.value)} ${high.unit}${high.value === 1 ? "" : "s"}`;
  }
  return `${formatMinutes(window.lowMinutes)} to ${formatMinutes(window.highMinutes)}`;
}

/** Place of a run in the line, counted from 1, or null when it is not in it. */
export function queuePosition(orderedIds: string[], runId: string): number | null {
  const index = orderedIds.indexOf(runId);
  return index < 0 ? null : index + 1;
}

// ----------------------------------------------------------------- egress

function ipv4ToNumber(ip: string): number | null {
  const parts = ip.trim().split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

/** True when an IPv4 address lies inside an IPv4 CIDR block. Anything else: false. */
export function ipv4InCidr(ip: string, cidr: string): boolean {
  const [base, bitsRaw] = cidr.trim().split("/");
  const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
  const address = ipv4ToNumber(ip);
  const network = ipv4ToNumber(base || "");
  if (address === null || network === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const size = 2 ** (32 - bits);
  return Math.floor(address / size) === Math.floor(network / size);
}

// ------------------------------------------------------------ stop orders

/**
 * Why a working run is told to stop (contract D18).
 *   cancel   the customer or staff cancelled: the work done is charged
 *   kill     the abuse desk stopped it: charged unless the charge is waived
 *   hold     paused for review: the run goes back to the queue and waits for the hold to be lifted
 *   stall    no sign of progress: the run is retried
 *   timeout  it ran past its time limit: it ends as failed, at no charge
 */
export type StopKind = "cancel" | "kill" | "hold" | "stall" | "timeout";

const STOP_KINDS: StopKind[] = ["cancel", "kill", "hold", "stall", "timeout"];

/** A stronger order replaces a weaker one that is still pending. */
export const STOP_PRIORITY: Record<StopKind, number> = { stall: 1, timeout: 2, cancel: 3, hold: 4, kill: 5 };

/** Kind and waiver travel inside Run.stopReason, in front of the words for people. */
export function encodeStopReason(kind: StopKind, reason: string, waiveCharge = false): string {
  const words = String(reason || "").replace(/\s+/g, " ").trim().slice(0, 1000);
  return `[${kind}${waiveCharge ? ":waived" : ""}] ${words}`.trim();
}

export function parseStopReason(text: string | null | undefined): { kind: StopKind; waiveCharge: boolean; reason: string } {
  const value = String(text || "");
  const match = value.match(/^\[([a-z]+)(:waived)?\]\s*([\s\S]*)$/);
  if (match && (STOP_KINDS as string[]).includes(match[1])) {
    return { kind: match[1] as StopKind, waiveCharge: Boolean(match[2]), reason: match[3].trim() };
  }
  return { kind: "cancel", waiveCharge: false, reason: value.trim() };
}

// ----------------------------------------------------------------- status

export const WAITING_STATUSES = ["QUEUED", "PENDING_VERIFICATION"] as const;
export const WORKING_STATUSES = ["RUNNING", "REPORTING"] as const;
export const OPEN_STATUSES = ["QUEUED", "PENDING_VERIFICATION", "RUNNING", "REPORTING"] as const;
export const FINAL_STATUSES = ["COMPLETE", "PARTIAL", "INCONCLUSIVE", "FAILED", "CANCELLED", "REFUNDED"] as const;

/**
 * How long a finished test's context stays usable for the next test on the same domain: 90 days
 * after the run, the same window as the sealed report and the findings (the new-test form only
 * offers the context block for a recent earlier test; the retention job erases the report and findings).
 */
export const CONTEXT_RETENTION_DAYS = 90;

export function isOpenStatus(status: string): boolean {
  return (OPEN_STATUSES as readonly string[]).includes(status);
}

export function isWorkingStatus(status: string): boolean {
  return (WORKING_STATUSES as readonly string[]).includes(status);
}

/** The words on a status chip: the status itself, without the underscore. */
export function statusLabel(status: string): string {
  return status.replaceAll("_", " ");
}

/** Colour of the small dot on a status chip. */
export function statusDot(status: string): string {
  if (status === "RUNNING" || status === "REPORTING") return "bg-blue-500";
  if (status === "QUEUED" || status === "PENDING_VERIFICATION") return "bg-amber-400";
  if (status === "COMPLETE" || status === "PARTIAL") return "bg-emerald-500";
  if (status === "FAILED" || status === "CANCELLED") return "bg-red-500";
  return "bg-slate-400";
}
