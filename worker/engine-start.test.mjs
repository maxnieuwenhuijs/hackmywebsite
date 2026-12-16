// The worker's swarm wrapper must pass the run's mode to startSwarm(). A Quick scan (RECON) has
// to reach the six-lane read-only roster; only a Pentest may reach the eight-lane roster. The
// roster ladder itself is budget-aware: below $8 every mode gets the three core lanes (swarm.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { swarmEngineArgs } from "./engine-start.mjs";
import { selectRoster } from "../swarm.mjs";

const base = { id: "run-1", url: "https://example.test/", budgetUsd: 21.65, aggressive: false, premium: false };

test("a Quick scan reaches the six-lane recon roster", () => {
  const args = swarmEngineArgs({ ...base, mode: "recon" });
  assert.equal(args.mode, "recon");
  const roster = selectRoster({ mode: args.mode, aggressive: args.aggressive, budgetUsd: args.budgetUsd });
  assert.equal(roster.length, 6);
  assert.deepEqual(roster, ["mapper", "frontend", "api", "cloud", "authz", "injector"]);
  for (const heavy of ["session", "logic", "exploiter"]) assert.ok(!roster.includes(heavy), heavy);
});

test("a Pentest reaches the eight-lane roster", () => {
  const args = swarmEngineArgs({ ...base, mode: "pentest" });
  assert.equal(args.mode, "pentest");
  const roster = selectRoster({ mode: args.mode, aggressive: args.aggressive, budgetUsd: args.budgetUsd });
  assert.equal(roster.length, 8);
  assert.ok(roster.includes("session"));
  assert.ok(roster.includes("logic"));
});

test("the old 'swarm' value can never select the Pentest roster again", () => {
  assert.equal(swarmEngineArgs({ ...base, mode: "swarm" }).mode, "recon");
  assert.equal(swarmEngineArgs({ ...base, mode: "" }).mode, "recon");
  assert.equal(swarmEngineArgs({ ...base }).mode, "recon");
  const roster = selectRoster({ mode: swarmEngineArgs({ ...base, mode: "swarm" }).mode, budgetUsd: base.budgetUsd });
  assert.equal(roster.length, 6);
});

test("the other run arguments are forwarded unchanged", () => {
  const args = swarmEngineArgs({ id: "r", url: "https://x.test/", budgetUsd: 12.5, aggressive: true, premium: true, mode: "PENTEST" });
  assert.deepEqual(args, { id: "r", url: "https://x.test/", budgetUsd: 12.5, aggressive: true, premium: true, priorContext: true, mode: "pentest" });
});

test("context from earlier tests is on unless the customer unticked the box", () => {
  assert.equal(swarmEngineArgs({ ...base }).priorContext, true, "an older claim without the field keeps context on");
  assert.equal(swarmEngineArgs({ ...base, priorContext: true }).priorContext, true);
  assert.equal(swarmEngineArgs({ ...base, priorContext: false }).priorContext, false, "an unticked box reaches the engine");
});
