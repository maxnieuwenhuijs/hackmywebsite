// The test plays the external worker through the real worker HTTP API.
// The seeded worker row ("local-worker") matches TEST.workerToken.
//
// The source address (S2): the portal measures the address every heartbeat comes from and ends the
// run when it is not the address assigned to it (src/lib/run-egress.ts). In production every request
// of a worker leaves through the egress tunnel from its registered address and reaches the app
// through our own proxy. The test stack has no tunnel: the client says the address itself in
// x-forwarded-for, which the app trusts with one proxy hop (TRUSTED_PROXY_HOPS, default 1). For a
// run, that is the address its claim assigned; otherwise `sourceIp`: the seeded worker's 203.0.113.10
// by default, the registered address for createWorker() in runs.mjs, nothing for any other token
// (then Next.js reports the loopback address of the connection, as before). Pass a `sourceIp` such as
// "198.51.100.7" to be seen from another address, or "unknown" (what a proxy sends when it cannot tell)
// to be seen from none.

import { TEST } from "./env.mjs";

/** The registered source address of the seeded worker, inside the seeded demo pool. */
export const SEEDED_WORKER_IP = "203.0.113.10";

export class WorkerClient {
  constructor({ token = TEST.workerToken, baseUrl = TEST.appUrl, sourceIp } = {}) {
    this.token = token;
    this.baseUrl = baseUrl;
    this.sourceIp = sourceIp !== undefined ? sourceIp : token === TEST.workerToken ? SEEDED_WORKER_IP : null;
    /** runId -> the address its claim assigned. */
    this.runSources = new Map();
  }

  /** The address this request is seen from: the run's assigned one, or the client's own. */
  sourceFor(path) {
    const runId = path.match(/^\/api\/worker\/runs\/([^/?]+)\//)?.[1];
    return (runId && this.runSources.get(runId)) || this.sourceIp;
  }

  async call(method, path, body) {
    const source = this.sourceFor(path);
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(source ? { "x-forwarded-for": source } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => null);
    // From now on this run's traffic leaves from the address the claim assigned, as through the tunnel.
    if (path === "/api/worker/claim" && data?.run?.id && data?.egress?.ip) this.runSources.set(data.run.id, data.egress.ip);
    return { status: response.status, body: data };
  }

  /** POST /api/worker/claim. body.run is null when the queue is empty. */
  claim() {
    return this.call("POST", "/api/worker/claim", {});
  }

  heartbeat(runId, body = {}) {
    return this.call("POST", `/api/worker/runs/${runId}/heartbeat`, body);
  }

  /** GET /api/worker/egress: the address the portal sees this client's requests come from (S2). */
  egress() {
    return this.call("GET", "/api/worker/egress");
  }

  /** events: [{ seq, type, payload }] */
  events(runId, events) {
    return this.call("POST", `/api/worker/runs/${runId}/events`, { events });
  }

  control(runId) {
    return this.call("GET", `/api/worker/runs/${runId}/control`);
  }

  /**
   * Report where the run stands: { internalCostCents, findings, coverage, phase }.
   * The portal derives spend and publishes briefings from this (contract D15).
   */
  progress(runId, body) {
    return this.call("POST", `/api/worker/runs/${runId}/progress`, body);
  }

  /** body: { keyId, envelope, ciphertext (base64), sha256 } as produced by sealForKey() in crypto.mjs */
  upload(runId, body) {
    return this.call("POST", `/api/worker/runs/${runId}/upload`, body);
  }

  /** body: { format: "jsonl", jsonl } as written by the worker's request log helper (worker/request-log.mjs) */
  requestLog(runId, body) {
    return this.call("POST", `/api/worker/runs/${runId}/request-log`, body);
  }

  /** body: { status: COMPLETE|PARTIAL|FAILED|CANCELLED, chargedCents, internalCostCents, findings, coverage, error } */
  complete(runId, body) {
    return this.call("POST", `/api/worker/runs/${runId}/complete`, body);
  }
}
