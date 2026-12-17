// Worker service client. Claims runs over the worker API, reports progress, obeys
// stop orders, uploads only encrypted report bytes and completes the run.
// The contract is docs/WORKER-API.md.
//
// This file is intentionally standalone: no database, no Next.js imports and no
// customer secrets. The scan itself runs through an adapter:
//   - HMW_SCAN_ADAPTER=swarm (default): the real scan. `scan-adapter.mjs` drives the
//     repo's DSH engine (the swarm with its Overseer via swarm.mjs, the default; or one
//     agent via runner.mjs with HMW_SCAN_ENGINE=agent, for development), meters real
//     tokens and enforces the budget; the report is built by the gated pipeline in
//     `report-pipeline.mjs` and only leaves this worker when that pipeline publishes.
//   - HMW_SCAN_ADAPTER=mock: the old hard-coded scan. It sends no traffic and invents its
//     cost, and exists for local demos and a portal test without the DSH runtime.
// The adapter must honour the same signals:
//   - signal.aborted        stop now and kill the whole process tree (stop order, lost run)
//   - state.wrapUp          the budget is used up: stop exploring and write the report
//   - report(progress)      tell the portal where the run stands (cost, findings, coverage, phase, tokens)
//   - userAgent             the User-Agent every request of the scan must carry
//   - http.fetch(url, init) the logging HTTP helper (request-log.mjs); the real scan writes the
//                           same log from `probe.mjs` through the HMW_REQUEST_LOG file
//
// The worker never names a price. It reports its internal cost; the portal derives
// what the customer pays (see "What the customer pays" in docs/WORKER-API.md).
//
// The worker loads its code once. Between two runs it looks whether the checkout has moved to a
// newer release, and stops for it so its service starts the new code (release.mjs).
import { createCipheriv, createHash, createPublicKey, randomBytes, publicEncrypt, constants } from "node:crypto";
import { promises as fs } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequestLog } from "./request-log.mjs";
import { collectHostMetrics } from "./host-metrics.mjs";
import { runSwarmScan } from "./scan-adapter.mjs";
import { swarmEngineArgs } from "./engine-start.mjs";
import { buildReportHtml as buildRealReportHtml } from "./report-pipeline.mjs";
import { pruneDshSessions, pruneOldScans } from "../scan_retention.mjs";
import { LOAD_CHECK_FLAG, LOAD_CHECK_OK, checkReleaseLoads, createReleaseWatch, selfRestartEnabled, shortCommit } from "./release.mjs";

const WEB = (process.env.HMW_WEB_URL || "http://localhost:3123").replace(/\/+$/, "");
const TOKEN = process.env.HMW_WORKER_TOKEN || "local-worker-token-2026";
const RUNS_DIR = process.env.HMW_RUNS_DIR || path.join(process.cwd(), "worker-runs");
const POLL_MS = Number(process.env.HMW_POLL_MS || 5_000);
const HEARTBEAT_MS = Number(process.env.HMW_HEARTBEAT_MS || 15_000);
const MOCK_SCAN_MS = Number(process.env.HMW_MOCK_SCAN_MS || 15_000);
const VERSION = "worker-service-0.5";

// The repo this worker runs from: the real scan engine, the report pipeline and the prompts
// all live relative to it (the folder is deployed as a checkout, not as two loose files).
const REPO_ROOT = path.resolve(import.meta.dirname, "..");

// Where the scan agents append their request log. It must live inside this repository: the agents
// run in the DSH sandbox, whose writable workspace is the repo, so a log file under HMW_RUNS_DIR
// (/var/lib/hmw/worker-runs) is refused with EACCES and probe.mjs then writes nothing at all.
// That is why every real run so far uploaded a request log with 0 rows.
const REQUEST_LOG_ROOT = path.join(REPO_ROOT, ".scan-logs");
const requestLogFileFor = (runId) => path.join(REQUEST_LOG_ROOT, String(runId), "requests.jsonl");

// Egress logging proxy. probe.mjs only logs the requests an agent chose to make through it;
// nuclei and any raw curl or fetch call went unlogged, so a real run could send traffic and still
// upload an empty request log. Every run now gets its own local mitmproxy: HTTP(S)_PROXY for curl,
// node and go, NODE_USE_ENV_PROXY for fetch, and the nuclei shim on PATH. The addon writes one row
// per request into the same .scan-logs file the portal reads. When the proxy cannot start the run
// falls back to probe.mjs logging and keeps scanning.
const EGRESS_PROXY_ON = String(process.env.HMW_EGRESS_PROXY ?? "1") !== "0";
const MITMDUMP = process.env.HMW_MITMDUMP || path.join(os.homedir(), ".venvs", "mitm", "bin", "mitmdump");
const MITM_ADDON = path.join(REPO_ROOT, "worker", "egress-proxy.py");
const MITM_CA = process.env.HMW_MITM_CA || path.join(os.homedir(), ".mitmproxy", "mitmproxy-ca-cert.pem");
const MITM_CA_BUNDLE = path.join(os.homedir(), ".mitmproxy", "hmw-ca-bundle.pem");
const PROXY_BIN_DIR = path.join(REPO_ROOT, "worker", "bin");
// Never send our own control traffic through the logging proxy: the model endpoint and the portal.
const PROXY_SKIP_HOSTS = ["localhost", "127.0.0.1", "::1", "api.orcarouter.ai", "hackmywebsite.ai"];

/**
 * Which scan runs. `swarm` (the default) is the real DSH scan through the adapter; `mock` is the
 * old hard-coded scan that sends no traffic, kept for local demos and for a portal test without
 * the DSH runtime.
 */
const SCAN_ADAPTER = (process.env.HMW_SCAN_ADAPTER || "swarm").trim().toLowerCase() === "mock" ? "mock" : "swarm";

/**
 * Which engine the adapter drives. `swarm` (the default) starts the swarm with the in-run Overseer
 * through `swarm.mjs`: that is the product, so a worker whose environment says nothing, or says
 * something it does not know, runs the swarm and never falls back to less. `agent` starts one DSH
 * agent through `runner.mjs` (the runner's own coverage goal decides `coverage.complete`): no lanes
 * and no Overseer, for development only, and it has to be asked for by name. Both meter real
 * tokens, enforce the budget and share the runner's bus and scan files.
 */
const SCAN_ENGINE = (process.env.HMW_SCAN_ENGINE || "swarm").trim().toLowerCase() === "agent" ? "agent" : "swarm";

/** The report language when the run did not ask for one (the run carries the customer's locale). */
const REPORT_LANG = (process.env.HMW_REPORT_LANG || "en").trim().toLowerCase().replace(/[^a-z]/g, "").slice(0, 5) || "en";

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
// Start of the run that is active right now (null between runs). The half-hourly prune may only
// remove DSH transcripts older than this run: the runner resumes its own session between phases.
let activeRunStartedAt = null;

function log(message, extra) {
  const suffix = extra ? ` ${JSON.stringify(extra)}` : "";
  console.log(`[worker] ${new Date().toISOString()} ${message}${suffix}`);
}

// The release this worker runs and the watch on a newer one (release.mjs). On under systemd, off
// elsewhere unless HMW_SELF_RESTART says so: only where something starts the worker again.
// HMW_RELEASE_SETTLE_MS is how long a new commit must have stood still before the worker acts:
// five minutes, in which the release finishes on the host and the portal is rebuilt.
const RELEASE_SETTLE_MS = Number(process.env.HMW_RELEASE_SETTLE_MS || 300_000);
const release = createReleaseWatch({
  repoRoot: REPO_ROOT,
  enabled: selfRestartEnabled(),
  loads: () => checkReleaseLoads({ repoRoot: REPO_ROOT }),
  settleMs: Number.isFinite(RELEASE_SETTLE_MS) && RELEASE_SETTLE_MS >= 0 ? RELEASE_SETTLE_MS : 300_000,
  log,
});
// What the portal is told this worker runs: the client version and the commit it started from.
const BUILD = release.started ? `${VERSION}+${shortCommit(release.started)}` : VERSION;
// How long a stopped worker may take to leave by itself before it is made to.
const EXIT_GRACE_MS = 5_000;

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

function buildMockReportHtml(run, findings) {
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

/** The report language: the run's own locale, sanitized like the report pipeline does. */
function reportLangFor(run) {
  const lang = String(run?.language || REPORT_LANG).toLowerCase().replace(/[^a-z]/g, "").slice(0, 5);
  return lang || REPORT_LANG;
}

/**
 * What the engine needs in the environment before it is imported: the DSH home (dsh-runtime falls
 * back to a folder that need not exist) and the pricing file the runner reads while it loads.
 * Values already set by the operator win.
 */
function prepareEngineEnv() {
  process.env.DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  process.env.DSH_PRICING_FILE = process.env.DSH_PRICING_FILE || path.join(REPO_ROOT, "pricing.deepseek.json");
}

/**
 * Everything the real scan and the report pipeline need in the environment for one run: what the
 * engine needs (above), and the request-log file `probe.mjs` appends to.
 */
function prepareScanEnv(run) {
  prepareEngineEnv();
  // The egress proxy writes the request log; only the fallback path turns probe.mjs logging on.
  delete process.env.HMW_REQUEST_LOG;
  process.env.HMW_RUN_ID = run.id;
  process.env.HMW_SCANNER_USER_AGENT = SCANNER_USER_AGENT;
}

/** A free localhost port for this run's proxy. */
function freeProxyPort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.on("error", () => resolve(0));
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Resolve once something accepts connections on the port, or after the timeout. */
function waitForPort(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const attempt = () => {
      const socket = net.connect({ host: "127.0.0.1", port });
      socket.once("connect", () => { socket.destroy(); resolve(true); });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() > deadline) resolve(false);
        else setTimeout(attempt, 100);
      });
    };
    attempt();
  });
}

/** The system roots plus our mitm CA, so proxied and direct TLS both verify. */
async function ensureCaBundle() {
  try {
    const roots = await fs.readFile("/etc/ssl/certs/ca-certificates.crt", "utf8");
    const mitm = await fs.readFile(MITM_CA, "utf8");
    await fs.writeFile(MITM_CA_BUNDLE, `${roots}\n${mitm}`);
    return true;
  } catch {
    return false;
  }
}

/** Start this run's logging proxy. Returns null when it cannot start, so the run keeps scanning. */
async function startEgressProxy({ runId, logFile }) {
  if (!EGRESS_PROXY_ON) return null;
  try {
    await fs.access(MITMDUMP);
    await fs.access(MITM_ADDON);
  } catch {
    log("egress proxy: mitmdump or the addon is missing", { run: runId, mitmdump: MITMDUMP });
    return null;
  }
  if (!(await ensureCaBundle())) {
    log("egress proxy: no CA bundle", { run: runId });
    return null;
  }
  const port = await freeProxyPort();
  if (!port) {
    log("egress proxy: no free port", { run: runId });
    return null;
  }
  const skip = [...PROXY_SKIP_HOSTS, new URL(WEB).host].filter(Boolean).join(",");
  let child;
  try {
    child = spawn(MITMDUMP, ["--quiet", "-p", String(port), "-s", MITM_ADDON], {
      env: { ...process.env, HMW_PROXY_LOG: logFile, HMW_RUN_ID: runId, HMW_PROXY_SKIP_HOSTS: skip },
      stdio: "ignore",
    });
  } catch (error) {
    log("egress proxy: spawn failed", { run: runId, error: error instanceof Error ? error.message : String(error) });
    return null;
  }
  let exited = false;
  child.on("exit", (code, signal) => {
    exited = true;
    log("egress proxy exited", { run: runId, code, signal });
  });
  if (!(await waitForPort(port, 8_000))) {
    log("egress proxy: did not start listening", { run: runId, port });
    try { child.kill("SIGKILL"); } catch {}
    return null;
  }
  if (exited) return null;
  return { child, port, stopped: false };
}

/** Point every child process of this run at the logging proxy and at its CA. */
function applyEgressProxyEnv(proxy) {
  const url = `http://127.0.0.1:${proxy.port}`;
  const skip = [...PROXY_SKIP_HOSTS, new URL(WEB).host].filter(Boolean).join(",");
  process.env.HMW_EGRESS_PROXY = url;
  process.env.HTTP_PROXY = url;
  process.env.HTTPS_PROXY = url;
  process.env.http_proxy = url;
  process.env.https_proxy = url;
  process.env.NO_PROXY = skip;
  process.env.no_proxy = skip;
  // node's fetch ignores HTTP_PROXY unless this is set (node >= 24)
  process.env.NODE_USE_ENV_PROXY = "1";
  process.env.NODE_EXTRA_CA_CERTS = MITM_CA;
  process.env.SSL_CERT_FILE = MITM_CA_BUNDLE;
  process.env.CURL_CA_BUNDLE = MITM_CA_BUNDLE;
  process.env.REQUESTS_CA_BUNDLE = MITM_CA_BUNDLE;
  process.env.GIT_SSL_CAINFO = MITM_CA_BUNDLE;
  process.env.PATH = `${PROXY_BIN_DIR}${path.delimiter}${process.env.PATH || ""}`;
}

/** Stop this run's proxy; the log file stays for the upload. */
async function stopEgressProxy(proxy) {
  if (!proxy || !proxy.child || proxy.stopped) return;
  proxy.stopped = true;
  const child = proxy.child;
  try { child.kill("SIGTERM"); } catch {}
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      resolve();
    }, 3_000);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
  });
}

/**
 * The engine the adapter drives. Only the runner is imported for its bus and its readers; unless
 * `HMW_SCAN_ENGINE=agent` asks for the single agent, the start/stop calls go to the swarm (its
 * roster depends on the run's mode: six read-only lanes for a Quick scan, eight for a Pentest),
 * which writes the same scan files and emits on the same bus.
 */
async function loadScanEngine() {
  const runner = await import("../runner.mjs");
  if (SCAN_ENGINE !== "swarm") return runner;
  const swarm = await import("../swarm.mjs");
  return {
    ...runner,
    startScan: (args) => {
      // startSwarm runs the whole engagement; the adapter follows the same bus and files.
      // swarmEngineArgs() forwards the run's mode ('recon' | 'pentest') and never the old
      // hard-coded 'swarm', which made the swarm pick the Pentest roster for every Quick scan.
      swarm
        .startSwarm(swarmEngineArgs(args))
        .catch((error) => log("swarm start failed", { run: args.id, error: error instanceof Error ? error.message : String(error) }));
    },
    stopScan: (id) => swarm.stopSwarm(id) || runner.stopScan(id),
  };
}

async function processRun(claim) {
  const run = claim.run;
  const runDir = path.join(RUNS_DIR, run.id);
  const runStartedAt = Date.now();
  activeRunStartedAt = runStartedAt;
  await fs.mkdir(runDir, { recursive: true });
  log("claimed", { run: run.id, host: run.host, tier: run.tier, attempt: run.attempt, egress: claim.egress?.ip ?? null });

  // The DSH transcripts of earlier runs (agent prompts and tool output) are not kept: anything a
  // crash or a killed run left in DSH_HOME goes before this run starts. This run's own sessions
  // stay until its finally block, because the runner resumes them between phases.
  try {
    const leftovers = pruneDshSessions({ before: runStartedAt });
    if (leftovers.sessions || leftovers.cacheRows || leftovers.attachments) log("leftover DSH transcripts pruned", leftovers);
  } catch {}

  const abort = new AbortController();
  // stop: the order from the portal, if any. gone: the portal no longer lets us touch the run.
  const state = { stop: null, gone: false, wrapUp: false, internalCostCents: 0 };
  // This run's logging proxy, when it started: stopped in the finally block.
  let egressProxy = null;
  let seq = claim.nextEventSeq || 1;
  // Every request to the target goes through this helper: one JSONL row per request in the run directory.
  const requests = createRequestLog({ runId: run.id, userAgent: SCANNER_USER_AGENT, file: requestLogFileFor(run.id) });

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
    // Keep looking at the checkout during the run, so the worker can act the moment the run ends.
    release.observe();
    const egressIp = await observeEgress();
    try {
      const answer = await post(`/api/worker/runs/${run.id}/heartbeat`, { version: BUILD, ...(egressIp ? { egressIp } : {}), host: collectHostMetrics() });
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
  // The real scan's own directory (repo scans/<run.id>): removed after the report is sealed.
  let scanDir = null;
  // A report the gate blocks keeps its artifacts: staff can rebuild the report without scanning again.
  let keepScanDir = false;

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
    let result = { findings: [], coverage: {}, internalCostCents: 0 };
    if (!state.stop) {
      if (SCAN_ADAPTER === "mock") {
        result = await runScan({ run, claim, signal: abort.signal, state, note, report, userAgent: SCANNER_USER_AGENT, http: requests });
      } else {
        await fs.mkdir(path.dirname(requestLogFileFor(run.id)), { recursive: true }).catch(() => undefined);
        prepareScanEnv(run);
        egressProxy = await startEgressProxy({ runId: run.id, logFile: requestLogFileFor(run.id) });
        if (egressProxy) {
          applyEgressProxyEnv(egressProxy);
          log("egress proxy", { run: run.id, port: egressProxy.port });
        } else {
          // No proxy: fall back to the rows probe.mjs writes for the calls the agents make through it.
          process.env.HMW_REQUEST_LOG = requestLogFileFor(run.id);
          log("egress proxy: unavailable, using probe.mjs logging", { run: run.id });
        }
        log("scan adapter", { run: run.id, adapter: SCAN_ADAPTER, engine: SCAN_ENGINE, lang: reportLangFor(run), mode: run.mode, premium: run.premium });
        if (run.premium) log("premium run", { run: run.id, requestedModel: run.requestedModel ?? null });
        result = await runSwarmScan({ run, signal: abort.signal, state, note, report, log, loadRunner: loadScanEngine });
        scanDir = result.scanDir || null;
        // An adapter error means no scan ran at all: fail the run rather than deliver an empty report.
        if (result.status === "ERROR" && !state.stop) throw new Error(result.error || "the scan adapter failed");
      }
    }
    state.internalCostCents = Math.max(state.internalCostCents, result.internalCostCents || 0);
    if (state.gone) return;

    if (state.stop) {
      // Confirm the stop. The portal decides what it means: cancelled, paused or retried. The
      // tokens go with it: a stopped run is still priced from what it used.
      await uploadRequestLog();
      const answer = await complete({
        status: "CANCELLED",
        internalCostCents: state.internalCostCents,
        tokens: result.tokens,
        model: result.model,
        provider: result.provider,
        coverage: result.coverage,
      });
      log("stopped", { run: run.id, kind: state.stop.kind, status: answer?.status });
      return;
    }

    // Seal to the key from the claim. If the customer replaced the key meanwhile, the
    // portal answers 409 stale_key with the new one: seal again and upload once more.
    let html;
    if (SCAN_ADAPTER === "mock") {
      html = buildMockReportHtml(run, result.findings);
    } else {
      // The real report is built by the gated pipeline (evidence, claims, copy audit, kit).
      // It fails closed: a blocked gate means no report leaves this worker and staff decide.
      const built = await buildRealReportHtml({ scanDir, lang: reportLangFor(run), signal: abort.signal, log });
      if (!built.published) {
        keepScanDir = Boolean(scanDir);
        await uploadRequestLog();
        const answer = await complete({
          status: "INCONCLUSIVE",
          internalCostCents: state.internalCostCents,
          coverage: result.coverage,
          findings: result.findings,
          error: `report gate: ${built.reasons.join(" | ")}${scanDir ? ` (scan kept at ${scanDir})` : ""}`.slice(0, 4_000),
        });
        log("report blocked for review", { run: run.id, status: answer?.status, reasons: built.reasons.slice(0, 3), scanDir });
        return;
      }
      html = built.html;
    }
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
    // them, to decide whether the result is clean. A real scan also reports its AI usage, so
    // the portal can price and show the run.
    const ai = result.tokens
      ? { tokens: result.tokens, model: result.model, provider: result.provider }
      : {};
    const done = await complete({
      status: result.coverage.complete ? "COMPLETE" : "PARTIAL",
      internalCostCents: state.internalCostCents,
      coverage: result.coverage,
      findings: result.findings,
      ...ai,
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
    // The request log is uploaded before this runs; only then does the proxy go away.
    await stopEgressProxy(egressProxy);
    // The real scan's artifacts (evidence, dossier, verification, the context from a previous
    // report that the customer added) are not kept on the worker: they go to the customer sealed,
    // or they stay for staff review through the portal. No context of a run is kept for a next one:
    // the customer can take it out of their own report on the next new-test form.
    if (scanDir && !keepScanDir) await fs.rm(scanDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(path.dirname(requestLogFileFor(run.id)), { recursive: true, force: true }).catch(() => undefined);
    await fs.rm(runDir, { recursive: true, force: true }).catch(() => undefined);
    // The agents' DSH transcripts (prompts, model answers, tool output) go with the run. The runner
    // has finished its continuation and debrief passes, so no session is resumed after this point.
    // We keep nothing of a run: what the target answered is not left on the worker.
    try {
      const transcripts = pruneDshSessions({ before: Date.now() });
      if (transcripts.sessions || transcripts.cacheRows || transcripts.attachments) log("DSH transcripts pruned", transcripts);
    } catch {}
    activeRunStartedAt = null;
  }
}

async function loop() {
  log("started", { web: WEB, runs: RUNS_DIR, version: BUILD, selfRestart: release.active, scannerUserAgent: SCANNER_USER_AGENT });
  // A scan directory kept for staff review goes 90 days after the run (scan_retention.mjs): remove
  // what passed it, and again every half hour so an idle worker still erases it on time.
  const prune = () => {
    try {
      const scansRemoved = pruneOldScans();
      if (scansRemoved) log("old scans pruned", { scansRemoved });
    } catch {}
    try {
      // DSH transcripts are removed at the end of every run (and at startup); this pass takes what
      // an interrupted run or a kill left. During a run only transcripts older than that run go,
      // because the runner resumes its own session between phases.
      const transcripts = pruneDshSessions({ before: activeRunStartedAt ?? Date.now() });
      if (transcripts.sessions || transcripts.cacheRows || transcripts.attachments) log("old DSH transcripts pruned", transcripts);
    } catch {}
  };
  prune();
  setInterval(prune, 30 * 60 * 1000).unref?.();
  let lastReason = null;
  while (!stopping) {
    // Between two runs, never during one: a newer release on disk means this process holds old code.
    const next = await release.due();
    if (next) {
      log("new release on disk, stopping so the service starts it", { running: shortCommit(next.from), release: shortCommit(next.to) });
      break;
    }
    let claim = null;
    try {
      claim = await post("/api/worker/claim", { version: BUILD, scannerUserAgent: SCANNER_USER_AGENT, host: collectHostMetrics() });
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

// `node worker/worker.mjs --load-check`: load everything a run would load, say so and leave. A
// running worker starts the file on disk this way before it stops for a new release (release.mjs),
// so this must stay free of any call to the portal. The environment is prepared as the worker
// prepares it for the engine: the runner reads its pricing file while it loads, and a check that
// fails where the worker would not keeps the pool on old code for no reason.
if (process.argv.includes(LOAD_CHECK_FLAG)) {
  prepareEngineEnv();
  await loadScanEngine();
  await new Promise((resolve) => process.stdout.write(`${LOAD_CHECK_OK}\n`, resolve));
  process.exit(0);
}

process.on("SIGINT", () => { stopping = true; });
process.on("SIGTERM", () => { stopping = true; });

// A worker holds one release. The engine is loaded here, with the rest of the code, and not at
// the first run: by then the checkout may stand on another commit, and on one that does not load.
// A worker that is running then keeps a whole, working engine whatever is released after it.
if (SCAN_ADAPTER !== "mock") {
  prepareEngineEnv();
  try {
    await loadScanEngine();
    log("scan engine loaded", { engine: SCAN_ENGINE });
    // The single agent is not the product: say so where an operator who set it by mistake reads it.
    if (SCAN_ENGINE === "agent") log("HMW_SCAN_ENGINE=agent: runs go to ONE agent, without the lanes and without the Overseer. Development only.");
  } catch (error) {
    // Nothing is lost by going on: the run that needs the engine tries again and fails as it did before.
    log("scan engine does not load, a run will fail on it", { engine: SCAN_ENGINE, error: error instanceof Error ? error.message : String(error) });
  }
}

await loop();
// Whatever a finished scan left open (a timer of the engine, an idle connection) must not keep a
// stopped worker alive: it would claim nothing, and its service would never start it again.
setTimeout(() => process.exit(0), EXIT_GRACE_MS).unref();
