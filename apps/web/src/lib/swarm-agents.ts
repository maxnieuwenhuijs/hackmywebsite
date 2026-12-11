export type SwarmAgentDefinition = {
  id: string;
  name: string;
  role: string;
  dot: string;
  text: string;
  border: string;
  chip: string;
  lightText: string;
  lightBorder: string;
  lightChip: string;
};

export const SWARM_AGENTS: SwarmAgentDefinition[] = [
  {
    id: "mapper",
    name: "Mapper",
    role: "Surface mapping",
    dot: "bg-emerald-400",
    text: "text-emerald-300",
    border: "border-emerald-400",
    chip: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200",
    lightText: "text-emerald-700",
    lightBorder: "border-emerald-500",
    lightChip: "border-emerald-200 bg-emerald-50 text-emerald-700",
  },
  {
    id: "authz",
    name: "Authz",
    role: "Access control",
    dot: "bg-sky-400",
    text: "text-sky-300",
    border: "border-sky-400",
    chip: "border-sky-400/30 bg-sky-400/10 text-sky-200",
    lightText: "text-sky-700",
    lightBorder: "border-sky-500",
    lightChip: "border-sky-200 bg-sky-50 text-sky-700",
  },
  {
    id: "injector",
    name: "Injector",
    role: "Input and injection",
    dot: "bg-amber-300",
    text: "text-amber-200",
    border: "border-amber-300",
    chip: "border-amber-300/30 bg-amber-300/10 text-amber-100",
    lightText: "text-amber-700",
    lightBorder: "border-amber-500",
    lightChip: "border-amber-200 bg-amber-50 text-amber-800",
  },
  {
    id: "chain",
    name: "Chain",
    role: "Attack paths",
    dot: "bg-fuchsia-400",
    text: "text-fuchsia-300",
    border: "border-fuchsia-400",
    chip: "border-fuchsia-400/30 bg-fuchsia-400/10 text-fuchsia-200",
    lightText: "text-fuchsia-700",
    lightBorder: "border-fuchsia-500",
    lightChip: "border-fuchsia-200 bg-fuchsia-50 text-fuchsia-700",
  },
  {
    id: "exploiter",
    name: "Exploiter",
    role: "Impact proof",
    dot: "bg-violet-400",
    text: "text-violet-300",
    border: "border-violet-400",
    chip: "border-violet-400/30 bg-violet-400/10 text-violet-200",
    lightText: "text-violet-700",
    lightBorder: "border-violet-500",
    lightChip: "border-violet-200 bg-violet-50 text-violet-700",
  },
  {
    id: "frontend",
    name: "Frontend",
    role: "Client and bundle analysis",
    dot: "bg-cyan-400",
    text: "text-cyan-300",
    border: "border-cyan-400",
    chip: "border-cyan-400/30 bg-cyan-400/10 text-cyan-200",
    lightText: "text-cyan-700",
    lightBorder: "border-cyan-500",
    lightChip: "border-cyan-200 bg-cyan-50 text-cyan-700",
  },
  {
    id: "api",
    name: "Api",
    role: "API contracts and versions",
    dot: "bg-lime-400",
    text: "text-lime-300",
    border: "border-lime-400",
    chip: "border-lime-400/30 bg-lime-400/10 text-lime-200",
    lightText: "text-lime-700",
    lightBorder: "border-lime-500",
    lightChip: "border-lime-200 bg-lime-50 text-lime-700",
  },
  {
    id: "cloud",
    name: "Cloud",
    role: "Infrastructure and exposure",
    dot: "bg-slate-400",
    text: "text-slate-300",
    border: "border-slate-400",
    chip: "border-slate-400/30 bg-slate-400/10 text-slate-200",
    lightText: "text-slate-700",
    lightBorder: "border-slate-500",
    lightChip: "border-slate-200 bg-slate-50 text-slate-700",
  },
  {
    id: "session",
    name: "Session",
    role: "Identity and sessions",
    dot: "bg-rose-400",
    text: "text-rose-300",
    border: "border-rose-400",
    chip: "border-rose-400/30 bg-rose-400/10 text-rose-200",
    lightText: "text-rose-700",
    lightBorder: "border-rose-500",
    lightChip: "border-rose-200 bg-rose-50 text-rose-700",
  },
  {
    id: "logic",
    name: "Logic",
    role: "Business logic and races",
    dot: "bg-yellow-400",
    text: "text-yellow-300",
    border: "border-yellow-400",
    chip: "border-yellow-400/30 bg-yellow-400/10 text-yellow-200",
    lightText: "text-yellow-700",
    lightBorder: "border-yellow-500",
    lightChip: "border-yellow-200 bg-yellow-50 text-yellow-800",
  },
  {
    id: "overseer",
    name: "Overseer",
    role: "Final gate and proof audit",
    dot: "bg-red-500",
    text: "text-red-300",
    border: "border-red-500",
    chip: "border-red-500/30 bg-red-500/10 text-red-200",
    lightText: "text-red-700",
    lightBorder: "border-red-600",
    lightChip: "border-red-200 bg-red-50 text-red-700",
  },
  {
    id: "reporter",
    name: "Reporter",
    role: "Evidence and narrative",
    dot: "bg-orange-300",
    text: "text-orange-200",
    border: "border-orange-300",
    chip: "border-orange-300/30 bg-orange-300/10 text-orange-100",
    lightText: "text-orange-700",
    lightBorder: "border-orange-500",
    lightChip: "border-orange-200 bg-orange-50 text-orange-800",
  },
];

/** A note from an agent this page does not know by name is shown as the swarm's, not as another agent's. */
const UNNAMED_AGENT: SwarmAgentDefinition = {
  id: "swarm",
  name: "Swarm",
  role: "Agent",
  dot: "bg-slate-400",
  text: "text-slate-300",
  border: "border-slate-400",
  chip: "border-slate-400/30 bg-slate-400/10 text-slate-200",
  lightText: "text-slate-700",
  lightBorder: "border-slate-400",
  lightChip: "border-slate-200 bg-slate-50 text-slate-700",
};

export function getSwarmAgent(id: string | null | undefined): SwarmAgentDefinition {
  return SWARM_AGENTS.find((agent) => agent.id === id) ?? UNNAMED_AGENT;
}

export type SwarmThoughtDetail = {
  /** What the lane was asked to do. */
  objective?: string;
  /** The fresh angle of a retry. */
  angle?: string | null;
  /** How many checks the lane recorded. */
  tested?: number;
  /** The findings this lane produced, strongest first. */
  findings?: Array<{ title: string; severity: string }>;
};

export type SwarmThought = {
  id: string;
  seq: number;
  agent: string;
  text: string;
  important: boolean;
  tag: string | null;
  createdAt: string;
  /** Optional substance behind a note, so the customer can expand it and read what it was about. */
  detail?: SwarmThoughtDetail;
};

/**
 * What the runner itself says in the feed, in fixed English sentences (worker/scan-adapter.mjs), and where each is
 * translated (portal.swarm). The name of the agent stands next to a note already, so no translation repeats it. The
 * notes of runs before 11 December 2026 also named the budget and the steps: what a scan costs us is not shown.
 */
const RUNNER_NOTES: [says: RegExp, key: string][] = [
  [/^(?:The scan reached its limit and writes its report|Budget reached\. The scanner stops probing)\b/, "scanner.budget"],
  [/^The scan stalled, so the runner killed the stuck call\.$/, "scanner.stalled"],
  [/^The scanner reported an error: (?<message>[^]*)$/, "scanner.error"],
  [/^The scan of (?<host>\S+) (?:has started|started with a budget of \$[\d.]+)\. /, "scanner.started"],
  [/ started(?: \(retry \d+, new angle\))?\.$/, "scanner.agentStarted"],
  [/ started in round (?<round>\d+)(?: \(retry \d+, new angle\))?\.$/, "scanner.agentRound"],
  // What follows the findings is why the agent ended. These two mean it did its work; any other cut it short.
  [/ finished(?: after \d+ steps?)?: (?<findings>no|\d+) findings?\.(?: terminated without findings\b.*| terminated: did not meet\b.*)?$/, "scanner.agentFinished"],
  [/ finished(?: after \d+ steps?)?: (?<findings>no|\d+) findings?\. [^]+$/, "scanner.agentStopped"],
  [/^The Overseer\b.* judged \d+ claims?: (?<proven>\d+) proven, (?<partial>\d+) partial, (?<rejected>\d+) rejected\.$/, "scanner.overseer"],
];

/**
 * A note as the customer reads it. `t` translates portal.swarm. The scanner's own words carry the tag "scan" and
 * are shown as they are, also when they look like a sentence of the runner.
 */
export function noteText(
  note: { text: string; tag: string | null },
  t: (key: string, values?: Record<string, string>) => string,
): string {
  if (note.tag === "scan") return note.text;
  for (const [says, key] of RUNNER_NOTES) {
    const found = says.exec(note.text);
    if (!found) continue;
    const values = { ...found.groups };
    if (values.findings === "no") values.findings = "0";
    return t(key, values);
  }
  return note.text;
}

/**
 * What an agent sets out to do, as the customer reads it (portal.swarm). The worker sends the first line of the
 * agent's own instruction, in English: only an agent the site does not know is shown with that line.
 */
export function goalText(agent: string, objective: string, t: (key: string) => string): string {
  const key = `goals.${getSwarmAgent(agent).id}`;
  const goal = t(key);
  return goal.endsWith(key) ? objective : goal;
}

export const MAX_THOUGHT_CHARS = 2_000;
export const MAX_TAG_CHARS = 24;

export function thoughtFromEvent(event: {
  id: string;
  seq: number;
  payload: unknown;
  createdAt: Date;
}): SwarmThought | null {
  if (!event.payload || typeof event.payload !== "object" || Array.isArray(event.payload)) return null;
  const payload = event.payload as Record<string, unknown>;
  if (typeof payload.text !== "string" || !payload.text.trim()) return null;
  const tag = typeof payload.tag === "string" ? payload.tag.trim().slice(0, MAX_TAG_CHARS) : "";
  const detail = thoughtDetail(payload.detail);
  return {
    id: event.id,
    seq: event.seq,
    agent: typeof payload.agent === "string" ? payload.agent.trim().toLowerCase().slice(0, 40) : "swarm",
    // A note is a short operator remark. Whatever a worker sends, the page shows a remark, not a document.
    text: payload.text.trim().slice(0, MAX_THOUGHT_CHARS),
    important: payload.important === true,
    tag: tag || null,
    createdAt: event.createdAt.toISOString(),
    ...(detail ? { detail } : {}),
  };
}

/**
 * The substance a worker may attach to a note (what a lane was asked to do and what it found).
 * Everything is capped and typed here: the payload comes from the worker, not from this app.
 */
function thoughtDetail(value: unknown): SwarmThoughtDetail | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const text = (input: unknown, max: number): string | undefined => {
    if (typeof input !== "string") return undefined;
    const clean = input.trim();
    return clean ? clean.slice(0, max) : undefined;
  };
  const findings = Array.isArray(raw.findings)
    ? raw.findings
        .slice(0, 8)
        .flatMap((item) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) return [];
          const finding = item as Record<string, unknown>;
          const title = text(finding.title, 220);
          if (!title) return [];
          const severity = typeof finding.severity === "string" ? finding.severity.trim().toLowerCase().slice(0, 12) : "";
          return [{ title, severity }];
        })
    : undefined;
  const tested =
    typeof raw.tested === "number" && Number.isFinite(raw.tested) && raw.tested >= 0
      ? Math.min(Math.round(raw.tested), 100_000)
      : undefined;
  const detail: SwarmThoughtDetail = {
    objective: text(raw.objective, 240),
    angle: text(raw.angle, 180) ?? null,
    tested,
    findings: findings && findings.length > 0 ? findings : undefined,
  };
  const hasSomething = Boolean(detail.objective || detail.angle || detail.tested !== undefined || detail.findings);
  return hasSomething ? detail : undefined;
}
