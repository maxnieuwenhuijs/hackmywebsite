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
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { applyOverseerReport, capacityFor, mergeReport, rolePrompt, ROLES, selectRoster } from './swarm.mjs';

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
  eq(result.verdicts, { proven: 1, partial: 1, rejected: 1, unaudited: 1, duplicate: 0 }), JSON.stringify(result.verdicts));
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
  && eq(state.overseer?.verdicts, { proven: 1, partial: 1, rejected: 1, unaudited: 1, duplicate: 0 })
  && state.overseer?.penalties === 1
  && state.overseer?.terminated === 1
  && typeof state.overseer?.lastAt === 'string'
  && state.overseer?.failed === false,
  JSON.stringify(state.overseer));
check('state.findings and state.dossier reflect the gate', state.findings === 2 && state.dossier === dossier.length, `findings=${state.findings} dossier=${state.dossier}`);

// ---------- assertions: overseer.json ----------
check('overseer.json written with scanId and one run', overseerFile.scanId === 'scan-overseer-selftest' && (overseerFile.runs || []).length === 1, JSON.stringify({ scanId: overseerFile.scanId, runs: (overseerFile.runs || []).length }));
check('overseer.json run entry has verdict counts, penalties and timestamp',
  eq(run.verdicts, { proven: 1, partial: 1, rejected: 1, unaudited: 1, duplicate: 0 })
  && Array.isArray(run.penalties) && run.penalties.length === 1
  && typeof run.at === 'string'
  && run.findingsAfter === 2,
  JSON.stringify({ verdicts: run.verdicts, penalties: run.penalties?.length, at: run.at, findingsAfter: run.findingsAfter }));
check('overseer.json totals accumulate the run', eq(overseerFile.verdicts, { proven: 1, partial: 1, rejected: 1, unaudited: 1, duplicate: 0 }), JSON.stringify(overseerFile.verdicts));
check('overseer.json records the terminated agent', (overseerFile.terminated || []).includes('exploiter-r1'), JSON.stringify(overseerFile.terminated));

// ---------- assertions: dossier ----------
const overseerEntries = dossier.filter((entry) => entry.from === 'overseer');
const verdictLine = overseerEntries.map((entry) => entry.text).find((text) => /Overseer final pass: 1 proven, 1 partial, 1 rejected, 1 unaudited/.test(String(text))) || '';
check('dossier has an Overseer entry with the verdict line', Boolean(verdictLine) && /2 finding\(s\) allowed into the report, 2 removed/.test(verdictLine), JSON.stringify(overseerEntries.map((e) => e.text)));
check('dossier keeps the Overseer thoughts', overseerEntries.some((entry) => /testflag was written by the agent/.test(String(entry.text))), JSON.stringify(overseerEntries.map((e) => e.text)));

// ---------- second pass: mid-run approval, then a final gate over new claims ----------
// Simulate the round loop: after the mid-run pass a new finding was merged. The final pass must
// re-judge everything, accumulate state, keep ids stable and only add role penalties on terminate.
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
    summary: 'Final gate: one claim re-proven, one XSS claim rejected, the partial claim left unaudited.',
  },
  thoughts: ['The search payload was escaped by the target.'],
  tested: ['GET /api/admin/receipts/export - 200 - replay clean'],
};
const secondResult = applyOverseerReport(DIR, state, secondReport, { pass: 'final', agent: 'overseer-final', round: 3 });
const finalFindings = readJson(path.join(DIR, 'findings.json')).findings;
const finalOverseer = readJson(path.join(DIR, 'overseer.json'));
const injector = state.agents['injector-r1'] || {};

check('second pass re-judges and keeps only the re-proven finding', secondResult.ok === true && finalFindings.length === 1 && finalFindings[0].id === 'F-01' && finalFindings[0].status === 'CONFIRMED', JSON.stringify(finalFindings.map((f) => [f.id, f.status])));
check('second pass removes the newly merged rejected claim and the unaudited one', secondResult.verdicts.proven === 1 && secondResult.verdicts.rejected === 1 && secondResult.verdicts.unaudited === 1 && secondResult.verdicts.duplicate === 1, JSON.stringify(secondResult.verdicts));
check('DUPLICATE finding is folded into the primary: one point in the report, the other title on it',
  finalFindings.length === 1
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
check('dossier verdict line names the folded duplicate',
  dossierAfterDupes.some((entry) => /Overseer final pass: 1 proven, 0 partial, 1 rejected, 1 unaudited\. 1 duplicate folded into another finding\./.test(String(entry.text))),
  JSON.stringify(dossierAfterDupes.map((entry) => entry.text).slice(-4)));
check('state.overseer accumulates across passes and clears failed',
  state.overseer?.runs === 2
  && eq(state.overseer?.verdicts, { proven: 2, partial: 1, rejected: 2, unaudited: 2, duplicate: 1 })
  && state.overseer?.penalties === 2
  && state.overseer?.terminated === 1
  && state.overseer?.failed === false,
  JSON.stringify(state.overseer));
check('overseer.json totals accumulate across passes', eq(finalOverseer.verdicts, { proven: 2, partial: 1, rejected: 2, unaudited: 2, duplicate: 1 }) && (finalOverseer.runs || []).length === 2, JSON.stringify(finalOverseer.verdicts));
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
  'mid-run pass after round 2': swarmSource.includes("round === 2 && overseerRole && (readFindings(dir).findings || []).length && budgetLeftUsd > 0"),
  'mid-run pass invoked': swarmSource.includes("await runOverseerPass('mid-run');"),
  'final pass invoked': swarmSource.includes("await runOverseerPass('final');"),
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

// ---------- summary ----------
console.log('');
console.log(`overseer-selftest: ${passed} passed, ${failed} failed`);
console.log(`scratch: ${path.relative(HERE, DIR)}`);
process.exitCode = failed ? 1 : 0;
