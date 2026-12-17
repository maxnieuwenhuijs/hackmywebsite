// scan_retention.mjs - housekeeping for what the worker leaves on its host.
//
// 1. Scan directories that stay on the worker host. The worker removes the scan directory of a run
//    once the report is sealed. A directory stays only when the report gate blocked the report for
//    staff review (or from a local run). It holds plaintext evidence and report material, so it
//    goes 90 days after the run: the same window as the sealed report and the findings. Benchmark
//    and demo directories are left alone. A directory without a readable scan.json falls back to
//    its modification time.
//
// 2. The agents' DSH transcripts. Every `dsh` agent call writes a persisted session under DSH_HOME:
//    sessions/<project>/session-<id>/session.v4.jsonl.zstd, a session row in
//    storages/session_projcache/sessions/ and attachments. Those files hold the prompts and the tool
//    output of the run (including what the target answered), so they are not kept: the runner
//    resumes the same session only while the run is going on, and the worker removes the run's
//    transcripts when the run is done (and anything a crash left at startup / every half hour).
//    OrcaRouter keeping no prompt or response body is worth little if our own worker keeps them.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HERE = import.meta.dirname;
const SCANS = process.env.HMW_SCANS_DIR || path.join(HERE, "scans");
const NOT_A_CUSTOMER_RUN = /^(bench-|demo-|elitetest-)/i;
const RETENTION_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

const readJson = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
};

/** Timestamps are epoch milliseconds in a real scan and ISO strings in older or hand-made ones. */
const epoch = (value) => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Date.parse(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : 0;
};

/** When a scan directory stops being usable: 90 days after the run ended (or its own expiresAt). */
const usableUntil = (value) => {
  const explicit = Number(value?.expiresAt || 0);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const ended = epoch(value?.endedAt) || epoch(value?.finishedAt) || 0;
  return ended ? ended + RETENTION_DAYS * DAY_MS : 0;
};

/** Remove scan directories past the 90-day window. Returns how many went. */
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
          expires = fs.statSync(dir).mtimeMs + RETENTION_DAYS * DAY_MS;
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

/** The DSH home whose agents write the transcripts (the worker's DSH_HOME; HMW_DSH_HOME overrides it in a test). */
export function dshHome() {
  return process.env.HMW_DSH_HOME || process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
}

/** Newest modification time in a file or directory tree, or 0 when there is nothing to read. */
function newestMtime(target) {
  let stat;
  try { stat = fs.lstatSync(target); } catch { return 0; }
  if (!stat.isDirectory()) return stat.mtimeMs;
  let names = [];
  try { names = fs.readdirSync(target); } catch { return stat.mtimeMs; }
  let newest = 0;
  for (const name of names) newest = Math.max(newest, newestMtime(path.join(target, name)));
  return newest || stat.mtimeMs;
}

/**
 * Delete the DSH transcripts (session directories, their project-cache rows and attachments) whose
 * newest file is older than or at `before` (epoch ms, default now). Returns what went:
 * { sessions, cacheRows, attachments }.
 *
 * The caller passes `before = Date.now()` when no run is active (just after a run, when idle and at
 * startup): everything goes. While a run is going on it passes the run's start time, so the
 * sessions that run is still resuming stay and only what an earlier run or a crash left goes.
 * A session the runner has not touched for an hour is still kept during that run; the run's own
 * finally removes it.
 */
export function pruneDshSessions(options = {}) {
  const home = options.home || dshHome();
  const before = Number.isFinite(options.before) ? options.before : Date.now();
  const removed = { sessions: 0, cacheRows: 0, attachments: 0 };

  // 1. the session transcripts: <home>/sessions/<project>/session-<id>/
  const sessionsRoot = path.join(home, "sessions");
  const cacheDir = path.join(home, "storages", "session_projcache", "sessions");
  const removedIds = new Set();
  try {
    for (const project of fs.readdirSync(sessionsRoot, { withFileTypes: true })) {
      if (!project.isDirectory()) continue;
      const projectDir = path.join(sessionsRoot, project.name);
      let entries = [];
      try { entries = fs.readdirSync(projectDir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (!entry.isDirectory() || !/^session-/.test(entry.name)) continue;
        const dir = path.join(projectDir, entry.name);
        const newest = newestMtime(dir);
        if (!newest || newest > before) continue;
        try {
          fs.rmSync(dir, { recursive: true, force: true });
          removed.sessions += 1;
          removedIds.add(entry.name);
        } catch {
          // a transcript we cannot remove is tried again on the next pass
        }
      }
      try { if (fs.readdirSync(projectDir).length === 0) fs.rmdirSync(projectDir); } catch {}
    }
  } catch {
    // no sessions directory
  }

  // 2. the session rows in the project cache (also the ones whose session directory is gone)
  try {
    for (const name of fs.readdirSync(cacheDir)) {
      if (!/^session-.*\.json$/.test(name)) continue;
      const id = name.slice(0, -".json".length);
      const file = path.join(cacheDir, name);
      let mtime = 0;
      try { mtime = fs.statSync(file).mtimeMs; } catch { continue; }
      if (removedIds.has(id) || mtime <= before) {
        try {
          fs.rmSync(file, { force: true });
          removed.cacheRows += 1;
        } catch {}
      }
    }
  } catch {
    // no project cache
  }

  // 3. attachments: content-addressed blobs under objects/ and temporary files under tmp/. What a
  // run wrote has a recent mtime (kept while the run goes on); what older runs wrote goes.
  const pruneFiles = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        pruneFiles(target);
        try { if (fs.readdirSync(target).length === 0) fs.rmdirSync(target); } catch {}
        continue;
      }
      try {
        if (fs.statSync(target).mtimeMs <= before) {
          fs.rmSync(target, { force: true });
          removed.attachments += 1;
        }
      } catch {}
    }
  };
  pruneFiles(path.join(home, "attachments", "v1", "objects"));
  pruneFiles(path.join(home, "attachments", "v1", "tmp"));

  return removed;
}
