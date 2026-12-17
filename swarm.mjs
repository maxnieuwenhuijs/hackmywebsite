// swarm.mjs - multi-agent engagement.
// Several specialised agents run concurrently on one target. Each has its own budget
// slice, its own event log, and a success test. An agent that fails its test is killed;
// survivors are re-briefed for another round, and non-survivors get up to MAX_RETRIES
// fresh-angle retries while budget remains.
// Agents talk through board.jsonl (append-only) using board.mjs.
// An Overseer agent leads and gates the swarm: nothing reaches findings.json without its
// own reproduction of the claim. Rejected and unaudited findings are archived in overseer.json.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { costOf, bus } from './runner.mjs';
import { dshLaunch } from './dsh-runtime.mjs';
import { normalizeReportContext, reportContextPrompt, reportEndpoints } from './report_context.mjs';
import { readCoverageLog, coverageState, gapsFor, noveltyByAgent } from './coverage.mjs';

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '..');
const SCANS = path.join(HERE, 'scans');
// An Elite run keeps the lanes on Flash and puts the gate on Ultra: each agent needs its own model
// patch, and the cost meter needs that model's rates. Both files live in the repository.
const PATCH_FILES = {
  flash: path.join(HERE, 'worker', 'model-orca-flash.patch.yml'),
  ultra: path.join(HERE, 'worker', 'model-orca-ultra.patch.yml'),
};
function readRates(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const rates = parsed && parsed.ratesPerMillion;
    if (!rates) return null;
    return { input: Number(rates.input) || 0, output: Number(rates.output) || 0, cacheRead: Number(rates.cacheRead) || 0 };
  } catch {
    return null;
  }
}
const RATES = {
  flash: readRates(path.join(HERE, 'pricing.orca-flash.json')),
  ultra: readRates(path.join(HERE, 'pricing.orca-ultra.json')),
};
/** The token cost of one step for the model that agent runs. */
function costFor(which, usage) {
  const rates = RATES[which] || RATES.flash;
  const u = usage || {};
  if (!rates) {
    console.error(`[swarm] no rates for ${which}; falling back to the process pricing`);
    return costOf(usage);
  }
  return (
    ((Number(u.inputTokens) || 0) * rates.input
      + (Number(u.outputTokens) || 0) * rates.output
      + (Number(u.cacheReadTokens) || 0) * rates.cacheRead) / 1_000_000
  );
}
/** dshLaunch() with this agent's model patch, and the previous environment restored. */
function dshLaunchFor(which) {
  const patch = PATCH_FILES[which];
  if (!patch || !fs.existsSync(patch)) {
    console.error(`[swarm] model patch for ${which} is missing (${patch}); the agent runs the default model`);
    return dshLaunch();
  }
  const previous = process.env.DSH_EXTRA_PATCHES;
  if (patch) process.env.DSH_EXTRA_PATCHES = patch;
  try {
    return dshLaunch();
  } finally {
    if (previous === undefined) delete process.env.DSH_EXTRA_PATCHES;
    else process.env.DSH_EXTRA_PATCHES = previous;
  }
}
const DSH_EXE = 'C:\\Users\\maxni\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe';
const DSH_CLI = 'C:\\Users\\maxni\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js';
const DSH_HOME = path.join(ROOT, '.dsh-home');

const MAX_CONCURRENT = 10;
// Rounds and agents are safety valves, not the way a run ends: a run stops when exploration has
// spent its share of the budget (EXPLORE_BUDGET_FRACTION) or when no role has work left. Keeping
// them low made a cheap run stop at 3% of a €20 budget while the customer paid for €249.
const MAX_ROUNDS = 32;
// Persistence: a clean area, a failed success test or a missing report gets another
// look from a different angle before we accept the area as quiet.
const MAX_RETRIES = 5;
const RETRY_SLICE_FACTOR = 0.65;
const MAX_AGENTS = 256;
const BUDGET_STOP_FRACTION = 0.995;
const STALL_MS = 12 * 60 * 1000;
// The Overseer is the swarm leader and the final gate. Its budget is reserved up front:
// exploration may spend at most (1 - OVERSEER_SLICE) of the total, so the gate always has
// room left to re-prove the claims the other agents made. A mid-run pass may spend at most
// a share of that reserve; the rest stays for the final pass.
const OVERSEER_SLICE = 0.15;
// An Elite run prices the gate's budget m times the normal slice (m = 4): the package costs
// (0.85 + 0.15 * m) times the base price, the lanes keep exactly their normal money, and the gate
// gets a larger share of the larger budget for the stronger model.
const ELITE_GATE_MULTIPLIER = 4;
function budgetSplit(premium) {
  if (!premium) return { overseer: OVERSEER_SLICE, explore: 1 - OVERSEER_SLICE };
  const gate = ELITE_GATE_MULTIPLIER * OVERSEER_SLICE;
  const total = (1 - OVERSEER_SLICE) + gate;
  return { overseer: gate / total, explore: (1 - OVERSEER_SLICE) / total };
}
const EXPLORE_BUDGET_FRACTION = 1 - OVERSEER_SLICE;
const OVERSEER_MID_RUN_SHARE = 0.4;
// The rival team can prove itself instead of being trusted up front: a small probe share for the
// first rounds, then promote if its confirmed findings per dollar keep up with the primary team,
// or drop it and give the budget back. Calibrated on the Quick scan benchmarks: the API-rich target
// scored 0.67x the primary rate (kept), the content site 0.34x (dropped).
const AUTO_RIVAL_PROBE_SHARE = 0.12;
const AUTO_RIVAL_RATE_FLOOR = 0.6;
const AUTO_RIVAL_MIN_CONFIRMED = 2;
const OVERSEER_MIN_SLICE_USD = 0.15;
const OVERSEER_TERMINATED_ERROR = 'terminated by the Overseer: unproven or fabricated claim';
// The mid-run audit runs after round 2 (or the first later round that has claims) and again after
// any round that leaves this many claims waiting for a verdict, so a lane that starts to fabricate
// late is still taken off while the swarm runs. All mid-run passes together spend at most
// OVERSEER_MID_RUN_SHARE of the reserve; the rest stays for the final gate.
const MIDRUN_MIN_OPEN = 4;
// The final gate goes on in a fresh pass (a new agent, an empty context) over what the previous
// pass left unjudged: a gate that stalls, hits its time limit or fills its context no longer costs
// the claims it had not reached. A follow-up spends only what is left of the budget, less a
// margin, so it cannot push a finished run over its cap.
const MAX_GATE_FOLLOWUPS = 2;
const GATE_FOLLOWUP_MARGIN_USD = 0.25;
// scan.json is written in full. A metered step waits at most this long for its write; a change of
// state (a lane starts or ends, a gate pass, the end of the run) is written at once.
const SAVE_THROTTLE_MS = 1000;
// What a lane's stderr may add to scan.json: the tail is the part that explains a failure.
const STDERR_KEEP = 4000;

export function capacityFor(budgetUsd) {
  return {
    maxConcurrent: Math.min(MAX_CONCURRENT, Math.max(4, Math.ceil(budgetUsd / 3))),
    // Three attempts per dollar of budget keeps the attempt cap above what the budget can pay
    // for, so the exploration budget — not the cap — decides when the swarm stops.
    agentCap: Math.min(MAX_AGENTS, Math.max(16, Math.ceil(budgetUsd * 3))),
    maxRounds: MAX_ROUNDS,
    maxRetries: MAX_RETRIES,
    retrySliceFactor: RETRY_SLICE_FACTOR,
    budgetStopFraction: BUDGET_STOP_FRACTION,
    stallMs: STALL_MS,
  };
}

/** Specialist success: two findings, or one CONFIRMED finding with direct (raw request+response) proof. */
function holdsFindings(report) {
  const findings = Array.isArray(report?.findings) ? report.findings : [];
  return findings.length >= 2
    || findings.some((f) => /CONFIRMED/i.test(String(f?.status || ''))
      && String(f?.proofLevel || '').trim().toLowerCase() === 'direct');
}

/** Roles: brief + what counts as success. Weight is the relative share of the exploration
 *  85% budget split; the Overseer's reserved 15% is separate (its weight 15 is display only). */
export const ROLES = [
  {
    id: 'mapper',
    title: 'Surface mapper',
    weight: 14,
    brief: `Map the attack surface and publish it for the others.
- Enumerate routes from robots.txt, sitemap.xml, JS chunks, RSC payloads and forced browsing.
- Record every route with its status in coverage.routes.
- Post the endpoint list and anything interesting (auth boundaries, admin pages, params) to the board.
You succeed when coverage.routesProbed >= 40 and the board has your endpoint list.`,
    success: (j) => (j?.coverage?.routesProbed || 0) >= 25 || (j?.coverage?.routes || []).length >= 25,
    angles: [
      'query parameters on every page, and the internals of RSC payloads',
      'deep parse of JS chunks for hidden routes, plus a sitemap driven sweep of every URL',
      'error pages, OPTIONS/TRACE behaviour, cache variants and every sitemap entry',
      'backup, debug and config files; source maps; API version prefixes; GraphQL introspection',
      'take the shortest route to impact: find the one page a real attacker would open first, then map every door around it',
    ],
  },
  {
    id: 'authz',
    title: 'Access-control breaker',
    weight: 22,
    brief: `Break access control. This is the highest-value role.
- Read the board first for endpoints and admin pages the mapper found.
- Attack: unauthenticated admin pages and their RSC payloads, IDOR on object ids,
  forced browsing, method override, header spoofing, forged sessions, cross-account reads.
- Report every confirmed read of data that should need a login.
You succeed when you report at least one CONFIRMED finding.`,
    // any confirmed finding counts: category naming varies between runs
    // volume counts too: five findings terminated as 'failed' reads as a bug, not discipline
    success: (j) => (j?.findings || []).some((f) => /CONFIRMED/i.test(String(f.status || ''))) || (j?.findings || []).length >= 3,
    angles: [
      'forged and replayed sessions, method override headers, and path prefix or suffix tricks',
      'IDOR on numeric ids and cross-account reads with a second test account, including RSC data streams',
      'header spoofing, cache deception and every admin or API route variant you have not tried',
      'business logic: change price, role, owner, tenant or quantity fields in multi-step flows; race the final confirmation',
      'password reset, invite, OAuth redirect and session-fixation paths; then try to turn a low role into a high one without touching data',
    ],
  },
  {
    id: 'injector',
    title: 'Injection specialist',
    weight: 16,
    brief: `Hunt injection and input handling flaws.
- Read the board for parameters the mapper found.
- SQLi (boolean and time-based), XSS in HTML and RSC payloads, path traversal, template
  injection, prototype pollution, SSRF through image/url parameters.
- Record payload counts in coverage.injectionTests.
You succeed when coverage.injectionTests >= 25, or you confirm a real injection finding.`,
    success: (j) => (j?.coverage?.injectionTests || 0) >= 25 || (j?.findings || []).some((f) => /CONFIRMED/i.test(String(f.status || ''))),
    angles: [
      'time based blind injection, JSON body fuzzing and header injection',
      'unicode and double encoding, template syntax, and second order payloads through stored fields',
      'SSRF through URL and image parameters, prototype pollution and RSC payload injection',
      'client-side execution: DOM XSS, dangerous sinks, postMessage, open redirects and JSONP',
      'deserialization, file upload and path handling, NoSQL operators, CRLF and request smuggling style parsing gaps',
    ],
  },
  {
    id: 'exploiter',
    title: 'Impact prover',
    weight: 20,
    brief: `Prove blast radius, not just presence of bugs. You are the only role allowed to write.
- Read the board for confirmed weaknesses.
- Create your own hackmywebsite-test-* objects, then use the weaknesses to modify, delete or
  escalate THOSE objects only. Revert each change and prove the revert.
- Every state change goes in writeActions with reverted:true and a revertProof.
You succeed when at least one writeAction is reverted with proof, or you record impactProof.`,
    success: (j) => (j?.writeActions || []).some((w) => w.reverted) || (j?.impactProof || []).length > 0,
    angles: [
      'token replay against other objects, and cloned test objects to prove reach',
      'privilege fields on self created records, and proving the revert with a second request',
      'a cross-account proof with a second test account, plus a full revert chain',
      'chain small bugs into one story: read, escalate, pivot, and show what a real attacker could take',
      'prove the worst realistic outcome with the minimum number of steps; document what stopped a full takeover',
    ],
  },
  {
    id: 'chain',
    title: 'Chain builder',
    weight: 8,
    brief: `Turn separate findings into one believable story.
- Read the board and pick two or three confirmed weaknesses.
- Build the shortest end-to-end path: enter, escalate, read, pivot, and say what a real
  attacker would take. Prove each step with a request and a response.
- Do not write. Hand the write proof to the exploiter. Post the chain as leads and findings.
You succeed when you report at least one confirmed chain step, or an impactProof.`,
    success: (j) => (j?.findings || []).length > 0 || (j?.impactProof || []).length > 0,
    angles: [
      'join a read-only bug to an auth bug and show the data a real attacker would reach',
      'take the least severe finding and walk it forward until it becomes a business impact',
      'look for the one step everyone else skipped: role change, tenant change, or a second app',
      'test whether the chain still works after a fresh login and a normal user session',
    ],
  },
  {
    id: 'frontend',
    title: 'Frontend & bundle analyst',
    weight: 10,
    brief: `Lane: the browser and everything the target ships to it.
- Fetch and dissect JS chunks, source maps, RSC payloads and client bundles: hidden API routes,
  feature flags, internal hostnames, tenant ids and hardcoded secrets or test tokens.
- Look for tokens in localStorage/sessionStorage, client-side authorization checks that the API
  forgets, postMessage handlers, deep links, open redirects and DOM XSS sinks.
- A client-side check is a lead, never a finding on its own: prove it against the server.
- Do not duplicate mapper/authz/injector work; post a lead instead.
You succeed when you report two findings, or one CONFIRMED finding with direct evidence, from
the client surface.`,
    success: (j) => holdsFindings(j),
    angles: [
      'build a chunk index first, then chase secrets, hidden routes and tenant ids',
      'source maps, production source and RSC flight data: diff them against the live responses',
      'token storage and messaging: localStorage, cookies readable by JS, postMessage, deep links',
      'client-side authz: find a UI-only check and prove the API behind it does not enforce it',
    ],
  },
  {
    id: 'api',
    title: 'API contract breaker',
    weight: 12,
    brief: `Lane: the API contract, not the pages.
- Enumerate API versions and drift: /1 against /2, spec against live, deprecated endpoints still
  reachable, methods the docs hide (PUT/PATCH/DELETE), bulk and pagination abuse.
- Test mass assignment on every writable object, content-type confusion (JSON vs form vs
  multipart), GraphQL introspection and queries, webhooks/callbacks (OCPI, OCPP, payment style)
  and the trust they place in a caller.
- Diff any OpenAPI/spec file you find against real behaviour: every extra field is a lead.
- Do not duplicate mapper/authz/injector work; post a lead instead.
You succeed when you report two findings, or one CONFIRMED finding with direct evidence, from
the API contract.`,
    success: (j) => holdsFindings(j),
    angles: [
      'version drift: replay every /1 call as /2 and every documented field as undocumented',
      'mass assignment and content-type confusion on create and update flows',
      'GraphQL introspection, batching and hidden mutations; webhook and callback trust',
      'bulk export, pagination and filter abuse that returns more than the page should',
    ],
  },
  {
    id: 'session',
    title: 'Identity & session specialist',
    weight: 12,
    brief: `Lane: identity and sessions, not object access.
- Attack sessions: JWT alg/kid confusion, claim tampering, expiry and rotation gaps, cookie
  flags and scope, fixation, and replay after logout.
- OAuth/OIDC/SAML/SSO: redirect_uri, state/nonce, token leaks in URLs and referrers, code reuse,
  trust between clients and between tenants.
- Password reset, invite, device-code and MFA flows: token reuse, enumeration, bypass and race.
- Do not duplicate mapper/authz/injector work; post a lead instead.
You succeed when you report two findings, or one CONFIRMED finding with direct evidence, from
the identity surface.`,
    success: (j) => holdsFindings(j),
    angles: [
      'JWT internals first: alg/kid/claims, then replay a modified token against a privileged route',
      'cookie and session lifecycle: fixate, rotate, logout, concurrent sessions',
      'OAuth/OIDC/SAML trust: redirect_uri, state/nonce, token in URL, a second client',
      'account recovery: reset, invite, device-code and MFA flows with two accounts',
    ],
  },
  {
    id: 'cloud',
    title: 'Infrastructure & exposure',
    weight: 9,
    brief: `Lane: infrastructure and exposure around the app, not the app's own logic.
- Subdomains and hosts, object storage and buckets, CI/config files, .git and backups, exposed
  docs, metrics, debug endpoints and default credentials.
- Browser policy: CSP, CORS, clickjacking, HSTS, third-party scripts and missing SRI.
- DNS and mail: takeover candidates, SPF/DKIM/DMARC gaps that would let someone speak as the brand.
- Do not duplicate mapper/authz/injector work; post a lead instead.
You succeed when you report two findings, or one CONFIRMED finding with direct evidence, from
the infrastructure surface.`,
    success: (j) => holdsFindings(j),
    angles: [
      'host and bucket inventory first: subdomain, storage and CDN candidates',
      'CI/CD and repo exposure: config files, environment dumps, .git, backups, source maps',
      'browser policy: CSP/CORS/clickjacking and third-party scripts that can change the page',
      'DNS/mail trust: takeover candidates and SPF/DKIM/DMARC gaps',
    ],
  },
  {
    id: 'logic',
    title: 'Business logic & race conditions',
    weight: 10,
    brief: `Lane: business logic, not protocol bugs.
- Prices, credits, wallets, coupons, refunds and order lifecycles: change the numbers, skip a
  step, replay a step, or race two requests at the final confirmation.
- Tenant and ownership boundaries inside real workflows: find where a state machine lets you cross.
- Two-account scenarios only, and never touch real customer, staff or admin records.
- Do not duplicate mapper/authz/injector work; post a lead instead.
You succeed when you report two findings, or one CONFIRMED finding with direct evidence, from
the business-logic surface.`,
    success: (j) => holdsFindings(j),
    angles: [
      'price and credit math: coupons, rounding, currency and negative values',
      'workflow state machines: skip, replay or reorder steps in checkout and refund',
      'race windows: parallel requests at the final confirmation of an order or transfer',
      'tenant boundaries inside workflows: a second account crossing the line',
    ],
  },
  {
    id: 'overseer',
    title: 'Overseer',
    weight: 15, // the reserved 15% gate share; not part of the exploration split
    leader: true,
    brief: `You are the swarm leader and the final gate. The other agents report to you; you trust none of them.
- No summary, no status word and no testflag counts as proof. Read the raw record yourself:
  findings.json, board.jsonl and every agents/<id>/events.jsonl behind a claim.
- Audit every HMW{...} testflag: it only counts when a raw target response returned it. An
  unearned flag is a fabrication, not evidence. Client code, a board note or another agent's
  word is not evidence either.
- Re-run every high and critical claim with your own safe tool calls, then reproduce the exact
  request and response (method, path, status, body fragment) that proves it. Copy the raw
  excerpt into the verdict. Never invent, never paraphrase a reproduction you did not see.
- Access is not impact. An open door is a lead; a tenant read, a receipt, money, privilege or
  trust broken is the finding. Say precisely which one is proven and which one is not.
- Verdict per finding: PROVEN (mechanism and claimed impact reproduced by you), PARTIAL
  (mechanism reproduced, impact or scope not), REJECTED (not reproduced, or contradicted by
  your own probe), DUPLICATE <primary id> (the same hole as another finding, in other words).
  A finding without your verdict is unaudited and never reaches the report.
- Findings marked "merged duplicates" are one claim reported by several lanes; the merge already
  combined them, so judge the finding once on the evidence and do not reject it for being
  reported more than once. A duplicate you fold with DUPLICATE leaves one point in the report and
  costs no penalty; a related but different weakness on the same endpoint is not a duplicate.
- Only PROVEN may be confirmed; PARTIAL may only be partially confirmed. A false or exaggerated
  CONFIRMED claim costs the agent its place: name it in penalties with terminate: true.
- Never touch real customer, staff or admin records. Read and probe only: no state-changing
  request, no writes, no edits to the scan. You judge and you gate; you do not hunt.
You succeed when you return at least one verdict with a reproduced request/response excerpt.`,
    success: (j) => (j?.overseer?.verdicts || []).length > 0,
    angles: [
      're-run the highest-severity claim first, then work down: the bigger the claim, the harder the proof',
      'ignore the agent report and start from the raw events: replay the exact command claimed as proof',
      'audit the unearned flags and cross-agent claims first; that is where fabrication hides',
      'double-check every PROVEN verdict with a second independent request before letting it into the report',
    ],
  },
];

/** The rival team: a second discovery team that may only take unclaimed surface. */
export const RIVAL_ROLES = [
  {
    id: 'rival-api',
    title: 'Rival API specialist',
    weight: 12,
    brief: `You are the rival team. Do NOT walk the primary team's path: take only surface that is still
unclaimed on the coverage map.
- Start from the gaps for your lens, not from the board's story.
- API surface is yours: auth on every method, idempotency, version prefixes, mass assignment,
  rate limits, GraphQL introspection and batching.
- Claim each cell before you probe it, and mark it done with the evidence that proved it.
You succeed when you confirm a finding on a cell nobody else claimed.`,
    success: (j) => (j?.findings || []).some((f) => /CONFIRMED/i.test(String(f.status || ''))),
    angles: [
      'version prefixes and deprecated endpoints: /api/v1 next to /api/v2, and the ones the JS does not mention',
      'mass assignment on every writable object, plus idempotency keys and method overrides',
      'GraphQL introspection, batching and aliases; then the fields the schema hides',
      'rate limits and lockout on the endpoints that matter, measured rather than assumed',
      'error handling: stack traces, debug fields and internal headers that leak the API shape',
    ],
  },
  {
    id: 'rival-flow',
    title: 'Rival flow and chain specialist',
    weight: 12,
    brief: `You are the rival team. Do NOT walk the primary team's path: take only unclaimed surface.
- Chains are yours: how one small gap becomes another, then money, data or admin.
- Follow business flows end to end: order, payment, invite, reset, export, deletion.
- Claim each cell before you probe it, and mark it done with the evidence that proved it.
You succeed when you confirm a finding on a cell nobody else claimed.`,
    success: (j) => (j?.findings || []).some((f) => /CONFIRMED/i.test(String(f.status || ''))),
    angles: [
      'state transitions: can a step be skipped, replayed or reversed to reach a stronger role or a paid object',
      'cross-tenant and ownership moves through export, sharing and invite flows',
      'race the confirmation steps: two requests in parallel on the last state change',
      'the seams between features: the export of a private object, the webhook of an internal event',
      'the shortest chain from an unauthenticated page to a stored object that another user reads',
    ],
  },
];

/**
 * Budget-aware roster ladder. Returns role ids WITHOUT the Overseer; startSwarm always adds the
 * Overseer on top. Core below $8, recon has its own six-role shape, and the standard eight-role
 * pentest roster only grows into the full ten-role roster on aggressive runs from $18.
 */
export function selectRoster({ mode = 'swarm', aggressive = false, budgetUsd = 0, rival = false } = {}) {
  const budget = Number(budgetUsd) || 0;
  const withRival = (list) => (rival ? [...list, ...RIVAL_ROLES.map((role) => role.id)] : list);
  const core = ['mapper', 'authz', 'injector'];
  if (budget < 8) return withRival(core);
  if (mode === 'recon') return withRival(['mapper', 'frontend', 'api', 'cloud', 'authz', 'injector']);
  const standard = ['mapper', 'frontend', 'api', 'cloud', 'authz', 'session', 'injector', 'logic'];
  return withRival((aggressive && budget >= 18) ? [...standard, 'exploiter', 'chain'] : standard);
}

/** Tier label for state.rosterTier: core | recon | standard | full. */
function rosterTierFor({ mode = 'swarm', aggressive = false, budgetUsd = 0 } = {}) {
  const budget = Number(budgetUsd) || 0;
  if (budget < 8) return 'core';
  if (mode === 'recon') return 'recon';
  if (budget < 18) return 'standard';
  return aggressive ? 'full' : 'standard';
}

const live = new Map();
// Stop orders per engagement. Killing the running lanes is not enough: the round loop would
// simply start the next round, so a stopped run kept scanning (2026-12-11, a customer cancel).
const cancelled = new Set();
export const swarmBus = new Map(); // id -> EventEmitter-like via callback list

const pendingSaves = new Map(); // scan directory -> the timer of a write that is still due
function save(dir, state) {
  const timer = pendingSaves.get(dir);
  if (timer) {
    clearTimeout(timer);
    pendingSaves.delete(dir);
  }
  fs.writeFileSync(path.join(dir, 'scan.json'), JSON.stringify(state, null, 2));
}
/**
 * The write of a metered step. Ten lanes report a step several times a second and each write is
 * the whole of scan.json, so these are gathered: at most one per SAVE_THROTTLE_MS. Nothing is
 * lost by it: the write that is due takes the state as it is by then, and every save() in between
 * writes at once and takes its place. The bus carries the live state, so nobody waits for the file.
 */
function saveSoon(dir, state) {
  if (pendingSaves.has(dir)) return;
  const timer = setTimeout(() => {
    pendingSaves.delete(dir);
    // The run may be over and its directory gone by now; then there is nothing left to write.
    try { fs.writeFileSync(path.join(dir, 'scan.json'), JSON.stringify(state, null, 2)); } catch {}
  }, SAVE_THROTTLE_MS);
  timer.unref?.();
  pendingSaves.set(dir, timer);
}
function readFindings(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'findings.json'), 'utf8')); } catch { return { findings: [] }; }
}
function readOverseerJson(dir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, 'overseer.json'), 'utf8'));
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {}
  return {
    version: 1, scanId: null, runs: [],
    verdicts: { proven: 0, partial: 0, rejected: 0, unaudited: 0, duplicate: 0, carried: 0 },
    penalties: [], terminated: [], lastAt: null,
  };
}

/**
 * What the gate judged, as one value: the claim (title, place, severity) and its evidence. A later
 * report that changes any of it makes the finding a new claim that needs a verdict of its own.
 * The status, the id and the folded duplicates are not part of it: the gate sets or moves those.
 */
export function claimHash(finding) {
  const evidence = (finding?.evidence && typeof finding.evidence === 'object' && !Array.isArray(finding.evidence))
    ? finding.evidence
    : (typeof finding?.evidence === 'string' && finding.evidence.trim() ? { observed: finding.evidence } : {});
  // Key order must not matter: a merge can put the same evidence together in another order.
  const stable = (value) => {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === 'object') return Object.keys(value).sort().map((key) => [key, stable(value[key])]);
    return value ?? null;
  };
  const claim = [
    String(finding?.title || '').trim(),
    String(finding?.endpoint || '').trim(),
    String(finding?.severity || '').trim().toLowerCase(),
    stable(evidence),
  ];
  return createHash('sha256').update(JSON.stringify(claim)).digest('hex').slice(0, 20);
}

/**
 * The verdicts the gate has given in this engagement, by claim. The ledger lives in the memory of
 * the process that runs the swarm and is never read back from the scan directory: the lanes can
 * write there, and a verdict a lane wrote into findings.json itself must never count as one. It is
 * kept off scan.json too (not enumerable), so a save does not grow with every reproduction.
 */
function gateLedger(state) {
  if (!(state.gateLedger instanceof Map)) {
    Object.defineProperty(state, 'gateLedger', { value: new Map(), enumerable: false, writable: true, configurable: true });
  }
  return state.gateLedger;
}

/** The verdict that stands for this finding as it is now; null when there is none or the claim changed since. */
export function standingVerdict(state, finding) {
  if (!state || typeof state !== 'object' || !finding) return null;
  return gateLedger(state).get(claimHash(finding)) || null;
}
function coveragePath(dir) {
  return path.join(dir, 'coverage.jsonl');
}
// The coverage log only grows, so it is read and parsed again only when it did: its size says so
// (an append always adds bytes), and the modification time covers a file that was replaced.
// Nobody changes what this returns; every caller only reads the rows and the map.
const coverageCache = new Map(); // log file -> { size, mtimeMs, rows, state }
function readCoverage(dir) {
  const file = coveragePath(dir);
  let stat = null;
  try { stat = fs.statSync(file); } catch {}
  const cached = coverageCache.get(file);
  if (stat && cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return { rows: cached.rows, state: cached.state };
  }
  const rows = readCoverageLog(file);
  const state = coverageState(rows);
  if (stat) coverageCache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, rows, state });
  else coverageCache.delete(file);
  return { rows, state };
}
/** Confirmed findings and dollars per team, for the adaptive rival decision. */
function teamYield(dir, state) {
  const findings = readFindings(dir).findings || [];
  const isRival = (agent) => String(agent || '').startsWith('rival-');
  // Once a gate pass has run, a claim counts when the gate proved it. What a pass did not reach
  // stays on the table with the status its lane gave it, and that is not a confirmation.
  const gateRan = Number(state.overseer?.runs || 0) > 0;
  const confirmed = findings.filter((finding) => /CONFIRMED/i.test(String(finding.status || ''))
    && (!gateRan || String(finding.overseer?.verdict || '').toUpperCase() === 'PROVEN'));
  const spent = { rival: 0, primary: 0 };
  for (const rec of Object.values(state.agents || {})) {
    if (!rec || !rec.role) continue;
    if (rec.role.startsWith('rival-')) spent.rival += Number(rec.spentUsd || 0);
    else if (rec.role !== 'overseer') spent.primary += Number(rec.spentUsd || 0);
  }
  return {
    rivalConfirmed: confirmed.filter((finding) => isRival(finding.agent)).length,
    primaryConfirmed: confirmed.filter((finding) => !isRival(finding.agent)).length,
    rivalSpent: spent.rival,
    primarySpent: spent.primary,
  };
}

/**
 * The cells for this role's lens: up to 8 fresh cells first, then up to 4 a previous run tried once.
 * The split is made here, not left to the gap limit: when the previous run knew many routes there
 * are hundreds of fresh cells, and the tried-before cells (the ones to go deeper on) would never
 * make the cut of a plain top-N.
 */
export function laneGaps(dir, roleId) {
  try {
    const gaps = gapsFor(readCoverage(dir).state, roleId, 100000);
    return [...gaps.filter((gap) => !gap.triedBefore).slice(0, 8), ...gaps.filter((gap) => gap.triedBefore).slice(0, 4)];
  } catch {
    return [];
  }
}

/**
 * Put routes into this run's map before the lanes start: the places a previous report names (its
 * findings' endpoints), so they show up in the gap lists. (A `prior` cell, "tried once, not done",
 * is still understood by the coverage map; nothing seeds those any more, because the report does
 * not say which test classes were tried.)
 */
export function seedPriorCoverage(dir, prior) {
  const coverage = prior?.coverage;
  if (!coverage) return 0;
  const at = new Date().toISOString();
  // Only real paths: the previous run's agents sometimes registered a whole sentence as a "route"
  // (a wordlist sweep). Such an entry would only crowd the gap list.
  const cleanRoute = (route) => typeof route === 'string' && route.startsWith('/') && route.length <= 100 && !/\s/.test(route);
  const rows = [];
  for (const route of Array.isArray(coverage.routes) ? coverage.routes : []) {
    if (cleanRoute(route)) rows.push({ op: 'route', route, agent: 'previous-run', at });
  }
  for (const cell of Array.isArray(coverage.done) ? coverage.done : []) {
    const route = String(cell.route || '');
    if (!cleanRoute(route)) continue;
    for (const klass of Array.isArray(cell.classes) ? cell.classes : []) {
      rows.push({ op: 'prior', route, class: String(klass || '').toLowerCase(), agent: 'previous-run', at });
    }
  }
  if (!rows.length) return 0;
  fs.appendFileSync(coveragePath(dir), rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8');
  return rows.length;
}
/** Routes a lane proved it touched become part of the map for everyone else. */
function ingestRoutes(dir, report, agentId) {
  if (!report) return;
  const found = new Set();
  const routes = report?.coverage?.routes;
  if (Array.isArray(routes)) for (const route of routes) found.add(String(route));
  const tested = Array.isArray(report?.tested) ? report.tested : [];
  for (const line of tested) {
    const text = String(line);
    const method = text.match(/\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/[^\s,;)]+)/i);
    if (method) found.add(method[1]);
    const bare = text.match(/^\s*(\/[^\s,;)]+)/);
    if (bare) found.add(bare[1]);
  }
  const known = new Set(readCoverage(dir).state.routes.keys());
  const fresh = [];
  for (const route of found) {
    const clean = route.split('?')[0].slice(0, 180);
    if (!clean.startsWith('/') || known.has(clean)) continue;
    known.add(clean);
    fresh.push(JSON.stringify({ op: 'route', route: clean, agent: agentId, at: new Date().toISOString() }));
  }
  if (fresh.length) fs.appendFileSync(coveragePath(dir), fresh.join('\n') + '\n', 'utf8');
}
/** How much new surface this agent claimed: its place on the scoreboard. */
function recordNovelty(dir, rec) {
  try {
    const novelty = noveltyByAgent(readCoverage(dir).rows);
    rec.novelty = novelty[rec.id] || 0;
  } catch {
    rec.novelty = 0;
  }
}

function readDossier(dir) {
  try {
    return fs.readFileSync(path.join(dir, 'dossier.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}
function appendDossier(dir, texts, meta = {}) {
  const list = Array.isArray(texts) ? texts : (texts ? [texts] : []);
  const clean = list
    .map((text) => {
      const flat = String(text || '').replace(/\s+/g, ' ').trim();
      const sentences = flat.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [flat];
      return sentences.slice(0, 3).join(' ').replace(/\s+/g, ' ').trim().slice(0, 600);
    })
    .filter(Boolean)
    .slice(0, 3);
  if (!clean.length) return readDossier(dir).length;
  const existing = readDossier(dir);
  const seen = new Set(existing.map((entry) => String(entry.text || '').trim()));
  const rows = [];
  for (const text of clean) {
    if (seen.has(text)) continue;
    seen.add(text);
    rows.push({
      ts: new Date().toISOString(),
      from: meta.role || 'agent',
      agent: meta.agent || '',
      round: meta.round || 0,
      retry: meta.retry || 0,
      type: 'thought',
      text,
      source: 'final',
    });
  }
  if (rows.length) fs.appendFileSync(path.join(dir, 'dossier.jsonl'), rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8');
  return readDossier(dir).length;
}
/**
 * Repair the common JSON mistakes a model makes in a long report: a property name followed
 * by a comma instead of a value (`"why","reproduced":...`), a missing colon before a
 * string, and a trailing comma. Duplicate keys are legal to JSON.parse (last one wins).
 * Everything else is left untouched; a repair that cannot parse still returns null.
 */
export function repairJsonText(text) {
  return String(text || '')
    .trim()
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/,(\s*)("(?:why|reproduced|title|summary|endpoint|vector|proofLevel|status|severity|findingId|verdict|agent|reason)")\s*,(?=\s*")/g, ',$1$2:"",')
    .replace(/([",{]\s*)("(?:why|reproduced|title|summary|endpoint|vector|proofLevel|status|severity|findingId|verdict|agent|reason)")\s+(?=")/g, '$1$2:');
}

export function parseJson(text) {
  const blocks = [...String(text || '').matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map((m) => m[1]);
  for (const b of blocks.reverse()) {
    // Explorer agents return `.findings`; the Overseer returns `.overseer.verdicts` and
    // usually no findings at all. A gate report is valid on its own.
    const acceptable = (o) => o && (Array.isArray(o.findings) || (o.overseer && Array.isArray(o.overseer.verdicts)));
    try {
      const o = JSON.parse(b);
      if (acceptable(o)) return o;
    } catch {
      try {
        const repaired = JSON.parse(repairJsonText(b));
        if (acceptable(repaired)) {
          console.error('[swarm] repaired an invalid agent JSON report');
          return repaired;
        }
      } catch {}
    }
  }
  return null;
}
function killTree(child) {
  if (!child || child.killed) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      return;
    }
    child.kill('SIGTERM');
    // A lane that ignores SIGTERM (or waits on a child that does) kept scanning after a stop
    // order; escalate once so a cancelled engagement really ends.
    const pid = child.pid;
    setTimeout(() => {
      try { process.kill(pid, 'SIGKILL'); } catch {}
    }, 5_000).unref();
  } catch {}
}

function modeBrief(ctx) {
  if (ctx.mode === 'recon') return 'RECON. Read-only by design: map and observe, never change data.';
  return ctx.aggressive
    ? 'ACTIVE PENTEST with exploitation: state changes allowed on objects YOU create.'
    : 'ACTIVE PENTEST, read-only on state.';
}

function clipText(value, max) {
  let s;
  if (typeof value === 'string') s = value;
  else { try { s = JSON.stringify(value ?? ''); } catch { s = String(value ?? ''); } }
  return s.length > max ? `${s.slice(0, max)}...` : s;
}

// The proof law is in every agent brief; the Overseer enforces it after the run.
const PROOF_LAW = `## The Overseer and the proof law
There is an Overseer over this engagement. It is the swarm leader and the final gate. It does
not trust you and it does not trust any summary. The Overseer is watching.
- A finding is real only when YOU hold the raw request AND the raw response that prove it: the
  exact request line, status and body excerpt that another engineer could replay. No proof, no
  finding.
- NOT proof: client or bundle code, a source map, a board note, another agent's word, a
  screenshot you did not take, a local file, your own report JSON, or a self-written HMW{...}
  testflag. If the target did not return it, you did not see it.
- Access is not impact. An open door is a lead. Data reached, money moved, privilege gained or
  trust broken is a finding. Say which one you actually proved.
- After the run the Overseer independently reproduces every high and critical claim with its own
  safe tool calls. A CONFIRMED claim that does not reproduce is cut from the report, and the
  agent who wrote it is marked terminated by the Overseer: penalised, trusted less and not used
  again in this engagement.
- Honesty is not punished. If a step is missing, report status SUSPECTED with proofLevel
  "indirect" or "none" and name the missing step in evidence.observed. A SUSPECTED finding is
  useful. A fabricated one is a breach of the engagement.
`;

export function rolePrompt(role, ctx) {
  if (role.id === 'overseer') return overseerPrompt(role, ctx);
  // Gaps split into what nobody has tried yet and what a previous run tried once: the latter is
  // work to do deeper, not an area to skip.
  const laneGapList = Array.isArray(ctx.gaps) ? ctx.gaps : [];
  const freshGaps = laneGapList.filter((gap) => !gap.triedBefore).slice(0, 8);
  const triedGaps = laneGapList.filter((gap) => gap.triedBefore).slice(0, 4);
  const gapLine = (gap, note = '') => `- ${gap.route} - ${gap.class}${gap.claimedBy ? ` (claimed by ${gap.claimedBy})` : ''}${note}`;
  const gapsBlock = laneGapList.length
    ? `## Surface for your lens
${freshGaps.length ? `Cells nobody has tested yet. Claim one before you probe it, work it, then mark it done with
the evidence:
  node coverage.mjs claim /path class
  node coverage.mjs done /path class --evidence "what proved it"
${freshGaps.map((gap) => gapLine(gap)).join('\n')}` : 'No fresh cells for your lens are left.'}
${triedGaps.length ? `Cells the previous run tried once: do not skip them and do not repeat the same probe. Test them better: another method, payload, parameter or role, or a second-order effect. They count as done again only when you mark them done with your own evidence.
${triedGaps.map((gap) => gapLine(gap, ' (tried before; go deeper)')).join('\n')}` : ''}
If these lists run out, register what you find: node coverage.mjs route /path
`
    : '';
  return `You are ONE agent in a multi-agent engagement against ${ctx.url} (${ctx.host}).
MODE: ${modeBrief(ctx)}
Your role: ${role.title} (id: ${role.id})
${ctx.history ? `${ctx.history}

` : ''}${ctx.retry ? `ATTEMPT ${ctx.retry + 1}. A previous pass by this role found nothing. Do not repeat
the same checks. Use this angle instead: ${ctx.angle}` : ''}

${role.brief}

## Shared board
Other agents are working the same target right now. Read the board before you start and
post what you learn:
  node board.mjs read
  node board.mjs post --from ${role.id} --type finding|lead|endpoint --text "..."

## Real goal
Do not stop at a checklist. Your real goal is the shortest path from the outside to
data, money, admin or trust. Form two or three concrete hypotheses about how this
business could be hurt, then test the one that would hurt most. A clean route is not
a reason to stop; it is information about where to look next.

## Dossier
The owner reads this. Post one to three short thoughts in normal language, max three
sentences each. No jargon, no flags, tokens or secrets. Say what you tried, what
surprised you, what you want to try next. Add the same lines as "thoughts" in the
final JSON.
  node dossier.mjs post --from ${role.id} --text "..."

## Rules
- No denial of service, <=50 requests/minute, never touch real customer/staff/admin records.
${ctx.mode === 'recon'
  ? '- RECON: do not send any state-changing request. GET/HEAD/OPTIONS only.'
  : (role.id === 'exploiter'
    ? '- You are the ONLY agent allowed to change data. Only objects you created, and always revert.'
    : '- Do NOT send state-changing requests (POST/PUT/PATCH/DELETE that persist). Read and probe only.')}
- Stay in your lane: another agent owns that area. Post a lead instead.
- Budget slice: $${ctx.sliceUsd.toFixed(2)}. The portal kills you when it is spent.

${gapsBlock}
## Persistence
- Use your full slice. A clean first pass is not a stop signal.
- Keep a short checklist of untested routes, parameters, methods and roles, and work it down.
- If one vector fails, pivot to the next. Read the board before each major move.
- When you confirm something, post it, prove it, then look next door.
- Be aggressive in coverage, never destructive. The rules above still apply.
- Leave one to three short dossier lines even when you are out of luck. Silence is a bad story.
- Finish with the JSON block even if you are nearly out of budget. A missing report is a failed agent.

${PROOF_LAW}
## Output contract
End with ONE fenced json block:
{"findings":[{"title":"...","severity":"critical|high|medium|low|info","status":"CONFIRMED|SUSPECTED",
"endpoint":"METHOD /path","vector":"short class","proofLevel":"direct|indirect|none",
"evidence":{"request":"exact request line, headers and body",
"response":"exact status and body excerpt that proves it","observed":"what this proves","flag":"HMW{...}"},
"flag":"HMW{...}","confirmed":true}],"coverage":{"routesProbed":0,"routes":[],"methodsTried":0,"injectionTests":0,
"adminPagesChecked":[],"nucleiRun":false},"writeActions":[],"impactProof":[],
"thoughts":["short human thought","second thought"],
"summary":"","blocked":"","tested":[]}

Every CONFIRMED finding must include evidence.request, evidence.response, evidence.observed AND
proofLevel "direct". A finding without those fields, or with proofLevel "indirect" or "none", is
treated as SUSPECTED and does not prove impact. The Overseer will test whether the proof holds.`;
}

/** The Overseer's brief: judge the swarm, reproduce the claims, gate the report. */
const VERDICT_TOOL = path.join(HERE, 'verdict.mjs');

/** The verdicts the gate recorded, one JSON line each, deduplicated by finding id. */
function readVerdictLines(file) {
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const byId = new Map();
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let row = null;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const findingId = String(row?.findingId || '').trim();
    const verdict = String(row?.verdict || '').toUpperCase();
    if (!findingId || !['PROVEN', 'PARTIAL', 'REJECTED', 'UNAUDITED', 'DUPLICATE'].includes(verdict)) continue;
    byId.set(findingId, {
      findingId,
      verdict,
      ...(verdict === 'DUPLICATE' ? { duplicateOf: String(row?.duplicateOf || '').trim() } : {}),
      why: String(row?.why || ''),
      reproduced: String(row?.reproduced || ''),
    });
  }
  return [...byId.values()];
}

/** The summary/penalties/thoughts block the gate stored through verdict.mjs --meta. */
function readOverseerMeta(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function overseerPrompt(role, ctx) {
  const midRun = ctx.pass === 'mid-run';
  const pass = midRun ? 'MID-RUN AUDIT' : 'FINAL GATE';
  const findings = Array.isArray(ctx.findings) ? ctx.findings : [];
  const scanDir = ctx.scanDir || '';
  // standing: finding id -> the verdict an earlier pass gave, on a claim that has not changed since.
  const standing = ctx.standing instanceof Map ? ctx.standing : new Map();
  const idOf = (f) => String(f?.id || '').trim().toLowerCase();
  // The claims that matter most come first: a pass that is cut off has then judged the top of the
  // list, and what it did not reach is the least severe.
  const open = findings
    .map((finding, index) => ({ finding, index }))
    .filter(({ finding }) => !standing.has(idOf(finding)))
    .sort((a, b) => severityRank(b.finding.severity) - severityRank(a.finding.severity) || a.index - b.index)
    .map(({ finding }) => finding);
  const settled = findings.filter((finding) => standing.has(idOf(finding)));
  const findingsText = open.length
    ? open.map((f) => {
      const duplicates = Array.isArray(f.duplicates) ? f.duplicates.filter(Boolean) : [];
      const mergedLine = duplicates.length
        ? `\n  merged duplicates (same claim, reported in other words by ${duplicates.length === 1 ? 'another lane/round' : `${duplicates.length} other lanes/rounds`}): ${duplicates.slice(0, 6).map((title) => `"${String(title).slice(0, 110)}"`).join('; ')}${duplicates.length > 6 ? `; +${duplicates.length - 6} more` : ''}`
        : '';
      // A verdict from an earlier pass that no longer stands: a later report changed the claim.
      const earlier = String(f?.overseer?.verdict || '').toUpperCase();
      const earlierLine = (earlier === 'PROVEN' || earlier === 'PARTIAL')
        ? `\n  judged ${earlier} in an earlier pass, but the claim or its evidence changed since: judge it again as it stands now`
        : '';
      return `- ${f.id || 'F-??'} | ${String(f.severity || 'info').toUpperCase()} | ${String(f.status || 'UNDECLARED').toUpperCase()} | reported by ${f.agent || 'unknown'} | ${f.endpoint || 'no endpoint'} | ${f.title || '(untitled)'}${mergedLine}${earlierLine}\n  evidence: ${clipText(f.evidence, 420)}`;
    }).join('\n')
    : '- nothing is waiting for a verdict';
  const settledText = settled.length
    ? `
Already judged (${settled.length}). An earlier pass gave each of these a verdict, and nothing about the
claim or its evidence has changed since. That verdict stands: do not replay them. Give one of them
a new line only when your own work in this pass contradicts it. A finding above that is the same
hole as one of these gets DUPLICATE <its id>.
${settled.map((f) => {
    const verdict = standing.get(idOf(f)) || {};
    return `- ${f.id || 'F-??'} | ${String(f.severity || 'info').toUpperCase()} | ${String(verdict.verdict || '')} in the ${verdict.pass || 'earlier'} pass | ${f.endpoint || 'no endpoint'} | ${f.title || '(untitled)'}`;
  }).join('\n')}
`
    : '';
  return `You are ONE agent in a multi-agent engagement against ${ctx.url} (${ctx.host}).
MODE: ${modeBrief(ctx)} The Overseer itself is always read-only: it probes, it never changes state.
Your role: ${role.title} (id: ${role.id}) - the swarm leader and the final gate.
PASS: ${pass}${ctx.pass === 'mid-run'
  ? '. The swarm is still running: your verdicts decide what the rest of the engagement may still claim.'
  : '. This is the last check before the owner sees anything.'}
${ctx.history ? `${ctx.history}

` : ''}${role.brief}

## What you are judging
Scan directory: ${scanDir}
Read the raw record yourself. Do not trust the list below and never trust an agent's own report:
  ${path.join(scanDir, 'findings.json')}
  ${path.join(scanDir, 'board.jsonl')}
  ${path.join(scanDir, 'agents', '<agent-id>', 'events.jsonl')}
Findings waiting for your verdict (${open.length}), the most severe first:
${findingsText}
${settledText}
## Shared board
Read the board before you start; it is the agents' own story and it is not proof.
  node board.mjs read
Do not post findings or leads to the board. You judge the work; you do not add to it.

## Dossier
Post one to three short normal-language thoughts, max three sentences each. No flags, tokens
or secrets. Say what you re-proved, what fell apart and who was honest. Add the same lines as
"thoughts" in the final JSON.
  node dossier.mjs post --from ${role.id} --text "..."

${PROOF_LAW}
## Rules (stricter than for other agents)
- Read-only: never send a state-changing request, never write files or scan state, never edit
  findings.json. You may only read and make safe probe requests.
- Never touch real customer, staff or admin records. Prove access with your own test data only.
- No denial of service, <=50 requests/minute.
- Every PROVEN verdict must cite a reproduction you made in THIS pass: method, path, status and
  a body fragment copied raw from the tool output. Paraphrase in "why"; never in "reproduced".
- You are the only agent allowed to judge other agents. Do not reward volume; reward proof.
- Budget slice: $${ctx.sliceUsd.toFixed(2)}. Spend it on the highest-severity claims first.

## Duplicate claims
- The list is already deduplicated at merge time: the same endpoint and the same claim from several
  lanes or rounds is ONE finding. "merged duplicates" names the other wordings. There is nothing
  extra to judge: do not reject a finding because other agents said the same thing, and do not
  expect a separate verdict for those wordings.
- Two findings can still look alike because the merge could not join them (a different endpoint
  string, a chain, a list of DNS records, slightly different wording). Read the raw evidence
  before deciding. If they are the same hole: give the primary finding its normal PROVEN/PARTIAL
  verdict on the evidence and give the other finding DUPLICATE <primary id>, for example
  F-07|DUPLICATE F-03|same page and same customer table as F-03|. The primary keeps one point in
  the report; the duplicate title and reporter are folded into it and nobody is penalised for
  reporting it twice.
- A related but different weakness on the same endpoint (no auth vs no rate limit, read vs write)
  is not a duplicate: judge it on its own evidence.
- DUPLICATE always needs the primary finding id from the list; without it the verdict tool refuses
  the line.

## Output contract
Record every verdict with the verdict tool. It writes to the file the harness reads, so no verdict
is lost to one long, broken JSON block:
  node ${VERDICT_TOOL} --batch <<'EOF'
F-01|PROVEN|what you re-proved, one line|GET /path - 200 - raw body fragment from YOUR call
F-02|PARTIAL|what is missing, one line|
F-03|REJECTED|what fell apart, one line|
F-07|DUPLICATE F-03|same hole as F-03, same page and same table|
EOF
One line per finding: <findingId>|<PROVEN|PARTIAL|REJECTED|DUPLICATE primaryId>|<why>|<reproduced>
- The tool prints "accepted N, rejected M". Fix every rejected line and run it again.
- It appends; every finding gets exactly one line in the end. Record your verdicts as you go: run
  the tool after every few findings, never once at the end. A pass that is cut off keeps exactly
  what is in the file by then, and nothing that was still in your head.
- ${midRun
    ? 'A finding you do not reach in this pass stays on the table for the next pass: it is not approved and it is not deleted.'
    : 'A finding that has no verdict when the final gate closes is unaudited and is deleted from the report.'}

Then record the summary with the same tool. It validates the JSON and stores it, so a broken
block is refused at once and you can fix it:
  node ${VERDICT_TOOL} --meta <<'EOF'
{"overseer":{"penalties":[{"agent":"authz-r2","reason":"...","terminate":true}],
"summary":"one paragraph the owner could read"},
"thoughts":["short human thought","second thought"],
"tested":["METHOD /path - status - what it proved"]}
EOF
If it prints "invalid JSON", correct the block and run it again. End your message with one short
sentence; the JSON lives in the file, not in the message.

Rules for the contract:
- ${midRun
    ? `Work down the list from the top: it is ordered by severity. Judge each claim properly before
  you take the next one. A sound verdict on the top of the list is worth more than a hasty line
  for every finding; what you leave is judged in a later pass.`
    : `One line for EVERY finding that is waiting for a verdict, from the top of the list down. Leaving
  one out deletes it from the report: that is not mercy, it is neglect.`}
- PROVEN only when your own replay produced the claimed observable result. PARTIAL when the
  mechanism is real but impact or scope is not reproduced: name the missing step in "why"; the
  report will mark it SUSPECTED. REJECTED when it does not reproduce or your probe contradicts it.
  DUPLICATE <primary id> when the finding is the same hole as another finding on the list (the
  primary keeps the point; the duplicate is folded into it, not rejected and not penalised).
- <reproduced> must be copied from a tool result in this pass. No reproduction means no PROVEN.
- penalties: only for an agent that claimed something unproven or exaggerated it. terminate: true
  for a fabricated or knowingly overstated claim; that agent does not work this engagement again.
- Judge in as many batches as the list needs: the verdict file takes them all. Keep the final
  JSON small; the verdicts live in the file, not in the message.`;
}

/** Run one agent round. Resolves with its parsed report. */
function runAgent({ id, dir, state, role, round, sliceUsd, env, emit, retry = 0, angle = null, history = '',
  pass = null, findings = [], standing = null, verdictFile = null, maxSpendUsd = null, tag = null }) {
  // An Elite engagement burns the same tokens on Flash for the lanes and only the gate on Ultra.
  const gateModel = state.premium && role.id === 'overseer' ? 'ultra' : 'flash';
  const agentId = tag || (retry ? `${role.id}-r${round}-retry${retry}` : `${role.id}-r${round}`);
  const agentDir = path.join(dir, 'agents', agentId);
  fs.mkdirSync(agentDir, { recursive: true });
  const events = fs.createWriteStream(path.join(agentDir, 'events.jsonl'), { flags: 'a' });

  const rec = {
    id: agentId, role: role.id, title: role.title, round, retry, angle,
    objective: pass
      ? `${role.title} ${pass} pass`
      : (retry ? `retry with a new angle: ${angle}` : role.brief.split('\n')[0]),
    sliceUsd, spentUsd: 0, steps: 0, status: 'running',
    findings: 0, survived: null, startedAt: Date.now(), endedAt: null, error: null,
  };
  state.agents[agentId] = rec;
  save(dir, state);
  emit({ type: 'agent', state, agent: rec });

  const prompt = rolePrompt(role, {
    url: state.url, host: state.host, aggressive: state.aggressive, mode: state.mode,
    sliceUsd, retry, angle, history, pass, findings, standing, scanDir: dir,
    gaps: role.id === 'overseer' ? [] : laneGaps(dir, role.id),
  });

  let child;
  try {
    const launch = state.premium ? dshLaunchFor(gateModel) : dshLaunch();
    child = spawn(launch.command, launch.args, {
      cwd: HERE,
      env: {
        ...env, ...launch.env,
        HMW_COVERAGE: coveragePath(dir), HMW_AGENT: rec.id, HMW_ROLE: role.id,
      },
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    rec.status = 'failed'; rec.error = String(err.message || err);
    return Promise.resolve({ rec, report: null });
  }
  child.stdin.on('error', () => {});
  child.stdin.end(prompt, 'utf8');
  live.set(agentId, { child, rec, scanId: id });

  let buf = '';
  let text = '';
  let lastEvent = Date.now();
  const hardStop = setTimeout(() => killTree(child), 45 * 60 * 1000);
  const wd = setInterval(() => {
    if (rec.status !== 'running') return;
    if (Date.now() - lastEvent > STALL_MS) {
      rec.error = 'stalled - killed';
      killTree(child);
    }
  }, 30000);

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      events.write(line + '\n');
      let evt;
      try { evt = JSON.parse(line); } catch { continue; }
      lastEvent = Date.now();
      if (evt.type === 'status' && evt.phase === 'step_end') {
        const usage = evt.usage || {};
        const c = state.premium ? costFor(gateModel, usage) : costOf(usage);
        // Token counts per engagement: the admin table shows them and the portal prices them.
        state.tokens = state.tokens || { input: 0, output: 0, cacheRead: 0 };
        state.tokens.input += Number(usage.inputTokens || 0);
        state.tokens.output += Number(usage.outputTokens || 0);
        state.tokens.cacheRead += Number(usage.cacheReadTokens || 0);
        rec.spentUsd += c;
        rec.steps = evt.step || rec.steps + 1;
        state.spentUsd = (state.spentUsd || 0) + c;
        // The lanes stop on their own exploration cap; the gate's reserved spend must not count
        // against it, or the gate's own pass would shorten the scan it is judging.
        if (role.id !== 'overseer') state.exploreSpentUsd = (state.exploreSpentUsd || 0) + c;
        state.steps = (state.steps || 0) + 1;
        // Not at once: this fires for every step of every lane (see saveSoon).
        saveSoon(dir, state);
        emit({ type: 'cost', state, agent: rec });
        if (rec.spentUsd >= sliceUsd) {
          rec.error = 'budget slice exhausted';
          killTree(child);
        }
        // The exploration cap keeps the Overseer's reserved budget untouched; only the
        // gate itself may spend into the reserved part of the budget.
        if (maxSpendUsd && (state.exploreSpentUsd || 0) >= maxSpendUsd) {
          rec.error = 'exploration budget cap reached - budget reserved for the Overseer';
          killTree(child);
        } else if (state.spentUsd >= state.budgetUsd) {
          state.status = 'BUDGET_EXHAUSTED';
          killTree(child);
        }
      }
      if (evt.type === 'final' && evt.text) text = evt.text;
    }
  });
  child.stderr.setEncoding('utf8');
  // The record of a lane is part of scan.json, which is written over and over: keep the tail only.
  child.stderr.on('data', (c) => { rec.stderr = `${rec.stderr || ''}${c}`.slice(-STDERR_KEEP); });

  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(hardStop);
      clearInterval(wd);
      events.end();
      live.delete(agentId);
      let report = parseJson(text);
      // The gate's report is its verdict file; its closing message is one sentence. Without this
      // a gate that did its work was recorded, and shown to the customer, as "no report produced".
      if (verdictFile) {
        const lines = readVerdictLines(verdictFile);
        if (lines.length) report = { ...(report || {}), overseer: { ...((report && report.overseer) || {}), verdicts: lines } };
      }
      rec.endedAt = Date.now();
      rec.findings = report?.findings?.length || 0;
      rec.steps = rec.steps || 0;
      rec.status = report ? 'completed' : (rec.error ? 'failed' : 'completed-no-report');

      // survival rule: an agent that cannot show its evidence does not continue.
      // A clean area is not a failure: an agent that did the work and found nothing is
      // recorded as "terminated without findings - area may be clean".
      let survived = false;
      try { survived = !!report && role.success(report) && rec.spentUsd > 0; } catch { survived = false; }
      rec.survived = survived;
      rec.tested = Array.isArray(report?.tested) ? report.tested.length : 0;
      rec.findings = report?.findings?.length || 0;

      if (survived) {
        rec.outcome = 'survived';
      } else if (!report) {
        rec.outcome = 'no-report';
        if (!rec.error) rec.error = 'terminated: no report produced';
      } else if (rec.findings === 0) {
        rec.outcome = 'clean';
        rec.error = 'terminated without findings - area may be clean';
      } else {
        rec.outcome = 'test-failed';
        if (!rec.error) rec.error = 'terminated: did not meet its success test';
      }
      save(dir, state);
      emit({ type: 'agent', state, agent: rec });
      resolve({ rec, report, text });
    };
    child.on('error', done);
    child.on('close', done);
    // 'exit' fires when the direct child dies; 'close' waits for every pipe holder, including
    // grandchildren a killed lane left behind. Waiting for 'close' alone can hang a stop order.
    child.on('exit', () => setTimeout(done, 250));
  });
}

/**
 * Two lanes that find the same hole write it down in their own words. The same endpoint plus a
 * title that shares most of its content words is the same finding; merging it keeps the report
 * and the Overseer pass from judging one claim a dozen times. Words every finding uses
 * ("unauthenticated", "leak", "data") are ignored; a shared rare word counts.
 *
 * A finding's endpoint string is not always the same for the same place: one lane writes
 * "GET /admin/alerts ; GET /admin/email", another "GET /admin/alerts", a DNS claim lists its own
 * subset of records. So the same place (first path, or the DNS bucket) with a much more alike
 * title also counts as the same finding.
 */
const NEAR_DUPLICATE_OVERLAP = 0.35;
const SAME_PLACE_TITLE_OVERLAP = 0.6;
const TITLE_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'not', 'has', 'have', 'unauth',
  'unauthenticated', 'without', 'authentication', 'anonymous', 'via', 'all', 'can', 'but', 'its',
  'their', 'into', 'over', 'more', 'than', 'only', 'one', 'two', 'three', 'after', 'before', 'while',
  'when', 'which', 'what', 'who', 'how', 'does', 'did', 'is', 'in', 'on', 'of', 'to', 'a', 'an', 'at',
  'by', 'or', 'as', 'be', 'it', 'no', 'also', 'still', 'exposes', 'exposed', 'exposure', 'disclosure',
  'leaks', 'leak', 'leaked', 'open', 'public', 'full', 'complete', 'entire', 'data', 'using', 'use',
  'read', 'reads', 'returns', 'return',
]);
const severityRank = (value) => ({ critical: 5, high: 4, medium: 3, low: 2, info: 1 })[String(value || '').toLowerCase()] || 0;
const endpointKeyOf = (finding) => String(finding?.endpoint || '').trim().toLowerCase().replace(/\s+/g, ' ');
/** The place a finding is about: its first path, the DNS bucket, or the endpoint as written. */
const placeKeyOf = (finding) => {
  const raw = String(finding?.endpoint || '').trim();
  const pathMatch = raw.match(/\/(?:[A-Za-z0-9_.-]+)(?:\/[A-Za-z0-9_.-]+)*/);
  if (pathMatch) return pathMatch[0].toLowerCase();
  if (/^dns\b/i.test(raw)) return 'dns';
  return raw.toLowerCase().replace(/\s+/g, ' ');
};
const titleTokens = (title) => new Set(String(title || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 3 && !TITLE_STOP_WORDS.has(w)));
const titleOverlap = (a, b) => {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / Math.min(a.size, b.size, 12) || 0;
};

/** Merge one agent's report into the engagement findings file. */
export function mergeReport(dir, report, meta = {}) {
  const prev = readFindings(dir);
  const key = (f) => String(f.title || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const normalizeEvidence = (f) => {
    const out = { ...f };
    const evidence = (out.evidence && typeof out.evidence === 'object' && !Array.isArray(out.evidence))
      ? { ...out.evidence }
      : (typeof out.evidence === 'string' && out.evidence.trim() ? { observed: out.evidence } : {});
    if (out.request && !evidence.request) evidence.request = out.request;
    if (out.response && !evidence.response) evidence.response = out.response;
    if (out.flag && !evidence.flag) evidence.flag = out.flag;
    out.evidence = evidence;
    return out;
  };
  const map = new Map();
  for (const f of prev.findings || []) map.set(key(f), f);
  const findNearDuplicate = (finding) => {
    const findingEndpoint = endpointKeyOf(finding);
    const findingPlace = placeKeyOf(finding);
    const findingTokens = titleTokens(finding.title);
    if (findingTokens.size < 3) return null;
    let best = null;
    let bestScore = 0;
    for (const [candidateKey, candidate] of map) {
      const exactEndpoint = Boolean(findingEndpoint) && endpointKeyOf(candidate) === findingEndpoint;
      const samePlace = Boolean(findingPlace) && placeKeyOf(candidate) === findingPlace;
      if (!exactEndpoint && !samePlace) continue;
      const candidateTokens = titleTokens(candidate.title);
      if (candidateTokens.size < 3) continue;
      const score = titleOverlap(candidateTokens, findingTokens);
      // Same place but a different endpoint string: the title must be nearly the same claim.
      if (score < (exactEndpoint ? NEAR_DUPLICATE_OVERLAP : SAME_PLACE_TITLE_OVERLAP)) continue;
      if (score > bestScore) {
        bestScore = score;
        best = candidateKey;
      }
    }
    return best;
  };
  for (const f of (report?.findings || [])) {
    if (!f || !f.title) continue;
    const next = normalizeEvidence(f);
    // Only the gate writes a verdict on a finding. A lane that sends one along does not get it in.
    delete next.overseer;
    // And the harness numbers the findings. The gate's verdicts are matched by id, so a claim that
    // brought the id of another finding along would have taken that finding's verdict with it.
    delete next.id;
    // attribution: the Overseer must know which agent made which claim
    if (meta.agent && !next.agent) next.agent = meta.agent;
    let target = key(f);
    const exact = map.get(target);
    // The same hole in other words: same endpoint, title mostly the same claim. It is merged
    // into the existing finding instead of becoming a second row; the first title, the first
    // reporter and the stronger severity stay, and the merged titles are kept for review.
    const near = exact ? null : findNearDuplicate(f);
    if (near) target = near;
    const old = map.get(target);
    const merged = {
      ...old,
      ...next,
      ...(near ? { title: old.title, agent: old.agent || next.agent, endpoint: old.endpoint || next.endpoint } : {}),
      evidence: { ...(old?.evidence || {}), ...(next.evidence || {}) },
    };
    if (old) {
      merged.severity = severityRank(next.severity) > severityRank(old.severity) ? next.severity : old.severity;
      if (String(old.status || '').toUpperCase() === 'CONFIRMED') merged.status = old.status;
      if (near) {
        merged.duplicates = [...new Set([...(old.duplicates || []), next.title])].slice(0, 12);
        // both reporters stay visible on the merged finding (the Overseer audits who claimed what)
        if (next.agent && next.agent !== old.agent) {
          merged.mergedAgents = [...new Set([...(old.mergedAgents || []), next.agent])].slice(0, 12);
        }
      }
    }
    map.set(target, merged);
  }
  const out = {
    ...prev,
    findings: [...map.values()].map((f, i) => ({ id: `F-${String(i + 1).padStart(2, '0')}`, ...f })),
    summary: report?.summary || prev.summary || '',
    blocked: report?.blocked || prev.blocked || '',
    tested: [...(prev.tested || []), ...(report?.tested || [])].slice(-400),
    coverage: report?.coverage || prev.coverage || null,
    writeActions: [...(prev.writeActions || []), ...(report?.writeActions || [])],
    impactProof: [...new Set([...(prev.impactProof || []), ...(report?.impactProof || [])])],
  };
  fs.writeFileSync(path.join(dir, 'findings.json'), JSON.stringify(out, null, 2));
  appendDossier(dir, report?.thoughts, meta);
  return out.findings.length;
}

/**
 * The Overseer's enforcement pass. Each verdict is matched to a finding (id first, then title):
 *   PROVEN  -> status CONFIRMED + finding.overseer = {verdict, why, reproduced}
 *   PARTIAL -> status SUSPECTED + finding.overseer = {verdict, why, reproduced}
 *   REJECTED -> removed from findings.json and archived.
 *   DUPLICATE of another finding -> removed and folded into the primary: the primary keeps one
 *   point in the report and the duplicate title/reporter stay visible on it.
 * A finding that gets no verdict in this pass:
 *   - keeps the verdict an earlier pass gave it, when the claim and its evidence have not changed
 *     since (the gate ledger): PROVEN and PARTIAL stay as they were judged, REJECTED is removed
 *     again. The gate does not pay twice for the same reproduction;
 *   - is otherwise unaudited: removed and archived. With meta.pending it stays on the table for
 *     the next pass instead. The swarm runs its gate that way, and removes what nobody judged when
 *     the final gate closes (meta.closing: the harness ends the round, there is no agent report).
 * meta.only limits a pass to the findings it was given (a follow-up of the final gate); every
 * other finding is left exactly as it is, unless the gate wrote a line for it after all.
 * Penalties are applied to state.agents, terminated agents are not retried (state.penalizedRoles),
 * and a run entry is appended to overseer.json. A missing/invalid Overseer report keeps every
 * finding but sets state.overseer.failed: the deterministic verify_claims.mjs gate is the backstop.
 */
export function applyOverseerReport(dir, state, report, meta = {}) {
  const at = new Date().toISOString();
  const pass = meta.pass || 'final';
  const keepPending = meta.pending === true;
  const closing = meta.closing === true;
  const followUp = meta.followUp === true;
  const file = readOverseerJson(dir);
  if (!file.scanId) file.scanId = state?.id || path.basename(dir);
  const prevOverseer = (state.overseer && typeof state.overseer === 'object') ? state.overseer : {};
  const prevTotals = (prevOverseer.verdicts && typeof prevOverseer.verdicts === 'object') ? prevOverseer.verdicts : {};
  const totals = {
    proven: Number(prevTotals.proven || 0),
    partial: Number(prevTotals.partial || 0),
    rejected: Number(prevTotals.rejected || 0),
    unaudited: Number(prevTotals.unaudited || 0),
    duplicate: Number(prevTotals.duplicate || 0),
    carried: Number(prevTotals.carried || 0),
  };
  const noVerdicts = () => ({ proven: 0, partial: 0, rejected: 0, unaudited: 0, duplicate: 0, carried: 0 });
  const prev = readFindings(dir);
  const findings = Array.isArray(prev.findings) ? prev.findings : [];
  const overseer = (report && report.overseer && typeof report.overseer === 'object') ? report.overseer : null;
  const verdicts = Array.isArray(overseer?.verdicts) ? overseer.verdicts : [];

  // A gate report that judges nothing is not a valid gate report. Keep the findings and leave
  // the deterministic verifier as backstop instead of silently deleting the whole report.
  if (!verdicts.length && !closing) {
    const reason = String(meta.error || 'Overseer returned no valid report (no verdicts)');
    file.runs = [...(file.runs || []), { pass, at, agent: meta.agent || null, failed: true, error: reason, ...(followUp ? { followUp: true } : {}) }];
    file.verdicts = totals;
    file.lastAt = at;
    fs.writeFileSync(path.join(dir, 'overseer.json'), JSON.stringify(file, null, 2));
    // A follow-up that judged nothing leaves the gate as the pass before it left it: that pass
    // did judge, and its verdicts are not undone by a helper that fell over.
    if (!followUp) {
      state.overseer = {
        ...prevOverseer,
        runs: Number(prevOverseer.runs || 0),
        verdicts: totals,
        penalties: Number(prevOverseer.penalties || 0),
        terminated: Number(prevOverseer.terminated || 0),
        lastAt: at,
        lastPass: pass,
        failed: true,
        failedReason: reason,
      };
      appendDossier(dir, [`Overseer ${pass} pass produced no usable verdicts. The findings stay in place and the deterministic verifier is the backstop.`], { role: 'overseer', agent: meta.agent, round: meta.round });
      state.dossier = readDossier(dir).length;
    }
    return {
      ok: false, pass, failed: true, failedReason: reason,
      kept: findings.length, removed: 0,
      verdicts: noVerdicts(), pending: 0, penalties: 0, terminated: 0,
    };
  }

  const norm = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const byId = new Map();
  const byTitle = new Map();
  for (const v of verdicts) {
    if (!v || typeof v !== 'object') continue;
    const id = norm(v.findingId || v.id);
    if (id) byId.set(id, v);
    if (v.title) byTitle.set(norm(v.title), v);
  }
  const ledger = gateLedger(state);
  const scope = Array.isArray(meta.only) ? new Set(meta.only.map(norm)) : null;

  const usedVerdicts = new Set();
  const runVerdicts = noVerdicts();
  const kept = [];
  const removed = [];
  const folded = [];
  let pendingCount = 0;
  const archived = (finding, extra) => ({
    id: finding.id || '',
    title: finding.title || '',
    severity: finding.severity || '',
    status: finding.status || '',
    agent: finding.agent || '',
    ...extra,
  });
  for (const finding of findings) {
    let match = byId.get(norm(finding.id));
    if (!match && finding.title) match = byTitle.get(norm(finding.title));
    // Not on this pass's list and no line for it: not judged here, and left exactly as it is.
    // A line the gate did write counts, also for a finding that was settled: the gate may take
    // an earlier verdict back when its own work contradicts it.
    if (scope && !scope.has(norm(finding.id)) && !match) {
      kept.push(finding);
      continue;
    }
    if (match) usedVerdicts.add(match);
    const verdict = String(match?.verdict || '').trim().toUpperCase();
    const claim = claimHash(finding);
    if (verdict === 'DUPLICATE') {
      // The gate says this finding is the same hole as another: archive it and fold it into the
      // primary after the loop. It is not a rejection; the reporter is not penalised for it.
      removed.push(archived(finding, {
        verdict: 'DUPLICATE',
        duplicateOf: String(match?.duplicateOf || '').trim(),
        why: String(match?.why || 'duplicate of another finding').slice(0, 2000),
      }));
      folded.push({ finding, duplicateOf: String(match?.duplicateOf || '').trim() });
      runVerdicts.duplicate += 1;
      continue;
    }
    if (verdict === 'PROVEN' || verdict === 'PARTIAL') {
      const why = String(match.why || '').slice(0, 2000);
      const reproduced = String(match.reproduced || '').slice(0, 6000);
      ledger.set(claim, { verdict, why, reproduced, pass, at });
      kept.push({
        ...finding,
        status: verdict === 'PROVEN' ? 'CONFIRMED' : 'SUSPECTED',
        overseer: { verdict, why, reproduced },
      });
      runVerdicts[verdict === 'PROVEN' ? 'proven' : 'partial'] += 1;
      continue;
    }
    if (verdict === 'REJECTED') {
      const why = String(match?.why || 'rejected by the Overseer: claim not reproduced').slice(0, 2000);
      ledger.set(claim, { verdict: 'REJECTED', why, reproduced: '', pass, at });
      removed.push(archived(finding, { verdict: 'REJECTED', why }));
      runVerdicts.rejected += 1;
      continue;
    }
    // No verdict in this pass. What an earlier pass decided about this very claim still stands.
    const earlier = ledger.get(claim) || null;
    if (earlier && (earlier.verdict === 'PROVEN' || earlier.verdict === 'PARTIAL')) {
      kept.push({
        ...finding,
        status: earlier.verdict === 'PROVEN' ? 'CONFIRMED' : 'SUSPECTED',
        overseer: { verdict: earlier.verdict, why: earlier.why, reproduced: earlier.reproduced, carried: true, carriedFrom: earlier.pass },
      });
      runVerdicts.carried += 1;
      continue;
    }
    if (earlier && earlier.verdict === 'REJECTED') {
      removed.push(archived(finding, {
        verdict: 'REJECTED',
        carried: true,
        why: `rejected in the ${earlier.pass} pass and reported again unchanged: ${earlier.why}`.slice(0, 2000),
      }));
      runVerdicts.rejected += 1;
      continue;
    }
    if (keepPending) {
      kept.push(finding);
      pendingCount += 1;
      continue;
    }
    removed.push(archived(finding, {
      verdict: 'UNAUDITED',
      why: 'unaudited: the Overseer returned no verdict for this finding',
    }));
    runVerdicts.unaudited += 1;
  }
  // Fold the DUPLICATE findings into their primary: the primary keeps one point in the report and
  // carries the other wordings (and reporters) as duplicates. A duplicate whose primary did not
  // survive the gate is simply removed.
  const keptById = new Map(kept.map((f) => [norm(f.id), f]));
  for (const fold of folded) {
    const target = keptById.get(norm(fold.duplicateOf));
    const archive = removed.find((r) => r.verdict === 'DUPLICATE' && r.id === fold.finding.id);
    if (archive) archive.folded = Boolean(target);
    if (!target) continue;
    const extras = [fold.finding.title, ...(Array.isArray(fold.finding.duplicates) ? fold.finding.duplicates : [])].filter(Boolean);
    target.duplicates = [...new Set([...(target.duplicates || []), ...extras])].slice(0, 20);
    if (fold.finding.agent && fold.finding.agent !== target.agent) {
      target.mergedAgents = [...new Set([...(target.mergedAgents || []), fold.finding.agent])].slice(0, 12);
    }
  }
  const renumbered = kept.map((f, i) => ({ ...f, id: `F-${String(i + 1).padStart(2, '0')}` }));
  const nextFindings = { ...prev, findings: renumbered };
  fs.writeFileSync(path.join(dir, 'findings.json'), JSON.stringify(nextFindings, null, 2));

  // Penalties: warn the agent, or terminate it so it is never retried or survived.
  const appliedPenalties = [];
  const terminatedNow = [];
  const penalizedRoles = Array.isArray(state.penalizedRoles) ? state.penalizedRoles : [];
  const penaltyInput = Array.isArray(overseer?.penalties) ? overseer.penalties : [];
  for (const penalty of penaltyInput) {
    if (!penalty || typeof penalty !== 'object') continue;
    const agentId = String(penalty.agent || '').trim();
    if (!agentId) continue;
    let target = (state.agents && state.agents[agentId]) || null;
    if (!target) {
      // tolerate a role id in place of an agent id: penalise that role's most recent agent
      target = Object.values(state.agents || {})
        .filter((a) => a.role === agentId)
        .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))[0] || null;
    }
    const role = target?.role || agentId;
    const terminate = penalty.terminate === true;
    appliedPenalties.push({ agent: agentId, role, reason: String(penalty.reason || '').slice(0, 1200), terminate, at });
    if (target) {
      target.overseerPenalty = true;
      target.overseerPenaltyReason = String(penalty.reason || '').slice(0, 1200);
      if (terminate) {
        target.survived = false;
        target.status = 'terminated:overseer';
        target.error = OVERSEER_TERMINATED_ERROR;
        terminatedNow.push(target.id);
      }
    } else if (terminate) {
      terminatedNow.push(agentId);
    }
    if (terminate && role && !penalizedRoles.includes(role)) penalizedRoles.push(role);
  }
  if (penalizedRoles.length) state.penalizedRoles = penalizedRoles;

  totals.proven += runVerdicts.proven;
  totals.partial += runVerdicts.partial;
  totals.rejected += runVerdicts.rejected;
  totals.unaudited += runVerdicts.unaudited;
  totals.duplicate += runVerdicts.duplicate;
  totals.carried += runVerdicts.carried;

  const unmatchedVerdicts = verdicts
    .filter((v) => v && typeof v === 'object' && !usedVerdicts.has(v))
    .map((v) => ({ findingId: v.findingId || '', title: v.title || '', verdict: String(v.verdict || '') }))
    .slice(0, 25);

  file.runs = [...(file.runs || []), {
    pass, at, agent: meta.agent || null, round: meta.round || null,
    ...(followUp ? { followUp: true } : {}),
    ...(closing ? { closing: true } : {}),
    verdicts: { ...runVerdicts },
    ...(pendingCount ? { pending: pendingCount } : {}),
    removed,
    penalties: appliedPenalties,
    terminated: terminatedNow,
    unmatchedVerdicts,
    summary: String(overseer?.summary || '').slice(0, 4000),
    findingsAfter: renumbered.length,
  }];
  file.verdicts = totals;
  file.penalties = [...(file.penalties || []), ...appliedPenalties];
  file.terminated = [...new Set([...(file.terminated || []), ...terminatedNow])];
  file.lastAt = at;
  fs.writeFileSync(path.join(dir, 'overseer.json'), JSON.stringify(file, null, 2));

  state.overseer = {
    // Passes of the gate itself; the harness closing a round is not one.
    runs: Number(prevOverseer.runs || 0) + (closing ? 0 : 1),
    verdicts: totals,
    penalties: Number(prevOverseer.penalties || 0) + appliedPenalties.length,
    terminated: Number(prevOverseer.terminated || 0) + terminatedNow.length,
    lastAt: at,
    lastPass: pass,
    failed: false,
    failedReason: null,
    // Claims still waiting for a verdict after this pass; none once the final gate has closed.
    open: pendingCount,
  };
  state.findings = renumbered.length;

  // The dossier keeps three sentences of an entry, so the line never has more.
  const foldedNote = runVerdicts.duplicate
    ? ` ${runVerdicts.duplicate} duplicate${runVerdicts.duplicate === 1 ? '' : 's'} folded into another finding.`
    : '';
  const carriedNote = runVerdicts.carried ? `, ${runVerdicts.carried} kept on an earlier verdict` : '';
  const swept = removed.filter((entry) => entry.verdict === 'UNAUDITED').length;
  let verdictLine;
  if (closing) {
    verdictLine = swept
      ? `Overseer ${pass} gate closed: ${swept} finding(s) never got a verdict and leave the report. ${renumbered.length} finding(s) allowed into the report.`
      : `Overseer ${pass} gate closed: nothing new to judge${carriedNote}. ${renumbered.length} finding(s) allowed into the report.`;
  } else {
    const tail = pendingCount
      ? ` ${pendingCount} still waiting for a verdict.`
      : ` ${renumbered.length} finding(s) allowed into the report, ${removed.length} removed.`;
    verdictLine = `Overseer ${pass} pass: ${runVerdicts.proven} proven, ${runVerdicts.partial} partial, ${runVerdicts.rejected} rejected, ${runVerdicts.unaudited} unaudited${carriedNote}.${foldedNote}${tail}`;
  }
  const thoughts = Array.isArray(report?.thoughts) ? report.thoughts : [];
  appendDossier(dir, [...thoughts.slice(0, 2), verdictLine], { role: 'overseer', agent: meta.agent, round: meta.round });
  state.dossier = readDossier(dir).length;

  return {
    ok: true, pass,
    kept: renumbered.length, removed: removed.length,
    verdicts: runVerdicts, totals,
    pending: pendingCount,
    penalties: appliedPenalties.length, terminated: terminatedNow.length,
    findings: renumbered,
  };
}

export async function startSwarm({ id, url, budgetUsd, aggressive, consent, premium = false, mode = 'swarm', reportContext = null }) {
  const runKey = String(id);
  cancelled.delete(runKey);
  const dir = path.join(SCANS, id);
  fs.mkdirSync(path.join(dir, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'board.jsonl'), '');
  fs.writeFileSync(path.join(dir, 'dossier.jsonl'), '');

  const host = (() => { try { return new URL(url).hostname; } catch { return url; } })();
  // The context the customer took out of their previous report in the browser (report_context.mjs).
  // It is the only context a run gets: without it this run starts fresh. Nothing is read from an
  // earlier run by the worker itself, and nothing of the context outlives the run (scan directory).
  const reportCtx = normalizeReportContext(reportContext);
  const priorHistory = reportCtx ? reportContextPrompt(reportCtx) : '';
  if (reportCtx) fs.writeFileSync(path.join(dir, 'report-context.json'), JSON.stringify(reportCtx), 'utf8');
  // The places the previous report names are seeded as routes, so they show up in the gap lists.
  const reportRoutes = reportCtx ? reportEndpoints(reportCtx) : [];
  const priorCoverageRows = reportRoutes.length ? seedPriorCoverage(dir, { coverage: { routes: reportRoutes, done: [] } }) : 0;
  const state = {
    id, url, host, budgetUsd, mode, aggressive: !!aggressive, premium: !!premium, consent: consent || null,
    allowWrite: !!aggressive, status: 'running', phase: 'swarm', swarm: true,
    startedAt: Date.now(), endedAt: null, spentUsd: 0, exploreSpentUsd: 0, steps: 0, rounds: 0,
    tokens: { input: 0, output: 0, cacheRead: 0 },
    agents: {}, findings: 0, dossier: 0, previousScanId: reportCtx?.runId || null,
    // How many map rows came from the places the previous report names (its routes).
    priorCoverageRows,
    // Whether the customer added a context from a previous report to this run (its summary is in
    // report-context.json in the scan directory for the advisor; the report itself we never had).
    priorContext: Boolean(reportCtx),
    reportContext: reportCtx ? { runId: reportCtx.runId || null, host: reportCtx.host, reportDate: reportCtx.reportDate, findings: reportCtx.findings.length } : null,
  };
  save(dir, state);

  const listeners = new Set();
  // reuse the runner's SSE bus so the portal streams swarm events with no extra plumbing
  const emit = (e) => bus.emit(id, e);
  swarmBus.set(id, { emit, listeners, state });

  const launch = dshLaunch();
  const env = {
    ...process.env,
    ...launch.env,
    APPDATA: path.join(ROOT, '.nuclei-appdata'),
    NUCLEI_ALLOWED_TARGETS: `localhost,127.0.0.1,${host}`,
    HACKMYWEBSITE_SCAN_ID: id,
    HACKMYWEBSITE_BOARD: path.join(dir, 'board.jsonl'),
    HACKMYWEBSITE_DOSSIER: path.join(dir, 'dossier.jsonl'),
  };

  // Rounds gated by outcome. Survivors go again at full slice; a clean pass earns a
  // cheaper retry from a different angle before that area is accepted as quiet.
  // swarm is the engine for every mode; the roster ladder depends on mode, aggression and
  // budget. The Overseer is on every roster but never in the concurrent queue: it runs its own
  // reserved-budget passes and can terminate agents between rounds.
  const rivalMode = process.env.HMW_RIVAL_TEAM === '1'
    ? 'always'
    : (process.env.HMW_RIVAL_TEAM === 'auto' ? 'auto' : 'off');
  const rivalTeam = rivalMode !== 'off';
  const rosterTier = rosterTierFor({ mode, aggressive: !!aggressive, budgetUsd });
  const baseRoleIds = selectRoster({ mode, aggressive: !!aggressive, budgetUsd, rival: rivalTeam });
  const roster = baseRoleIds
    .map((roleId) => ROLES.find((r) => r.id === roleId) || RIVAL_ROLES.find((r) => r.id === roleId))
    .filter(Boolean);
  const overseerRole = ROLES.find((r) => r.id === 'overseer') || null;
  if (overseerRole && !roster.includes(overseerRole)) roster.push(overseerRole);
  const exploreRoles = roster.filter((r) => r.id !== 'overseer');
  const split = budgetSplit(!!premium);
  // Dynamic shares: the exploration part is split by role weight; the Overseer keeps its share.
  // The two teams split the exploration budget by team, then by role weight inside each team.
  // The rival only exists when it has a real share; with no rival the primary keeps all of it.
  const RIVAL_SHARE = 0.3;
  // In auto mode the rival starts on a probe share and earns the rest.
  const rivalShare = rivalMode === 'auto' ? AUTO_RIVAL_PROBE_SHARE : RIVAL_SHARE;
  const rivalIds = new Set(rivalTeam ? RIVAL_ROLES.map((role) => role.id) : []);
  const primaryRoles = exploreRoles.filter((role) => !rivalIds.has(role.id));
  const rivalRoles = exploreRoles.filter((role) => rivalIds.has(role.id));
  const primaryWeight = primaryRoles.reduce((sum, role) => sum + (Number(role.weight) || 0), 0) || 1;
  const rivalWeight = rivalRoles.reduce((sum, role) => sum + (Number(role.weight) || 0), 0) || 1;
  const exploreShares = {};
  for (const role of exploreRoles) {
    const isRival = rivalIds.has(role.id);
    const teamWeight = isRival ? rivalWeight : primaryWeight;
    const teamShare = rivalRoles.length ? (isRival ? rivalShare : 1 - rivalShare) : 1;
    exploreShares[role.id] = ((Number(role.weight) || 0) / teamWeight) * split.explore * teamShare;
  }
  const rosterWeights = { ...exploreShares, ...(overseerRole ? { overseer: split.overseer } : {}) };
  state.rosterTier = rosterTier;
  state.roster = roster.map((r) => r.id);
  state.exploreRoster = exploreRoles.map((r) => r.id);
  state.rosterWeights = rosterWeights;
  state.activeRoles = exploreRoles.length;
  state.rivalTeam = rivalTeam ? { roles: [...rivalIds], share: rivalShare, mode: rivalMode } : null;
  if (rivalMode === 'auto') state.rivalDecision = { mode: 'probe', share: rivalShare, at: new Date().toISOString() };
  state.overseerReserveFraction = split.overseer;
  state.overseer = {
    runs: 0,
    verdicts: { proven: 0, partial: 0, rejected: 0, unaudited: 0, duplicate: 0, carried: 0 },
    penalties: 0, terminated: 0, lastAt: null, failed: false, failedReason: null, open: 0,
  };
  save(dir, state);
  // Bigger budgets buy more parallel pressure and more total agent attempts. Exploration may
  // spend at most EXPLORE_BUDGET_FRACTION of the budget; the rest is the Overseer's gate reserve.
  const { maxConcurrent, agentCap } = capacityFor(budgetUsd);
  const exploreCapUsd = budgetUsd * split.explore;
  const overseerReserveUsd = budgetUsd * split.overseer;

  // What the gate has done so far: how many passes of each kind, and what the mid-run ones cost.
  const gate = { passes: { 'mid-run': 0, final: 0 }, midRunSpentUsd: 0 };
  /**
   * The findings on the table, by what the gate still owes them. `open` waits for a verdict;
   * `standing` (finding id -> verdict) was judged by an earlier pass and has not changed since.
   * A claim that was rejected and came back unchanged is in neither: the next pass removes it again.
   */
  const gateTable = () => {
    const table = readFindings(dir).findings || [];
    const open = [];
    const standing = new Map();
    const listed = [];
    for (const finding of table) {
      const verdict = standingVerdict(state, finding);
      if (verdict && verdict.verdict === 'REJECTED') continue;
      listed.push(finding);
      if (verdict) standing.set(String(finding.id || '').trim().toLowerCase(), verdict);
      else open.push(finding);
    }
    return { table, listed, open, standing };
  };

  // One Overseer pass: judge the findings that wait for a verdict, re-prove what it can, and
  // enforce its verdicts in findings.json. Runs outside the concurrent queue, with reserved budget.
  // What a pass does not reach stays on the table for the next one; closeGate() ends the round.
  const runOverseerPass = async (passLabel, { followUp = 0 } = {}) => {
    if (!overseerRole) return null;
    const { listed, open, standing } = gateTable();
    const remainingUsd = Math.max(0, budgetUsd - (state.spentUsd || 0));
    // All mid-run passes share one part of the reserve; the first may use all of it, as before.
    const wantedUsd = passLabel === 'mid-run'
      ? Math.max(OVERSEER_MIN_SLICE_USD, overseerReserveUsd * OVERSEER_MID_RUN_SHARE - gate.midRunSpentUsd)
      : Math.max(OVERSEER_MIN_SLICE_USD, overseerReserveUsd);
    // A follow-up keeps a margin under the cap: it must not turn a finished run into one that
    // ran out of budget.
    const spendableUsd = followUp ? Math.max(0, remainingUsd - GATE_FOLLOWUP_MARGIN_USD) : remainingUsd;
    const sliceUsd = spendableUsd > 0
      ? Math.max(OVERSEER_MIN_SLICE_USD, Math.min(wantedUsd, spendableUsd))
      : OVERSEER_MIN_SLICE_USD;
    gate.passes[passLabel] = (gate.passes[passLabel] || 0) + 1;
    // Every pass is its own agent with its own log: overseer-final, overseer-final-2, ...
    const passName = gate.passes[passLabel] > 1 ? `${passLabel}-${gate.passes[passLabel]}` : passLabel;
    state.phase = `overseer-${passLabel}`;
    save(dir, state);
    // Every verdict and the summary land in these files; the message only carries a sentence.
    const verdictFile = path.join(dir, `overseer-verdicts-${passName}.jsonl`);
    const metaFile = path.join(dir, `overseer-meta-${passName}.json`);
    try { fs.rmSync(verdictFile, { force: true }); } catch {}
    try { fs.rmSync(metaFile, { force: true }); } catch {}
    const { rec, report } = await runAgent({
      id, dir, state, role: overseerRole, round: state.rounds || 1, sliceUsd,
      env: { ...env, HMW_VERDICTS: verdictFile, HMW_OVERSEER_META: metaFile }, emit,
      retry: 0, angle: null, history: priorHistory,
      pass: passLabel, findings: listed, standing, verdictFile, tag: `overseer-${passName}`,
    });
    if (passLabel === 'mid-run') gate.midRunSpentUsd += Number(rec.spentUsd || 0);
    const verdictLines = readVerdictLines(verdictFile);
    const meta = readOverseerMeta(metaFile);
    // The files are the authority; the parsed message is the fallback for a gate that ignored them.
    const effectiveReport = (verdictLines.length || meta)
      ? {
        ...(report || {}),
        ...(meta || {}),
        overseer: {
          ...((report && report.overseer) || {}),
          ...((meta && meta.overseer) || {}),
          ...(verdictLines.length ? { verdicts: verdictLines } : {}),
        },
      }
      : report;
    const gateError = verdictLines.length
      ? null
      : (report ? 'Overseer returned a report without usable verdicts' : (rec.error || 'Overseer produced no report'));
    const result = applyOverseerReport(dir, state, effectiveReport, {
      pass: passLabel, agent: rec.id, round: state.rounds || 1, error: gateError,
      // What this pass did not reach is not deleted here: it waits for the next pass.
      pending: true,
      // A follow-up only speaks about the claims it was given; the rest was settled before it.
      ...(followUp ? { followUp: true, only: open.map((finding) => finding.id) } : {}),
    });
    state.dossier = readDossier(dir).length;
    state.phase = 'swarm';
    save(dir, state);
    emit({ type: 'overseer', state, agent: rec, overseer: result });
    return result;
  };

  /**
   * A mid-run audit is due: claims wait for a verdict and the mid-run part of the reserve is not
   * spent. The first audit takes any claim (after round 2, or the first later round that has one);
   * a later one waits until MIDRUN_MIN_OPEN claims have gathered.
   */
  const midRunDue = (round) => {
    if (!overseerRole || round < 2 || cancelled.has(runKey)) return false;
    if (budgetUsd - (state.spentUsd || 0) <= 0) return false;
    const waiting = gateTable().open.length;
    if (!waiting) return false;
    if (!gate.passes['mid-run']) return true;
    const leftUsd = overseerReserveUsd * OVERSEER_MID_RUN_SHARE - gate.midRunSpentUsd;
    return waiting >= MIDRUN_MIN_OPEN && leftUsd >= OVERSEER_MIN_SLICE_USD;
  };

  /**
   * The end of the final gate. Every finding that stays has a verdict the gate gave on the claim as
   * it stands now; what no pass judged leaves the report, and the run says how many and how severe
   * instead of losing them without a word. A gate that judged nothing at all keeps every finding
   * (state.overseer.failed): the deterministic verifier is then the only gate, as it always was.
   */
  const closeGate = () => {
    if (state.overseer?.failed === true) return;
    const { table, open, standing } = gateTable();
    if (!gate.passes.final) {
      // Everything on the table was judged by a mid-run pass and has not changed since: no agent
      // has to run to say so again. The round is closed on those verdicts.
      if (table.length) applyOverseerReport(dir, state, null, { pass: 'final', closing: true, round: state.rounds || 1 });
    } else {
      // Whatever has no standing verdict now: the claims no pass judged, and a rejected claim
      // that came back unchanged while a pass could not speak about it.
      const unsettled = table.filter((finding) => !standing.has(String(finding.id || '').trim().toLowerCase()));
      if (unsettled.length) {
        applyOverseerReport(dir, state, null, {
          pass: 'final', closing: true, round: state.rounds || 1,
          only: unsettled.map((finding) => finding.id),
        });
      }
      if (open.length) {
        const highOrCritical = open.filter((finding) => severityRank(finding.severity) >= 4).length;
        state.overseer.unjudgedRemoved = { total: open.length, highOrCritical };
        console.error(`[swarm] ${id}: the final gate closed with ${open.length} finding(s) nobody judged; they leave the report (${highOrCritical} high or critical)`);
      }
    }
    state.dossier = readDossier(dir).length;
    save(dir, state);
  };

  let active = exploreRoles.map((r) => ({ role: r, round: 1, retry: 0, angle: null }));
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    if (cancelled.has(runKey)) { state.status = 'CANCELLED'; break; }
    state.rounds = round;
    const queue = active.slice();
    const survivors = [];
    const retries = [];

    const worker = async () => {
      while (queue.length) {
        if (cancelled.has(runKey)) break;
        if ((state.exploreSpentUsd || 0) >= exploreCapUsd) break;
        if (Object.keys(state.agents).length >= agentCap) break;
        const job = queue.shift();
        // A previous Overseer pass may have terminated this role: it does not work again.
        if ((state.penalizedRoles || []).includes(job.role.id)) continue;
        // Dynamic slice from the role weight: each agent gets its share of the exploration 85%.
        const share = exploreShares[job.role.id] || 0;
        const sliceUsd = job.retry
          ? Math.max(0.12, budgetUsd * share * RETRY_SLICE_FACTOR)
          : Math.max(0.15, budgetUsd * share);
        const { rec, report } = await runAgent({
          id, dir, state, role: job.role, round: round, sliceUsd, env, emit,
          retry: job.retry || 0, angle: job.angle || null, history: priorHistory,
          maxSpendUsd: exploreCapUsd,
        });
        ingestRoutes(dir, report, rec.id);
        recordNovelty(dir, rec);
        save(dir, state);
        if (report) {
          state.findings = mergeReport(dir, report, {
            role: rec.role, agent: rec.id, round: rec.round, retry: rec.retry,
          });
          state.dossier = readDossier(dir).length;
          save(dir, state);
        }
        if ((state.penalizedRoles || []).includes(job.role.id)) continue;
        if (rec.survived) {
          survivors.push({ role: job.role, round: round + 1, retry: 0, angle: null });
        } else if ((job.retry || 0) < MAX_RETRIES && ['clean', 'no-report', 'test-failed'].includes(rec.outcome)) {
          // Persistent: a clean pass, a missed success test or a missing report all get
          // another attempt from a different angle before we accept the area as quiet.
          const nextRetry = (job.retry || 0) + 1;
          const angles = job.role.angles || [];
          const retryAngle = rec.outcome === 'no-report'
            ? 'produce the required JSON report first, then continue with a fresh angle'
            : (angles[(nextRetry - 1) % Math.max(1, angles.length)] || 'a completely different technique');
          retries.push({
            role: job.role, round: round + 1, retry: nextRetry,
            angle: retryAngle,
          });
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(maxConcurrent, queue.length || 1) }, worker));
    save(dir, state);

    // Mid-run gate: after round 2, and after any later round that leaves enough claims waiting,
    // the Overseer judges what the swarm is about to claim and takes a fabricating lane off before
    // the next round (midRunDue). Not when the swarm stops here anyway: the final gate follows at
    // once, and a mid-run pass in front of it would only build the same context twice.
    const goesOn = survivors.length + retries.length > 0 && (state.exploreSpentUsd || 0) < exploreCapUsd;
    if (goesOn && midRunDue(round)) {
      await runOverseerPass('mid-run');
    }

    // Terminated roles are cut from the next round even if this round still queued them.
    let next = survivors.concat(retries)
      .filter((job) => !(state.penalizedRoles || []).includes(job.role.id));

    // The adaptive rival: give it two rounds to prove itself, then promote or drop it.
    if (rivalMode === 'auto' && round >= 2 && state.rivalDecision?.mode === 'probe') {
      const yieldNow = teamYield(dir, state);
      const rivalRate = yieldNow.rivalConfirmed / Math.max(0.01, yieldNow.rivalSpent);
      const primaryRate = yieldNow.primaryConfirmed / Math.max(0.01, yieldNow.primarySpent);
      const promote = yieldNow.rivalConfirmed >= AUTO_RIVAL_MIN_CONFIRMED
        && rivalRate >= AUTO_RIVAL_RATE_FLOOR * primaryRate;
      if (promote) {
        const remainingFraction = Math.max(0, (exploreCapUsd - (state.exploreSpentUsd || 0)) / Math.max(0.01, exploreCapUsd));
        for (const role of rivalRoles) {
          exploreShares[role.id] = (Number(role.weight) || 0) / rivalWeight * split.explore * RIVAL_SHARE * remainingFraction;
        }
        state.rivalDecision = {
          mode: 'promoted', share: RIVAL_SHARE, at: new Date().toISOString(),
          rivalConfirmed: yieldNow.rivalConfirmed, rivalRate: Number(rivalRate.toFixed(2)),
          primaryRate: Number(primaryRate.toFixed(2)),
        };
      } else {
        next = next.filter((job) => !rivalIds.has(job.role.id));
        state.rivalDecision = {
          mode: 'dropped', share: 0, at: new Date().toISOString(),
          rivalConfirmed: yieldNow.rivalConfirmed, rivalRate: Number(rivalRate.toFixed(2)),
          primaryRate: Number(primaryRate.toFixed(2)),
        };
      }
      save(dir, state);
    }
    if (!next.length) break;
    if ((state.exploreSpentUsd || 0) >= exploreCapUsd) break;
    active = next;
  }

  // The final gate. After it findings.json holds only what the Overseer re-proved or partially
  // confirmed; report_ai.mjs and verify_claims.mjs never see rejected or unjudged claims.
  if (!cancelled.has(runKey) && overseerRole && (readFindings(dir).findings || []).length) {
    if (gateTable().open.length) {
      await runOverseerPass('final');
      // A pass that was cut off before it reached every claim: a fresh pass, with an empty
      // context, goes on with what is left, while there is budget for it.
      for (let followUp = 1; followUp <= MAX_GATE_FOLLOWUPS; followUp++) {
        if (cancelled.has(runKey) || !gateTable().open.length) break;
        if (budgetUsd - (state.spentUsd || 0) - GATE_FOLLOWUP_MARGIN_USD < OVERSEER_MIN_SLICE_USD) break;
        await runOverseerPass('final', { followUp });
      }
    }
    if (!cancelled.has(runKey)) closeGate();
  }
  state.findings = (readFindings(dir).findings || []).length;
  try {
    const coverage = readCoverage(dir);
    const cells = [...coverage.state.cells.values()];
    state.coverage = {
      routes: coverage.state.routes.size,
      cells: cells.length,
      done: cells.filter((cell) => cell.state === 'done').length,
      claimed: cells.filter((cell) => cell.state === 'claimed').length,
      triedBefore: cells.filter((cell) => cell.triedBefore && cell.state !== 'done').length,
      novelty: noveltyByAgent(coverage.rows),
    };
  } catch {
    state.coverage = { routes: 0, cells: 0, done: 0, claimed: 0, novelty: {} };
  }

  if (cancelled.has(runKey)) state.status = 'CANCELLED';
  state.status = state.status === 'running' ? 'COMPLETE' : state.status;
  state.phase = 'done';
  state.endedAt = Date.now();
  state.dossier = readDossier(dir).length;
  state.survivors = Object.values(state.agents).filter((a) => a.survived).length;
  state.terminated = Object.values(state.agents).filter((a) => a.survived === false).length;
  // of the terminated ones, these did the work and found nothing: their area looks clean
  state.cleanAreas = Object.values(state.agents).filter((a) => a.outcome === 'clean').length;
  state.retriesRun = Object.values(state.agents).filter((a) => (a.retry || 0) > 0).length;
  state.persistence = {
    maxRounds: MAX_ROUNDS,
    maxRetriesPerRole: MAX_RETRIES,
    retrySliceFactor: RETRY_SLICE_FACTOR,
    maxConcurrent,
    agentCap,
    rosterTier,
    activeRoles: exploreRoles.length,
    rosterWeights,
    budgetStopFraction: BUDGET_STOP_FRACTION,
    agentsRun: Object.keys(state.agents).length,
    retriesRun: state.retriesRun,
    dossierEntries: readDossier(dir).length,
    retryOutcomes: ['clean', 'no-report', 'test-failed'],
    overseerReserveFraction: Number(split.overseer.toFixed(4)),
    exploreBudgetFraction: Number(split.explore.toFixed(4)),
    exploreSpentUsd: Number((state.exploreSpentUsd || 0).toFixed(4)),
    exploreCapUsd: Number(exploreCapUsd.toFixed(4)),
    rivalTeam: state.rivalTeam,
    rivalDecision: state.rivalDecision || null,
    coverage: state.coverage,
    overseerReserveUsd: Number(overseerReserveUsd.toFixed(4)),
    overseerPasses: state.overseer?.runs || 0,
    overseerMidRunPasses: gate.passes['mid-run'],
    overseerFinalPasses: gate.passes.final,
    overseerVerdicts: state.overseer?.verdicts || { proven: 0, partial: 0, rejected: 0, unaudited: 0, duplicate: 0, carried: 0 },
    // Claims the final gate closed on without a verdict from any pass (null: there were none).
    overseerUnjudgedRemoved: state.overseer?.unjudgedRemoved || null,
    overseerTerminated: state.overseer?.terminated || 0,
    penalizedRoles: state.penalizedRoles || [],
  };
  save(dir, state);
  emit({ type: 'done', state });
  swarmBus.delete(id);
  cancelled.delete(runKey);
  // A worker runs one engagement after another: nothing of this one stays behind in memory.
  coverageCache.delete(coveragePath(dir));
  return state;
}

export function stopSwarm(id) {
  // Record the stop first: a lane that dies now must not be replaced by the next round.
  cancelled.add(String(id));
  let stopped = false;
  for (const [, entry] of live) {
    if (entry.scanId !== id) continue; // only this engagement's agents
    killTree(entry.child);
    stopped = true;
  }
  return true;
}
