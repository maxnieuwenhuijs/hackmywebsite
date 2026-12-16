// scan_retention.mjs - housekeeping for scan directories that stay on the worker host.
//
// The worker removes the scan directory of a run once the report is sealed. A directory stays only
// when the report gate blocked the report for staff review (or from a local run). It holds plaintext
// evidence and report material, so it goes 90 days after the run: the same window as the sealed
// report and the findings. Benchmark and demo directories are left alone. A directory without a
// readable scan.json falls back to its modification time.
import fs from "node:fs";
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
