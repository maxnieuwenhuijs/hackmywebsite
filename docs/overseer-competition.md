# The rival Overseer

*A theoretical design note on pitting the Overseer against a second Overseer whose team is
always ahead in discovery.*

---

## 1. The question

Would the Overseer judge better if it were in a race against another Overseer that is
permanently ahead: it finds more, it finds it earlier, and its team keeps uncovering things the
first gate has not seen yet?

The short answer is **no, not directly — and yes, if the competition is aimed at the right
score.** This note sets out why, and what a design that keeps the benefit would look like.

---

## 2. What the gate is for

The Overseer is not a finder. It is a **judge**: it re-proves or rejects every claim the lanes
produce before anything reaches the owner. Its output is a verdict per claim, and its quality is
measured in two numbers that pull in opposite directions:

- **precision** — of the claims it keeps, how many are true (this is its job);
- **recall** — of the true issues out there, how many does it keep (this is the lanes' job).

The existing rule is deliberately asymmetric: a claim without a reproduction the gate made itself
is not kept. That rule is the product. Anything that makes the gate keep more claims per unit of
proof lowers precision, which is the one metric the customer actually feels.

---

## 3. The proposal, stated plainly

Two gates, one board. Gate A is ours. Gate B is a rival whose team is always further ahead: it
discovers more, sooner, and its findings land on the shared board before Gate A has judged the
previous batch. Gate A is scored by comparison — claims found, time to find, share of the board.

The intuition is that the deficit creates pressure: the lagging gate tries harder, probes more,
misses less.

---

## 4. Where competition would genuinely help

1. **Coverage pressure.** A rival that keeps finding forces the lagging team out of
   satisficing: the "we already have enough" stop becomes untenable. On the discovery side this
   is almost always good. Our own data shows the lanes stop when the board feels full, not when
   the surface is exhausted.
2. **Tempo.** Knowing someone else is reporting makes the loop shorter: fewer idle steps, fewer
   duplicate probes, faster batches.
3. **Angle diversity.** A rival with a different roster attacks different vectors. Two different
   discovery processes disagree, and disagreement is where false negatives hide.
4. **Anti-anchoring.** A gate looking at its own team's board anchors on what is already there. A
   rival's board is full of things it did not expect, which is exactly what a gate needs to see.
5. **Cheap recall test.** If the rival finds something the gate never saw, that is a measurable
   recall gap. Used carefully, it is a free audit of the lanes.

## 5. Where it goes wrong

1. **The score is the problem.** A gate scored by discovery count will optimise discovery count.
   Its cheapest lever is not "probe more" but "accept more": keep the PARTIAL, keep the
   unproven, keep the plausible. Precision falls, and it falls silently — the report looks
   *better* (more findings) while being less true.
2. **Volume chasing.** Under a permanent deficit, the rational move for a rushed judge is to
   judge less per claim. Every minute saved on verification is a claim kept on faith.
3. **The rival's budget is our budget.** Two gates and two teams on one package price either
   double the internal cost or halve each side's work. A competition that cannot be funded
   quietly degrades both sides.
4. **Mimicry and collusion.** Two agents on one board converge: they read the same dossier, they
   copy the same angles, and the "independent" rival stops being independent. Mutual agreement
   then reads as proof, which it is not.
5. **Confabulation under pressure.** A model that must "catch up" produces confident summaries of
   work it did not do. Our gate already has the proof law precisely because this happens.
6. **Learned helplessness.** If the rival is *always* ahead by construction, the deficit carries
   no information — it is a rigged game. The lagging gate learns that effort does not change the
   score, which is the opposite of the intended effect.

## 6. The asymmetry that decides it

The two roles have different, opposing objectives:

| role | objective | what improves it |
|---|---|---|
| finder | recall | more angles, more probes, more speed, more claims |
| gate | precision | fewer, better-verified claims; slower, stricter |

Competition raises the metric it measures. Point it at the finder's metric and the finder
improves. Point it at the gate's metric (precision) and the gate improves — but that requires the
rival to be *better at judging*, not *faster at finding*. An "always ahead in discovery" rival
measures the wrong thing for the gate.

A gate that keeps its strict rule under a discovery race is not motivated by the race; it is
motivated by the rule. The race is, for the gate, mostly noise — and noise with a budget line.

## 7. A design that keeps the benefit

Split the two jobs. Do not race the judge; race the discovery, and let the judge judge the whole
board.

- **Rival swarm (explorer).** A second discovery team with its own slice of the budget, a
  different roster weighting, and a mandate to attack the vectors the first team under-covered.
  Its findings are appended to the same `findings.json` as **unaudited claims**, tagged with
  their origin.
- **One gate, unchanged.** The Overseer judges every claim from both teams with the same proof
  bar. Its verdicts — not the race — decide what stays. The gate's score stays precision.
- **"Always ahead" becomes "always different".** The rival is not ranked against the primary
  team; it is ranked by *new surface covered* and *claims the primary team did not produce*.
  Independence is enforced (own dossier, no shared reasoning), so disagreement is informative.
- **The race is on the lanes.** A per-role leaderboard of proven findings per dollar, visible to
  the agents, is the competitive surface. The gate ignores it.
- **Budget:** the rival runs on a defined share (e.g., 15–25% of exploration), so the package
  price still covers the internal cap. The gate's slice is untouched.

This keeps every real benefit in §4 — coverage pressure, tempo, angles, anti-anchoring, a recall
audit — and removes every failure mode in §5, because the gate's objective never changes.

## 8. What to measure

Run the two designs as an A/B on the same target and budget:

- **precision**: share of kept claims that hold up on a blind re-check;
- **recall**: share of a known issue set (from the rival or a manual audit) that we keep;
- **proof density**: reproductions per kept claim (should not fall);
- **cost per proven finding** (should fall or stay flat);
- **gate time per claim** (should not fall — a falling number here is the alarm);
- **budget split**: exploration vs gate, actual vs planned.

The competition wins only if precision holds and recall rises. If precision falls, the design has
optimised the wrong number.

## 9. Implementation sketch (this codebase)

- `ROLES` gains a `rival` entry (and `rival-<lane>` variants) with its own `weight`; the roster
  builder includes it when `state.mode === 'swarm'` and a flag `HMW_RIVAL_TEAM=1` is set.
- The rival writes to the same board and `findings.json`, with `origin: 'rival'` on each finding.
- `runOverseerPass` is untouched: it already reads `findings.json` and judges all of it.
- `budgetSplit` gains a `rivalShare` (e.g. 0.2 of the exploration budget); the explore shares are
  re-normalised across primary lanes and rival lanes.
- Telemetry: `state.rival = { findings, proven, spentUsd }`, and a comparison block in
  `overseer.json` (claims the primary team missed, claims the rival overstated).
- Scoring: `proven / spentUsd` per team, and a "unique surface" count (routes the rival probed
  that no primary lane touched).

## 10. Verdict

An always-ahead rival is a **good forcing function for discovery** and a **bad scoring model for
judgment**. Used as a second explorer feeding one neutral gate, it raises recall without touching
the proof bar. Used as a race the gate must win, it will produce exactly what a race produces
under a precision objective: more claims, kept on less proof.

The gate should not compete for findings. It should compete for *false claims caught*, and that
score is already the proof law.

---

*Status: theory note, no code. If we want to test it, the honest experiment is the A/B in §8 with
the rival as an explorer, not as a rival judge.*
