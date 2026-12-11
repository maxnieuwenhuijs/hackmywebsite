// Threat intelligence for the public intel feed and the run page: CISA's known exploited
// vulnerabilities (KEV), FIRST's EPSS scores, and the latest breaches from Have I Been Pwned.
// Server-side only: the fetchers run on the server and never in the browser.
//
// Two rules hold everywhere below:
//   1. Nothing throws. A feed that is down leaves the caller with the last good answer, or with
//      an empty answer marked `unavailable`. A customer page must never break over a third party.
//   2. The network is only touched when there is something to ask about. A run whose findings
//      mention no CVE never calls getKevCatalog() or getEpss().
//
// There is no "server-only" import: no module in src/lib imports it (see the other server modules),
// and the unit test loads this file directly through node --experimental-strip-types.

const KEV_URL = "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json";
const EPSS_URL = "https://api.first.org/data/v1/epss";
const HIBP_URL = "https://haveibeenpwned.com/api/v3/breaches";

// Have I Been Pwned asks API clients to identify themselves. The feed needs no key for this call.
const HIBP_HEADERS: Record<string, string> = {
  accept: "application/json",
  "user-agent": "hackmywebsite.ai intel page (hello@hackmywebsite.ai)",
};

const REQUEST_TIMEOUT_MS = 8_000;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

/** The address the EPSS API accepts per request. */
const EPSS_CHUNK_SIZE = 100;

/** How many breaches the cache keeps; the page asks for a dozen. */
const CACHED_BREACHES = 60;

// ---------------------------------------------------------------------------------------------
// Public shapes
// ---------------------------------------------------------------------------------------------

/** One entry of the CISA known exploited vulnerabilities catalog, as much as we display. */
export type KevEntry = {
  cveID: string;
  vulnerabilityName: string;
  vendorProject: string;
  product: string;
  dateAdded: string;
  knownRansomwareCampaignUse: string;
};

/** The KEV entry on a finding: what the badge and its tooltip say. */
export type KevDisplay = {
  name: string;
  vendor: string;
  product: string;
  dateAdded: string;
  ransomware: boolean;
};

export type EpssEntry = {
  score: number;
  percentile: number;
};

export type EpssMap = Map<string, EpssEntry>;

export type KevCatalog = {
  byCve: Map<string, KevEntry>;
  fetchedAt: number | null;
  unavailable: boolean;
};

/** One breach of the Have I Been Pwned list, reduced to the fields the page shows. */
export type BreachSummary = {
  Name: string;
  Title: string;
  Domain: string;
  BreachDate: string;
  AddedDate: string;
  PwnCount: number;
  DataClasses: string[];
};

export type BreachFeed = {
  breaches: BreachSummary[];
  fetchedAt: number | null;
  unavailable: boolean;
};

/** The raw HIBP shape; every field is optional because an upstream feed can change. */
export type HibpBreach = {
  Name?: unknown;
  Title?: unknown;
  Domain?: unknown;
  BreachDate?: unknown;
  AddedDate?: unknown;
  PwnCount?: unknown;
  DataClasses?: unknown;
  Description?: unknown;
  IsRetired?: unknown;
  IsSensitive?: unknown;
};

export type EnrichedFinding<T extends object = object> = T & {
  cves: string[];
  kev: KevDisplay | null;
  epss: EpssEntry | null;
};

/** The fetch signature the cached fetchers use; injectable so a test stays offline. */
export type IntelFetch = (
  url: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

const defaultFetch: IntelFetch = (url, init) => fetch(url, init);

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

const CVE_PATTERN = /\bCVE-\d{4}-\d{4,}\b/gi;

/** Unique, uppercase CVE ids out of any number of texts, in the order they first appear. */
export function extractCves(texts: Array<string | undefined | null>): string[] {
  const found = new Set<string>();
  for (const text of texts) {
    if (typeof text !== "string" || text.length === 0) continue;
    const matches = text.match(CVE_PATTERN);
    if (!matches) continue;
    for (const match of matches) found.add(match.toUpperCase());
  }
  return [...found];
}

const HTML_ENTITIES: Array<[RegExp, string]> = [
  [/&nbsp;/gi, " "],
  [/&lt;/gi, "<"],
  [/&gt;/gi, ">"],
  [/&quot;/gi, '"'],
  [/&#0*39;/g, "'"],
  [/&#x0*27;/gi, "'"],
  [/&apos;/gi, "'"],
  [/&amp;/gi, "&"],
];

/** Plain text out of an HTML snippet: tags gone, the common entities decoded, whitespace collapsed. */
export function stripHtml(html: string): string {
  if (typeof html !== "string" || html.length === 0) return "";
  let text = html.replace(/<[^>]*>/g, " ");
  for (const [pattern, replacement] of HTML_ENTITIES) text = text.replace(pattern, replacement);
  return text.replace(/\s+/g, " ").trim();
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function timeOf(value: string): number {
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : 0;
}

/** The newest breaches first, retired ones left out, only the fields the page shows. */
export function recentBreaches(list: HibpBreach[], limit = 12): BreachSummary[] {
  const take = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  if (!Array.isArray(list) || take === 0) return [];
  return list
    .filter((breach) => breach && typeof breach === "object" && breach.IsRetired !== true)
    .map((breach) => ({
      Name: textOf(breach.Name),
      Title: textOf(breach.Title) || textOf(breach.Name),
      Domain: textOf(breach.Domain),
      BreachDate: textOf(breach.BreachDate),
      AddedDate: textOf(breach.AddedDate),
      PwnCount: Number.isFinite(Number(breach.PwnCount)) ? Number(breach.PwnCount) : 0,
      DataClasses: Array.isArray(breach.DataClasses)
        ? breach.DataClasses.filter((item): item is string => typeof item === "string")
        : [],
    }))
    .sort((a, b) => timeOf(b.AddedDate) - timeOf(a.AddedDate))
    .slice(0, take);
}

/** Where the name that Have I Been Pwned gives a kind of data is translated: "Driver's licenses" is intel.dataClasses.drivers-licenses. */
export function dataClassKey(name: string): string {
  return `dataClasses.${name.toLowerCase().replace(/['\u2019]/g, "").replace(/[^a-z0-9]+/g, "-")}`;
}

/** An EPSS fraction as a percentage for the locale, e.g. 0.999 -> "99.9%" ("99,9%" in Dutch). */
export function formatPercent(fraction: number, locale = "en"): string {
  const clamped = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
  try {
    return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format(clamped);
  } catch {
    return `${Math.round(clamped * 1000) / 10}%`;
  }
}

// Fields a finding may keep a CVE in, in the order we look at them.
const CVE_TEXT_FIELDS = [
  "title",
  "endpoint",
  "description",
  "evidence",
  "where",
  "location",
  "cve",
  "cveId",
  "cveID",
  "details",
  "summary",
  "proof",
] as const;

function cveTexts(finding: object): Array<string | undefined | null> {
  if (!finding || typeof finding !== "object") return [];
  const record = finding as Record<string, unknown>;
  const texts: Array<string | undefined | null> = [];
  for (const field of CVE_TEXT_FIELDS) {
    const value = record[field];
    if (typeof value === "string") texts.push(value);
  }
  const listed = record.cves;
  if (Array.isArray(listed)) {
    for (const value of listed) if (typeof value === "string") texts.push(value);
  }
  return texts;
}

/** Every CVE a finding mentions, from any of its text fields or its own `cves` list. */
export function findingCves(finding: object): string[] {
  return extractCves(cveTexts(finding));
}

function kevDisplayOf(entry: KevEntry): KevDisplay {
  return {
    name: entry.vulnerabilityName || entry.cveID,
    vendor: entry.vendorProject,
    product: entry.product,
    dateAdded: entry.dateAdded,
    ransomware: entry.knownRansomwareCampaignUse.toLowerCase() === "known",
  };
}

/**
 * The findings with their CVEs, the matching KEV entry and the matching EPSS score. Pure: the two
 * maps can come straight from a test, and a CVE that is in neither map leaves both fields null.
 * When a finding names several CVEs, the first one with data wins.
 */
export function mergeEnrichment<T extends object>(
  findings: T[],
  kevMap: Map<string, KevEntry>,
  epssMap: EpssMap = new Map(),
): EnrichedFinding<T>[] {
  return findings.map((finding) => {
    const cves = findingCves(finding);
    let kev: KevDisplay | null = null;
    let epss: EpssEntry | null = null;
    for (const cve of cves) {
      const kevHit = kevMap.get(cve);
      if (!kev && kevHit) kev = kevDisplayOf(kevHit);
      const epssHit = epssMap.get(cve);
      if (!epss && epssHit) epss = epssHit;
      if (kev && epss) break;
    }
    return { ...finding, cves, kev, epss };
  });
}

// ---------------------------------------------------------------------------------------------
// Cached, fail-open fetchers
// ---------------------------------------------------------------------------------------------

type SourceCache<T> = {
  value: T | null;
  fetchedAt: number;
  inFlight: Promise<T> | null;
};

/**
 * One cached value per source, refreshed after the TTL. Concurrent callers share one request.
 * A failed refresh keeps the last good value; with no value at all it returns the empty answer.
 */
async function readThrough<T>(cache: SourceCache<T>, load: () => Promise<T>, empty: () => T): Promise<T> {
  const now = Date.now();
  if (cache.value !== null && now - cache.fetchedAt < CACHE_TTL_MS) return cache.value;
  if (cache.inFlight) return cache.inFlight;
  const request = (async () => {
    try {
      const value = await load();
      cache.value = value;
      cache.fetchedAt = Date.now();
      return value;
    } catch {
      if (cache.value !== null) return cache.value;
      return empty();
    } finally {
      cache.inFlight = null;
    }
  })();
  cache.inFlight = request;
  return request;
}

function normalizeKevEntry(raw: unknown): KevEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const cve = textOf(record.cveID).toUpperCase();
  if (!cve) return null;
  return {
    cveID: cve,
    vulnerabilityName: textOf(record.vulnerabilityName) || cve,
    vendorProject: textOf(record.vendorProject),
    product: textOf(record.product),
    dateAdded: textOf(record.dateAdded),
    knownRansomwareCampaignUse: textOf(record.knownRansomwareCampaignUse) || "Unknown",
  };
}

const kevCache: SourceCache<KevCatalog> = { value: null, fetchedAt: 0, inFlight: null };

/** The CISA KEV catalog as a lookup by CVE id. Cached for six hours; never throws. */
export async function getKevCatalog(fetcher: IntelFetch = defaultFetch): Promise<KevCatalog> {
  return readThrough(
    kevCache,
    async () => {
      const response = await fetcher(KEV_URL, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`KEV feed answered ${response.status}`);
      const payload = (await response.json()) as { vulnerabilities?: unknown };
      if (!payload || !Array.isArray(payload.vulnerabilities)) throw new Error("KEV feed has no vulnerabilities");
      const byCve = new Map<string, KevEntry>();
      for (const raw of payload.vulnerabilities) {
        const entry = normalizeKevEntry(raw);
        if (entry) byCve.set(entry.cveID, entry);
      }
      if (byCve.size === 0) throw new Error("KEV feed is empty");
      return { byCve, fetchedAt: Date.now(), unavailable: false };
    },
    () => ({ byCve: new Map<string, KevEntry>(), fetchedAt: null, unavailable: true }),
  );
}

const breachCache: SourceCache<BreachSummary[]> = { value: null, fetchedAt: 0, inFlight: null };

/** The newest breaches from Have I Been Pwned. Cached for six hours; never throws. */
export async function getRecentBreaches(limit = 12, fetcher: IntelFetch = defaultFetch): Promise<BreachFeed> {
  const take = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  if (take === 0) return { breaches: [], fetchedAt: null, unavailable: false };
  const breaches = await readThrough(
    breachCache,
    async () => {
      const response = await fetcher(HIBP_URL, {
        headers: HIBP_HEADERS,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HIBP feed answered ${response.status}`);
      const payload = await response.json();
      if (!Array.isArray(payload)) throw new Error("HIBP feed is not a list");
      const newest = recentBreaches(payload as HibpBreach[], CACHED_BREACHES);
      if (newest.length === 0) throw new Error("HIBP feed is empty");
      return newest;
    },
    () => [],
  );
  if (breaches.length === 0) return { breaches: [], fetchedAt: null, unavailable: true };
  return { breaches: breaches.slice(0, take), fetchedAt: breachCache.fetchedAt, unavailable: false };
}

// A CVE the EPSS API does not know about is cached too (`entry` null): otherwise every render of a
// run page that cites an old CVE would ask FIRST again, up to the timeout, on every request.
type EpssCached = { entry: EpssEntry | null; fetchedAt: number };

const epssCache = new Map<string, EpssCached>();
// One in-flight request per chunk of CVEs, so two pages asking the same question share it.
const epssInFlight = new Map<string, Promise<void>>();

function inChunks<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
  return chunks;
}

function normalizeEpssEntry(raw: unknown): { cve: string; entry: EpssEntry } | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const cve = textOf(record.cve).toUpperCase();
  const score = Number(record.epss);
  const percentile = Number(record.percentile);
  if (!cve || !Number.isFinite(score) || !Number.isFinite(percentile)) return null;
  return { cve, entry: { score, percentile } };
}

async function loadEpssChunk(cves: string[], fetcher: IntelFetch): Promise<void> {
  const key = cves.join(",");
  const running = epssInFlight.get(key);
  if (running) return running;
  const request = (async () => {
    try {
      const response = await fetcher(`${EPSS_URL}?cve=${key}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (!response.ok) return;
      const payload = (await response.json()) as { data?: unknown };
      if (!payload || !Array.isArray(payload.data)) return;
      const now = Date.now();
      const found = new Map<string, EpssEntry>();
      for (const row of payload.data) {
        const parsed = normalizeEpssEntry(row);
        if (parsed) found.set(parsed.cve, parsed.entry);
      }
      // Every CVE of the chunk is cached: with its score when the API knows it, without one otherwise.
      for (const cve of cves) epssCache.set(cve, { entry: found.get(cve) ?? null, fetchedAt: now });
    } catch {
      // Fail open: a cached score stays in use, a miss simply means no badge.
    } finally {
      epssInFlight.delete(key);
    }
  })();
  epssInFlight.set(key, request);
  return request;
}

/**
 * EPSS scores for the CVEs that have one, in requests of at most a hundred. An empty list is a
 * cache hit by definition and never reaches the network. Never throws.
 */
export async function getEpss(cves: string[], fetcher: IntelFetch = defaultFetch): Promise<EpssMap> {
  const wanted: string[] = [];
  for (const cve of cves) {
    const clean = textOf(cve).toUpperCase();
    if (clean && !wanted.includes(clean)) wanted.push(clean);
  }
  const result: EpssMap = new Map();
  if (wanted.length === 0) return result;
  const now = Date.now();
  const missing: string[] = [];
  for (const cve of wanted) {
    const cached = epssCache.get(cve);
    if (cached && now - cached.fetchedAt < CACHE_TTL_MS) {
      if (cached.entry) result.set(cve, cached.entry);
      continue;
    }
    missing.push(cve);
  }
  if (missing.length > 0) {
    await Promise.all(inChunks(missing, EPSS_CHUNK_SIZE).map((chunk) => loadEpssChunk(chunk, fetcher)));
    for (const cve of missing) {
      const cached = epssCache.get(cve);
      // A stale score stays in use when the refresh failed; a known miss adds nothing.
      if (cached?.entry) result.set(cve, cached.entry);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// The one call the run page makes
// ---------------------------------------------------------------------------------------------

/** Where the enrichment gets its two maps. A test passes in counting fakes; the app does not. */
export type IntelSources = {
  kev?: () => Promise<KevCatalog>;
  epss?: (cves: string[]) => Promise<EpssMap>;
};

async function safe<T>(run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run();
  } catch {
    return fallback;
  }
}

/**
 * Findings with KEV/EPSS data for the badges. No finding mentions a CVE means no request at all:
 * the run page is rendered for every customer, and most runs have no CVE in their findings.
 */
export async function enrichRunFindings<T extends object>(
  findings: T[],
  sources: IntelSources = {},
): Promise<EnrichedFinding<T>[]> {
  const texts: Array<string | undefined | null> = [];
  for (const finding of findings) {
    for (const text of cveTexts(finding)) texts.push(text);
  }
  const cves = extractCves(texts);
  if (cves.length === 0) return mergeEnrichment(findings, new Map<string, KevEntry>(), new Map<string, EpssEntry>());
  const loadKev = sources.kev ?? getKevCatalog;
  const loadEpss = sources.epss ?? getEpss;
  const [kevMap, epssMap] = await Promise.all([
    safe(async () => (await loadKev()).byCve, new Map<string, KevEntry>()),
    safe(async () => loadEpss(cves), new Map<string, EpssEntry>()),
  ]);
  return mergeEnrichment(findings, kevMap, epssMap);
}

/** Clear every cache. For tests only; the app never calls it. */
export function resetIntelCache(): void {
  kevCache.value = null;
  kevCache.fetchedAt = 0;
  kevCache.inFlight = null;
  breachCache.value = null;
  breachCache.fetchedAt = 0;
  breachCache.inFlight = null;
  epssCache.clear();
  epssInFlight.clear();
}
