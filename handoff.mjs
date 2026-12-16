// handoff.mjs - compact context of a previous run, used by advisor and by a rerun.
//
// The context is exactly the data the terms and the privacy statement already call unsealed: the
// short list of findings (title, severity, status, place) and what was tested (coverage cells and
// the agents' tested notes). No report text and no evidence are kept: the sealed report stays
// something we cannot read. (The advice text that heads the report is report text and is NOT part
// of the context, even though we wrote it; it is erased with the scan directory.)
//
// Two sources, both keyed by host:
//   handoff/<host>.json  written by the worker just before the scan directory is removed: the
//                        compact record of a finished run (findings, tested areas).
//   scans/<runId>/       a scan directory that is still on disk (a local engine run, or a scan
//                        whose report was blocked and kept for staff review).
//
// Benchmarks and demo reports are not a previous engagement with a customer: their directories
// are skipped. Every value is masked before it is written or put in a prompt (no PII or tokens).
//
// A run's context is usable for 90 days after that run, the same window as the sealed report and
// the findings (retention): older context is not read and the worker removes the file.
import fs from "node:fs";
import path from "node:path";
import { coverageState, readCoverageLog } from "./coverage.mjs";

const HERE = import.meta.dirname;
const SCANS = process.env.HMW_SCANS_DIR || path.join(HERE, "scans");
const HANDOFF_DIR = process.env.HMW_HANDOFF_DIR || path.join(HERE, "handoff");
const NOT_A_CUSTOMER_RUN = /^(bench-|demo-|elitetest-)/i;

// How much of a previous run travels with the next one. The worker removes the scan directory
// after the report is sealed, so this compact record is the only memory the next run can get.
const MAX_FINDINGS = 300;
const MAX_TESTED_STORED = 80;
const MAX_TESTED_IN_PROMPT = 20;
const MAX_DONE_CELLS_IN_PROMPT = 80;
const PROMPT_MAX_CHARS = 26000;
// The customer preview (the "see what is included" panel on the new-test form) is stored in the
// portal inside Run.coverage, which the worker API limits to 12k characters. Keep it well below.
const MAX_PREVIEW_ROUTES = 80;
const MAX_PREVIEW_NOTES = 30;
const PREVIEW_MAX_CHARS = 9000;

// How long a previous run's context stays usable. The handoff carries the expiry; reading ignores
// anything past it, and pruneHandoffs() deletes the file.
const CONTEXT_RETENTION_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

const readJson = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
};

const short = (value, max = 280) => {
  const text = (typeof value === "string" ? value : JSON.stringify(value ?? ""))
    .replace(/([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, "$1***@$2")
    .replace(/\b(sk|pk|api|tok)[-_][A-Za-z0-9_-]{6,}/gi, "***")
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, "***");
  return text.length > max ? `${text.slice(0, max)}...` : text;
};

/** Timestamps are epoch milliseconds in a real scan and ISO strings in older or hand-made ones. */
const epoch = (value) => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Date.parse(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : 0;
};

/** When a handoff (or a scan on disk) stops being usable: 90 days after the run ended. */
const usableUntil = (value) => {
  const explicit = Number(value?.expiresAt || 0);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const ended = epoch(value?.endedAt) || epoch(value?.finishedAt) || 0;
  return ended ? ended + CONTEXT_RETENTION_DAYS * DAY_MS : 0;
};

/**
 * Remove handoff files whose 90-day window has passed. Called by the worker on start, every half
 * hour and before it writes a new handoff, so context is erased together with the report and the
 * findings at 90 days. A handoff without a usable time is removed as well. Returns how many went.
 */
export function pruneHandoffs(now = Date.now()) {
  let removed = 0;
  try {
    for (const file of fs.readdirSync(HANDOFF_DIR).filter((name) => name.endsWith(".json"))) {
      const full = path.join(HANDOFF_DIR, file);
      const handoff = readJson(full, null);
      if (handoff && usableUntil(handoff) > now) continue;
      try {
        fs.rmSync(full, { force: true });
        removed += 1;
      } catch {
        // a file we cannot remove is tried again on the next pass
      }
    }
  } catch {
    // no handoff directory yet
  }
  return removed;
}

/**
 * Remove scan directories that are past the 90-day window: a directory kept only because a report
 * was blocked for staff review, or one left over from a local run. Benchmark and demo directories
 * are left alone. A directory without a readable scan.json falls back to its modification time.
 */
export function pruneOldScans(now = Date.now()) {
  let removed = 0;
  try {
    for (const entry of fs.readdirSync(SCANS, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (NOT_A_CUSTOMER_RUN.test(entry.name)) continue;
      const dir = path.join(SCANS, entry.name);
      const scan = readJson(path.join(dir, "scan.json"), null);
      if (scan?.demo === true) continue;
      let expires = usableUntil(scan);
      if (!expires) {
        try {
          expires = fs.statSync(dir).mtimeMs + CONTEXT_RETENTION_DAYS * DAY_MS;
        } catch {
          continue;
        }
      }
      if (expires > now) continue;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        removed += 1;
      } catch {
        // a directory we cannot remove is tried again on the next pass
      }
    }
  } catch {
    // no scans directory
  }
  return removed;
}

// A host as it is matched: lower case and without a leading "www.", like verification, holds and
// the abuse lookup compare hosts. A test on poortgenoten.nl and one on www.poortgenoten.nl are the
// same site, so the context of one is offered to the other (a run created before the domain was
// normalised may have run on the www. form).
const hostKey = (host) => String(host || "").trim().toLowerCase().replace(/^www\./, "");
const handoffFileFor = (host) => path.join(HANDOFF_DIR, `${hostKey(host).replace(/[^a-z0-9.-]/g, "_") || "unknown"}.json`);

/** What the coverage map of a scan says was finished: routes and the classes tested on each. */
function coverageOf(dir) {
  if (!fs.existsSync(path.join(dir, "coverage.jsonl"))) return null;
  try {
    const state = coverageState(readCoverageLog(path.join(dir, "coverage.jsonl")));
    if (!state.routes.size && !state.cells.size) return null;
    const done = [...state.cells.values()].filter((cell) => cell.state === "done");
    const byRoute = new Map();
    for (const cell of done) {
      const list = byRoute.get(cell.route) || [];
      list.push(cell.class);
      byRoute.set(cell.route, list);
    }
    return {
      routes: [...state.routes.keys()].slice(0, 400),
      routesKnown: state.routes.size,
      done: [...byRoute.entries()].slice(0, 400).map(([route, classes]) => ({ route, classes: classes.slice(0, 12) })),
      routesDone: byRoute.size,
      cellsDone: done.length,
      cellsTotal: state.cells.size,
    };
  } catch {
    return null;
  }
}

/**
 * The compact handoff of a finished run, as a plain object. `writeHandoff` builds it from a scan
 * directory; `scripts/backfill-handoffs.mjs` builds it from portal rows for runs from before the
 * handoff existed (their findings list only). Returns null for a hostless or expired run.
 */
export function buildHandoff(input = {}) {
  const scan = input.scan || {};
  const host = String(scan.host || "").trim();
  if (!host) return null;
  const findings = Array.isArray(input.findings) ? input.findings : [];
  const tested = Array.isArray(input.tested) ? input.tested : [];
  const endedAt = epoch(scan.endedAt) || Date.now();
  const expiresAt = endedAt + CONTEXT_RETENTION_DAYS * DAY_MS;
  // A run that ended before the window has no context left to keep.
  if (expiresAt <= Date.now()) return null;
  return {
    version: 1,
    scanId: scan.scanId || scan.id || "",
    url: scan.url || "",
    host,
    status: scan.status || "",
    mode: scan.mode || "",
    // A read-only Quick scan is a shallower pass than an active Pentest or Deep test; the next run
    // is told which depth its "tested before" cells had.
    aggressive: Boolean(scan.aggressive),
    budgetUsd: Number(scan.budgetUsd || 0),
    spentUsd: Number(scan.spentUsd || 0),
    startedAt: epoch(scan.startedAt),
    endedAt,
    // The context is usable for 90 days after the run, like the report and the findings.
    expiresAt,
    writtenAt: Date.now(),
    // The short list only: title, severity, status and place. No evidence excerpt and no report
    // text: the sealed report stays unreadable to us.
    findings: findings.slice(0, MAX_FINDINGS).map((f, index) => ({
      n: index + 1,
      title: short(f.title, 180),
      severity: String(f.severity || "").toLowerCase(),
      status: String(f.status || "").toUpperCase(),
      endpoint: short(f.endpoint, 120),
    })),
    findingCount: Number(input.findingCount ?? findings.length),
    tested: tested.slice(-MAX_TESTED_STORED).map((item) => short(item, 220)),
    testedCount: Number(input.testedCount ?? tested.length),
    coverage: input.coverage || null,
  };
}

/** Write a handoff for its host (one file per host, replacing the previous one) and prune expired ones. */
export function saveHandoff(handoff) {
  try {
    if (!handoff || !handoff.host) return null;
    fs.mkdirSync(HANDOFF_DIR, { recursive: true });
    const file = handoffFileFor(handoff.host);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(handoff, null, 2));
    fs.renameSync(`${file}.tmp`, file);
    // Keep the handoff directory clean: anything past its 90 days goes now.
    pruneHandoffs();
    return { file, scanId: handoff.scanId, findings: handoff.findings.length, tested: handoff.tested.length, expiresAt: handoff.expiresAt };
  } catch {
    return null;
  }
}

/**
 * Store the compact handoff of a finished scan for the next run on the same host. Called by the
 * worker before it removes the scan directory. Returns null when there is nothing to keep.
 */
export function writeHandoff(scanDir, meta = {}) {
  try {
    const scan = readJson(path.join(scanDir, "scan.json"), null);
    if (!scan || !scan.host) return null;
    const data = readJson(path.join(scanDir, "findings.json"), { findings: [] });
    const findings = Array.isArray(data.findings) ? data.findings : [];
    const tested = Array.isArray(data.tested) ? data.tested : [];
    const handoff = buildHandoff({
      scan: { ...scan, scanId: scan.id || path.basename(scanDir) },
      findings,
      tested,
      coverage: coverageOf(scanDir),
    });
    return handoff ? saveHandoff(handoff) : null;
  } catch {
    return null;
  }
}

/**
 * The customer-facing preview of the context in the portal (the "see what is included" panel on
 * the new-test form). Same data as the handoff's tested part: tested areas (routes and classes that
 * were finished) and the agents' tested notes; the short findings list is Run.findings. No report
 * text, no evidence and no cost. The backfill/no-detail runs store counts only.
 */
export function previewContext(dir) {
  try {
    const coverage = coverageOf(dir);
    const data = readJson(path.join(dir, "findings.json"), {});
    const notes = Array.isArray(data.tested) ? data.tested : [];
    const tested = coverage
      ? coverage.done.slice(0, MAX_PREVIEW_ROUTES).map((cell) => ({ route: short(cell.route, 80), classes: (cell.classes || []).slice(0, 8) }))
      : [];
    const out = {
      tested,
      testedRoutes: coverage ? coverage.routesDone : 0,
      testedCells: coverage ? coverage.cellsDone : 0,
      cellsTotal: coverage ? coverage.cellsTotal : 0,
      routesKnown: coverage ? coverage.routesKnown : 0,
      testedNotes: notes.slice(-MAX_PREVIEW_NOTES).map((item) => short(item, 160)),
      notesCount: notes.length,
    };
    while (JSON.stringify(out).length > PREVIEW_MAX_CHARS && out.tested.length > 12) out.tested.pop();
    while (JSON.stringify(out).length > PREVIEW_MAX_CHARS && out.testedNotes.length > 6) out.testedNotes.pop();
    return out;
  } catch {
    return null;
  }
}

/** The most recent finished run on this host, from a handoff file or a scan directory still on disk. */
export function previousScan(host, excludeId) {
  const target = hostKey(host);
  if (!target) return null;
  const now = Date.now();
  const candidates = [];

  // 1. Handoff files: the record the worker kept when it removed the scan directory.
  try {
    for (const file of fs.readdirSync(HANDOFF_DIR).filter((name) => name.endsWith(".json"))) {
      const handoff = readJson(path.join(HANDOFF_DIR, file), null);
      if (!handoff || hostKey(handoff.host) !== target) continue;
      if (handoff.scanId === excludeId) continue;
      if (["running", "queued"].includes(String(handoff.status || "").toLowerCase())) continue;
      // Older than 90 days: the context is gone, even if the file was not pruned yet.
      if (usableUntil(handoff) <= now) continue;
      candidates.push({
        kind: "handoff",
        handoff,
        scan: {
          id: handoff.scanId, url: handoff.url, host: handoff.host, status: handoff.status,
          startedAt: handoff.startedAt, endedAt: handoff.endedAt,
          budgetUsd: handoff.budgetUsd, spentUsd: handoff.spentUsd,
        },
      });
    }
  } catch {
    // no handoff directory yet
  }

  // 2. Scan directories that are still on disk (a local engine run, or a blocked report kept for staff).
  try {
    for (const entry of fs.readdirSync(SCANS, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (NOT_A_CUSTOMER_RUN.test(entry.name)) continue;
      const dir = path.join(SCANS, entry.name);
      const scan = readJson(path.join(dir, "scan.json"), null);
      if (!scan || scan.demo === true) continue;
      if (scan.id === excludeId) continue;
      if (hostKey(scan.host) !== target) continue;
      if (["running", "queued"].includes(String(scan.status || "").toLowerCase())) continue;
      // The same 90-day window applies to a scan directory that is still on disk.
      if (usableUntil(scan) <= now) continue;
      candidates.push({
        kind: "scan",
        dir,
        scan: {
          id: scan.id || entry.name, url: scan.url, host: scan.host, status: scan.status,
          startedAt: scan.startedAt, endedAt: scan.endedAt,
          budgetUsd: scan.budgetUsd, spentUsd: scan.spentUsd,
        },
      });
    }
  } catch {
    // no scans directory
  }

  if (!candidates.length) return null;
  // A handoff file is the worker's own record of a finished customer run and beats a scan
  // directory that happens to be lying around (a local test or benchmark run on this machine).
  candidates.sort((a, b) => (a.kind === "handoff" ? 0 : 1) - (b.kind === "handoff" ? 0 : 1)
    || epoch(b.scan.endedAt) - epoch(a.scan.endedAt)
    || epoch(b.scan.startedAt) - epoch(a.scan.startedAt));
  return candidates[0];
}

/** The compact payload of the previous run: findings and tested areas. Null when there was none. */
export function priorPayload(host, excludeId) {
  const found = previousScan(host, excludeId);
  if (!found) return null;

  if (found.kind === "handoff") {
    const h = found.handoff;
    const findings = Array.isArray(h.findings) ? h.findings : [];
    return {
      scanId: h.scanId,
      url: h.url,
      host: h.host,
      budgetUsd: h.budgetUsd,
      spentUsd: h.spentUsd,
      status: h.status,
      mode: h.mode || "",
      aggressive: Boolean(h.aggressive),
      endedAt: h.endedAt,
      expiresAt: usableUntil(h),
      findings,
      findingCount: Number(h.findingCount ?? findings.length),
      tested: Array.isArray(h.tested) ? h.tested : [],
      testedCount: Number(h.testedCount ?? 0),
      coverage: h.coverage || null,
    };
  }

  const { dir, scan } = found;
  const data = readJson(path.join(dir, "findings.json"), { findings: [] });
  const findings = Array.isArray(data.findings) ? data.findings : [];
  const tested = Array.isArray(data.tested) ? data.tested : [];
  return {
    scanId: scan.id,
    url: scan.url,
    host: scan.host,
    budgetUsd: scan.budgetUsd,
    spentUsd: scan.spentUsd,
    status: scan.status,
    mode: scan.mode || "",
    aggressive: Boolean(scan.aggressive),
    endedAt: epoch(scan.endedAt),
    expiresAt: usableUntil(scan),
    findings: findings.slice(0, MAX_FINDINGS).map((f, index) => ({
      n: index + 1,
      title: short(f.title, 180),
      severity: f.severity,
      status: f.status,
      endpoint: short(f.endpoint, 120),
    })),
    findingCount: findings.length,
    tested: tested.slice(-MAX_TESTED_STORED).map((item) => short(item, 220)),
    testedCount: tested.length,
    coverage: coverageOf(dir),
  };
}

/**
 * The prompt block for the next run: the previous findings and the tested areas. Agents are told
 * to use it to avoid repeating work and never to treat it as proof. The budget is split so every
 * section gets room: the findings list cannot squeeze the tested areas out.
 */
export function priorContext(host, excludeId, maxChars = PROMPT_MAX_CHARS, current = {}) {
  const prior = priorPayload(host, excludeId);
  if (!prior) return "";

  const endedAt = epoch(prior.endedAt);
  const daysAgo = endedAt ? Math.max(0, Math.floor((Date.now() - endedAt) / DAY_MS)) : 0;
  const age = endedAt
    ? `, ended ${daysAgo} day${daysAgo === 1 ? "" : "s"} ago (context is kept for ${CONTEXT_RETENTION_DAYS} days after a run)`
    : "";
  const priorMode = String(prior.mode || "").toLowerCase();
  const priorDepth = priorMode === "recon" ? " (read-only)" : (prior.aggressive ? " (active, with write actions)" : " (active)");
  const currentMode = String(current?.mode || "").toLowerCase();
  const lines = [
    "## Previous engagement on this same target",
    `A previous authorized run exists: scan ${prior.scanId} on ${prior.host}, budget $${Number(prior.budgetUsd || 0).toFixed(0)}, status ${prior.status}, mode ${priorMode || "unknown"}${priorDepth}${age}.`,
    "Use this context to go further than the previous run, not to skip areas. It is a map of what that run already found and tried.",
    "- Known findings: confirm they still exist with your own proof (the new report needs fresh evidence), then push beyond them: impact, other roles or accounts, chains, and write actions where your lane and authorisation allow.",
    "- Previously tested areas: that run was one pass at its depth. Test those cells better, not again: another method, payload, parameter or role, or a second-order effect. Do not just repeat the probe that came back clean; a clean first pass is not proof that the area is clean.",
  ];
  if (priorMode === "recon" && currentMode && currentMode !== "recon") {
    lines.push("- The previous run was a read-only Quick scan: its tested areas were only probed GET/HEAD/OPTIONS. This run may go further; test those cells deeper first.");
  }
  const tail = [
    "These are leads from the previous run, not proof: every new finding still needs its own raw request and response in this run.",
    "Do not claim a previous finding is fixed unless you verify it. A clean result in the previous run is one pass, not a guarantee: deepen that cell instead of skipping it.",
  ];
  const limit = Math.max(2000, Number(maxChars) || PROMPT_MAX_CHARS);
  const usable = Math.max(1200, limit - tail.join("\n").length - lines.join("\n").length - 20);
  const used = () => lines.join("\n").length;

  // 1. The findings of the previous report (the whole list, not a top-12 sample), the most
  // severe first so that a long list keeps its important points when the budget runs out.
  const severityOrder = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
  const findings = (Array.isArray(prior.findings) ? prior.findings : [])
    .map((finding, index) => ({ finding, index }))
    .sort((a, b) => (severityOrder[String(a.finding.severity || "info").toLowerCase()] ?? 9) - (severityOrder[String(b.finding.severity || "info").toLowerCase()] ?? 9) || a.index - b.index)
    .map((entry) => entry.finding);
  const totalFindings = Math.max(Number(prior.findingCount || 0), findings.length);
  if (findings.length) {
    const budget = Math.floor(usable * 0.62);
    lines.push(`Known findings from the previous run (${totalFindings} in total):`);
    const start = used();
    let shown = 0;
    for (const f of findings) {
      const line = `- ${f.severity || "info"}/${f.status || "unknown"}: ${short(f.title, 140)}${f.endpoint ? ` (${short(f.endpoint, 70)})` : ""}`;
      if (used() - start + line.length + 1 > budget) break;
      lines.push(line);
      shown += 1;
    }
    if (shown < findings.length) {
      const more = `- ... and ${findings.length - shown} more findings from the same run (full list: ${handoffFileFor(prior.host)})`;
      if (used() - start + more.length + 1 <= budget + 160) lines.push(more);
    }
  }

  // 2. Tested areas: what the previous coverage map finished, per route and test class.
  const coverage = prior.coverage;
  if (coverage && Array.isArray(coverage.done) && coverage.done.length) {
    const budget = Math.floor(usable * 0.16);
    lines.push(`Previous tested areas (coverage map: ${Number(coverage.cellsDone || coverage.done.length)} cells done):`);
    const start = used();
    let shown = 0;
    for (const cell of coverage.done.slice(0, MAX_DONE_CELLS_IN_PROMPT)) {
      const line = `- ${short(cell.route, 70)}: ${(cell.classes || []).slice(0, 8).join(", ")}`;
      if (used() - start + line.length + 1 > budget) break;
      lines.push(line);
      shown += 1;
    }
    if (coverage.done.length > shown) lines.push(`- ... and ${coverage.done.length - shown} more tested routes`);
  } else if (coverage && Array.isArray(coverage.routes) && coverage.routes.length) {
    const budget = Math.floor(usable * 0.16);
    lines.push(`Previous probed routes (${coverage.routes.length}):`);
    const start = used();
    let shown = 0;
    for (const route of coverage.routes.slice(0, 80)) {
      if (used() - start + route.length + 3 > budget) break;
      lines.push(`- ${route}`);
      shown += 1;
    }
    if (coverage.routes.length > shown) lines.push(`- ... and ${coverage.routes.length - shown} more probed routes`);
  } else if (coverage && (Number(coverage.routesKnown) || Number(coverage.cellsDone))) {
    // A run from before the route-level detail was kept: the counts still tell the lane how much
    // surface the previous run covered.
    lines.push(`Previous coverage (summary only): ${Number(coverage.routesKnown || 0)} routes known, ${Number(coverage.cellsDone || 0)} test cells done.`);
  }

  // 3. The agents' own tested notes (what was tried and how it went).
  const tested = Array.isArray(prior.tested) ? prior.tested : [];
  const totalTested = Math.max(Number(prior.testedCount || 0), tested.length);
  if (tested.length) {
    const budget = Math.floor(usable * 0.1);
    lines.push(`Previous tested notes (${totalTested} in total):`);
    const start = used();
    let shown = 0;
    for (const item of tested.slice(-MAX_TESTED_IN_PROMPT)) {
      const line = `- ${short(item, 200)}`;
      if (used() - start + line.length + 1 > budget) break;
      lines.push(line);
      shown += 1;
    }
    if (tested.length > shown) lines.push(`- ... and ${tested.length - shown} more tested notes`);
  }

  // Closing lines always fit: the size reserved them above.
  lines.push(...tail);
  return lines.join("\n");
}
