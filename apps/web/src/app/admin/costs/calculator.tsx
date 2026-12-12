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
import { MARKUP, formatEur } from "@/lib/pricing";
import { Icon } from "@/components/icon";
import { maybeT } from "@/components/admin/i18n";
import { useT } from "@/i18n/client";

type PackageOption = { tier: string; name: string; priceCents: number; elitePriceCents?: number };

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
  eliteModelId,
  defaultRate,
  packages,
}: {
  models: AiModel[];
  defaultModelId: string;
  /** The model the Elite variant runs, so its rows are priced with that model. */
  eliteModelId: string;
  defaultRate: number;
  packages: PackageOption[];
}) {
  const t = useT("admin.calculator");
  const tc = useT("admin.common");
  const [modelId, setModelId] = useState(defaultModelId);
  // What a full swarm run really uses: about twenty dollars of Flash tokens at the internal budget.
  const [inputTokens, setInputTokens] = useState("10000000");
  const [outputTokens, setOutputTokens] = useState("5000000");
  const [cacheTokens, setCacheTokens] = useState("20000000");
  const [share, setShare] = useState("85");
  const [rate, setRate] = useState(String(defaultRate));
  const model = models.find((entry) => entry.id === modelId) ?? models[0];
  const eliteModel = models.find((entry) => entry.id === eliteModelId) ?? null;
  const band = { min: String(TARGET_FACTOR_MIN), max: String(TARGET_FACTOR_MAX) };
  // The note of a model comes from src/lib/ai-costs.ts in English; the messages hold it per language.
  const note = maybeT(t, `modelNote.${model.id.replaceAll(".", "_")}`) ?? model.note ?? null;
  const cacheRate = String(effectiveCacheRate(model));

  const result = useMemo(() => {
    const tokens = {
      input: numberFrom(inputTokens),
      output: numberFrom(outputTokens),
      cacheRead: numberFrom(cacheTokens),
    };
    const usd = tokenCostUsd(tokens, model);
    const fx = Number(rate) > 0.5 && Number(rate) < 1.5 ? Number(rate) : defaultRate;
    const eurCents = usdToEurCents(usd, fx);
    const eliteEurCents = eliteModel ? usdToEurCents(tokenCostUsd(tokens, eliteModel), fx) : null;
    const atTen = recommendedPriceCents(eurCents, TARGET_FACTOR_MIN);
    const atTwelve = recommendedPriceCents(eurCents, TARGET_FACTOR_MAX);
    const sharePct = Math.min(100, Math.max(0, Number(share) || 0));

    type Row = {
      key: string;
      name: string;
      elite: boolean;
      priceCents: number;
      roomCents: number;
      costCents: number;
      factor: number | null;
      margin: number;
    };
    // Each package is priced against what its own budget allows: the room is the price divided by
    // the markup, and a run is assumed to use `share` of it. That is why every package has its own
    // cost: a Deep test has a far larger room than a Quick scan.
    const row = (entry: PackageOption, priceCents: number, elite: boolean): Row => {
      const roomCents = Math.floor(priceCents / MARKUP);
      const costCents = Math.round((roomCents * sharePct) / 100);
      return {
        key: `${entry.tier}-${elite ? "elite" : "standard"}`,
        name: entry.name,
        elite,
        priceCents,
        roomCents,
        costCents,
        factor: markupFactor(priceCents, costCents),
        margin: marginCents(priceCents, costCents),
      };
    };
    const packageRows: Row[] = [];
    for (const entry of packages) {
      packageRows.push(row(entry, entry.priceCents, false));
      if (entry.elitePriceCents) packageRows.push(row(entry, entry.elitePriceCents, true));
    }
    return { tokens, usd, fx, eurCents, eliteEurCents, atTen, atTwelve, sharePct, packageRows };
  }, [inputTokens, outputTokens, cacheTokens, model, eliteModel, rate, defaultRate, share, packages]);

  const factorTone = (factor: number | null) =>
    factor === null
      ? "text-slate-500"
      : factor < TARGET_FACTOR_MIN
        ? "text-red-700"
        : factor > TARGET_FACTOR_MAX
          ? "text-amber-700"
          : "text-emerald-700";

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
      <div>
        <div className="text-sm leading-6 text-slate-600">
          <p>{t("intro")}</p>
          <p>{t("introFactor")}</p>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className={`${LABEL} sm:col-span-2`}>
            {t("model")}
            <select value={modelId} onChange={(event) => setModelId(event.target.value)} className={INPUT}>
              {models.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {t("option", { label: entry.label, input: String(entry.inputUsdPerMillion), output: String(entry.outputUsdPerMillion) })}
                </option>
              ))}
            </select>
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
        <p className="mt-3 flex items-start gap-1.5 text-xs leading-5 text-slate-500">
          <Icon name="info" size={15} className="mt-0.5 shrink-0 text-slate-400" />
          <span className="min-w-0">
            {note ? `${note} ` : ""}
            {model.cacheReadUsdPerMillion === null
              ? t("cacheAtInput", { model: model.label, rate: cacheRate })
              : t("cacheAt", { model: model.label, rate: cacheRate })}
          </span>
        </p>
      </div>

      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-[2px] border border-slate-200 bg-slate-50 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{t("scenario")}</p>
            <p className="mt-1 font-mono text-2xl text-slate-900">{formatUsdCents(Math.round(result.usd * 100))}</p>
            <p className="mt-1 font-mono text-sm text-slate-600">{t("rateLine", { amount: formatEur(result.eurCents), rate: result.fx.toFixed(2) })}</p>
            <p className="mt-2 text-[11px] leading-4 text-slate-500">
              {t("assumption", {
                input: result.tokens.input.toLocaleString(),
                output: result.tokens.output.toLocaleString(),
                cache: result.tokens.cacheRead.toLocaleString(),
                model: model.label,
              })}
            </p>
            {eliteModel && result.eliteEurCents !== null ? (
              <p className="mt-1.5 text-[11px] leading-4 text-slate-500">
                {t("eliteLine", {
                  model: eliteModel.label,
                  amount: formatEur(result.eliteEurCents),
                  factor: result.eurCents > 0 ? formatFactor(result.eliteEurCents / result.eurCents) : tc("notAvailable"),
                })}
              </p>
            ) : null}
          </div>
          <div className="rounded-[2px] border border-slate-200 bg-slate-50 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{t("priceAt", band)}</p>
            <p className="mt-1 font-mono text-2xl text-slate-900">{formatEur(result.atTen)}</p>
            <p className="mt-1 font-mono text-sm text-slate-600">{t("atFactor", { amount: formatEur(result.atTwelve), factor: band.max })}</p>
            <p className="mt-2 text-[11px] leading-4 text-slate-500">{t("scenarioHint")}</p>
          </div>
        </div>

        <div className="overflow-x-auto rounded-[2px] border border-slate-200">
          <table className="w-full min-w-[680px] text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
              <tr>
                <th className="px-3 py-2.5">{t("package")}</th>
                <th className="px-3 py-2.5 text-right">{t("price")}</th>
                <th className="px-3 py-2.5 text-right" title={t("roomHint")}>{t("room")}</th>
                <th className="px-3 py-2.5 text-right">{t("cost")}</th>
                <th className="px-3 py-2.5 text-right">{t("factor")}</th>
                <th className="px-3 py-2.5 text-right">{t("margin")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {result.packageRows.map((entry) => (
                <tr key={entry.key} className={entry.elite ? "bg-blue-50/40" : undefined}>
                  <td className="px-3 py-2.5">
                    <span className="flex items-center gap-1.5 text-slate-800">
                      {entry.name}
                      {entry.elite ? (
                        <span className="rounded-[2px] border border-blue-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-blue-700">
                          {t("eliteChip")}
                        </span>
                      ) : null}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-700">{formatEur(entry.priceCents)}</td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-500">{formatEur(entry.roomCents)}</td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-700">{formatEur(entry.costCents)}</td>
                  <td className={`px-3 py-2.5 text-right font-mono ${factorTone(entry.factor)}`}>
                    {entry.factor === null || !Number.isFinite(entry.factor) ? tc("notAvailable") : formatFactor(entry.factor)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-700">{formatEur(entry.margin)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="text-xs leading-5 text-slate-500">
          <p>{t("legendBand", band)}</p>
          <p>{t("legendTones")}</p>
          <p>{t("legendRoom", { markup: String(MARKUP) })}</p>
          <p>{t("legendSpend", { share: String(result.sharePct) })}</p>
        </div>
      </div>
    </div>
  );
}
