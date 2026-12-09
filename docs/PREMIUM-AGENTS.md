# Elite agents

Status: 2026-12-09. The customer-facing checkbox is built; the real scan adapter still has to pass the
model through to the worker.

## What it does

- On `/assessments/new`, under the package cards, there is one checkbox: **“Try our latest agents
  Elite”**. It applies to whichever package is selected.
- The customer sees a short explanation that Elite agents work more thoroughly and use more tokens per
  task, so the price is higher. No token counts or provider costs are shown.
- Prices when Elite is ticked (excluding VAT):
  - Quick scan **€349** instead of €249
  - Pentest **€1.390** instead of €990
  - Deep **€3.490** instead of €2.490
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

- The final Overseer pass failed in the Ultra benchmark ("terminated: no report produced"). The 45
  findings were proven by the mid-run pass, but a sellable report needs the final gate to succeed.
  Fix that before charging a customer for an Elite run.
- The real worker adapter must switch to the Ultra profile when `claim.premium` is true and report
  tokens/model back. The admin cost tool (`/admin/costs`) then shows the premium run's real margin.
- An Elite run is limited by the wall-clock band of its price: Quick €349 and Pentest €1.390 fall in
  the €250-€499 / €1.000-€4.999 bands; Deep €3.490 also in the top band.
