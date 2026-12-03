// Worker service client. Claims runs over the worker API, reports progress, obeys
// stop orders, uploads only encrypted report bytes and completes the run.
// The contract is docs/WORKER-API.md.
//
// This file is intentionally standalone: no database, no Next.js imports and no
// customer secrets. The scan adapter is a mock by default; the real adapter is
// plugged in at runScan() and must honour the same signals:
//   - signal.aborted        stop now and kill the whole process tree (stop order, lost run)
//   - state.wrapUp          the budget is used up: stop exploring and write the report
//   - report(progress)      tell the portal where the run stands (cost, findings, coverage, phase)
//   - userAgent             the User-Agent every request of the scan must carry
//   - http.fetch(url, init) the logging HTTP helper (request-log.mjs). Every request to the target
//                           goes through it: it sends userAgent and writes the run's request log,
//                           one JSONL row per request, which is uploaded at the end of the run
//
// The worker never names a price. It reports its internal cost; the portal derives
// what the customer pays (see "What the customer pays" in docs/WORKER-API.md).
import { createCipheriv, createHash, createPublicKey, randomBytes, publicEncrypt, constants } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createRequestLog } from "./request-log.mjs";

const WEB = (process.env.HMW_WEB_URL || "http://localhost:3123").replace(/\/+$/, "");
const TOKEN = process.env.HMW_WORKER_TOKEN || "local-worker-token-2026";
const RUNS_DIR = process.env.HMW_RUNS_DIR || path.join(process.cwd(), "worker-runs");
const POLL_MS = Number(process.env.HMW_POLL_MS || 5_000);
const HEARTBEAT_MS = Number(process.env.HMW_HEARTBEAT_MS || 15_000);
const MOCK_SCAN_MS = Number(process.env.HMW_MOCK_SCAN_MS || 15_000);
const VERSION = "worker-service-0.4";
// The source address is observed (observeEgress below), never taken from configuration. The one use
// of HMW_EGRESS_IP left is a local test, where no egress tunnel stands in front of the portal: with
// HMW_WEB_URL on localhost, the worker says that address in x-forwarded-for, as the tunnel and the
// portal's proxy would. It is never sent to any other portal.
const LOCAL_SOURCE_IP = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(WEB).hostname) ? (process.env.HMW_EGRESS_IP || "").trim() : "";
// The User-Agent the scanner sends with its traffic. Reported to the portal with every
// claim and kept with the run, so staff can quote it when a provider or a target asks
// whose traffic it was. The scan adapter must send exactly this value.
const SCANNER_USER_AGENT = (process.env.HMW_SCANNER_USER_AGENT || "hackmywebsite.ai-scanner/0.3 (+https://hackmywebsite.ai/abuse)").slice(0, 300);
// A request that gets no answer is given up, so a dead connection cannot hang the worker.
const REQUEST_TIMEOUT_MS = Number(process.env.HMW_REQUEST_TIMEOUT_MS || 60_000);
const UPLOAD_TIMEOUT_MS = Number(process.env.HMW_UPLOAD_TIMEOUT_MS || 300_000);
let stopping = false;

function log(message, extra) {
  const suffix = extra ? ` ${JSON.stringify(extra)}` : "";
  console.log(`[worker] ${new Date().toISOString()} ${message}${suffix}`);
}

class ApiError extends Error {
  constructor(method, pathname, status, body) {
    super(`${method} ${pathname} -> ${status}${body?.error ? ` ${body.error}` : ""}`);
    this.status = status;
    this.body = body;
  }
}

async function api(pathname, options = {}) {
  const { timeoutMs = REQUEST_TIMEOUT_MS, ...init } = options;
  const response = await fetch(`${WEB}${pathname}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
      ...(LOCAL_SOURCE_IP ? { "x-forwarded-for": LOCAL_SOURCE_IP } : {}),
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!response.ok) throw new ApiError(options.method || "GET", pathname, response.status, body);
  return body;
}

const post = (pathname, body, timeoutMs) => api(pathname, { method: "POST", body: JSON.stringify(body ?? {}), timeoutMs });

/** The portal took the run away (stopped, requeued, worker disabled): there is nothing left to report. */
function runIsGone(error) {
  return error instanceof ApiError && [401, 403, 404, 409].includes(error.status);
}

/**
 * The address the portal sees this worker's requests come from. Asked through the normal route (the
 * egress tunnel) before every heartbeat and reported there as egressIp: an observation, not a copy of
 * the configuration. The portal also measures the heartbeat itself and ends the run when either
 * address is not the one it assigned. Null when the portal cannot tell.
 */
async function observeEgress() {
  try {
    const answer = await api("/api/worker/egress");
    return typeof answer?.sourceIp === "string" && answer.sourceIp ? answer.sourceIp : null;
  } catch (error) {
    log("egress observation failed", { error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}

function buildReportHtml(run, findings) {
  const rows = findings.map((finding) => `<article class="finding ${escapeHtml(finding.severity)}"><span class="badge">${escapeHtml(finding.severity.toUpperCase())}</span><h2>${escapeHtml(finding.title)}</h2><p>${escapeHtml(finding.endpoint)}</p></article>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sealed report ${escapeHtml(run.host)}</title><style>
  body{font:15px/1.6 Arial,sans-serif;background:#f1f5f9;color:#0f172a;margin:0}main{max-width:860px;margin:0 auto;padding:36px 22px}.sheet{background:#fff;border:1px solid #e2e8f0;padding:34px}.brand{font:700 11px monospace;letter-spacing:.14em;text-transform:uppercase;color:#1d4ed8}h1{font-size:32px;margin:16px 0 6px}.meta{color:#64748b;font-size:13px}.finding{border:1px solid #e2e8f0;padding:12px 14px;margin:10px 0}.badge{font:700 10px monospace;border:1px solid #cbd5e1;padding:2px 6px}.finding h2{font-size:16px;margin:6px 0 0}.finding p{color:#64748b;font:11px monospace;margin:4px 0 0}.note{border:1px solid #e2e8f0;background:#f8fafc;padding:12px;margin:18px 0;font-size:13px}.foot{border-top:1px solid #e2e8f0;margin-top:28px;padding-top:12px;color:#64748b;font-size:12px}@media(max-width:600px){.sheet{padding:22px}h1{font-size:26px}}
  </style></head><body><main><div class="sheet"><p class="brand">hackmywebsite.ai / sealed report</p><h1>${escapeHtml(run.host)}</h1><p class="meta">${escapeHtml(run.tier)} · ${escapeHtml(run.id)} · ${new Date().toISOString()}</p><div class="note">This report is sealed to your report key. Decrypt it in the portal delivery page. Support cannot read it.</div><h2>Findings</h2>${rows || "<p>No findings.</p>"}<p class="foot">Worker-generated local report. Real evidence packaging is added by the production scan adapter.</p></div></main></body></html>`;
}

function encryptReport(html, reportKey) {
  const fileKey = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", fileKey, iv);
  const ciphertext = Buffer.concat([cipher.update(html, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const publicKey = createPublicKey({ key: Buffer.from(reportKey.publicKeySpki, "base64"), format: "der", type: "spki" });
  const wrappedKey = publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, fileKey);
  return {
    keyId: reportKey.keyId,
    sha256: createHash("sha256").update(ciphertext).digest("hex"),
    ciphertext: ciphertext.toString("base64"),
    envelope: {
      version: 1,
      alg: "AES-256-GCM",
      keyAlg: "RSA-OAEP-256",
      wrappedKey: wrappedKey.toString("base64"),
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      filename: "hackmywebsite-report.html",
      contentType: "text/html",
      plaintextSha256: createHash("sha256").update(html, "utf8").digest("hex"),
    },
  };
}

/** Sleep that ends early when the run is aborted. */
function pause(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

/**
 * Mock scan adapter. The real one starts the swarm as a child process here, kills
 * its whole process tree when `signal` aborts, sends every request with `userAgent`
 * and reports the real token cost. The mock sends no traffic at all.
 * Returns { findings, coverage, internalCostCents }.
 *
 * coverage.complete says whether the whole agreed scope was covered. Together with the
 * final list of findings it decides whether the portal treats the result as clean, so
 * it must be true only when it is true.
 *
 * The argument also carries `userAgent` and `http`, the logging HTTP helper every request
 * to the target must go through (request-log.mjs). The mock has no use for either.
 */
async function runScan({ run, signal, state, note, report }) {
  const all = [
    { title: "Missing access-control check on a customer object", severity: "critical", status: "confirmed", endpoint: "/api/records/1005" },
    { title: "Session token signature is not verified", severity: "critical", status: "confirmed", endpoint: "/api/session" },
    { title: "Internal fetch through the avatar URL parameter", severity: "high", status: "confirmed", endpoint: "/api/avatar?url=" },
    { title: "Private file readable by another account", severity: "high", status: "confirmed", endpoint: "/api/files/1001" },
  ];
  const notes = [
    { agent: "mapper", text: "I mapped the public surface and found the first object route.", important: false, tag: "surface" },
    { agent: "authz", text: "The object route answers for another account's id. Checking whether that is a real read.", important: false, tag: "access" },
    { agent: "chain", text: "The object read and the weak session check may compose into a chain.", important: true, tag: "chain" },
    { agent: "reporter", text: "Evidence captured. Writing and sealing the report now.", important: false, tag: "evidence" },
  ];
  const steps = notes.length;
  let internalCostCents = 0;
  let findings = [];
  for (let step = 0; step < steps; step++) {
    if (signal.aborted) break;
    await note(notes[step]);
    // The mock spends 75% of the internal cap, in equal steps.
    internalCostCents = Math.round(run.internalCapCents * 0.75 * ((step + 1) / steps));
    findings = all.slice(0, Math.ceil(((step + 1) / steps) * all.length));
    await report({ internalCostCents, findings, coverage: { routesProbed: 3 * (step + 1), complete: false }, phase: step === steps - 1 ? "reporting" : "scanning" });
    if (state.wrapUp) break;
    await pause(MOCK_SCAN_MS / steps, signal);
  }
  return { findings, coverage: { routesProbed: 3 * steps, complete: !signal.aborted && !state.wrapUp }, internalCostCents };
}

async function processRun(claim) {
  const run = claim.run;
  const runDir = path.join(RUNS_DIR, run.id);
  await fs.mkdir(runDir, { recursive: true });
  log("claimed", { run: run.id, host: run.host, tier: run.tier, attempt: run.attempt, egress: claim.egress?.ip ?? null });

  const abort = new AbortController();
  // stop: the order from the portal, if any. gone: the portal no longer lets us touch the run.
  const state = { stop: null, gone: false, wrapUp: false, internalCostCents: 0 };
  let seq = claim.nextEventSeq || 1;
  // Every request to the target goes through this helper: one JSONL row per request in the run directory.
  const requests = createRequestLog({ runId: run.id, userAgent: SCANNER_USER_AGENT, file: path.join(runDir, "requests.jsonl") });

  /** Whatever the portal answers, it may carry a stop order or the news that the budget is used up. */
  function read(answer) {
    if (!answer) return;
    if (answer.budgetExhausted) state.wrapUp = true;
    if (answer.stop || answer.cancelRequested) {
      state.stop = answer.stop || { kind: "cancel" };
      abort.abort();
    }
  }

  function lost(error) {
    if (!runIsGone(error)) return false;
    state.gone = true;
    abort.abort();
    log("run is no longer ours", { run: run.id, status: error.status, reason: error.body?.error });
    return true;
  }

  /** A heartbeat with the address this worker observes. Returns the portal's answer, or null. */
  async function beat() {
    const egressIp = await observeEgress();
    try {
      const answer = await post(`/api/worker/runs/${run.id}/heartbeat`, { version: VERSION, ...(egressIp ? { egressIp } : {}) });
      read(answer);
      return answer;
    } catch (error) {
      if (!lost(error)) log("heartbeat failed", { run: run.id, error: error.message });
      return null;
    }
  }
  const heartbeat = setInterval(() => { void beat(); }, HEARTBEAT_MS);

  /**
   * The request log goes to the portal at every ending this worker confirms, also after a stop order:
   * it is evidence for the abuse desk, not a report. A failed upload never holds up the completion.
   */
  async function uploadRequestLog() {
    if (state.gone) return;
    try {
      const jsonl = await requests.read();
      const answer = await post(`/api/worker/runs/${run.id}/request-log`, { format: "jsonl", jsonl }, UPLOAD_TIMEOUT_MS);
      log("request log uploaded", { run: run.id, rows: answer?.rows ?? 0 });
    } catch (error) {
      if (error instanceof ApiError && (error.status === 400 || (error.status === 409 && error.body?.error === "request_log_exists"))) {
        log("request log refused", { run: run.id, error: error.message });
      } else if (!lost(error)) {
        log("request log upload failed", { run: run.id, error: error.message });
      }
    }
  }

  const note = async (payload) => {
    if (abort.signal.aborted) return;
    try {
      await post(`/api/worker/runs/${run.id}/events`, { events: [{ seq: seq++, type: "thought", payload }] });
    } catch (error) {
      if (!lost(error)) log("note failed", { run: run.id, error: error.message });
    }
  };
  const report = async (progress) => {
    state.internalCostCents = Math.max(state.internalCostCents, progress.internalCostCents || 0);
    if (state.gone) return;
    try {
      read(await post(`/api/worker/runs/${run.id}/progress`, progress));
    } catch (error) {
      if (!lost(error)) log("progress failed", { run: run.id, error: error.message });
    }
  };
  const complete = (body) => post(`/api/worker/runs/${run.id}/complete`, body);

  try {
    let first = await beat();
    if (state.gone) return;
    // No scan traffic before the portal has seen this run's requests leave from the assigned address.
    // A heartbeat it could not measure is asked again at once: a second one ends the run (S2).
    if (claim.egress?.ip && !state.stop && first?.sourceIpMeasured !== claim.egress.ip) {
      log("source address not confirmed yet", { run: run.id, assigned: claim.egress.ip, measured: first?.sourceIpMeasured ?? null });
      first = await beat();
      if (state.gone) return;
      if (!state.stop && first?.sourceIpMeasured !== claim.egress.ip) throw new Error("The portal did not confirm the source address of this run. No scan traffic was sent.");
    }
    const result = state.stop
      ? { findings: [], coverage: {}, internalCostCents: 0 }
      : await runScan({ run, claim, signal: abort.signal, state, note, report, userAgent: SCANNER_USER_AGENT, http: requests });
    state.internalCostCents = Math.max(state.internalCostCents, result.internalCostCents || 0);
    if (state.gone) return;

    if (state.stop) {
      // Confirm the stop. The portal decides what it means: cancelled, paused or retried.
      await uploadRequestLog();
      const answer = await complete({ status: "CANCELLED", internalCostCents: state.internalCostCents });
      log("stopped", { run: run.id, kind: state.stop.kind, status: answer?.status });
      return;
    }

    // Seal to the key from the claim. If the customer replaced the key meanwhile, the
    // portal answers 409 stale_key with the new one: seal again and upload once more.
    const html = buildReportHtml(run, result.findings);
    let reportKey = claim.reportKey;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await post(`/api/worker/runs/${run.id}/upload`, encryptReport(html, reportKey), UPLOAD_TIMEOUT_MS);
        break;
      } catch (error) {
        if (attempt === 0 && error instanceof ApiError && error.status === 409 && error.body?.error === "stale_key" && error.body.reportKey) {
          reportKey = error.body.reportKey;
          continue;
        }
        throw error;
      }
    }
    // The request log goes with the report artifacts.
    await uploadRequestLog();
    // The charge is derived by the portal from the internal cost. The worker never names a price.
    // The final findings and coverage go with this call: the portal reads them, and only
    // them, to decide whether the result is clean.
    const done = await complete({
      status: result.coverage.complete ? "COMPLETE" : "PARTIAL",
      internalCostCents: state.internalCostCents,
      coverage: result.coverage,
      findings: result.findings,
    });
    log("completed", { run: run.id, status: done?.status, chargedCents: done?.chargedCents });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (lost(error) || state.gone) return;
    log("failed", { run: run.id, error: message });
    await uploadRequestLog();
    await complete({ status: "FAILED", internalCostCents: state.internalCostCents, error: message }).catch((completeError) =>
      log("completion failed", { run: run.id, error: completeError.message }),
    );
  } finally {
    clearInterval(heartbeat);
    abort.abort();
    await fs.rm(runDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function loop() {
  log("started", { web: WEB, runs: RUNS_DIR, version: VERSION, scannerUserAgent: SCANNER_USER_AGENT });
  let lastReason = null;
  while (!stopping) {
    let claim = null;
    try {
      claim = await post("/api/worker/claim", { scannerUserAgent: SCANNER_USER_AGENT });
    } catch (error) {
      log("claim failed", { error: error instanceof Error ? error.message : String(error) });
    }
    if (claim?.run) {
      lastReason = null;
      await processRun(claim);
      continue;
    }
    // { run: null, reason } means the worker itself is the cause: say it once, not every five seconds.
    if (claim?.reason && claim.reason !== lastReason) {
      lastReason = claim.reason;
      log("no run for this worker", { reason: claim.reason });
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  log("stopped");
}

process.on("SIGINT", () => { stopping = true; });
process.on("SIGTERM", () => { stopping = true; });
await loop();
