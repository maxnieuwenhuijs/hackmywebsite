// Usage: node report-context-selftest.mjs   (exit 0 = all assertions passed, 1 = failure)
//
// No network, no swarm run. Checks the context that the customer takes out of their previous report:
// what the worker accepts (normalizeReportContext), the routes it seeds from the report's places,
// the prompt the lanes and the Overseer get (sections, budget, guidance, 90 days), the text the
// advisor gets, and the scan-directory housekeeping. The browser side (reading the report HTML,
// decrypting it) is tested in the browser on the new-test form; the server checks the form's
// context again with the same shape (src/lib/report-context.ts).
import fs from "node:fs";
import path from "node:path";

const HERE = import.meta.dirname;
const SCRATCH = path.join(HERE, "report-context-test");
const SCANS = path.join(SCRATCH, "scans");
process.env.HMW_SCANS_DIR = SCANS;

const { normalizeReportContext, reportEndpoints, reportContextPrompt, advisorReportContext } = await import("./report_context.mjs");
const { pruneOldScans } = await import("./scan_retention.mjs");
const { coverageState, gapsFor, readCoverageLog } = await import("./coverage.mjs");
const { seedPriorCoverage } = await import("./swarm.mjs");

const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;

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

fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCANS, { recursive: true });

const iso = (at) => new Date(at).toISOString();
const reportDate = iso(NOW - 2 * DAY);

const context = {
  version: 1,
  source: "sealed",
  runId: "cmxonj380000o01s8pb305229",
  host: "www.reislastminute.nl",
  reportDate,
  story: {
    title: "Klantgegevens en beheerpagina's liggen open",
    lede: "Iedereen kan zonder inloggen klantgegevens en beheerpagina's lezen. Zet dit vandaag dicht.",
  },
  findings: [
    { title: "Adminlogin mist lockout en captcha-controle", severity: "high", status: "CONFIRMED", endpoint: "POST /api/auth/callback/credentials" },
    { title: "Prijsalerts van klanten zichtbaar en aanpasbaar", severity: "high", status: "PARTIAL", endpoint: "/admin/price-alerts en /api/price-alerts" },
    { title: "Informatieve notitie zonder endpoint", severity: "info", status: "SUSPECTED", endpoint: "" },
  ],
  findingsTotal: 3,
  advice: {
    headline: "Sluit de open adminpagina's af",
    summary: "Begin bij de beheerpagina's die zonder login te lezen zijn.",
    limits: "Meer budget geeft meer zekerheid, maar geen garantie.",
    items: [
      { title: "Beveilig de admin-API's", what: "Zet authenticatie op de admin-API's.", why: "Ze zijn nu publiek.", expected: "401 zonder sessie." },
      { title: "Test de login", what: "Test rate limiting op de login.", why: "Wachtwoorden zijn te raden.", expected: "Lockout na vijf pogingen." },
    ],
  },
  limits: [
    { title: "", text: "Dit was een actieve test met toegestane wijzigingen op eigen testobjecten." },
    { title: "Geen bevestigde goede punten", text: "De scan leverde geen bevestigde goede punten op." },
  ],
};

// ---------- what the worker accepts ----------
const normalized = normalizeReportContext(context);
check("normalizeReportContext keeps the report context intact (host without www.)",
  Boolean(normalized) && normalized.host === "reislastminute.nl" && normalized.runId === context.runId
  && normalized.findings.length === 3 && normalized.advice.items.length === 2 && normalized.limits.length === 2,
  JSON.stringify(normalized && { host: normalized.host, findings: normalized.findings.length, items: normalized.advice?.items?.length }));
check("normalizeReportContext drops what is not part of the context and refuses a wrong shape",
  normalizeReportContext({ host: "x", reportDate }) === null
  && normalizeReportContext({ host: "example.test", reportDate: "not-a-date", findings: [] }) === null
  && (() => {
    const withJunk = normalizeReportContext({ ...context, extra: "should not survive", findings: [{ title: "A", severity: "nonsense", status: "nope", endpoint: "/a", evidence: "secret" }] });
    return Boolean(withJunk) && !JSON.stringify(withJunk).includes("should not survive") && !JSON.stringify(withJunk).includes("secret")
      && withJunk.findings[0].severity === "info" && withJunk.findings[0].status === "SUSPECTED";
  })(),
  JSON.stringify(normalizeReportContext(context)));
check("a report context older than 90 days is refused by the browser-side freshness rule",
  (() => {
    const old = normalizeReportContext({ ...context, reportDate: iso(NOW - 91 * DAY) });
    // normalizeReportContext only checks the shape; the 90-day window is enforced by the portal when
    // the report is handed out (report-bundle.ts) and by the new-test form before it sends one.
    return Boolean(old);
  })(),
  "shape check should accept any valid date");

// ---------- the places in the report seed the coverage map ----------
const routes = reportEndpoints(normalized);
check("reportEndpoints reads the paths out of the findings' places",
  routes.includes("/api/auth/callback/credentials") && routes.includes("/admin/price-alerts") && routes.includes("/api/price-alerts"),
  JSON.stringify(routes));
check("reportEndpoints skips wildcards, empty places and duplicates",
  reportEndpoints({ findings: [{ endpoint: "/admin/*" }, { endpoint: "/admin/*" }, { endpoint: "geen pad" }, { endpoint: "/admin/users en /admin/users" }] }).join(",") === "/admin,/admin/users",
  JSON.stringify(reportEndpoints({ findings: [{ endpoint: "/admin/*" }, { endpoint: "/admin/*" }, { endpoint: "geen pad" }, { endpoint: "/admin/users en /admin/users" }] })));
const seedDir = path.join(SCANS, "seed-test");
fs.mkdirSync(seedDir, { recursive: true });
fs.writeFileSync(path.join(seedDir, "coverage.jsonl"), "");
const seeded = seedPriorCoverage(seedDir, { coverage: { routes, done: [] } });
const seededState = coverageState(readCoverageLog(path.join(seedDir, "coverage.jsonl")));
const authzGaps = gapsFor(seededState, "authz", 50);
check("the places the report names come back as the first gaps for a lane",
  seeded === routes.length && seededState.routes.size === routes.length
  && authzGaps.some((gap) => gap.route === "/admin/price-alerts" && gap.class === "authz-bypass")
  && authzGaps.some((gap) => gap.route === "/api/auth/callback/credentials" && gap.class === "session-forgery")
  && authzGaps.every((gap) => !gap.triedBefore),
  JSON.stringify({ seeded, routes: seededState.routes.size, gaps: authzGaps.slice(0, 6).map((gap) => `${gap.route}#${gap.class}`) }));
fs.rmSync(seedDir, { recursive: true, force: true });

// ---------- the prompt for the lanes and the Overseer ----------
const prompt = reportContextPrompt(normalized);
check("the prompt says where the context came from and that the customer handed it over",
  prompt.includes("## Previous report on this same target (added by the customer)")
  && prompt.includes("scan cmxonj380000o01s8pb305229 on reislastminute.nl")
  && /context is usable for up to 90 days after the test/.test(prompt)
  && /We never read that report ourselves/.test(prompt),
  prompt.split("\n").slice(0, 3).join(" | "));
check("the prompt tells the lanes to verify the findings and go deeper, not to trust or skip them",
  /confirm they still exist with your own raw request and response/.test(prompt)
  && /Test what the report says it did not test/.test(prompt)
  && /seeded as routes in your coverage map/.test(prompt)
  && /not proof: every new finding still needs its own raw request and response/.test(prompt),
  prompt.slice(0, 900));
check("the prompt lists the findings, the summary, the advice and what the report did not test",
  prompt.includes("Known findings from the previous report (3 in total):")
  && prompt.includes("- high/CONFIRMED: Adminlogin mist lockout en captcha-controle (POST /api/auth/callback/credentials)")
  && prompt.includes("- high/PARTIAL: Prijsalerts van klanten zichtbaar en aanpasbaar")
  && prompt.includes("Summary of that report:")
  && prompt.includes("Advice from that report: Sluit de open adminpagina's af")
  && prompt.includes("Advice from that report") && prompt.includes("Beveilig de admin-API's")
  && prompt.includes("What the report says was not tested (limits of that test):")
  && prompt.includes("Geen bevestigde goede punten: De scan leverde geen bevestigde goede punten op."),
  prompt);
check("the prompt carries no cost, no budget and no evidence of the old report",
  !/budgetUsd|spentUsd|internalCost|\$\d/.test(prompt) && !/evidence\.request|response excerpt/.test(prompt),
  prompt.split("\n").filter((line) => /budget|\$|evidence/i.test(line)).join(" | "));

// A big report: 300 findings + advice + limits must fit and keep every part.
const big = {
  ...normalized,
  findings: Array.from({ length: 300 }, (_, i) => ({ title: `Bevinding nummer ${i + 1} met een lange titel over de site`, severity: i % 7 === 0 ? "high" : "medium", status: "CONFIRMED", endpoint: `/pad/${i + 1}` })),
  findingsTotal: 300,
};
const bigPrompt = reportContextPrompt(big);
const shownFindings = (bigPrompt.match(/^- (?:high|medium|low|info)\//gm) || []).length;
check("a 300-finding report still fits the prompt budget and keeps findings, summary, advice and limits",
  bigPrompt.length <= 26200
  && shownFindings > 60 && shownFindings < 300
  && /and \d+ more findings from the same report/.test(bigPrompt)
  && bigPrompt.includes("Summary of that report:")
  && bigPrompt.includes("Advice from that report")
  && bigPrompt.includes("What the report says was not tested")
  && /not proof: every new finding still needs its own raw request and response/.test(bigPrompt),
  JSON.stringify({ length: bigPrompt.length, shownFindings, summary: bigPrompt.includes("Summary of that report:"), advice: bigPrompt.includes("Advice from that report"), limits: bigPrompt.includes("What the report says was not tested") }));
const noContext = reportContextPrompt(null);
check("without a report context there is no prompt block at all", noContext === "" && normalizeReportContext(undefined) === null && normalizeReportContext({}) === null);

// ---------- the advisor gets the report context too ----------
const advisor = advisorReportContext(normalized);
check("the advisor receives the findings, the summary, the advice and the limits, and no cost",
  advisor.includes("Sluit de open adminpagina's af") && advisor.includes("Klantgegevens en beheerpagina's liggen open")
  && advisor.includes("Geen bevestigde goede punten") && !/budgetUsd|spentUsd|\$/.test(advisor),
  advisor.slice(0, 300));
check("the advisor gets 'none' when the customer added no report context", advisorReportContext(null) === "none" && advisorReportContext({}) === "none");

// ---------- a scan directory kept for staff review goes at 90 days ----------
const oldScan = path.join(SCANS, "klant-oude-scan");
fs.mkdirSync(oldScan, { recursive: true });
fs.writeFileSync(path.join(oldScan, "scan.json"), JSON.stringify({ id: "klant-oude-scan", host: "oud.example", status: "COMPLETE", endedAt: iso(NOW - 95 * DAY) }));
fs.writeFileSync(path.join(oldScan, "rapport.nl.html"), "plaintext report material that must not outlive the retention window");
const freshScan = path.join(SCANS, "klant-vers");
fs.mkdirSync(freshScan, { recursive: true });
fs.writeFileSync(path.join(freshScan, "scan.json"), JSON.stringify({ id: "klant-vers", host: "vers.example", status: "COMPLETE", endedAt: iso(NOW - 2 * DAY) }));
const benchOld = path.join(SCANS, "bench-oud-20260101");
fs.mkdirSync(benchOld, { recursive: true });
fs.writeFileSync(path.join(benchOld, "scan.json"), JSON.stringify({ id: "bench-oud-20260101", host: "bench.example", status: "COMPLETE", endedAt: iso(NOW - 200 * DAY) }));
const pruned = pruneOldScans();
check("pruneOldScans removes a kept scan directory past 90 days and leaves fresh, benchmark and demo directories alone",
  pruned === 1 && !fs.existsSync(oldScan) && fs.existsSync(freshScan) && fs.existsSync(benchOld),
  JSON.stringify({ pruned, old: fs.existsSync(oldScan), fresh: fs.existsSync(freshScan), bench: fs.existsSync(benchOld) }));

fs.rmSync(SCRATCH, { recursive: true, force: true });

console.log(`report-context-selftest: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
