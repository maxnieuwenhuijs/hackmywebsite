# Cost model and the admin cost tool

Status: 2026-12-09. The admin page is `/admin/costs`; a run's own cost is also on its file under `/admin/runs/:id`.

## What the tool shows

- **Provider cost**: token counts × the model's list price. OrcaRouter publishes USD; the portal also shows
  EUR at an explicit FX rate.
- **Tokens**: input, output and cache-read, per run.
- **Customer money**: the run's budget (what was held), what was charged, and the gross margin.
- **Factor**: `charged / provider cost`. The owner's guardrail is **10x–12.5x**:
  - below 10x: red, the run is sold too cheaply;
  - 10x–12.5x: green;
  - above 12.5x: amber, above the current markup rule (more margin, but possibly priced out of the market).
- **Price calculator**: enter token counts and see the API cost, the price at 10x and 12.5x, and what the current
  packages (Quick scan €249, Pentest €990, Deep from €2,490) yield at that cost.
- **Per-package table**: median API cost of the runs with token data, the current price, the resulting factor, and the
  price the same median would need at 10x / 12.5x. That is the input for a price change.

## Current provider rates (OrcaRouter)

From <https://www.orcarouter.ai/models/orca/orcacyber-flash-1214> and <https://www.orcarouter.ai/nl/models/orca/orcacyber-ultra-1.0> (checked 2026-12-16 and 2026-12-09):

| Model | Input | Output | Cache read | Context |
|---|---:|---:|---:|---:|
| `orca/orcacyber-flash-1214` (normal runs since 2026-12-16) | $1.60 / 1M | $3.20 / 1M | $0.30 / 1M | 1M |
| `orca/orcacyber-ultra-1.0` (Elite gate) | $5.00 / 1M | $10.00 / 1M | $0.75 / 1M | 1M |
| `orca/orcacyber-flash-1.0` (before 2026-12-16; kept for existing runs) | $0.80 / 1M | $1.60 / 1M | $0.15 / 1M | 1M |
| `deepseek-flash` (reference) | $0.30 / 1M | $1.20 / 1M | $0.006 / 1M | - |

The normal-run Flash model changed from Flash 1.0 to Flash 1214 on 2026-12-16. Both list prices doubled
($0.80/$1.60/$0.15 to $1.60/$3.20/$0.30 per 1M), so a run with the same token volume costs about twice as
much: the internal budget cap (the package price divided by 12.5) buys about half the tokens and steps of a
Flash 1.0 run. Provider cost and tokens are frozen per run when the worker reports them, and
`pricing.orca-flash.json` carries the current rates; runs from before the switch keep the numbers they ran
with (`orca/orcacyber-flash-1.0` stays in `ai-costs.ts` for their label and prices). Re-measure the cost per
step with the first Flash 1214 runs: the calibration in the pricing files is from Flash 1.0, scaled for the
new rates.

When a provider publishes no cache-read price, the estimate bills cache reads at the input rate. That is the
conservative choice; it cannot make a run look cheaper than it is. The rates live in `apps/web/src/lib/ai-costs.ts`.

## Currency caveat: the old meter versus the new API cost

The existing settlement (`pricing.ts`) treats `internalCostCents` as euro cents and applies the 12.5x markup to it.
`internalCostCents` comes from the old meter, not from the token table; it was built when the provider prices were
handled as a nominal amount. The new token-derived provider cost is a real USD amount converted to EUR.

Use the token-derived EUR cost for pricing and margin decisions. The page marks the fallback for runs without token
data as `metered`; those figures are not a substitute for the real API cost. Reconcile the old meter with the new
token cost before changing settlement rules, and involve the accountant for the FX and VAT treatment.

## FX and freezing

Provider cost is stored in **USD cents**, converted to **EUR cents** and frozen together with the rate on each run.
A later price or FX change therefore does not rewrite historical margins. Set the rate in the server environment:

```bash
AI_USD_EUR_RATE=0.92   # EUR per USD; not a percentage
```

The default in code (0.92) is a development placeholder, not a financial promise. Use the rate the accountant uses.
Changing it affects future reports only, except that rows without a frozen EUR cost are recomputed at the current rate.

## Where the numbers come from

The worker reports an optional AI block in its progress and complete calls (see `docs/WORKER-API.md`):

```json
{
  "internalCostCents": 2614,
  "model": "orca/orcacyber-ultra-1.0",
  "provider": "OrcaRouter",
  "tokens": { "input": 1200000, "output": 45000, "cacheRead": 800000 }
}
```

- Token counts and provider cost only go up per attempt, like the internal cost meter.
- A malformed token object answers `400 invalid_tokens`; it is never stored as zero.
- A model the portal does not know stores the tokens but no provider cost. Use the exact id above.
- `internalCostCents` stays the **metered internal cost** used by the existing settlement. The token-derived
  provider cost is the new, accurate API-cost view; the page marks a row that falls back to the old meter as
  `metered`.
- The current scan adapter is still a stand-in, so existing/demo runs have no token data. Until the real adapter
  reports the block above, the page honestly shows "not reported" for those rows.

## Benchmark 2026-12-09: Ultra works, Flash stays the default

A controlled run against `reislastminute.nl` (owner-authorized), same scope and roster, compared Flash
and Ultra. Flash ($8) produced **43 confirmed findings** for **$6.19** (about $0.14 per confirmed
finding). Ultra needed **$30.17** for **45 confirmed findings** (about $0.67 per confirmed finding,
roughly 4.7x Flash). At the same $8 customer price Ultra ran out of tokens and had no completed
Overseer pass. The first Ultra arms were invalid because the benchmark meter used $5/M for cache read
instead of the published $0.75/M; see [`ORCA-BENCHMARK-2026-12-09.md`](ORCA-BENCHMARK-2026-12-09.md).

Consequence: Ultra is usable but expensive per finding, so the shipped Elite design keeps the lanes on
Flash and puts only the final gate on Ultra (gate multiplier 4 in swarm.mjs): the price uplift is
**1.45x** on every package (€361 for the Quick scan). That is what packages.ts sells; the flat-Ultra
€349 estimate below is the earlier proposal.
The final Overseer pass still has to succeed for a sellable report. **Keep Flash as the default and do
not change the public prices until the premium path and its final gate are built and tested.**

## How to use it for a price change

## How to use it for a price change

1. Let enough real runs report tokens (or use the calculator with measured token counts from a test run).
2. Open `/admin/costs`; read the per-package median API cost and the 10x / 12.5x prices.
3. Decide the new package prices with the accountant (prices are **excluding VAT**; Stripe adds VAT).
4. Update `apps/web/src/lib/packages.ts` (the single source for the cards, checkout, hold and internal cap).
5. Deploy; the calculator and the per-package table recompute from the new prices. Do not edit prices in a database.
6. Keep the factor in the band; a price below 10x on the real API cost is a loss leader, not a business model.

The tool does not change prices automatically. The owner decides; the code records the decision.
