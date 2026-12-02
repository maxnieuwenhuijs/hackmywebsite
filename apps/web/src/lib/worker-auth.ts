import { createHash, randomBytes } from "node:crypto";
import type { Worker } from "@prisma/client";
import { prisma } from "@/lib/db";
import { isLocalDeployment } from "@/lib/dev-flags";
import { requestMetaFrom } from "@/lib/request-meta";

// Who may call the worker API. A worker presents "Authorization: Bearer <token>".
// Only the hash of a token is stored (Worker.tokenHash, unique), peppered with
// WORKER_TOKEN_PEPPER. Browser sessions mean nothing here.

const LOCAL_PEPPER = "local-worker-pepper";
const PLACEHOLDER_PEPPER = "replace-with-long-random";

/** A refusal with a status and a machine-readable code, thrown by the worker service. */
export class WorkerApiError extends Error {
  status: number;
  code: string;
  extra: Record<string, unknown>;
  /** The request was not read to its end: the connection must not be used for another request. */
  closeConnection = false;

  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** The pepper, or null when it is missing on a real host: then nobody gets in. */
function pepper(): string | null {
  const value = (process.env.WORKER_TOKEN_PEPPER || "").trim();
  if (isLocalDeployment()) return value || LOCAL_PEPPER;
  return value && value !== PLACEHOLDER_PEPPER ? value : null;
}

export function workerPepperConfigured(): boolean {
  return pepper() !== null;
}

export function hashWorkerToken(token: string): string {
  const secret = pepper();
  if (secret === null) throw new Error("WORKER_TOKEN_PEPPER is not set");
  return createHash("sha256").update(`${token}:${secret}`).digest("hex");
}

/** A new token for a worker. The plain token is shown to staff once and never stored. */
export function createWorkerToken(): { token: string; tokenHash: string } {
  const token = `hmw_wk_${randomBytes(32).toString("base64url")}`;
  return { token, tokenHash: hashWorkerToken(token) };
}

export function workerActor(worker: { name: string }): string {
  return `worker:${worker.name}`;
}

// Requests without a valid token are counted per client address. Twenty in ten minutes
// and that address is refused, right token or not, before the database is asked, until
// the ten minutes are over. The address is the one our own proxy reports (see
// clientIpFromHeaders); callers on the machine itself all share its loopback address.
//
// The bundler loads this module once per route, so the counters live on globalThis:
// one count per address for the whole process, whichever worker route is tried.
const FAIL_LIMIT = 20;
const FAIL_WINDOW_MS = 10 * 60_000;
type FailureCount = { count: number; resetAt: number };
const globalForWorkerAuth = globalThis as unknown as { __hmwWorkerAuthFailures?: Map<string, FailureCount> };
const failures: Map<string, FailureCount> = (globalForWorkerAuth.__hmwWorkerAuthFailures ??= new Map());

function retryAfterSeconds(ip: string | null): number {
  if (!ip) return 0;
  const entry = failures.get(ip);
  if (!entry) return 0;
  if (entry.resetAt <= Date.now()) {
    failures.delete(ip);
    return 0;
  }
  return entry.count >= FAIL_LIMIT ? Math.max(1, Math.ceil((entry.resetAt - Date.now()) / 1000)) : 0;
}

function recordFailure(ip: string | null) {
  if (!ip) return;
  const now = Date.now();
  if (failures.size > 5_000) {
    for (const [key, entry] of failures) if (entry.resetAt <= now) failures.delete(key);
  }
  const entry = failures.get(ip);
  if (!entry || entry.resetAt <= now) failures.set(ip, { count: 1, resetAt: now + FAIL_WINDOW_MS });
  else entry.count += 1;
}

function refuse(status: number, code: string, message: string, headers?: Record<string, string>) {
  return Response.json({ error: code, message }, { status, headers });
}

function bearerToken(request: Request): string {
  const header = request.headers.get("authorization") || "";
  if (header.startsWith("Bearer ")) return header.slice(7).trim();
  return (request.headers.get("x-worker-token") || "").trim();
}

/**
 * Wrap a worker route: authenticate, run the handler, turn refusals into JSON.
 * Answers 401 for a missing or wrong token, 403 for a disabled worker, 429 after
 * too many wrong tokens from one address and 503 when the pepper is not configured.
 */
export async function withWorker(request: Request, handler: (worker: Worker) => Promise<unknown>): Promise<Response> {
  const { ip } = requestMetaFrom(request);
  const wait = retryAfterSeconds(ip);
  if (wait > 0) return refuse(429, "too_many_attempts", "Too many wrong tokens from this address. Try again later.", { "Retry-After": String(wait) });
  if (!workerPepperConfigured()) {
    console.error("[worker-api] WORKER_TOKEN_PEPPER is not set: every worker request is refused.");
    return refuse(503, "not_configured", "The worker API is not configured.");
  }

  const token = bearerToken(request);
  const worker = token ? await prisma.worker.findUnique({ where: { tokenHash: hashWorkerToken(token) } }) : null;
  if (!worker) {
    recordFailure(ip);
    return refuse(401, "unauthorized", "Invalid worker token");
  }
  if (worker.status === "DISABLED") return refuse(403, "worker_disabled", "This worker is disabled. Stop all work.");

  const now = new Date();
  if (worker.status !== "ONLINE" || !worker.lastSeenAt || now.getTime() - worker.lastSeenAt.getTime() > 5_000) {
    // Never writes over DISABLED: a worker that is switched off in this very moment stays off.
    await prisma.worker.updateMany({ where: { id: worker.id, status: { not: "DISABLED" } }, data: { status: "ONLINE", lastSeenAt: now } });
  }

  try {
    return Response.json(await handler(worker));
  } catch (error) {
    if (error instanceof WorkerApiError) {
      return Response.json(
        { error: error.code, message: error.message, ...error.extra },
        { status: error.status, headers: error.closeConnection ? { Connection: "close" } : undefined },
      );
    }
    console.error("[worker-api]", error);
    return refuse(500, "internal_error", "The request could not be handled.");
  }
}

/**
 * Read a JSON body of a sensible size. Throws a 400 or 413 the route wrapper understands.
 * The declared length can be missing or wrong, so the bytes are counted as they arrive.
 * A body past the limit is not kept. It is still read to its end when that end is near
 * (up to twice the limit), so the connection stays usable for the next request; past
 * that the reading stops and the connection is closed with the answer.
 * With `optional`, no body (or an unreadable one) is an empty object.
 */
export async function readWorkerJson(request: Request, maxBytes: number, options: { optional?: boolean } = {}): Promise<unknown> {
  const tooLarge = (closeConnection: boolean) => {
    const error = new WorkerApiError(413, "body_too_large", `The request body is larger than ${maxBytes} bytes.`);
    error.closeConnection = closeConnection;
    return error;
  };
  const declared = Number(request.headers.get("content-length") || 0);
  // Not read at all: the server discards what was sent. A very large one is cut off.
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge(declared > maxBytes * 2);

  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        chunks.length = 0;
        let ended = false;
        while (size <= maxBytes * 2) {
          const rest = await reader.read();
          if (rest.done) {
            ended = true;
            break;
          }
          size += rest.value.byteLength;
        }
        if (!ended) await reader.cancel().catch(() => undefined);
        throw tooLarge(!ended);
      }
      chunks.push(value);
    }
  }
  if (size === 0 && options.optional) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    if (options.optional) return {};
    throw new WorkerApiError(400, "invalid_json", "The request body is not valid JSON.");
  }
}
