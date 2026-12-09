# OrcaRouter model benchmark - Flash vs Ultra (2026-12-09, corrected)

Target: `https://reislastminute.nl`, with the owner's authorization. Same scope, same roster tier
(standard, 8 lanes), same swarm settings (`mode: swarm`, `aggressive: false`), same DSH version
(`0.2.2-rc.1`) and the same prompts. Only the model and the budget arm differed.

**Correction.** The first Ultra arms used the wrong cache-read price ($5.00/M instead of the published
$0.75/M). That inflated Ultra's metered cost by about 4.3x and killed every agent before it could write
its final report. Those arms ($8 and $50 with the old meter) are discarded. Ultra also needed a
`reasoningEfforts` entry in the DSH profile; the corrected arm uses `reasoningEffort: high`. The numbers
below are from the corrected meter and profile.

Artifacts: `scans/bench-orcacyber-*` on the server (gitignored); summary script:
`scripts/orca-benchmark-summary.mjs`.

## Usable results

| Arm | Budget | Spent | Steps | Rounds | Agent runs | Survived | Overseer | Confirmed findings |
|---|---:|---:|---:|---:|---:|---:|---|---:|
| **Flash, same customer price** | $8 | **$6.19** | 674 | 3 | 18 | 14 | 86 proven, 13 partial, 1 rejected | **43** |
| Ultra, same customer price | $8 | $7.85 | 309 | 2 | 14 | 2 | mid-run + final failed (budget / no report) | 0 verified (5 unaudited) |
| **Ultra, equal token budget** | $34 | **$30.17** | 798 | 3 | 26 | 15 | 45 proven, 2 partial, 0 rejected | **45** |

### Flash $8

- 43 confirmed: 12 high, 14 medium, 12 low, 5 info; all 43 direct proof.
- Cost per confirmed finding: **$0.144**.
- Overseer: 86 proven, 13 partial, 1 rejected, 0 unaudited; 2 terminated; 2 passes.

### Ultra $8 (same customer price)

- 309 steps, 14 agent runs, 2 rounds, $7.85 metered.
- `findings.json` has 5 findings, but **no Overseer pass completed**: mid-run "budget slice
  exhausted", final "terminated: no report produced". They are unaudited and not reportable.
- At the same customer price Ultra gets roughly one sixth of the token volume; it is not a fair
  quality comparison.

### Ultra $34 (equal token budget)

- 45 confirmed: 13 high, 25 medium, 6 low, 1 info; all 45 direct proof.
- Cost per confirmed finding: **$0.671**, about **4.7x Flash**.
- Overseer mid-run: 45 proven, 2 partial, 0 rejected, 0 unaudited, no penalties. The **final** pass
  failed with "terminated: no report produced"; the mid-run verdicts are what the 45 confirmed
  findings above are based on. A production report still needs the final gate to succeed.
- Token split: 1,182,877 input, 451,281 output, 26,330,157 cache-read.

## What this means

1. **Ultra is not bad.** With the correct cache price and reasoning enabled it completes a standard
   run and confirms 45 findings, slightly more than Flash's 43, with a different mix (more medium,
   fewer low/info). The earlier "Ultra produces nothing" result was a pricing-meter bug.
2. **Ultra is expensive per result.** $30.17 for 45 confirmed findings versus $6.19 for 43: about
   **4.7x the cost per finding**. At the same customer price it runs out of tokens and cannot finish.
3. **A premium option is defensible, but not at 6.25x the package price.** The observed Ultra cost for
   a Quick-scan-sized run is $30.17 ≈ €27.76 at 0.92 EUR/USD. At a 12.5x margin that is a price of
   about **€347** (round to **€349**), not €249 × 6.25. The cache-read price is low, so the real
   multiplier is much smaller than the input/output price ratio.
4. **The final Overseer pass still fails** in the Ultra arm ("no report produced"). Before selling a
   premium run, reserve enough budget/time for the final gate, or the report is not publishable.
5. **Keep Flash as the default** until the premium path is built and the final gate is green. Do not
   change the public package prices based on this benchmark alone.

## Premium price starting point

| Package | Base | Premium at 12.5x of measured Ultra cost | Notes |
|---|---:|---:|---|
| Quick scan | €249 | **€349** | Cap €27.92; measured Ultra cost €27.76; add a small buffer for the final gate. |
| Pentest | €990 | to benchmark | The standard-run ratio is not enough to price a larger scope. |
| Deep | €2,490 | to benchmark | Run one Ultra arm at the corresponding budget first. |

The premium checkbox should set the model to `orca/orcacyber-ultra-1.0`, use the Ultra DSH profile and
report the model/token cost on the run. Keep the 12.5x band by pricing from the measured actual cost,
not from the input/output price ratio.
