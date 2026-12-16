// worker/scan-adapter.mjs — the real scan adapter for the production worker.
//
// Contract
// --------
//   await runSwarmScan({ run, signal, state, note, report, log, env })
//
//   run      the claimed run: { id, host, url, tier, mode, aggressive, premium,
//            requestedModel, priorContext, customerBudgetCents, internalCapCents, ... }
//            `premium` and `requestedModel` choose the model of THIS run: a normal run goes to
//            Orca Flash, a premium/Ultra run to Orca Ultra (see chooseRunModel() below).
//   signal   the worker's AbortSignal. A stop order or a lost run aborts it: the scan is
//            stopped (the whole process tree) and nothing more is reported for it.
//   state    the worker's mutable state object. `state.wrapUp` is set when the portal says
//            the budget is used up: stop exploring and write the report from what is there.
//   note     the worker's events call, called with the portal's thought shape
//            { agent, text, important, tag }.
//   report   the worker's progress call, called with
//            { internalCostCents, findings, coverage, phase, tokens, model, provider }.
//   log      the worker's log(message, extra).
//   env      env overrides for the scan child: DSH_HOME, DSH_PRICING_FILE, the keys, and the
//            request-log variables HMW_REQUEST_LOG / HMW_RUN_ID / HMW_SCANNER_USER_AGENT that
//            probe.mjs inherits through the runner. The real runner is imported lazily
//            inside this function *after* `env` is applied to process.env, because
//            runner.mjs reads DSH_PRICING_FILE when it is imported and spawns DSH with
//            process.env (tests inject `loadRunner` instead). DSH_PRICING_FILE and DSH_HOME
//            may be absolute or relative to the repository root; the first load wins for
//            the life of the worker process.
//   orcaApiKey
//            test injection point only: a function returning the ORCAROUTER_API_KEY value.
//            Default: orcaApiKey() from dsh-runtime.mjs, which reads the environment and
//            ~/.dsh/.credentials.yaml. Tests that do not want a real key pass () => ''.
//
// Returns (never throws; on any error status is 'ERROR' and error says what happened):
//
//   {
//     findings,            // approved findings in the portal's short form:
//                          // { title, severity, status, endpoint }
//     coverage,            // { routesProbed, routes, injectionTests, nucleiRun, complete }
//     internalCostCents,   // real metered cost in EUR cents: round(spentUsd * fx * 100)
//     tokens,              // { input, output, cacheRead } of the whole scan
//     model, provider,     // the model chosen for THIS run and reported to the portal: Orca
//                          // Flash for a normal run, Orca Ultra for a premium run, or the
//                          // HMW_SCAN_MODEL / HMW_SCAN_PROVIDER fallback when no OrcaRouter
//                          // key is configured (deepseek-flash / deepseek by default)
//     scanDir,             // <repo>/scans/<run.id>: the runner's scan.json / findings.json
//     status,              // the runner's final status: COMPLETE, GOAL_NOT_MET,
//                          // BUDGET_EXHAUSTED, ERROR (or CANCELLED before a scan started)
//     error,               // the runner's error message, or null
//   }
//
// The runner owns scanning. This module only starts it, follows its bus, stops it and reads
// its files. It never scans by itself and never talks to the portal.
//
// Mock vs swarm
// -------------
// The worker's mock (worker.mjs runScan()) returns four hard-coded findings, invents a cost of
// 75% of the internal cap and sends no traffic. This adapter runs the real DSH scan through
// runner.startScan(): the runner meters the agent's real token usage, enforces the budget
// (the run's EUR internal cap divided by the FX rate) and records the findings and coverage
// the scan reported. Coverage is only `complete` when the runner's own goal check says the
// goal was met: a BUDGET_EXHAUSTED, ERROR or GOAL_NOT_MET run is never complete.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { orcaApiKey as defaultOrcaApiKey } from '../dsh-runtime.mjs';
import { previewContext } from '../handoff.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SCANS_DIR = path.join(REPO_ROOT, 'scans');

// The portal's cap is in EUR cents, the runner's budget in USD, the AI rate is EUR per USD.
const DEFAULT_USD_EUR_RATE = 0.92;
const DEFAULT_MODEL = 'deepseek-flash';
const DEFAULT_PROVIDER = 'deepseek';

// The production models of a scan run. The adapter switches DSH's agent-default-model per run
// with a --patch layer and switches the runner's cost meter with the matching pricing file.
// HMW_SCAN_MODEL / HMW_SCAN_PROVIDER are only the fallback when no OrcaRouter key is configured.
const FLASH_MODEL = 'orca/orcacyber-flash-1.0';
const ULTRA_MODEL = 'orca/orcacyber-ultra-1.0';
const ORCA_PROVIDER = 'orca';
const FLASH_PATCH = path.join(REPO_ROOT, 'worker', 'model-orca-flash.patch.yml');
const ULTRA_PATCH = path.join(REPO_ROOT, 'worker', 'model-orca-ultra.patch.yml');
const FLASH_PRICING = path.join(REPO_ROOT, 'pricing.orca-flash.json');
const ULTRA_PRICING = path.join(REPO_ROOT, 'pricing.orca-ultra.json');

// How soon a stop order (signal abort) or the portal's budget news (state.wrapUp) reaches
// stopScan. The runner kills the whole process tree itself.
const STOP_POLL_MS = 100;
// Fallback for a scan whose 'done' bus event got lost: read scan.json and finish on a
// terminal status. The normal path is the bus event.
const STATUS_POLL_MS = 5_000;
// A scan that never finishes must not hold a worker slot forever. Four hours is beyond the
// runner's own phase and stall limits; env.HMW_SCAN_MAX_MS overrides it.
const DEFAULT_MAX_WAIT_MS = 6 * 60 * 60 * 1000;
// How long a timed-out scan gets to close after stopScan before the adapter gives up on it.
const STOP_GRACE_MS = 10_000;

// The runner's own terminal statuses. BUDGET_EXHAUSTED is not terminal: the runner runs the
// post-budget debrief pass first and then emits 'done'.
const TERMINAL_STATUSES = new Set(['COMPLETE', 'ERROR', 'GOAL_NOT_MET']);

// Severities the portal knows (apps/web/src/lib/pricing.ts). A finding with an unknown or
// missing severity counts as medium there, so it is reported as medium, never as info.
const KNOWN_SEVERITIES = new Set(['critical', 'high', 'medium', 'moderate', 'low', 'info', 'informational', 'none']);

function noop() {}

function messageOf(error) {
  if (error instanceof Error) return error.message || String(error);
  return String(error ?? 'unknown error');
}

function envText(env, key, fallback) {
  const value = env && env[key] !== undefined && env[key] !== null ? String(env[key]).trim() : '';
  return value || fallback;
}

/**
 * Is an OrcaRouter key configured? Asked through dsh-runtime's orcaApiKey() (environment, then
 * ~/.dsh/.credentials.yaml) so the adapter never reads a credential file itself. `resolver` is
 * the test injection point; a throwing resolver counts as "no key".
 */
function hasOrcaKey(resolver) {
  const read = typeof resolver === 'function' ? resolver : defaultOrcaApiKey;
  try {
    return Boolean(String(read() || '').trim());
  } catch {
    return false;
  }
}

/**
 * Choose the model of THIS run from the claim the portal handed over. One run = one model.
 *
 *   requestedModel contains "ultra", or premium === true without a model -> Orca Ultra
 *   else an OrcaRouter key is configured                             -> Orca Flash
 *   else (no Orca key)                        -> the HMW_SCAN_MODEL / HMW_SCAN_PROVIDER fallback
 *
 * The chosen patch layer sets DSH's agent-default-model; the pricing file matches the model, so
 * the cost meter is right for this run alone. Returns the model/provider to report, the absolute
 * patch path (null for the fallback), the absolute pricing path (null restores the default), and
 * an optional warning to log. Fails open: every problem is a warning, never a throw.
 */
function chooseRunModel(run, env, resolver) {
  const requested = String(run?.requestedModel || '').trim();
  const fallbackModel = envText(env, 'HMW_SCAN_MODEL', DEFAULT_MODEL);
  const fallbackProvider = envText(env, 'HMW_SCAN_PROVIDER', DEFAULT_PROVIDER);
  const hasKey = hasOrcaKey(resolver);
  // The portal only sets requestedModel for Elite runs (today the one premium id is Ultra), but
  // the claim is the authority: any id that says ultra is an Ultra run, and premium without a
  // model is Elite too.
  const wantsUltra = /ultra/i.test(requested) || (run?.premium === true && !requested);

  if (wantsUltra) {
    return {
      model: requested || ULTRA_MODEL,
      provider: ORCA_PROVIDER,
      patch: ULTRA_PATCH,
      pricing: ULTRA_PRICING,
      warning: hasKey
        ? null
        : 'the OrcaRouter key is not configured; the Elite/Ultra scan cannot start until it is',
    };
  }
  if (hasKey) {
    // An orca/* id the worker has no dedicated overlay for keeps its declared model in the
    // report and runs on the Flash overlay + Flash prices (the safe OrcaRouter default).
    const orcaRequested = /^orca\//i.test(requested) ? requested : '';
    return {
      model: orcaRequested || FLASH_MODEL,
      provider: ORCA_PROVIDER,
      patch: FLASH_PATCH,
      pricing: FLASH_PRICING,
      warning: null,
    };
  }
  return {
    model: fallbackModel,
    provider: fallbackProvider,
    patch: null,
    pricing: null,
    warning: `the OrcaRouter key is not configured; falling back to the default model ${fallbackModel} (${fallbackProvider})`,
  };
}

/**
 * Apply the run's model choice to the process that is about to scan:
 *   - process.env.DSH_EXTRA_PATCHES: the absolute --patch path (dsh-runtime.dshLaunch() reads it
 *     when it builds the command line, per spawn), empty on the fallback so a previous Elite run
 *     cannot leak its overlay into this one;
 *   - runner.setPricingFile(): the matching price table, so the cost meter is per run.
 * Runs BEFORE startScan; the runner is already imported by then, so setPricingFile() switches the
 * live module value (runner.mjs still reads the default file at import, then this run switches it).
 * Fails open: a missing patch file or a bad pricing file is logged, not thrown.
 */
function applyRunModel(choice, runner, runId, log) {
  process.env.DSH_EXTRA_PATCHES = choice.patch || '';
  if (choice.patch) {
    let present = true;
    try {
      present = fs.statSync(choice.patch).isFile();
    } catch {
      present = false;
    }
    if (present) log(`scan adapter: DSH_EXTRA_PATCHES=${choice.patch}`, { run: runId, model: choice.model });
    else log(`scan adapter: the patch file for ${choice.model} is missing: ${choice.patch}`, { run: runId, model: choice.model });
  } else {
    log('scan adapter: no DSH patch layer; the scan uses the profile default', { run: runId, model: choice.model });
  }
  if (typeof runner?.setPricingFile === 'function') {
    try {
      const pricing = choice.pricing ? runner.setPricingFile(choice.pricing) : runner.setPricingFile();
      log('scan adapter: cost meter pricing file set', {
        run: runId,
        pricing: choice.pricing || '(default)',
        pricingModel: pricing && typeof pricing.model === 'string' ? pricing.model : null,
      });
    } catch (error) {
      log(`scan adapter: switching the cost meter pricing file failed: ${messageOf(error)}`, {
        run: runId,
        pricing: choice.pricing || '(default)',
      });
    }
  }
}

function positive(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function countOf(value, fallback = 0) {
  if (Array.isArray(value)) return value.length;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function integer(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

/** EUR cents from the runner's USD spend: internalCostCents = round(spentUsd * fx * 100). */
function centsFromUsd(spentUsd, fx) {
  const usd = Number(spentUsd);
  return Number.isFinite(usd) && usd > 0 ? Math.round(usd * fx * 100) : 0;
}

function tokensOf(source) {
  const tokens = source && typeof source === 'object' && source.tokens && typeof source.tokens === 'object' ? source.tokens : {};
  return {
    input: integer(tokens.input ?? tokens.inputTokens),
    output: integer(tokens.output ?? tokens.outputTokens),
    cacheRead: integer(tokens.cacheRead ?? tokens.cacheReadTokens),
  };
}

function scanDirFor(id) {
  return path.join(SCANS_DIR, String(id || 'unknown'));
}

function emptyCoverage(complete = false) {
  return { routesProbed: 0, routes: 0, injectionTests: 0, nucleiRun: false, complete: complete === true };
}

function severityOf(value) {
  const severity = String(value ?? '').trim().toLowerCase();
  return KNOWN_SEVERITIES.has(severity) ? severity : 'medium';
}

/** The portal's status vocabulary; a status it does not know counts as confirmed. */
function statusOf(value) {
  const status = String(value ?? '').trim().toLowerCase();
  return status || 'confirmed';
}

/** One finding in the portal's short form. Evidence stays in the sealed report. */
function shortFindings(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((finding) => finding && typeof finding === 'object')
    .map((finding) => ({
      title: String(finding.title || ''),
      severity: severityOf(finding.severity),
      status: statusOf(finding.status),
      endpoint: String(finding.endpoint || ''),
    }));
}

/**
 * Coverage in the portal's shape, from the runner's own numbers:
 *   - findings.json `coverage` is the agent's report: routesProbed, routes[], injectionTests,
 *     nucleiRun (written by the runner at the end of every phase);
 *   - scan.json `goalProgress` is the runner's goal check: routes, injections, methods.
 * Both are merged; `complete` is set only by the final result, never for a progress report.
 */
function coverageOf(goalProgress, rawCoverage) {
  const goal = goalProgress && typeof goalProgress === 'object' ? goalProgress : {};
  const raw = rawCoverage && typeof rawCoverage === 'object' ? rawCoverage : {};
  const routes = countOf(raw.routes, countOf(goal.routes, 0));
  return {
    routesProbed: countOf(raw.routesProbed, routes),
    routes,
    injectionTests: countOf(raw.injectionTests, countOf(goal.injections, 0)),
    nucleiRun: raw.nucleiRun === true,
    complete: false,
  };
}

/** The run's internal cap in EUR cents. The portal's cap is `internalCapCents`; the docs also
 *  define it as the package price / 12.5, used only when the claim omits it. */
function claimCapCents(run) {
  const direct = Number(run?.internalCapCents);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const price = Number(run?.customerBudgetCents);
  if (Number.isFinite(price) && price > 0) return price / 12.5;
  return 0;
}

function targetUrl(run) {
  const url = typeof run?.url === 'string' ? run.url.trim() : '';
  if (url) return url;
  const host = typeof run?.host === 'string' ? run.host.trim() : '';
  return host ? `https://${host}/` : '';
}

function baseResult({ scanDir, model, provider, status = 'ERROR', error = null }) {
  return {
    findings: [],
    coverage: emptyCoverage(false),
    internalCostCents: 0,
    tokens: { input: 0, output: 0, cacheRead: 0 },
    model,
    provider,
    scanDir,
    status,
    error,
  };
}

/**
 * Apply the worker's env overrides to process.env so the runner (imported next) and the DSH
 * child it spawns (which inherits process.env) see them. `%VAR%` is expanded for the two
 * paths the runner consumes; a relative path resolves against the repository root, because a
 * worker started from another directory must still find its own pricing file.
 */
function applyChildEnv(env) {
  for (const [key, raw] of Object.entries(env || {})) {
    if (raw === undefined || raw === null) continue;
    let value = String(raw);
    if (key === 'DSH_HOME' || key === 'DSH_PRICING_FILE') {
      value = value.replace(/%([^%]+)%/g, (match, name) => process.env[name] ?? match);
      if (!path.isAbsolute(value)) value = path.resolve(REPO_ROOT, value);
    }
    process.env[key] = value;
  }
  // dsh-runtime falls back to <parent-of-repo>/.dsh-home when DSH_HOME is unset, which does
  // not exist. Point it at the real profile so the DeepSeek key is found. The worker should
  // still set DSH_HOME explicitly (see docs/WORKER-API.md and this module's contract).
  if (!process.env.DSH_HOME) process.env.DSH_HOME = path.join(os.homedir(), '.dsh');
}

async function defaultLoadRunner(env) {
  applyChildEnv(env);
  return import('../runner.mjs');
}

/**
 * Run one real scan for a claimed run and translate the runner's work into the worker's
 * progress/notes, then into the result the worker completes the run with.
 *
 * `loadRunner` is an injection point for the test suite: a function (sync or async) that
 * returns the runner-like object { startScan, stopScan, readScan, readFindings, bus, setPricingFile }.
 * The default loads ../runner.mjs after applying `env`. Tests pass a fake and never start DSH.
 * `orcaApiKey` is the matching injection point for the OrcaRouter key (see the contract above).
 */
export async function runSwarmScan(options = {}) {
  const input = options && typeof options === 'object' ? options : {};
  const env = input.env && typeof input.env === 'object' ? input.env : {};
  // The model is chosen per claimed run, before anything is started, and reported back: the
  // portal turns result.model / result.provider into what the customer sees and pays for.
  const choice = chooseRunModel(input.run, env, input.orcaApiKey);
  const { model, provider } = choice;
  const scanDir = scanDirFor(input.run?.id);
  try {
    return await runSwarmScanOnce({ ...input, env, model, provider, modelChoice: choice, scanDir });
  } catch (error) {
    const message = `scan adapter: ${messageOf(error)}`;
    try { input.log?.(message, { run: input.run?.id ?? null }); } catch {}
    return baseResult({ scanDir, model, provider, status: 'ERROR', error: message });
  }
}

async function runSwarmScanOnce({
  run, signal, state = {}, note: noteFn, report: reportFn, log: logFn,
  env, model, provider, modelChoice, scanDir, loadRunner,
}) {
  const note = typeof noteFn === 'function' ? noteFn : noop;
  const report = typeof reportFn === 'function' ? reportFn : noop;
  const log = typeof logFn === 'function' ? logFn : noop;
  const safeLog = (message, extra) => { try { log(message, extra); } catch {} };

  const runId = run?.id ? String(run.id) : '';
  const base = baseResult({ scanDir, model, provider });

  if (!runId) {
    safeLog('scan adapter: the claimed run has no id');
    return { ...base, error: 'scan adapter: the claimed run has no id' };
  }
  // Never start traffic for a run that is already stopped.
  if (signal?.aborted) return { ...base, status: 'CANCELLED' };
  if (state?.wrapUp) return { ...base, status: 'CANCELLED' };

  // Budget conversion: the portal's cap is EUR cents, the runner speaks USD and enforces its
  // own budget. budgetUsd = cap(EUR) / 100 / fx(EUR per USD), so spending the whole USD budget
  // costs exactly the claim's internal cap in EUR and never more.
  const fx = positive(env?.AI_USD_EUR_RATE, DEFAULT_USD_EUR_RATE);
  const capCents = claimCapCents(run);
  if (!(capCents > 0)) {
    safeLog('scan adapter: the run has no internal cap', { run: runId });
    return { ...base, error: 'scan adapter: the run has no internal cap to budget the scan' };
  }
  const budgetUsd = capCents / 100 / fx;

  const url = targetUrl(run);
  if (!url) {
    safeLog('scan adapter: the run has no target URL', { run: runId });
    return { ...base, error: 'scan adapter: the run has no target URL' };
  }
  const mode = String(run?.mode || '').toUpperCase() === 'PENTEST' ? 'pentest' : 'recon';
  const aggressive = Boolean(run?.aggressive);

  let runner;
  try {
    runner = typeof loadRunner === 'function' ? await loadRunner() : await defaultLoadRunner(env);
  } catch (error) {
    const message = `scan adapter: loading the runner failed: ${messageOf(error)}`;
    safeLog(message, { run: runId });
    return { ...base, error: message };
  }
  if (!runner || typeof runner.startScan !== 'function' || typeof runner.stopScan !== 'function') {
    const message = 'scan adapter: the runner does not expose startScan/stopScan';
    safeLog(message, { run: runId });
    return { ...base, error: message };
  }
  const bus = runner.bus;

  // Switch DSH's model (--patch overlay) and the cost meter (pricing file) to THIS run's model
  // before startScan: dshLaunch() reads DSH_EXTRA_PATCHES when it builds the command line, and
  // the runner's import-time pricing default is replaced by setPricingFile(). Fails open: a
  // missing patch or a bad pricing file is logged and the scan still runs on the default.
  if (modelChoice?.warning) safeLog(`scan adapter: ${modelChoice.warning}`, { run: runId, model, provider });
  if (modelChoice) applyRunModel(modelChoice, runner, runId, safeLog);

  let scanState = null;
  let lastFindings = [];
  let lastRawCoverage = null;
  let stopped = false;
  let closed = false;
  let reporting = true;
  let phase = 'scanning';
  // Lanes of a swarm run talk in the portal: one note when a lane starts, one when it reports.
  const startedLanes = new Set();
  const finishedLanes = new Set();
  let stopWatcher = null;
  let statusWatcher = null;
  let chain = Promise.resolve();
  let resolveDone = null;
  const done = new Promise((resolve) => { resolveDone = resolve; });

  const alive = () => reporting && !stopped;
  const finish = () => { if (!closed) { closed = true; resolveDone(); } };

  /** Progress and notes are queued so they arrive in the order the events happened and a slow
   *  portal call cannot reorder the cost meter. Tasks re-check the stop flags when they run. */
  function enqueue(label, task) {
    chain = chain
      .then(() => task())
      .catch((error) => safeLog(`scan adapter: ${label} failed`, { run: runId, error: messageOf(error) }));
  }

  function rememberState(next) {
    if (next && typeof next === 'object') scanState = { ...(scanState || {}), ...next };
  }

  function readScanFile() {
    try { return typeof runner.readScan === 'function' ? runner.readScan(runId) : null; } catch (error) {
      safeLog('scan adapter: readScan failed', { run: runId, error: messageOf(error) });
      return null;
    }
  }

  /** Refresh the live findings/coverage from the runner's own files. */
  function readFindingsFile() {
    try {
      const out = typeof runner.readFindings === 'function' ? runner.readFindings(runId) : null;
      if (out && typeof out === 'object') {
        if (Array.isArray(out.findings)) lastFindings = shortFindings(out.findings);
        if (out.coverage && typeof out.coverage === 'object') lastRawCoverage = out.coverage;
      }
      return out;
    } catch (error) {
      safeLog('scan adapter: readFindings failed', { run: runId, error: messageOf(error) });
      return null;
    }
  }

  /**
   * Findings the swarm wrote to disk, pushed to the portal while the run is still going. A swarm
   * never emits a 'findings' event, so without this read the portal showed "0 found" for a run
   * that had already written 25 findings (reislastminute.nl, 2026-12-11) until the very end.
   * Reading is throttled: a metered step fires many times a second across ten lanes.
   */
  let lastFindingsReadAt = 0;
  function refreshFindings(force = false) {
    const now = Date.now();
    if (!force && now - lastFindingsReadAt < 2_000) return;
    lastFindingsReadAt = now;
    readFindingsFile();
  }

  function progressPayload() {
    return {
      internalCostCents: centsFromUsd(scanState?.spentUsd, fx),
      findings: lastFindings,
      coverage: coverageOf(scanState?.goalProgress, lastRawCoverage),
      phase,
      tokens: tokensOf(scanState),
      model,
      provider,
    };
  }

  function queueProgress() {
    if (!alive()) return;
    // Every progress report carries the findings the engine has written so far, so the portal's
    // live list fills in while the run is still going.
    refreshFindings();
    const payload = progressPayload();
    enqueue('progress', async () => {
      if (!alive()) return;
      await report(payload);
    });
  }

  function queueThought(text, important = false, tag = 'scan', agent = 'scan', detail = null) {
    if (stopped || !text) return;
    const clean = String(text).trim().slice(0, 2_000);
    if (!clean) return;
    enqueue('note', async () => {
      if (stopped) return;
      await note({ agent, text: clean, important, tag, ...(detail && typeof detail === 'object' ? { detail } : {}) });
    });
  }

  /** The findings one lane produced, for the note the customer can expand. */
  const LANE_SEVERITY = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
  function laneFindings(laneId) {
    try {
      const file = typeof runner.readFindings === 'function' ? runner.readFindings(runId) : null;
      const list = Array.isArray(file?.findings) ? file.findings : [];
      return list
        .filter((finding) => String(finding?.agent || '') === String(laneId))
        .sort((left, right) => (LANE_SEVERITY[left?.severity] ?? 9) - (LANE_SEVERITY[right?.severity] ?? 9))
        .slice(0, 6)
        .map((finding) => ({ title: String(finding?.title || '').slice(0, 180), severity: String(finding?.severity || '') }));
    } catch {
      return [];
    }
  }

  /** Stop exploring: kill the scan's process tree. Reporting stops at once, the runner still
   *  closes and emits 'done' with whatever it has observed. */
  function requestStop(reason) {
    if (closed || stopped) return;
    stopped = true;
    reporting = false;
    safeLog('scan adapter: stopping the scan', { run: runId, reason });
    try {
      runner.stopScan(runId);
    } catch (error) {
      safeLog('scan adapter: stopScan failed', { run: runId, error: messageOf(error) });
    }
  }

  function checkStop() {
    if (closed || stopped) return;
    if (signal?.aborted) requestStop('the run was aborted (stop order or lost run)');
    else if (state?.wrapUp) requestStop('the budget is used up');
  }

  function onBusEvent(event) {
    try {
      const payload = event && typeof event === 'object' ? event : {};
      if (payload.state && typeof payload.state === 'object') rememberState(payload.state);
      checkStop();
      switch (payload.type) {
        case 'cost':
          // The runner emits this after every metered step: real tokens, real USD.
          queueProgress();
          break;
        case 'agent': {
          // A swarm lane starts or reports. Without these notes a swarm run showed an empty panel
          // for its whole first phase, because the ten lanes never emit 'text'.
          const lane = payload.agent && typeof payload.agent === 'object' ? payload.agent : null;
          if (lane && lane.id) {
            const role = String(lane.role || 'scan');
            const title = String(lane.title || role);
            const round = Number(lane.round) || 1;
            if (lane.status === 'running') {
              if (!startedLanes.has(lane.id)) {
                startedLanes.add(lane.id);
                const retry = Number(lane.retry) || 0;
                queueThought(
                  `${title} started${round > 1 ? ` in round ${round}` : ''}${retry > 0 ? ` (retry ${retry}, new angle)` : ''}.`,
                  false,
                  'agent',
                  role,
                  { objective: String(lane.objective || '').slice(0, 220), angle: lane.angle ? String(lane.angle).slice(0, 160) : null },
                );
              }
            } else if (!finishedLanes.has(lane.id)) {
              finishedLanes.add(lane.id);
              const found = Number(lane.findings) || 0;
              const what = found > 0 ? `${found} finding${found === 1 ? '' : 's'}` : 'no findings';
              const error = lane.error ? ` ${String(lane.error)}.` : '';
              queueThought(
                `${title} finished: ${what}.${error}`,
                found > 0,
                found > 0 ? 'finding' : 'agent',
                role,
                {
                  objective: String(lane.objective || '').slice(0, 220),
                  angle: lane.angle ? String(lane.angle).slice(0, 160) : null,
                  tested: Number(lane.tested) || 0,
                  findings: laneFindings(lane.id),
                },
              );
              // Its report was merged into findings.json just before this event: show it at once.
              refreshFindings(true);
            }
          }
          queueProgress();
          break;
        }
        case 'overseer': {
          const gate = payload.overseer && typeof payload.overseer === 'object' ? payload.overseer : {};
          const verdicts = gate.verdicts && typeof gate.verdicts === 'object' ? gate.verdicts : {};
          const proven = Number(verdicts.proven) || 0;
          const partial = Number(verdicts.partial) || 0;
          const rejected = Number(verdicts.rejected) || 0;
          const total = proven + partial + rejected;
          const pass = String(gate.pass || '').trim();
          queueThought(
            `The Overseer${pass ? ` (${pass} pass)` : ''} judged ${total} claim${total === 1 ? '' : 's'}: ${proven} proven, ${partial} partial, ${rejected} rejected.`,
            rejected > 0,
            rejected > 0 ? 'warning' : 'overseer',
            'overseer',
          );
          queueProgress();
          break;
        }
        case 'text':
          queueThought(payload.text);
          break;
        case 'event': {
          const line = payload.line && typeof payload.line === 'object' ? payload.line : {};
          if (line.type === 'final') {
            phase = 'reporting';
            queueProgress();
          } else if (line.type === 'error') {
            queueThought(`The scanner reported an error: ${messageOf(line.error ?? line.message ?? 'unknown')}`, true, 'warning');
          }
          break;
        }
        case 'findings':
        case 'goal':
          readFindingsFile();
          queueProgress();
          break;
        case 'phase':
          phase = 'scanning';
          queueProgress();
          break;
        case 'debrief':
          // Post-budget pass: no new probing, the report comes from what was observed.
          phase = 'reporting';
          queueThought('The scan reached its limit and writes its report from what it already observed.', true, 'budget');
          queueProgress();
          break;
        case 'stall':
          queueThought('The scan stalled, so the runner killed the stuck call.', true, 'warning');
          break;
        case 'done':
          phase = 'reporting';
          readFindingsFile();
          queueProgress();
          finish();
          break;
        default:
          break;
      }
    } catch (error) {
      safeLog('scan adapter: bus event failed', { run: runId, error: messageOf(error) });
    }
  }

  const onAbort = () => requestStop('the run was aborted (stop order or lost run)');
  if (typeof signal?.addEventListener === 'function') signal.addEventListener('abort', onAbort, { once: true });
  if (bus && typeof bus.on === 'function') bus.on(runId, onBusEvent);

  function cleanup() {
    if (stopWatcher) { clearInterval(stopWatcher); stopWatcher = null; }
    if (statusWatcher) { clearInterval(statusWatcher); statusWatcher = null; }
    if (typeof signal?.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
    try {
      if (typeof bus?.off === 'function') bus.off(runId, onBusEvent);
      else if (typeof bus?.removeListener === 'function') bus.removeListener(runId, onBusEvent);
    } catch {}
  }

  safeLog('scan adapter: starting the scan', {
    run: runId, url, mode, aggressive, capCents, budgetUsd: Math.round(budgetUsd * 100) / 100, fx,
    model, provider,
  });

  // The customer should never stare at an empty panel: say that the scan started before the first
  // lane reports in. The note carries no budget or cost figure: what a run costs us is ours.
  queueThought(
    `The scan of ${new URL(url).host || url} has started. The lanes report in as they begin and when they finish.`,
    false,
    'start',
    'scan',
  );
  let initial = null;
  try {
    initial = runner.startScan({ id: runId, url, budgetUsd, mode, aggressive, premium: run?.premium === true, priorContext: run?.priorContext !== false });
  } catch (error) {
    cleanup();
    const message = `scan adapter: starting the scan failed: ${messageOf(error)}`;
    safeLog(message, { run: runId });
    return { ...base, error: message };
  }
  rememberState(initial);

  stopWatcher = setInterval(checkStop, STOP_POLL_MS);
  statusWatcher = setInterval(() => {
    if (closed) return;
    const file = readScanFile();
    if (!file || typeof file !== 'object') return;
    rememberState(file);
    if (TERMINAL_STATUSES.has(String(file.status || ''))) finish();
  }, STATUS_POLL_MS);

  // A startScan that failed to spawn already returns a terminal state and emits no event.
  if (initial && typeof initial === 'object' && initial.status && initial.status !== 'running') finish();

  const maxWaitMs = positive(env?.HMW_SCAN_MAX_MS, DEFAULT_MAX_WAIT_MS);
  let timedOut = false;
  let waitTimer = null;
  try {
    timedOut = await new Promise((resolve) => {
      waitTimer = setTimeout(() => resolve(true), maxWaitMs);
      done.then(() => resolve(false));
    });
  } finally {
    clearTimeout(waitTimer);
  }

  if (timedOut) {
    requestStop(`the scan did not finish within ${maxWaitMs} ms`);
    let graceTimedOut = true;
    let graceTimer = null;
    try {
      graceTimedOut = await new Promise((resolve) => {
        graceTimer = setTimeout(() => resolve(true), STOP_GRACE_MS);
        done.then(() => resolve(false));
      });
    } finally {
      clearTimeout(graceTimer);
    }
    if (graceTimedOut) {
      cleanup();
      await chain;
      const message = `scan adapter: the scan did not finish within ${maxWaitMs} ms and was stopped`;
      safeLog(message, { run: runId });
      return { ...base, error: message };
    }
  }

  cleanup();
  // Flush queued progress and notes before handing the result back.
  await chain;

  // Final state from the runner's own files: readScan() for status/tokens/spentUsd/coverage,
  // readFindings() for the approved findings.
  const scanFile = readScanFile() || scanState || null;
  readFindingsFile();
  const finalFindings = lastFindings;

  const status = String(scanFile?.status || (stopped ? 'CANCELLED' : 'ERROR'));
  // coverage.complete is true only when the engine itself says the run is COMPLETE and its own
  // quality check passed, and neither the worker nor the portal stopped the run on the way.
  // BUDGET_EXHAUSTED, GOAL_NOT_MET, ERROR, an abort and state.wrapUp are never complete, so the
  // portal never treats a truncated scan as a clean result.
  //   - one agent (runner.mjs): its machine-checked coverage goal, saved as scan.json goalProgress;
  //   - the ten-lane swarm (swarm.mjs): it has no single coverage goal, so the equivalent check is
  //     that the swarm reached its own end (phase 'done') and the in-run Overseer did not fail.
  // The swarm never writes goalProgress, so reading only goalProgress would mark every swarm run
  // PARTIAL no matter how thoroughly it scanned.
  const swarmRun = scanFile?.swarm === true;
  const qualityPassed = swarmRun
    ? scanFile?.overseer?.failed !== true && String(scanFile?.phase || '') === 'done'
    : scanFile?.goalProgress?.met === true;
  const complete = status === 'COMPLETE'
    && qualityPassed
    && !stopped
    && !signal?.aborted
    && !state?.wrapUp;

  const coverage = coverageOf(scanFile?.goalProgress, lastRawCoverage);
  coverage.complete = complete;
  // The swarm's own coverage map: routes, claimed and finished cells, and who found new surface.
  if (scanFile?.coverage && typeof scanFile.coverage === 'object') coverage.swarm = scanFile.coverage;
  // The context the customer can read on the new-test form before a next run: tested areas and
  // tested notes (no report text, no evidence, no cost). Stored in Run.coverage.context; the
  // portal caps coverage at 12k characters, so drop the context rather than the whole block.
  if (scanDir) {
    const context = previewContext(scanDir);
    if (context) coverage.context = context;
  }
  if (JSON.stringify(coverage).length > 11_400) delete coverage.context;

  return {
    findings: finalFindings,
    coverage,
    internalCostCents: centsFromUsd(scanFile?.spentUsd, fx),
    tokens: tokensOf(scanFile),
    model,
    provider,
    scanDir,
    status,
    error: scanFile?.error ? String(scanFile.error) : null,
  };
}
