# The coverage map and the rival team

*How the swarm stops paying twice for the same surface, and how the second discovery team works.*

## 1. Why

Two lanes starting from the same page test the same things. That is not a bug in a single agent; it
is what happens when nobody owns the surface. The map fixes ownership: **route × test class**, who
claimed it, who finished it, and with what evidence.

The map is also the scoreboard. A lane is not rewarded for *finding things* (which invites volume
chasing) but for **new surface**: cells nobody had claimed before.

## 2. The files

| file | what it is |
|---|---|
| `coverage.mjs` | the agent tool: `gaps`, `route`, `claim`, `done`, `summary` |
| `<scan>/coverage.jsonl` | append-only log, one small line per action (no locks needed) |
| `<scan>/scan.json` → `coverage` | the run summary: routes, cells, done, novelty per agent |
| `docs/overseer-competition.md` | why a rival *explorer* is fine and a rival *judge* is not |

## 3. The agent commands

```bash
node coverage.mjs gaps --limit 8      # cells for this role's lens: untested first, then tried-before
node coverage.mjs route /admin/users  # register a route the map did not know
node coverage.mjs claim /admin/users idor
node coverage.mjs done /admin/users idor --evidence "GET /admin/users 200 with forged session"
node coverage.mjs summary
```

Environment (set by the swarm per agent): `HMW_COVERAGE` (the log), `HMW_ROLE` (the lens),
`HMW_AGENT` (who writes).

A claim is **advisory**: it says who is on the cell, not that it is finished. The gap list shows
`(claimed by <agent>)` so a lane knows, but a stale claim never hides surface.

## 4. The lens per role

`LENS` in `coverage.mjs` maps a role to the classes that count as "tested" for that role, for
example `authz: idor, authz-bypass, privilege, method-override, session-forgery` and
`injector: sqli, xss, ssrf, traversal, template, prototype, crlf`. The mapper registers routes; the
other roles consume the gaps. Add a role or a class by editing that one table.

## 5. What the lane sees

Each lane prompt carries up to eight fresh cells for its lens (admin and API first) and up to four
cells a previous run tried once:

```
## Surface for your lens
Cells nobody has tested yet. Claim one before you probe it, work it, then mark it done ...
- /admin/users - idor
- /api/orders - authz-bypass (claimed by authz-r1)

Cells the previous run tried once: do not skip them and do not repeat the same probe. Test them
better: another method, payload, parameter or role, or a second-order effect. They count as done
again only when you mark them done with your own evidence.
- /admin/alerts - idor (tried before; go deeper)
```

If the lists run out, the lane registers what it finds, so the map grows during the run.

## 6. A rerun: the same map, one pass deeper

A previous run's "done" means **one pass at that run's depth**, never "clean enough". So a rerun
does not skip those cells:

- `seedPriorCoverage()` (in `swarm.mjs`, called at the start of a run when the previous run's
  context is on) writes the previous run's routes into `<scan>/coverage.jsonl` as `route` rows and
  its tested cells as **`prior`** rows. A `prior` cell is `triedBefore`, not `done`: `gapsFor()`
  keeps it in the list, after the fresh cells, with `triedBefore: true`.
- The lane prompt then splits the two: fresh cells first ("nobody has tested these yet"), then the
  tried-before cells ("do not skip them and do not repeat the same probe ... test them better").
  The cell only leaves the gaps when this run marks it `done` with its own evidence.
- The context block (`handoff.mjs`, `priorContext`) tells every lane and the Overseer how deep the
  previous pass was (`mode recon (read-only)` / `pentest (active)` / `active, with write actions`)
  and that a clean first pass is not proof that the area is clean. When the previous run was a
  read-only Quick scan and the current run is a Pentest, it says so explicitly: those cells were
  only probed GET/HEAD/OPTIONS and should be tested deeper first.
- **Novelty** is not awarded for a tried-before cell: going deeper is work, not new surface.
- The run summary counts `triedBefore` separately from `claimed` and `done`.

## 7. The rival team

A second discovery team with its own lens, enabled per worker:

```ini
# /etc/hmw/worker.env
HMW_RIVAL_TEAM=1
```

What changes:

| | without rival | with rival |
|---|---|---|
| roster | the usual roles | + `rival-api`, `rival-flow` |
| exploration budget | 100% to the primary | **70% primary / 30% rival** |
| rival surface | — | only unclaimed cells, its own dossier |

The rival's roles carry different lenses (`api-auth, api-versioning, graphql` and
`chain, business-flow, race, cross-tenant`), so "always ahead" becomes **"always different"**.

One gate judges both teams with the same proof bar. Competition is on the lanes, never on the
judge: see `docs/overseer-competition.md`.

### Adaptive mode (`HMW_RIVAL_TEAM=auto`)

Benchmarks on two targets showed the rival is not a free win: on an API-rich site it added 27%
confirmed findings, on a content site it cost the primary 22% of its confirmed findings and gave
almost nothing back. So `auto` lets the rival earn its share:

```ini
# /etc/hmw/worker.env
HMW_RIVAL_TEAM=auto
```

1. **Probe.** The rival starts with **12%** of the exploration budget instead of 30%.
2. **Decide after round 2.** Compare each team's confirmed findings per dollar spent:
   `rivalConfirmed / rivalSpent` against `primaryConfirmed / primarySpent`.
   - **Promote** to 30% (scaled to the budget that is left) when the rival has at least **2**
     confirmed findings and its rate is at least **0.6x** the primary's.
   - **Drop** it otherwise: the rival roles leave the queue and the budget goes back to the
     primary team.
3. **Record it.** `scan.json` → `rivalDecision`:
   `{ mode: probe|promoted|dropped, rivalConfirmed, rivalRate, primaryRate, share }`.

The calibration comes from the two Quick scan benchmarks: the API-rich target scored 0.67x (kept),
the content site 0.34x (dropped).

## 8. Reading the telemetry

`scan.json` ends with:

```json
"coverage": {
  "routes": 41,
  "cells": 57,
  "done": 22,
  "claimed": 12,
  "triedBefore": 39,
  "novelty": { "authz-r1": 9, "rival-api-r1": 6, "injector-r2": 4 }
}
```

- **novelty** — cells first claimed by that agent: the scoreboard for new surface. A tried-before
  cell from the previous run does not count as new surface.
- **done / claimed** — finished versus still open in this run; a high claimed/low done ratio means
  lanes claim more than they finish (too many lanes, or a slice too small).
- **triedBefore** — cells the previous run tested once and this run has not finished yet: the
  "go deeper" backlog. A high number at the end means the lanes stayed on fresh surface; it is not
  a failure, but those cells were not tested a second time.
- Compare novelty per team: if the rival's share of novelty is far below its 30% budget, it is
  duplicating or the lenses are too close.

## 9. Testing it

1. Unit: `node coverage.mjs route /x && node coverage.mjs claim /x idor && node coverage.mjs gaps`
   with `HMW_COVERAGE` set to a temp file. The prior-run seeding and the tried-before gaps are
   covered by `node handoff-selftest.mjs`.
2. Swarm smoke test with a fake dsh (`DSH_BIN=/tmp/fake.sh`) at budget $6: verify `state.coverage`,
   `state.rivalTeam`, and that later-round prompts carry the gap section.
3. Real run at a small budget, with `HMW_RIVAL_TEAM` off first; then on. Compare novelty, findings
   and cost per proven finding.

## 10. Not done yet (deliberately)

- **Budget market**: slices are still weight-based, not novelty-based. Measure first, then let
  novelty steer the retry slices.
- **Stale claims**: a claim is only advisory; there is no timeout. If lanes start claiming without
  working, add a claim TTL (e.g. one round) to the gap query.
- **Portal view**: the admin shows the run figures, not yet the coverage map. `scan.json` has the
  data; the worker could forward `state.coverage` in its progress payload.
