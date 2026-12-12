import Link from "next/link";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { PACKAGES, PREMIUM_MODEL } from "@/lib/packages";
import { formatEur } from "@/lib/pricing";
import {
  AI_MODELS,
  DEFAULT_CALC_MODEL_ID,
  TARGET_FACTOR_MAX,
  TARGET_FACTOR_MIN,
  aiUsdEurRate,
  factorInBand,
  formatFactor,
  formatUsdCents,
  marginCents,
  marginPercent,
  markupFactor,
  modelFor,
  tokenCostUsd,
  usdToEurCents,
} from "@/lib/ai-costs";
import { CARD, HelpLine, LINK, PageHeader, Stat, StatusChip, TABLE_HEAD, humanize, runTone, utc } from "@/components/admin/ui";
import { codeLabel, rich } from "@/components/admin/i18n";
import { Icon } from "@/components/icon";
import { getT } from "@/i18n/server";
import { CostCalculator } from "./calculator";

export const dynamic = "force-dynamic";

type RunRow = {
  id: string;
  host: string;
  tier: string;
  status: string;
  createdAt: Date;
  finishedAt: Date | null;
  customer: string;
  budgetCents: number;
  internalCostCents: number;
  chargedCents: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  aiModel: string | null;
  aiProvider: string | null;
  requestedModel: string | null;
  premium: boolean;
  apiCostUsdCents: number | null;
  apiCostEurCents: number | null;
  aiUsdEurRate: number | null;
  retest: boolean;
};

type PricedRow = RunRow & {
  tokens: number;
  usdCents: number | null;
  eurCents: number | null;
  costCents: number;
  fromTokens: boolean;
  factor: number | null;
  margin: number;
  marginPct: number | null;
};

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[middle - 1] + sorted[middle]) / 2) : sorted[middle];
}

function factorTone(factor: number | null): string {
  if (factor === null) return "text-slate-400";
  if (!factorInBand(factor)) return factor < TARGET_FACTOR_MIN ? "text-red-700" : "text-amber-700";
  return "text-emerald-700";
}

export default async function AdminCostsPage() {
  await requireAdmin();
  const t = await getT("admin.costs");
  const tc = await getT("admin.common");
  const te = await getT("admin.enums");
  const configuredRate = aiUsdEurRate();
  const noAddress = tc("noAddress");
  const band = { min: String(TARGET_FACTOR_MIN), max: String(TARGET_FACTOR_MAX) };
  // A factor that cannot be computed reads "n/a" in English, as formatFactor wrote it, and in words per language.
  const factorText = (factor: number | null) => (factor === null || !Number.isFinite(factor) ? tc("notAvailable") : formatFactor(factor));
  const quick = PACKAGES.find((entry) => entry.tier === "RECON") ?? PACKAGES[0];

  const runs = await prisma.run.findMany({
    orderBy: { createdAt: "desc" },
    take: 200,
    select: {
      id: true,
      host: true,
      tier: true,
      status: true,
      createdAt: true,
      finishedAt: true,
      customerBudgetCents: true,
      internalCostCents: true,
      chargedCents: true,
      inputTokens: true,
      outputTokens: true,
      cacheReadTokens: true,
      aiModel: true,
      aiProvider: true,
      requestedModel: true,
      premium: true,
      apiCostUsdCents: true,
      apiCostEurCents: true,
      aiUsdEurRate: true,
      retestOfRunId: true,
      user: { select: { email: true } },
    },
  });

  const rows: PricedRow[] = runs.map((run) => {
    const base: RunRow = {
      id: run.id,
      host: run.host,
      tier: run.tier,
      status: run.status,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
      customer: run.user.email || noAddress,
      budgetCents: run.customerBudgetCents,
      internalCostCents: run.internalCostCents,
      chargedCents: run.chargedCents,
      inputTokens: run.inputTokens,
      outputTokens: run.outputTokens,
      cacheReadTokens: run.cacheReadTokens,
      aiModel: run.aiModel,
      aiProvider: run.aiProvider,
      requestedModel: run.requestedModel,
      premium: run.premium,
      apiCostUsdCents: run.apiCostUsdCents,
      apiCostEurCents: run.apiCostEurCents,
      aiUsdEurRate: run.aiUsdEurRate,
      retest: Boolean(run.retestOfRunId),
    };
    const model = modelFor(run.aiModel);
    const tokenTotal = run.inputTokens + run.outputTokens + run.cacheReadTokens;
    const tokens = { input: run.inputTokens, output: run.outputTokens, cacheRead: run.cacheReadTokens };
    // The worker's report freezes the provider cost. Older or mock runs have only the
    // metered internal cost, which is not token-derived; the table marks that fallback.
    // A stored 0 is "no report", not a free run: a run without token counts would otherwise show a
    // factor of n/a. Fall back to the metered internal cost, which the page's footnote promises.
    const knownUsd = run.apiCostUsdCents && run.apiCostUsdCents > 0 ? run.apiCostUsdCents : null;
    const knownEur = run.apiCostEurCents && run.apiCostEurCents > 0 ? run.apiCostEurCents : null;
    const usdCents =
      knownUsd ?? (model && tokenTotal > 0 ? Math.round(tokenCostUsd(tokens, model) * 100) : null);
    const eurCents =
      knownEur ?? (usdCents !== null ? usdToEurCents(usdCents / 100, run.aiUsdEurRate ?? configuredRate) : null);
    const fromTokens = usdCents !== null;
    const costCents = eurCents ?? run.internalCostCents;
    return {
      ...base,
      tokens: tokenTotal,
      usdCents,
      eurCents,
      costCents,
      fromTokens,
      factor: markupFactor(run.chargedCents, costCents),
      margin: marginCents(run.chargedCents, costCents),
      marginPct: marginPercent(run.chargedCents, costCents),
    };
  });

  const tokenRows = rows.filter((row) => row.fromTokens);
  const totalInput = tokenRows.reduce((sum, row) => sum + row.inputTokens, 0);
  const totalOutput = tokenRows.reduce((sum, row) => sum + row.outputTokens, 0);
  const totalCache = tokenRows.reduce((sum, row) => sum + row.cacheReadTokens, 0);
  const totalUsdCents = tokenRows.reduce((sum, row) => sum + (row.usdCents ?? 0), 0);
  const totalEurCents = tokenRows.reduce((sum, row) => sum + (row.eurCents ?? 0), 0);
  const totalChargedCents = tokenRows.reduce((sum, row) => sum + row.chargedCents, 0);
  const totalMarginCents = totalChargedCents - totalEurCents;
  const weightedFactor = markupFactor(totalChargedCents, totalEurCents);

  const tiers = ["RECON", "PENTEST", "DEEP"] as const;
  const tierRows = tiers.map((tier) => {
    const pkg = PACKAGES.find((entry) => entry.tier === tier);
    const priced = tokenRows.filter((row) => row.tier === tier && row.status !== "FAILED" && row.status !== "CANCELLED");
    const costMedian = median(priced.map((row) => row.eurCents ?? 0).filter((value) => value > 0));
    return {
      tier,
      name: pkg?.name ?? tier,
      priceCents: pkg?.priceCents ?? 0,
      runs: priced.length,
      costMedianCents: costMedian,
      factor: costMedian ? markupFactor(pkg?.priceCents ?? 0, costMedian) : null,
      atTen: costMedian ? Math.ceil(costMedian * TARGET_FACTOR_MIN) : null,
      atTwelve: costMedian ? Math.ceil(costMedian * TARGET_FACTOR_MAX) : null,
    };
  });

  return (
    <div>
      <PageHeader
        eyebrow={t("eyebrow")}
        title={t("title")}
        lead={
          <>
            <span className="block">{t("lead.tokens")}</span>
            <span className="block">{t("lead.currency")}</span>
            <span className="block">{t("lead.band", band)}</span>
          </>
        }
      />

      {tokenRows.length === 0 ? (
        <div className="mt-6 flex items-start gap-3 rounded-[2px] border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
          <Icon name="warning" size={18} className="mt-0.5 shrink-0 text-amber-700" />
          <div>
            <p>{t("noTokens.title")}</p>
            <p>{rich(t, "noTokens.fallback", { metered: <span className="font-mono text-xs">{t("runs.meteredWord")}</span> })}</p>
            <p>
              {/* tokens and model are the field names of the worker report: code, the same in every language. */}
              {rich(t, "noTokens.fill", {
                tokens: <span className="font-mono text-xs">tokens</span>,
                model: <span className="font-mono text-xs">model</span>,
              })}
            </p>
          </div>
        </div>
      ) : null}

      <section className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label={t("stats.usd")}
          id="Provider cost (USD)"
          value={totalUsdCents ? formatUsdCents(totalUsdCents) : formatUsdCents(0)}
          note={t("stats.usdNote", { count: tokenRows.length })}
          icon="savings"
        />
        <Stat
          label={t("stats.eur")}
          id="Provider cost (EUR)"
          value={formatEur(totalEurCents)}
          note={t("stats.eurNote", { rate: configuredRate.toFixed(2) })}
          icon="euro_symbol"
        />
        <Stat
          label={t("stats.charged")}
          id="Charged to customers"
          value={formatEur(totalChargedCents)}
          note={tokenRows.length ? t("stats.chargedNote", { factor: factorText(weightedFactor) }) : t("stats.noTokens")}
          icon="payments"
        />
        <Stat
          label={t("stats.margin")}
          id="Gross margin"
          value={formatEur(totalMarginCents)}
          note={
            totalChargedCents > 0
              ? t("stats.marginNote", { pct: (((totalChargedCents - totalEurCents) / totalChargedCents) * 100).toFixed(1) })
              : tc("notAvailable")
          }
          icon="trending_up"
        />
      </section>

      <section className={`mt-6 p-5 ${CARD}`}>
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">{t("calculator.heading")}</h2>
            <HelpLine className="mt-1">
              {t("calculator.source")} {t("calculator.compare", { price: formatEur(quick.priceCents), name: quick.name })}
            </HelpLine>
          </div>
          <Link className={`${LINK} text-sm`} href="https://www.orcarouter.ai/nl/models/orca/orcacyber-ultra-1.0" target="_blank" rel="noreferrer">
            {t("calculator.link")}
          </Link>
        </div>
        <div className="mt-5">
          <CostCalculator
            models={AI_MODELS}
            defaultModelId={DEFAULT_CALC_MODEL_ID}
            eliteModelId={PREMIUM_MODEL}
            defaultRate={configuredRate}
            packages={PACKAGES.map((entry) => ({
              tier: entry.tier,
              name: entry.name,
              priceCents: entry.priceCents,
              elitePriceCents: entry.premium?.priceCents,
            }))}
          />
        </div>
      </section>

      <section className={`mt-6 overflow-hidden ${CARD}`}>
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">{t("packages.heading")}</h2>
          <HelpLine className="mt-1">
            {t("packages.median")} {t("packages.cheap", { min: band.min })}
          </HelpLine>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className={TABLE_HEAD}>
              <tr>
                <th className="px-5 py-3">{t("packages.package")}</th>
                <th className="px-5 py-3">{t("packages.price")}</th>
                <th className="px-5 py-3">{t("packages.runs")}</th>
                <th className="px-5 py-3">{t("packages.cost")}</th>
                <th className="px-5 py-3">{t("packages.factor")}</th>
                <th className="px-5 py-3">{t("packages.priceAt", { factor: band.min })}</th>
                <th className="px-5 py-3">{t("packages.priceAt", { factor: band.max })}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {tierRows.map((row) => (
                <tr key={row.tier}>
                  <td className="px-5 py-3 font-medium text-slate-900">
                    {row.name}
                    <span className="ml-2 font-mono text-[10px] uppercase text-slate-400">{row.tier}</span>
                  </td>
                  <td className="px-5 py-3 font-mono text-slate-700">{formatEur(row.priceCents)}</td>
                  <td className="px-5 py-3 text-slate-600">{row.runs}</td>
                  <td className="px-5 py-3 font-mono text-slate-700">
                    {row.costMedianCents === null ? t("packages.noData") : formatEur(row.costMedianCents)}
                  </td>
                  <td className={`px-5 py-3 font-mono ${factorTone(row.factor)}`}>{factorText(row.factor)}</td>
                  <td className="px-5 py-3 font-mono text-slate-700">{row.atTen === null ? tc("notAvailable") : formatEur(row.atTen)}</td>
                  <td className="px-5 py-3 font-mono text-slate-700">{row.atTwelve === null ? tc("notAvailable") : formatEur(row.atTwelve)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className={`mt-6 overflow-hidden ${CARD}`}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">{t("runs.heading")}</h2>
            <HelpLine className="mt-1">
              {t("runs.newest")}{" "}
              {t("runs.tokens", {
                input: totalInput.toLocaleString("en-GB"),
                output: totalOutput.toLocaleString("en-GB"),
                cache: totalCache.toLocaleString("en-GB"),
              })}
            </HelpLine>
          </div>
          <p className="text-xs text-slate-500">
            {t("runs.band")} <span className="font-mono">{t("runs.range", band)}</span>
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1180px] text-left text-sm">
            <thead className={TABLE_HEAD}>
              <tr>
                <th className="px-4 py-3">{t("runs.created")}</th>
                <th className="px-4 py-3">{t("runs.customer")}</th>
                <th className="px-4 py-3">{t("runs.target")}</th>
                <th className="px-4 py-3">{t("runs.tierStatus")}</th>
                <th className="px-4 py-3">{t("runs.model")}</th>
                <th className="px-4 py-3">{t("runs.tokensColumn")}</th>
                <th className="px-4 py-3">{t("runs.usd")}</th>
                <th className="px-4 py-3">{t("runs.eur")}</th>
                <th className="px-4 py-3">{t("runs.budget")}</th>
                <th className="px-4 py-3">{t("runs.charged")}</th>
                <th className="px-4 py-3">{t("runs.factor")}</th>
                <th className="px-4 py-3">{t("runs.margin")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.length === 0 ? (
                <tr>
                  <td className="px-4 py-10 text-sm text-slate-500" colSpan={12}>
                    {t("runs.empty")}
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr key={row.id} className="align-top hover:bg-slate-50">
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-500">{utc(row.createdAt)}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">{row.customer}</td>
                    <td className="px-4 py-3">
                      <Link className="font-medium text-slate-900 hover:text-blue-700" href={`/admin/runs/${row.id}`}>
                        {row.host}
                      </Link>
                      <p className="mt-1 font-mono text-[10px] text-slate-400">{row.id}</p>
                    </td>
                    <td className="px-4 py-3">
                      <p className="text-xs text-slate-600">{humanize(row.tier)}</p>
                      {row.premium ? <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-blue-700">{t("runs.elite")}</p> : null}
                      <div className="mt-1">
                        <StatusChip tone={runTone(row.status)}>{codeLabel(te, "runStatus", row.status)}</StatusChip>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {row.aiModel || row.requestedModel ? (
                        <span className="font-mono text-[11px]">{modelFor(row.aiModel ?? row.requestedModel)?.label ?? row.aiModel ?? row.requestedModel}</span>
                      ) : (
                        <span className="text-slate-400">{t("runs.notReported")}</span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {row.tokens > 0 ? (
                        <span>
                          {row.inputTokens.toLocaleString("en-GB")} / {row.outputTokens.toLocaleString("en-GB")} /{" "}
                          {row.cacheReadTokens.toLocaleString("en-GB")}
                        </span>
                      ) : (
                        <span className="text-slate-400">{t("runs.notReported")}</span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {row.usdCents === null ? <span className="text-slate-400">{tc("notAvailable")}</span> : formatUsdCents(row.usdCents)}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {row.eurCents === null ? <span className="text-slate-400">{tc("notAvailable")}</span> : formatEur(row.eurCents)}
                      {!row.fromTokens && row.internalCostCents > 0 ? (
                        <p className="mt-1 text-[10px] text-slate-400">{t("runs.metered", { amount: formatEur(row.internalCostCents) })}</p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">{row.retest ? t("runs.freeRetest") : formatEur(row.budgetCents)}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">{formatEur(row.chargedCents)}</td>
                    <td className={`px-4 py-3 font-mono text-xs ${factorTone(row.factor)}`}>{factorText(row.factor)}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {formatEur(row.margin)}
                      {row.marginPct !== null ? <p className="mt-1 text-[10px] text-slate-400">{row.marginPct.toFixed(1)}%</p> : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="space-y-1 border-t border-slate-200 px-5 py-3">
          <HelpLine icon="functions">{t("runs.factorRule")}</HelpLine>
          <HelpLine icon="functions">{t("runs.marginRule")}</HelpLine>
        </div>
      </section>
    </div>
  );
}
