// AI provider economics for the admin cost tool. Pure and without imports on purpose:
// the unit tests load it directly and the calculator component can import it.
//
// Provider prices are published in USD per 1M tokens. The portal sells in EUR, so every
// display shows both and the conversion rate is explicit. The rate is a setting, not a
// constant: set AI_USD_EUR_RATE in the server environment and restart web. The default is
// only a placeholder for local development.
//
// OrcaRouter Ultra prices (checked 2026-12-09):
//   https://www.orcarouter.ai/nl/models/orca/orcacyber-ultra-1.0
//   input $5.00 / 1M, output $10.00 / 1M, context 1M.
// OrcaRouter Flash 1214 prices (checked 2026-12-16; the normal-run model since that day):
//   https://www.orcarouter.ai/models/orca/orcacyber-flash-1214
//   input $1.60 / 1M, output $3.20 / 1M, cache read $0.30 / 1M, context 1M, up to 393,216 output.
// OrcaRouter does not publish a separate cache-read price. When a model has no cache rate,
// cache-read tokens are billed at the input rate in this estimate. That is the conservative
// choice: it never makes a run look cheaper than it can be.

export type TokenUsage = {
  input: number;
  output: number;
  cacheRead: number;
};

export type AiModel = {
  id: string;
  label: string;
  provider: string;
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  /** Null when the provider publishes no separate cache-read price. */
  cacheReadUsdPerMillion: number | null;
  contextTokens: number;
  sourceUrl?: string;
  note?: string;
};

export const AI_MODELS: AiModel[] = [
  {
    id: "orca/orcacyber-ultra-1.0",
    label: "OrcaCyber Ultra 1.0",
    provider: "OrcaRouter",
    inputUsdPerMillion: 5,
    outputUsdPerMillion: 10,
    cacheReadUsdPerMillion: 0.75,
    contextTokens: 1_000_000,
    sourceUrl: "https://www.orcarouter.ai/nl/models/orca/orcacyber-ultra-1.0",
    note: "The model these prices are built on. Cache-read is $0.75 per million, as the worker's pricing.orca-ultra.json records.",
  },
  {
    id: "orca/orcacyber-flash-1214",
    label: "OrcaCyber Flash 1214",
    provider: "OrcaRouter",
    inputUsdPerMillion: 1.6,
    outputUsdPerMillion: 3.2,
    cacheReadUsdPerMillion: 0.3,
    contextTokens: 1_048_576,
    sourceUrl: "https://www.orcarouter.ai/models/orca/orcacyber-flash-1214",
    note: "The agent model of a normal run since 2026-12-16 (DeepSeek V4.1 Flash, 14 December 2026 build). $1.60/M in, $3.20/M out, $0.30/M cache read; 1M context, up to 393,216 output tokens.",
  },
  {
    id: "orca/orcacyber-flash-1.0",
    label: "OrcaCyber Flash 1.0",
    provider: "OrcaRouter",
    inputUsdPerMillion: 0.8,
    outputUsdPerMillion: 1.6,
    cacheReadUsdPerMillion: 0.15,
    contextTokens: 1_048_576,
    note: "The Flash model used before 2026-12-16; kept so runs from before the switch keep their label and prices.",
  },
  {
    id: "deepseek-flash",
    label: "DeepSeek Flash",
    provider: "DeepSeek",
    inputUsdPerMillion: 0.3,
    outputUsdPerMillion: 1.2,
    cacheReadUsdPerMillion: 0.006,
    contextTokens: 1_000_000,
    note: "Peak-rate reference from pricing.deepseek.json.",
  },
];

/** The model the calculator starts on: the one the owner is evaluating. */
export const DEFAULT_CALC_MODEL_ID = "orca/orcacyber-flash-1214";

/** The markup range the owner wants to protect: cheaper than 10x is too thin, above 12.5x is above the current rule. */
export const TARGET_FACTOR_MIN = 10;
export const TARGET_FACTOR_MAX = 12.5;

/** Placeholder EUR/USD rate for local development; production sets AI_USD_EUR_RATE. */
export const DEFAULT_USD_EUR_RATE = 0.92;

/** True when the rate is usable (a sane positive ratio, not a percentage or a typo). */
export function usableRate(value: unknown): number | null {
  const rate = Number(value);
  return Number.isFinite(rate) && rate > 0.5 && rate < 1.5 ? rate : null;
}

/** The configured rate, or the development default when the environment has no usable value. */
export function aiUsdEurRate(): number {
  return usableRate(process.env.AI_USD_EUR_RATE) ?? DEFAULT_USD_EUR_RATE;
}

export function modelFor(id: string | null | undefined): AiModel | null {
  if (!id) return null;
  const wanted = id.trim();
  return AI_MODELS.find((model) => model.id === wanted) ?? null;
}

/** Cache-read tokens cost the published rate, or the input rate when no cache rate exists. */
export function effectiveCacheRate(model: AiModel): number {
  return model.cacheReadUsdPerMillion ?? model.inputUsdPerMillion;
}

/** USD for the provider's token usage under one model's list prices. */
export function tokenCostUsd(tokens: TokenUsage, model: AiModel): number {
  const input = Math.max(0, Number(tokens.input) || 0);
  const output = Math.max(0, Number(tokens.output) || 0);
  const cache = Math.max(0, Number(tokens.cacheRead) || 0);
  return (input * model.inputUsdPerMillion + output * model.outputUsdPerMillion + cache * effectiveCacheRate(model)) / 1_000_000;
}

/** Convert USD to whole euro cents at an explicit rate. */
export function usdToEurCents(usd: number, rate: number): number {
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  return Math.round(usd * (usableRate(rate) ?? DEFAULT_USD_EUR_RATE) * 100);
}

/** Convert euro cents back to USD at an explicit rate. */
export function eurCentsToUsd(cents: number, rate: number): number {
  if (!Number.isFinite(cents) || cents <= 0) return 0;
  return cents / 100 / (usableRate(rate) ?? DEFAULT_USD_EUR_RATE);
}

/** charged / cost. Null when there is no cost to divide by. */
export function markupFactor(chargedCents: number, costCents: number): number | null {
  if (!Number.isFinite(chargedCents) || !Number.isFinite(costCents) || costCents <= 0) return null;
  return chargedCents / costCents;
}

/** What the price would be at a target factor of the provider cost, in whole euro cents. */
export function recommendedPriceCents(costCents: number, factor: number): number {
  if (!Number.isFinite(costCents) || costCents <= 0 || !Number.isFinite(factor) || factor <= 0) return 0;
  return Math.ceil(costCents * factor);
}

/** Gross margin in euro cents: what was charged minus what the provider cost. */
export function marginCents(chargedCents: number, costCents: number): number {
  if (!Number.isFinite(chargedCents) || !Number.isFinite(costCents)) return 0;
  return chargedCents - costCents;
}

/** margin / charged, as a percentage, or null when nothing was charged. */
export function marginPercent(chargedCents: number, costCents: number): number | null {
  if (!Number.isFinite(chargedCents) || chargedCents <= 0 || !Number.isFinite(costCents)) return null;
  return ((chargedCents - costCents) / chargedCents) * 100;
}

/** True when the factor is inside the owner's 10x-12.5x band. */
export function factorInBand(factor: number | null | undefined): boolean {
  return typeof factor === "number" && Number.isFinite(factor) && factor >= TARGET_FACTOR_MIN && factor <= TARGET_FACTOR_MAX;
}

/**
 * Parse the optional `tokens` object from a worker report. The shape is
 * `{input, output, cacheRead}`; `inputTokens`, `outputTokens` and `cacheReadTokens`
 * are accepted too because that is how DSH names them. Returns null for anything
 * invalid; a missing object is null, not zero.
 */
export function parseTokenUsage(input: unknown): TokenUsage | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  const pick = (keys: string[]): number | null => {
    for (const key of keys) {
      if (!(key in record) || record[key] === undefined || record[key] === null) continue;
      const value = record[key];
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 1_000_000_000_000) return null;
      return value;
    }
    return 0;
  };
  const tokens = {
    input: pick(["input", "inputTokens"]),
    output: pick(["output", "outputTokens"]),
    cacheRead: pick(["cacheRead", "cacheReadTokens"]),
  };
  if (tokens.input === null || tokens.output === null || tokens.cacheRead === null) return null;
  return { input: tokens.input, output: tokens.output, cacheRead: tokens.cacheRead };
}

/** "$5.00" for whole USD cents, with a minus for negative values. */
export function formatUsdCents(cents: number): string {
  const value = Number.isFinite(cents) ? Math.round(cents) : 0;
  const sign = value < 0 ? "-" : "";
  const absolute = Math.abs(value);
  return `${sign}$${Math.floor(absolute / 100).toLocaleString("en-US")}.${String(absolute % 100).padStart(2, "0")}`;
}

/** "10.4x" or "n/a". */
export function formatFactor(factor: number | null): string {
  return factor === null || !Number.isFinite(factor) ? "n/a" : `${factor.toFixed(1)}x`;
}
