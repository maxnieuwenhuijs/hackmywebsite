"use client";

import { useMemo, useState } from "react";
import { formatUsdCents, markupFactor, tokenCostUsd, usdToEurCents, type AiModel } from "@/lib/ai-costs";
import { MARKUP, formatEur } from "@/lib/pricing";
import { useT } from "@/i18n/client";

type PackageOption = { tier: string; name: string; priceCents: number };

const INPUT =
  "mt-1.5 w-full rounded-[2px] border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 outline-none focus:border-blue-700";
const LABEL = "block text-xs font-semibold uppercase tracking-[0.06em] text-slate-500";

/** The share of the budget the lanes get; the gate gets the other 15% of a normal run. */
const LANE_SLICE = 0.85;

function numberFrom(value: string): number {
  const parsed = Number(String(value).replace(/[\s,]/g, ""));
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

/**
 * The Elite model: the lanes of an Elite run keep Flash and exactly the money of a normal run, and
 * only the gate runs Ultra with `gateMultiplier` times its normal slice. The Elite price is the base
 * price times (0.85 + 0.15 * m), so the surcharge is the gate's stronger model and nothing else.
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
  const [share, setShare] = useState("100");
  const [gateMultiplier, setGateMultiplier] = useState("4");
  const [rate, setRate] = useState(String(defaultRate));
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
    const gateM = Number(gateMultiplier) > 0 && Number(gateMultiplier) <= 20 ? Number(gateMultiplier) : 4;
    const standardUsd = tokenCostUsd(tokens, standard);
    const eliteUsd = elite ? tokenCostUsd(tokens, elite) : standardUsd;
    const ratio = standardUsd > 0 ? eliteUsd / standardUsd : 1;
    const totalTokens = tokens.input + tokens.output + tokens.cacheRead;
    const tokensPerUsd = standardUsd > 0 ? totalTokens / standardUsd : 0;

    type Row = {
      tier: string;
      name: string;
      currentPriceCents: number;
      flashCostCents: number;
      laneCostCents: number;
      gateCostCents: number;
      eliteCostCents: number;
      priceCents: number;
      elitePriceCents: number;
      marginCents: number;
      flashTokens: number;
      gateTokens: number;
    };
    const rows: Row[] = packages.map((entry) => {
      // A normal run burns its whole base budget on Flash: price divided by the markup. An Elite run
      // keeps the lanes at exactly that 85%, and the gate gets 15% x m of it on Ultra.
      const baseBudgetCents = Math.floor(entry.priceCents / MARKUP);
      const spend = sharePct / 100;
      const flashCostCents = Math.round(baseBudgetCents * spend);
      const laneCostCents = Math.round(baseBudgetCents * LANE_SLICE * spend);
      const gateCostCents = Math.round(baseBudgetCents * (1 - LANE_SLICE) * gateM * spend);
      const eliteCostCents = laneCostCents + gateCostCents;
      const priceCents = Math.round(flashCostCents * factors);
      const elitePriceCents = Math.round(eliteCostCents * factors);
      return {
        tier: entry.tier,
        name: entry.name,
        currentPriceCents: entry.priceCents,
        flashCostCents,
        laneCostCents,
        gateCostCents,
        eliteCostCents,
        priceCents,
        elitePriceCents,
        marginCents: elitePriceCents - eliteCostCents,
        flashTokens: Math.round((flashCostCents / 100 / fx) * tokensPerUsd),
        gateTokens: Math.round((gateCostCents / 100 / fx) * tokensPerUsd / (ratio || 1)),
      };
    });
    return { tokens, fx, factors, sharePct, gateM, standardUsd, eliteUsd, ratio, rows };
  }, [inputTokens, outputTokens, cacheTokens, standard, elite, factor, share, gateMultiplier, rate, defaultRate, packages]);

  const multiplier = (LANE_SLICE + (1 - LANE_SLICE) * result.gateM).toFixed(2);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className={LABEL}>
          {t("marginFactor")}
          <input value={factor} onChange={(event) => setFactor(event.target.value)} inputMode="decimal" className={INPUT} />
        </label>
        <label className={LABEL}>
          {t("gateMultiplier")}
          <input value={gateMultiplier} onChange={(event) => setGateMultiplier(event.target.value)} inputMode="decimal" className={INPUT} />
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
          {t("hybridLine", {
            m: String(result.gateM),
            multiplier,
            ratio: result.ratio.toFixed(2),
            standard: standard.label,
            elite: elite?.label ?? standard.label,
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
              <th className="px-3 py-2.5 text-right">{t("costStandard")}</th>
              <th className="px-3 py-2.5 text-right">{t("costElite")}</th>
              <th className="px-3 py-2.5 text-right">{t("priceStandard")}</th>
              <th className="px-3 py-2.5 text-right">{t("priceElite")}</th>
              <th className="px-3 py-2.5 text-right">{t("margin")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {result.rows.map((entry) => {
              const marker = markupFactor(entry.currentPriceCents, entry.flashCostCents);
              return (
                <tr key={entry.tier}>
                  <td className="px-3 py-2.5">
                    <span className="block text-slate-800">{entry.name}</span>
                    <span className="block font-mono text-[11px] text-slate-400">
                      {t("currentPrice", { amount: formatEur(entry.currentPriceCents) })}
                      {marker === null || !Number.isFinite(marker) ? "" : ` \u00b7 ${marker.toFixed(1)}x`}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-700">
                    {formatEur(entry.flashCostCents)}
                    <span className="block text-[10px] text-slate-400">{entry.flashTokens.toLocaleString()} tok</span>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-700">
                    {formatEur(entry.eliteCostCents)}
                    <span className="block text-[10px] text-slate-400">
                      {t("splitPart", {
                        lanes: formatEur(entry.laneCostCents),
                        gate: formatEur(entry.gateCostCents),
                        tokens: entry.gateTokens.toLocaleString(),
                      })}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-900">{formatEur(entry.priceCents)}</td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-900">{formatEur(entry.elitePriceCents)}</td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-700">{formatEur(entry.marginCents)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="text-xs leading-5 text-slate-500">
        <p>{t("legendHybrid", { m: String(result.gateM), multiplier, ratio: result.ratio.toFixed(2) })}</p>
        <p>{t("legendFactor", { factor: String(result.factors) })}</p>
        <p>{t("legendMix")}</p>
      </div>
    </div>
  );
}
