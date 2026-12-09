# Premium agents (Quick scan)

Status: 2026-12-09. The customer-facing option is built; the real scan adapter still has to pass the
model through to the worker. Only the **Quick scan** has a premium price, because it is the only tier
benchmarked on the real target.

## What it does

- On `/assessments/new`, the Quick scan card shows a **Premium agents (OrcaCyber Ultra)** checkbox.
  It is only visible while the Quick scan radio is selected.
- Checking it makes the test cost **€349 instead of €249** (excluding VAT), with the same scope.
- The price is held and charged like any other package; the premium price is stored in the order
  (`TestOrder.priceCents`) and the run (`Run.customerBudgetCents`).
- The run stores `premium: true` and `requestedModel: "orca/orcacyber-ultra-1.0"`; the worker claim
  returns both fields so the real adapter can select the Ultra DSH profile.
- The normal package price, the markup and all other tiers are unchanged. Pentest/Deep have no
  premium option until they are benchmarked at their own scope.

## Pricing

The measured Ultra cost for a Quick-scan-sized standard run was **$30.17** (2026-12-09). At the
current 12.5x markup that is about €27.76 × 12.5 = **€347**, rounded to **€349**. The €349 hold is
`internalCapCents = €27.92`, which covers the measured cost with a small buffer.

Do not change the multiplier from 12.5x for premium; if the measured cost changes, update the premium
price in `apps/web/src/lib/packages.ts` (the `premium` field of the RECON package).

## Still open

- The final Overseer pass failed in the Ultra benchmark ("terminated: no report produced"). The 45
  findings were proven by the mid-run pass, but a sellable report needs the final gate to succeed.
  Fix that before charging a customer for a premium run.
- The real worker adapter must switch to the Ultra profile when `claim.premium` is true and report
  tokens/model back. The admin cost tool (`/admin/costs`) then shows the premium run's real margin.
- A premium run is still limited by the same wall-clock band as its price; €349 falls in the
  €250-€499 band (max 36 hours).
