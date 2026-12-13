// coverage.mjs - the shared map of what has been tested, and by whom.
//
// The agents write to an append-only log, so two lanes can claim at the same time without a lock
// and nothing is lost. The swarm reads the same log to see who found new surface. Every line is
// one small write, which is atomic enough for concurrent appends.
//
//   node coverage.mjs gaps [--limit 8]        untested cells for this agent's role
//   node coverage.mjs route <path> [--status 200]
//   node coverage.mjs claim <route> <class>
//   node coverage.mjs done <route> <class> [--evidence "..."]
//   node coverage.mjs summary
//
// Environment: HMW_COVERAGE (the log file), HMW_ROLE (the lens), HMW_AGENT (who is writing).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** What "tested" means per role: a route is only covered when its lens classes were tried. */
export const LENS = {
  mapper: [],
  authz: ['idor', 'authz-bypass', 'privilege', 'method-override', 'session-forgery'],
  injector: ['sqli', 'xss', 'ssrf', 'traversal', 'template', 'prototype', 'crlf'],
  exploiter: ['write', 'impact', 'chain'],
  chain: ['chain', 'business-flow'],
  frontend: ['dom-xss', 'postmessage', 'open-redirect', 'client-storage'],
  api: ['api-auth', 'api-idor', 'api-mass-assignment', 'api-rate-limit'],
  session: ['session-fixation', 'csrf', 'logout', 'cookie'],
  cloud: ['metadata-ssrf', 'bucket', 'dns', 'headers'],
  logic: ['price', 'role', 'workflow', 'race'],
  // The rival team: different lenses on purpose, so it cannot walk the primary team's path.
  'rival-api': ['api-auth', 'api-idor', 'api-versioning', 'graphql', 'mass-assignment'],
  'rival-flow': ['chain', 'business-flow', 'race', 'cross-tenant'],
  overseer: [],
};

const CLASSES = new Set(Object.values(LENS).flat());

function logFile() {
  const file = process.env.HMW_COVERAGE;
  if (!file) {
    console.error('HMW_COVERAGE is not set; run inside a scan');
    process.exit(2);
  }
  return file;
}

/** Every line of the log, parsed; unreadable or malformed lines are skipped. */
export function readCoverageLog(file) {
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const rows = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row && typeof row === 'object' && typeof row.op === 'string') rows.push(row);
    } catch {}
  }
  return rows;
}

/** The map: routes, the first claim of each cell, and what is done. */
export function coverageState(rows) {
  const routes = new Map();
  const cells = new Map();
  for (const row of rows) {
    const route = String(row.route || '');
    if (!route.startsWith('/')) continue;
    if (row.op === 'route') {
      if (!routes.has(route)) routes.set(route, { route, status: Number(row.status) || null, by: row.agent || '', at: row.at || null });
      continue;
    }
    const klass = String(row.class || '').toLowerCase();
    if (!CLASSES.has(klass) && row.op !== 'done') continue;
    const key = `${route}#${klass}`;
    const cell = cells.get(key) || { key, route, class: klass, firstBy: '', by: '', state: 'claimed', evidence: '', at: null };
    if (!cell.firstBy) cell.firstBy = row.agent || '';
    cell.by = row.agent || cell.by;
    cell.at = row.at || cell.at;
    if (row.op === 'done') {
      cell.state = 'done';
      if (row.evidence) cell.evidence = String(row.evidence).slice(0, 400);
    }
    cells.set(key, cell);
  }
  return { routes, cells };
}

/** Untested cells for a role: every known route crossed with the role's lens classes. */
export function gapsFor(state, roleId, limit = 8) {
  const classes = LENS[roleId] || [];
  if (!classes.length) return [];
  const scored = [];
  for (const route of state.routes.values()) {
    for (const klass of classes) {
      const cell = state.cells.get(`${route.route}#${klass}`);
      if (cell && cell.state === 'done') continue;
      // Admin and API surface first, then the rest; the mapper's routes are ordered by discovery.
      const weight = /admin|api|internal|private/i.test(route.route) ? 0 : 1;
      // A claim is advisory: it says who is on it, not that the cell is finished. A stale claim
      // must never hide surface from the team.
      scored.push({ weight, route: route.route, class: klass, claimedBy: cell && cell.by ? cell.by : '' });
    }
  }
  scored.sort((a, b) => a.weight - b.weight || a.route.localeCompare(b.route) || a.class.localeCompare(b.class));
  return scored.slice(0, limit);
}

/** First claim per cell, per agent: the scoreboard for "who found new surface". */
export function noveltyByAgent(rows) {
  const first = new Map();
  for (const row of rows) {
    if (row.op !== 'claim' && row.op !== 'done') continue;
    const key = `${String(row.route || '')}#${String(row.class || '').toLowerCase()}`;
    if (!first.has(key) && row.agent) first.set(key, row.agent);
  }
  const counts = {};
  for (const agent of first.values()) counts[agent] = (counts[agent] || 0) + 1;
  return counts;
}

function append(row) {
  const file = logFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const line = JSON.stringify({ ...row, at: new Date().toISOString() }) + '\n';
  fs.appendFileSync(file, line, 'utf8');
}

function argValue(name, fallback = '') {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function main() {
  const command = process.argv[2] || 'gaps';
  const role = process.env.HMW_ROLE || 'mapper';
  const agent = process.env.HMW_AGENT || role;

  if (command === 'route') {
    const route = process.argv[3];
    if (!route || !route.startsWith('/')) {
      console.error('usage: node coverage.mjs route /path [--status 200]');
      process.exit(2);
    }
    append({ op: 'route', route, status: Number(argValue('--status', '0')) || null, agent });
    console.log(`route ${route}`);
    return;
  }

  if (command === 'claim' || command === 'done') {
    const route = process.argv[3];
    const klass = String(process.argv[4] || '').toLowerCase();
    if (!route || !klass) {
      console.error(`usage: node coverage.mjs ${command} /path class`);
      process.exit(2);
    }
    append({ op: command, route, class: klass, agent, evidence: argValue('--evidence', '') });
    console.log(`${command} ${route} ${klass}`);
    return;
  }

  const state = coverageState(readCoverageLog(logFile()));
  if (command === 'gaps') {
    const limit = Number(argValue('--limit', '8')) || 8;
    const gaps = gapsFor(state, role, limit);
    if (!gaps.length) {
      console.log('no known gaps for this lens: register routes with "node coverage.mjs route /path"');
      return;
    }
    for (const gap of gaps) console.log(`${gap.route} - ${gap.class}${gap.claimedBy ? ` (claimed by ${gap.claimedBy})` : ''}`);
    return;
  }

  if (command === 'summary') {
    const done = [...state.cells.values()].filter((cell) => cell.state === 'done').length;
    const claimed = [...state.cells.values()].filter((cell) => cell.state !== 'done').length;
    const novelty = noveltyByAgent(readCoverageLog(logFile()));
    console.log(JSON.stringify({ routes: state.routes.size, done, claimed, novelty }, null, 2));
    return;
  }

  console.error('usage: node coverage.mjs gaps|route|claim|done|summary');
  process.exit(2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
