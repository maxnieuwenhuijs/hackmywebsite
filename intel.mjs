// intel.mjs - threat intelligence for the sealed report: CISA KEV and FIRST EPSS.
//
// Everything here is fail-open: a report build must never fail, hang or lose
// content because a feed is slow, down or unreachable. Every network call is
// bounded by a timeout, cached on disk (data/intel, gitignored) and returns an
// empty result instead of throwing. Dependency-free, injectable fetch/clock/cache
// so it stays testable offline.
import fs from 'node:fs';
import path from 'node:path';

export const KEV_URL = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';
export const EPSS_URL = 'https://api.first.org/data/v1/epss';
export const EPSS_CHUNK_SIZE = 100;
export const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_TIMEOUT_MS = 8000;

// CVE-YYYY-NNNN: four-digit year, four or more digit sequence number. Anything
// else is not a CVE id: no CVE-24-1234, no CVE-2024-123. Case-insensitive input,
// uppercase output.
const CVE_BODY = String.raw`CVE-\d{4}-\d{4,}`;

// ---------- pure helpers ----------

/**
 * Pull unique CVE ids out of any number of texts (strings, nested arrays or
 * objects). Returns uppercase ids in first-seen order.
 */
export function extractCves(...texts) {
  const found = [];
  const seen = new Set();
  const scan = (value) => {
    if (value === null || value === undefined) return;
    if (typeof value === 'string') {
      const pattern = new RegExp(`\\b${CVE_BODY}\\b`, 'gi');
      for (const match of value.matchAll(pattern)) {
        const cve = match[0].toUpperCase();
        if (seen.has(cve)) continue;
        seen.add(cve);
        found.push(cve);
      }
      return;
    }
    if (typeof value === 'number' || typeof value === 'boolean') return;
    if (Array.isArray(value)) {
      for (const item of value) scan(item);
      return;
    }
    if (typeof value === 'object') {
      // Evidence blobs can be nested objects; the JSON text is as good as any.
      try { scan(JSON.stringify(value)); } catch { /* circular data: skip */ }
    }
  };
  for (const text of texts) scan(text);
  return found;
}

const asMap = (value) => {
  if (value instanceof Map) return value;
  const candidate = value && typeof value === 'object' && 'byCve' in value ? value.byCve : value;
  if (candidate instanceof Map) return candidate;
  if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
    try { return new Map(Object.entries(candidate)); } catch { return new Map(); }
  }
  return new Map();
};

const textOf = (value) => {
  if (value === null || value === undefined) return '';
  return String(value);
};

/**
 * Combine per-item CVE ids with the KEV catalog and EPSS scores. Pure: no IO.
 * kev is a Map<cve, entry> (or { byCve }); epss is a Map<cve, { score, percentile }>.
 */
export function mergeIntel(items, { kev, epss } = {}) {
  const kevMap = asMap(kev);
  const epssMap = asMap(epss);
  const list = Array.isArray(items) ? items : [];
  return list.map((item) => {
    const cves = Array.isArray(item?.cves)
      ? [...new Set(item.cves.map((cve) => String(cve ?? '').trim().toUpperCase()).filter(Boolean))]
      : [];
    const hits = [];
    for (const cve of cves) {
      const entry = kevMap.get(cve);
      if (!entry) continue;
      hits.push({
        cve,
        vendor: textOf(entry.vendor ?? entry.vendorProject),
        product: textOf(entry.product),
        name: textOf(entry.name ?? entry.vulnerabilityName),
        dateAdded: textOf(entry.dateAdded),
        ransomware: textOf(entry.ransomware ?? entry.knownRansomwareCampaignUse) || 'Unknown',
      });
    }
    // One EPSS row per finding: the score of the first CVE that has one.
    let score = null;
    for (const cve of cves) {
      const entry = epssMap.get(cve);
      if (!entry) continue;
      const value = Number(entry.score);
      if (!Number.isFinite(value)) continue;
      const percentile = Number(entry.percentile);
      score = { score: value, percentile: Number.isFinite(percentile) ? percentile : null };
      break;
    }
    return { cves, kev: hits, epss: score };
  });
}

// ---------- fetch and cache plumbing (all fail-open) ----------

const clockOf = (now) => {
  if (typeof now === 'function') {
    try {
      const value = Number(now());
      if (Number.isFinite(value)) return value;
    } catch { /* fall through to the real clock */ }
    return Date.now();
  }
  const value = Number(now);
  return Number.isFinite(value) ? value : Date.now();
};

const ttlOf = (ttlMs) => {
  const value = Number(ttlMs);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_TTL_MS;
};

const timeoutOf = (timeoutMs) => {
  const value = Number(timeoutMs);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_TIMEOUT_MS;
};

const readCacheFile = (cacheDir, name) => {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(cacheDir, name), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};

const writeCacheFile = (cacheDir, name, value) => {
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    const file = path.join(cacheDir, name);
    // write-then-rename so a killed process never leaves half a JSON file behind
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value), 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    // A read-only or full cache dir only costs one fetch next time.
  }
};

// GET a JSON document, bounded by timeoutMs even if fetchImpl ignores the signal.
async function fetchJson(url, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { controller.abort(); } catch { /* ignore */ }
      reject(new Error(`intel: request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    const response = await Promise.race([
      Promise.resolve().then(() => fetchImpl(url, { signal: controller.signal, headers: { accept: 'application/json' } })),
      deadline,
    ]);
    if (!response || typeof response !== 'object') throw new Error('intel: malformed response');
    if (response.ok === false) throw new Error(`intel: HTTP ${response.status || 'error'}`);
    if (Number.isFinite(Number(response.status)) && Number(response.status) >= 400) {
      throw new Error(`intel: HTTP ${response.status}`);
    }
    if (typeof response.json === 'function') return await Promise.race([response.json(), deadline]);
    return response;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- CISA KEV ----------

const normalizeRansomware = (value) => {
  const text = String(value ?? '').trim();
  if (!text) return 'Unknown';
  return text.toLowerCase() === 'known' ? 'Known' : text;
};

// Catalog entry as stored in the cache; mergeIntel accepts this shape too.
const normalizeKevEntry = (entry) => {
  if (!entry || typeof entry !== 'object') return null;
  const cve = String(entry.cveID ?? entry.cve ?? '').trim().toUpperCase();
  if (!cve) return null;
  return {
    cveID: cve,
    vendorProject: String(entry.vendorProject ?? entry.vendor ?? ''),
    product: String(entry.product ?? ''),
    vulnerabilityName: String(entry.vulnerabilityName ?? entry.name ?? ''),
    dateAdded: String(entry.dateAdded ?? ''),
    knownRansomwareCampaignUse: normalizeRansomware(entry.knownRansomwareCampaignUse ?? entry.ransomware),
  };
};

const kevEntriesFromCache = (cached) => {
  if (!cached) return [];
  if (Array.isArray(cached.vulnerabilities)) return cached.vulnerabilities;
  if (cached.byCve && typeof cached.byCve === 'object') return Object.values(cached.byCve);
  return [];
};

const toKevMap = (entries) => {
  const map = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const normalized = normalizeKevEntry(entry);
    if (normalized) map.set(normalized.cveID, normalized);
  }
  return map;
};

const cachedAtOf = (cached) => {
  const value = Number(cached?.fetchedAt);
  return Number.isFinite(value) ? value : null;
};

/**
 * Load the CISA KEV catalog, cached in <cacheDir>/kev.json.
 * Returns { byCve: Map, fetchedAt, stale }. Never throws.
 */
export async function loadKev({
  fetchImpl = fetch,
  cacheDir = 'data/intel',
  now = Date.now,
  ttlMs = DEFAULT_TTL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const at = clockOf(now);
  const cached = readCacheFile(cacheDir, 'kev.json');
  const cachedAt = cachedAtOf(cached);
  // A fresh cache is used without touching the network at all.
  if (cachedAt !== null && at - cachedAt < ttlOf(ttlMs)) {
    return { byCve: toKevMap(kevEntriesFromCache(cached)), fetchedAt: cachedAt, stale: false };
  }
  try {
    const payload = await fetchJson(KEV_URL, fetchImpl, timeoutOf(timeoutMs));
    if (!payload || !Array.isArray(payload.vulnerabilities)) throw new Error('intel: KEV payload is not a catalog');
    const entries = payload.vulnerabilities.map(normalizeKevEntry).filter(Boolean);
    const fetchedAt = clockOf(now);
    writeCacheFile(cacheDir, 'kev.json', { source: KEV_URL, fetchedAt, count: entries.length, vulnerabilities: entries });
    return { byCve: toKevMap(entries), fetchedAt, stale: false };
  } catch {
    // Fail-open: an old catalog is still better than no catalog.
    return { byCve: toKevMap(kevEntriesFromCache(cached)), fetchedAt: cachedAt, stale: true };
  }
}

// ---------- FIRST EPSS ----------

const epssEntriesFromCache = (cached) => {
  const map = new Map();
  if (!cached || typeof cached.byCve !== 'object' || !cached.byCve) return map;
  for (const [key, entry] of Object.entries(cached.byCve)) {
    const cve = String(key || '').trim().toUpperCase();
    if (!cve) continue;
    const score = Number(entry?.score);
    if (!Number.isFinite(score)) continue;
    const percentile = Number(entry?.percentile);
    map.set(cve, {
      score,
      percentile: Number.isFinite(percentile) ? percentile : null,
      date: String(entry?.date ?? ''),
    });
  }
  return map;
};

const pickEpss = (map, cves) => {
  const picked = new Map();
  for (const cve of cves) if (map.has(cve)) picked.set(cve, map.get(cve));
  return picked;
};

async function fetchEpssChunk(cves, fetchImpl, timeoutMs) {
  const url = `${EPSS_URL}?cve=${cves.map((cve) => encodeURIComponent(cve)).join(',')}`;
  const payload = await fetchJson(url, fetchImpl, timeoutMs);
  if (!payload || !Array.isArray(payload.data)) throw new Error('intel: EPSS payload has no data');
  const map = new Map();
  for (const row of payload.data) {
    const cve = String(row?.cve ?? '').trim().toUpperCase();
    if (!cve) continue;
    const score = Number(row?.epss);
    if (!Number.isFinite(score)) continue;
    const percentile = Number(row?.percentile);
    map.set(cve, {
      score,
      percentile: Number.isFinite(percentile) ? percentile : null,
      date: String(row?.date ?? ''),
    });
  }
  return map;
}

/**
 * Load FIRST EPSS scores for a list of CVE ids, cached in <cacheDir>/epss.json.
 * Requests go out in chunks of 100. Returns Map<cve, { score, percentile, date }>.
 * Never throws; on failure the cached scores (if any) are returned.
 */
export async function loadEpss(cves, {
  fetchImpl = fetch,
  cacheDir = 'data/intel',
  now = Date.now,
  ttlMs = DEFAULT_TTL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const wanted = [...new Set(
    (Array.isArray(cves) ? cves : [])
      .map((cve) => String(cve ?? '').trim().toUpperCase())
      .filter((cve) => new RegExp(`^${CVE_BODY}$`).test(cve)),
  )];
  if (!wanted.length) return new Map();
  const at = clockOf(now);
  const cached = readCacheFile(cacheDir, 'epss.json');
  const cachedEntries = epssEntriesFromCache(cached);
  const cachedAt = cachedAtOf(cached);
  const cacheFresh = cachedAt !== null && at - cachedAt < ttlOf(ttlMs);
  // A fresh cache only covers the CVEs that were requested when it was written;
  // a CVE it has never seen still needs a request, otherwise a later scan would
  // show no EPSS at all for up to six hours.
  const toFetch = cacheFresh ? wanted.filter((cve) => !cachedEntries.has(cve)) : wanted;
  if (!toFetch.length) return pickEpss(cachedEntries, wanted);
  const chunks = [];
  for (let i = 0; i < toFetch.length; i += EPSS_CHUNK_SIZE) chunks.push(toFetch.slice(i, i + EPSS_CHUNK_SIZE));
  const settled = await Promise.allSettled(
    chunks.map((chunk) => fetchEpssChunk(chunk, fetchImpl, timeoutOf(timeoutMs))),
  );
  const merged = new Map(cachedEntries);
  let reached = false;
  for (const result of settled) {
    if (result.status !== 'fulfilled') continue; // that chunk stays on the cached values, if any
    reached = true;
    for (const [cve, entry] of result.value) merged.set(cve, entry);
  }
  if (reached) {
    writeCacheFile(cacheDir, 'epss.json', { source: EPSS_URL, fetchedAt: clockOf(now), byCve: Object.fromEntries(merged) });
  }
  return pickEpss(merged, wanted);
}

// ---------- report convenience ----------

const FINDING_TEXT_FIELDS = ['title', 'where', 'lede', 'risk', 'fix', 'cause', 'solution', 'status_note'];
const RAW_TEXT_FIELDS = ['title', 'evidence', 'proof', 'endpoint', 'description'];

const findingTexts = (finding) => {
  const texts = [];
  if (!finding || typeof finding !== 'object') return texts;
  for (const key of FINDING_TEXT_FIELDS) texts.push(finding[key]);
  // the writer may already carry ids explicitly
  for (const key of ['cve', 'cves']) texts.push(finding[key]);
  const raws = Array.isArray(finding._raw) ? finding._raw : (finding._raw ? [finding._raw] : []);
  for (const raw of raws) {
    for (const key of RAW_TEXT_FIELDS) texts.push(raw?.[key]);
    for (const key of ['cve', 'cves']) texts.push(raw?.[key]);
  }
  return texts;
};

/**
 * Attach KEV/EPSS intelligence to findings. Extracts the CVEs per finding, loads
 * the union once (no network at all when there is no CVE) and returns the merged
 * list in the same order. Never throws; on any failure every item is empty.
 */
export async function enrichFindings(findings, opts = {}) {
  const list = Array.isArray(findings) ? findings : [];
  const empty = () => list.map(() => ({ cves: [], kev: [], epss: null }));
  try {
    const cvesPerFinding = list.map((finding) => extractCves(findingTexts(finding)));
    const union = [...new Set(cvesPerFinding.flat())];
    if (!union.length) return empty();
    const kevPromise = opts.kev
      ? Promise.resolve(opts.kev)
      : loadKev(opts).catch(() => ({ byCve: new Map(), fetchedAt: null, stale: true }));
    const epssPromise = opts.epss ? Promise.resolve(opts.epss) : loadEpss(union, opts).catch(() => new Map());
    const [kev, epss] = await Promise.all([kevPromise, epssPromise]);
    return mergeIntel(cvesPerFinding.map((cves) => ({ cves })), { kev, epss });
  } catch {
    return empty();
  }
}
