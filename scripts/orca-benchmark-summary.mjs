// Summarise one benchmark arm from its scan directory. Reads the same artifacts the
// portal/report path uses: scan.json, findings.json, overseer.json and every agent's
// events.jsonl (step_end usage holds the token counts).
//
// Usage: node scripts/orca-benchmark-summary.mjs scans/<id> [more scan dirs...]

import fs from "node:fs";
import path from "node:path";

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function tokenTotals(eventsDir) {
  const totals = { input: 0, output: 0, cacheRead: 0, steps: 0 };
  if (!fs.existsSync(eventsDir)) return totals;
  for (const entry of fs.readdirSync(eventsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(eventsDir, entry.name, "events.jsonl");
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.type !== "status" || event.phase !== "step_end" || !event.usage) continue;
      totals.input += Number(event.usage.inputTokens) || 0;
      totals.output += Number(event.usage.outputTokens) || 0;
      totals.cacheRead += Number(event.usage.cacheReadTokens) || 0;
      totals.steps += 1;
    }
  }
  return totals;
}

function summarise(dir) {
  const state = readJson(path.join(dir, "scan.json"), {});
  const findingsFile = readJson(path.join(dir, "findings.json"), { findings: [] });
  const overseer = readJson(path.join(dir, "overseer.json"), {});
  const findings = Array.isArray(findingsFile.findings) ? findingsFile.findings : [];
  const confirmed = findings.filter((finding) => String(finding.status || "").toUpperCase() === "CONFIRMED");
  const bySeverity = {};
  for (const finding of confirmed) {
    const key = String(finding.severity || "unknown").toLowerCase();
    bySeverity[key] = (bySeverity[key] || 0) + 1;
  }
  const byProof = {};
  for (const finding of confirmed) {
    const key = String(finding.proofLevel || "none").toLowerCase();
    byProof[key] = (byProof[key] || 0) + 1;
  }
  const tokens = tokenTotals(path.join(dir, "agents"));
  return {
    id: state.id || path.basename(dir),
    url: state.url || null,
    model: process.env.HMW_BENCH_MODEL || null,
    status: state.status || null,
    budgetUsd: state.budgetUsd ?? null,
    spentUsd: state.spentUsd ?? null,
    steps: state.steps ?? null,
    rounds: state.rounds ?? null,
    agentCount: state.agents ? Object.keys(state.agents).length : null,
    survivors: state.survivors ?? null,
    terminated: state.terminated ?? null,
    findingsTotal: findings.length,
    confirmed: confirmed.length,
    confirmedBySeverity: bySeverity,
    confirmedByProof: byProof,
    overseer: {
      verdicts: state.overseer?.verdicts ?? overseer.verdicts ?? null,
      passes: state.overseer?.runs ?? null,
      terminated: state.overseer?.terminated ?? null,
    },
    tokens,
    costPerConfirmedUsd: confirmed.length > 0 && Number(state.spentUsd) > 0 ? Number(state.spentUsd) / confirmed.length : null,
    persistence: state.persistence ?? null,
  };
}

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("usage: node scripts/orca-benchmark-summary.mjs scans/<id> [...]");
  process.exit(2);
}
console.log(JSON.stringify(args.map((dir) => summarise(path.resolve(dir))), null, 2));
