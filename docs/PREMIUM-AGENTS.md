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
  - Quick scan **€361** instead of €249
  - Pentest **€1,436** instead of €990
  - Deep **€3,611** instead of €2,490
- A clean Elite result keeps the Elite clean fee of its package (2026-12-10): **€100 / €170 / €390**
  for Quick scan / Pentest / Deep, against €50 / €125 / €275 on Flash
  (`ELITE_CLEAN_FEE_CENTS` and `cleanFeeCents(tier, premium)` in `src/lib/pricing.ts`); the rest of
  the price is credited back or sent to the normal clean-credit review above €300. This is decided
  from `Run.premium` and `Run.tier` in `wallet.settleRun`, so it also applies to an order that was
  queued before the deployment. See [`CLEAN-FEE-PER-PACKAGE.md`](CLEAN-FEE-PER-PACKAGE.md).
- The price is held and charged like any other package; the premium price is stored in the order
  (`TestOrder.priceCents`) and the run (`Run.customerBudgetCents`).
- The run stores `premium: true` and `requestedModel: "orca/orcacyber-ultra-1.0"`; the worker claim
  returns both fields so the real adapter can select the Ultra DSH profile.
- The normal package prices and the 12.5x markup are unchanged.

## How the prices were set

An Elite run is not flat Ultra: the swarm keeps every lane on Flash and puts only the final gate on
Ultra with gate multiplier 4 (swarm.mjs), so the uplift is (1 - 0.15) + 0.15 x 4 = **1.45** on every
package, rounded to whole euros: €361 / €1,436 / €3,611. The unit test premium.test.mjs holds
that derivation against swarm.mjs. The earlier flat-Ultra proposal of €349 and a 40% uplift is
history, kept in [ORCA-BENCHMARK-2026-12-09.md](ORCA-BENCHMARK-2026-12-09.md) and
[COST-MODEL.md](COST-MODEL.md); those figures are not the shipped prices.

## Still open

- Done (2026-12-13): the worker switches per claim (worker/scan-adapter.mjs) and the swarm
  gives the lanes Flash and the gate Ultra (swarm.mjs); it reports the model and the
  worker-metered cost, and the live Elite run of 2026-12-13 ran orca/orcacyber-ultra-1.0. The
  portal's token estimate on /admin/costs prices every token at the reported model, so for an
  Elite run it is an upper bound; internalCostCents is the real cost and the settlement uses it.
- The final Overseer gate failure was repaired on 2026-12-09: the model had written invalid JSON
  (`"why","reproduced"`), not failed to answer. The parser now repairs that; replaying the captured
  final report on a scan copy gave a passing gate with 47 verdicts. A fresh Ultra run must still confirm
  it end to end before an Elite run is sold.
- The code and the `premium_agents` migration are deployed (2026-12-09). The worker claim carries
  `premium` and `requestedModel`; the worker selects the model per run from those fields.
