// The context taken from a previous report, for the next test on the same site.
//
// The customer opens their own sealed report (or uploads the report file they downloaded) in this
// browser, and the context is taken from that report right here: the findings, the summary, the
// advice and what the report says was not tested. The report as a whole, the evidence and the
// passphrase never leave the browser; only this compact summary travels with the new test, and the
// worker takes it from the portal when the run starts (the portal removes its copy at that moment).
// We do not keep a context of our own: a report older than 90 days is gone, so its context cannot be
// used either.

export const CONTEXT_MAX_AGE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

export type ReportSeverity = "critical" | "high" | "medium" | "low" | "info";
export type ReportFindingStatus = "CONFIRMED" | "PARTIAL" | "SUSPECTED";

export type ReportContextFinding = {
  n?: number;
  title: string;
  severity: ReportSeverity;
  status: ReportFindingStatus;
  endpoint: string;
};

export type ReportContextAdviceItem = { title: string; what: string; why: string; expected: string };

export type ReportContextAdvice = {
  headline: string;
  summary: string;
  limits: string;
  items: ReportContextAdviceItem[];
};

export type ReportContextLimit = { title: string; text: string };

/** The compact summary of a report that travels with the next test. */
export type ReportContext = {
  version: 1;
  /** sealed: opened from the portal's sealed report in this browser; upload: read from a file the customer picked. */
  source: "sealed" | "upload";
  runId?: string;
  host: string;
  /** When the report was made (the run ended), ISO. The context is usable for 90 days after it. */
  reportDate: string;
  story: { title: string; lede: string };
  findings: ReportContextFinding[];
  findingsTotal: number;
  advice: ReportContextAdvice | null;
  limits: ReportContextLimit[];
};

/** What extractReportDocument reads from a report HTML file, before it is tied to a run or domain. */
export type ExtractedReport = {
  host: string;
  reportDate: string | null;
  story: { title: string; lede: string };
  findings: ReportContextFinding[];
  advice: ReportContextAdvice | null;
  limits: ReportContextLimit[];
};

const MAX_FINDINGS = 300;
const MAX_LEDE = 700;
const MAX_TITLE = 240;
const MAX_ENDPOINT = 200;
const MAX_HEADLINE = 300;
const MAX_SUMMARY = 800;
const MAX_ADVICE_LIMITS = 600;
const MAX_ITEM_WHAT = 700;
const MAX_ITEM_SMALL = 400;
const MAX_ITEMS = 8;
const MAX_LIMITS = 12;
const MAX_LIMIT_TITLE = 200;
const MAX_LIMIT_TEXT = 400;
/** The hidden field and the run row stay well under this. */
export const MAX_CONTEXT_JSON_CHARS = 48_000;

const SEVERITIES: ReportSeverity[] = ["critical", "high", "medium", "low", "info"];
const STATUSES: ReportFindingStatus[] = ["CONFIRMED", "PARTIAL", "SUSPECTED"];

const SEV_FROM_REPORT: Record<string, ReportSeverity> = {
  kritiek: "critical", critical: "critical",
  hoog: "high", high: "high",
  middel: "medium", medium: "medium",
  laag: "low", low: "low",
  info: "info", informational: "info",
};

const STATUS_FROM_REPORT: Record<string, ReportFindingStatus> = {
  bevestigd: "CONFIRMED", confirmed: "CONFIRMED",
  deels_bevestigd: "PARTIAL", deels: "PARTIAL", partial: "PARTIAL", "deels bevestigd": "PARTIAL",
  vermoedelijk: "SUSPECTED", vermoed: "SUSPECTED", suspected: "SUSPECTED",
};

// Month names of the eight report languages (nl, en, de, fr, es, it, pt; zh has its own form).
const MONTHS: Record<string, number> = {};
for (const [month, names] of [
    [1, ["januari", "january", "januar", "janvier", "enero", "gennaio", "janeiro"]],
    [2, ["februari", "february", "februar", "février", "febrero", "febbraio", "fevereiro"]],
    [3, ["maart", "march", "märz", "mars", "marzo", "marzo", "março"]],
    [4, ["april", "avril", "abril", "aprile"]],
    [5, ["mei", "may", "mai", "mayo", "maggio", "maio"]],
    [6, ["juni", "june", "juin", "junio", "giugno", "junho"]],
    [7, ["juli", "july", "juillet", "julio", "luglio", "julho"]],
    [8, ["augustus", "august", "août", "agosto"]],
    [9, ["september", "septembre", "septiembre", "settembre", "setembro"]],
    [10, ["oktober", "october", "octobre", "octubre", "ottobre", "outubro"]],
    [11, ["november", "novembre", "noviembre", "novembro"]],
    [12, ["december", "dezember", "décembre", "diciembre", "dicembre", "dezembro"]],
] as Array<[number, string[]]>) {
  for (const name of names) MONTHS[name] = month;
}

/** Lower case, no leading "www.": the same host is one site with and without www. */
export function normalizeHost(host: unknown): string {
  return String(host ?? "").trim().toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
}

function text(value: unknown, max: number): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function nodeText(node: Element | null | undefined, max = 1000): string {
  return text(node?.textContent, max);
}

function isoDate(year: number, month: number, day: number): string | null {
  if (!(year >= 2000 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31)) return null;
  const date = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** The date from the report's eyebrow ("15 december 2026 om 12:02", in any of the report languages). */
function dateFromText(value: string): string | null {
  const raw = String(value || "");
  const iso = raw.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) return isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const zh = raw.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (zh) return isoDate(Number(zh[1]), Number(zh[2]), Number(zh[3]));
  const lower = raw.toLowerCase();
  for (const [name, month] of Object.entries(MONTHS)) {
    const pattern = new RegExp(`(\\d{1,2})\\.?\\s+(?:de\\s+|del\\s+|den\\s+)?${name}\\b[^\\d]{0,12}(\\d{4})`, "i");
    const match = lower.match(pattern);
    if (match) {
      const first = isoDate(Number(match[2]), month, Number(match[1]));
      if (first) return first;
    }
    const en = new RegExp(`${name}\\s+(\\d{1,2}),?\\s+(\\d{4})`, "i");
    const matchEn = lower.match(en);
    if (matchEn) {
      const second = isoDate(Number(matchEn[2]), month, Number(matchEn[1]));
      if (second) return second;
    }
  }
  return null;
}

/** The marker report_kit_build writes into the report head: host=…;date=…;report=… */
function markerOf(doc: Document): Record<string, string> {
  const out: Record<string, string> = {};
  const meta = doc.querySelector('meta[name="hmw-report"]')?.getAttribute("content");
  if (!meta) return out;
  for (const part of meta.split(";")) {
    const at = part.indexOf("=");
    if (at > 0) out[part.slice(0, at).trim().toLowerCase()] = part.slice(at + 1).trim();
  }
  return out;
}

/**
 * Read a hackmywebsite report HTML file (as the customer downloaded it, or as it came out of the
 * sealed bundle). Runs only in the browser: DOMParser is the browser's own, so the report's scripts
 * never run and nothing is loaded from outside.
 */
export function extractReportDocument(html: string): ExtractedReport | null {
  try {
    if (typeof html !== "string" || !html || html.length > 8_000_000) return null;
    const Parser = (globalThis as { DOMParser?: typeof DOMParser }).DOMParser;
    if (!Parser) return null;
    const doc = new Parser().parseFromString(html, "text/html");
    const brand = nodeText(doc.querySelector(".brand__name"), 80).toLowerCase();
    const isReport = Boolean(doc.querySelector("details[data-finding], .story__title, .story__lede, #advies, #grenzen")) && (brand.includes("hackmywebsite") || Boolean(doc.querySelector(".story__title, details[data-finding]")));
    if (!isReport) return null;

    const marker = markerOf(doc);
    const host = normalizeHost(marker.host || nodeText(doc.querySelector(".story__host .story__name"), 120) || nodeText(doc.querySelector(".brand__site"), 120).replace(/^\/+/, ""));
    if (!host) return null;

    const eyebrow = doc.querySelector(".story__eyebrow")?.textContent ?? "";
    const reportDate = dateFromText(marker.date || marker.started || marker.report || "") || dateFromText(eyebrow) || dateFromText(doc.body?.textContent?.slice(0, 4000) ?? "");

    const story = {
      title: nodeText(doc.querySelector(".story__title"), MAX_TITLE),
      lede: nodeText(doc.querySelector(".story__lede"), MAX_LEDE),
    };

    const findings: ReportContextFinding[] = [];
    for (const node of Array.from(doc.querySelectorAll("details[data-finding]")).slice(0, MAX_FINDINGS)) {
      const sevRaw = String(node.getAttribute("data-sev") || "").toLowerCase();
      const statusRaw = String(node.getAttribute("data-status") || "").toLowerCase();
      const title = nodeText(node.querySelector(".finding__title"), MAX_TITLE);
      if (!title) continue;
      const n = Number(node.getAttribute("data-n") || 0);
      findings.push({
        ...(Number.isFinite(n) && n > 0 ? { n } : {}),
        title,
        severity: SEV_FROM_REPORT[sevRaw] ?? "info",
        status: STATUS_FROM_REPORT[statusRaw] ?? "SUSPECTED",
        endpoint: nodeText(node.querySelector("code.where"), MAX_ENDPOINT),
      });
    }

    let advice: ReportContextAdvice | null = null;
    const adv = doc.querySelector("#advies");
    const heading = adv?.querySelector("#advies-titel");
    const card = heading?.parentElement ?? adv;
    if (adv && card) {
      let headline = "";
      let summary = "";
      let limits = "";
      const items: ReportContextAdviceItem[] = [];
      let seenGrid = false;
      for (const child of Array.from(card.children)) {
        const tag = child.tagName.toLowerCase();
        if (tag === "h2" || child.classList.contains("eyebrow")) continue;
        if (tag === "p") {
          const line = text(child.textContent, 900);
          if (!line) continue;
          if (!seenGrid) {
            if (!headline) headline = line.slice(0, MAX_HEADLINE);
            else if (!summary) summary = line.slice(0, MAX_SUMMARY);
          } else if (!limits) {
            limits = line.slice(0, MAX_ADVICE_LIMITS);
          }
          continue;
        }
        if (tag === "div") {
          const articles = Array.from(child.querySelectorAll("article"));
          if (!articles.length) continue;
          seenGrid = true;
          for (const article of articles.slice(0, MAX_ITEMS)) {
            const itemTitle = nodeText(article.querySelector("h3"), 200);
            const paragraphs = Array.from(article.querySelectorAll("p")).map((p) => text(p.textContent, 900)).filter(Boolean);
            const what = (paragraphs[0] || "").slice(0, MAX_ITEM_WHAT);
            const why = (paragraphs[1] || "").slice(0, MAX_ITEM_SMALL);
            const expected = (paragraphs[2] || "").slice(0, MAX_ITEM_SMALL);
            if (itemTitle || what) items.push({ title: itemTitle || `Next step ${items.length + 1}`, what, why, expected });
          }
        }
      }
      if (headline || items.length) advice = { headline, summary, limits, items };
    }

    const limits: ReportContextLimit[] = [];
    const grenzen = doc.querySelector("#grenzen .acc__body");
    if (grenzen) {
      for (const child of Array.from(grenzen.children)) {
        const tag = child.tagName.toLowerCase();
        if (tag === "p") {
          const line = text(child.textContent, MAX_LIMIT_TEXT);
          if (line) limits.push({ title: "", text: line });
        } else if (tag === "ul") {
          for (const li of Array.from(child.querySelectorAll("li")).slice(0, MAX_LIMITS)) {
            const itemTitle = nodeText(li.querySelector("b"), MAX_LIMIT_TITLE);
            const itemText = nodeText(li.querySelector("span"), MAX_LIMIT_TEXT);
            if (itemTitle || itemText) limits.push({ title: itemTitle, text: itemText });
          }
        }
      }
    }

    return {
      host,
      reportDate,
      story,
      findings,
      advice,
      limits: limits.slice(0, MAX_LIMITS),
    };
  } catch {
    return null;
  }
}

/** Tie an extracted report to the chosen domain and its date, as the context that travels with a run. */
export function makeReportContext(input: { source: "sealed" | "upload"; runId?: string; report: ExtractedReport; host?: string; reportDate?: string }): ReportContext {
  const findings = input.report.findings.slice(0, MAX_FINDINGS).map((finding) => ({
    ...(finding.n ? { n: finding.n } : {}),
    title: text(finding.title, MAX_TITLE),
    severity: SEVERITIES.includes(finding.severity) ? finding.severity : "info",
    status: STATUSES.includes(finding.status) ? finding.status : "SUSPECTED",
    endpoint: text(finding.endpoint, MAX_ENDPOINT),
  }));
  const context: ReportContext = {
    version: 1,
    source: input.source,
    ...(input.source === "sealed" && input.runId ? { runId: input.runId } : {}),
    host: normalizeHost(input.host || input.report.host),
    reportDate: input.reportDate || input.report.reportDate || new Date().toISOString(),
    story: {
      title: text(input.report.story.title, MAX_TITLE),
      lede: text(input.report.story.lede, MAX_LEDE),
    },
    findings,
    findingsTotal: findings.length,
    advice: input.report.advice
      ? {
        headline: text(input.report.advice.headline, MAX_HEADLINE),
        summary: text(input.report.advice.summary, MAX_SUMMARY),
        limits: text(input.report.advice.limits, MAX_ADVICE_LIMITS),
        items: input.report.advice.items.slice(0, MAX_ITEMS).map((item) => ({
          title: text(item.title, 200),
          what: text(item.what, MAX_ITEM_WHAT),
          why: text(item.why, MAX_ITEM_SMALL),
          expected: text(item.expected, MAX_ITEM_SMALL),
        })),
      }
      : null,
    limits: input.report.limits.slice(0, MAX_LIMITS).map((limit) => ({
      title: text(limit.title, MAX_LIMIT_TITLE),
      text: text(limit.text, MAX_LIMIT_TEXT),
    })),
  };
  return trimContext(context);
}

/** Keep the encoded context under the limit: drop the least important parts first. */
function trimContext(context: ReportContext): ReportContext {
  const out: ReportContext = { ...context };
  const size = () => JSON.stringify(out).length;
  while (size() > MAX_CONTEXT_JSON_CHARS && out.limits.length > 2) out.limits = out.limits.slice(0, -1);
  while (size() > MAX_CONTEXT_JSON_CHARS && out.advice && out.advice.items.length > 3) out.advice = { ...out.advice, items: out.advice.items.slice(0, -1) };
  while (size() > MAX_CONTEXT_JSON_CHARS && out.findings.length > 20) out.findings = out.findings.slice(0, out.findings.length - 10);
  out.findingsTotal = out.findings.length;
  return out;
}

const objectOf = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const cleanList = (value: unknown, max: number): string => text(value, max);

/**
 * The server's check of what the form sent: only the known fields, every string cut to its limit,
 * and nothing that is not a report context. Returns null when the shape is wrong.
 */
export function sanitizeReportContext(raw: unknown): ReportContext | null {
  const input = typeof raw === "string" ? (() => { try { return JSON.parse(raw); } catch { return null; } })() : raw;
  const source = objectOf(input);
  if (!source) return null;
  const host = normalizeHost(source.host);
  if (!/^[a-z0-9]([a-z0-9.-]{1,251}[a-z0-9])?$/.test(host)) return null;
  const reportDate = String(source.reportDate ?? "");
  if (!Number.isFinite(Date.parse(reportDate))) return null;
  const rawFindings = Array.isArray(source.findings) ? source.findings : [];
  const findings: ReportContextFinding[] = [];
  for (const item of rawFindings) {
    if (findings.length >= MAX_FINDINGS) break;
    const entry = objectOf(item);
    if (!entry) continue;
    const title = cleanList(entry.title, MAX_TITLE);
    if (!title) continue;
    const severity = String(entry.severity ?? "").toLowerCase();
    const status = String(entry.status ?? "").toUpperCase();
    findings.push({
      ...(Number.isFinite(Number(entry.n)) && Number(entry.n) > 0 ? { n: Number(entry.n) } : {}),
      title,
      severity: SEVERITIES.includes(severity as ReportSeverity) ? (severity as ReportSeverity) : "info",
      status: STATUSES.includes(status as ReportFindingStatus) ? (status as ReportFindingStatus) : "SUSPECTED",
      endpoint: cleanList(entry.endpoint, MAX_ENDPOINT),
    });
  }
  const rawStory = objectOf(source.story) ?? {};
  const rawAdvice = objectOf(source.advice);
  const rawLimits = Array.isArray(source.limits) ? source.limits : [];
  const limits: ReportContextLimit[] = [];
  for (const item of rawLimits) {
    if (limits.length >= MAX_LIMITS) break;
    const entry = objectOf(item);
    if (!entry) continue;
    const title = cleanList(entry.title, MAX_LIMIT_TITLE);
    const line = cleanList(entry.text, MAX_LIMIT_TEXT);
    if (title || line) limits.push({ title, text: line });
  }
  const runId = typeof source.runId === "string" ? source.runId.trim() : "";
  const context: ReportContext = {
    version: 1,
    source: source.source === "upload" ? "upload" : "sealed",
    ...(source.source !== "upload" && /^[a-z0-9]{8,64}$/i.test(runId) ? { runId } : {}),
    host,
    reportDate: new Date(Date.parse(reportDate)).toISOString(),
    story: { title: cleanList(rawStory.title, MAX_TITLE), lede: cleanList(rawStory.lede, MAX_LEDE) },
    findings,
    findingsTotal: findings.length,
    advice: rawAdvice
      ? {
        headline: cleanList(rawAdvice.headline, MAX_HEADLINE),
        summary: cleanList(rawAdvice.summary, MAX_SUMMARY),
        limits: cleanList(rawAdvice.limits, MAX_ADVICE_LIMITS),
        items: (Array.isArray(rawAdvice.items) ? rawAdvice.items : []).slice(0, MAX_ITEMS).map((item) => {
          const entry = objectOf(item) ?? {};
          return {
            title: cleanList(entry.title, 200),
            what: cleanList(entry.what, MAX_ITEM_WHAT),
            why: cleanList(entry.why, MAX_ITEM_SMALL),
            expected: cleanList(entry.expected, MAX_ITEM_SMALL),
          };
        }).filter((item) => item.title || item.what),
      }
      : null,
    limits,
  };
  if (!context.findings.length && !context.story.title && !context.advice && !context.limits.length) return null;
  if (JSON.stringify(context).length > MAX_CONTEXT_JSON_CHARS) return null;
  return context;
}

/** Within 90 days after the report was made, and not from the future (beyond a day of clock skew). */
export function isReportContextFresh(context: Pick<ReportContext, "reportDate"> | null | undefined, now = Date.now()): boolean {
  const at = Date.parse(String(context?.reportDate ?? ""));
  if (!Number.isFinite(at)) return false;
  return at >= now - CONTEXT_MAX_AGE_DAYS * DAY_MS && at <= now + DAY_MS;
}

/** Whether the report is about this domain (with or without www.). */
export function reportContextMatchesHost(context: Pick<ReportContext, "host">, hostname: string): boolean {
  // Both sides without a leading "www." and in lower case: a report of www.example.com belongs to
  // example.com, and an older run recorded the host as the report wrote it. Whatever is passed in
  // (a report's own host, a run's host or an already stored context) is normalised here.
  const target = normalizeHost(hostname);
  return Boolean(target) && normalizeHost(context.host) === target;
}
