// handoff-selftest.mjs - deterministic self-test for the rerun handoff (handoff.mjs).
// Usage: node handoff-selftest.mjs   (exit 0 = all assertions passed, 1 = failure)
//
// No network, no swarm run. Builds a synthetic finished scan, lets the worker path persist the
// handoff, deletes the scan directory as the worker does, and checks that the next run gets the
// previous findings and tested areas (and nothing from benchmarks or demo reports), that tested
// areas come back as "tried before" gaps to go deeper on, and that the customer preview and the
// backfilled handoffs carry the same data without report text, evidence or cost.
import fs from "node:fs";
import path from "node:path";

const HERE = import.meta.dirname;
const SCRATCH = path.join(HERE, "handoff-test");
const SCANS = path.join(SCRATCH, "scans");
const HANDOFFS = path.join(SCRATCH, "handoff");

process.env.HMW_SCANS_DIR = SCANS;
process.env.HMW_HANDOFF_DIR = HANDOFFS;
const { writeHandoff, buildHandoff, saveHandoff, previewContext, pruneHandoffs, pruneOldScans, previousScan, priorPayload, priorContext } = await import("./handoff.mjs");
const { coverageState, gapsFor, noveltyByAgent } = await import("./coverage.mjs");
const { seedPriorCoverage, laneGaps, rolePrompt, ROLES } = await import("./swarm.mjs");

const NOW = Date.now();
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const iso = (at) => new Date(at).toISOString();

let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name}${detail ? `\n      ${detail}` : ""}`);
  }
}

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
};
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCANS, { recursive: true });
fs.mkdirSync(HANDOFFS, { recursive: true });

// ---------- a finished scan, as the swarm leaves it behind ----------
const SRC = path.join(SCANS, "run-prev");
fs.mkdirSync(path.join(SRC, "agents"), { recursive: true });
writeJson(path.join(SRC, "scan.json"), {
  id: "run-prev", url: "https://klant.example/", host: "klant.example", status: "COMPLETE", mode: "pentest",
  budgetUsd: 21.65, spentUsd: 18.4, startedAt: NOW - 2 * HOUR, endedAt: NOW - HOUR,
});
const prevFindings = Array.from({ length: 25 }, (_, i) => ({
  id: `F-${String(i + 1).padStart(2, "0")}`,
  title: i === 0 ? "Klanttabel met jan@klant.example is openbaar" : `Bevinding nummer ${i + 1} op de site`,
  severity: ["high", "medium", "low"][i % 3],
  status: i % 4 === 0 ? "SUSPECTED" : "CONFIRMED",
  endpoint: `GET /pad/${i + 1}`,
  evidence: { observed: `observatie ${i + 1}`, request: `GET /pad/${i + 1}`, response: "200 OK" },
}));
const prevTested = Array.from({ length: 25 }, (_, i) => `test ${i + 1}: /pad/${i + 1} geprobeerd met status ${200 + i}`);
writeJson(path.join(SRC, "findings.json"), { findings: prevFindings, tested: prevTested, summary: "samenvatting" });
writeJson(path.join(SRC, "advice.nl.json"), {
  headline: "Beveilig eerst de adminpagina's",
  summary: "Deze run vond veel ernstige problemen.",
  limits: "Meer dekking geeft geen garantie.",
  items: [
    { title: "Sluit /admin af", what: "Zet auth voor de adminroutes.", why: "Iedereen kan nu meekijken.", expected: "Anonieme bezoeker krijgt 401.", extraBudgetUsd: 5 },
    { title: "Beperk de alerts-API", what: "Rate limit op e-mail-keyed endpoints.", why: "Onbeperkt misbruik.", expected: "429 na 20 pogingen.", extraBudgetUsd: 4 },
  ],
});
fs.writeFileSync(path.join(SRC, "coverage.jsonl"), [
  { op: "route", route: "/admin/alerts", agent: "mapper" },
  { op: "route", route: "/api/subscriber", agent: "mapper" },
  { op: "route", route: "/admin", agent: "mapper" },
  { op: "claim", route: "/admin/alerts", class: "authz-bypass", agent: "authz-r1" },
  { op: "done", route: "/admin/alerts", class: "authz-bypass", agent: "authz-r1" },
  { op: "done", route: "/admin/alerts", class: "idor", agent: "authz-r1" },
  { op: "done", route: "/api/subscriber", class: "api-auth", agent: "api-r1" },
  { op: "claim", route: "/admin", class: "authz-bypass", agent: "authz-r1" },
].map((row) => JSON.stringify(row)).join("\n") + "\n");

// ---------- the worker keeps the handoff, then removes the scan directory ----------
const kept = writeHandoff(SRC, { lang: "nl" });
check("writeHandoff keeps a handoff file for the host",
  Boolean(kept) && fs.existsSync(path.join(HANDOFFS, "klant.example.json")) && kept.findings === 25,
  JSON.stringify(kept));
const handoffFile = readJson(path.join(HANDOFFS, "klant.example.json"));
check("the handoff file masks personal data before it is written",
  !fs.readFileSync(path.join(HANDOFFS, "klant.example.json"), "utf8").includes("jan@klant.example")
  && handoffFile.findings[0].title.includes("j***@klant.example"),
  handoffFile.findings[0].title);
check("the handoff keeps no report text and no evidence excerpt",
  handoffFile.advice === undefined
  && handoffFile.findings.every((f) => f.observed === undefined && Object.keys(f).sort().join(",") === "endpoint,n,severity,status,title"),
  JSON.stringify({ keys: Object.keys(handoffFile), findingKeys: Object.keys(handoffFile.findings[0] || {}) }));
check("the handoff remembers the mode and depth of the previous run",
  handoffFile.mode === "pentest" && handoffFile.aggressive === false,
  JSON.stringify({ mode: handoffFile.mode, aggressive: handoffFile.aggressive }));
fs.rmSync(SRC, { recursive: true, force: true }); // what the worker does after sealing the report

// ---------- the next run on the same host ----------
const prior = priorPayload("klant.example", "run-next");
check("priorPayload returns the previous run from the handoff file (the scan dir is gone)",
  prior?.scanId === "run-prev" && prior?.status === "COMPLETE" && prior?.findings.length === 25,
  JSON.stringify(prior && { scanId: prior.scanId, findings: prior.findings.length }));
check("priorPayload carries every previous finding (not a top-12 sample)",
  prior?.findings.length === 25 && prior?.findingCount === 25 && prior.findings.some((f) => f.title === "Bevinding nummer 25 op de site"),
  JSON.stringify({ findings: prior?.findings?.length, count: prior?.findingCount }));
check("priorPayload carries no advice: the report's advice is not part of the context",
  prior?.advice === undefined && !JSON.stringify(prior).includes("Beveilig eerst de adminpagina's"),
  JSON.stringify(prior && Object.keys(prior)));
check("priorPayload carries the tested areas from the coverage map",
  Array.isArray(prior?.coverage?.done) && prior?.coverage.done.length === 2
  && prior.coverage.done.some((cell) => cell.route === "/admin/alerts" && cell.classes.includes("authz-bypass") && cell.classes.includes("idor")),
  JSON.stringify(prior?.coverage));
check("priorPayload carries the tested notes", prior?.tested?.length === 25 && prior?.testedCount === 25, String(prior?.tested?.length));
check("a run on the www. form and one on the bare host share their context",
  priorPayload("www.klant.example", "next")?.scanId === "run-prev"
  && priorPayload("KLANT.example", "next")?.scanId === "run-prev"
  && priorContext("www.klant.example", "next").includes("scan run-prev on klant.example"),
  JSON.stringify({ www: priorPayload("www.klant.example", "next")?.scanId, upper: priorPayload("KLANT.example", "next")?.scanId }));

const context = priorContext("klant.example", "run-next");
check("priorContext names the previous run and its depth, and tells the agent to go further, not skip",
  context.includes("## Previous engagement on this same target")
  && context.includes("scan run-prev on klant.example")
  && /mode pentest \(active\)/.test(context)
  && /go further than the previous run, not to skip areas/.test(context)
  && /Test those cells better, not again/.test(context)
  && /a clean first pass is not proof that the area is clean/.test(context),
  context.split("\n").slice(0, 7).join(" | "));
check("priorContext lists all 25 previous findings",
  context.includes("Known findings from the previous run (25 in total)")
  && context.includes("Bevinding nummer 2 op de site") && context.includes("Bevinding nummer 25 op de site"),
  context.slice(0, 400));
check("priorContext lists the tested areas per route and class",
  context.includes("Previous tested areas (coverage map: 3 cells done)")
  && context.includes("- /admin/alerts: authz-bypass, idor")
  && context.includes("- /api/subscriber: api-auth"),
  context.split("\n").filter((line) => line.includes("coverage map") || line.includes("- /admin/alerts") || line.includes("- /api/subscriber")).join(" | "));
check("priorContext lists tested notes and no report text or advice",
  context.includes("Previous tested notes") && context.includes("test 25:")
  && !context.includes("Previous advisor conclusion") && !context.includes("Beveilig eerst de adminpagina's") && !context.includes("Sluit /admin af"),
  "tested notes missing or report text leaked into the prompt");
check("priorContext masks personal data and warns that prior findings are not proof",
  !context.includes("jan@klant.example")
  && /not proof: every new finding still needs its own raw request and response/.test(context)
  && /Do not claim a previous finding is fixed unless you verify it/.test(context),
  "masking or proof warning missing");
check("priorContext stays within its character budget", context.length <= 26200, `length=${context.length}`);
check("priorContext still fits when the run has far more findings (the tail always fits)",
  (() => {
    const many = path.join(SCANS, "run-many");
    fs.mkdirSync(many, { recursive: true });
    writeJson(path.join(many, "scan.json"), { id: "run-many", host: "veel.example", url: "https://veel.example/", status: "COMPLETE", startedAt: NOW - 2 * HOUR, endedAt: NOW - HOUR });
    writeJson(path.join(many, "findings.json"), {
      findings: Array.from({ length: 300 }, (_, i) => ({ title: `Lang bevindingstitel nummer ${i + 1} over een beveiligingsprobleem op de site`, severity: "medium", status: "CONFIRMED", endpoint: `GET /some/quite/long/endpoint/path/${i + 1}` })),
      tested: [],
    });
    writeHandoff(many, { lang: "nl" });
    fs.rmSync(many, { recursive: true, force: true });
    const big = priorContext("veel.example", "next");
    return big.length <= 26200 && big.includes("not proof: every new finding still needs its own raw request and response");
  })(),
  "priorContext over budget or tail cut off");

// ---------- benchmarks and demo reports are not a previous customer run ----------
const bench = path.join(SCANS, "bench-quick-flash-20261213");
fs.mkdirSync(bench, { recursive: true });
writeJson(path.join(bench, "scan.json"), { id: "bench-quick-flash-20261213", host: "ander.example", url: "https://ander.example/", status: "COMPLETE", endedAt: 9999999999999 });
writeJson(path.join(bench, "findings.json"), { findings: [{ title: "benchmarkbevinding", severity: "low", status: "CONFIRMED" }], tested: [] });
check("a benchmark directory is not picked as the previous run",
  previousScan("ander.example", "next") === null && priorPayload("ander.example", "next") === null && priorContext("ander.example", "next") === "",
  JSON.stringify(previousScan("ander.example", "next")));

const demo = path.join(SCANS, "customer-demo-run");
fs.mkdirSync(demo, { recursive: true });
writeJson(path.join(demo, "scan.json"), { id: "customer-demo-run", host: "demo.example", url: "https://demo.example/", status: "COMPLETE", demo: true, endedAt: 9999999999999 });
writeJson(path.join(demo, "findings.json"), { findings: [{ title: "demobevinding", severity: "low", status: "CONFIRMED" }], tested: [] });
check("a scan marked as a demo is not picked as the previous run",
  previousScan("demo.example", "next") === null, JSON.stringify(previousScan("demo.example", "next")));

// ---------- the newest run wins, and ISO timestamps compare like epoch numbers ----------
const OLD = path.join(SCANS, "run-oud");
fs.mkdirSync(OLD, { recursive: true });
writeJson(path.join(OLD, "scan.json"), { id: "run-oud", host: "tijd.example", url: "https://tijd.example/", status: "COMPLETE", startedAt: iso(NOW - 20 * DAY), endedAt: iso(NOW - 19 * DAY) });
writeJson(path.join(OLD, "findings.json"), { findings: [{ title: "oud", severity: "low", status: "CONFIRMED" }], tested: [] });
const NEW = path.join(SCANS, "run-nieuw");
fs.mkdirSync(NEW, { recursive: true });
writeJson(path.join(NEW, "scan.json"), { id: "run-nieuw", host: "tijd.example", url: "https://tijd.example/", status: "COMPLETE", startedAt: iso(NOW - 10 * DAY), endedAt: iso(NOW - 9 * DAY) });
writeJson(path.join(NEW, "findings.json"), { findings: [{ title: "nieuw", severity: "low", status: "CONFIRMED" }], tested: [] });
check("the newest previous run wins when timestamps are ISO strings",
  previousScan("tijd.example", "run-next")?.scan?.id === "run-nieuw",
  JSON.stringify(previousScan("tijd.example", "run-next")?.scan));
check("excluding the current run falls back to the older one",
  previousScan("tijd.example", "run-nieuw")?.scan?.id === "run-oud",
  JSON.stringify(previousScan("tijd.example", "run-nieuw")?.scan));

// A newer run that kept its handoff beats an older scan directory still on disk.
const NEW_RUN = path.join(SCANS, "run-nog-nieuw");
fs.mkdirSync(NEW_RUN, { recursive: true });
writeJson(path.join(NEW_RUN, "scan.json"), { id: "run-nog-nieuw", host: "tijd.example", url: "https://tijd.example/", status: "COMPLETE", startedAt: iso(NOW - 5 * DAY), endedAt: iso(NOW - 4 * DAY) });
writeJson(path.join(NEW_RUN, "findings.json"), { findings: [{ title: "nog nieuwer", severity: "high", status: "CONFIRMED" }], tested: ["nieuwe test"] });
writeHandoff(NEW_RUN, { lang: "nl" });
fs.rmSync(NEW_RUN, { recursive: true, force: true });
check("a handoff file for a newer run wins over older scan directories",
  previousScan("tijd.example", "run-next")?.kind === "handoff" && previousScan("tijd.example", "run-next")?.scan?.id === "run-nog-nieuw",
  JSON.stringify(previousScan("tijd.example", "run-next")?.scan));

// A local test scan directory that happens to be newer must not replace the worker's handoff.
const LOKAAL = path.join(SCANS, "run-lokaal");
fs.mkdirSync(LOKAAL, { recursive: true });
writeJson(path.join(LOKAAL, "scan.json"), { id: "run-lokaal", host: "tijd.example", url: "https://tijd.example/", status: "COMPLETE", startedAt: iso(NOW - 3 * DAY), endedAt: iso(NOW - 2 * DAY) });
writeJson(path.join(LOKAAL, "findings.json"), { findings: [{ title: "lokale testrun", severity: "low", status: "CONFIRMED" }], tested: [] });
check("the worker's handoff beats a newer leftover scan directory",
  previousScan("tijd.example", "run-next")?.kind === "handoff" && previousScan("tijd.example", "run-next")?.scan?.id === "run-nog-nieuw",
  JSON.stringify(previousScan("tijd.example", "run-next")?.scan));

// Writing again for the same host replaces the old handoff (one file per host).
check("a new run for the same host replaces the previous handoff",
  readJson(path.join(HANDOFFS, "klant.example.json")).scanId === "run-prev" && fs.readdirSync(HANDOFFS).filter((f) => f.startsWith("klant.example")).length === 1,
  JSON.stringify(fs.readdirSync(HANDOFFS)));

// ---------- a run without coverage still hands off what it has (an advice file is ignored) ----------
const BARE = path.join(SCANS, "run-bare");
fs.mkdirSync(BARE, { recursive: true });
writeJson(path.join(BARE, "scan.json"), { id: "run-bare", host: "kaal.example", url: "https://kaal.example/", status: "PARTIAL", startedAt: NOW - 2 * HOUR, endedAt: NOW - HOUR });
writeJson(path.join(BARE, "findings.json"), { findings: [{ title: "Kale bevinding", severity: "low", status: "SUSPECTED", endpoint: "GET /kaal" }], tested: [] });
const bareKept = writeHandoff(BARE, { lang: "nl" });
fs.rmSync(BARE, { recursive: true, force: true });
const bare = priorPayload("kaal.example", "next");
check("a run without coverage still hands off its findings, and keeps no advice",
  Boolean(bareKept) && bare?.advice === undefined && bare?.coverage === null && bare?.findings?.length === 1 && /Kale bevinding/.test(priorContext("kaal.example", "next")),
  JSON.stringify({ kept: bareKept, advice: bare?.advice, coverage: bare?.coverage, findings: bare?.findings?.length }));
check("writeHandoff returns null when there is no scan to keep",
  writeHandoff(path.join(SCRATCH, "bestaat-niet"), { lang: "nl" }) === null,
  "expected null for a missing scan directory");

// ---------- a read-only previous run asks an active run to test those cells deeper ----------
const RECON = path.join(SCANS, "run-recon");
fs.mkdirSync(RECON, { recursive: true });
writeJson(path.join(RECON, "scan.json"), { id: "run-recon", host: "recon.example", url: "https://recon.example/", status: "COMPLETE", mode: "recon", aggressive: false, startedAt: NOW - 2 * HOUR, endedAt: NOW - HOUR });
writeJson(path.join(RECON, "findings.json"), { findings: [{ title: "Recon-bevinding", severity: "low", status: "SUSPECTED", endpoint: "GET /x" }], tested: [] });
writeHandoff(RECON, { lang: "nl" });
fs.rmSync(RECON, { recursive: true, force: true });
const reconToPentest = priorContext("recon.example", "next", undefined, { mode: "pentest", aggressive: false });
const reconToRecon = priorContext("recon.example", "next", undefined, { mode: "recon", aggressive: false });
check("a read-only previous run + an active current run tells the lane to test those cells deeper",
  /previous run was a read-only Quick scan/.test(reconToPentest)
  && /test those cells deeper first/.test(reconToPentest)
  && /mode recon \(read-only\)/.test(reconToPentest)
  && !/previous run was a read-only Quick scan/.test(reconToRecon),
  JSON.stringify({ toPentest: /previous run was a read-only Quick scan/.test(reconToPentest), toRecon: /previous run was a read-only Quick scan/.test(reconToRecon) }));

// ---------- the previous run's tested surface comes back as gaps to go deeper on ----------
const SEED = path.join(SCANS, "coverage-seed-test");
fs.mkdirSync(SEED, { recursive: true });
fs.writeFileSync(path.join(SEED, "coverage.jsonl"), "");
const seedPrior = priorPayload("klant.example", "next"); // handoff: 3 routes; done: /admin/alerts authz-bypass + idor, /api/subscriber api-auth
const seededRows = seedPriorCoverage(SEED, seedPrior);
const seededState = coverageState(fs.readFileSync(path.join(SEED, "coverage.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
const authzGaps = gapsFor(seededState, "authz", 24);
const triedGaps = authzGaps.filter((gap) => gap.triedBefore);
const freshGaps = authzGaps.filter((gap) => !gap.triedBefore);
check("seedPriorCoverage brings the previous routes and tested cells into this run's map",
  seededRows === 6 && seededState.routes.size === 3 && seededState.cells.size === 3,
  JSON.stringify({ seededRows, routes: seededState.routes.size, cells: seededState.cells.size }));
check("previously tested cells stay in the gaps (tried before, to go deeper) and fresh cells come first",
  triedGaps.length === 2
  && triedGaps.some((gap) => gap.route === "/admin/alerts" && gap.class === "idor")
  && triedGaps.some((gap) => gap.route === "/admin/alerts" && gap.class === "authz-bypass")
  && freshGaps.length === 13
  && authzGaps.findIndex((gap) => gap.triedBefore) > authzGaps.map((gap) => gap.triedBefore).lastIndexOf(false),
  JSON.stringify({ total: authzGaps.length, tried: triedGaps.map((gap) => `${gap.route}#${gap.class}`), fresh: freshGaps.length }));
check("a tried-before cell counts as done only when this run marks it done with its own evidence",
  (() => {
    const after = coverageState([
      ...fs.readFileSync(path.join(SEED, "coverage.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)),
      { op: "done", route: "/admin/alerts", class: "idor", agent: "authz-r9", evidence: "GET /admin/alerts 200 with customer rows" },
    ]);
    const gapsAfter = gapsFor(after, "authz", 24);
    return !gapsAfter.some((gap) => gap.route === "/admin/alerts" && gap.class === "idor")
      && gapsAfter.some((gap) => gap.route === "/admin/alerts" && gap.class === "authz-bypass" && gap.triedBefore);
  })(),
  "marking a tried-before cell done did not clear it from the gaps");
check("going deeper on a tried-before cell is not counted as new surface in the novelty scoreboard",
  (() => {
    const rows = fs.readFileSync(path.join(SEED, "coverage.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const novelty = noveltyByAgent([
      ...rows,
      { op: "claim", route: "/admin/alerts", class: "idor", agent: "authz-r9" },
      { op: "claim", route: "/admin/alerts", class: "privilege", agent: "authz-r9" },
    ]);
    return novelty["authz-r9"] === 1;
  })(),
  "prior cells were counted as novelty");
check("the lane prompt shows fresh cells and tried-before cells (go deeper) separately",
  (() => {
    const authz = ROLES.find((role) => role.id === "authz");
    const prompt = rolePrompt(authz, { url: "https://klant.example/", host: "klant.example", mode: "pentest", aggressive: false, sliceUsd: 1, history: "", scanDir: SEED, gaps: authzGaps, pass: null });
    return prompt.includes("Cells nobody has tested yet.")
      && prompt.includes("Cells the previous run tried once: do not skip them")
      && prompt.includes("- /admin/alerts - idor (tried before; go deeper)")
      && prompt.includes("- /admin/alerts - privilege")
      && !prompt.includes("Untested surface for your lens");
  })(),
  "lane prompt misses the fresh/tried split");
check("seedPriorCoverage skips noisy 'routes' from the previous run (e.g. a whole sentence)",
  (() => {
    const dir = path.join(SCANS, "coverage-noise-test");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "coverage.jsonl"), "");
    const n = seedPriorCoverage(dir, { coverage: { routes: ["/schoon", "/vies (90-route wordlist sweep: a, b, c)", "/ook-schoon"], done: [{ route: "/schoon", classes: ["idor"] }, { route: "/vies (90-route wordlist sweep: a, b, c)", classes: ["idor"] }] } });
    const rows = fs.readFileSync(path.join(dir, "coverage.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    fs.rmSync(dir, { recursive: true, force: true });
    return n === 3 && rows.filter((row) => row.op === "route").length === 2 && rows.filter((row) => row.op === "prior").length === 1
      && rows.every((row) => !/\s/.test(row.route));
  })(),
  "noisy route entries were seeded into the map");
check("laneGaps keeps tried-before cells in the list even when there are many fresh cells",
  (() => {
    // The previous run knew many routes: fresh cells would fill any plain top-N. The split has to
    // keep the tried-before cells (go deeper) in the lane's list.
    const extra = Array.from({ length: 40 }, (_, i) => ({ op: "route", route: `/extra-${i + 1}`, agent: "mapper", at: new Date().toISOString() }));
    fs.appendFileSync(path.join(SEED, "coverage.jsonl"), extra.map((row) => JSON.stringify(row)).join("\n") + "\n");
    const gaps = laneGaps(SEED, "authz");
    const fresh = gaps.filter((gap) => !gap.triedBefore);
    const tried = gaps.filter((gap) => gap.triedBefore);
    return gaps.length === 10 && fresh.length === 8 && tried.length === 2
      && tried.some((gap) => gap.route === "/admin/alerts" && (gap.class === "idor" || gap.class === "authz-bypass"));
  })(),
  "tried-before cells dropped out of the lane gap list");
fs.rmSync(SEED, { recursive: true, force: true });

// ---------- the customer preview: tested areas and tested notes, no report text, no cost ----------
const PREVIEW = path.join(SCANS, "preview-src");
fs.mkdirSync(PREVIEW, { recursive: true });
const previewNotes = Array.from({ length: 35 }, (_, i) => (i === 34 ? "notitie 35: mail naar jan@klant.example gevonden" : `notitie ${i + 1}: probe op /pad-${i + 1} gaf 200`));
writeJson(path.join(PREVIEW, "findings.json"), {
  findings: [{ title: "Preview-bevinding", severity: "high", status: "CONFIRMED", endpoint: "GET /admin/x" }],
  tested: previewNotes,
});
fs.writeFileSync(path.join(PREVIEW, "coverage.jsonl"), [
  { op: "route", route: "/admin/x", agent: "mapper", at: iso(NOW) },
  { op: "route", route: "/api/y", agent: "mapper", at: iso(NOW) },
  { op: "claim", route: "/admin/x", class: "idor", agent: "authz-r1", at: iso(NOW) },
  { op: "done", route: "/admin/x", class: "idor", agent: "authz-r1", evidence: "bewijs", at: iso(NOW) },
  { op: "done", route: "/api/y", class: "sqli", agent: "injector-r1", evidence: "bewijs", at: iso(NOW) },
  { op: "claim", route: "/admin/x", class: "xss", agent: "injector-r1", at: iso(NOW) },
].map((row) => JSON.stringify(row)).join("\n") + "\n");
const preview = previewContext(PREVIEW);
check("previewContext carries the tested areas, the counts and the tested notes",
  Boolean(preview) && preview.testedRoutes === 2 && preview.testedCells === 2 && preview.routesKnown === 2
  && preview.tested.some((cell) => cell.route === "/admin/x" && cell.classes.includes("idor"))
  && preview.tested.some((cell) => cell.route === "/api/y" && cell.classes.includes("sqli"))
  && preview.notesCount === 35 && preview.testedNotes.length === 30 && preview.testedNotes[29].includes("j***@klant.example"),
  JSON.stringify(preview && { tested: preview.tested, routes: preview.testedRoutes, cells: preview.testedCells, known: preview.routesKnown, notes: preview.testedNotes.length }));
check("previewContext keeps no report text, evidence or cost and stays under the portal's coverage limit",
  Boolean(preview) && !/advice|headline|budget|spent|observed|evidence|request|response/i.test(JSON.stringify(preview))
  && JSON.stringify(preview).length <= 9000,
  JSON.stringify(preview && { keys: Object.keys(preview), length: JSON.stringify(preview).length }));
fs.rmSync(PREVIEW, { recursive: true, force: true });

// ---------- a handoff built from portal rows (backfill): findings + coverage summary, no detail ----------
const endedBackfill = NOW - 5 * DAY;
const builtBackfill = buildHandoff({
  scan: {
    scanId: "run-backfill", host: "backfill.example", url: "https://backfill.example/", status: "INCONCLUSIVE",
    mode: "pentest", aggressive: false, budgetUsd: 990, spentUsd: 0,
    startedAt: new Date(endedBackfill - 2 * HOUR).toISOString(), endedAt: new Date(endedBackfill).toISOString(),
  },
  findings: [
    { title: "Oude bevinding met jan@klant.example", severity: "high", status: "confirmed", endpoint: "GET /admin/alerts" },
    { title: "Tweede bevinding", severity: "medium", status: "suspected", endpoint: "GET /api/x" },
  ],
  coverage: { routes: [], done: [], routesKnown: 1072, routesDone: 0, cellsDone: 188, cellsTotal: 193 },
});
const savedBackfill = saveHandoff(builtBackfill);
const backfillPrior = priorPayload("backfill.example", "next");
const backfillContext = priorContext("backfill.example", "next", undefined, { mode: "pentest", aggressive: false });
check("a handoff built from portal rows (backfill) is read back like a worker handoff, masked",
  Boolean(savedBackfill) && backfillPrior?.scanId === "run-backfill" && backfillPrior?.findings?.length === 2
  && backfillPrior?.mode === "pentest" && backfillPrior?.findings?.[0]?.status === "CONFIRMED"
  && !JSON.stringify(builtBackfill).includes("jan@klant.example") && builtBackfill.findings[0].title.includes("j***@klant.example"),
  JSON.stringify({ saved: savedBackfill, prior: backfillPrior && { scan: backfillPrior.scanId, findings: backfillPrior.findings?.length, mode: backfillPrior.mode, status: backfillPrior.findings?.[0]?.status } }));
check("the prompt gets the coverage counts of an old run as a summary, without claiming per-route detail",
  backfillContext.includes("Previous coverage (summary only): 1072 routes known, 188 test cells done.")
  && !backfillContext.includes("Previous tested areas (coverage map:")
  && /go further than the previous run, not to skip areas/.test(backfillContext),
  backfillContext.split("\n").filter((line) => line.startsWith("Previous")).join(" | "));

// ---------- a big run: every section survives the prompt budget ----------
const BIG = path.join(SCANS, "run-groot");
fs.mkdirSync(BIG, { recursive: true });
writeJson(path.join(BIG, "scan.json"), { id: "run-groot", host: "groot.example", url: "https://groot.example/", status: "COMPLETE", startedAt: NOW - 2 * HOUR, endedAt: NOW - HOUR, budgetUsd: 21.65 });
writeJson(path.join(BIG, "findings.json"), {
  findings: Array.from({ length: 140 }, (_, i) => ({
    title: `Bevinding ${i + 1}: een beschrijving van een beveiligingsprobleem met ongeveer de lengte die agenten schrijven`,
    severity: ["high", "medium", "low"][i % 3], status: i % 5 === 0 ? "SUSPECTED" : "CONFIRMED",
    endpoint: `GET /pad/naar/het/probleem/${i + 1}`, evidence: { observed: `observatie ${i + 1}` },
  })),
  tested: Array.from({ length: 100 }, (_, i) => `test ${i + 1}: /pad/${i + 1} geprobeerd met status ${200 + i} en een korte toelichting`),
});
writeJson(path.join(BIG, "advice.nl.json"), {
  headline: "Beveilig de adminpagina's nu",
  summary: "Deze run vond veel ernstige problemen op de beheerpagina's en de API's.",
  limits: "Meer dekking geeft geen garantie.",
  items: [
    { title: "Sluit /admin af", what: "Zet auth voor de adminroutes.", why: "Iedereen kan meekijken.", expected: "401 voor anoniem.", extraBudgetUsd: 5 },
    { title: "Beperk de alerts-API", what: "Rate limit op de e-mail-keyed endpoints.", why: "Onbeperkt misbruik.", expected: "429 na 20 pogingen.", extraBudgetUsd: 4 },
    { title: "Test de admin-API's", what: "Controleer alle /api/admin-routes op auth.", why: "Sommige zijn open.", expected: "Elke route geeft 401.", extraBudgetUsd: 3 },
    { title: "Controleer de tokens", what: "Kijk of tokens in antwoorden lekken.", why: "PATCH lekt ze.", expected: "Geen token in respons.", extraBudgetUsd: 2 },
  ],
});
fs.writeFileSync(path.join(BIG, "coverage.jsonl"), [
  ...Array.from({ length: 30 }, (_, i) => ({ op: "route", route: `/admin/pagina-${i + 1}`, agent: "mapper" })),
  ...Array.from({ length: 39 }, (_, i) => ({ op: "done", route: `/admin/pagina-${i + 1}`, class: ["authz-bypass", "idor", "api-auth"][i % 3], agent: "authz-r1" })),
].map((row) => JSON.stringify(row)).join("\n") + "\n");
writeHandoff(BIG, { lang: "nl" });
fs.rmSync(BIG, { recursive: true, force: true });
const bigContext = priorContext("groot.example", "next");
check("big run: all 140 findings, tested areas and tested notes are in the prompt, no advice",
  bigContext.length <= 26200
  && bigContext.includes("Known findings from the previous run (140 in total):")
  && bigContext.includes("- /admin/pagina-1: authz-bypass")
  && bigContext.includes("Previous tested areas (coverage map:")
  && bigContext.includes("Previous tested notes (100 in total):")
  && bigContext.includes("- test 100:")
  && !bigContext.includes("Previous advisor conclusion")
  && !bigContext.includes("Beveilig de adminpagina's nu")
  && !bigContext.includes("Sluit /admin af")
  && bigContext.includes("not proof: every new finding still needs its own raw request and response"),
  JSON.stringify({
    length: bigContext.length,
    findingsHeader: bigContext.includes("Known findings from the previous run (140 in total):"),
    coverageCell: bigContext.includes("- /admin/pagina-1: authz-bypass"),
    tested: bigContext.includes("- test 100:"),
    adviceLeaked: bigContext.includes("Previous advisor conclusion") || bigContext.includes("Sluit /admin af"),
    tail: bigContext.includes("not proof: every new finding still needs its own raw request and response"),
  }));

// ---------- context is usable for 90 days, no longer ----------
// A run that ended 91 days ago: no handoff is written for it and its scan directory is ignored.
const OUD = path.join(SCANS, "run-oud-context");
fs.mkdirSync(OUD, { recursive: true });
writeJson(path.join(OUD, "scan.json"), { id: "run-oud-context", host: "verlopen.example", url: "https://verlopen.example/", status: "COMPLETE", startedAt: NOW - 91 * DAY - 2 * HOUR, endedAt: NOW - 91 * DAY });
writeJson(path.join(OUD, "findings.json"), { findings: [{ title: "Oude bevinding", severity: "high", status: "CONFIRMED", endpoint: "GET /oud" }], tested: ["oude test"] });
const oudKept = writeHandoff(OUD, { lang: "nl" });
check("writeHandoff keeps nothing for a run that ended more than 90 days ago",
  oudKept === null, JSON.stringify(oudKept));
check("a scan directory older than 90 days is not used as previous context",
  previousScan("verlopen.example", "next") === null && priorPayload("verlopen.example", "next") === null && priorContext("verlopen.example", "next") === "",
  JSON.stringify(previousScan("verlopen.example", "next")));
fs.rmSync(OUD, { recursive: true, force: true });

// A run 89 days old still counts, and its handoff carries the expiry (endedAt + 90 days).
const BIJNA = path.join(SCANS, "run-bijna-context");
fs.mkdirSync(BIJNA, { recursive: true });
const bijnaEnded = NOW - 89 * DAY;
writeJson(path.join(BIJNA, "scan.json"), { id: "run-bijna-context", host: "bijna.example", url: "https://bijna.example/", status: "COMPLETE", startedAt: bijnaEnded - 2 * HOUR, endedAt: bijnaEnded });
writeJson(path.join(BIJNA, "findings.json"), { findings: [{ title: "Bijna verlopen bevinding", severity: "medium", status: "CONFIRMED", endpoint: "GET /bijna" }], tested: ["bijna test"] });
const bijnaKept = writeHandoff(BIJNA, { lang: "nl" });
fs.rmSync(BIJNA, { recursive: true, force: true });
const bijnaHandoff = readJson(path.join(HANDOFFS, "bijna.example.json"));
check("a run 89 days old still hands off its context and records the expiry at 90 days",
  Boolean(bijnaKept) && bijnaKept.expiresAt === bijnaEnded + 90 * DAY && bijnaHandoff.expiresAt === bijnaEnded + 90 * DAY,
  JSON.stringify({ kept: bijnaKept, file: bijnaHandoff?.expiresAt, expected: bijnaEnded + 90 * DAY }));
const bijnaContext = priorContext("bijna.example", "next");
check("priorContext says how old the context is and that it is kept for 90 days",
  /ended 89 days ago \(context is kept for 90 days after a run\)/.test(bijnaContext),
  bijnaContext.split("\n").slice(0, 3).join(" | "));

// A handoff file that passed its expiry is ignored at once, even before the cleanup removed it.
const oudHandoff = readJson(path.join(HANDOFFS, "bijna.example.json"));
writeJson(path.join(HANDOFFS, "bijna.example.json"), { ...oudHandoff, endedAt: NOW - 91 * DAY, expiresAt: NOW - 1 * DAY });
check("a handoff past its 90-day expiry is ignored even while the file is still there",
  previousScan("bijna.example", "next") === null && priorPayload("bijna.example", "next") === null && priorContext("bijna.example", "next") === "",
  JSON.stringify({ scan: previousScan("bijna.example", "next"), file: fs.existsSync(path.join(HANDOFFS, "bijna.example.json")) }));

// pruneHandoffs removes expired files (and files without a usable time); a fresh one stays.
writeJson(path.join(HANDOFFS, "stale.example.json"), { version: 1, scanId: "run-stale", host: "stale.example", endedAt: NOW - 100 * DAY, expiresAt: NOW - 10 * DAY });
writeJson(path.join(HANDOFFS, "kapot.example.json"), { version: 1, host: "kapot.example" });
const pruned = pruneHandoffs();
check("pruneHandoffs deletes handoff files past their 90-day window",
  pruned >= 2
  && !fs.existsSync(path.join(HANDOFFS, "stale.example.json"))
  && !fs.existsSync(path.join(HANDOFFS, "kapot.example.json"))
  && !fs.existsSync(path.join(HANDOFFS, "bijna.example.json")),
  JSON.stringify({ pruned, files: fs.readdirSync(HANDOFFS) }));
check("a fresh handoff survives the prune",
  fs.existsSync(path.join(HANDOFFS, "klant.example.json")) && fs.existsSync(path.join(HANDOFFS, "groot.example.json")),
  JSON.stringify(fs.readdirSync(HANDOFFS)));
check("writeHandoff prunes an expired handoff of another host while it writes a fresh one",
  (() => {
    writeJson(path.join(HANDOFFS, "oud-andere.example.json"), { version: 1, scanId: "run-oud-andere", host: "oud-andere.example", endedAt: NOW - 120 * DAY, expiresAt: NOW - 30 * DAY });
    const fresh = path.join(SCANS, "run-fris");
    fs.mkdirSync(fresh, { recursive: true });
    writeJson(path.join(fresh, "scan.json"), { id: "run-fris", host: "fris.example", url: "https://fris.example/", status: "COMPLETE", startedAt: NOW - 2 * HOUR, endedAt: NOW - HOUR });
    writeJson(path.join(fresh, "findings.json"), { findings: [{ title: "Frisse bevinding", severity: "low", status: "CONFIRMED" }], tested: [] });
    writeHandoff(fresh, { lang: "nl" });
    fs.rmSync(fresh, { recursive: true, force: true });
    return !fs.existsSync(path.join(HANDOFFS, "oud-andere.example.json")) && fs.existsSync(path.join(HANDOFFS, "fris.example.json"));
  })(),
  JSON.stringify(fs.readdirSync(HANDOFFS)));

// ---------- kept scan directories are pruned at 90 days too (bench/demo untouched) ----------
const OUDE_SCAN = path.join(SCANS, "klant-oude-scan");
fs.mkdirSync(OUDE_SCAN, { recursive: true });
writeJson(path.join(OUDE_SCAN, "scan.json"), { id: "klant-oude-scan", host: "oud.example", url: "https://oud.example/", status: "COMPLETE", startedAt: NOW - 95 * DAY - 2 * HOUR, endedAt: NOW - 95 * DAY });
fs.writeFileSync(path.join(OUDE_SCAN, "rapport.nl.html"), "plaintext report that must not outlive the retention window");
const OUD_BENCH = path.join(SCANS, "bench-oud-20260101");
fs.mkdirSync(OUD_BENCH, { recursive: true });
writeJson(path.join(OUD_BENCH, "scan.json"), { id: "bench-oud-20260101", host: "bench.example", status: "COMPLETE", startedAt: NOW - 200 * DAY, endedAt: NOW - 200 * DAY });
const OUD_DEMO = path.join(SCANS, "demo-oud-20260101");
fs.mkdirSync(OUD_DEMO, { recursive: true });
writeJson(path.join(OUD_DEMO, "scan.json"), { id: "demo-oud-20260101", host: "demo.example", status: "COMPLETE", startedAt: NOW - 200 * DAY, endedAt: NOW - 200 * DAY });
const scansPruned = pruneOldScans();
check("pruneOldScans removes a scan directory past 90 days (kept evidence or report text does not stay)",
  scansPruned >= 1 && !fs.existsSync(OUDE_SCAN),
  JSON.stringify({ scansPruned, exists: fs.existsSync(OUDE_SCAN) }));
check("pruneOldScans leaves benchmark/demo directories and fresh scan directories alone",
  fs.existsSync(OUD_BENCH) && fs.existsSync(OUD_DEMO) && fs.existsSync(LOKAAL),
  JSON.stringify({ bench: fs.existsSync(OUD_BENCH), demo: fs.existsSync(OUD_DEMO), fresh: fs.existsSync(LOKAAL) }));

// ---------- a host with no history gets an empty handoff, not a crash ----------
check("an unknown host gets no prior payload and an empty context",
  priorPayload("nooit-gezien.example", "next") === null && priorContext("nooit-gezien.example", "next") === "",
  "unexpected history for an unknown host");

console.log("");
console.log(`handoff-selftest: ${passed} passed, ${failed} failed`);
console.log(`scratch: ${path.relative(HERE, SCRATCH)}`);
process.exitCode = failed ? 1 : 0;
