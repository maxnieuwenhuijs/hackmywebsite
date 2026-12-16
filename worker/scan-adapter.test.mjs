// worker/scan-adapter.test.mjs — offline tests for the real scan adapter.
//
//   node --test worker/scan-adapter.test.mjs
//
// Everything here runs against an injected fake runner: no DSH, no network, no real scan.
// The fake exposes the runner's public surface (startScan/stopScan/readScan/readFindings/bus)
// and the tests drive its bus themselves, exactly like runner.mjs does for a real scan.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import fs from 'node:fs';
import { runSwarmScan } from './scan-adapter.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const RUN_ID = 'run-1';
const FLASH_PATCH = path.join(REPO_ROOT, 'worker', 'model-orca-flash.patch.yml');
const ULTRA_PATCH = path.join(REPO_ROOT, 'worker', 'model-orca-ultra.patch.yml');
const FLASH_PRICING = path.join(REPO_ROOT, 'pricing.orca-flash.json');
const ULTRA_PRICING = path.join(REPO_ROOT, 'pricing.orca-ultra.json');
const ORIGINAL_EXTRA_PATCHES = process.env.DSH_EXTRA_PATCHES;

// The adapter writes DSH_EXTRA_PATCHES into the process environment (that is how the per-run
// patch reaches dshLaunch); never let one test leak into the next or into the caller.
afterEach(() => {
  if (ORIGINAL_EXTRA_PATCHES === undefined) delete process.env.DSH_EXTRA_PATCHES;
  else process.env.DSH_EXTRA_PATCHES = ORIGINAL_EXTRA_PATCHES;
});

/**
 * A fake runner plus the worker callbacks the adapter talks to. `scan` is what readScan()
 * returns (the fake scan.json), `findings` what readFindings() returns (the fake
 * findings.json). The bus is a real EventEmitter, keyed by run id like the runner's bus.
 *
 * By default the fake key resolver says "no OrcaRouter key", which keeps the model on the
 * DeepSeek fallback for the everyday tests; pass `orcaKey` for a host with a key.
 */
function harness(options = {}) {
  const bus = new EventEmitter();
  const calls = {
    start: [], stop: [], readScan: 0, readFindings: 0, notes: [], reports: [], logs: [],
    setPricing: [], startExtraPatches: [],
  };
  let scan = {
    id: RUN_ID,
    status: 'running',
    spentUsd: 0,
    tokens: { input: 0, output: 0, cacheRead: 0 },
    goalProgress: { routes: 0, injections: 0, methods: 0, adminPages: 0, met: false, unmet: [] },
    error: null,
    ...(options.scan || {}),
  };
  let findings = options.findings || { findings: [] };
  const runner = {
    bus,
    startScan(args) {
      calls.start.push(args);
      // Capture the model switcheroo at spawn time: the adapter must have applied it already.
      calls.startExtraPatches.push(process.env.DSH_EXTRA_PATCHES);
      if (options.startError) throw options.startError;
      return { ...scan, ...args, id: args.id };
    },
    stopScan(id) {
      calls.stop.push(id);
      return true;
    },
    readScan() {
      calls.readScan += 1;
      return scan;
    },
    readFindings() {
      calls.readFindings += 1;
      return findings;
    },
    /** runner.mjs's per-run cost-meter switch; the adapter must call it before startScan. */
    setPricingFile(file) {
      calls.setPricing.push(file);
      return { model: 'fake', ratesPerMillion: { input: 1, output: 1, cacheRead: 1 } };
    },
  };
  const state = options.state || {};
  const controller = options.controller || new AbortController();
  const run = {
    id: RUN_ID,
    host: 'example.com',
    url: 'https://example.com/',
    tier: 'PENTEST',
    mode: 'PENTEST',
    aggressive: false,
    premium: false,
    requestedModel: null,
    customerBudgetCents: 99_000,
    internalCapCents: 7_920,
    ...(options.run || {}),
  };
  const pending = runSwarmScan({
    run,
    signal: options.signal || controller.signal,
    state,
    note: async (payload) => { calls.notes.push(payload); },
    report: async (payload) => { calls.reports.push(payload); },
    log: (message, extra) => { calls.logs.push([message, extra]); },
    env: options.env || {},
    // A deterministic key: tests must not see the real ~/.dsh/.credentials.yaml of the host.
    orcaApiKey: options.orcaApiKey || (() => options.orcaKey || ''),
    loadRunner: options.loadRunner || (async () => runner),
  });
  // The adapter never rejects; this only keeps a failing assertion from becoming an
  // unhandled rejection before the test awaits the promise.
  pending.catch(() => {});
  return {
    runner, bus, calls, state, controller, run, pending,
    setScan(patch) { scan = { ...scan, ...patch }; },
    setFindings(next) { findings = next; },
  };
}

async function waitFor(predicate, label, timeoutMs = 3_000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`timed out waiting for ${label}`);
}

/** Let every queued microtask of the adapter's report/note chain run. */
async function settle() {
  for (let index = 0; index < 10; index += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function started(h) {
  await waitFor(() => h.calls.start.length === 1, 'startScan');
}

/** End a running fake scan with a 'done' bus event and return the adapter's result. */
async function finish(h, { scan = {}, findings, done = true } = {}) {
  h.setScan({ status: 'COMPLETE', error: null, goalProgress: { met: true, routes: 31, injections: 12, unmet: [] }, ...scan });
  if (findings !== undefined) h.setFindings(findings);
  if (done) h.bus.emit(RUN_ID, { type: 'done', state: { status: 'COMPLETE' } });
  return h.pending;
}

// ------------------------------------------------------------------ budget + start

test('the EUR internal cap becomes the runner USD budget', async () => {
  for (const [rate, expected] of [[undefined, 7_920 / 100 / 0.92], ['0.80', 7_920 / 100 / 0.8]]) {
    const h = harness({ env: rate === undefined ? {} : { AI_USD_EUR_RATE: rate } });
    await started(h);
    const args = h.calls.start[0];
    assert.equal(args.id, RUN_ID);
    assert.equal(args.url, 'https://example.com/');
    assert.equal(args.mode, 'pentest');
    assert.equal(args.aggressive, false);
    assert.ok(Math.abs(args.budgetUsd - expected) < 1e-9, `budgetUsd ${args.budgetUsd} != ${expected}`);
    // converting the whole budget back gives exactly the claim's cap: never more.
    const fx = rate === undefined ? 0.92 : Number(rate);
    assert.equal(Math.round(args.budgetUsd * fx * 100), 7_920);
    await finish(h, { scan: { status: 'COMPLETE', goalProgress: { met: true } } });
  }
});

test('the internal cap falls back to the package price / 12.5', async () => {
  const h = harness({ run: { internalCapCents: undefined, customerBudgetCents: 99_000 } });
  await started(h);
  assert.ok(Math.abs(h.calls.start[0].budgetUsd - 99_000 / 12.5 / 100 / 0.92) < 1e-9);
  await finish(h, { scan: { status: 'ERROR', error: null } });
});

test('startScan gets a URL, recon mode and aggression', async () => {
  const h = harness({ run: { url: undefined, host: 'example.com', mode: 'RECON', aggressive: true } });
  await started(h);
  const args = h.calls.start[0];
  assert.equal(args.url, 'https://example.com/');
  assert.equal(args.mode, 'recon');
  assert.equal(args.aggressive, true);
  await finish(h, { scan: { status: 'ERROR', error: null } });
});

test('a run without a usable target or cap is refused before anything starts', async () => {
  const noUrl = harness({ run: { url: undefined, host: undefined } });
  const noUrlResult = await noUrl.pending;
  assert.equal(noUrlResult.status, 'ERROR');
  assert.match(noUrlResult.error, /target URL/);
  assert.equal(noUrl.calls.start.length, 0);

  const noCap = harness({ run: { internalCapCents: undefined, customerBudgetCents: undefined } });
  const noCapResult = await noCap.pending;
  assert.equal(noCapResult.status, 'ERROR');
  assert.match(noCapResult.error, /internal cap/);
  assert.equal(noCap.calls.start.length, 0);
});

// ------------------------------------------------------------------ progress mapping

test('bus events become progress: cost, live findings, coverage and phase', async () => {
  const h = harness();
  await started(h);

  const costState = {
    spentUsd: 1.5,
    tokens: { input: 120, output: 30, cacheRead: 40 },
    goalProgress: { routes: 7, injections: 3, methods: 5, adminPages: 1, met: false, unmet: [] },
  };
  h.setScan(costState);
  h.bus.emit(RUN_ID, { type: 'cost', state: costState });
  await waitFor(() => h.calls.reports.length === 1, 'the first progress report');

  const costReport = h.calls.reports[0];
  assert.equal(costReport.internalCostCents, Math.round(1.5 * 0.92 * 100));
  assert.equal(costReport.phase, 'scanning');
  assert.deepEqual(costReport.findings, []);
  assert.deepEqual(costReport.tokens, { input: 120, output: 30, cacheRead: 40 });
  assert.equal(costReport.model, 'deepseek-flash');
  assert.equal(costReport.provider, 'deepseek');
  assert.deepEqual(costReport.coverage, { routesProbed: 7, routes: 7, injectionTests: 3, nucleiRun: false, complete: false });

  h.setFindings({
    findings: [{ title: 'Broken access control', severity: 'HIGH', status: 'CONFIRMED', endpoint: '/api/records/1005' }],
    coverage: { routesProbed: 7, routes: ['GET /', 'GET /api'], injectionTests: 3, nucleiRun: true },
  });
  h.bus.emit(RUN_ID, { type: 'findings', state: costState, count: 1 });
  await waitFor(() => h.calls.reports.length === 2, 'the findings progress report');

  const findingsReport = h.calls.reports[1];
  assert.deepEqual(findingsReport.findings, [
    { title: 'Broken access control', severity: 'high', status: 'confirmed', endpoint: '/api/records/1005' },
  ]);
  assert.deepEqual(findingsReport.coverage, { routesProbed: 7, routes: 2, injectionTests: 3, nucleiRun: true, complete: false });

  h.bus.emit(RUN_ID, { type: 'text', state: costState, text: '  Mapping the API surface.  ' });
  h.bus.emit(RUN_ID, { type: 'debrief', state: costState });
  await waitFor(() => h.calls.reports.length >= 3 && h.calls.notes.length >= 3, 'the reporting phase');
  assert.equal(h.calls.reports[2].phase, 'reporting');
  const [start, words, budget] = h.calls.notes;
  assert.equal(start.tag, 'start');
  assert.match(start.text, /^The scan of example\.com has started\./);
  assert.deepEqual(words, { agent: 'scan', text: 'Mapping the API surface.', important: false, tag: 'scan' });
  assert.equal(budget.important, true);
  assert.equal(budget.tag, 'budget');

  const result = await finish(h);
  assert.equal(result.status, 'COMPLETE');
  assert.equal(result.coverage.complete, true);
  assert.equal(h.calls.reports.at(-1).phase, 'reporting', 'the last progress report says reporting');
});

// ------------------------------------------------------------------ stop signals

test('state.wrapUp stops the scan and reporting stops with it', async () => {
  const h = harness();
  await started(h);

  h.state.wrapUp = true;
  await waitFor(() => h.calls.stop.length === 1, 'stopScan after the budget news');
  assert.equal(h.calls.stop[0], RUN_ID);

  const reportsAtStop = h.calls.reports.length;
  const notesAtStop = h.calls.notes.length;
  h.bus.emit(RUN_ID, { type: 'cost', state: { spentUsd: 2 } });
  h.bus.emit(RUN_ID, { type: 'text', text: 'too late' });
  h.bus.emit(RUN_ID, { type: 'findings', state: {} });
  await settle();
  assert.equal(h.calls.reports.length, reportsAtStop, 'no progress after the stop');
  assert.equal(h.calls.notes.length, notesAtStop, 'no notes after the stop');

  h.setScan({ status: 'ERROR', error: 'exit code 1', goalProgress: { met: false, routes: 3, injections: 0, unmet: ['probe more routes'] } });
  h.bus.emit(RUN_ID, { type: 'done', state: { status: 'ERROR' } });
  const result = await h.pending;
  assert.equal(result.status, 'ERROR');
  assert.equal(result.error, 'exit code 1');
  assert.equal(result.coverage.complete, false, 'a stopped run is never complete');
});

test('signal.abort stops the scan and a stopped run is never complete', async () => {
  const h = harness();
  await started(h);

  h.controller.abort();
  await waitFor(() => h.calls.stop.length === 1, 'stopScan after the abort');
  assert.equal(h.calls.stop[0], RUN_ID);

  // Even if the file says COMPLETE with a met goal, an aborted run cannot be complete.
  h.setScan({ status: 'COMPLETE', goalProgress: { met: true } });
  h.bus.emit(RUN_ID, { type: 'done', state: { status: 'COMPLETE' } });
  const result = await h.pending;
  assert.equal(result.coverage.complete, false);
});

test('an already aborted run starts no scan', async () => {
  const controller = new AbortController();
  controller.abort();
  const h = harness({ controller });
  const result = await h.pending;
  assert.equal(result.status, 'CANCELLED');
  assert.equal(h.calls.start.length, 0);
  assert.equal(h.calls.stop.length, 0);
  assert.equal(result.internalCostCents, 0);
  assert.equal(result.coverage.complete, false);
});

// ------------------------------------------------------------------ final result

test('the final result comes from scan.json and findings.json', async () => {
  const routes = new Array(31).fill('GET /x - 200');
  const h = harness({
    env: { AI_USD_EUR_RATE: '0.9', HMW_SCAN_MODEL: 'deepseek-v3', HMW_SCAN_PROVIDER: 'DeepSeek' },
    scan: {
      status: 'COMPLETE',
      spentUsd: 2.5,
      tokens: { input: 1_000, output: 200, cacheRead: 300 },
      goalProgress: { met: true, routes: 31, injections: 12, methods: 9, adminPages: 2, unmet: [] },
    },
    findings: {
      findings: [
        { title: 'IDOR', severity: 'HIGH', status: 'CONFIRMED', endpoint: '/api/records/2' },
        { title: 'Header leak', severity: 'low', status: 'SUSPECTED', endpoint: '/' },
      ],
      coverage: { routesProbed: 31, routes, injectionTests: 12, nucleiRun: true },
    },
  });
  await started(h);
  const result = await h.pending;

  assert.equal(result.status, 'COMPLETE');
  assert.equal(result.error, null);
  assert.equal(result.internalCostCents, Math.round(2.5 * 0.9 * 100));
  assert.deepEqual(result.tokens, { input: 1_000, output: 200, cacheRead: 300 });
  assert.equal(result.model, 'deepseek-v3');
  assert.equal(result.provider, 'DeepSeek');
  assert.equal(result.scanDir, path.join(REPO_ROOT, 'scans', RUN_ID));
  assert.deepEqual(result.findings, [
    { title: 'IDOR', severity: 'high', status: 'confirmed', endpoint: '/api/records/2' },
    { title: 'Header leak', severity: 'low', status: 'suspected', endpoint: '/' },
  ]);
  assert.deepEqual(result.coverage, { routesProbed: 31, routes: 31, injectionTests: 12, nucleiRun: true, complete: true });
});

test('coverage.complete follows the runner goal status, never a truncated run', async () => {
  const scenes = [
    { name: 'COMPLETE with a met goal', scan: { status: 'COMPLETE', goalProgress: { met: true } }, complete: true },
    { name: 'COMPLETE with an unmet goal', scan: { status: 'COMPLETE', goalProgress: { met: false } }, complete: false },
    { name: 'GOAL_NOT_MET', scan: { status: 'GOAL_NOT_MET', goalProgress: { met: false } }, complete: false },
    { name: 'BUDGET_EXHAUSTED', scan: { status: 'BUDGET_EXHAUSTED', goalProgress: { met: true } }, complete: false },
    { name: 'ERROR', scan: { status: 'ERROR', goalProgress: { met: true } }, complete: false },
    { name: 'COMPLETE without a goal check', scan: { status: 'COMPLETE', goalProgress: undefined }, complete: false },
  ];
  for (const scene of scenes) {
    const h = harness({ scan: { spentUsd: 0.5, tokens: { input: 1, output: 1, cacheRead: 0 }, ...scene.scan } });
    await started(h);
    const result = await h.pending;
    assert.equal(result.coverage.complete, scene.complete, scene.name);
  }
});

// ------------------------------------------------------------------ errors

test('a failing runner load returns status ERROR without throwing', async () => {
  const h = harness({ loadRunner: async () => { throw new Error('runner unavailable'); } });
  const result = await h.pending;
  assert.equal(result.status, 'ERROR');
  assert.match(result.error, /runner unavailable/);
  assert.deepEqual(result.findings, []);
  assert.equal(result.internalCostCents, 0);
  assert.deepEqual(result.tokens, { input: 0, output: 0, cacheRead: 0 });
  assert.deepEqual(result.coverage, { routesProbed: 0, routes: 0, injectionTests: 0, nucleiRun: false, complete: false });
  assert.equal(h.calls.start.length, 0);
});

test('a startScan that throws returns status ERROR without throwing', async () => {
  const h = harness({ startError: new Error('spawn failed') });
  await started(h);
  const result = await h.pending;
  assert.equal(result.status, 'ERROR');
  assert.match(result.error, /spawn failed/);
  assert.equal(result.internalCostCents, 0);
  assert.equal(h.calls.stop.length, 0, 'nothing to stop');
});

// ------------------------------------------------------------------ per-run model choice
// One claimed run = one model. The adapter picks it from the claim (premium/requestedModel),
// switches DSH with DSH_EXTRA_PATCHES (read by dshLaunch at spawn time) and the runner's cost
// meter with setPricingFile(), all BEFORE startScan, and reports the chosen model/provider.

test('a premium claim runs on Orca Ultra with the Ultra patch and the Ultra pricing', async () => {
  const h = harness({ run: { premium: true, requestedModel: 'orca/orcacyber-ultra-1.0' } });
  await started(h);
  const result = await finish(h);

  assert.equal(result.model, 'orca/orcacyber-ultra-1.0');
  assert.equal(result.provider, 'orca');
  // The model switch happened before startScan: the spawn would have seen the ultra overlay.
  assert.deepEqual(h.calls.startExtraPatches, [ULTRA_PATCH]);
  assert.deepEqual(h.calls.setPricing, [ULTRA_PRICING]);
  // ... and that is what the worker reports to the portal on every progress call.
  assert.equal(h.calls.reports.at(-1).model, 'orca/orcacyber-ultra-1.0');
  assert.equal(h.calls.reports.at(-1).provider, 'orca');
});

test('premium === true without a requestedModel still runs on Orca Ultra', async () => {
  const h = harness({ run: { premium: true, requestedModel: null } });
  await started(h);
  const result = await finish(h);
  assert.equal(result.model, 'orca/orcacyber-ultra-1.0');
  assert.equal(result.provider, 'orca');
  assert.deepEqual(h.calls.startExtraPatches, [ULTRA_PATCH]);
  assert.deepEqual(h.calls.setPricing, [ULTRA_PRICING]);
});

test('a normal claim with an OrcaRouter key runs on Orca Flash', async () => {
  const h = harness({ orcaKey: 'sk-orca-test', run: { premium: false, requestedModel: null } });
  await started(h);
  const result = await finish(h);

  assert.equal(result.model, 'orca/orcacyber-flash-1214');
  assert.equal(result.provider, 'orca');
  assert.deepEqual(h.calls.startExtraPatches, [FLASH_PATCH]);
  assert.deepEqual(h.calls.setPricing, [FLASH_PRICING]);
  // The overlay and the price table name the same model as the one reported: a run on Flash 1214
  // is metered at the Flash 1214 list prices ($1.60/$3.20/$0.30 per million).
  const flashPricing = JSON.parse(fs.readFileSync(FLASH_PRICING, 'utf8'));
  assert.equal(flashPricing.model, 'orca/orcacyber-flash-1214');
  assert.deepEqual(flashPricing.ratesPerMillion, { input: 1.6, output: 3.2, cacheRead: 0.3 });
  const flashOverlay = fs.readFileSync(FLASH_PATCH, 'utf8');
  assert.match(flashOverlay, /- id: orca\/orcacyber-flash-1214/);
  assert.match(flashOverlay, /model: orca\/orcacyber-flash-1214\n/);
  // The Ultra overlay carries the same provider catalogue, so the lanes of an Elite run can still
  // be Flash while only the gate is Ultra.
  assert.match(fs.readFileSync(ULTRA_PATCH, 'utf8'), /- id: orca\/orcacyber-flash-1214/);
});

test('a normal claim without an OrcaRouter key keeps the DeepSeek fallback and no patch', async () => {
  const h = harness({
    env: { HMW_SCAN_MODEL: 'deepseek-v3', HMW_SCAN_PROVIDER: 'DeepSeek' },
    run: { premium: false, requestedModel: null },
  });
  await started(h);
  const result = await finish(h);

  assert.equal(result.model, 'deepseek-v3');
  assert.equal(result.provider, 'DeepSeek');
  assert.deepEqual(h.calls.startExtraPatches, [''], 'no patch layer for the fallback');
  assert.deepEqual(h.calls.setPricing, [undefined], 'setPricingFile() restores the default pricing');
  assert.ok(
    h.calls.logs.some(([message]) => /OrcaRouter key is not configured/i.test(message)),
    'the fallback is in the log',
  );
});

test('an unknown orca/* requestedModel keeps that model and the orca provider', async () => {
  const h = harness({
    orcaKey: 'sk-orca-test',
    run: { premium: false, requestedModel: 'orca/orcacyber-qwen3.8-flash-next' },
  });
  await started(h);
  const result = await finish(h);

  assert.equal(result.model, 'orca/orcacyber-qwen3.8-flash-next');
  assert.equal(result.provider, 'orca');
  // No overlay exists for it: it runs on the safe OrcaRouter default (Flash overlay/prices).
  assert.deepEqual(h.calls.startExtraPatches, [FLASH_PATCH]);
  assert.deepEqual(h.calls.setPricing, [FLASH_PRICING]);
});

test('one process switches model between runs: Ultra then the DeepSeek fallback', async () => {
  const elite = harness({ run: { premium: true, requestedModel: 'orca/orcacyber-ultra-1.0' } });
  await started(elite);
  const eliteResult = await finish(elite);
  assert.equal(eliteResult.model, 'orca/orcacyber-ultra-1.0');
  assert.equal(process.env.DSH_EXTRA_PATCHES, ULTRA_PATCH);

  // The portal hands out one active run at a time: the next run can be a normal one on a host
  // whose key was removed, and it must not inherit the Ultra overlay or the Ultra price table.
  const fallback = harness({ run: { premium: false, requestedModel: null } });
  await started(fallback);
  const fallbackResult = await finish(fallback);
  assert.equal(fallbackResult.model, 'deepseek-flash');
  assert.equal(fallbackResult.provider, 'deepseek');
  assert.deepEqual(fallback.calls.startExtraPatches, [''], 'the Ultra patch does not leak into the next run');
  assert.deepEqual(fallback.calls.setPricing, [undefined], 'the meter returns to the default pricing');
});

