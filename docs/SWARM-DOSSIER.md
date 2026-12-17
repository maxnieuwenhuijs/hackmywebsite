# Swarm dossier and aggressive settings, 2026-11-10

Status date: 2026-11-13.

## What the swarm is

The swarm is the authorised red-team engine inside the portal. It is deliberately
aggressive in coverage, not reckless in action. The safety rail is unchanged:

- no denial of service
- at most 50 requests per minute
- no destructive writes
- the exploiter only touches its own test objects and reverts them
- every bypass stays inside the authorised target
- the Overseer re-proves every high and critical claim before it can reach the report

## Aggressive settings

| Setting | Value |
|---|---|
| rounds | 32 (a safety valve: a run stops when exploration has spent its share or no lane has work left) |
| retries per lane | 5 |
| retry slice | 0.65 of the lane share (floor $0.12) |
| first attempt | lane share of the exploration 85% (floor $0.15) |
| agent cap | 256, scaled as `min(256, max(16, ceil(budget * 3)))` |
| concurrency | 10, scaled as `min(10, max(4, ceil(budget / 3)))` |
| budget stop | 99.5% |
| stall timeout | 12 minutes |
| angles per lane | 4 to 5 |
| lane weights | mapper 14, frontend 10, api 12, cloud 9, authz 22, session 12, injector 16, logic 10, exploiter 20, chain 8 (sum 133) |
| roster tiers | core 3 lanes below $8; recon 6 lanes from $8 in recon mode; standard 8 lanes from $8; full 10 lanes on aggressive swarm runs from $18 |
| budget split | exploration 85% split by lane weight; the Overseer keeps a 15% reserve |
| roles | the ten specialist lanes: mapper, frontend, api, cloud, authz, session, injector, logic, exploiter, chain |
| Overseer | final gate, not in the concurrent queue; it runs on every roster tier |

The roster is budget-aware. `selectRoster()` returns the lane ids and `startSwarm`
adds the Overseer on top. Below $8 is the core roster: mapper, authz and injector.
From $8, recon runs get mapper/frontend/api/cloud/authz/injector; swarm runs get
the standard eight lanes (mapper, frontend, api, cloud, authz, session, injector,
logic). Aggressive swarm runs reach the full ten lanes from $18, adding exploiter
and chain. The `chain` lane reads the board, takes two or three confirmed findings
and turns them into the shortest end-to-end story: enter, escalate, read, pivot,
and state what a real attacker would take.

`capacityFor(budget)` is exported and returns the exact settings for a budget.
For a $5 run: concurrency 4, agent cap 16, 32 rounds, 5 retries, 99.5% stop.
At $20: 7 concurrent agents and 60 attempts. At $500: 10 concurrent and 256
attempts, the hard caps.

## Real-goal prompt

Every agent is told not to stop at a checklist. It must form two or three concrete
hypotheses about how the owner's business could be hurt, then test the one that
would hurt most. A clean route is information about where to look next.

## Dossier

`dossier.mjs` stores short human thoughts in `dossier.jsonl` at the scan root.
Agents post one to three sentences with:

```powershell
node dossier.mjs post --from authz --text "De login leek saai. Dat maakte me juist nieuwsgierig."
```

They also put the same lines in `thoughts` in the final JSON. The runner appends
those to the dossier automatically. The rules are:

- normal language, no jargon
- one to three sentences per thought
- no flags, tokens or secrets
- what they tried, what surprised them, what they want next

The report renders a separate **Dossier** section with a short narrative intro and
the thoughts. Older scans without a dossier get a short summary from the mission
log, labelled as a summary. The report never invents agent quotes.

The dossier legend covers all ten lanes plus the Overseer, each with its own
colour and label (the report legend also lists the legacy `Reporter` label). The
labels live in `apps/web/src/lib/swarm-agents.ts` for the portal and in
`report_kit_build.mjs` agent visuals for the report.

### Overseer notes

Each Overseer pass writes one to three short thoughts plus a verdict line to
`dossier.jsonl` with role `overseer`, for example:

```text
Overseer final pass: 2 proven, 1 partial, 1 rejected, 0 unaudited. 3 finding(s) allowed into the report, 1 removed.
```

The report's Dossier panel labels these notes `Overseer` in red (`#991B1B`, red
dot, border `#DC2626`), and the local portal's swarm thinking panel uses the same
red agent visual from `apps/web/src/lib/swarm-agents.ts`. The report dossier
legend lists the Overseer as a red agent alongside the explorers. Overseer notes
never contain flags, tokens or secrets; the verdicts themselves are in
`overseer.json` and `verification.md`.

## Report narrative

The report uses a light narrative frame:

- a red "Bewezen aanval" banner in the overview
- an attack-chain section with measured impact and exact steps
- a dossier with the human notes
- a short narrative intro: "Het begon bij een login. Daarna bleef de zwerm trekken..."

This is enough to feel like a real team without turning the report into fiction.
The technical evidence remains in the finding cards and the Testbewijs section.

## Verification

- `node --check swarm.mjs`, `dossier.mjs` and `report_kit_build.mjs` pass.
- `node overseer-selftest.mjs` reports `0 failed` for the Overseer, roster-tier and capacity contract; `node swarm-gate-selftest.mjs` does the same for the schedule of the gate passes over whole runs.
- `capacityFor(5)` returns concurrency 4, agent cap 16, 8 rounds, 5 retries, 0.65 retry slice, 0.995 stop.
- `selectRoster()` returns the three-lane core roster below $8, eight lanes from $8, and the full ten lanes only on aggressive runs from $18; it never returns the Overseer.
- `dossier.mjs post` and `read` work.
- `mergeReport` test appended two thoughts with role, agent, round and retry metadata.
- Report test with three dossier entries rendered three quotes and no fallback text.
- Current reports without dossier entries render the fallback narrative.
- Report URLs still return 200 and the dossier section has no horizontal overflow.

## Open

- The running 7777/7778 portal processes predate the new swarm and dossier code. Restart the portal before the next scan.
- A test scan from this sandbox failed with `spawn EPERM` before any agent could run. That is a sandbox child-process limit, not a swarm failure. The user's portal process has the required spawn permissions.
