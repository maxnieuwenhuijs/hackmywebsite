import type { FindingSummary } from "./assessments";

// The context an earlier test hands to the next one, as the customer can read it on the new-test
// form ("see what is included" next to the checkbox). Shown from the portal's own rows: the short
// findings list (Run.findings) and the tested areas and tested notes the worker stored in
// Run.coverage.context when the run finished (worker/scan-adapter.mjs, handoff.mjs previewContext).
// No report text, no evidence and no cost: the sealed report stays something we cannot read.

export type PriorContextTested = { route: string; classes: string[] };

/** What the customer can read: the context the next run takes along. */
export type PriorContextPreview = {
  domainId: string;
  host: string;
  /** Formatted on the page, in the visitor's language. */
  dateLabel: string;
  findings: FindingSummary[];
  findingsTotal: number;
  tested: PriorContextTested[];
  /** Routes with at least one finished test cell. */
  testedRoutes: number;
  /** Finished test cells. */
  testedCells: number;
  /** Test cells the map knew in total. */
  cellsTotal: number;
  /** Routes the map knew. */
  routesKnown: number;
  notes: string[];
  notesTotal: number;
  /** False for a test from before the tested areas were stored per route: the counts are all there is. */
  hasTestedDetail: boolean;
};

/** The preview with the texts the page translated for it, ready to render on the client. */
export type PriorContextView = PriorContextPreview & {
  /** "13 Dec 2026 on example.com" */
  metaText: string;
  findingsTitleText: string;
  testedTitleText: string;
  testedSummaryText: string;
  /** "80 of 120" when the list is longer than what the panel shows; empty otherwise. */
  testedMoreText: string;
  notesTitleText: string;
  notesMoreText: string;
};

export type PriorContextRunRow = {
  domainId: string;
  host: string;
  finishedAt: Date | null;
  createdAt: Date;
  findings: unknown;
  coverage: unknown;
};

const MAX_FINDINGS = 300;
const MAX_TESTED_ROUTES = 80;
const MAX_NOTES = 30;
const SEVERITIES = ["critical", "high", "medium", "low", "info"];

/** The same masking the worker applies before a value enters the handoff (no e-mail, token or long hex). */
function mask(value: unknown, max: number): string {
  const text = (typeof value === "string" ? value : "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, "$1***@$2")
    .replace(/\b(sk|pk|api|tok)[-_][A-Za-z0-9_-]{6,}/gi, "***")
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, "***");
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);

const objectOf = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** The context preview for one earlier run: what the next run receives, as the customer can read it. */
export function previewFromRun(run: PriorContextRunRow): PriorContextPreview {
  const rawFindings = Array.isArray(run.findings) ? run.findings : [];
  const findings: FindingSummary[] = [];
  for (const item of rawFindings) {
    if (findings.length >= MAX_FINDINGS) break;
    const source = objectOf(item);
    if (!source) continue;
    const severity = String(source.severity ?? "").toLowerCase();
    const status = String(source.status ?? "").toLowerCase();
    findings.push({
      title: mask(source.title, 200) || "Untitled finding",
      severity: SEVERITIES.includes(severity) ? severity : "medium",
      status: status === "suspected" ? "suspected" : "confirmed",
      endpoint: mask(source.endpoint, 300),
    });
  }

  const coverage = objectOf(run.coverage);
  const context = objectOf(coverage?.context);
  const swarm = objectOf(coverage?.swarm);
  let tested: PriorContextTested[] = [];
  let notes: string[] = [];
  let testedRoutes = 0;
  let testedCells = 0;
  let cellsTotal = 0;
  let routesKnown = 0;
  let notesTotal = 0;
  if (context) {
    const rawTested = Array.isArray(context.tested) ? context.tested : [];
    tested = rawTested
      .map((entry) => objectOf(entry))
      .filter((entry): entry is Record<string, unknown> => Boolean(entry))
      .slice(0, MAX_TESTED_ROUTES)
      .map((entry) => ({
        route: mask(entry.route, 80),
        classes: (Array.isArray(entry.classes) ? entry.classes : []).map((klass) => String(klass)).filter(Boolean).slice(0, 8),
      }))
      .filter((entry) => entry.route.startsWith("/"));
    const rawNotes = Array.isArray(context.testedNotes) ? context.testedNotes : [];
    notes = rawNotes.slice(0, MAX_NOTES).map((item) => mask(item, 200)).filter(Boolean);
    testedRoutes = count(context.testedRoutes);
    testedCells = count(context.testedCells);
    cellsTotal = count(context.cellsTotal);
    routesKnown = count(context.routesKnown);
    notesTotal = count(context.notesCount);
  } else if (coverage) {
    // A test from before the tested areas were stored per route: only the counts exist.
    testedCells = count(swarm?.done);
    cellsTotal = count(swarm?.cells);
    routesKnown = count(swarm?.routes) || count(coverage.routesProbed) || count(coverage.routes);
  }

  return {
    domainId: run.domainId,
    host: run.host,
    dateLabel: (run.finishedAt ?? run.createdAt).toISOString(),
    findings,
    findingsTotal: findings.length,
    tested,
    testedRoutes,
    testedCells,
    cellsTotal,
    routesKnown,
    notes,
    notesTotal: Math.max(notesTotal, notes.length),
    hasTestedDetail: Boolean(context) && (tested.length > 0 || testedRoutes > 0),
  };
}
