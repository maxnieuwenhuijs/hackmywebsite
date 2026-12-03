// The request log of a run (scenario S2 of docs/SIMULATION-OPEN-DECISIONS.md, D3): a logging HTTP
// helper that the scan adapter must use for every request it sends to the target.
//
// One JSONL row per outbound request, appended to a file in the run's directory:
//
//   { ts, method, scheme, host, path, status, bytes, ms, ua, runId }
//
//   ts      when the request started (ISO 8601, UTC)
//   host    the host of the URL, with its port when that is not the default one
//   path    the path without its query string or fragment (those can carry a token or a password)
//   status  the HTTP status of the answer, 0 when no answer came (refused, reset, timed out, aborted)
//   bytes   the length of the answer's body as the adapter receives it (after the transport decoded it)
//   ms      how long the request took, until the whole body was read
//   ua      the User-Agent that was sent: always the scanner's own, whatever the caller set
//
// Never a body, a cookie or an authorization header: the row has no field for them. At the end of the
// run the worker uploads the file to the portal (POST /api/worker/runs/:id/request-log), which keeps a
// summary on the run and the full log for staff and the abuse desk.
//
// The helper follows no redirect by itself: every hop is a request of its own and gets its own row.
// Follow a `location` through the helper. The answer's body is read in full before it is handed back,
// so it can be counted; the caller reads it as usual from the Response it gets.
//
// No dependencies: plain Node 18+ (fetch, Headers, Response).

import { promises as fs } from "node:fs";

export const REQUEST_LOG_FIELDS = ["ts", "method", "scheme", "host", "path", "status", "bytes", "ms", "ua", "runId"];

/** Statuses whose Response may not carry a body. */
const NO_BODY = new Set([101, 103, 204, 205, 304]);

function targetOf(input) {
  if (input instanceof URL) return input;
  if (typeof input === "string") return new URL(input);
  if (input && typeof input.url === "string") return new URL(input.url);
  throw new TypeError("request-log: fetch needs a URL");
}

/**
 * A request log for one run.
 *
 *   runId      the run the requests belong to
 *   userAgent  the scanner's User-Agent (the claim's scannerUserAgent): every request carries exactly this
 *   file       the JSONL file, in the run's directory
 *   fetchImpl  the transport, globalThis.fetch by default
 *
 * Returns { fetch, flush, read, count }: `fetch(url, init)` is used like fetch; `flush()` waits until every
 * row is on disk; `read()` gives the file's text ("" when nothing was sent); `count` is the number of rows.
 */
export function createRequestLog({ runId, userAgent, file, fetchImpl = globalThis.fetch }) {
  if (!runId || !userAgent || !file) throw new TypeError("request-log: runId, userAgent and file are required");
  let pending = Promise.resolve();
  let count = 0;

  function append(row) {
    const line = `${JSON.stringify(Object.fromEntries(REQUEST_LOG_FIELDS.map((field) => [field, row[field]])))}\n`;
    count += 1;
    // One write at a time, in the order the requests ended.
    pending = pending.then(() => fs.appendFile(file, line, { mode: 0o600 }));
    return pending;
  }

  async function loggedFetch(input, init = {}) {
    const url = targetOf(input);
    const method = String(init.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
    headers.set("user-agent", userAgent);
    const started = Date.now();
    const row = {
      ts: new Date(started).toISOString(),
      method,
      scheme: url.protocol.replace(/:$/, ""),
      host: url.host,
      path: url.pathname || "/",
      status: 0,
      bytes: 0,
      ms: 0,
      ua: userAgent,
      runId,
    };
    try {
      const answer = await fetchImpl(url.href, { ...init, method, headers, redirect: "manual" });
      row.status = answer.status;
      // A Response can only be rebuilt for a status from 200 to 599. Anything else is handed back as it came, uncounted.
      const rebuildable = answer.status >= 200 && answer.status <= 599;
      const body = rebuildable && !NO_BODY.has(answer.status) ? new Uint8Array(await answer.arrayBuffer()) : null;
      row.bytes = body ? body.byteLength : 0;
      row.ms = Date.now() - started;
      await append(row);
      return rebuildable ? new Response(body, { status: answer.status, statusText: answer.statusText, headers: answer.headers }) : answer;
    } catch (error) {
      row.ms = Date.now() - started;
      await append(row);
      throw error;
    }
  }

  return {
    fetch: loggedFetch,
    flush: () => pending,
    async read() {
      await pending;
      return fs.readFile(file, "utf8").catch((error) => (error?.code === "ENOENT" ? "" : Promise.reject(error)));
    },
    get count() {
      return count;
    },
  };
}
