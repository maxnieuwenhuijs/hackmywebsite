// The agent team on the homepage (src/components/swarm-roles.tsx and swarm-team.tsx) says what the
// swarm does: which agents work in which test, and what the Overseer does with their findings. This
// test holds those sentences against swarm.mjs itself, so the page cannot drift from the engine.
// It describes the swarm engine (HMW_SCAN_ENGINE=swarm on the worker); no server and no database.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ROLES, applyOverseerReport, selectRoster } from "../../../../swarm.mjs";
import { swarmEngineArgs } from "../../../../worker/engine-start.mjs";
import { packagePriceCents } from "../../src/lib/packages.ts";
import { internalCapCents } from "../../src/lib/pricing.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const messages = (locale) => JSON.parse(fs.readFileSync(path.join(here, "../../messages", `${locale}.json`), "utf8"));
const team = messages("en").swarmRoles;

// Every roster the swarm can pick: small and large budgets, recon and active, with and without consent.
const rosters = [];
for (const mode of ["swarm", "recon"]) {
  for (const budgetUsd of [1, 5, 8, 18, 21, 86, 215, 1000]) {
    for (const aggressive of [false, true]) {
      for (const rival of [false, true]) rosters.push({ mode, budgetUsd, aggressive, rival, roles: selectRoster({ mode, budgetUsd, aggressive, rival }) });
    }
  }
}

test("Mapper, Access and Injector work in every test", () => {
  // Access is the authz lane on the run page.
  for (const roster of rosters) {
    for (const role of ["mapper", "authz", "injector"]) assert.ok(roster.roles.includes(role), `${role} in ${JSON.stringify(roster)}`);
  }
  for (const id of ["mapper", "access", "injector"]) assert.equal(team.agents[id].when, "In every test");
});

test("Impact only works in a Deep test, the one test that may change data", () => {
  // Impact is the exploiter and chain lanes. They join only an aggressive run, and only Deep is aggressive
  // (src/lib/authorization.ts: aggressive = tier === "DEEP").
  for (const roster of rosters) {
    const impact = roster.roles.includes("exploiter") || roster.roles.includes("chain");
    if (impact) assert.ok(roster.aggressive, `Impact without consent: ${JSON.stringify(roster)}`);
  }
  assert.ok(rosters.some((roster) => roster.roles.includes("exploiter") && roster.roles.includes("chain")), "a Deep test has Impact");
  assert.match(team.agents.impact.when, /\bDeep\b/);
  assert.match(fs.readFileSync(path.join(here, "../../src/lib/authorization.ts"), "utf8"), /const aggressive = tier === "DEEP";/);
  const exploiter = ROLES.find((role) => role.id === "exploiter");
  assert.match(exploiter.brief, /Revert each change and prove the revert/);
});

test("the other specialists on the page are lanes of the swarm", () => {
  const ids = Object.keys(team.more.agents);
  assert.deepEqual(ids, ["frontend", "api", "cloud", "session", "logic"]);
  for (const id of ids) assert.ok(ROLES.some((role) => role.id === id), `${id} is a role in swarm.mjs`);
  const component = fs.readFileSync(path.join(here, "../../src/components/swarm-team.tsx"), "utf8");
  for (const id of ids) assert.match(component, new RegExp(`id: "${id}"`), `the page shows ${id}`);
});

// The roster each package really gets: the portal's mode and consent per tier (src/lib/assessments.ts),
// the adapter's mode and budget (worker/scan-adapter.mjs), the worker's arguments for the swarm
// (worker/engine-start.mjs) and the swarm's own choice (selectRoster).
const PACKAGE_RUNS = [
  { tier: "RECON", mode: "RECON", aggressive: false },
  { tier: "PENTEST", mode: "PENTEST", aggressive: false },
  { tier: "DEEP", mode: "PENTEST", aggressive: true },
];

function packageRosters() {
  const assessments = fs.readFileSync(path.join(here, "../../src/lib/assessments.ts"), "utf8");
  const adapter = fs.readFileSync(path.join(here, "../../../../worker/scan-adapter.mjs"), "utf8");
  assert.match(adapter, /const mode = String\(run\?\.mode \|\| ''\)\.toUpperCase\(\) === 'PENTEST' \? 'pentest' : 'recon';/);
  assert.match(adapter, /const budgetUsd = capCents \/ 100 \/ fx;/);
  const fx = Number(/const DEFAULT_USD_EUR_RATE = ([\d.]+);/.exec(adapter)?.[1]);
  assert.ok(fx > 0, "the adapter's default exchange rate");
  return Object.fromEntries(
    PACKAGE_RUNS.map((run) => {
      assert.match(assessments, new RegExp(`id: "${run.tier}",[\\s\\S]*?mode: "${run.mode}",\\s*aggressive: ${run.aggressive},`), `${run.tier} in assessments.ts`);
      const budgetUsd = internalCapCents(packagePriceCents(run.tier)) / 100 / fx;
      const args = swarmEngineArgs({ id: run.tier, mode: run.mode === "PENTEST" ? "pentest" : "recon", aggressive: run.aggressive, budgetUsd });
      return [run.tier, selectRoster(args)];
    }),
  );
}

test("each specialist works in the tests the page says: Frontend, API and Cloud in every one, Session and Logic in a Pentest and a Deep test", () => {
  const rosters = packageRosters();
  const component = fs.readFileSync(path.join(here, "../../src/components/swarm-team.tsx"), "utf8");
  const shown = Object.fromEntries([...component.matchAll(/\{ id: "([a-z]+)", name: "[^"]+", icon: "[^"]+", when: "([a-zA-Z]+)" \}/g)].map((match) => [match[1], match[2]]));
  assert.deepEqual(Object.keys(shown), ["frontend", "api", "cloud", "session", "logic"]);
  for (const [id, when] of Object.entries(shown)) {
    const runsIn = Object.keys(rosters).filter((tier) => rosters[tier].includes(id));
    const expected = when === "every" ? ["RECON", "PENTEST", "DEEP"] : ["PENTEST", "DEEP"];
    assert.deepEqual(runsIn, expected, `${id} is shown as "${when}" and runs in ${runsIn.join(", ")}`);
  }
  // The four on the cards, per package.
  for (const tier of ["RECON", "PENTEST", "DEEP"]) {
    for (const role of ["mapper", "authz", "injector"]) assert.ok(rosters[tier].includes(role), `${role} in ${tier}`);
  }
  for (const tier of ["RECON", "PENTEST"]) assert.ok(!rosters[tier].includes("exploiter") && !rosters[tier].includes("chain"), `no Impact in ${tier}`);
  assert.ok(rosters.DEEP.includes("exploiter") && rosters.DEEP.includes("chain"), "Impact in a Deep test");
  assert.equal(team.more.when.every, team.agents.mapper.when, "the same words as on the cards");
});

test("the Overseer leads every swarm, only reads and repeats every high and critical claim", () => {
  const overseer = ROLES.find((role) => role.id === "overseer");
  assert.ok(overseer?.leader, "the Overseer is the leader");
  assert.match(overseer.brief, /Re-run every high and critical claim with your own safe tool calls/);
  assert.match(overseer.brief, /Read and probe only: no state-changing\s+request/);
  // Its budget is set aside before the others start.
  const swarm = fs.readFileSync(path.join(here, "../../../../swarm.mjs"), "utf8");
  const slice = Number(/const OVERSEER_SLICE = ([\d.]+);/.exec(swarm)?.[1]);
  assert.ok(slice > 0 && slice < 1, "a share of the budget is reserved for the Overseer");
  assert.match(swarm, /const exploreCapUsd = budgetUsd \* split\.explore;/);
  assert.equal(Object.keys(team.overseer.steps).length, 5);
});

test("a finding the Overseer rejects never reaches the report, and the agent that claimed it is taken off", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hmw-overseer-"));
  try {
    const findings = [
      { id: "F-01", title: "Invoice of another customer", severity: "high", status: "CONFIRMED", agent: "authz-r1" },
      { id: "F-02", title: "Admin page without login", severity: "critical", status: "CONFIRMED", agent: "logic-r1" },
      { id: "F-03", title: "Verbose error", severity: "low", status: "SUSPECTED", agent: "injector-r1" },
    ];
    fs.writeFileSync(path.join(dir, "findings.json"), JSON.stringify({ findings }));
    const state = { id: "test", agents: { "logic-r1": { id: "logic-r1", role: "logic", survived: true } } };
    const report = {
      overseer: {
        verdicts: [
          { findingId: "F-01", verdict: "PROVEN", why: "reproduced", reproduced: "GET /api/invoices/1042 200" },
          { findingId: "F-02", verdict: "REJECTED", why: "the page asks for a login" },
          { findingId: "F-03", verdict: "PARTIAL", why: "error seen, no data" },
        ],
        penalties: [{ agent: "logic-r1", reason: "claimed an open admin page", terminate: true }],
      },
    };
    applyOverseerReport(dir, state, report);
    const kept = JSON.parse(fs.readFileSync(path.join(dir, "findings.json"), "utf8")).findings;
    assert.deepEqual(kept.map((finding) => [finding.title, finding.status]), [
      ["Invoice of another customer", "CONFIRMED"],
      ["Verbose error", "SUSPECTED"],
    ]);
    assert.ok(state.penalizedRoles.includes("logic"), "the agent is taken off the test");
    assert.equal(state.agents["logic-r1"].survived, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("every language has the whole team: four steps per agent, five for the Overseer, all five specialists", () => {
  const dir = path.join(here, "../../messages");
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".json"))) {
    const roles = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")).swarmRoles;
    for (const id of ["mapper", "access", "injector", "impact"]) {
      assert.deepEqual(Object.keys(roles.agents[id].steps), ["0", "1", "2", "3"], `${file}: steps of ${id}`);
      assert.ok(roles.agents[id].when, `${file}: when of ${id}`);
    }
    assert.deepEqual(Object.keys(roles.overseer.steps), ["0", "1", "2", "3", "4"], `${file}: Overseer steps`);
    assert.deepEqual(Object.keys(roles.more.agents), ["frontend", "api", "cloud", "session", "logic"], `${file}: specialists`);
    assert.deepEqual(Object.keys(roles.more.when), ["every", "pentestDeep"], `${file}: when the specialists work`);
    assert.equal(roles.more.when.every, roles.agents.mapper.when, `${file}: "every test" in the same words as on the cards`);
    assert.match(roles.more.when.pentestDeep, /Pentest/, `${file}: names the Pentest`);
    assert.match(roles.more.when.pentestDeep, /Deep/, `${file}: names the Deep test`);
    assert.match(roles.overseer.text, /Overseer/, `${file}: the Overseer keeps its name`);
    assert.match(roles.agents.injector.text, /Mapper/, `${file}: the Mapper keeps its name`);
  }
});
