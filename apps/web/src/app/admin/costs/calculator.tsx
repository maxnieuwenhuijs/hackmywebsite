"use client";

import { useMemo, useState } from "react";
import { formatUsdCents, markupFactor, tokenCostUsd, usdToEurCents, type AiModel } from "@/lib/ai-costs";
import { MARKUP, formatEur } from "@/lib/pricing";
import { Icon } from "@/components/icon";
import { useT } from "@/i18n/client";

type PackageOption = { tier: string; name: string; priceCents: number };

const INPUT =
  "mt-1.5 w-full rounded-[2px] border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 outline-none focus:border-blue-700";
const LABEL = "block text-xs font-semibold uppercase tracking-[0.06em] text-slate-500";

function numberFrom(value: string): number {
  const parsed = Number(String(value).replace(/[\s,]/g, ""));
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

/**
 * The cost calculator. A package burns its budget: the budget is the current price divided by the
 * markup (the rule the prices were built on), and a run uses `share` of it. The margin factor is an
 * input that turns that cost into a price, and the Elite variant burns exactly the same tokens on a
 * more expensive model, so its cost and price are the standard ones times the model's cost ratio.
 */
export function CostCalculator({
  models,
  standardModelId,
  eliteModelId,
  defaultRate,
  packages,
}: {
  models: AiModel[];
  standardModelId: string;
  eliteModelId: string;
  defaultRate: number;
  packages: PackageOption[];
}) {
  const t = useT("admin.calculator");
  const [factor, setFactor] = useState(String(MARKUP));
  // The fee covers the run's whole internal budget (the rule in src/lib/pricing.ts), so the\n  // default is a full budget; a lower share models a run that stops early.\n  const [share, setShare] = useState("100");
  const [rate, setRate] = useState(String(defaultRate));
  // The mix of a run, as ratios: 10 input, 5 output and 20 cache-read tokens.
  const [inputTokens, setInputTokens] = useState("10000000");
  const [outputTokens, setOutputTokens] = useState("5000000");
  const [cacheTokens, setCacheTokens] = useState("20000000");
  const standard = models.find((entry) => entry.id === standardModelId) ?? models[0];
  const elite = models.find((entry) => entry.id === eliteModelId) ?? null;

  const result = useMemo(() => {
    const tokens = {
      input: numberFrom(inputTokens),
      output: numberFrom(outputTokens),
      cacheRead: numberFrom(cacheTokens),
    };
    const fx = Number(rate) > 0.5 && Number(rate) < 1.5 ? Number(rate) : defaultRate;
    const factors = Number(factor) > 0 && Number(factor) <= 100 ? Number(factor) : MARKUP;
    const sharePct = Math.min(100, Math.max(0, Number(share) || 0));
    const standardUsd = tokenCostUsd(tokens, standard);
    const eliteUsd = elite ? tokenCostUsd(tokens, elite) : standardUsd;
    const ratio = standardUsd > 0 ? eliteUsd / standardUsd : 1;
    // What one dollar of this mix costs, so a budget can be turned into tokens of the same mix.
    const totalTokens = tokens.input + tokens.output + tokens.cacheRead;

    type Row = {
      tier: string;
      name: string;
      currentPriceCents: number;
      budgetCents: number;
      costCents: number;
      eliteCostCents: number;
      priceCents: number;
      elitePriceCents: number;
      marginCents: number;
      marginPct: number;
      tokens: number;
    };
    const rows: Row[] = packages.map((entry) => {
      const budgetCents = Math.floor(entry.priceCents / MARKUP);
      const costCents = Math.round((budgetCents * sharePct) / 100);
      const eliteCostCents = Math.round(costCents * ratio);
      const priceCents = Math.round(costCents * factors);
      const elitePriceCents = Math.round(eliteCostCents * factors);
      const tokensForCost = standardUsd > 0 ? Math.round((costCents / 100 / fx / standardUsd) * totalTokens) : 0;
      return {
        tier: entry.tier,
        name: entry.name,
        currentPriceCents: entry.priceCents,
        budgetCents,
        costCents,
        eliteCostCents,
        priceCents,
        elitePriceCents,
        marginCents: priceCents - costCents,
        marginPct: priceCents > 0 ? Math.round(((priceCents - costCents) / priceCents) * 100) : 0,
        tokens: tokensForCost,
      };
    });
    return { tokens, fx, factors, sharePct, standardUsd, eliteUsd, ratio, rows, totalTokens };
  }, [inputTokens, outputTokens, cacheTokens, standard, elite, factor, share, rate, defaultRate, packages]);

  const ratioText = result.ratio.toFixed(2);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className={LABEL}>
          {t("marginFactor")}
          <input value={factor} onChange={(event) => setFactor(event.target.value)} inputMode="decimal" className={INPUT} />
        </label>
        <label className={LABEL}>
          {t("share")}
          <input value={share} onChange={(event) => setShare(event.target.value)} inputMode="numeric" className={INPUT} />
        </label>
        <label className={LABEL}>
          {t("rate")}
          <input value={rate} onChange={(event) => setRate(event.target.value)} inputMode="decimal" className={INPUT} />
        </label>
        <label className={LABEL}>
          {t("input")}
          <input value={inputTokens} onChange={(event) => setInputTokens(event.target.value)} inputMode="numeric" className={INPUT} />
        </label>
        <label className={LABEL}>
          {t("output")}
          <input value={outputTokens} onChange={(event) => setOutputTokens(event.target.value)} inputMode="numeric" className={INPUT} />
        </label>
        <label className={LABEL}>
          {t("cache")}
          <input value={cacheTokens} onChange={(event) => setCacheTokens(event.target.value)} inputMode="numeric" className={INPUT} />
        </label>
      </div>

      <div className="rounded-[2px] border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-600">
        <p>
          {t("mixLine", {
            standard: standard.label,
            elite: elite?.label ?? standard.label,
            ratio: ratioText,
            share: String(result.sharePct),
            factor: String(result.factors),
          })}
        </p>
        <p className="mt-1 text-slate-500">
          {t("scenarioLine", {
            standard: `${formatUsdCents(Math.round(result.standardUsd * 100))} (${formatEur(usdToEurCents(result.standardUsd, result.fx))})`,
            elite: `${formatUsdCents(Math.round(result.eliteUsd * 100))} (${formatEur(usdToEurCents(result.eliteUsd, result.fx))})`,
          })}
        </p>
      </div>

      <div className="overflow-x-auto rounded-[2px] border border-slate-200">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
            <tr>
              <th className="px-3 py-2.5">{t("package")}</th>
              <th className="px-3 py-2.5 text-right">{t("budget")}</th>
              <th className="px-3 py-2.5 text-right">{t("costStandard")}</th>
              <th className="px-3 py-2.5 text-right">{t("costElite")}</th>
              <th className="px-3 py-2.5 text-right">{t("priceStandard")}</th>
              <th className="px-3 py-2.5 text-right">{t("priceElite")}</th>
              <th className="px-3 py-2.5 text-right">{t("margin")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {result.rows.map((entry) => {
              const marker = markupFactor(entry.currentPriceCents, entry.costCents);
              return (
                <tr key={entry.tier}>
                  <td className="px-3 py-2.5">
                    <span className="block text-slate-800">{entry.name}</span>
                    <span className="block font-mono text-[11px] text-slate-400">
                      {t("currentPrice", { amount: formatEur(entry.currentPriceCents) })}
                      {marker === null || !Number.isFinite(marker) ? "" : ` · ${marker.toFixed(1)}x`}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-500">{formatEur(entry.budgetCents)}</td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-700">
                    {formatEur(entry.costCents)}
                    <span className="block text-[10px] text-slate-400">{entry.tokens.toLocaleString()} tok</span>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-700">
                    {formatEur(entry.eliteCostCents)}
                    <span className="block text-[10px] text-slate-400">{entry.tokens.toLocaleString()} tok</span>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-900">{formatEur(entry.priceCents)}</td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-900">{formatEur(entry.elitePriceCents)}</td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-700">
                    {formatEur(entry.marginCents)}
                    <span className="block text-[10px] text-slate-400">{entry.marginPct}%</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="text-xs leading-5 text-slate-500">
        <p>{t("legendElite", { ratio: ratioText })}</p>
        <p>{t("legendBudget", { markup: String(MARKUP), share: String(result.sharePct) })}</p>
        <p>{t("legendFactor", { factor: String(result.factors) })}</p>
        <p className="flex items-start gap-1.5">
          <Icon name="info" size={15} className="mt-0.5 shrink-0 text-slate-400" />
          <span>{t("legendMix")}</span>
        </p>
      </div>
    </div>
  );
}
