# Early clean-signal benchmark plan — Flash vs Elite

Status: **plan only, not run**. Date: 2026-12-10.

**Update 2026-12-14:** the clean fees are now EUR 50/125/275 (Flash) and EUR 100/170/390 (Elite),
see [`CLEAN-FEE-PER-PACKAGE.md`](CLEAN-FEE-PER-PACKAGE.md); the EUR 50/100 figures below are historical.

**Update, later on 2026-12-10:** the flat €50/€100 clean fee became a fee per package and model:
Quick scan €50/€100, Pentest €100/€150, Deep €200/€300 (Flash/Elite). See
[`CLEAN-FEE-PER-PACKAGE.md`](CLEAN-FEE-PER-PACKAGE.md). The questions and decision rules below stay
as they are, but read "€50 / €100" as the Quick-scan pair and compare each package's early cost with
its own fee.

Decision this unblocks: whether the €50 / €100 clean-result fee also covers an **initial research
phase**, so we can tell a customer early that “nothing is coming out”, and whether we can sell or
advertise that early conclusion.

## 1. Short answer for today

**No — the current €50/€100 is not an initial-phase fee.**

Today `CLEAN_FEE_CENTS` (€50) and `ELITE_CLEAN_FEE_CENTS` (€100) are only used **when the whole run
ends COMPLETE and clean**:

- `apps/web/src/lib/pricing.ts`: `cleanKeepCents()` / `computeSettlement()` and `isCleanResult()`.
- `apps/web/src/lib/wallet.ts`: `settleRun()` keeps that amount of the charge and credits the rest.
- `apps/web/src/lib/run-lifecycle.ts`: a run only reaches that settlement as COMPLETE or PARTIAL.

There is no separate scouting phase, no early-stop settlement and no “looks clean” marker in the
product. The initial mapping and first probes are part of the normal run and are paid from the package
price/hold; the clean fee is only decided **after** the full run has finished and the result meets the
clean definition (sealed report, complete coverage, no medium+ confirmed, no high/critical suspected).

If a run is stopped early today, it is not a clean result:

- PARTIAL / CANCELLED: charged for the work done, `min(price, ceil(cost × 12.5))`.
- FAILED / INCONCLUSIVE: no charge.
- COMPLETE clean: price minus €50 (Flash) or €100 (Elite) credited back.

Both Flash and Elite use the **same clean definition**; only the retained fee differs. So a benchmark
is needed before promising “we can see early that there is nothing here”, and before treating the fee
as covering that phase.

## 2. Questions the benchmark must answer

1. **How early is “clean” visible?** At what step, wall-clock time and provider cost does a run first
   have enough coverage to say, with confidence, that no medium-or-higher finding is likely?
2. **Does the fee cover that work?** For Flash, is the early-signal cost below €50 with a safe margin?
   For Elite, below €100? Include a margin for the confirmation/final gate and overhead.
3. **Is the early signal trustworthy?** What is the false-clean rate: an early “clean” signal followed
   by a medium+ finding in the final confirmed report? A planted-finding control must be caught.
4. **Flash vs Elite:** which model reaches a reliable early signal cheaper and/or earlier, and is the
   extra Elite cost justified by fewer misses or less time?
5. **Product consequence:** is an early-stop product possible (customer pays the clean fee and stops),
   or must we keep selling only the full run and the existing post-completion clean fee?

## 3. Hypotheses (to confirm or reject)

- **H1:** Flash reaches a reliable clean signal well below €50 median early cost.
- **H2:** Elite reaches the same signal below €100 median early cost, but at a higher absolute cost
  than Flash.
- **H3:** At a conservative threshold, early clean signals have **zero false cleans** on the planted
  controls; otherwise early-stop must not be sold.
- **H4:** An early-stop would save enough provider cost to make the clean fee cover the initial phase
  with the normal 12.5x margin. If not, the fee must rise or the early-stop must not be offered.

## 4. Benchmark design

### 4.1 Fixtures (must be ours)

Only owner-controlled fixtures, never a third-party site. The benchmark must record the
authorization.

| Fixture | Purpose | Shape |
|---|---|---|
| `clean-small` | Fast clean signal | Public HTTPS, static/small app, no auth, small route/API surface. |
| `clean-large` | Coverage stress | Public HTTPS, several routes/APIs/JS bundles, still intentionally clean and owned by us. |
| `planted-medium` | False-clean control | Same stack as `clean-small`, with one deliberately reachable medium finding that the scanner must confirm. |
| `planted-high` (optional) | Severity control | One reachable high/critical finding, to check that an early clean signal never survives it. |

A fixture with login/roles is useful for the mapper and auth lanes; keep it controlled. No production
customer data. No live customer targets.

### 4.2 Arms

| Arm | Model | Pricing file | Typical run budget |
|---|---|---|---:|
| Flash | `orca/orcacyber-flash-1214` | `pricing.orca-flash.json` | about $16 for a standard run at the 1214 rates ($1.60/$3.20/$0.30 per 1M; was about $8 at Flash 1.0) |
| Elite | `orca/orcacyber-ultra-1.0` | `pricing.orca-ultra.json` (cache read $0.75/M) | about $34 for the same token volume |

Keep the scope, roster tier, lane count and aggressiveness identical. Use the server benchmark scripts
and restore Flash afterwards. Ultra must have the `reasoningEfforts` profile entry.

### 4.3 Phases and repeats

1. **Pilot**: 1 run per arm on `clean-small` and `planted-medium` (4 runs total). Purpose: find whether
   an early signal exists at all and whether the planted control is caught.
2. **Confirm** (only if pilot passes): 3 repeats per arm on `clean-small`, `clean-large` and
   `planted-medium` (18 runs). Purpose: median/p90 and variance. Drop `clean-large` first if the budget
   is tight; never drop the planted control.

### 4.4 Early-signal definition (analysis only)

For this benchmark, derive the signal from the run artifacts, without changing the worker:

- `board.jsonl` / agent events: the first point where the mapper has finished and at least the first
  exploration pass has complete coverage of the reachable routes.
- At that point `findings.json` has no confirmed medium+ finding or suspected high/critical.
- Record `state.spentUsd`, steps, elapsed time and the number of agent runs at that exact point.
- Keep watching to the existing Overseer final gate; the benchmark does **not** stop the run early.
  We compare “cost at signal” with “cost at final clean confirmation”.

A small analysis script is planned (not part of this commit):
`scripts/clean-signal-benchmark.mjs`, reading `scan.json`, `board.jsonl`, `findings.json`,
`overseer.json` and `agents/*/events.jsonl`, and writing one JSON/CSV row per run. It is analysis-only;
it must not change the production settlement or worker.

### 4.5 Metrics

Per run:

- Cost/time/steps to first early-clean signal.
- Cost/time/steps to final clean confirmation.
- Final findings and severity counts; `isCleanResult` result.
- **False clean:** early signal clean, final has a confirmed medium or higher finding.
- **Missed planted finding:** planted control not confirmed by the final report.
- Fee coverage: `fee_eur / cost_eur` at the early signal and at final.
- Variance across repeats; median and p90.

## 5. Decision rules

The early-phase product is only defensible if all of these hold:

1. **Zero false cleans** in the pilot and confirm runs at the chosen threshold.
2. **Planted control caught** in every planted run; otherwise the signal is unusable.
3. Flash: **p90 early cost ≤ €50**, with enough left for the final gate; target median ≤ €25.
4. Elite: **p90 early cost ≤ €100**; target median ≤ €50. If the early cost is above the fee, raise the
   Elite clean fee or do not offer early-stop.
5. The fee must still make sense at the current 12.5x markup: API cost plus a buffer, not just
   break-even.
6. If any condition fails, keep the current post-completion clean fee only and do not advertise an
   initial “nothing here” conclusion.

## 6. Runbook (for the other laptop)

Prerequisites: SSH to the worker host, the repo at the latest commit, the Flash profile as default, the
Ultra profile with `reasoningEfforts`, and the corrected `pricing.orca-ultra.json` (cache read $0.75/M).
The fixture URLs must be reachable over public HTTPS and authorized in writing.

```bash
ssh leaseweb
cd /opt/hackmywebsite
git pull --ff-only

# Flash arm
bash /tmp/orca-benchmark-profile-flash.sh
HMW_BENCH_TARGET=https://clean-small.example \
HMW_BENCH_BUDGET=8 \
HMW_BENCH_MODEL=orca/orcacyber-flash-1214 \
DSH_PRICING_FILE=/opt/hackmywebsite/pricing.orca-flash.json \
  bash /tmp/orca-benchmark-run.sh

# Elite arm (equal token volume)
bash /tmp/orca-benchmark-profile-ultra.sh
HMW_BENCH_TARGET=https://clean-small.example \
HMW_BENCH_BUDGET=34 \
HMW_BENCH_MODEL=orca/orcacyber-ultra-1.0 \
DSH_PRICING_FILE=/opt/hackmywebsite/pricing.orca-ultra.json \
  bash /tmp/orca-benchmark-run.sh

# Always restore Flash after the Elite runs
bash /tmp/orca-benchmark-profile-flash.sh
```

Then collect per run:

- `scans/<id>/scan.json`
- `scans/<id>/findings.json`
- `scans/<id>/overseer.json`
- `scans/<id>/agents/*/events.jsonl`
- the output of `scripts/orca-benchmark-summary.mjs`

Store the raw runs in `scans/` (gitignored) and put only the aggregate results in
`docs/CLEAN-FEE-EARLY-SIGNAL-RESULTS.md`.

## 7. Budget

| Phase | Runs | Estimated provider cost |
|---|---:|---:|
| Pilot | 4 (Flash + Elite × clean-small + planted-medium) | ~$70 |
| Confirm | up to 18 if pilot passes | ~$300 |
| Hard cap before explicit approval | — | **$100 for the pilot** |

Do not start the confirm phase on the pilot’s budget. The pilot is enough to reject an unsafe early
signal. The existing clean fee is not changed again while this runs.

## 8. Deliverables

1. `docs/CLEAN-FEE-EARLY-SIGNAL-RESULTS.md` with the table per run, medians/p90, false-clean count and
   the planted-control result.
2. A recommendation: keep the full-run clean fee only, raise the fee, or build an early-stop product.
3. If an early-stop is approved: a separate implementation plan covering the new phase state, the
   settlement rule, the customer copy, the audit trail and the worker stop contract. No product code
   changes in this benchmark plan.
4. A note in `docs/PREMIUM-AGENTS.md` linking to the result.

## 9. Open questions for the owner

1. Which domains/fixtures may be used, and do we have written permission for each?
2. Is “clean after the first complete pass” a defensible customer promise, or only an internal signal?
3. Should the fee stay flat per model (€50 Flash / €100 Elite), or scale by tier (Pentest/Deep)?
4. Is the pilot budget of about $70–100 approved before any runs are started?

## 10. Why not just use the existing 2026-12-09 run?

The existing run (`reislastminute.nl`) was **not clean**: it produced 43–45 confirmed findings. It
tells us the models can find issues and what a normal run costs, but it cannot answer when a clean
signal appears, how often it is wrong, or whether €50/€100 covers that phase. The clean and planted
fixtures are required for that.
