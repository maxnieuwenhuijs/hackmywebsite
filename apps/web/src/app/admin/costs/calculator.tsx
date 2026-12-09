"use client";

import { useMemo, useState } from "react";
import {
  TARGET_FACTOR_MAX,
  TARGET_FACTOR_MIN,
  effectiveCacheRate,
  formatFactor,
  formatUsdCents,
  marginCents,
  markupFactor,
  recommendedPriceCents,
  tokenCostUsd,
  usdToEurCents,
  type AiModel,
} from "@/lib/ai-costs";
import { formatEur } from "@/lib/pricing";

type PackageOption = { tier: string; name: string; priceCents: number };

const INPUT =
  "mt-1.5 w-full rounded-[2px] border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 outline-none focus:border-blue-700";
const LABEL = "block text-xs font-semibold uppercase tracking-[0.06em] text-slate-500";

function numberFrom(value: string): number {
  const parsed = Number(String(value).replace(/[\s,]/g, ""));
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

export function CostCalculator({
  models,
  defaultModelId,
  defaultRate,
  packages,
}: {
  models: AiModel[];
  defaultModelId: string;
  defaultRate: number;
  packages: PackageOption[];
}) {
  const [modelId, setModelId] = useState(defaultModelId);
  const [inputTokens, setInputTokens] = useState("5000000");
  const [outputTokens, setOutputTokens] = useState("500000");
  const [cacheTokens, setCacheTokens] = useState("0");
  const [rate, setRate] = useState(String(defaultRate));
  const model = models.find((entry) => entry.id === modelId) ?? models[0];

  const result = useMemo(() => {
    const tokens = {
      input: numberFrom(inputTokens),
      output: numberFrom(outputTokens),
      cacheRead: numberFrom(cacheTokens),
    };
    const usd = tokenCostUsd(tokens, model);
    const fx = Number(rate) > 0.5 && Number(rate) < 1.5 ? Number(rate) : defaultRate;
    const eurCents = usdToEurCents(usd, fx);
    const atTen = recommendedPriceCents(eurCents, TARGET_FACTOR_MIN);
    const atTwelve = recommendedPriceCents(eurCents, TARGET_FACTOR_MAX);
    const packageRows = packages.map((entry) => {
      const factor = markupFactor(entry.priceCents, eurCents);
      return { ...entry, factor, margin: marginCents(entry.priceCents, eurCents) };
    });
    return { tokens, usd, fx, eurCents, atTen, atTwelve, packageRows };
  }, [inputTokens, outputTokens, cacheTokens, model, rate, defaultRate, packages]);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div>
        <p className="text-sm leading-6 text-slate-600">
          Reken een run door met de providerprijzen. De uitkomst is de kale API-kost; de portal verkoopt in euro en de
          factor hieronder is de verhouding tussen verkoopprijs en die kost.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className={`${LABEL} sm:col-span-2`}>
            Model
            <select value={modelId} onChange={(event) => setModelId(event.target.value)} className={INPUT}>
              {models.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label} — ${entry.inputUsdPerMillion}/M in, ${entry.outputUsdPerMillion}/M out
                </option>
              ))}
            </select>
          </label>
          <label className={LABEL}>
            Input tokens
            <input value={inputTokens} onChange={(event) => setInputTokens(event.target.value)} inputMode="numeric" className={INPUT} />
          </label>
          <label className={LABEL}>
            Output tokens
            <input value={outputTokens} onChange={(event) => setOutputTokens(event.target.value)} inputMode="numeric" className={INPUT} />
          </label>
          <label className={LABEL}>
            Cache-read tokens
            <input value={cacheTokens} onChange={(event) => setCacheTokens(event.target.value)} inputMode="numeric" className={INPUT} />
          </label>
          <label className={LABEL}>
            EUR per USD
            <input value={rate} onChange={(event) => setRate(event.target.value)} inputMode="decimal" className={INPUT} />
          </label>
        </div>
        <p className="mt-3 text-xs leading-5 text-slate-500">
          {model.note ?? ""} Cache-read wordt bij {model.label} gerekend tegen{" "}
          {model.cacheReadUsdPerMillion === null
            ? `de inputprijs ($${effectiveCacheRate(model)}/M), omdat de provider geen aparte cachereprijs noemt`
            : `$${effectiveCacheRate(model)}/M`}
          .
        </p>
      </div>

      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-[2px] border border-slate-200 bg-slate-50 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">API-kost</p>
            <p className="mt-1 font-mono text-2xl text-slate-900">{formatUsdCents(Math.round(result.usd * 100))}</p>
            <p className="mt-1 font-mono text-sm text-slate-600">{formatEur(result.eurCents)} · koers {result.fx.toFixed(2)}</p>
          </div>
          <div className="rounded-[2px] border border-slate-200 bg-slate-50 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Prijs bij 10x / 12,5x</p>
            <p className="mt-1 font-mono text-2xl text-slate-900">{formatEur(result.atTen)}</p>
            <p className="mt-1 font-mono text-sm text-slate-600">{formatEur(result.atTwelve)} bij 12,5x</p>
          </div>
        </div>

        <div className="overflow-x-auto rounded-[2px] border border-slate-200">
          <table className="w-full min-w-[520px] text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
              <tr>
                <th className="px-3 py-2.5">Pakket</th>
                <th className="px-3 py-2.5">Huidige prijs</th>
                <th className="px-3 py-2.5">Factor</th>
                <th className="px-3 py-2.5">Marge</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {result.packageRows.map((entry) => {
                const factor = entry.factor;
                const tone =
                  factor === null
                    ? "text-slate-500"
                    : factor < TARGET_FACTOR_MIN
                      ? "text-red-700"
                      : factor > TARGET_FACTOR_MAX
                        ? "text-amber-700"
                        : "text-emerald-700";
                return (
                  <tr key={entry.tier}>
                    <td className="px-3 py-2.5 text-slate-800">{entry.name}</td>
                    <td className="px-3 py-2.5 font-mono text-slate-700">{formatEur(entry.priceCents)}</td>
                    <td className={`px-3 py-2.5 font-mono ${tone}`}>{formatFactor(factor)}</td>
                    <td className="px-3 py-2.5 font-mono text-slate-700">{formatEur(entry.margin)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs leading-5 text-slate-500">
          Groen is binnen de band van {TARGET_FACTOR_MIN}x–{TARGET_FACTOR_MAX}x. Rood is te dun, amber is boven de
          band (meer marge, maar mogelijk te duur voor de klant).
        </p>
      </div>
    </div>
  );
}
