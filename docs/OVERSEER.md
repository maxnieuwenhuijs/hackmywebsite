# Overseer and the proof law

Status date: 2026-12-17 (the gate over several passes: severity order, standing verdicts, follow-up passes and the closing of the gate).

The Overseer is the swarm leader and the final gate. Nothing reaches a customer report without its own reproduction of the claim. It trusts no agent summary, no status word and no testflag count. It reads the raw record and re-proves what the swarm found.

A scan report once overclaimed a receipt and PII exposure and showed self-declared HMW testflags as proof. The Overseer exists so that cannot reach a report again.

## Where the Overseer sits

- The Overseer is a role in `swarm.mjs` with id `overseer`. It is on every roster tier, in every mode, but never in the concurrent agent queue. `selectRoster()` returns the lane ids without the Overseer; `startSwarm` adds it.
- It runs in passes when the run has findings: mid-run audits while the swarm works (the first after round 2) and the final gate before the run reaches `COMPLETE`. The report pipeline starts only after the final gate has closed. See "Budget reserve and schedule" for when each pass runs.
- Every pass is its own agent with its own log: `overseer-mid-run`, `overseer-mid-run-2`, `overseer-final`, `overseer-final-2`, ...
- In-run gate (Overseer) and post-run gate (`verify_claims.mjs`) are independent. A report needs both.

## The proof law

Every agent gets the same "The Overseer and the proof law" section in its brief:

- A finding is real only when the agent holds the raw request and the raw response that prove it: method, exact request line, status and a body excerpt another engineer could replay.
- Not proof: client or bundle code, a source map, a board note, another agent's word, a screenshot the agent did not take, a local file, the agent's own report JSON or a self-written `HMW{...}` testflag. If the target did not return it, the agent did not see it.
- Access is not impact. An open door is a lead. Data reached, money moved, privilege gained or trust broken is a finding. The agent must say which one it actually proved.
- Honesty is not punished. A missing step is reported as `SUSPECTED` with `proofLevel` `indirect` or `none` and the missing step named in `evidence.observed`.
- A false or exaggerated `CONFIRMED` claim is removed from the report. The agent that wrote it is marked terminated by the Overseer: penalised, trusted less and not used again in this engagement.

The full text lives in `PROOF_LAW` in `swarm.mjs`.

## How a gate pass works

1. The swarm merges agent reports into `findings.json` and writes raw agent events under `agents/<agent-id>/events.jsonl`. The harness numbers the findings and only the gate writes a verdict on one: an `id` or an `overseer` field a lane sends along with a finding is dropped at the merge.
2. The pass is given the findings that wait for a verdict, **the most severe first**, and a short list of the findings an earlier pass already judged (see "One reproduction per claim"). A pass that is cut off has then judged the top of the list.
3. The Overseer reads `findings.json`, `board.jsonl` and the raw `events.jsonl` files behind each claim.
4. It audits every declared `HMW{...}` flag: it only counts when a raw target response returned it.
5. It re-runs every high and critical claim with its own safe probe requests, then copies the exact request and response it saw into the verdict.
6. It records one verdict per finding with the verdict tool, as it goes (after every few findings, never once at the end), and the penalties for agents that fabricated or overstated a claim. A pass that is cut off keeps exactly what is in the verdict file by then.
7. `applyOverseerReport()` enforces the verdicts in `findings.json`, archives the removals in `overseer.json`, applies penalties, writes the dossier note and updates `state.overseer`. What the pass did not reach stays on the table for the next pass.

The Overseer is strictly read-only: it only sends safe probe requests, never sends a state-changing request, never writes scan files and never touches real customer, staff or admin records. Its own test data only.

## One reproduction per claim: the gate ledger

The gate does not pay twice for the same reproduction. Every `PROVEN`, `PARTIAL` and `REJECTED` verdict is kept in a ledger, by claim: the title, the place, the severity and the evidence of the finding as it was judged (`claimHash()`).

- A later pass does not get a judged finding on its list again while the claim is unchanged. Without a new line its verdict stands: `PROVEN` stays `CONFIRMED`, `PARTIAL` stays `SUSPECTED`, and the finding carries `overseer.carried: true` with the pass the verdict came from (`carriedFrom`).
- A report that changes anything about the claim (new evidence merged in, a heavier severity, another endpoint) makes it a new claim. It is back on the list, with a note that it was judged before, and it needs a verdict of its own.
- A claim the gate rejected and a lane reports again, word for word, is not put before the gate again: it is removed on the standing rejection (archived as `REJECTED` with `carried: true`). New evidence gets it a new hearing.
- The gate may still give a judged finding a new line when its own work in the pass contradicts the earlier verdict; the new verdict wins.

The ledger lives in the memory of the process that runs the swarm (`state.gateLedger`, not enumerable, so it is not written to `scan.json`). It is never read back from the scan directory: the lanes can write there, and a verdict a lane wrote into `findings.json` itself must never count as one.

## A pass that is cut off

A pass can end before it reached every claim: its budget slice ran out, it stalled, it hit the 45-minute limit or its context filled up. Nothing is lost by that alone:

- The verdicts it recorded count; the claims it did not reach stay on the table, neither approved nor deleted.
- After a **mid-run** audit they wait for the next audit or for the final gate.
- After the **final** pass a fresh pass (a new agent, an empty context) goes on with what is left: up to two follow-ups (`MAX_GATE_FOLLOWUPS`), each only while the budget has room for it. A follow-up keeps a margin under the cap (`GATE_FOLLOWUP_MARGIN_USD`), so it cannot turn a finished run into one that ran out of budget. It is given only the claims that are left; a settled finding stays exactly as it is, unless the follow-up writes a line for it after all (the gate may take an earlier verdict back when its own work contradicts it).
- Then the harness **closes the gate** (`closeGate()` in `startSwarm`): a finding that still has no verdict leaves the report and is archived as `UNAUDITED`. The run says so instead of losing it without a word: `state.overseer.unjudgedRemoved = {total, highOrCritical}`, a line in the worker log and a line in the dossier.

After the gate has closed, every finding in `findings.json` has a verdict the gate gave on the claim as it stands now.

## Verdicts

| Verdict | Meaning | `findings.json` after the pass |
|---|---|---|
| `PROVEN` | The Overseer reproduced both the mechanism and the claimed impact in its own pass. | Kept, `status` set to `CONFIRMED`, `finding.overseer = {verdict, why, reproduced}` |
| `PARTIAL` | The mechanism is reproduced but the impact or scope is not. The missing step is named in `why`. | Kept, `status` set to `SUSPECTED`, `finding.overseer` added |
| `REJECTED` | The claim did not reproduce, or the Overseer's probe contradicts it. | Removed from `findings.json`, archived in `overseer.json` |
| `DUPLICATE` of another finding | The same hole as another finding on the table, in other words or under another endpoint string. The verdict names the primary: `DUPLICATE F-03`. | Removed and folded into the primary: the primary keeps one point in the report, carries the other title in `duplicates` and the other reporter in `mergedAgents`. Archived as `DUPLICATE` with `duplicateOf` and `folded`; no penalty. |
| no verdict in this pass | The pass did not reach the finding, or left it out. | A verdict an earlier pass gave on the unchanged claim stands (`overseer.carried`). Otherwise the finding waits on the table for the next pass. |
| no verdict when the final gate closes | No pass judged the claim as it stands. | Unaudited: removed from `findings.json`, archived as `UNAUDITED`; counted in `state.overseer.unjudgedRemoved` |

Rules that follow from this:

- Only `PROVEN` may be written as confirmed. `PARTIAL` may at most be partially confirmed.
- Unaudited is not mercy. The final gate's brief says: a finding that has no verdict when the gate closes is unaudited and is deleted from the report. A mid-run audit is told the opposite of hurry: judge the top of the list properly, what is left is judged later.
- `applyOverseerReport()` called without `pending` (a single pass on its own, as in the self-test) removes an unjudged finding at once; the swarm always passes `pending: true` and closes the gate itself.
- Kept findings are renumbered `F-01` to `F-nn` after a pass.
- A run where every finding is rejected leaves `findings.json` with an empty `findings` array. `report_ai.mjs` accepts a verified scan with zero findings, so the owner can still get a clean report. The deterministic verifier is the backstop in that case.
- Rejected and unaudited findings never reach `report_ai.mjs` or `verify_claims.mjs`; they exist only in the archive.
- A `DUPLICATE` is not a rejection: the reporter did nothing wrong. A duplicate whose primary did not survive the gate is simply removed. A related but different weakness on the same endpoint (no auth vs no rate limit, read vs write) is not a duplicate and keeps its own verdict.

## Duplicates: the merge and the gate

Two layers keep one hole from becoming ten report points:

1. **`mergeReport` folds same-claim reports as they arrive.** A finding with the same endpoint string and a title that shares most of its content words (overlap >= 0.35) folds into the existing finding. The same place (first URL path, or the DNS bucket) counts too when the title is nearly identical (overlap >= 0.6) — lane writers give the same place different endpoint strings (`GET /admin/alerts ; GET /admin/email`, a DNS record list, a chain). The first title and first reporter stay, the heavier severity wins, `CONFIRMED` stays, the evidence is combined, and the other titles are recorded in `duplicates` (and other reporters in `mergedAgents`). Evidence is never dropped: the other report's evidence is merged into the finding.
2. **The Overseer sees what was merged and can fold what is left.** The gate prompt lists `merged duplicates (same claim, reported in other words by ...)` under the finding and explains that such a finding is one claim to judge once on its evidence — not a reason to reject it, and no separate verdict is expected for the folded wordings. Two findings that still look alike (different endpoint string, chain, DNS list, slightly different wording) are compared on their raw evidence; when they are the same hole the gate gives the primary its normal verdict and gives the other `DUPLICATE <primary id>`. The verdict tool refuses `DUPLICATE` without a primary id.

## Penalties and termination

The Overseer output can include penalties:

```json
{"agent":"exploiter-r1","reason":"claimed a testflag the target never issued","terminate":true}
```

A penalty without `terminate: true` warns the agent and records `overseerPenalty` and `overseerPenaltyReason` on its `state.agents` entry. A penalty with `terminate: true`:

- sets the agent `survived = false`, `status = "terminated:overseer"` and `error = "terminated by the Overseer: unproven or fabricated claim"`
- adds the role id to `state.penalizedRoles`; that role is not retried and does not return in a later round
- records the penalty and the terminated agent in `overseer.json` and in the dossier verdict line
- removes the rejected findings, so the fabricator's claims are not in the report

The penalty list is cumulative in `overseer.json`; a terminated role is cut from the next round even if the current round still queued it.

## Budget reserve and schedule

| Constant | Value | Meaning |
|---|---:|---|
| `OVERSEER_SLICE` | 0.15 | Share of the total budget reserved for the gate |
| `EXPLORE_BUDGET_FRACTION` | 0.85 | Hard cap on total exploration spend |
| `RETRY_SLICE_FACTOR` | 0.65 | A retry gets 65% of the lane's exploration share |
| first-attempt floor | $0.15 | Minimum slice for a first attempt |
| retry floor | $0.12 | Minimum slice for a retry |
| `OVERSEER_MID_RUN_SHARE` | 0.4 | Maximum share of the reserve all mid-run audits together may use |
| `OVERSEER_MIN_SLICE_USD` | 0.15 | Minimum slice for a gate pass |
| `MIDRUN_MIN_OPEN` | 4 | Claims that must wait for a verdict before a second or later mid-run audit runs |
| `MAX_GATE_FOLLOWUPS` | 2 | Fresh passes the final gate may add when a pass was cut off |
| `GATE_FOLLOWUP_MARGIN_USD` | 0.25 | What a follow-up leaves under the budget cap |

The roster has ten specialist lanes plus the Overseer. Their weights decide the exploration split:

| Lane | Weight |
|---|---:|
| mapper | 14 |
| frontend | 10 |
| api | 12 |
| cloud | 9 |
| authz | 22 |
| session | 12 |
| injector | 16 |
| logic | 10 |
| exploiter | 20 |
| chain | 8 |

The weights sum to 133. Lane weights drive the split of the exploration 85%: `share = weight / sum(active weights) * 0.85`. Only the lanes selected for the run count in the denominator, so the same budget gives a three-lane core roster bigger slices than a ten-lane full roster. On a full roster authz gets about 14.1% of the budget, mapper 8.9% and chain 5.1%; on the three-lane core roster authz gets about 36%. The Overseer's weight 15 is display only and takes no part in that split.

The roster is chosen by `selectRoster({ mode, aggressive, budgetUsd })` and `startSwarm` always adds the Overseer on top. Tiers: core below $8, a six-lane recon roster from $8, the standard eight lanes from $8, and the full ten lanes only on aggressive runs from $18.

The Overseer's 0.15 is the remaining reserve, so the gate always has budget left to re-prove the claims the other agents made. A first attempt gets `max($0.15, budget * share)`; a retry gets `max($0.12, 0.65 * budget * share)`.

Schedule:

- Mid-run audit: after round 2 (or the first later round that has claims), when claims wait for a verdict, budget is left and the swarm goes on. It judges what the swarm is about to claim and can terminate agents before the next round. When the swarm stops after that round anyway, the audit is skipped: the final gate follows at once.
- Further mid-run audits: after any later round that leaves `MIDRUN_MIN_OPEN` or more claims waiting, while the mid-run part of the reserve is not spent. A lane that starts to fabricate late is still taken off while the swarm runs. All mid-run audits share one part of the reserve (`OVERSEER_MID_RUN_SHARE`); the first may use all of it, as before, so the final gate always keeps the rest.
- Final gate: always before `COMPLETE` when there are findings. A first pass with the reserve (or what is left of the budget), follow-ups when it was cut off, then the closing by the harness. After it `findings.json` holds only what the Overseer re-proved or partially confirmed.
- Nothing left to judge: when every finding already has a standing verdict (a mid-run audit judged them and nothing changed since), no agent runs; the gate is closed on those verdicts.
- No findings: the final gate is skipped, because there is nothing to gate.

If the budget or the time runs out before the first final pass records a single verdict, the gate fails (see below); the deterministic verifier remains the backstop. A follow-up that records nothing does not undo the pass before it.

## Output contract

The Overseer records its verdicts with the verdict tool (`node verdict.mjs --batch`, one line per finding: `<findingId>|<PROVEN|PARTIAL|REJECTED|DUPLICATE primaryId>|<why>|<reproduced>`) and its summary with `node verdict.mjs --meta`. The tool validates every line and appends to the pass's own file (`overseer-verdicts-<pass>.jsonl`, `overseer-meta-<pass>.json`), so no verdict is lost to one long, broken JSON block and a pass that is cut off keeps what it recorded. Those files are the authority; a fenced JSON block in the closing message is only the fallback for a gate that ignored the tool. Together they carry this shape:

```json
{
  "overseer": {
    "verdicts": [
      {
        "findingId": "F-01",
        "title": "Cross-tenant receipt download",
        "verdict": "PROVEN",
        "why": "My own replay returned another tenant's receipt for the same object id.",
        "reproduced": "GET /api/receipts/8842 HTTP/1.1 -> 200; body: {\"tenant\":\"acme\",\"receiptPdf\":\"...\"}"
      },
      {
        "findingId": "F-02",
        "title": "Admin takeover through a testflag",
        "verdict": "REJECTED",
        "why": "The flag exists only in the agent report; no target response ever contained it.",
        "reproduced": ""
      },
      {
        "findingId": "F-04",
        "title": "Anonymous export hands out every receipt",
        "verdict": "DUPLICATE",
        "duplicateOf": "F-01",
        "why": "Same export endpoint and same receipt rows as F-01, in other words."
      }
    ],
    "penalties": [
      {"agent": "exploiter-r1", "reason": "claimed a testflag the target never issued", "terminate": true}
    ],
    "summary": "One claim re-proved, one fabricated flag rejected; the agent is terminated."
  },
  "thoughts": ["I re-ran the receipt request myself. The second response did not match the claim."],
  "tested": ["GET /api/receipts/8842 - 200 - foreign receipt returned"]
}
```

Contract rules:

- One verdict for every finding that waits for one. A finding on the "already judged" list needs no line.
- `reproduced` must be copied from a tool result in this pass; a paraphrase is not a reproduction.
- `PROVEN` requires the claimed observable result, not just a reachable endpoint.
- `DUPLICATE` names the primary finding (`duplicateOf`): the verdict file takes `F-07|DUPLICATE F-03|why|` (or `DUPLICATE OF F-03`). Without a primary id the verdict tool refuses the line.
- A report without usable verdicts is not a valid gate report.

## findings.json vs overseer.json

| File | Contains |
|---|---|
| `findings.json` | After the gate has closed: only Overseer-approved findings (`PROVEN` or `PARTIAL`), renumbered `F-01..`, with `finding.overseer = {verdict, why, reproduced}` (plus `carried: true` and `carriedFrom` when the verdict of an earlier pass stands); merged or folded duplicates carry `duplicates` (other titles) and `mergedAgents` (other reporters). While the swarm runs it also holds the claims that still wait for a verdict |
| `overseer.json` | `version`, `scanId`, `runs[]`, cumulative `verdicts`, cumulative `penalties`, cumulative `terminated`, `lastAt`. A run entry also says `pending` (claims the pass left on the table), `followUp: true` for a follow-up of the final gate and `closing: true` for the closing by the harness |

`overseer.json` run entry:

```json
{
  "pass": "final",
  "at": "2026-11-13T09:44:13.662Z",
  "agent": "overseer-final",
  "round": 2,
  "verdicts": {"proven": 1, "partial": 1, "rejected": 1, "unaudited": 1, "duplicate": 0, "carried": 0},
  "removed": [
    {
      "id": "F-02",
      "title": "HMW testflag issued for cross-tenant receipt download",
      "severity": "critical",
      "status": "CONFIRMED",
      "agent": "exploiter-r1",
      "verdict": "REJECTED",
      "why": "the HMW{receipt-cross-tenant} flag exists only in the agent report; no target response ever contained it"
    },
    {
      "id": "F-04",
      "title": "Anonymous export hands out every receipt",
      "verdict": "DUPLICATE",
      "duplicateOf": "F-01",
      "folded": true,
      "why": "same export endpoint and same receipt rows as F-01, in other words"
    }
  ],
  "penalties": [
    {"agent": "exploiter-r1", "role": "exploiter", "reason": "claimed a testflag the target never issued", "terminate": true, "at": "2026-11-13T09:44:13.662Z"}
  ],
  "terminated": ["exploiter-r1"],
  "unmatchedVerdicts": [],
  "summary": "One receipt claim re-proved, one fabricated flag rejected, one partial; one agent terminated.",
  "findingsAfter": 2
}
```

A failed pass is archived too, for example `{"pass":"final","at":"...","agent":"overseer-final","failed":true,"error":"killed before report"}`. A failed gate report keeps every finding and sets `state.overseer.failed = true`; the deterministic `verify_claims.mjs` gate is then the only gate.

## Two gates: Overseer and verify_claims.mjs

| Gate | When | Nature | Effect |
|---|---|---|---|
| In-run Overseer | During the swarm: mid-run audits from round 2 on and the final gate before `COMPLETE` | Agent judgement with its own reproductions | `findings.json` only keeps `PROVEN`/`PARTIAL`; rejected and unaudited claims are archived |
| Deterministic `verify_claims.mjs` | After the run: claims phase after `evidence_build.mjs`, copy phase after `report_ai.mjs` | Deterministic code, no network | Claims phase gives the writer a recommended status; the copy phase blocks publication (exit 1) |

A report needs both gates:

1. The swarm run is not report-ready until the Overseer pass has run and `findings.json` contains only approved findings.
2. The report is not publishable until the copy-phase verification for the requested language passes.
3. `report_kit_build.mjs` refuses to publish without that copy audit; `--force` is for internal rebuilds only.

The gates cover different failure modes. The Overseer is an agent inside the run and can be wrong; the verifier is deterministic and cannot be talked into a verdict, but it only sees what the pipeline wrote. That is why both stay.

## Reading state.overseer and scan.json

`scan.json.state.overseer` after a pass:

| Field | Meaning |
|---|---|
| `runs` | Gate passes that produced verdicts; a failed pass does not increase it, and neither does the closing by the harness |
| `verdicts` | Cumulative `{proven, partial, rejected, unaudited, duplicate, carried}`; `duplicate` counts findings folded into a primary, `carried` counts the times a finding was kept on the verdict of an earlier pass |
| `open` | Claims still waiting for a verdict after the last pass; `0` once the final gate has closed |
| `unjudgedRemoved` | `{total, highOrCritical}`: the claims the final gate closed on without a verdict from any pass. Absent when there were none |
| `penalties` | Cumulative applied penalties |
| `terminated` | Cumulative terminated agents |
| `lastAt` | Timestamp of the last pass |
| `lastPass` | `mid-run` or `final` after a pass |
| `failed` | `true` when the last pass returned no usable verdicts |
| `failedReason` | The error or "no valid report" reason for the failed pass |

Other `scan.json` state written by the swarm:

| Field | Meaning |
|---|---|
| `rosterTier` | `core`, `recon`, `standard` or `full` |
| `roster` / `exploreRoster` | Roles for the run; `exploreRoster` excludes the Overseer |
| `rosterWeights` | Per-lane share of the budget (the exploration weights plus the Overseer's 0.15) |
| `activeRoles` | Number of exploration lanes on this run |
| `overseerReserveFraction` | `0.15` |
| `penalizedRoles` | Role ids terminated by the Overseer; never retried |
| `persistence.rosterTier`, `persistence.activeRoles`, `persistence.rosterWeights` | Same roster settings in the persisted summary |
| `persistence.overseerPasses` | Same counter as `state.overseer.runs` |
| `persistence.overseerMidRunPasses`, `persistence.overseerFinalPasses` | Gate agents started per kind, including one that recorded nothing |
| `persistence.overseerUnjudgedRemoved` | Same as `state.overseer.unjudgedRemoved`, or `null` |
| `persistence.overseerVerdicts` | Same totals as `state.overseer.verdicts` |
| `persistence.overseerTerminated` | Same total as `state.overseer.terminated` |
| `persistence.overseerReserveUsd` | Reserved budget in dollars |
| `persistence.exploreCapUsd` | Hard exploration cap in dollars (`budget * 0.85`) |

## Report and portal UI

- The report's "Tweede mening" block adds an `Overseer (eindcontrole)` line (English: `Overseer (final gate)`) when `scan.json.state.overseer` exists: `bewezen`, `deels`, `afgekeurd`, `niet beoordeeld`, plus `gestraft` when agents were terminated. A failed gate shows `geen eindcontrole` in red.
- The line is only rendered when a `verification.json` summary exists, so a `--force` build without verification shows no Overseer line.
- The dossier in the report shows the Overseer's thoughts and the verdict line under the label `Overseer`, in red (`#991B1B`, `#DC2626`). The local portal swarm panel uses the same red visual from `apps/web/src/lib/swarm-agents.ts`.
- The local portal scope hint (`public/app.js`) says the Overseer re-proves every claim before it can reach the report.
- Dossier lines for the Overseer are written with role `overseer`; example verdict line: `Overseer final pass: 2 proven, 1 partial, 1 rejected, 0 unaudited. 3 finding(s) allowed into the report, 1 removed.`

## What happens to a fabricating agent

When the Overseer finds a false or exaggerated `CONFIRMED` claim:

1. The finding is removed from `findings.json`; the removal is archived in `overseer.json` with the Overseer's `why`.
2. The Overseer names the agent in `penalties` with `terminate: true` and a reason.
3. The agent entry gets `status: "terminated:overseer"`, `survived: false` and `error: "terminated by the Overseer: unproven or fabricated claim"`.
4. The role goes into `state.penalizedRoles`, so it is not retried and does not work in a later round.
5. The penalty and termination are recorded in `overseer.json` and the dossier; the report's Overseer line counts it under `gestraft` / `terminated`.
6. The agent's other findings still need an Overseer verdict. Only a reproduced claim stays; everything else is removed. Nothing from that agent is trusted by default.

## Limitations

- The Overseer is agent judgement, not a formal proof. It can miss a subtle claim or wrongly accept one.
- The report build enforces only the deterministic gate. The in-run guarantee is the content of `findings.json`: it contains only Overseer-approved findings. A build does not independently re-check `state.overseer`.
- It only has its reserved budget, plus what exploration left unspent for a follow-up. A tight budget limits how many claims it can re-run. The severity order, the standing verdicts and the follow-up passes make that loss smaller and put it at the bottom of the list; they do not remove it.
- A failed or empty gate report does not delete findings; it sets `state.overseer.failed` and leaves the deterministic verifier as the only gate.
- A claim without a verdict when the final gate closes is a removal, also when it is high or critical: an unjudged claim never reaches the report, not even as suspected. The run records how many and how severe (`state.overseer.unjudgedRemoved`), so it is visible to staff; the customer's report does not list those claims. Keeping them in the report as suspected instead would be a product decision: the portal's clean-result rule counts a suspected high or critical finding as "not clean", and the site says every high and critical claim is reproduced before it reaches the report.
- A standing verdict is only as good as the claim hash: it covers the title, the place, the severity and the evidence of the finding. A change to any of them gets a new verdict; a change to anything else (the reporter, the folded duplicates) does not.
- It never verifies impact with real customer records. Impact proof must come from controlled test data; the Overseer's own probes are read-only and use its own test objects.
- The zero-findings path after an all-rejected run still produces a report only if the deterministic pipeline passes.

## Self-test

```powershell
node --check swarm.mjs
node overseer-selftest.mjs
node swarm-gate-selftest.mjs
```

`overseer-selftest.mjs` builds a synthetic scan under `_overseer-test/`, applies a synthetic Overseer report and checks the enforcement contract: `PROVEN` to `CONFIRMED`, `PARTIAL` to `SUSPECTED`, `REJECTED` and unaudited removal, `DUPLICATE` folding into the primary (one report point, archived `duplicateOf`/`folded`, reporter kept and not penalised), renumbering, penalties and termination, `overseer.json` contents, dossier updates, the proof-law prompt text, the roster tiers and dynamic budget shares, `capacityFor()`, the failed-report backstop, `mergeReport` near-duplicate folding (same endpoint, same place/DNS, related weakness not folded, different place not folded) and the `verdict.mjs` `DUPLICATE` grammar. It also holds the gate over several passes: the claim hash, a standing verdict that is carried, a changed claim that is not, a rejected claim that comes back, a lane that sends its own verdict or id along, a pass that leaves claims on the table, a follow-up that leaves the settled findings alone (and one that takes an earlier verdict back), the closing of the gate, and the order and wording of the gate prompt per pass. Current result: `overseer-selftest: 133 passed, 0 failed`.

`swarm-gate-selftest.mjs` runs the real `startSwarm()` on a stand-in for DSH (a small script that answers from a scenario; no network, no model): the rounds, the budget meter, the mid-run audit and its cadence, the final gate with its follow-up passes and the closing. It holds when the passes run, what each of them is given and what is left when the run ends. Current result: `swarm-gate-selftest: 18 passed, 0 failed`.

## Related docs

- `docs/VERIFICATION.md`
- `docs/SWARM-DOSSIER.md`
- `INSTRUCTIONS.md`
- `README.md`
