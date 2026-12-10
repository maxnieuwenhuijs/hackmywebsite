// stack-intel.mjs - version-based vulnerability leads for a scan target.
//
//   node stack-intel.mjs https://example.com/          (prints JSON)
//
// nuclei proves a known vulnerability only where a template exists. This tool covers
// the rest: it works out WHAT runs on the target (server software from the response
// headers, the CMS from the generator tag, WordPress plugins and themes, JavaScript
// libraries) and looks each name and version up in a vulnerability database:
//
//   JavaScript libraries          retire.js repository   (feed file, no key)
//   server software, WordPress    NVD CVE API by CPE     (no key needed, NVD_API_KEY is faster)
//   WordPress plugins and themes  Wordfence Intelligence (feed file, needs a free API key)
//
// Every lead is ranked with CISA KEV (exploited in the wild) and FIRST EPSS (chance of
// exploitation) through intel.mjs.
//
// A lead is an inference from a version number, NOT a proof: a distribution may have
// patched the fault without changing the version. Every lead therefore carries
// status "SUSPECTED" and proven:false. The agent reports it as SUSPECTED unless it
// proves the fault itself.
//
// Target traffic goes through probe.mjs, so it carries the scanner identity and lands in
// the run's request log. It is bounded: the page itself, at most MAX_SCRIPTS script files
// and MAX_READMES plugin or theme readme files, all on the target's own host.
//
// Fail-open like intel.mjs: a feed that is missing or down removes that source from the
// answer and adds a note; it never throws.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadKev, loadEpss } from './intel.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const MAX_SCRIPTS = 12;
export const MAX_READMES = 10;
export const MAX_LEADS = 40;
export const NVD_URL = 'https://services.nvd.nist.gov/rest/json/cves/2.0';
const NVD_TTL_MS = 24 * 60 * 60 * 1000;
const VERSION = String.raw`[0-9][0-9a-z._\-]*`;

// ---------- versions ----------

/** Compare two version strings. Numeric parts compare as numbers; a pre-release tail sorts below the release. */
export function compareVersions(a, b) {
  const parts = (value) => String(value ?? '').toLowerCase().split(/[.\-_+]/).filter((part) => part !== '');
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i];
    const y = right[i];
    if (x === y) continue;
    if (x === undefined) return /^\d+$/.test(y) ? (Number(y) === 0 ? 0 : -1) : 1;
    if (y === undefined) return /^\d+$/.test(x) ? (Number(x) === 0 ? 0 : 1) : -1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1;
      continue;
    }
    if (xn !== yn) return xn ? 1 : -1;
    return x < y ? -1 : 1;
  }
  return 0;
}

const isVersion = (value) => typeof value === 'string' && /^\d+(\.\d+)+([.\-_]?[0-9a-z]+)*$/i.test(value);

// ---------- fingerprinting (pure) ----------

// Header token -> NVD CPE vendor:product candidates, most likely first.
const SERVER_PRODUCTS = [
  { pattern: /\bnginx\/(\d[\w.]*)/i, name: 'nginx', cpes: ['f5:nginx', 'nginx:nginx'] },
  { pattern: /\bApache\/(\d[\w.]*)/i, name: 'Apache HTTP Server', cpes: ['apache:http_server'] },
  { pattern: /\bPHP\/(\d[\w.]*)/i, name: 'PHP', cpes: ['php:php'] },
  { pattern: /\bOpenSSL\/(\d[\w.]*)/i, name: 'OpenSSL', cpes: ['openssl:openssl'] },
  { pattern: /\bMicrosoft-IIS\/(\d[\w.]*)/i, name: 'Microsoft IIS', cpes: ['microsoft:internet_information_services'] },
  { pattern: /\bLiteSpeed\/(\d[\w.]*)/i, name: 'LiteSpeed', cpes: ['litespeedtech:litespeed_web_server'] },
  { pattern: /\bApache Tomcat\/(\d[\w.]*)/i, name: 'Apache Tomcat', cpes: ['apache:tomcat'] },
  { pattern: /\bJetty\((\d[\w.]*)/i, name: 'Jetty', cpes: ['eclipse:jetty'] },
];

const GENERATORS = [
  { pattern: /WordPress (\d[\w.]*)/i, kind: 'wordpress-core', name: 'WordPress', cpes: ['wordpress:wordpress'] },
  { pattern: /Joomla!? (\d+\.\d[\w.]*)/i, kind: 'cms', name: 'Joomla', cpes: ['joomla:joomla\\!'] },
  { pattern: /Drupal (\d+\.\d[\w.]*)/i, kind: 'cms', name: 'Drupal', cpes: ['drupal:drupal'] },
  { pattern: /TYPO3 CMS (\d+\.\d[\w.]*)/i, kind: 'cms', name: 'TYPO3', cpes: ['typo3:typo3'] },
];

/** Server software named with a version in the response headers. */
export function fingerprintHeaders(headers = {}) {
  const found = [];
  const seen = new Set();
  for (const header of ['server', 'x-powered-by', 'x-generator']) {
    const value = String(headers[header] ?? '');
    if (!value) continue;
    for (const product of SERVER_PRODUCTS) {
      const match = value.match(product.pattern);
      if (!match || !isVersion(match[1]) || seen.has(product.name)) continue;
      seen.add(product.name);
      found.push({ kind: 'server', name: product.name, version: match[1], cpes: product.cpes, evidence: `${header}: ${value}` });
    }
  }
  return found;
}

/** The absolute script URLs of a page, in document order, without duplicates. */
export function scriptUrls(html, baseUrl) {
  const urls = [];
  const seen = new Set();
  for (const match of String(html ?? '').matchAll(/<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi)) {
    try {
      const url = new URL(match[1].replace(/&amp;/g, '&'), baseUrl).href;
      if (!seen.has(url)) { seen.add(url); urls.push(url); }
    } catch { /* not a URL */ }
  }
  return urls;
}

/** CMS from the generator tag, plus WordPress plugins and themes named in asset paths. */
export function fingerprintHtml(html, baseUrl) {
  const text = String(html ?? '');
  const found = [];
  for (const tag of text.matchAll(/<meta\b[^>]*name\s*=\s*["']generator["'][^>]*>/gi)) {
    const content = tag[0].match(/content\s*=\s*["']([^"']+)/i)?.[1] ?? '';
    for (const generator of GENERATORS) {
      const match = content.match(generator.pattern);
      if (match && isVersion(match[1])) {
        found.push({ kind: generator.kind, name: generator.name, version: match[1], cpes: generator.cpes, evidence: `generator: ${content}` });
      }
    }
  }
  const coreVersion = found.find((item) => item.kind === 'wordpress-core')?.version ?? null;
  const assets = new Map();
  for (const match of text.matchAll(/\/wp-content\/(plugins|themes)\/([a-z0-9][a-z0-9_\-]*)\/[^"'\s>)]*/gi)) {
    const kind = match[1].toLowerCase() === 'plugins' ? 'wordpress-plugin' : 'wordpress-theme';
    const slug = match[2].toLowerCase();
    const key = `${kind}:${slug}`;
    const ver = match[0].match(/[?&](?:amp;)?ver=([0-9][0-9a-z.\-]*)/i)?.[1] ?? null;
    const entry = assets.get(key) ?? { kind, name: slug, version: null, evidence: match[0].slice(0, 160) };
    // ?ver= equal to the core version is WordPress's default for an asset without its own
    // version, so it says nothing about the plugin.
    if (!entry.version && ver && isVersion(ver) && ver !== coreVersion) {
      entry.version = ver;
      entry.evidence = match[0].slice(0, 160);
    }
    assets.set(key, entry);
  }
  let origin = '';
  try { origin = new URL(baseUrl).origin; } catch { /* keep empty */ }
  for (const entry of assets.values()) {
    const folder = entry.kind === 'wordpress-plugin' ? 'plugins' : 'themes';
    const file = entry.kind === 'wordpress-plugin' ? 'readme.txt' : 'style.css';
    found.push({ ...entry, versionUrl: origin ? `${origin}/wp-content/${folder}/${entry.name}/${file}` : null });
  }
  return found;
}

/** The version a WordPress readme.txt ("Stable tag:") or theme style.css ("Version:") declares. */
export function declaredVersion(text) {
  const match = String(text ?? '').slice(0, 6000).match(/^\s*\**\s*(?:Stable tag|Version)\s*:\**\s*([0-9][0-9a-z.\-]*)/im);
  return match && isVersion(match[1]) ? match[1] : null;
}

// ---------- retire.js (pure) ----------

const retireRegex = (source) => {
  try { return new RegExp(String(source).replace(/§§version§§/g, VERSION)); } catch { return null; }
};

/**
 * Find JavaScript libraries with retire.js extractors.
 * scripts: [{ url, content? }]. Returns [{ kind:'js', name, version, evidence }].
 */
export function detectLibraries(repo, scripts) {
  const found = new Map();
  const note = (name, raw, evidence) => {
    // the version pattern is greedy: "1.6.2.min" from "jquery-1.6.2.min.js"
    const version = String(raw).replace(/([.\-_](min|js|slim|pack|bundle))+$/i, '').replace(/[.\-_]+$/, '');
    if (!isVersion(version)) return;
    const key = `${name}@${version}`;
    if (!found.has(key)) found.set(key, { kind: 'js', name, version, evidence });
  };
  for (const script of Array.isArray(scripts) ? scripts : []) {
    let pathname = '';
    try { pathname = new URL(script.url).pathname; } catch { continue; }
    const filename = pathname.split('/').pop() ?? '';
    for (const [name, lib] of Object.entries(repo ?? {})) {
      const extractors = lib?.extractors ?? {};
      for (const source of extractors.uri ?? []) {
        const match = retireRegex(source)?.exec(script.url);
        if (match?.[1]) note(name, match[1], script.url);
      }
      for (const source of extractors.filename ?? []) {
        const match = retireRegex(`^${source}$`)?.exec(filename);
        if (match?.[1]) note(name, match[1], script.url);
      }
      if (typeof script.content === 'string' && script.content) {
        for (const source of extractors.filecontent ?? []) {
          const match = retireRegex(source)?.exec(script.content);
          if (match?.[1]) note(name, match[1], script.url);
        }
      }
    }
  }
  return [...found.values()];
}

/** The retire.js vulnerabilities that apply to one library version. */
export function retireLeads(repo, component) {
  const leads = [];
  for (const vuln of repo?.[component.name]?.vulnerabilities ?? []) {
    if (vuln.below && compareVersions(component.version, vuln.below) >= 0) continue;
    if (vuln.atOrAbove && compareVersions(component.version, vuln.atOrAbove) < 0) continue;
    const cves = vuln.identifiers?.CVE ?? [];
    leads.push({
      id: cves[0] ?? vuln.identifiers?.githubID ?? null,
      cves,
      title: vuln.identifiers?.summary ?? `Known vulnerability in ${component.name}`,
      severity: String(vuln.severity ?? 'unknown').toLowerCase(),
      fixedIn: vuln.below ?? null,
      source: 'retire.js',
      reference: (vuln.info ?? [])[0] ?? null,
    });
  }
  return leads;
}

// ---------- Wordfence (pure) ----------

const inRange = (version, range) => {
  const from = range?.from_version;
  const to = range?.to_version;
  if (from && from !== '*') {
    const order = compareVersions(version, from);
    if (order < 0 || (order === 0 && range.from_inclusive === false)) return false;
  }
  if (to && to !== '*') {
    const order = compareVersions(version, to);
    if (order > 0 || (order === 0 && range.to_inclusive === false)) return false;
  }
  return true;
};

/**
 * The Wordfence Intelligence records that apply to one plugin or theme version.
 * The feed is an object keyed by record id, or an array of records.
 */
export function wordfenceLeads(feed, component) {
  const type = component.kind === 'wordpress-theme' ? 'theme' : 'plugin';
  const records = Array.isArray(feed) ? feed : Object.values(feed ?? {});
  const leads = [];
  for (const record of records) {
    for (const software of record?.software ?? []) {
      if (software?.type !== type || String(software?.slug ?? '').toLowerCase() !== component.name) continue;
      const ranges = Object.values(software.affected_versions ?? {});
      if (!ranges.some((range) => inRange(component.version, range))) continue;
      const rating = String(record.cvss?.rating ?? 'unknown').toLowerCase();
      leads.push({
        id: record.cve ?? record.id ?? null,
        cves: record.cve ? [String(record.cve).toUpperCase()] : [],
        title: record.title ?? `Known vulnerability in ${component.name}`,
        severity: rating === 'none' ? 'info' : rating,
        fixedIn: (software.patched_versions ?? [])[0] ?? null,
        source: 'Wordfence Intelligence',
        reference: (record.references ?? [])[0] ?? null,
      });
      break;
    }
  }
  return leads;
}

// ---------- NVD ----------

const severityOf = (cve) => {
  const metrics = cve?.metrics ?? {};
  const metric = (metrics.cvssMetricV40 ?? metrics.cvssMetricV31 ?? metrics.cvssMetricV30 ?? metrics.cvssMetricV2 ?? [])[0];
  return String(metric?.cvssData?.baseSeverity ?? metric?.baseSeverity ?? 'unknown').toLowerCase();
};

/** Turn one NVD CVE API answer into leads. */
export function nvdLeads(payload) {
  return (payload?.vulnerabilities ?? []).map((row) => row?.cve).filter((cve) => cve?.id).map((cve) => ({
    id: cve.id,
    cves: [cve.id],
    title: String((cve.descriptions ?? []).find((item) => item.lang === 'en')?.value ?? cve.id).slice(0, 240),
    severity: severityOf(cve),
    fixedIn: null,
    source: 'NVD',
    reference: `https://nvd.nist.gov/vuln/detail/${cve.id}`,
  }));
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The CVEs NVD lists for one product version. Tries each CPE candidate until one is known
 * to NVD. Cached per CPE for a day. Returns { leads, note }.
 */
export async function lookupNvd(component, {
  fetchImpl = fetch, cacheDir = 'data/intel', now = Date.now, apiKey = process.env.NVD_API_KEY, wait = sleep,
} = {}) {
  for (const vendorProduct of component.cpes ?? []) {
    const cpe = `cpe:2.3:a:${vendorProduct}:${component.version}:*:*:*:*:*:*:*`;
    const file = path.join(cacheDir, `nvd-${cpe.replace(/[^a-z0-9.]+/gi, '_')}.json`);
    const cached = readJson(file);
    if (cached && now() - Number(cached.fetchedAt) < NVD_TTL_MS) {
      if (cached.known) return { leads: nvdLeads(cached.payload), note: null };
      continue;
    }
    try {
      const url = `${NVD_URL}?cpeName=${encodeURIComponent(cpe)}&isVulnerable&resultsPerPage=200`;
      const response = await fetchImpl(url, {
        headers: apiKey ? { apiKey } : {},
        signal: AbortSignal.timeout(20000),
      });
      // Without a key NVD allows 5 requests per 30 seconds.
      await wait(apiKey ? 700 : 6500);
      if (response.status === 404) {
        try { fs.mkdirSync(cacheDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ fetchedAt: now(), known: false })); } catch { /* cache is optional */ }
        continue;
      }
      if (!response.ok) return { leads: [], note: `NVD answered ${response.status} for ${component.name} ${component.version}` };
      const payload = await response.json();
      try { fs.mkdirSync(cacheDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ fetchedAt: now(), known: true, payload })); } catch { /* cache is optional */ }
      return { leads: nvdLeads(payload), note: null };
    } catch (error) {
      return { leads: [], note: `NVD lookup failed for ${component.name} ${component.version}: ${String(error?.message ?? error).slice(0, 80)}` };
    }
  }
  return { leads: [], note: `NVD does not know ${component.name} ${component.version}` };
}

// ---------- ranking ----------

const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, moderate: 2, low: 3, info: 4, unknown: 5 };

/** Attach KEV and EPSS to every lead and sort: exploited first, then by EPSS, then by severity. */
export function rankLeads(leads, { kev, epss } = {}) {
  const ranked = leads.map((lead) => {
    const hits = (lead.cves ?? []).map((cve) => String(cve).toUpperCase());
    const exploited = hits.some((cve) => kev?.byCve?.has(cve));
    const score = Math.max(0, ...hits.map((cve) => Number(epss?.get(cve)?.score ?? 0)));
    return { ...lead, kev: exploited, epss: score > 0 ? Number(score.toFixed(4)) : null };
  });
  return ranked.sort((a, b) => (Number(b.kev) - Number(a.kev))
    || ((b.epss ?? 0) - (a.epss ?? 0))
    || ((SEVERITY_ORDER[a.severity] ?? 5) - (SEVERITY_ORDER[b.severity] ?? 5)));
}

// ---------- the run ----------

/** One GET through probe.mjs, so the request is identified and logged like every other. */
function probe(url, max = 400000) {
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join(ROOT, 'probe.mjs'), 'GET', url, '--max', String(max)],
      { maxBuffer: 16 * 1024 * 1024, timeout: 30000 }, (error, stdout) => {
        try { resolve(JSON.parse(stdout)); } catch { resolve({ status: 0, headers: {}, body: '' }); }
      });
  });
}

/**
 * Fingerprint a target and return ranked version-based leads.
 * get, repo, wordfence, kev, epss and lookupNvd are injectable for tests.
 */
export async function stackIntel(target, opts = {}) {
  const get = opts.get ?? probe;
  const feedsDir = opts.feedsDir ?? process.env.HMW_FEEDS_DIR ?? path.join(ROOT, 'data', 'feeds');
  const cacheDir = opts.cacheDir ?? path.join(ROOT, 'data', 'intel');
  const notes = [];
  const page = await get(target);
  if (!page.status) return { target, components: [], leads: [], notes: ['the target did not answer'] };
  const base = page.finalUrl || target;
  const host = new URL(base).host;

  const components = [...fingerprintHeaders(page.headers), ...fingerprintHtml(page.body, base)];

  // WordPress plugins and themes: the declared version beats a ?ver= guess.
  let readmes = 0;
  for (const component of components) {
    if (!component.versionUrl || readmes >= MAX_READMES) continue;
    readmes += 1;
    const file = await get(component.versionUrl, 6000);
    const declared = file.status === 200 ? declaredVersion(file.body) : null;
    if (declared) { component.version = declared; component.evidence = component.versionUrl; }
  }

  // JavaScript libraries: URL and file name first, file content for scripts on the target's own host.
  const repo = opts.repo ?? readJson(path.join(feedsDir, 'jsrepository.json'));
  if (!repo) notes.push('retire.js feed missing: JavaScript libraries were not checked (run scripts/update-scan-feeds.sh)');
  else {
    const scripts = scriptUrls(page.body, base).map((url) => ({ url }));
    let fetched = 0;
    for (const script of scripts) {
      if (fetched >= MAX_SCRIPTS) break;
      let own = false;
      try { own = new URL(script.url).host === host; } catch { /* skip */ }
      if (!own) continue;
      fetched += 1;
      const file = await get(script.url, 300000);
      if (file.status === 200) script.content = file.body;
    }
    components.push(...detectLibraries(repo, scripts));
  }

  const wordfence = opts.wordfence ?? readJson(path.join(feedsDir, 'wordfence.json'));
  const hasPlugins = components.some((item) => item.kind === 'wordpress-plugin' || item.kind === 'wordpress-theme');
  if (hasPlugins && !wordfence) notes.push('Wordfence feed missing: WordPress plugins and themes are listed but not checked (set WORDFENCE_API_KEY and run scripts/update-scan-feeds.sh)');

  const leads = [];
  for (const component of components) {
    if (!component.version) continue;
    let found = [];
    if (component.kind === 'js') found = retireLeads(repo, component);
    else if (component.kind === 'wordpress-plugin' || component.kind === 'wordpress-theme') found = wordfence ? wordfenceLeads(wordfence, component) : [];
    else if (opts.nvd !== false) {
      const answer = await (opts.lookupNvd ?? lookupNvd)(component, { cacheDir });
      found = answer.leads;
      if (answer.note) notes.push(answer.note);
    }
    for (const lead of found) {
      leads.push({
        component: component.name, version: component.version, kind: component.kind,
        ...lead, status: 'SUSPECTED', proven: false, evidence: component.evidence,
      });
    }
  }

  const cves = [...new Set(leads.flatMap((lead) => lead.cves ?? []))];
  const kev = opts.kev ?? await loadKev({ cacheDir }).catch(() => null);
  const epss = opts.epss ?? (cves.length ? await loadEpss(cves, { cacheDir }).catch(() => new Map()) : new Map());

  return {
    target: base,
    components: components.map(({ cpes, versionUrl, ...rest }) => rest),
    // an old server version can match a hundred CVEs; the agent needs the top of the ranking
    leads: rankLeads(leads, { kev, epss }).slice(0, MAX_LEADS),
    leadsTotal: leads.length,
    notes,
    disclaimer: 'Leads are inferred from version numbers and are NOT proven. Report each as SUSPECTED unless you prove it.',
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  if (!target) {
    console.error('usage: node stack-intel.mjs <URL>');
    process.exit(2);
  }
  const result = await stackIntel(target).catch((error) => ({ target, components: [], leads: [], notes: [String(error?.message ?? error)] }));
  console.log(JSON.stringify(result, null, 2));
}
