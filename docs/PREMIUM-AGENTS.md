# Elite agents

Status: 2026-12-09. The customer-facing checkbox is built and deployed; the real scan adapter still has to pass the
model through to the worker.

## What it does

- On `/assessments/new`, under the package cards, there is one checkbox: **“Try our latest Elite
  agents”** (`packages.elite` in the message files). It applies to whichever package is selected. The
  homepage has the same checkbox above its price cards.
- The customer sees a short explanation that Elite agents work more thoroughly and use more tokens per
  task, so the price is higher. No token counts or provider costs are shown.
- Prices when Elite is ticked (excluding VAT):
  - Quick scan **€349** instead of €249
  - Pentest **€1.390** instead of €990
  - Deep **€3.490** instead of €2.490
- A clean Elite result keeps the Elite clean fee of its package (2026-12-10): **€100 / €150 / €300**
  for Quick scan / Pentest / Deep, against €50 / €100 / €200 on Flash
  (`ELITE_CLEAN_FEE_CENTS` and `cleanFeeCents(tier, premium)` in `src/lib/pricing.ts`); the rest of
  the price is credited back or sent to the normal clean-credit review above €250. This is decided
  from `Run.premium` and `Run.tier` in `wallet.settleRun`, so it also applies to an order that was
  queued before the deployment. See [`CLEAN-FEE-PER-PACKAGE.md`](CLEAN-FEE-PER-PACKAGE.md).
- The price is held and charged like any other package; the premium price is stored in the order
  (`TestOrder.priceCents`) and the run (`Run.customerBudgetCents`).
- The run stores `premium: true` and `requestedModel: "orca/orcacyber-ultra-1.0"`; the worker claim
  returns both fields so the real adapter can select the Ultra DSH profile.
- The normal package prices and the 12.5x markup are unchanged.

## How the prices were set

The Quick scan is measured: Ultra cost $30.17 for a comparable run, which at 12.5x is about €347,
rounded to €349. The Pentest and Deep Elite prices are the same **40% uplift** provisionally, until
those scopes are benchmarked on their own. Do not treat them as measured margins.

## Still open

- The real worker adapter must switch to the Ultra profile when `claim.premium` is true and report
  tokens/model back. The admin cost tool (`/admin/costs`) then shows the premium run's real margin.
- The final Overseer gate failure was repaired on 2026-12-09: the model had written invalid JSON
  (`"why","reproduced"`), not failed to answer. The parser now repairs that; replaying the captured
  final report on a scan copy gave a passing gate with 47 verdicts. A fresh Ultra run must still confirm
  it end to end before an Elite run is sold.
- The code and the `premium_agents` migration are deployed (2026-12-09). The worker claim carries
  `premium` and `requestedModel`; the real adapter still has to select the Ultra profile from it.
