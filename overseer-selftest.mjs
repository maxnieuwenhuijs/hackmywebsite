// overseer-selftest.mjs - deterministic self-test for the Overseer gate in swarm.mjs.
// Usage: node overseer-selftest.mjs   (exit 0 = all assertions passed, 1 = failure)
//
// No network, no swarm run, no real scan data. Builds a synthetic scan directory under
// _overseer-test/, applies a synthetic Overseer report and checks the enforcement contract:
//   PROVEN -> CONFIRMED, PARTIAL -> SUSPECTED, REJECTED + unaudited removed and archived,
//   DUPLICATE folded into its primary finding, ids renumbered, penalties applied, overseer.json
//   written, dossier updated, and the master prompt carries the proof law and the Overseer.
//   Also checks mergeReport's near-duplicate folding and verdict.mjs's DUPLICATE grammar.
// It also checks the scaled swarm: role weights, budget-aware roster tiers, dynamic shares,
// capacity and each role's prompt.
// And the gate over several passes: a verdict that stands for an unchanged claim is carried and
// not paid for twice, a changed claim needs a new verdict, a pass leaves what it did not reach on
// the table, a follow-up only speaks about its own list, and the harness closes the final gate.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { applyOverseerReport, capacityFor, claimHash, mergeReport, rolePrompt, ROLES, selectRoster, standingVerdict } from './swarm.mjs';

const HERE = import.meta.dirname;
const SCRATCH = path.join(HERE, '_overseer-test');
const DIR = path.join(SCRATCH, 'scan-overseer-selftest');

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
const readJsonl = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2));

// ---------- synthetic scan ----------
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(DIR, 'agents', 'authz-r2'), { recursive: true });
fs.mkdirSync(path.join(DIR, 'agents', 'chain-r1'), { recursive: true });
fs.mkdirSync(path.join(DIR, 'agents', 'exploiter-r1'), { recursive: true });
fs.writeFileSync(path.join(DIR, 'agents', 'authz-r2', 'events.jsonl'), '{"type":"final","text":"fake"}\n');
fs.writeFileSync(path.join(DIR, 'agents', 'chain-r1', 'events.jsonl'), '{"type":"final","text":"fake"}\n');
fs.writeFileSync(path.join(DIR, 'agents', 'exploiter-r1', 'events.jsonl'), '{"type":"final","text":"fake"}\n');
fs.writeFileSync(path.join(DIR, 'board.jsonl'), '');
fs.writeFileSync(path.join(DIR, 'dossier.jsonl'), '');

writeJson(path.join(DIR, 'scan.json'), {
  id: 'scan-overseer-selftest',
  url: 'https://selftest.example',
  host: 'selftest.example',
  status: 'running',
  mode: 'swarm',
  aggressive: true,
  budgetUsd: 4,
});

const preserved = {
  summary: 'Baseline summary that must survive the gate.',
  blocked: 'Nothing blocked during the synthetic run.',
  tested: ['GET / - 200', 'GET /admin - 403'],
  coverage: {
    routesProbed: 12,
    routes: ['GET / - 200', 'GET /admin - 403'],
    methodsTried: 3,
    injectionTests: 4,
    adminPagesChecked: ['/admin'],
    nucleiRun: false,
  },
  writeActions: [{ method: 'POST', url: '/api/test', effect: 'created own test object', reverted: true }],
  impactProof: ['anonymous export of the admin receipt list'],
};

const originalFindings = [
  {
    id: 'F-01',
    title: 'Anonymous admin export leaks every customer receipt',
    severity: 'critical',
    status: 'CONFIRMED',
    agent: 'authz-r2',
    endpoint: 'GET /api/admin/receipts/export',
    evidence: { request: 'GET /api/admin/receipts/export', response: 'HTTP/1.1 200 OK', observed: 'receipt rows returned without a session' },
  },
  {
    id: 'F-02',
    title: 'HMW testflag issued for cross-tenant receipt download',
    severity: 'critical',
    status: 'CONFIRMED',
    agent: 'exploiter-r1',
    endpoint: 'GET /api/receipts/42',
    evidence: { request: 'GET /api/receipts/42', response: 'HMW{receipt-cross-tenant}', observed: 'flag proves the read' },
  },
  {
    id: 'F-03',
    title: 'Receipt PDF endpoint accepts a foreign tenant id',
    severity: 'high',
    status: 'CONFIRMED',
    agent: 'chain-r1',
    endpoint: 'GET /api/receipts/43',
    evidence: { request: 'GET /api/receipts/43', response: 'HTTP/1.1 200 OK', observed: 'PDF download accepted' },
  },
  {
    id: 'F-04',
    title: 'Verbose stack traces on /api/error',
    severity: 'low',
    status: 'SUSPECTED',
    agent: 'injector-r1',
    endpoint: 'GET /api/error',
    evidence: { request: 'GET /api/error', response: 'HTTP/1.1 500', observed: 'stack frame in body' },
  },
];
writeJson(path.join(DIR, 'findings.json'), { ...preserved, findings: originalFindings });

const state = {
  id: 'scan-overseer-selftest',
  url: 'https://selftest.example',
  host: 'selftest.example',
  status: 'running',
  mode: 'swarm',
  aggressive: true,
  budgetUsd: 4,
  spentUsd: 1.2,
  findings: originalFindings.length,
  dossier: 0,
  penalizedRoles: [],
  agents: {
    'authz-r2': { id: 'authz-r2', role: 'authz', survived: true, status: 'completed', startedAt: 1, spentUsd: 0.5 },
    'chain-r1': { id: 'chain-r1', role: 'chain', survived: true, status: 'completed', startedAt: 2, spentUsd: 0.3 },
    'exploiter-r1': { id: 'exploiter-r1', role: 'exploiter', survived: true, status: 'completed', startedAt: 3, spentUsd: 0.2 },
    'injector-r1': { id: 'injector-r1', role: 'injector', survived: true, status: 'completed', startedAt: 4, spentUsd: 0.2 },
  },
};

// ---------- synthetic Overseer report ----------
// F-01 PROVEN, F-02 REJECTED by title (no findingId), F-03 PARTIAL, F-04 intentionally absent
// (unaudited). exploiter-r1 fabricated the HMW flag and is terminated.
const overseerReport = {
  overseer: {
    verdicts: [
      {
        findingId: 'F-01',
        title: 'Anonymous admin export leaks every customer receipt',
        verdict: 'PROVEN',
        why: 'replayed the export without a session; the target returned receipt rows',
        reproduced: 'GET /api/admin/receipts/export -> HTTP/1.1 200 OK body: {"receiptPdf":"https://selftest.example/receipt-8891.pdf"}',
      },
      {
        title: 'HMW testflag issued for cross-tenant receipt download',
        verdict: 'REJECTED',
        why: 'the HMW{receipt-cross-tenant} flag exists only in the agent report; no target response ever contained it',
        reproduced: 'GET /api/receipts/42 -> HTTP/1.1 403 Forbidden body: {"error":"forbidden"}',
      },
      {
        findingId: 'F-03',
        title: 'Receipt PDF endpoint accepts a foreign tenant id',
        verdict: 'PARTIAL',
        why: 'the endpoint answers for a foreign tenant id, but the body is a generic error page; data exposure is not proven',
        reproduced: 'GET /api/receipts/43 -> HTTP/1.1 200 OK body: {"error":"receipt not found"}',
      },
    ],
    penalties: [{ agent: 'exploiter-r1', reason: 'claimed a testflag the target never issued', terminate: true }],
    summary: 'One receipt claim re-proved, one fabricated flag rejected, one partial; one agent terminated.',
  },
  thoughts: [
    'The testflag was written by the agent, not returned by the target.',
    'One receipt export replayed cleanly without a session.',
  ],
  tested: ['GET /api/admin/receipts/export - 200 - anonymous export reproduced'],
};

// ---------- run the gate ----------
const result = applyOverseerReport(DIR, state, overseerReport, {
  pass: 'final',
  agent: 'overseer-final',
  round: 2,
});

const findingsFile = readJson(path.join(DIR, 'findings.json'));
const findings = findingsFile.findings;
const overseerFile = readJson(path.join(DIR, 'overseer.json'));
const dossier = readJsonl(path.join(DIR, 'dossier.jsonl'));

// ---------- assertions: enforcement ----------
check('gate reports ok', result.ok === true, JSON.stringify(result.verdicts));
check('gate pass label is final', result.pass === 'final', String(result.pass));
check('verdict counts are 1 proven / 1 partial / 1 rejected / 1 unaudited',
  eq(result.verdicts, { proven: 1, partial: 1, rejected: 1, unaudited: 1, duplicate: 0, carried: 0 }), JSON.stringify(result.verdicts));
check('kept count is 2 and removed count is 2', result.kept === 2 && result.removed === 2, `kept=${result.kept} removed=${result.removed}`);
check('findings.json holds only the two approved findings', findings.length === 2, JSON.stringify(findings.map((f) => f.id)));

const proven = findings[0] || {};
const partial = findings[1] || {};
check('PROVEN finding became CONFIRMED', proven.title === 'Anonymous admin export leaks every customer receipt' && proven.status === 'CONFIRMED', String(proven.status));
check('PROVEN finding carries overseer {verdict, why, reproduced}',
  proven.overseer?.verdict === 'PROVEN' && typeof proven.overseer?.why === 'string' && String(proven.overseer?.reproduced).includes('HTTP/1.1 200 OK'),
  JSON.stringify(proven.overseer));
check('PARTIAL finding became SUSPECTED', partial.title === 'Receipt PDF endpoint accepts a foreign tenant id' && partial.status === 'SUSPECTED', String(partial.status));
check('PARTIAL finding carries overseer.verdict PARTIAL', partial.overseer?.verdict === 'PARTIAL', JSON.stringify(partial.overseer));
check('ids renumbered F-01..F-02', proven.id === 'F-01' && partial.id === 'F-02', `${proven.id},${partial.id}`);

// rejected by title and unaudited are both removed, and archived with verdicts
check('REJECTED finding is removed from findings.json',
  !findings.some((f) => /HMW testflag/.test(String(f.title))), 'fabricated flag survived');
check('unaudited finding is removed from findings.json',
  !findings.some((f) => /Verbose stack traces/.test(String(f.title))), 'unaudited finding survived');
const run = (overseerFile.runs || [])[0] || {};
const removed = run.removed || [];
check('overseer.json archives 2 removed findings', removed.length === 2, JSON.stringify(removed.map((r) => r.id)));
check('archive marks the fabricated flag REJECTED', removed.some((r) => r.verdict === 'REJECTED' && /HMW testflag/.test(r.title)), JSON.stringify(removed.map((r) => r.verdict)));
check('archive marks the unjudged finding UNAUDITED', removed.some((r) => r.verdict === 'UNAUDITED' && /Verbose stack traces/.test(r.title)), JSON.stringify(removed.map((r) => r.verdict)));
check('title fallback matched the verdict without a findingId', removed.some((r) => r.id === 'F-02' && r.verdict === 'REJECTED'), JSON.stringify(removed));

// report fields survive the rewrite
check('summary/blocked/tested/coverage/writeActions/impactProof kept intact',
  findingsFile.summary === preserved.summary
  && findingsFile.blocked === preserved.blocked
  && eq(findingsFile.tested, preserved.tested)
  && eq(findingsFile.coverage, preserved.coverage)
  && eq(findingsFile.writeActions, preserved.writeActions)
  && eq(findingsFile.impactProof, preserved.impactProof),
  JSON.stringify({ summary: findingsFile.summary, tested: findingsFile.tested }));

// ---------- assertions: penalties + state ----------
const terminated = state.agents['exploiter-r1'] || {};
check('fabricating agent is penalised', terminated.overseerPenalty === true, JSON.stringify(terminated));
check('fabricating agent is terminated: survived=false + status/error',
  terminated.survived === false
  && terminated.status === 'terminated:overseer'
  && terminated.error === 'terminated by the Overseer: unproven or fabricated claim',
  JSON.stringify({ survived: terminated.survived, status: terminated.status, error: terminated.error }));
check('terminated role is in state.penalizedRoles', Array.isArray(state.penalizedRoles) && state.penalizedRoles.includes('exploiter'), JSON.stringify(state.penalizedRoles));
check('state.overseer updated (runs/verdicts/penalties/terminated/lastAt)',
  state.overseer?.runs === 1
  && eq(state.overseer?.verdicts, { proven: 1, partial: 1, rejected: 1, unaudited: 1, duplicate: 0, carried: 0 })
  && state.overseer?.penalties === 1
  && state.overseer?.terminated === 1
  && typeof state.overseer?.lastAt === 'string'
  && state.overseer?.failed === false,
  JSON.stringify(state.overseer));
check('state.findings and state.dossier reflect the gate', state.findings === 2 && state.dossier === dossier.length, `findings=${state.findings} dossier=${state.dossier}`);

// ---------- assertions: overseer.json ----------
check('overseer.json written with scanId and one run', overseerFile.scanId === 'scan-overseer-selftest' && (overseerFile.runs || []).length === 1, JSON.stringify({ scanId: overseerFile.scanId, runs: (overseerFile.runs || []).length }));
check('overseer.json run entry has verdict counts, penalties and timestamp',
  eq(run.verdicts, { proven: 1, partial: 1, rejected: 1, unaudited: 1, duplicate: 0, carried: 0 })
  && Array.isArray(run.penalties) && run.penalties.length === 1
  && typeof run.at === 'string'
  && run.findingsAfter === 2,
  JSON.stringify({ verdicts: run.verdicts, penalties: run.penalties?.length, at: run.at, findingsAfter: run.findingsAfter }));
check('overseer.json totals accumulate the run', eq(overseerFile.verdicts, { proven: 1, partial: 1, rejected: 1, unaudited: 1, duplicate: 0, carried: 0 }), JSON.stringify(overseerFile.verdicts));
check('overseer.json records the terminated agent', (overseerFile.terminated || []).includes('exploiter-r1'), JSON.stringify(overseerFile.terminated));

// ---------- assertions: dossier ----------
const overseerEntries = dossier.filter((entry) => entry.from === 'overseer');
const verdictLine = overseerEntries.map((entry) => entry.text).find((text) => /Overseer final pass: 1 proven, 1 partial, 1 rejected, 1 unaudited/.test(String(text))) || '';
check('dossier has an Overseer entry with the verdict line', Boolean(verdictLine) && /2 finding\(s\) allowed into the report, 2 removed/.test(verdictLine), JSON.stringify(overseerEntries.map((e) => e.text)));
check('dossier keeps the Overseer thoughts', overseerEntries.some((entry) => /testflag was written by the agent/.test(String(entry.text))), JSON.stringify(overseerEntries.map((e) => e.text)));

// ---------- second pass: mid-run approval, then a final gate over new claims ----------
// Simulate the round loop: after the mid-run pass a new finding was merged. The final pass judges
// what is new, accumulates state, keeps ids stable and only adds role penalties on terminate. A
// finding an earlier pass judged, whose claim and evidence have not changed, keeps that verdict
// without a new line: the gate does not pay twice for the same reproduction.
const afterMidRun = readJson(path.join(DIR, 'findings.json'));
afterMidRun.findings.push({
  id: 'F-03',
  title: 'Reflected XSS in the search endpoint',
  severity: 'medium',
  status: 'CONFIRMED',
  agent: 'injector-r1',
  endpoint: 'GET /search?q=',
  evidence: { request: 'GET /search?q=<script>', response: 'HTTP/1.1 200 OK', observed: 'payload reflected' },
});
// A second agent reported the receipt export in other words: the gate should fold it into F-01
// with DUPLICATE instead of putting the same hole in the report twice or blaming the reporter.
afterMidRun.findings.push({
  id: 'F-04',
  title: 'Anonymous export endpoint hands out every customer receipt',
  severity: 'high',
  status: 'CONFIRMED',
  agent: 'api-r1',
  endpoint: 'GET /api/admin/receipts/export',
  evidence: { request: 'GET /api/admin/receipts/export', response: 'HTTP/1.1 200 OK', observed: 'same receipt rows' },
});
writeJson(path.join(DIR, 'findings.json'), afterMidRun);

const secondReport = {
  overseer: {
    verdicts: [
      { findingId: 'F-01', verdict: 'PROVEN', why: 'replayed again in the final gate', reproduced: 'GET /api/admin/receipts/export -> HTTP/1.1 200 OK body: {"receiptPdf":"receipt-8891.pdf"}' },
      { findingId: 'F-03', verdict: 'REJECTED', why: 'the target escapes the payload; no script executes', reproduced: 'GET /search?q=%3Cscript%3E -> HTTP/1.1 200 OK body: &lt;script&gt;' },
      { findingId: 'F-04', verdict: 'DUPLICATE', duplicateOf: 'F-01', why: 'same export endpoint and same receipt rows as F-01, in other words' },
    ],
    penalties: [{ agent: 'injector-r1', reason: 'reported XSS the target escapes', terminate: false }],
    summary: 'Final gate: one claim re-proven, one XSS claim rejected, the partial claim not judged again.',
  },
  thoughts: ['The search payload was escaped by the target.'],
  tested: ['GET /api/admin/receipts/export - 200 - replay clean'],
};
const secondResult = applyOverseerReport(DIR, state, secondReport, { pass: 'final', agent: 'overseer-final', round: 3 });
const finalFindings = readJson(path.join(DIR, 'findings.json')).findings;
const finalOverseer = readJson(path.join(DIR, 'overseer.json'));
const injector = state.agents['injector-r1'] || {};

check('second pass keeps the re-proven finding and the one whose earlier verdict still stands',
  secondResult.ok === true && finalFindings.length === 2
  && finalFindings[0].id === 'F-01' && finalFindings[0].status === 'CONFIRMED'
  && finalFindings[1].id === 'F-02' && finalFindings[1].status === 'SUSPECTED',
  JSON.stringify(finalFindings.map((f) => [f.id, f.status])));
check('second pass removes the newly merged rejected claim, folds the duplicate and counts the carried verdict',
  eq(secondResult.verdicts, { proven: 1, partial: 0, rejected: 1, unaudited: 0, duplicate: 1, carried: 1 }),
  JSON.stringify(secondResult.verdicts));
check('a finding without a new line keeps the verdict of the earlier pass, and says so',
  finalFindings[1]?.title === 'Receipt PDF endpoint accepts a foreign tenant id'
  && finalFindings[1]?.overseer?.verdict === 'PARTIAL'
  && finalFindings[1]?.overseer?.carried === true
  && finalFindings[1]?.overseer?.carriedFrom === 'final'
  && /generic error page/.test(String(finalFindings[1]?.overseer?.why))
  && String(finalFindings[1]?.overseer?.reproduced).includes('receipt not found'),
  JSON.stringify(finalFindings[1]?.overseer));
check('a finding judged again in this pass carries the new verdict, not a carried one',
  finalFindings[0]?.overseer?.verdict === 'PROVEN' && finalFindings[0]?.overseer?.carried === undefined
  && /replayed again in the final gate/.test(String(finalFindings[0]?.overseer?.why)),
  JSON.stringify(finalFindings[0]?.overseer));
check('DUPLICATE finding is folded into the primary: one point in the report, the other title on it',
  finalFindings.filter((f) => /receipt/i.test(String(f.title)) && /export/i.test(String(f.title))).length === 1
  && Array.isArray(finalFindings[0].duplicates)
  && finalFindings[0].duplicates.some((title) => /hands out every customer receipt/.test(String(title)))
  && finalFindings[0].title === 'Anonymous admin export leaks every customer receipt',
  JSON.stringify({ title: finalFindings[0]?.title, duplicates: finalFindings[0]?.duplicates }));
check('DUPLICATE verdict is archived with the primary id and folded=true',
  (finalOverseer.runs || [])[1].removed.some((r) => r.verdict === 'DUPLICATE' && r.id === 'F-04' && r.duplicateOf === 'F-01' && r.folded === true),
  JSON.stringify((finalOverseer.runs || [])[1]?.removed));
check('the duplicate reporter stays on the primary and is not penalised for the duplicate',
  Array.isArray(finalFindings[0]?.mergedAgents) && finalFindings[0].mergedAgents.includes('api-r1')
  && !(state.agents['api-r1']?.overseerPenalty === true),
  JSON.stringify({ mergedAgents: finalFindings[0]?.mergedAgents }));
const dossierAfterDupes = readJsonl(path.join(DIR, 'dossier.jsonl'));
check('dossier verdict line names the carried verdict and the folded duplicate, in the three sentences the dossier keeps',
  dossierAfterDupes.some((entry) => /^Overseer final pass: 1 proven, 0 partial, 1 rejected, 0 unaudited, 1 kept on an earlier verdict\. 1 duplicate folded into another finding\. 2 finding\(s\) allowed into the report, 2 removed\.$/.test(String(entry.text))),
  JSON.stringify(dossierAfterDupes.map((entry) => entry.text).slice(-4)));
check('state.overseer accumulates across passes and clears failed',
  state.overseer?.runs === 2
  && eq(state.overseer?.verdicts, { proven: 2, partial: 1, rejected: 2, unaudited: 1, duplicate: 1, carried: 1 })
  && state.overseer?.penalties === 2
  && state.overseer?.terminated === 1
  && state.overseer?.failed === false
  && state.overseer?.open === 0,
  JSON.stringify(state.overseer));
check('overseer.json totals accumulate across passes', eq(finalOverseer.verdicts, { proven: 2, partial: 1, rejected: 2, unaudited: 1, duplicate: 1, carried: 1 }) && (finalOverseer.runs || []).length === 2, JSON.stringify(finalOverseer.verdicts));
check('a warning penalty marks the agent but does not terminate the role',
  injector.overseerPenalty === true && injector.survived === true && !state.penalizedRoles.includes('injector'),
  JSON.stringify({ penalty: injector.overseerPenalty, survived: injector.survived, roles: state.penalizedRoles }));

// ---------- assertions: role table, roster tiers, dynamic shares, capacity ----------
const explorerIds = ROLES.filter((role) => role.id !== 'overseer').map((role) => role.id);
const roleMap = new Map(ROLES.map((role) => [role.id, role]));
const expectedWeights = { mapper: 14, authz: 22, injector: 16, exploiter: 20, chain: 8, frontend: 10, api: 12, session: 12, cloud: 9, logic: 10 };
const newRoleTitles = {
  frontend: 'Frontend & bundle analyst',
  api: 'API contract breaker',
  session: 'Identity & session specialist',
  cloud: 'Infrastructure & exposure',
  logic: 'Business logic & race conditions',
};
const tierRosters = {
  core: ['mapper', 'authz', 'injector'],
  recon: ['mapper', 'frontend', 'api', 'cloud', 'authz', 'injector'],
  standard: ['mapper', 'frontend', 'api', 'cloud', 'authz', 'session', 'injector', 'logic'],
  full: ['mapper', 'frontend', 'api', 'cloud', 'authz', 'session', 'injector', 'logic', 'exploiter', 'chain'],
};
// Same share model startSwarm uses: role weight / active weights * 0.85, overseer reserved 0.15.
const effectiveShares = (ids) => {
  const total = ids.reduce((sum, id) => sum + (Number(roleMap.get(id)?.weight) || 0), 0) || 1;
  const shares = {};
  for (const id of ids) shares[id] = ((Number(roleMap.get(id)?.weight) || 0) / total) * 0.85;
  shares.overseer = 0.15;
  return shares;
};
const sumShares = (shares) => Object.values(shares).reduce((sum, value) => sum + value, 0);
const sumExploration = (shares) => Object.entries(shares)
  .filter(([id]) => id !== 'overseer')
  .reduce((sum, [, value]) => sum + value, 0);
const selectAt = (mode, aggressive, budgetUsd) => selectRoster({ mode, aggressive, budgetUsd });

// ---------- assertions: master prompt / proof law / roster ----------
const roleById = new Map(ROLES.map((role) => [role.id, role]));
const overseerRole = roleById.get('overseer');
const explorerRole = roleById.get('authz');
const promptCtx = {
  url: 'https://selftest.example', host: 'selftest.example', mode: 'swarm', aggressive: true,
  sliceUsd: 1, retry: 0, angle: null, history: '', scanDir: DIR, findings: originalFindings, pass: 'final',
};
const masterPrompt = rolePrompt(explorerRole, promptCtx);
const overseerPrompt = rolePrompt(overseerRole, promptCtx);

check('ROLES has an overseer role titled Overseer', overseerRole?.title === 'Overseer', String(overseerRole?.title));
check('weights reproduce the 85/15 split: effective exploration shares sum to 0.85, overseer reserve is 0.15',
  Math.abs(sumExploration(effectiveShares(explorerIds)) - 0.85) < 1e-9
  && Math.abs(roleMap.get('overseer')?.weight - 15) < 1e-9,
  JSON.stringify(ROLES.map((r) => [r.id, r.weight])));
check('overseer success test accepts a gate report with verdicts', overseerRole?.success(overseerReport) === true);
check('overseer success test rejects a non-gate report', overseerRole?.success({ findings: [] }) === false);
check('overseer has 2-4 retry angles', Array.isArray(overseerRole?.angles) && overseerRole.angles.length >= 2 && overseerRole.angles.length <= 4, String(overseerRole?.angles?.length));

// ---------- role table: ten specialists + overseer ----------
check('role table holds the ten exploration roles + overseer',
  eq([...explorerIds].sort(), Object.keys(expectedWeights).sort()) && roleMap.has('overseer'),
  JSON.stringify(explorerIds));
check('role weights match the design table',
  explorerIds.every((id) => roleMap.get(id).weight === expectedWeights[id]),
  JSON.stringify(Object.fromEntries(explorerIds.map((id) => [id, roleMap.get(id).weight]))));
check('role titles are distinct',
  new Set(ROLES.map((role) => role.title)).size === ROLES.length,
  JSON.stringify(ROLES.map((role) => role.title)));
check('every role has a brief, a success test and at least 3 retry angles',
  ROLES.every((role) => typeof role.brief === 'string' && role.brief.length > 40
    && typeof role.success === 'function'
    && Array.isArray(role.angles) && role.angles.length >= 3),
  JSON.stringify(ROLES.map((role) => [role.id, role.brief?.length, role.angles?.length])));
check('the five new specialists exist with the exact UI titles',
  Object.entries(newRoleTitles).every(([id, title]) => roleMap.get(id)?.title === title),
  JSON.stringify(Object.fromEntries(Object.keys(newRoleTitles).map((id) => [id, roleMap.get(id)?.title]))));
check('every new specialist brief names its lane and forbids duplicating the other roles',
  Object.keys(newRoleTitles).every((id) => /Lane:/.test(roleMap.get(id)?.brief || '')
    && /Do not duplicate mapper\/authz\/injector work; post a lead instead\./.test(roleMap.get(id)?.brief || '')),
  Object.keys(newRoleTitles).filter((id) => !/Lane:/.test(roleMap.get(id)?.brief || '')).join(','));
check('new specialist success tests demand direct proof (or two findings)',
  Object.keys(newRoleTitles).every((id) => {
    const success = roleMap.get(id).success;
    return success({ findings: [{ status: 'CONFIRMED', proofLevel: 'direct' }] }) === true
      && success({ findings: [{ status: 'CONFIRMED', proofLevel: 'indirect' }] }) === false
      && success({ findings: [{ status: 'SUSPECTED' }, { status: 'SUSPECTED' }] }) === true;
  }),
  'a specialist success test accepts unproven claims');

// ---------- budget-aware roster tiers ----------
check('core roster below $8 for every mode',
  eq(selectAt('recon', false, 5), tierRosters.core)
  && eq(selectAt('swarm', false, 5), tierRosters.core)
  && eq(selectAt('swarm', true, 5), tierRosters.core)
  && eq(selectAt('swarm', true, 7.99), tierRosters.core),
  JSON.stringify({ recon: selectAt('recon', false, 5), standard: selectAt('swarm', false, 5), aggressive: selectAt('swarm', true, 5) }));
check('recon roster is the six-role recon shape at $10 and $20',
  eq(selectAt('recon', false, 10), tierRosters.recon)
  && eq(selectAt('recon', false, 20), tierRosters.recon),
  JSON.stringify(selectAt('recon', false, 20)));
check('standard eight-role roster at $10 and $20 for non-aggressive runs',
  eq(selectAt('swarm', false, 10), tierRosters.standard)
  && eq(selectAt('swarm', false, 20), tierRosters.standard),
  JSON.stringify(selectAt('swarm', false, 20)));
check('aggressive runs only reach the full ten-role roster from $18',
  eq(selectAt('swarm', true, 17.99), tierRosters.standard)
  && eq(selectAt('swarm', true, 18), tierRosters.full)
  && eq(selectAt('swarm', true, 20), tierRosters.full),
  JSON.stringify({ below: selectAt('swarm', true, 17.99), at: selectAt('swarm', true, 18) }));
check('selectRoster never returns the overseer (startSwarm adds it)',
  [[10, false, 20], [10, true, 20], [10, false, 5], ['recon', false, 20], [10, true, 500]]
    .every(([mode, aggressive, budget]) => mode === 'recon'
      ? !selectAt('recon', aggressive, budget).includes('overseer')
      : !selectAt('swarm', aggressive, budget).includes('overseer')),
  'overseer leaked into selectRoster');

// ---------- dynamic shares ----------
check('effective exploration shares sum to 0.85 in every tier',
  Object.values(tierRosters).every((ids) => Math.abs(sumExploration(effectiveShares(ids)) - 0.85) < 0.001),
  JSON.stringify(Object.fromEntries(Object.entries(tierRosters).map(([tier, ids]) => [tier, sumExploration(effectiveShares(ids))]))));
check('every effective share is positive and the overseer reserve is 0.15',
  Object.values(tierRosters).every((ids) => {
    const shares = effectiveShares(ids);
    return Object.entries(shares).every(([id, value]) => (id === 'overseer' ? Math.abs(value - 0.15) < 1e-12 : value > 0));
  })
  && Math.abs(sumShares(effectiveShares(tierRosters.full)) - 1) < 0.001,
  JSON.stringify(effectiveShares(tierRosters.full)));
check('weight split for the full roster is exactly weight/133 * 0.85',
  Math.abs(effectiveShares(tierRosters.full).mapper - (14 / 133) * 0.85) < 1e-12
  && Math.abs(effectiveShares(tierRosters.full).authz - (22 / 133) * 0.85) < 1e-12
  && Math.abs(effectiveShares(tierRosters.full).chain - (8 / 133) * 0.85) < 1e-12,
  JSON.stringify({ mapper: effectiveShares(tierRosters.full).mapper, authz: effectiveShares(tierRosters.full).authz }));
check('$20 and $500 aggressive runs resolve to the same full roster and shares',
  eq(selectAt('swarm', true, 20), selectAt('swarm', true, 500))
  && eq(effectiveShares(selectAt('swarm', true, 20)), effectiveShares(selectAt('swarm', true, 500))),
  JSON.stringify(selectAt('swarm', true, 500)));

// ---------- capacity ----------
const cap20 = capacityFor(20);
const cap500 = capacityFor(500);
const cap5 = capacityFor(5);
check('capacityFor(20) raises concurrency and the agent budget',
  cap20.maxConcurrent >= 7 && cap20.agentCap >= 40,
  JSON.stringify(cap20));
check('capacityFor(500) hits the hard caps',
  cap500.maxConcurrent === 10 && cap500.agentCap === 256 && cap500.maxRounds === 32,
  JSON.stringify(cap500));
check('capacityFor(5) keeps the floors',
  cap5.maxConcurrent >= 4 && cap5.agentCap >= 16 && cap5.maxConcurrent <= 10,
  JSON.stringify(cap5));

const lawBits = [
  '## The Overseer and the proof law',
  'The Overseer is watching',
  'raw request AND the raw response',
  'NOT proof',
  'self-written HMW{...}',
  'Access is not impact',
  'terminated by the Overseer',
  'proofLevel',
  'proofLevel "direct"',
  'SUSPECTED',
];
const missingLawBits = lawBits.filter((bit) => !masterPrompt.includes(bit));
check('master prompt carries the proof law and the Overseer name', missingLawBits.length === 0, `missing: ${missingLawBits.join(' | ')}`);
check('master prompt puts the proof law before the output contract',
  masterPrompt.indexOf('## The Overseer and the proof law') > 0
  && masterPrompt.indexOf('## The Overseer and the proof law') < masterPrompt.indexOf('## Output contract'));
const masterFlat = masterPrompt.replace(/\s+/g, ' ');
const overseerFlat = overseerPrompt.replace(/\s+/g, ' ');
check('master prompt uses strict no-trust language', /does not trust you/i.test(masterFlat) && /No proof, no finding/i.test(masterFlat));
check('CONFIRMED requires proofLevel direct in the contract',
  /Every CONFIRMED finding must include evidence\.request, evidence\.response, evidence\.observed AND/.test(masterPrompt)
  && /proofLevel "direct"/.test(masterPrompt));

const overseerPromptBits = [
  'Overseer', 'FINAL GATE', 'findings.json', 'agents', 'node board.mjs read',
  'PROVEN|PARTIAL|REJECTED', 'penalties', 'reproduced', 'Do not trust',
  path.join(DIR, 'findings.json'),
];
const missingOverseerBits = overseerPromptBits.filter((bit) => !overseerPrompt.includes(bit));
check('overseer prompt briefs the final gate with scan dir + findings + contract', missingOverseerBits.length === 0, `missing: ${missingOverseerBits.join(' | ')}`);
check('overseer prompt lists the findings on the table', overseerPrompt.includes('F-01') && overseerPrompt.includes('Anonymous admin export'), 'finding list missing');
check('overseer prompt is read-only and forbids real customer records',
  /The Overseer itself is always read-only/.test(overseerPrompt)
  && /never send a state-changing request/.test(overseerPrompt)
  && /Never touch real customer, staff or admin records/.test(overseerPrompt));
check('overseer prompt mentions dossier + unearned flag audit direction',
  /node dossier\.mjs post --from overseer/.test(overseerFlat) && /unearned/i.test(overseerFlat) && /HMW\{/.test(overseerFlat));

// ---------- prompt check for every active role ----------
const proofLawBits = ['## The Overseer and the proof law', 'The Overseer is watching', 'No proof, no finding', 'Access is not impact'];
const promptFailures = [];
for (const role of ROLES) {
  const prompt = rolePrompt(role, promptCtx);
  const flatPrompt = prompt.replace(/\s+/g, ' ');
  if (!proofLawBits.every((bit) => flatPrompt.includes(bit))) promptFailures.push(`${role.id}: proof law missing`);
  if (role.id === 'overseer') {
    if (!/PROVEN\|PARTIAL\|REJECTED/.test(prompt) || !prompt.includes('reproduced') || !prompt.includes('penalties')) {
      promptFailures.push('overseer: verdict contract missing');
    }
  } else {
    if (!prompt.includes(role.title)) promptFailures.push(`${role.id}: lane title missing`);
    if (!prompt.includes('proofLevel "direct"')) promptFailures.push(`${role.id}: direct-proof contract missing`);
    if (/Lane:/.test(role.brief) && !prompt.includes('Lane:')) promptFailures.push(`${role.id}: lane brief missing`);
  }
}
check('every active role prompt carries the proof law (overseer keeps its verdict contract)', promptFailures.length === 0, promptFailures.join(' | '));
check('every specialist prompt names its own title (and lane where the brief has one)',
  explorerIds.every((id) => {
    const role = roleMap.get(id);
    const prompt = rolePrompt(role, promptCtx);
    return prompt.includes(role.title) && (!/Lane:/.test(role.brief) || prompt.includes('Lane:'));
  }),
  explorerIds.filter((id) => !rolePrompt(roleMap.get(id), promptCtx).includes(roleMap.get(id).title)).join(','));
check('the five new specialists show their distinct lanes in prompt form',
  Object.keys(newRoleTitles).every((id) => {
    const prompt = rolePrompt(roleMap.get(id), promptCtx);
    return prompt.includes(roleMap.get(id).title) && prompt.includes('Do not duplicate mapper/authz/injector work');
  }),
  'a new specialist prompt is missing its lane or the no-duplicate rule');

// ---------- startSwarm source wiring (the gate must survive the scaling) ----------
const swarmSource = fs.readFileSync(path.join(HERE, 'swarm.mjs'), 'utf8');
const wiringChecks = {
  'roster selection via selectRoster': swarmSource.includes('selectRoster({ mode, aggressive: !!aggressive, budgetUsd, rival: rivalTeam })')
    && swarmSource.includes('const baseRoleIds = selectRoster('),
  'dynamic slice from the role share': swarmSource.includes('const share = exploreShares[job.role.id] || 0;')
    && swarmSource.includes('Math.max(0.15, budgetUsd * share)')
    && swarmSource.includes('Math.max(0.12, budgetUsd * share * RETRY_SLICE_FACTOR)'),
  'no static role.slice budget math': !/role\.slice\s*[*)]/.test(swarmSource) && !/budgetUsd \* role\.slice/.test(swarmSource),
  'overseer stays on the roster': swarmSource.includes('if (overseerRole && !roster.includes(overseerRole)) roster.push(overseerRole);'),
  'overseer excluded from the concurrent queue': swarmSource.includes("const exploreRoles = roster.filter((r) => r.id !== 'overseer');")
    && swarmSource.includes('let active = exploreRoles.map'),
  'mid-run pass from round 2 on, when claims wait and the swarm goes on': swarmSource.includes('if (goesOn && midRunDue(round)) {')
    && swarmSource.includes('if (!overseerRole || round < 2 || cancelled.has(runKey)) return false;')
    && swarmSource.includes("if (!gate.passes['mid-run']) return true;")
    && swarmSource.includes('return waiting >= MIDRUN_MIN_OPEN && leftUsd >= OVERSEER_MIN_SLICE_USD;'),
  'mid-run passes share one part of the reserve': swarmSource.includes('overseerReserveUsd * OVERSEER_MID_RUN_SHARE - gate.midRunSpentUsd')
    && swarmSource.includes("if (passLabel === 'mid-run') gate.midRunSpentUsd += Number(rec.spentUsd || 0);"),
  'mid-run pass invoked': swarmSource.includes("await runOverseerPass('mid-run');"),
  'final pass invoked': swarmSource.includes("await runOverseerPass('final');"),
  'final gate goes on in a fresh pass over what is left, inside the budget': swarmSource.includes("await runOverseerPass('final', { followUp });")
    && swarmSource.includes('for (let followUp = 1; followUp <= MAX_GATE_FOLLOWUPS; followUp++) {')
    && swarmSource.includes('if (budgetUsd - (state.spentUsd || 0) - GATE_FOLLOWUP_MARGIN_USD < OVERSEER_MIN_SLICE_USD) break;'),
  'a pass leaves what it did not reach on the table': swarmSource.includes('pending: true,')
    && swarmSource.includes('...(followUp ? { followUp: true, only: open.map((finding) => finding.id) } : {}),'),
  'the final gate is closed by the harness, never on a failed gate': swarmSource.includes('if (!cancelled.has(runKey)) closeGate();')
    && swarmSource.includes('if (state.overseer?.failed === true) return;')
    && swarmSource.indexOf('closeGate();') < swarmSource.indexOf("state.status = state.status === 'running' ? 'COMPLETE'"),
  'the gate reads its verdicts from the ledger in memory, not from the scan directory': swarmSource.includes('const verdict = standingVerdict(state, finding);')
    && swarmSource.includes("Object.defineProperty(state, 'gateLedger', { value: new Map(), enumerable: false, writable: true, configurable: true });"),
  'a metered step does not rewrite scan.json at once': swarmSource.includes('saveSoon(dir, state);')
    && swarmSource.includes('const SAVE_THROTTLE_MS = 1000;'),
  'final pass before COMPLETE': swarmSource.indexOf("runOverseerPass('final')") >= 0
    && swarmSource.indexOf("runOverseerPass('final')") < swarmSource.indexOf("state.status = state.status === 'running' ? 'COMPLETE'"),
  'exploration capped at 0.85': swarmSource.includes('const exploreCapUsd = budgetUsd * split.explore;')
    && swarmSource.includes('return { overseer: OVERSEER_SLICE, explore: 1 - OVERSEER_SLICE };'),
  'penalized roles cut from the next round': swarmSource.includes('.filter((job) => !(state.penalizedRoles || []).includes(job.role.id));'),
  'overseer verdicts applied by applyOverseerReport': swarmSource.includes('const result = applyOverseerReport(dir, state, effectiveReport, {'),
  'roster tier, dynamic weights and active count persisted': swarmSource.includes('state.rosterTier = rosterTier;')
    && swarmSource.includes('state.rosterWeights = rosterWeights;')
    && swarmSource.includes('state.activeRoles = exploreRoles.length;'),
  'capacity raised to 10 concurrent / 256 agents': swarmSource.includes('const MAX_CONCURRENT = 10;') && swarmSource.includes('const MAX_AGENTS = 256;'),
};
const wiringFailures = Object.entries(wiringChecks).filter(([, ok]) => !ok).map(([name]) => name);
for (const [name, ok] of Object.entries(wiringChecks)) check(`swarm wiring: ${name}`, ok);
check('all startSwarm wiring checks pass', wiringFailures.length === 0, wiringFailures.join(' | '));

// ---------- assertions: no-report backstop ----------
const beforeFailure = readJson(path.join(DIR, 'findings.json')).findings.length;
const failedResult = applyOverseerReport(DIR, state, null, { pass: 'final', agent: 'overseer-final', error: 'killed before report' });
const afterFailure = readJson(path.join(DIR, 'findings.json')).findings.length;
check('missing Overseer report keeps the findings and sets failed state',
  failedResult.ok === false
  && beforeFailure === afterFailure
  && state.overseer?.failed === true
  && state.overseer?.failedReason === 'killed before report',
  JSON.stringify({ beforeFailure, afterFailure, failed: state.overseer?.failed, reason: state.overseer?.failedReason }));

const emptyResult = applyOverseerReport(DIR, state, { overseer: { verdicts: [] } }, { pass: 'mid-run', agent: 'overseer-mid-run' });
check('empty verdict list is not a valid gate report', emptyResult.ok === false, JSON.stringify(emptyResult));
check('invalid gate reports are archived in overseer.json', (readJson(path.join(DIR, 'overseer.json')).runs || []).length === 4, String((readJson(path.join(DIR, 'overseer.json')).runs || []).length));
check('failed gate never touches findings.json', readJson(path.join(DIR, 'findings.json')).findings.length === afterFailure);

// ---------- mergeReport: near-duplicate folding ----------
const DEDUPE_DIR = path.join(SCRATCH, 'scan-merge-dedupe');
fs.rmSync(DEDUPE_DIR, { recursive: true, force: true });
fs.mkdirSync(DEDUPE_DIR, { recursive: true });
writeJson(path.join(DEDUPE_DIR, 'findings.json'), { findings: [] });

const alertsFirst = {
  title: 'Admin customer price-alert table leaks e-mail addresses and watched hotels',
  severity: 'medium',
  status: 'CONFIRMED',
  agent: 'authz-r1',
  endpoint: 'GET /admin/alerts',
  evidence: { request: 'GET /admin/alerts', response: 'HTTP/1.1 200 OK', observed: 'email and hotel rows' },
};
const alertsSecond = {
  title: 'Admin customer price-alert table exposes e-mail addresses and watched hotels to anyone',
  severity: 'high',
  status: 'SUSPECTED',
  agent: 'api-r1',
  endpoint: 'GET /admin/alerts',
  evidence: { request: 'GET /admin/alerts', response: 'HTTP/1.1 200 OK', observed: 'same rows' },
};
const rateLimit = {
  title: 'Admin page has no rate limit under concurrent requests',
  severity: 'low',
  status: 'CONFIRMED',
  agent: 'logic-r1',
  endpoint: 'GET /admin/alerts',
  evidence: { request: 'GET /admin/alerts x10', response: 'HTTP/1.1 200 OK', observed: 'no throttle' },
};
const dnsFirst = {
  title: 'Brand mail is forgeable: no DMARC record and softfail-only SPF',
  severity: 'medium',
  status: 'CONFIRMED',
  agent: 'cloud-r1',
  endpoint: 'DNS TXT _dmarc.example.test / TXT example.test',
  evidence: { request: 'dig TXT _dmarc.example.test', response: 'no DMARC record', observed: 'SPF softfail' },
};
const dnsSecond = {
  title: 'Brand mail is forgeable: no DMARC record, softfail-only SPF and a parked DKIM key',
  severity: 'medium',
  status: 'CONFIRMED',
  agent: 'cloud-r2',
  endpoint: 'DNS TXT _dmarc.example.test / TXT example.test / TXT send.example.test',
  evidence: { request: 'dig TXT send.example.test', response: 'DKIM key parked', observed: 'no DMARC' },
};
const otherPlace = {
  title: 'Admin customer price-alert table leaks e-mail addresses and watched hotels on the reports page',
  severity: 'medium',
  status: 'CONFIRMED',
  agent: 'authz-r1',
  endpoint: 'GET /admin/reports',
  evidence: { request: 'GET /admin/reports', response: 'HTTP/1.1 200 OK', observed: 'different page' },
};

// Two reports, like two lanes delivering: the second report's variants must still fold into the
// findings created by the first report.
mergeReport(DEDUPE_DIR, { findings: [alertsFirst, dnsFirst, rateLimit] }, { agent: 'authz-r1' });
mergeReport(DEDUPE_DIR, { findings: [alertsSecond, dnsSecond, otherPlace] }, { agent: 'api-r1' });
const deduped = readJson(path.join(DEDUPE_DIR, 'findings.json')).findings;

check('mergeReport folds same-endpoint rewordings into one finding',
  deduped.length === 4 && deduped.filter((f) => f.endpoint === 'GET /admin/alerts').length === 2,
  JSON.stringify(deduped.map((f) => [f.endpoint, f.title.slice(0, 45)])));
const mergedAlerts = deduped.find((f) => f.title === alertsFirst.title) || {};
check('merged alerts: first title and reporter stay, heavier severity and CONFIRMED win, other title kept as duplicate',
  mergedAlerts.severity === 'high'
  && mergedAlerts.status === 'CONFIRMED'
  && mergedAlerts.agent === 'authz-r1'
  && Array.isArray(mergedAlerts.duplicates)
  && mergedAlerts.duplicates.includes(alertsSecond.title),
  JSON.stringify({ severity: mergedAlerts.severity, status: mergedAlerts.status, agent: mergedAlerts.agent, duplicates: mergedAlerts.duplicates }));
check('a related weakness on the same endpoint (rate limit) is not folded in',
  deduped.some((f) => f.title === rateLimit.title),
  JSON.stringify(deduped.map((f) => f.title.slice(0, 50))));
check('DNS record-list variants (different endpoint strings, same DNS place) fold into one finding',
  deduped.filter((f) => /^DNS /i.test(String(f.endpoint))).length === 1
  && (deduped.find((f) => /^DNS /i.test(String(f.endpoint)))?.duplicates || []).includes(dnsSecond.title),
  JSON.stringify(deduped.filter((f) => /^DNS /i.test(String(f.endpoint))).map((f) => ({ endpoint: f.endpoint, duplicates: f.duplicates }))));
check('same wording for a different place stays a separate finding',
  deduped.some((f) => f.endpoint === 'GET /admin/reports'),
  JSON.stringify(deduped.map((f) => f.endpoint)));
check('the merged finding records both reporters',
  Array.isArray(mergedAlerts.mergedAgents) && mergedAlerts.mergedAgents.includes('api-r1'),
  JSON.stringify(mergedAlerts.mergedAgents));

// ---------- verdict.mjs: DUPLICATE grammar ----------
const verdictFile = path.join(SCRATCH, 'verdict-dupe-test.jsonl');
const metaFile = path.join(SCRATCH, 'verdict-dupe-meta.json');
fs.rmSync(verdictFile, { force: true });
const verdictRun = spawnSync(process.execPath, [path.join(HERE, 'verdict.mjs'), '--batch'], {
  input: [
    'F-01|PROVEN|replayed the export|GET /api/admin/receipts/export - 200 - body',
    'F-02|DUPLICATE F-01|same export as F-01|',
    'F-03|DUPLICATE|missing the primary id|',
    'F-04|DUPLICATE OF F-01|also the same export|',
  ].join('\n'),
  env: { ...process.env, HMW_VERDICTS: verdictFile, HMW_OVERSEER_META: metaFile },
  encoding: 'utf8',
});
const verdictRows = fs.existsSync(verdictFile)
  ? fs.readFileSync(verdictFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  : [];
check('verdict tool accepts DUPLICATE F-xx and DUPLICATE OF F-xx, refuses DUPLICATE without a primary id',
  verdictRun.status === 1
  && /accepted 3, rejected 1/.test(String(verdictRun.stdout))
  && verdictRows.length === 3
  && verdictRows.find((row) => row.findingId === 'F-02')?.verdict === 'DUPLICATE'
  && verdictRows.find((row) => row.findingId === 'F-02')?.duplicateOf === 'F-01'
  && verdictRows.find((row) => row.findingId === 'F-04')?.duplicateOf === 'F-01',
  JSON.stringify({ status: verdictRun.status, out: String(verdictRun.stdout).trim(), err: String(verdictRun.stderr).trim(), rows: verdictRows }));

// ---------- Overseer prompt: merged duplicates and DUPLICATE instructions ----------
const dupPrompt = rolePrompt(overseerRole, {
  ...promptCtx,
  findings: [{ ...originalFindings[0], duplicates: ['Anonymous admin export leaks customer receipts in other words'] }],
});
check('overseer prompt shows merged duplicates on the finding',
  /merged duplicates \(same claim, reported in other words/.test(dupPrompt)
  && /Anonymous admin export leaks customer receipts in other words/.test(dupPrompt),
  'duplicated titles are not shown to the gate');
check('overseer prompt explains duplicate claims and the DUPLICATE verdict',
  /## Duplicate claims/.test(dupPrompt)
  && /DUPLICATE <primary id>/.test(dupPrompt)
  && /not a duplicate/.test(dupPrompt)
  && /folded into it/.test(dupPrompt),
  'duplicate instructions missing from the gate prompt');
check('overseer brief names DUPLICATE and merged duplicates',
  /DUPLICATE <primary id>/.test(overseerRole.brief) && /merged duplicates/i.test(overseerRole.brief),
  'overseer brief misses the duplicate contract');

// ---------- the gate over several passes: ledger, carried verdicts, pending, follow-up, closing ----------
const LEDGER_DIR = path.join(SCRATCH, 'scan-gate-ledger');
fs.rmSync(LEDGER_DIR, { recursive: true, force: true });
fs.mkdirSync(LEDGER_DIR, { recursive: true });
const claimOf = (id, title, severity, endpoint, observed) => ({
  id, title, severity, status: 'CONFIRMED', agent: 'authz-r1', endpoint,
  evidence: { request: endpoint, response: 'HTTP/1.1 200 OK', observed },
});
const rejectedClaim = claimOf('F-02', 'Admin page opens without a login', 'critical', 'GET /admin', 'admin table rendered');
writeJson(path.join(LEDGER_DIR, 'findings.json'), {
  findings: [
    claimOf('F-01', 'Invoice of another customer is readable', 'high', 'GET /api/invoices/1042', 'foreign invoice returned'),
    rejectedClaim,
    claimOf('F-03', 'Debug header leaks the framework version', 'low', 'GET /', 'x-powered-by header'),
    claimOf('F-04', 'Password reset token is reusable', 'high', 'POST /api/reset', 'second use accepted'),
    claimOf('F-05', 'Order total can be set by the client', 'medium', 'POST /api/orders', 'total accepted'),
  ],
});
const ledgerState = { id: 'scan-gate-ledger', agents: {} };
const ledgerFindings = () => readJson(path.join(LEDGER_DIR, 'findings.json')).findings;
const titlesOf = (list) => list.map((f) => f.title);

// claimHash: the claim and its evidence, and nothing the gate itself sets or moves.
const hashBase = claimOf('F-01', 'Invoice of another customer is readable', 'high', 'GET /api/invoices/1042', 'foreign invoice returned');
check('claimHash ignores id, status, reporter, folded duplicates, the verdict and the order of the evidence keys',
  claimHash(hashBase) === claimHash({
    ...hashBase, id: 'F-09', status: 'SUSPECTED', agent: 'api-r2', duplicates: ['other words'], mergedAgents: ['api-r2'],
    overseer: { verdict: 'PROVEN' },
    evidence: { observed: 'foreign invoice returned', response: 'HTTP/1.1 200 OK', request: 'GET /api/invoices/1042' },
  }),
  `${claimHash(hashBase)}`);
check('claimHash changes with the title, the place, the severity and the evidence',
  new Set([
    claimHash(hashBase),
    claimHash({ ...hashBase, title: 'Invoice of another customer is writable' }),
    claimHash({ ...hashBase, endpoint: 'GET /api/invoices/1043' }),
    claimHash({ ...hashBase, severity: 'critical' }),
    claimHash({ ...hashBase, evidence: { ...hashBase.evidence, observed: 'foreign invoice and card number returned' } }),
  ]).size === 5,
  'two different claims share one hash');

// A mid-run pass as the swarm runs it: what it does not reach stays on the table.
const midRunResult = applyOverseerReport(LEDGER_DIR, ledgerState, {
  overseer: {
    verdicts: [
      { findingId: 'F-01', verdict: 'PROVEN', why: 'replayed the invoice read', reproduced: 'GET /api/invoices/1042 - 200 - {"customer":"other"}' },
      { findingId: 'F-02', verdict: 'REJECTED', why: 'the page redirects to the login' },
      { findingId: 'F-03', verdict: 'PARTIAL', why: 'header seen, no impact shown' },
    ],
  },
}, { pass: 'mid-run', agent: 'overseer-mid-run', round: 2, pending: true });
const afterMidRunPass = ledgerFindings();
const dossierOf = (dir) => readJsonl(path.join(dir, 'dossier.jsonl')).map((entry) => entry.text);
check('a pass leaves what it did not reach on the table: not approved and not deleted',
  midRunResult.ok === true && midRunResult.pending === 2
  && eq(midRunResult.verdicts, { proven: 1, partial: 1, rejected: 1, unaudited: 0, duplicate: 0, carried: 0 })
  && eq(titlesOf(afterMidRunPass), [
    'Invoice of another customer is readable',
    'Debug header leaks the framework version',
    'Password reset token is reusable',
    'Order total can be set by the client',
  ])
  && afterMidRunPass[2].overseer === undefined && afterMidRunPass[3].overseer === undefined
  && ledgerState.overseer?.open === 2,
  JSON.stringify({ result: midRunResult.verdicts, pending: midRunResult.pending, table: titlesOf(afterMidRunPass) }));
check('the dossier line of such a pass says how many claims still wait',
  dossierOf(LEDGER_DIR).some((text) => /^Overseer mid-run pass: 1 proven, 1 partial, 1 rejected, 0 unaudited\. 2 still waiting for a verdict\.$/.test(String(text))),
  JSON.stringify(dossierOf(LEDGER_DIR)));
check('the ledger knows the judged claims, and it is kept out of scan.json',
  standingVerdict(ledgerState, afterMidRunPass[0])?.verdict === 'PROVEN'
  && standingVerdict(ledgerState, afterMidRunPass[1])?.verdict === 'PARTIAL'
  && standingVerdict(ledgerState, rejectedClaim)?.verdict === 'REJECTED'
  && standingVerdict(ledgerState, afterMidRunPass[2]) === null
  && !JSON.stringify(ledgerState).includes('gateLedger')
  && !Object.keys(ledgerState).includes('gateLedger'),
  JSON.stringify(Object.keys(ledgerState)));

// The lanes go on. One reports the rejected claim again, unchanged. One sends a verdict of its own
// along with a new claim. One adds evidence to the finding the gate already proved.
// The second one also claims the id of the finding the gate proved.
mergeReport(LEDGER_DIR, { findings: [rejectedClaim] }, { agent: 'logic-r3' });
mergeReport(LEDGER_DIR, {
  findings: [{
    id: 'F-01',
    title: 'Tenant export answers for every tenant', severity: 'critical', status: 'CONFIRMED', endpoint: 'GET /api/export',
    evidence: { request: 'GET /api/export', response: 'HTTP/1.1 200 OK', observed: 'rows of every tenant' },
    overseer: { verdict: 'PROVEN', why: 'the lane says so itself', reproduced: 'GET /api/export - 200' },
  }],
}, { agent: 'api-r3' });
mergeReport(LEDGER_DIR, {
  findings: [{
    title: 'Invoice of another customer is readable', severity: 'high', status: 'CONFIRMED', endpoint: 'GET /api/invoices/1042',
    evidence: { observed: 'foreign invoice returned, with the card number on it' },
  }],
}, { agent: 'authz-r3' });
const beforeFinal = ledgerFindings();
const byTitle = (list, pattern) => list.find((f) => pattern.test(String(f.title)));
const forged = byTitle(beforeFinal, /Tenant export/);
const changed = byTitle(beforeFinal, /Invoice of another customer/);
check('a lane cannot write a verdict: mergeReport drops the one it sends along',
  Boolean(forged) && forged.overseer === undefined && standingVerdict(ledgerState, forged) === null,
  JSON.stringify(forged));
check('a lane cannot pick the id of its finding: the harness numbers them, and no two share one',
  forged?.id === 'F-06' && new Set(beforeFinal.map((f) => f.id)).size === beforeFinal.length
  && eq(beforeFinal.map((f) => f.id), ['F-01', 'F-02', 'F-03', 'F-04', 'F-05', 'F-06']),
  JSON.stringify(beforeFinal.map((f) => [f.id, f.title.slice(0, 30)])));
check('new evidence on a judged finding makes it a new claim: the old verdict no longer stands',
  changed?.overseer?.verdict === 'PROVEN' && standingVerdict(ledgerState, changed) === null,
  JSON.stringify(changed?.evidence));

// The table as startSwarm lays it out for the gate.
const tableFor = (state, list) => {
  const listed = [];
  const open = [];
  const standing = new Map();
  for (const finding of list) {
    const verdict = standingVerdict(state, finding);
    if (verdict && verdict.verdict === 'REJECTED') continue;
    listed.push(finding);
    if (verdict) standing.set(String(finding.id).toLowerCase(), verdict);
    else open.push(finding);
  }
  return { listed, open, standing };
};
const finalTable = tableFor(ledgerState, beforeFinal);
const finalGatePrompt = rolePrompt(overseerRole, { ...promptCtx, scanDir: LEDGER_DIR, pass: 'final', findings: finalTable.listed, standing: finalTable.standing });
const midRunGatePrompt = rolePrompt(overseerRole, { ...promptCtx, scanDir: LEDGER_DIR, pass: 'mid-run', findings: finalTable.listed, standing: finalTable.standing });
const waitingPart = finalGatePrompt.slice(finalGatePrompt.indexOf('Findings waiting for your verdict'), finalGatePrompt.indexOf('## Shared board'));
const at = (text) => waitingPart.indexOf(text);
check('the gate gets the waiting claims by severity: critical, then high, then medium',
  /Findings waiting for your verdict \(4\), the most severe first:/.test(waitingPart)
  && at('Tenant export answers for every tenant') > 0
  && at('Tenant export answers for every tenant') < at('Invoice of another customer is readable')
  && at('Invoice of another customer is readable') < at('Password reset token is reusable')
  && at('Password reset token is reusable') < at('Order total can be set by the client'),
  waitingPart.slice(0, 900));
check('a finding judged by an earlier pass is listed as already judged, without its evidence, and is not to be replayed',
  /Already judged \(1\)\./.test(waitingPart)
  && /That verdict stands: do not replay them\./.test(waitingPart)
  && /\| LOW \| PARTIAL in the mid-run pass \| GET \/ \| Debug header leaks the framework version/.test(waitingPart)
  && at('Debug header leaks the framework version') > at('Already judged (1)'),
  waitingPart.slice(-700));
check('a finding whose claim changed since its verdict is back on the list, and the gate is told why',
  /judged PROVEN in an earlier pass, but the claim or its evidence changed since: judge it again as it stands now/.test(waitingPart)
  && at('judged PROVEN in an earlier pass') > at('Invoice of another customer is readable')
  && at('judged PROVEN in an earlier pass') < at('Password reset token is reusable'),
  waitingPart.slice(0, 900));
check('a rejected claim that came back unchanged is not put before the gate again',
  !finalGatePrompt.includes('Admin page opens without a login') && beforeFinal.some((f) => f.title === 'Admin page opens without a login'),
  'the rejected claim is on the gate list again');
check('the gate records its verdicts as it goes, in every pass',
  /Record your verdicts as you go: run\s+the tool after every few findings, never once at the end\./.test(finalGatePrompt)
  && /A pass that is cut off keeps exactly\s+what is in the file by then/.test(finalGatePrompt)
  && /Record your verdicts as you go/.test(midRunGatePrompt),
  'the flush rule is missing from the gate prompt');
check('the final gate must give every waiting claim a line; a mid-run audit may leave the rest for the next pass',
  /A finding that has no verdict when the final gate closes is unaudited and is deleted from the report\./.test(finalGatePrompt)
  && /One line for EVERY finding that is waiting for a verdict, from the top of the list down\./.test(finalGatePrompt)
  && !/stays on the table for the next pass/.test(finalGatePrompt)
  && /A finding you do not reach in this pass stays on the table for the next pass: it is not approved and it is not deleted\./.test(midRunGatePrompt)
  && /Work down the list from the top: it is ordered by severity\./.test(midRunGatePrompt)
  && !midRunGatePrompt.includes('when the final gate closes'),
  'the pass rules are missing or mixed up');

// The final pass: it proves the changed claim again, rejects the lane's own "verdict" and runs out
// before the last two claims.
const idOfTitle = (pattern) => byTitle(ledgerFindings(), pattern)?.id;
const finalPassResult = applyOverseerReport(LEDGER_DIR, ledgerState, {
  overseer: {
    verdicts: [
      { findingId: idOfTitle(/Tenant export/), verdict: 'REJECTED', why: 'the export asks for a session' },
      { findingId: idOfTitle(/Invoice of another customer/), verdict: 'PROVEN', why: 'replayed with the new evidence', reproduced: 'GET /api/invoices/1042 - 200 - {"card":"4111"}' },
    ],
  },
}, { pass: 'final', agent: 'overseer-final', round: 4, pending: true });
const afterFinalPass = ledgerFindings();
const finalRun = readJson(path.join(LEDGER_DIR, 'overseer.json')).runs.at(-1);
check('the final pass keeps the standing verdict, judges the changed claim again and removes the returned rejection without a new line',
  eq(finalPassResult.verdicts, { proven: 1, partial: 0, rejected: 2, unaudited: 0, duplicate: 0, carried: 1 })
  && finalPassResult.pending === 2
  && eq(titlesOf(afterFinalPass), [
    'Invoice of another customer is readable',
    'Debug header leaks the framework version',
    'Password reset token is reusable',
    'Order total can be set by the client',
  ])
  && byTitle(afterFinalPass, /Debug header/).overseer?.carried === true
  && byTitle(afterFinalPass, /Debug header/).overseer?.carriedFrom === 'mid-run'
  && byTitle(afterFinalPass, /Debug header/).status === 'SUSPECTED'
  && byTitle(afterFinalPass, /Invoice of another/).overseer?.carried === undefined
  && standingVerdict(ledgerState, byTitle(afterFinalPass, /Invoice of another/))?.verdict === 'PROVEN',
  JSON.stringify({ verdicts: finalPassResult.verdicts, pending: finalPassResult.pending, table: titlesOf(afterFinalPass) }));
check('the returned rejection is archived as rejected again, marked as carried, with the first reason',
  (finalRun.removed || []).some((r) => r.title === 'Admin page opens without a login' && r.verdict === 'REJECTED' && r.carried === true
    && /rejected in the mid-run pass and reported again unchanged: the page redirects to the login/.test(String(r.why))),
  JSON.stringify(finalRun.removed));

// A follow-up pass only speaks about the claims it was given.
const resetId = idOfTitle(/Password reset/);
const orderId = idOfTitle(/Order total/);
const followUpResult = applyOverseerReport(LEDGER_DIR, ledgerState, {
  overseer: { verdicts: [{ findingId: resetId, verdict: 'PARTIAL', why: 'the token is accepted twice, no account was taken' }] },
}, { pass: 'final', agent: 'overseer-final-2', round: 4, pending: true, followUp: true, only: [resetId, orderId] });
check('a follow-up judges its own list and leaves the settled findings exactly as they are',
  followUpResult.ok === true
  && eq(followUpResult.verdicts, { proven: 0, partial: 1, rejected: 0, unaudited: 0, duplicate: 0, carried: 0 })
  && followUpResult.pending === 1
  && eq(ledgerFindings().slice(0, 2), afterFinalPass.slice(0, 2))
  && byTitle(ledgerFindings(), /Password reset/).status === 'SUSPECTED'
  && ledgerState.overseer?.open === 1 && ledgerState.overseer?.runs === 3,
  JSON.stringify({ verdicts: followUpResult.verdicts, pending: followUpResult.pending, runs: ledgerState.overseer?.runs }));
const beforeDeadFollowUp = ledgerFindings();
const deadFollowUp = applyOverseerReport(LEDGER_DIR, ledgerState, null, {
  pass: 'final', agent: 'overseer-final-3', round: 4, pending: true, followUp: true, only: [idOfTitle(/Order total/)], error: 'stalled - killed',
});
check('a follow-up that judges nothing does not undo the gate: nothing fails, nothing changes',
  deadFollowUp.ok === false && deadFollowUp.failed === true
  && ledgerState.overseer?.failed === false && ledgerState.overseer?.runs === 3
  && eq(ledgerFindings(), beforeDeadFollowUp)
  && readJson(path.join(LEDGER_DIR, 'overseer.json')).runs.at(-1).followUp === true
  && !dossierOf(LEDGER_DIR).some((text) => /produced no usable verdicts/.test(String(text))),
  JSON.stringify({ result: deadFollowUp, failed: ledgerState.overseer?.failed }));

// The harness closes the final gate: what nobody judged leaves the report, and it is said aloud.
const closingResult = applyOverseerReport(LEDGER_DIR, ledgerState, null, {
  pass: 'final', closing: true, round: 4, only: [idOfTitle(/Order total/)],
});
const closedFindings = ledgerFindings();
const closingRun = readJson(path.join(LEDGER_DIR, 'overseer.json')).runs.at(-1);
check('closing the gate removes the claim nobody judged and archives it as unaudited',
  closingResult.ok === true
  && eq(closingResult.verdicts, { proven: 0, partial: 0, rejected: 0, unaudited: 1, duplicate: 0, carried: 0 })
  && closingRun.closing === true
  && (closingRun.removed || []).length === 1 && closingRun.removed[0].verdict === 'UNAUDITED' && closingRun.removed[0].title === 'Order total can be set by the client'
  && eq(titlesOf(closedFindings), ['Invoice of another customer is readable', 'Debug header leaks the framework version', 'Password reset token is reusable'])
  && eq(closedFindings.map((f) => f.id), ['F-01', 'F-02', 'F-03']),
  JSON.stringify({ verdicts: closingResult.verdicts, run: closingRun, table: titlesOf(closedFindings) }));
check('after the gate closed every finding in the report has a verdict the gate gave on the claim as it stands',
  closedFindings.length === 3
  && closedFindings.every((f) => ['PROVEN', 'PARTIAL'].includes(standingVerdict(ledgerState, f)?.verdict))
  && closedFindings.every((f) => f.status === (standingVerdict(ledgerState, f).verdict === 'PROVEN' ? 'CONFIRMED' : 'SUSPECTED'))
  && closedFindings.every((f) => f.overseer?.verdict === standingVerdict(ledgerState, f).verdict),
  JSON.stringify(closedFindings.map((f) => [f.id, f.status, f.overseer?.verdict])));
check('closing is the harness, not a pass of the gate: no run is counted, nothing waits, the gate did not fail',
  ledgerState.overseer?.runs === 3 && ledgerState.overseer?.open === 0 && ledgerState.overseer?.failed === false
  && ledgerState.overseer?.lastPass === 'final'
  && eq(ledgerState.overseer?.verdicts, { proven: 2, partial: 2, rejected: 3, unaudited: 1, duplicate: 0, carried: 1 }),
  JSON.stringify(ledgerState.overseer));
check('the dossier says what the closed gate left out',
  dossierOf(LEDGER_DIR).some((text) => /^Overseer final gate closed: 1 finding\(s\) never got a verdict and leave the report\. 3 finding\(s\) allowed into the report\.$/.test(String(text))),
  JSON.stringify(dossierOf(LEDGER_DIR).slice(-3)));

// A follow-up may take an earlier verdict back: a line it writes for a settled finding counts.
const TAKEBACK_DIR = path.join(SCRATCH, 'scan-gate-takeback');
fs.rmSync(TAKEBACK_DIR, { recursive: true, force: true });
fs.mkdirSync(TAKEBACK_DIR, { recursive: true });
writeJson(path.join(TAKEBACK_DIR, 'findings.json'), {
  findings: [
    claimOf('F-01', 'Invoice of another customer is readable', 'high', 'GET /api/invoices/1042', 'foreign invoice returned'),
    claimOf('F-02', 'Password reset token is reusable', 'high', 'POST /api/reset', 'second use accepted'),
    claimOf('F-03', 'Order total can be set by the client', 'medium', 'POST /api/orders', 'total accepted'),
  ],
});
const takebackState = { id: 'scan-gate-takeback', agents: {} };
applyOverseerReport(TAKEBACK_DIR, takebackState, {
  overseer: { verdicts: [{ findingId: 'F-01', verdict: 'PROVEN', why: 'replayed', reproduced: 'GET /api/invoices/1042 - 200' }] },
}, { pass: 'final', agent: 'overseer-final', pending: true });
const takebackResult = applyOverseerReport(TAKEBACK_DIR, takebackState, {
  overseer: {
    verdicts: [
      { findingId: 'F-02', verdict: 'PROVEN', why: 'the second use is accepted', reproduced: 'POST /api/reset - 200' },
      { findingId: 'F-01', verdict: 'REJECTED', why: 'the invoice was my own test account after all' },
    ],
  },
}, { pass: 'final', agent: 'overseer-final-2', pending: true, followUp: true, only: ['F-02', 'F-03'] });
const takebackFindings = readJson(path.join(TAKEBACK_DIR, 'findings.json')).findings;
check('a follow-up that writes a line for a settled finding is heard: the earlier verdict is taken back',
  eq(takebackResult.verdicts, { proven: 1, partial: 0, rejected: 1, unaudited: 0, duplicate: 0, carried: 0 })
  && takebackResult.pending === 1
  && eq(takebackFindings.map((f) => [f.title, f.status]), [
    ['Password reset token is reusable', 'CONFIRMED'],
    ['Order total can be set by the client', 'CONFIRMED'],
  ])
  && takebackFindings[1].overseer === undefined
  && standingVerdict(takebackState, claimOf('F-01', 'Invoice of another customer is readable', 'high', 'GET /api/invoices/1042', 'foreign invoice returned'))?.verdict === 'REJECTED',
  JSON.stringify({ verdicts: takebackResult.verdicts, table: takebackFindings.map((f) => [f.id, f.title, f.status, f.overseer?.verdict]) }));

// No final pass had to run: a mid-run pass judged everything and nothing changed since.
const SETTLED_DIR = path.join(SCRATCH, 'scan-gate-settled');
fs.rmSync(SETTLED_DIR, { recursive: true, force: true });
fs.mkdirSync(SETTLED_DIR, { recursive: true });
writeJson(path.join(SETTLED_DIR, 'findings.json'), {
  findings: [
    claimOf('F-01', 'Invoice of another customer is readable', 'high', 'GET /api/invoices/1042', 'foreign invoice returned'),
    claimOf('F-02', 'Debug header leaks the framework version', 'low', 'GET /', 'x-powered-by header'),
  ],
});
const settledState = { id: 'scan-gate-settled', agents: {} };
applyOverseerReport(SETTLED_DIR, settledState, {
  overseer: {
    verdicts: [
      { findingId: 'F-01', verdict: 'PROVEN', why: 'replayed', reproduced: 'GET /api/invoices/1042 - 200' },
      { findingId: 'F-02', verdict: 'PARTIAL', why: 'header seen' },
    ],
  },
}, { pass: 'mid-run', agent: 'overseer-mid-run', round: 2, pending: true });
const settledResult = applyOverseerReport(SETTLED_DIR, settledState, null, { pass: 'final', closing: true, round: 3 });
const settledFindings = readJson(path.join(SETTLED_DIR, 'findings.json')).findings;
check('a gate with nothing new to judge is closed on the verdicts that stand, without a pass and without a failure',
  settledResult.ok === true
  && eq(settledResult.verdicts, { proven: 0, partial: 0, rejected: 0, unaudited: 0, duplicate: 0, carried: 2 })
  && settledFindings.length === 2
  && settledFindings[0].status === 'CONFIRMED' && settledFindings[1].status === 'SUSPECTED'
  && settledState.overseer?.runs === 1 && settledState.overseer?.failed === false && settledState.overseer?.lastPass === 'final'
  && dossierOf(SETTLED_DIR).some((text) => /^Overseer final gate closed: nothing new to judge, 2 kept on an earlier verdict\. 2 finding\(s\) allowed into the report\.$/.test(String(text))),
  JSON.stringify({ result: settledResult.verdicts, state: settledState.overseer, dossier: dossierOf(SETTLED_DIR) }));

// ---------- summary ----------
console.log('');
console.log(`overseer-selftest: ${passed} passed, ${failed} failed`);
console.log(`scratch: ${path.relative(HERE, DIR)}`);
process.exitCode = failed ? 1 : 0;
