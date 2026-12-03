import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Prisma, Worker } from "@prisma/client";
import { toCsv } from "@/lib/abuse";
import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { reportStorageRoot } from "@/lib/report-delivery";
import {
  REQUEST_LOG_EXPORT_COLUMNS,
  REQUEST_LOG_FIELDS,
  combineSummary,
  countRows,
  fileState,
  parseRequestLog,
  readSummary,
  rowsToJsonl,
  type RequestLogAttempt,
  type RequestLogRow,
  type RequestLogSummary,
} from "@/lib/request-log-core";
import { WorkerApiError, workerActor } from "@/lib/worker-auth";

// The request log of a run (scenario S2 of docs/SIMULATION-OPEN-DECISIONS.md, D3, D11). The worker
// uploads it at the end of the run (POST /api/worker/runs/:id/request-log). The portal keeps the
// summary on the run (Run.requestLogSummary, two years) and the full JSONL as a file next to the
// sealed reports, for staff and the abuse desk only: the customer never sees the rows. Staff export
// it from the abuse ticket. The retention job removes the files 90 days after the run's last upload.
// The rules themselves (the ten fields, the summary) are in request-log-core.ts.

/** The full log is kept this long after the run's last upload (D11). The summary stays. */
export const REQUEST_LOG_FILE_DAYS = 90;
const DAY_MS = 24 * 60 * 60_000;
const WORKING = ["RUNNING", "REPORTING"] as const;
const FILE_NAME = /^[A-Za-z0-9_-]{1,120}\.jsonl$/;

/** Where the files live: a folder of the report storage, so they share its backups and its protection. */
export function requestLogRoot(): string {
  return path.join(reportStorageRoot(), "request-logs");
}

function filePath(name: string): string {
  if (!FILE_NAME.test(name)) throw new Error("Not a request log file name");
  return path.join(requestLogRoot(), name);
}

// --------------------------------------------------------------------- upload

/**
 * The worker hands in the log of its attempt: { format: "jsonl", jsonl: "<one row per line>" }.
 * Only the worker that holds the run, while it is being worked on, also after a stop order: the log
 * is evidence for the abuse desk, not a report. The same log again answers the same; a different log
 * for an attempt that already has one is refused.
 */
export async function storeRequestLog(worker: Worker, runId: string, body: unknown) {
  const input = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const run = await prisma.run.findFirst({ where: { id: runId, workerId: worker.id } });
  if (!run) throw new WorkerApiError(404, "run_not_found", "Run not found for this worker");
  if (!(WORKING as readonly string[]).includes(run.status)) {
    throw new WorkerApiError(409, "run_not_active", "Run is not active", { status: run.status, cancelRequested: true });
  }
  if (input.format !== undefined && input.format !== "jsonl") throw new WorkerApiError(400, "invalid_request_log", 'format is "jsonl".');
  const parsed = parseRequestLog(input.jsonl, run.id);
  if (!parsed.ok) throw new WorkerApiError(400, "invalid_request_log", parsed.error);

  const text = rowsToJsonl(parsed.rows);
  const sha256 = createHash("sha256").update(text).digest("hex");
  const attempt = run.attempts;
  const summary = readSummary(run.requestLogSummary);
  const existing = summary?.attempts.find((entry) => entry.attempt === attempt);
  if (existing) {
    if (existing.sha256 === sha256) return { attempt, rows: existing.requests, summary };
    throw new WorkerApiError(409, "request_log_exists", "A different request log was already uploaded for this attempt of the run.");
  }

  // The name carries the content's hash, so two different uploads in the same moment never write one file.
  const name = `${run.id}-${attempt}-${sha256.slice(0, 12)}.jsonl`;
  await fs.mkdir(requestLogRoot(), { recursive: true });
  await fs.writeFile(filePath(name), text, { mode: 0o600 });
  const now = new Date();
  const entry: RequestLogAttempt = {
    attempt,
    file: name,
    sha256,
    fileBytes: Buffer.byteLength(text),
    ...countRows(parsed.rows),
    sourceIp: run.sourceIpMeasured,
    uploadedAt: now.toISOString(),
    removedAt: null,
  };
  const next = combineSummary([...(summary?.attempts ?? []), entry]);
  const saved = await prisma.run.updateMany({
    // Another upload that landed in between wins; this one is then the different log.
    where: { id: run.id, workerId: worker.id, status: { in: [...WORKING] }, attempts: attempt, requestLogAt: run.requestLogAt },
    data: { requestLogSummary: next as unknown as Prisma.InputJsonObject, requestLogAt: now, requestLogPurgedAt: null },
  });
  if (saved.count === 0) {
    await fs.unlink(filePath(name)).catch(() => undefined);
    const fresh = await prisma.run.findUnique({ where: { id: run.id } });
    if (fresh && (WORKING as readonly string[]).includes(fresh.status) && fresh.workerId === worker.id) {
      throw new WorkerApiError(409, "request_log_exists", "A different request log was already uploaded for this attempt of the run.");
    }
    throw new WorkerApiError(409, "run_not_active", "Run is not active", { cancelRequested: true });
  }
  await audit({
    actor: workerActor(worker),
    action: "run.request_log",
    target: `run:${run.id}`,
    userId: run.userId,
    meta: { attempt, rows: entry.requests, hosts: entry.hostNames.length, sha256, sourceIp: entry.sourceIp },
  });
  return { attempt, rows: entry.requests, summary: next };
}

// --------------------------------------------------------------------- export

export type StoredRequestLog = {
  runId: string;
  summary: RequestLogSummary | null;
  /** stored: the full log can be read; removed: only the summary is left (90 days); none: nothing was uploaded. */
  state: "stored" | "removed" | "none";
  /** Every row that is still on disk, oldest attempt first, with its attempt and measured source address. */
  rows: Array<RequestLogRow & { attempt: number; sourceIp: string | null }>;
};

/** The summary of a run, also of a run that went with its account (the record kept with its authorization). */
async function summaryOf(runId: string): Promise<RequestLogSummary | null> {
  const run = await prisma.run.findUnique({ where: { id: runId }, select: { requestLogSummary: true } });
  if (run) return readSummary(run.requestLogSummary);
  const authorization = await prisma.runAuthorization.findUnique({ where: { runId }, select: { runRecord: true } });
  const record = authorization?.runRecord;
  return record && typeof record === "object" && !Array.isArray(record) ? readSummary((record as Record<string, unknown>).requestLog) : null;
}

/** For staff: the summary alone, without reading the rows. */
export async function loadRequestLogSummary(runId: string): Promise<Pick<StoredRequestLog, "runId" | "summary" | "state">> {
  const summary = await summaryOf(runId);
  return { runId, summary, state: fileState(summary) };
}

/** For staff: the summary and the rows of a run's request log. Never for a customer. */
export async function loadRequestLog(runId: string): Promise<StoredRequestLog> {
  const summary = await summaryOf(runId);
  const rows: StoredRequestLog["rows"] = [];
  for (const entry of summary?.attempts ?? []) {
    if (!entry.file) continue;
    let text: string;
    try {
      text = await fs.readFile(filePath(entry.file), "utf8");
    } catch {
      continue;
    }
    const parsed = parseRequestLog(text, runId);
    if (!parsed.ok) continue;
    for (const row of parsed.rows) rows.push({ ...row, attempt: entry.attempt, sourceIp: entry.sourceIp });
  }
  return { runId, summary, state: fileState(summary), rows };
}

/** The rows as CSV for staff. Cells a spreadsheet would run as a formula are made harmless (csvCell). */
export function requestLogCsv(rows: StoredRequestLog["rows"]): string {
  return toCsv(
    REQUEST_LOG_EXPORT_COLUMNS,
    rows.map((row) => [...REQUEST_LOG_FIELDS.map((field) => row[field]), row.attempt, row.sourceIp ?? ""]),
  );
}

// ------------------------------------------------------------------ retention

/**
 * Part of the retention job (src/lib/retention.ts): the full log of a run goes 90 days after the run's
 * last upload, every attempt with it, and the summary stays on the run (two years, D11). A file whose
 * run no longer exists (it went with its account) goes 90 days after it was written. Safe to run twice
 * at once: removing a file that is already gone is not an error, and each run is updated once.
 * Returns the number of runs whose full log was removed.
 */
export async function purgeRequestLogs(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - REQUEST_LOG_FILE_DAYS * DAY_MS);
  let purged = 0;
  for (let round = 0; round < 20; round++) {
    const due = await prisma.run.findMany({
      where: { requestLogAt: { lt: cutoff }, requestLogPurgedAt: null },
      select: { id: true, requestLogSummary: true },
      orderBy: { requestLogAt: "asc" },
      take: 200,
    });
    if (due.length === 0) break;
    for (const run of due) {
      const summary = readSummary(run.requestLogSummary);
      for (const entry of summary?.attempts ?? []) {
        if (entry.file) await fs.unlink(filePath(entry.file)).catch(() => undefined);
      }
      const removedAt = now.toISOString();
      const next = summary
        ? { ...summary, attempts: summary.attempts.map((entry) => (entry.file ? { ...entry, file: null, removedAt } : entry)) }
        : null;
      const marked = await prisma.run.updateMany({
        where: { id: run.id, requestLogPurgedAt: null },
        data: { requestLogPurgedAt: now, ...(next ? { requestLogSummary: next as unknown as Prisma.InputJsonObject } : {}) },
      });
      purged += marked.count;
    }
    if (due.length < 200) break;
  }

  // Files of runs that no longer exist.
  let names: string[] = [];
  try {
    names = (await fs.readdir(requestLogRoot())).filter((name) => FILE_NAME.test(name));
  } catch {
    names = [];
  }
  const old: Array<{ name: string; runId: string }> = [];
  for (const name of names) {
    const stat = await fs.stat(filePath(name)).catch(() => null);
    if (stat && stat.mtimeMs < cutoff.getTime()) old.push({ name, runId: name.split("-")[0] });
  }
  if (old.length) {
    const alive = new Set(
      (await prisma.run.findMany({ where: { id: { in: [...new Set(old.map((file) => file.runId))] } }, select: { id: true } })).map((run) => run.id),
    );
    for (const file of old) if (!alive.has(file.runId)) await fs.unlink(filePath(file.name)).catch(() => undefined);
  }
  return purged;
}
