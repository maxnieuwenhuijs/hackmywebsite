// swarm-gate-selftest.mjs - a whole swarm run with a stand-in for DSH, to hold the gate's schedule.
// Usage: node swarm-gate-selftest.mjs   (exit 0 = all assertions passed, 1 = failure)
//
// No network and no model. Every "agent" is a small script that answers from a scenario, and the
// real startSwarm() runs on top of it: the rounds, the budget meter, the mid-run audit and its
// cadence, the final gate with its follow-up passes, and the closing of the gate.
// overseer-selftest.mjs holds what ONE pass does to findings.json; this holds WHEN the passes run,
// what each of them is given, and what is left when the run ends.
//
// It writes under _overseer-test/gate-e2e/ and scans/gate-e2e-*, and removes the scan folders again.
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const SCRATCH = path.join(HERE, '_overseer-test', 'gate-e2e');
const FAKE = path.join(SCRATCH, 'fake-dsh.mjs');
const PRICING = path.join(SCRATCH, 'pricing.json');

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name}${detail ? `\n      ${detail}` : ''}`);
  }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const readJsonl = (file) => {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
};

// ---------- the stand-in for DSH ----------
// It gets the prompt on stdin like the real agent, meters one step and ends with the report the
// harness expects: a lane with its fenced JSON block, the gate with lines in its verdict file.
// The gate judges the first N claims that wait, in the order it was given them, and then stops:
// that is a pass that was cut off.
const FAKE_SOURCE = String.raw`import fs from 'node:fs';
const scenario = JSON.parse(fs.readFileSync(process.env.FAKE_DSH_SCENARIO, 'utf8'));
const agent = process.env.HMW_AGENT || '';
const role = process.env.HMW_ROLE || '';
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { prompt += chunk; });
process.stdin.on('end', () => {
  const out = [];
  const step = (usd) => out.push(JSON.stringify({
    type: 'status', phase: 'step_end', step: 1,
    usage: { inputTokens: Math.round(usd * 1e6), outputTokens: 0, cacheReadTokens: 0 },
  }));
  if (role === 'overseer') {
    const plan = (scenario.overseer || {})[agent] || { judge: 0 };
    const start = prompt.indexOf('Findings waiting for your verdict');
    const end = prompt.indexOf('## Shared board', start);
    const table = prompt.slice(start, end);
    const settledAt = table.indexOf('\nAlready judged');
    const line = /^- (F-\d+) \| [A-Z]+ \| [^|]+ \| (?:reported by [^|]+ \| )?[^|]+ \| (.+)$/gm;
    const parse = (text) => [...text.matchAll(line)].map((m) => ({ id: m[1], title: m[2].trim() }));
    const waiting = parse(settledAt >= 0 ? table.slice(0, settledAt) : table);
    const settled = settledAt >= 0 ? parse(table.slice(settledAt)) : [];
    fs.appendFileSync(scenario.seenFile, JSON.stringify({
      agent,
      pass: /PASS: MID-RUN AUDIT/.test(prompt) ? 'mid-run' : 'final',
      waiting: waiting.map((f) => f.title),
      settled: settled.map((f) => f.title),
      prompt: prompt.length,
      mentions: (scenario.watch || []).filter((text) => prompt.includes(text)),
    }) + '\n');
    const rows = waiting.slice(0, plan.judge).map(({ id, title }) => {
      const rule = (scenario.verdicts || []).find((entry) => title.includes(entry.title));
      const verdict = rule ? rule.verdict : 'PROVEN';
      return JSON.stringify({
        findingId: id, verdict, why: 'judged by ' + agent,
        reproduced: verdict === 'PROVEN' ? 'GET / - 200 - replayed by ' + agent : '',
      });
    });
    if (rows.length) fs.appendFileSync(process.env.HMW_VERDICTS, rows.join('\n') + '\n');
    step(plan.usd ?? 0.05);
    out.push(JSON.stringify({ type: 'final', text: 'Verdicts recorded.' }));
  } else {
    const plan = (scenario.lanes || {})[agent] || {};
    step(plan.usd ?? scenario.laneUsd);
    const report = {
      findings: plan.findings || [],
      coverage: { routesProbed: 30, routes: [], methodsTried: 3, injectionTests: 30, adminPagesChecked: [], nucleiRun: false },
      writeActions: [], impactProof: [], thoughts: [], summary: '', blocked: '', tested: [],
    };
    out.push(JSON.stringify({ type: 'final', text: 'Done.\n' + '\x60\x60\x60json\n' + JSON.stringify(report) + '\n\x60\x60\x60' }));
  }
  process.stdout.write(out.join('\n') + '\n', () => process.exit(0));
});
`;

fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });
fs.writeFileSync(FAKE, FAKE_SOURCE);
// One dollar per million tokens in every bucket: a step of N dollars is N million input tokens.
fs.writeFileSync(PRICING, JSON.stringify({ model: 'gate-e2e', currency: 'USD', ratesPerMillion: { input: 1, output: 1, cacheRead: 1 } }));

// The engine reads all of this when it loads, so it is set before the import below.
process.env.DSH_PRICING_FILE = PRICING;
delete process.env.HMW_RIVAL_TEAM;
delete process.env.DSH_EXTRA_PATCHES;
if (process.platform === 'win32') {
  // The desktop launch is "<exe> --expose-internals <cli> headless --json -": node takes that flag.
  delete process.env.DSH_FORCE_CLI;
  process.env.DSH_EXE = process.execPath;
  process.env.DSH_CLI = FAKE;
} else {
  const wrapper = path.join(SCRATCH, 'fake-dsh');
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  fs.chmodSync(wrapper, 0o755);
  process.env.DSH_BIN = wrapper;
}

const { startSwarm } = await import('./swarm.mjs');

const claim = (title, severity, endpoint, observed, status = 'CONFIRMED') => ({
  title, severity, status, endpoint, vector: 'test', proofLevel: 'direct',
  evidence: { request: endpoint, response: 'HTTP/1.1 200 OK', observed },
});

/** Run one scenario through the real swarm; returns the final state and what it left on disk. */
async function runScenario(name, scenario, budgetUsd) {
  const id = `gate-e2e-${name}`;
  const dir = path.join(HERE, 'scans', id);
  fs.rmSync(dir, { recursive: true, force: true });
  const scenarioFile = path.join(SCRATCH, `${name}.scenario.json`);
  const seenFile = path.join(SCRATCH, `${name}.seen.jsonl`);
  fs.rmSync(seenFile, { force: true });
  fs.writeFileSync(scenarioFile, JSON.stringify({ ...scenario, seenFile }));
  process.env.FAKE_DSH_SCENARIO = scenarioFile;
  const errors = [];
  const realError = console.error;
  console.error = (...args) => { errors.push(args.map(String).join(' ')); };
  let state;
  try {
    state = await startSwarm({ id, url: 'https://gate-e2e.example/', budgetUsd, aggressive: false, mode: 'pentest' });
  } finally {
    console.error = realError;
  }
  const out = {
    id, dir, state, errors,
    findings: readJson(path.join(dir, 'findings.json')).findings,
    overseer: readJson(path.join(dir, 'overseer.json')),
    scan: readJson(path.join(dir, 'scan.json')),
    scanText: fs.readFileSync(path.join(dir, 'scan.json'), 'utf8'),
    dossier: readJsonl(path.join(dir, 'dossier.jsonl')).map((entry) => String(entry.text)),
    seen: readJsonl(seenFile),
  };
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}
const near = (value, target) => Math.abs(Number(value) - target) < 1e-6;
const gatePasses = (run) => Object.keys(run.state.agents).filter((agentId) => agentId.startsWith('overseer-'));
const seenBy = (run, agentId) => run.seen.find((entry) => entry.agent === agentId) || { waiting: [], settled: [], mentions: [] };

// ---------- scenario 1: a gate that is cut off, a rejected claim that comes back, a closed gate ----------
const A = claim('Tenant invoices are readable without a session', 'critical', 'GET /api/invoices', 'invoices of another tenant');
const B = claim('Admin panel renders for anonymous visitors', 'high', 'GET /admin', 'admin table in the page');
const C = claim('Password reset link works a second time', 'high', 'POST /api/reset', 'second use accepted');
const D = claim('Order export answers for every tenant', 'critical', 'GET /api/export', 'orders of every tenant');
const L = claim('Server banner names the framework version', 'low', 'GET /', 'x-powered-by header', 'SUSPECTED');
const M = claim('Search parameter reflects markup unescaped', 'medium', 'GET /search', 'markup reflected');

const cutOff = await runScenario('cut-off', {
  laneUsd: 0.6,
  lanes: {
    'mapper-r1': { findings: [L] },
    'authz-r1': { findings: [A, B] },
    'injector-r1': { findings: [M] },
    'authz-r2': { findings: [C] },
    // The lane reports the claim the gate rejected again, word for word, next to a new one.
    'authz-r3': { findings: [B, D] },
  },
  verdicts: [
    { title: B.title, verdict: 'REJECTED' },
    { title: C.title, verdict: 'PARTIAL' },
  ],
  overseer: {
    'overseer-mid-run': { judge: 2 },
    'overseer-final': { judge: 2 },
    'overseer-final-2': { judge: 1 },
    'overseer-final-3': { judge: 0 },
  },
  watch: [B.title],
}, 6);

const titles = (list) => list.map((finding) => finding.title);
const ofTitle = (run, title) => run.findings.find((finding) => finding.title === title) || {};

check('the run ends COMPLETE inside its budget: three rounds, nine lanes, exploration stops at its share',
  cutOff.state.status === 'COMPLETE' && cutOff.state.phase === 'done' && cutOff.state.rounds === 3
  && near(cutOff.state.exploreSpentUsd, 5.4) && near(cutOff.state.spentUsd, 5.6) && cutOff.state.spentUsd < cutOff.state.budgetUsd,
  JSON.stringify({ status: cutOff.state.status, rounds: cutOff.state.rounds, explore: cutOff.state.exploreSpentUsd, spent: cutOff.state.spentUsd }));
check('the gate ran one mid-run audit and three final passes, each as its own agent',
  eq(gatePasses(cutOff).sort(), ['overseer-final', 'overseer-final-2', 'overseer-final-3', 'overseer-mid-run'])
  && cutOff.state.persistence.overseerMidRunPasses === 1 && cutOff.state.persistence.overseerFinalPasses === 3
  && cutOff.state.agents['overseer-mid-run'].round === 2,
  JSON.stringify({ passes: gatePasses(cutOff), persistence: cutOff.state.persistence }));
check('the mid-run audit is given the claims by severity, and judges the top of the list before it is cut off',
  eq(seenBy(cutOff, 'overseer-mid-run').waiting, [A.title, B.title, C.title, M.title, L.title])
  && seenBy(cutOff, 'overseer-mid-run').pass === 'mid-run'
  && eq(seenBy(cutOff, 'overseer-mid-run').settled, []),
  JSON.stringify(seenBy(cutOff, 'overseer-mid-run')));
check('the final gate judges what is new and is not asked to replay what the mid-run audit proved',
  eq(seenBy(cutOff, 'overseer-final').waiting, [D.title, C.title, M.title, L.title])
  && eq(seenBy(cutOff, 'overseer-final').settled, [A.title])
  && seenBy(cutOff, 'overseer-final').pass === 'final',
  JSON.stringify(seenBy(cutOff, 'overseer-final')));
check('a rejected claim that a lane reports again unchanged is not put before the gate again',
  eq(seenBy(cutOff, 'overseer-mid-run').mentions, [B.title])
  && eq(seenBy(cutOff, 'overseer-final').mentions, [])
  && eq(seenBy(cutOff, 'overseer-final-2').mentions, []),
  JSON.stringify(cutOff.seen.map((entry) => [entry.agent, entry.mentions])));
check('a follow-up pass goes on, with a fresh context, with exactly what the pass before it left',
  eq(seenBy(cutOff, 'overseer-final-2').waiting, [M.title, L.title])
  && eq(seenBy(cutOff, 'overseer-final-2').settled.sort(), [A.title, C.title, D.title].sort())
  && eq(seenBy(cutOff, 'overseer-final-3').waiting, [L.title])
  && seenBy(cutOff, 'overseer-final-2').prompt < seenBy(cutOff, 'overseer-final').prompt,
  JSON.stringify([seenBy(cutOff, 'overseer-final-2'), seenBy(cutOff, 'overseer-final-3')]));
check('the report holds what the gate judged, across all of its passes, and nothing else',
  eq(titles(cutOff.findings).sort(), [A.title, C.title, D.title, M.title].sort())
  && ofTitle(cutOff, A.title).status === 'CONFIRMED' && ofTitle(cutOff, D.title).status === 'CONFIRMED'
  && ofTitle(cutOff, M.title).status === 'CONFIRMED' && ofTitle(cutOff, C.title).status === 'SUSPECTED'
  && cutOff.findings.every((finding) => ['PROVEN', 'PARTIAL'].includes(finding.overseer?.verdict))
  && eq(cutOff.findings.map((finding) => finding.id), ['F-01', 'F-02', 'F-03', 'F-04']),
  JSON.stringify(cutOff.findings.map((finding) => [finding.id, finding.title, finding.status, finding.overseer?.verdict])));
check('the claim proved mid-run stands on that verdict and was reproduced once, not twice',
  ofTitle(cutOff, A.title).overseer?.carried === true && ofTitle(cutOff, A.title).overseer?.carriedFrom === 'mid-run'
  && /replayed by overseer-mid-run/.test(String(ofTitle(cutOff, A.title).overseer?.reproduced))
  && /replayed by overseer-final$/.test(String(ofTitle(cutOff, D.title).overseer?.reproduced))
  && /replayed by overseer-final-2$/.test(String(ofTitle(cutOff, M.title).overseer?.reproduced)),
  JSON.stringify(cutOff.findings.map((finding) => [finding.title, finding.overseer])));
check('the verdict counts add up over the passes: three proven, one partial, the rejection twice, one never judged',
  eq(cutOff.state.overseer.verdicts, { proven: 3, partial: 1, rejected: 2, unaudited: 1, duplicate: 0, carried: 1 })
  && cutOff.state.overseer.runs === 3 && cutOff.state.overseer.failed === false
  && cutOff.state.overseer.open === 0 && cutOff.state.overseer.lastPass === 'final',
  JSON.stringify(cutOff.state.overseer));
check('what the gate never reached leaves the report, and the run says so: one claim, none of them high or critical',
  eq(cutOff.state.overseer.unjudgedRemoved, { total: 1, highOrCritical: 0 })
  && eq(cutOff.state.persistence.overseerUnjudgedRemoved, { total: 1, highOrCritical: 0 })
  && cutOff.errors.some((line) => /the final gate closed with 1 finding\(s\) nobody judged; they leave the report \(0 high or critical\)/.test(line))
  && cutOff.dossier.some((text) => /^Overseer final gate closed: 1 finding\(s\) never got a verdict and leave the report\. 4 finding\(s\) allowed into the report\.$/.test(text)),
  JSON.stringify({ unjudged: cutOff.state.overseer.unjudgedRemoved, errors: cutOff.errors, dossier: cutOff.dossier.slice(-3) }));
const cutOffRuns = cutOff.overseer.runs || [];
check('overseer.json has every pass: the audit, the final pass, the follow-up, the one that judged nothing, and the closing',
  cutOffRuns.length === 5
  && cutOffRuns[0].pass === 'mid-run' && cutOffRuns[0].pending === 3
  && cutOffRuns[1].pass === 'final' && cutOffRuns[1].pending === 2 && !cutOffRuns[1].followUp
  && cutOffRuns[2].followUp === true && cutOffRuns[2].pending === 1
  && cutOffRuns[3].followUp === true && cutOffRuns[3].failed === true
  && cutOffRuns[4].closing === true
  && (cutOffRuns[4].removed || []).length === 1 && cutOffRuns[4].removed[0].verdict === 'UNAUDITED' && cutOffRuns[4].removed[0].title === L.title,
  JSON.stringify(cutOffRuns.map((run) => ({ pass: run.pass, pending: run.pending, followUp: run.followUp, failed: run.failed, closing: run.closing, removed: (run.removed || []).map((r) => [r.title, r.verdict, r.carried]) }))));
check('the rejected claim is removed twice: by the gate, and again on that verdict when it came back',
  (cutOffRuns[0].removed || []).some((r) => r.title === B.title && r.verdict === 'REJECTED' && !r.carried)
  && (cutOffRuns[1].removed || []).some((r) => r.title === B.title && r.verdict === 'REJECTED' && r.carried === true),
  JSON.stringify([cutOffRuns[0].removed, cutOffRuns[1].removed]));
check('a gate that did its work is recorded as such, not as "no report produced"',
  ['overseer-mid-run', 'overseer-final', 'overseer-final-2'].every((agentId) => {
    const rec = cutOff.state.agents[agentId];
    return rec.status === 'completed' && rec.survived === true && rec.outcome === 'survived' && !rec.error;
  })
  && cutOff.state.agents['overseer-final-3'].outcome === 'no-report',
  JSON.stringify(gatePasses(cutOff).map((agentId) => [agentId, cutOff.state.agents[agentId].status, cutOff.state.agents[agentId].outcome, cutOff.state.agents[agentId].error])));
check('the gate ledger is not written to scan.json, and the last write of the run is on disk',
  !cutOff.scanText.includes('gateLedger')
  && cutOff.scan.status === 'COMPLETE' && near(cutOff.scan.spentUsd, 5.6) && cutOff.scan.findings === 4,
  JSON.stringify({ status: cutOff.scan.status, spent: cutOff.scan.spentUsd, findings: cutOff.scan.findings }));

// ---------- scenario 2: the cadence of the mid-run audit, and a final gate with nothing left to judge ----------
const X = claim('Session cookie is accepted after logout', 'high', 'GET /api/me', 'profile returned after logout');
const Y1 = claim('Coupon code applies twice to one order', 'medium', 'POST /api/coupon', 'second discount accepted');
const Y2 = claim('Invoice number sequence is predictable', 'medium', 'GET /api/invoice-numbers', 'next number guessed');
const Y3 = claim('Profile picture upload keeps the script extension', 'medium', 'POST /api/avatar', 'file stored as .html');
const Y4 = claim('Export job queue lists the jobs of other accounts', 'medium', 'GET /api/jobs', 'job of another account listed');

const cadence = await runScenario('cadence', {
  laneUsd: 0.36,
  lanes: {
    'authz-r1': { findings: [X] },
    // Round 2 finds nothing, so the lane comes back in round 3 as a retry with a new angle.
    'authz-r3-retry1': { findings: [Y1, Y2, Y3] },
    'authz-r4': { findings: [Y4] },
  },
  overseer: {
    'overseer-mid-run': { judge: 9 },
    'overseer-mid-run-2': { judge: 9 },
  },
}, 6);

check('five rounds run before exploration has spent its share',
  cadence.state.status === 'COMPLETE' && cadence.state.rounds === 5
  && near(cadence.state.exploreSpentUsd, 5.4) && near(cadence.state.spentUsd, 5.5),
  JSON.stringify({ status: cadence.state.status, rounds: cadence.state.rounds, explore: cadence.state.exploreSpentUsd, spent: cadence.state.spentUsd }));
check('the first audit runs after round 2; three new claims after round 3 do not start another, the fourth after round 4 does',
  eq(gatePasses(cadence).sort(), ['overseer-mid-run', 'overseer-mid-run-2'])
  && cadence.state.agents['overseer-mid-run'].round === 2
  && cadence.state.agents['overseer-mid-run-2'].round === 4
  && eq(seenBy(cadence, 'overseer-mid-run').waiting, [X.title])
  && eq(seenBy(cadence, 'overseer-mid-run-2').waiting.sort(), [Y1.title, Y2.title, Y3.title, Y4.title].sort())
  && eq(seenBy(cadence, 'overseer-mid-run-2').settled, [X.title]),
  JSON.stringify(cadence.seen.map((entry) => [entry.agent, entry.waiting.length, entry.settled.length]).concat(gatePasses(cadence).map((agentId) => [agentId, cadence.state.agents[agentId].round]))));
check('the mid-run audits share one part of the reserve',
  near(cadence.state.agents['overseer-mid-run'].sliceUsd, 0.36)
  && near(cadence.state.agents['overseer-mid-run-2'].sliceUsd, 0.31),
  JSON.stringify(gatePasses(cadence).map((agentId) => [agentId, cadence.state.agents[agentId].sliceUsd])));
check('when every claim already has a verdict that stands, the final gate closes without another pass',
  cadence.state.persistence.overseerFinalPasses === 0 && cadence.state.persistence.overseerMidRunPasses === 2
  && cadence.state.overseer.runs === 2 && cadence.state.overseer.failed === false
  && cadence.state.overseer.lastPass === 'final' && cadence.state.overseer.open === 0
  && cadence.state.overseer.unjudgedRemoved === undefined
  && cadence.findings.length === 5 && cadence.findings.every((finding) => finding.status === 'CONFIRMED' && finding.overseer?.verdict === 'PROVEN')
  && cadence.dossier.some((text) => /^Overseer final gate closed: nothing new to judge, 5 kept on an earlier verdict\. 5 finding\(s\) allowed into the report\.$/.test(text))
  && (cadence.overseer.runs || []).at(-1).closing === true,
  JSON.stringify({ overseer: cadence.state.overseer, persistence: cadence.state.persistence, dossier: cadence.dossier.slice(-2) }));

// ---------- summary ----------
console.log('');
console.log(`swarm-gate-selftest: ${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
