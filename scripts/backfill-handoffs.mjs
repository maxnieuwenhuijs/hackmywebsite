// Backfill the worker's context for runs from before the handoff existed.
//
// The new-test form offers "include context from earlier tests" for a domain whose last test is
// within 90 days, and the worker reads that context from handoff/<host>.json. Runs from before the
// handoff was deployed have no such file. This script writes one for each host from what the portal
// still has: the short findings list and the coverage counts of the newest finished run per host.
// (The tested areas per route and the tested notes were not kept for those runs; the preview and
// the prompt say so.)
//
// Usage, on the worker host (reads the portal rows as JSON; never touches the database itself):
//   docker exec deploy-db-1 mariadb ... -e "SELECT JSON_ARRAYAGG(JSON_OBJECT(...)) FROM Run ..." > runs.json
//   node scripts/backfill-handoffs.mjs runs.json [--dry-run]
//
// Input: an array of runs, or an object whose value is that array. Every field is optional except
// host and id; findings are { title, severity, status, endpoint }.
import fs from "node:fs";
import { buildHandoff, saveHandoff, priorPayload, priorContext } from "../handoff.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_DAYS = 90;

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const file = args.find((arg) => !arg.startsWith("--"));
if (!file) {
  console.error("Usage: node scripts/backfill-handoffs.mjs <runs.json> [--dry-run]");
  process.exit(2);
}

const raw = JSON.parse(fs.readFileSync(file, "utf8"));
const runs = Array.isArray(raw) ? raw : Array.isArray(raw?.runs) ? raw.runs : Object.values(raw ?? {}).find(Array.isArray) ?? [];
const count = (value) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);
const objectOf = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : null);

/** Newest finished run per host within the retention window. */
const newest = new Map();
for (const run of runs) {
  if (!run?.host || !run?.id) continue;
  const endedAt = Date.parse(String(run.finishedAt || run.endedAt || ""));
  if (!Number.isFinite(endedAt) || endedAt + RETENTION_DAYS * DAY_MS <= Date.now()) continue;
  const current = newest.get(run.host);
  if (!current || endedAt > current.endedAt) newest.set(run.host, { run, endedAt });
}

const rows = [];
for (const [host, { run, endedAt }] of [...newest.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const findings = Array.isArray(run.findings) ? run.findings : [];
  const coverage = objectOf(run.coverage);
  const swarm = objectOf(coverage?.swarm);
  // Only counts are available for these runs: no per-route detail, no tested notes.
  const summary = coverage
    ? {
      routes: [],
      done: [],
      routesKnown: count(swarm?.routes) || count(coverage.routesProbed) || count(coverage.routes),
      routesDone: 0,
      cellsDone: count(swarm?.done),
      cellsTotal: count(swarm?.cells),
    }
    : null;
  const handoff = buildHandoff({
    scan: {
      scanId: run.id,
      host: run.host,
      url: run.url || `https://${run.host}/`,
      status: run.status || "",
      mode: String(run.mode || "").toLowerCase(),
      aggressive: String(run.tier || "").toUpperCase() === "DEEP",
      budgetUsd: count(run.budgetCents ?? run.customerBudgetCents) / 100,
      spentUsd: 0,
      startedAt: run.startedAt || null,
      endedAt: new Date(endedAt).toISOString(),
    },
    findings,
    findingCount: count(run.findingCount) || findings.length,
    tested: [],
    coverage: summary,
  });
  if (!handoff) {
    console.log(`skip ${host}: run ${run.id} is past the ${RETENTION_DAYS}-day window`);
    continue;
  }
  const saved = dryRun ? null : saveHandoff(handoff);
  rows.push({
    host,
    run: run.id,
    findings: handoff.findings.length,
    status: handoff.status,
    mode: handoff.mode,
    expires: new Date(handoff.expiresAt).toISOString().slice(0, 10),
    coverage: summary ? `${summary.routesKnown} routes, ${summary.cellsDone} cells done` : "none",
    written: saved ? saved.file : dryRun ? "(dry run)" : "(failed)",
  });
}

console.log(JSON.stringify(rows, null, 1));
if (!dryRun) {
  for (const row of rows) {
    const prior = priorPayload(row.host, "backfill-check");
    const context = priorContext(row.host, "backfill-check");
    console.log(`${row.host}: previousScan=${prior ? "ok" : "MISSING"} findings=${prior?.findings?.length ?? 0} contextChars=${context.length}${/Previous coverage \\(summary only\\)/.test(context) ? " summary=ok" : ""}`);
  }
}
