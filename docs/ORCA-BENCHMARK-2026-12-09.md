# OrcaRouter model benchmark - Flash vs Ultra (2026-12-09)

Target: `https://reislastminute.nl`, with the owner's authorization. Same scope, same roster tier
(standard, 8 lanes), same swarm settings (`mode: swarm`, `aggressive: false`), same DSH version
(`0.2.2-rc.1`) and the same prompts. Only the model and the budget arm differed.

Artifacts live on the server under `scans/bench-orcacyber-*` (gitignored); the summary script is
`scripts/orca-benchmark-summary.mjs`.

## Results

| Arm | Budget | Spent | Steps | Rounds | Agent runs | Survived | Complete reports | Confirmed findings |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Flash, same customer price | $8 | $6.19 | 674 | 3 | 18 | 14 | 14 | **43** |
| Ultra, same customer price | $8 | $7.21 | 77 | 1 | 8 | 0 | 0 | **0** |
| Ultra, equal token budget (~6.25×) | $50 | $42.81 | 260 | 1 | 8 | 0 | 0 | **0** |

Flash findings after the Overseer: 12 high, 14 medium, 12 low, 5 info; all 43 direct proof.
Overseer verdicts: 86 proven, 13 partial, 1 rejected, 0 unaudited. Cost per confirmed finding:
**$0.144**.

Tokens and provider cost:

| Arm | Input | Output | Cache read | Provider cost |
|---|---:|---:|---:|---:|
| Flash $8 | 1,366,078 | 663,980 | 26,867,815 | $6.19 |
| Ultra $8 | 212,942 | 36,224 | 1,156,489 | $7.21 |
| Ultra $50 | 467,681 | 175,568 | 7,743,403 | $42.81 |

Total benchmark spend: about **$56.21**.

## What happened in the Ultra arms

Every Ultra agent ended `failed / no-report`:

```text
mapper-r1   failed no-report  budget slice exhausted
frontend-r1 failed no-report  budget slice exhausted
api-r1      failed no-report  budget slice exhausted
cloud-r1    failed no-report  budget slice exhausted
authz-r1    failed no-report  budget slice exhausted
session-r1  failed no-report  budget slice exhausted
injector-r1 failed no-report  exploration budget cap reached - budget reserved for the Overseer
logic-r1    failed no-report  budget slice exhausted
```

The Ultra agents did post useful leads to `board.jsonl` (7 notes in the $50 arm, including
unauthenticated admin data exposure and subscriber-PII leads), but none turned a lead into the required
final JSON before its per-agent slice ran out. With no final report there is no Overseer pass and no
confirmed finding. The Flash agents, on a much smaller slice, did reach their final reports and survived.

## Conclusion

1. **Flash remains the production default.** At the same customer price it delivers 43 confirmed
   findings for $6.19; Ultra delivers nothing reportable for $7.21.
2. **Ultra is not a premium product yet.** Giving it 6.25× the budget (the price multiplier a 12.5x
   margin would need) still produces zero completed reports. Charging €1,556 for the Quick scan at
   that multiplier would sell a run that currently cannot finish.
3. **The problem is the agent process, not only the model price.** Per-agent budget slices, output
   contract enforcement and tool-call behaviour must be fixed for Ultra before another benchmark.
   The Ultra profile also cannot use `reasoningEffort: high` (the provider rejects it); it ran without
   an explicit reasoning effort, which may contribute.

## Next steps before a premium offer

- Enforce the final JSON report earlier, or reserve a per-agent slice for it, so a lead becomes a
  finding before the slice ends.
- Add model-specific step/length limits and prompt tuning; reconsider `reasoningEffort` and context use.
- Re-run the equal-token arm after those changes. Only if Ultra then produces confirmed findings at a
  sensible cost per finding should it become a paid premium option.
- For now: keep `orca/orcacyber-flash-1.0` as the agent default and keep the 12.5x markup. Do not
  change the public package prices based on this benchmark.
