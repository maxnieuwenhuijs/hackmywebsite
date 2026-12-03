// The request log of a run and its measured source address (scenario S2 of
// docs/SIMULATION-OPEN-DECISIONS.md, D2 and D3): the rules, without a database or a disk.
//
// The worker writes one JSONL row per outbound request of the scanner through its logging helper
// (worker/request-log.mjs) and uploads the log at the end of the run:
//
//   { ts, method, scheme, host, path, status, bytes, ms, ua, runId }
//
// No bodies, cookies or authorization headers, and no query string. A row that carries more is cut
// down to these ten fields before anything is stored, so the stored log can never hold them.
//
// No imports on purpose: unit tests load this file directly.

export const REQUEST_LOG_FIELDS = ["ts", "method", "scheme", "host", "path", "status", "bytes", "ms", "ua", "runId"] as const;

export type RequestLogRow = {
  ts: string;
  method: string;
  scheme: "http" | "https";
  host: string;
  path: string;
  /** The HTTP status of the answer, 0 when no answer came. */
  status: number;
  /** Length of the answer's body as it was received. */
  bytes: number;
  ms: number;
  ua: string;
  runId: string;
};

/** Rows per upload. At the 50 requests a minute of docs/EGRESS-PLAN.md that is more than a day of scanning. */
export const MAX_REQUEST_LOG_ROWS = 100_000;
/** The user agent is kept as the run keeps it (Run.scannerUserAgent): one line, at most 300 characters. */
const UA_MAX = 300;
const PATH_MAX = 2048;
const HOST_NAMES_KEPT = 200;
const USER_AGENTS_KEPT = 10;

// ------------------------------------------------------------------ addresses

/**
 * An IPv4 or IPv6 address in one form, so two spellings of one address compare equal: IPv4 without
 * leading zeros, IPv6 in lower case, and an IPv4 address that a dual-stack socket reports as
 * "::ffff:203.0.113.10" as plain 203.0.113.10. Anything else is null: "unknown" from a proxy that
 * could not tell, a list, a host name.
 */
export function canonicalIp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let text = value.trim().toLowerCase();
  if (!text || text.length > 64) return null;
  const mapped = text.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) text = mapped[1];
  const v4 = text.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const parts = v4.slice(1).map(Number);
    return parts.some((part) => part > 255) ? null : parts.join(".");
  }
  if (/^[0-9a-f:]+$/.test(text) && text.includes(":") && text.split(":").length <= 8 && !text.includes(":::")) return text;
  return null;
}

/** What a heartbeat's addresses mean for the run. */
export type EgressVerdictKind = "match" | "mismatch" | "unmeasured" | "unassigned";

/**
 * The comparison of one heartbeat (D2). `measured` is the address the portal saw the request come
 * from, `reported` the address the worker says it observes, `assigned` the run's own (Run.egressIp).
 * The portal's measurement decides: without it the address is not measured, whatever the worker says.
 * Either address that differs from the assigned one is a mismatch. A run without an assigned address
 * (the in-process demo worker, which sends no traffic) has nothing to compare with.
 */
export function egressVerdict(input: { assigned: string | null; measured: string | null; reported: string | null }): EgressVerdictKind {
  const assigned = canonicalIp(input.assigned);
  if (!assigned) return "unassigned";
  const measured = canonicalIp(input.measured);
  const reported = canonicalIp(input.reported);
  if ((measured && measured !== assigned) || (reported && reported !== assigned)) return "mismatch";
  if (!measured) return "unmeasured";
  return "match";
}

/** Heartbeats in a row without a measured address after which the run is stopped. */
export const UNMEASURED_BEATS_LIMIT = 2;

// ----------------------------------------------------------------------- rows

function wholeNumber(value: unknown, max: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max ? value : null;
}

function oneLine(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return text || null;
}

const HOST = /^(?:[a-z0-9_](?:[a-z0-9_.-]{0,251}[a-z0-9_])?|\[[0-9a-f:.]{2,45}\])(?::\d{1,5})?$/;

/**
 * One row as it may be stored: the ten fields and nothing else, the path without its query string or
 * fragment. Returns the reason in words when the row cannot be read.
 */
export function cleanRow(raw: unknown, runId: string): RequestLogRow | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "a row is a JSON object.";
  const value = raw as Record<string, unknown>;
  const time = typeof value.ts === "string" ? Date.parse(value.ts) : Number.NaN;
  if (Number.isNaN(time)) return "ts is a moment in ISO 8601.";
  const method = typeof value.method === "string" ? value.method.trim().toUpperCase() : "";
  if (!/^[A-Z]{1,16}$/.test(method)) return "method is an HTTP method.";
  if (value.scheme !== "http" && value.scheme !== "https") return 'scheme is "http" or "https".';
  const host = typeof value.host === "string" ? value.host.trim().toLowerCase() : "";
  if (!HOST.test(host)) return "host is a host name, with its port when that is not the default one.";
  // Never the query string: it can carry a token or a password.
  const path = typeof value.path === "string" ? value.path.split(/[?#]/)[0] : "";
  if (!path.startsWith("/") || path.length > PATH_MAX || /[\u0000- \u007f]/.test(path)) return "path starts with / and has no spaces or control characters.";
  const status = wholeNumber(value.status, 999);
  if (status === null) return "status is a whole number, 0 when no answer came.";
  const bytes = wholeNumber(value.bytes, Number.MAX_SAFE_INTEGER);
  if (bytes === null) return "bytes is a whole number, zero or more.";
  const ms = wholeNumber(value.ms, 2_147_483_647);
  if (ms === null) return "ms is a whole number, zero or more.";
  const ua = oneLine(value.ua, UA_MAX);
  if (!ua) return "ua is the user agent the request was sent with.";
  if (value.runId !== runId) return "runId is the id of this run.";
  return { ts: new Date(time).toISOString(), method, scheme: value.scheme, host, path, status, bytes, ms, ua, runId };
}

export type ParsedRequestLog = { ok: true; rows: RequestLogRow[] } | { ok: false; error: string };

/** A whole uploaded log. One row that cannot be read refuses all of it, with the line it is on. */
export function parseRequestLog(text: unknown, runId: string, maxRows: number = MAX_REQUEST_LOG_ROWS): ParsedRequestLog {
  if (typeof text !== "string") return { ok: false, error: 'Send the log as "jsonl": one JSON object per line.' };
  const rows: RequestLogRow[] = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line) continue;
    if (rows.length >= maxRows) return { ok: false, error: `A request log holds at most ${maxRows} rows.` };
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      return { ok: false, error: `Line ${index + 1} is not JSON.` };
    }
    const row = cleanRow(raw, runId);
    if (typeof row === "string") return { ok: false, error: `Line ${index + 1}: ${row}` };
    rows.push(row);
  }
  return { ok: true, rows };
}

/** The rows as they are stored: one JSON object per line, the ten fields in their order. */
export function rowsToJsonl(rows: RequestLogRow[]): string {
  return rows.map((row) => JSON.stringify(Object.fromEntries(REQUEST_LOG_FIELDS.map((field) => [field, row[field]])))).join("\n") + (rows.length ? "\n" : "");
}

// -------------------------------------------------------------------- summary

export type RequestCounts = {
  requests: number;
  hostNames: string[];
  status2xx: number;
  status3xx: number;
  status4xx: number;
  status5xx: number;
  /** No answer (status 0), an informational answer or a status outside the classes. */
  statusOther: number;
  bytes: number;
  firstAt: string | null;
  lastAt: string | null;
  userAgents: string[];
};

/** One uploaded log: one attempt of the run. */
export type RequestLogAttempt = RequestCounts & {
  attempt: number;
  /** The file next to the sealed reports. Null once it was removed (90 days, D11). */
  file: string | null;
  /** SHA-256 and length of the stored JSONL. */
  sha256: string;
  fileBytes: number;
  /** The address the portal measured for this attempt when the log arrived (Run.sourceIpMeasured). */
  sourceIp: string | null;
  uploadedAt: string;
  removedAt: string | null;
};

/** What the run keeps (Run.requestLogSummary): the totals over its attempts, and each attempt. */
export type RequestLogSummary = Omit<RequestCounts, "hostNames" | "userAgents"> & {
  version: 1;
  /** Distinct hosts. */
  hosts: number;
  hostNames: string[];
  userAgents: string[];
  /** The measured source address of the newest attempt, and every one that was measured. */
  sourceIp: string | null;
  sourceIps: string[];
  attempts: RequestLogAttempt[];
};

export function countRows(rows: RequestLogRow[]): RequestCounts {
  const hosts = new Set<string>();
  const agents = new Set<string>();
  const counts = { status2xx: 0, status3xx: 0, status4xx: 0, status5xx: 0, statusOther: 0 };
  let bytes = 0;
  let first: number | null = null;
  let last: number | null = null;
  for (const row of rows) {
    hosts.add(row.host);
    agents.add(row.ua);
    if (row.status >= 200 && row.status < 300) counts.status2xx++;
    else if (row.status >= 300 && row.status < 400) counts.status3xx++;
    else if (row.status >= 400 && row.status < 500) counts.status4xx++;
    else if (row.status >= 500 && row.status < 600) counts.status5xx++;
    else counts.statusOther++;
    bytes += row.bytes;
    const time = Date.parse(row.ts);
    if (first === null || time < first) first = time;
    if (last === null || time > last) last = time;
  }
  return {
    requests: rows.length,
    hostNames: [...hosts].sort().slice(0, HOST_NAMES_KEPT),
    ...counts,
    bytes,
    firstAt: first === null ? null : new Date(first).toISOString(),
    lastAt: last === null ? null : new Date(last).toISOString(),
    userAgents: [...agents].slice(0, USER_AGENTS_KEPT),
  };
}

/** The run's summary from its attempts. An attempt that uploads again replaces its own entry. */
export function combineSummary(attempts: RequestLogAttempt[]): RequestLogSummary {
  const byAttempt = new Map<number, RequestLogAttempt>();
  for (const entry of attempts) byAttempt.set(entry.attempt, entry);
  const sorted = [...byAttempt.values()].sort((left, right) => left.attempt - right.attempt);
  const hosts = new Set<string>();
  const agents = new Set<string>();
  const ips: string[] = [];
  const total = { requests: 0, status2xx: 0, status3xx: 0, status4xx: 0, status5xx: 0, statusOther: 0, bytes: 0 };
  let firstAt: string | null = null;
  let lastAt: string | null = null;
  for (const entry of sorted) {
    for (const key of Object.keys(total) as Array<keyof typeof total>) total[key] += entry[key];
    for (const name of entry.hostNames) hosts.add(name);
    for (const agent of entry.userAgents) agents.add(agent);
    if (entry.sourceIp && !ips.includes(entry.sourceIp)) ips.push(entry.sourceIp);
    if (entry.firstAt && (!firstAt || Date.parse(entry.firstAt) < Date.parse(firstAt))) firstAt = entry.firstAt;
    if (entry.lastAt && (!lastAt || Date.parse(entry.lastAt) > Date.parse(lastAt))) lastAt = entry.lastAt;
  }
  const newest = sorted[sorted.length - 1];
  return {
    version: 1,
    ...total,
    hosts: hosts.size,
    hostNames: [...hosts].sort().slice(0, HOST_NAMES_KEPT),
    firstAt,
    lastAt,
    userAgents: [...agents].slice(0, USER_AGENTS_KEPT),
    sourceIp: newest?.sourceIp ?? null,
    sourceIps: ips,
    attempts: sorted,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** A summary read back from the database, or null when the JSON is not one. */
export function readSummary(value: unknown): RequestLogSummary | null {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.attempts)) return null;
  return value as unknown as RequestLogSummary;
}

/** What a summary says about the full log: kept, removed after 90 days, or there was none. */
export function fileState(summary: RequestLogSummary | null): "stored" | "removed" | "none" {
  if (!summary || summary.attempts.length === 0) return "none";
  return summary.attempts.some((entry) => entry.file) ? "stored" : "removed";
}

/** The columns of the staff export: the ten fields, then the attempt and the measured source address. */
export const REQUEST_LOG_EXPORT_COLUMNS = [...REQUEST_LOG_FIELDS, "attempt", "sourceIp"] as const;
