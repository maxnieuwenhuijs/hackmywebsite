// The test plays the external worker through the real worker HTTP API.
// The seeded worker row ("local-worker") matches TEST.workerToken.

import { TEST } from "./env.mjs";

export class WorkerClient {
  constructor({ token = TEST.workerToken, baseUrl = TEST.appUrl } = {}) {
    this.token = token;
    this.baseUrl = baseUrl;
  }

  async call(method, path, body) {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => null);
    return { status: response.status, body: data };
  }

  /** POST /api/worker/claim. body.run is null when the queue is empty. */
  claim() {
    return this.call("POST", "/api/worker/claim", {});
  }

  heartbeat(runId, body = {}) {
    return this.call("POST", `/api/worker/runs/${runId}/heartbeat`, body);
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

  /** body: { status: COMPLETE|PARTIAL|FAILED|CANCELLED, chargedCents, internalCostCents, findings, coverage, error } */
  complete(runId, body) {
    return this.call("POST", `/api/worker/runs/${runId}/complete`, body);
  }
}
