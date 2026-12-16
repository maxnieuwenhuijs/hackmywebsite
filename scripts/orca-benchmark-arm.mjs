// One arm of the OrcaRouter model benchmark. Run as a separate Node process so the
// pricing file and DSH profile cannot leak between arms (runner.mjs reads both at import).
//
// Environment:
//   HMW_BENCH_TARGET   https URL of the authorized target
//   HMW_BENCH_ID       scan id (default: derived from model + timestamp)
//   HMW_BENCH_BUDGET   budget in USD for this arm
//   HMW_BENCH_MODEL    orca/orcacyber-ultra-1.0 or orca/orcacyber-flash-1214 (label only)
//   DSH_PRICING_FILE   pricing.orca-ultra.json / pricing.orca-flash.json
//   DSH_LLM_PROVIDER   orca (label in the launcher)
//
// The profile patch itself is installed by the caller before this process starts.

import fs from "node:fs";
import path from "node:path";
import { startSwarm } from "../swarm.mjs";

const target = process.env.HMW_BENCH_TARGET;
if (!target) {
  console.error("HMW_BENCH_TARGET is required");
  process.exit(2);
}
const model = process.env.HMW_BENCH_MODEL || "unset";
const budgetUsd = Number(process.env.HMW_BENCH_BUDGET || 0);
if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) {
  console.error("HMW_BENCH_BUDGET must be a positive number of USD");
  process.exit(2);
}
const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
const id = process.env.HMW_BENCH_ID || `bench-${model.split("/").pop() || "model"}-${budgetUsd}-${stamp}`;

console.log(JSON.stringify({ event: "start", id, model, target, budgetUsd, pricing: process.env.DSH_PRICING_FILE || null }));
const state = await startSwarm({ id, url: target, budgetUsd, mode: "swarm", aggressive: false });
console.log(JSON.stringify({
  event: "done",
  id,
  model,
  status: state.status,
  spentUsd: state.spentUsd,
  steps: state.steps,
  rounds: state.rounds,
  findings: state.findings,
  persistence: state.persistence,
}));
// startSwarm resolves after the final Overseer pass and writes scan.json.
process.exit(0);
