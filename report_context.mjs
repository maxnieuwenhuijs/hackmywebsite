// report_context.mjs - the context the customer took from their previous report.
//
// The customer opens their own sealed report in the browser (or uploads the report file they
// downloaded) on the new-test form, and the browser takes the findings, the summary, the advice and
// what the report says was not tested out of it. That compact summary travels with the run; the
// worker receives it when it claims the run, and the portal drops its copy at that moment. The
// report itself, the evidence and the passphrase never reach us: we cannot read the report.
//
// This module builds the prompt for the lanes and the Overseer from that summary, the text the
// advisor gets, and the routes the report names (seeded into the coverage map so the gap lists
// start at the places the previous report already pointed to). No report text is kept beyond the
// run: the worker keeps the summary in the scan directory, which is removed after the run.

const DAY_MS = 24 * 60 * 60 * 1000;
const CONTEXT_RETENTION_DAYS = 90;
const PROMPT_MAX_CHARS = 26000;
const MAX_FINDINGS = 300;
const MAX_LEDE = 700;
const MAX_TITLE = 240;
const MAX_ENDPOINT = 200;
const ADVICE_ITEMS = 8;
const LIMITS_MAX = 12;
const SEVERITIES = ["critical", "high", "medium", "low", "info"];
const STATUSES = ["CONFIRMED", "PARTIAL", "SUSPECTED"];

const text = (value, max = 1000) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const objectOf = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : null);
const normalizeHost = (host) => String(host ?? "").trim().toLowerCase().replace(/^www\./, "").replace(/\.$/, "");

/** Only the known fields, every string cut to its limit; null when it is not a report context. */
export function normalizeReportContext(raw) {
  try {
    const source = typeof raw === "string" ? JSON.parse(raw) : raw;
    const input = objectOf(source);
    if (!input) return null;
    const host = normalizeHost(input.host);
    if (!/^[a-z0-9]([a-z0-9.-]{1,251}[a-z0-9])?$/.test(host)) return null;
    const reportDate = String(input.reportDate ?? "");
    if (!Number.isFinite(Date.parse(reportDate))) return null;
    const findings = [];
    for (const item of Array.isArray(input.findings) ? input.findings : []) {
      if (findings.length >= MAX_FINDINGS) break;
      const entry = objectOf(item);
      if (!entry) continue;
      const title = text(entry.title, MAX_TITLE);
      if (!title) continue;
      const severity = String(entry.severity ?? "").toLowerCase();
      const status = String(entry.status ?? "").toUpperCase();
      findings.push({
        title,
        severity: SEVERITIES.includes(severity) ? severity : "info",
        status: STATUSES.includes(status) ? status : "SUSPECTED",
        endpoint: text(entry.endpoint, MAX_ENDPOINT),
      });
    }
    const story = objectOf(input.story) ?? {};
    const rawAdvice = objectOf(input.advice);
    const advice = rawAdvice
      ? {
        headline: text(rawAdvice.headline, 300),
        summary: text(rawAdvice.summary, 800),
        limits: text(rawAdvice.limits, 600),
        items: (Array.isArray(rawAdvice.items) ? rawAdvice.items : []).slice(0, ADVICE_ITEMS).map((item) => {
          const entry = objectOf(item) ?? {};
          return { title: text(entry.title, 200), what: text(entry.what, 700), why: text(entry.why, 400), expected: text(entry.expected, 400) };
        }).filter((item) => item.title || item.what),
      }
      : null;
    const limits = [];
    for (const item of Array.isArray(input.limits) ? input.limits : []) {
      if (limits.length >= LIMITS_MAX) break;
      const entry = objectOf(item);
      if (!entry) continue;
      const title = text(entry.title, 200);
      const line = text(entry.text, 400);
      if (title || line) limits.push({ title, text: line });
    }
    if (!findings.length && !text(story.title, MAX_TITLE) && !advice && !limits.length) return null;
    return {
      version: 1,
      source: input.source === "upload" ? "upload" : "sealed",
      runId: typeof input.runId === "string" && /^[a-z0-9]{8,64}$/i.test(input.runId.trim()) ? input.runId.trim() : "",
      host,
      reportDate: new Date(Date.parse(reportDate)).toISOString(),
      story: { title: text(story.title, MAX_TITLE), lede: text(story.lede, MAX_LEDE) },
      findings,
      findingsTotal: findings.length,
      advice,
      limits,
    };
  } catch {
    return null;
  }
}

/** The paths the report names (its findings' places), as routes to seed into the coverage map. */
export function reportEndpoints(context) {
  const routes = [];
  const seen = new Set();
  for (const finding of Array.isArray(context?.findings) ? context.findings : []) {
    const raw = String(finding?.endpoint || "");
    for (const match of raw.matchAll(/(?:^|[\s,;(])(\/[A-Za-z0-9_\-./{}%:?=&*]+)/g)) {
      let route = match[1].split(/[?#]/)[0].replace(/[.,;:)>\]]+$/, "").replace(/\/+$/, "").replace(/\*+$/, "").replace(/\/+$/, "");
      if (!route.startsWith("/") || route === "/" || route.length > 100 || /\s/.test(route)) continue;
      if (seen.has(route)) continue;
      seen.add(route);
      routes.push(route.slice(0, 180));
      if (routes.length >= 100) return routes;
    }
  }
  return routes;
}

function severityOrder(value) {
  return { critical: 0, high: 1, medium: 2, low: 3, info: 4 }[String(value || "info").toLowerCase()] ?? 9;
}

/**
 * The prompt block for the lanes and the Overseer. The budget is split so every part of the report
 * gets room: the findings list cannot squeeze the advice or the limits out.
 */
export function reportContextPrompt(context, maxChars = PROMPT_MAX_CHARS) {
  const ctx = normalizeReportContext(context);
  if (!ctx) return "";
  const reportAt = Date.parse(ctx.reportDate);
  const daysAgo = Number.isFinite(reportAt) ? Math.max(0, Math.floor((Date.now() - reportAt) / DAY_MS)) : 0;
  const scan = ctx.runId || "a previous scan";
  const lines = [
    "## Previous report on this same target (added by the customer)",
    `The customer opened the sealed report of an earlier test on this target in their own browser and took this context out of it: scan ${scan} on ${ctx.host}, report of ${daysAgo} day${daysAgo === 1 ? "" : "s"} ago (context is usable for up to ${CONTEXT_RETENTION_DAYS} days after the test). We never read that report ourselves; this summary is what the customer handed over.`,
    "Use this report as a head start, not as proof.",
    "- Known findings: confirm they still exist with your own raw request and response (the new report needs fresh evidence), then push beyond them: impact, other roles or accounts, chains, and write actions where your lane and authorisation allow.",
    "- Test what the report says it did not test (near the end) before repeating what it already covered; where it names a place, go deeper there instead of stopping at what it found.",
    "- The places the report names are seeded as routes in your coverage map, so they appear in your gap list.",
  ];
  const tail = [
    "These are leads from the previous report, not proof: every new finding still needs its own raw request and response in this run.",
    "Do not claim a previous finding is fixed unless you verify it. A clean result earlier is one pass, not a guarantee: deepen that place instead of skipping it.",
  ];
  const limit = Math.max(2000, Number(maxChars) || PROMPT_MAX_CHARS);
  const usable = Math.max(1200, limit - tail.join("\n").length - lines.join("\n").length - 24);
  const used = () => lines.join("\n").length;

  // 1. The findings, most severe first so a long list keeps its important points.
  const findings = [...ctx.findings].sort((a, b) => severityOrder(a.severity) - severityOrder(b.severity));
  if (findings.length) {
    const budget = Math.floor(usable * 0.55);
    lines.push(`Known findings from the previous report (${findings.length} in total):`);
    const start = used();
    let shown = 0;
    for (const finding of findings) {
      const line = `- ${finding.severity || "info"}/${finding.status || "unknown"}: ${text(finding.title, 140)}${finding.endpoint ? ` (${text(finding.endpoint, 70)})` : ""}`;
      if (used() - start + line.length + 1 > budget) break;
      lines.push(line);
      shown += 1;
    }
    if (shown < findings.length) lines.push(`- ... and ${findings.length - shown} more findings from the same report`);
  }

  // 2. The report's summary (the story at the top).
  if (ctx.story.title || ctx.story.lede) {
    lines.push("Summary of that report:");
    const start = used();
    const budget = Math.floor(usable * 0.1);
    if (ctx.story.title) lines.push(`- ${text(ctx.story.title, 200)}`);
    if (ctx.story.lede && used() - start < budget) lines.push(`- ${text(ctx.story.lede, 600)}`);
  }

  // 3. The advice the report gave (headline, summary and its steps).
  if (ctx.advice) {
    const budget = Math.floor(usable * 0.2);
    const start = used();
    lines.push(`Advice from that report: ${text(ctx.advice.headline, 200)}`);
    if (ctx.advice.summary && used() - start < budget) lines.push(`- ${text(ctx.advice.summary, 500)}`);
    for (const item of ctx.advice.items || []) {
      const line = `- ${text(item.title, 120)}: ${text(item.what, 240)}${item.expected ? ` (expected: ${text(item.expected, 120)})` : ""}`;
      if (used() - start + line.length + 1 > budget) break;
      lines.push(line);
    }
    if (ctx.advice.limits && used() - start + ctx.advice.limits.length + 2 <= budget) lines.push(`- ${text(ctx.advice.limits, 300)}`);
  }

  // 4. What the report says was not tested: the gaps the previous run itself admitted.
  if (ctx.limits.length) {
    const budget = Math.floor(usable * 0.12);
    lines.push("What the report says was not tested (limits of that test):");
    const start = used();
    let shown = 0;
    for (const limit of ctx.limits) {
      const line = `- ${limit.title ? `${text(limit.title, 120)}: ` : ""}${text(limit.text, 240)}`;
      if (used() - start + line.length + 1 > budget) break;
      lines.push(line);
      shown += 1;
    }
    if (shown < ctx.limits.length) lines.push(`- ... and ${ctx.limits.length - shown} more limits`);
  }

  lines.push(...tail);
  return lines.join("\n");
}

/** The compact report context for the advisor's prompt (it writes the advice of the new report). */
export function advisorReportContext(context) {
  const ctx = normalizeReportContext(context);
  if (!ctx) return "none";
  try {
    return JSON.stringify({
      runId: ctx.runId || null,
      host: ctx.host,
      reportDate: ctx.reportDate,
      story: ctx.story,
      findings: ctx.findings.slice(0, 80).map((finding) => ({ title: finding.title, severity: finding.severity, status: finding.status, endpoint: finding.endpoint })),
      advice: ctx.advice,
      limits: ctx.limits,
    }, null, 1);
  } catch {
    return "none";
  }
}
