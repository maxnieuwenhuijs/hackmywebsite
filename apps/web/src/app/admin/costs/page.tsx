import Link from "next/link";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { PACKAGES } from "@/lib/packages";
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
import { CARD, LINK, PageHeader, Stat, StatusChip, TABLE_HEAD, humanize, runTone, utc } from "@/components/admin/ui";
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
  const configuredRate = aiUsdEurRate();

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
      customer: run.user.email || "no address",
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
    const usdCents =
      run.apiCostUsdCents ??
      (model && tokenTotal > 0 ? Math.round(tokenCostUsd(tokens, model) * 100) : null);
    const eurCents =
      run.apiCostEurCents ??
      (usdCents !== null ? usdToEurCents(usdCents / 100, run.aiUsdEurRate ?? configuredRate) : null);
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
        eyebrow="Operations"
        title="What a run costs, and what is left."
        lead="Token counts and the API cost the worker reports, next to what the customer paid. Provider prices are in USD, the portal sells in EUR; the conversion is shown on every block. The 10x-12.5x band is the markup guardrail."
      />

      {tokenRows.length === 0 ? (
        <div className="mt-6 rounded-[2px] border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
          No run has reported token usage yet. The page shows the metered internal cost as a fallback (marked
          <span className="mx-1 font-mono text-xs">metered</span>); connect the real scan adapter and report
          <span className="mx-1 font-mono text-xs">tokens</span> + <span className="font-mono text-xs">model</span> per
          progress or completion to fill this in.
        </div>
      ) : null}

      <section className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Provider cost (USD)"
          value={totalUsdCents ? formatUsdCents(totalUsdCents) : formatUsdCents(0)}
          note={`${tokenRows.length} run${tokenRows.length === 1 ? "" : "s"} with token data`}
          icon="savings"
        />
        <Stat
          label="Provider cost (EUR)"
          value={formatEur(totalEurCents)}
          note={`At the rate frozen per run; current setting ${configuredRate.toFixed(2)}`}
          icon="euro_symbol"
        />
        <Stat
          label="Charged to customers"
          value={formatEur(totalChargedCents)}
          note={tokenRows.length ? `Weighted factor ${formatFactor(weightedFactor)}` : "No token data yet"}
          icon="payments"
        />
        <Stat
          label="Gross margin"
          value={formatEur(totalMarginCents)}
          note={totalChargedCents > 0 ? `${(((totalChargedCents - totalEurCents) / totalChargedCents) * 100).toFixed(1)}% of charged` : "n/a"}
          icon="trending_up"
        />
      </section>

      <section className={`mt-6 p-5 ${CARD}`}>
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Price calculator</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              Uses the published OrcaRouter price of the selected model. A scan price of €249 is the Quick scan; the
              table below compares it with the cost of the token counts you enter.
            </p>
          </div>
          <Link className={`${LINK} text-sm`} href="https://www.orcarouter.ai/nl/models/orca/orcacyber-ultra-1.0" target="_blank" rel="noreferrer">
            OrcaCyber Ultra prices
          </Link>
        </div>
        <div className="mt-5">
          <CostCalculator
            models={AI_MODELS}
            defaultModelId={DEFAULT_CALC_MODEL_ID}
            defaultRate={configuredRate}
            packages={PACKAGES.map((entry) => ({ tier: entry.tier, name: entry.name, priceCents: entry.priceCents }))}
          />
        </div>
      </section>

      <section className={`mt-6 overflow-hidden ${CARD}`}>
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">Price versus cost per package</h2>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            Median API cost of runs with token data, per package. A run below the 10x line is sold too cheaply.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className={TABLE_HEAD}>
              <tr>
                <th className="px-5 py-3">Package</th>
                <th className="px-5 py-3">Current price</th>
                <th className="px-5 py-3">Runs with data</th>
                <th className="px-5 py-3">Median API cost (EUR)</th>
                <th className="px-5 py-3">Factor</th>
                <th className="px-5 py-3">Price at 10x</th>
                <th className="px-5 py-3">Price at 12.5x</th>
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
                    {row.costMedianCents === null ? "no token data" : formatEur(row.costMedianCents)}
                  </td>
                  <td className={`px-5 py-3 font-mono ${factorTone(row.factor)}`}>{formatFactor(row.factor)}</td>
                  <td className="px-5 py-3 font-mono text-slate-700">{row.atTen === null ? "—" : formatEur(row.atTen)}</td>
                  <td className="px-5 py-3 font-mono text-slate-700">{row.atTwelve === null ? "—" : formatEur(row.atTwelve)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className={`mt-6 overflow-hidden ${CARD}`}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Runs</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              Newest 200. {totalInput.toLocaleString("en-GB")} input, {totalOutput.toLocaleString("en-GB")} output and{" "}
              {totalCache.toLocaleString("en-GB")} cache-read tokens in the runs with data.
            </p>
          </div>
          <p className="text-xs text-slate-500">
            Band:{" "}
            <span className="font-mono">
              {TARGET_FACTOR_MIN}x–{TARGET_FACTOR_MAX}x
            </span>
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1180px] text-left text-sm">
            <thead className={TABLE_HEAD}>
              <tr>
                <th className="px-4 py-3">Created</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Target</th>
                <th className="px-4 py-3">Tier / status</th>
                <th className="px-4 py-3">Model</th>
                <th className="px-4 py-3">Tokens in / out / cache</th>
                <th className="px-4 py-3">API cost USD</th>
                <th className="px-4 py-3">API cost EUR</th>
                <th className="px-4 py-3">Budget</th>
                <th className="px-4 py-3">Charged</th>
                <th className="px-4 py-3">Factor</th>
                <th className="px-4 py-3">Margin</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.length === 0 ? (
                <tr>
                  <td className="px-4 py-10 text-sm text-slate-500" colSpan={12}>
                    No runs yet.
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
                      {row.premium ? <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-blue-700">Premium agents</p> : null}
                      <div className="mt-1">
                        <StatusChip tone={runTone(row.status)}>{humanize(row.status)}</StatusChip>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {row.aiModel || row.requestedModel ? (
                        <span className="font-mono text-[11px]">{modelFor(row.aiModel ?? row.requestedModel)?.label ?? row.aiModel ?? row.requestedModel}</span>
                      ) : (
                        <span className="text-slate-400">not reported</span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {row.tokens > 0 ? (
                        <span>
                          {row.inputTokens.toLocaleString("en-GB")} / {row.outputTokens.toLocaleString("en-GB")} /{" "}
                          {row.cacheReadTokens.toLocaleString("en-GB")}
                        </span>
                      ) : (
                        <span className="text-slate-400">not reported</span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {row.usdCents === null ? <span className="text-slate-400">—</span> : formatUsdCents(row.usdCents)}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {row.eurCents === null ? <span className="text-slate-400">—</span> : formatEur(row.eurCents)}
                      {!row.fromTokens && row.internalCostCents > 0 ? (
                        <p className="mt-1 text-[10px] text-slate-400">metered {formatEur(row.internalCostCents)}</p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">{row.retest ? "free retest" : formatEur(row.budgetCents)}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">{formatEur(row.chargedCents)}</td>
                    <td className={`px-4 py-3 font-mono text-xs ${factorTone(row.factor)}`}>{formatFactor(row.factor)}</td>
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
        <div className="border-t border-slate-200 px-5 py-3 text-xs text-slate-500">
          Factor = charged / API cost (token-derived when available, otherwise the metered internal cost). Margin =
          charged - API cost. A negative margin is a loss on that run.
        </div>
      </section>
    </div>
  );
}
