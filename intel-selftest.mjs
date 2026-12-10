// intel-selftest.mjs - offline self-test for intel.mjs. No network, no deps.
// Run: node --test intel-selftest.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  extractCves,
  mergeIntel,
  loadKev,
  loadEpss,
  enrichFindings,
  KEV_URL,
  EPSS_URL,
} from './intel.mjs';

const NOW = Date.parse('2026-12-10T09:00:00Z');
const HOUR = 60 * 60 * 1000;

const tempCacheDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'intel-selftest-'));
const cleanup = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } };

const kevEntry = (cveID, over = {}) => ({
  cveID,
  vendorProject: 'Acme',
  product: 'Portal',
  vulnerabilityName: `Onveilige login in Portal (${cveID})`,
  dateAdded: '2024-04-01',
  knownRansomwareCampaignUse: 'Unknown',
  ...over,
});
const kevPayload = (entries) => ({ title: 'CISA catalog', count: entries.length, vulnerabilities: entries });
const epssPayload = (rows) => ({
  status: 'OK',
  'total': rows.length,
  data: rows.map(([cve, epss, percentile]) => ({ cve, epss: String(epss), percentile: String(percentile), date: '2026-12-09' })),
});
const jsonResponse = (body) => ({ ok: true, status: 200, json: async () => body });
const failingFetch = () => { throw new Error('offline: no network in the selftest'); };

// ---------- pure helpers ----------

test('extractCves: uppercase, dedupe, multiple texts, ignores everything else', () => {
  const cves = extractCves(
    'Zie cve-2021-44228 en CVE-2021-44228 in dezelfde regel.',
    ['CVE-2022-1234', 'CVE-2022-1234', 'CVE-2023-999999'],
    { note: 'CVE-2020-1234' },
    null,
    42,
    'CVE-24-1234 CVE-2021-123 CVE2021-1234 CVE-2021-1234abc xCVE-2021-5678',
  );
  assert.deepEqual(cves, ['CVE-2021-44228', 'CVE-2022-1234', 'CVE-2023-999999', 'CVE-2020-1234']);
});

test('extractCves: nothing to find is an empty list', () => {
  assert.deepEqual(extractCves('gewone tekst', '', undefined, [], {}), []);
});

test('mergeIntel: KEV hit and miss, EPSS present and absent', () => {
  const kev = new Map([
    ['CVE-2021-44228', { vendor: 'Apache', product: 'Log4j', name: 'Log4Shell', dateAdded: '2021-12-10', ransomware: 'Known' }],
  ]);
  const epss = new Map([['CVE-2021-44228', { score: 0.97, percentile: 0.995 }]]);
  const [hit, miss] = mergeIntel([{ cves: ['CVE-2021-44228'] }, { cves: ['CVE-2019-0000'] }], { kev, epss });
  assert.deepEqual(hit, {
    cves: ['CVE-2021-44228'],
    kev: [{ cve: 'CVE-2021-44228', vendor: 'Apache', product: 'Log4j', name: 'Log4Shell', dateAdded: '2021-12-10', ransomware: 'Known' }],
    epss: { score: 0.97, percentile: 0.995 },
  });
  assert.deepEqual(miss, { cves: ['CVE-2019-0000'], kev: [], epss: null });
});

test('mergeIntel: accepts the loadKev shape and the first CVE with an EPSS row', () => {
  const kev = { byCve: new Map([['CVE-2022-22965', { vendorProject: 'VMware', product: 'Spring', vulnerabilityName: 'Spring4Shell', dateAdded: '2022-04-04', knownRansomwareCampaignUse: 'Unknown' }]]) };
  const epss = new Map([['CVE-2022-22965', { score: 0.94, percentile: 0.99 }]]);
  const [merged] = mergeIntel([{ cves: ['CVE-2019-0000', 'CVE-2022-22965'] }], { kev, epss });
  assert.equal(merged.kev.length, 1);
  assert.deepEqual(merged.kev[0], {
    cve: 'CVE-2022-22965',
    vendor: 'VMware',
    product: 'Spring',
    name: 'Spring4Shell',
    dateAdded: '2022-04-04',
    ransomware: 'Unknown',
  });
  assert.deepEqual(merged.epss, { score: 0.94, percentile: 0.99 });
});

test('mergeIntel: an item without CVEs stays empty', () => {
  assert.deepEqual(mergeIntel([{ cves: [] }], {}), [{ cves: [], kev: [], epss: null }]);
});

// ---------- CISA KEV: cache, fail-open, timeout ----------

test('loadKev: fetches once, then serves the disk cache without a network call', async () => {
  const dir = tempCacheDir();
  try {
    let calls = 0;
    const fetchImpl = async (url) => {
      calls += 1;
      assert.equal(url, KEV_URL);
      return jsonResponse(kevPayload([kevEntry('CVE-2021-44228')]));
    };
    const first = await loadKev({ fetchImpl, cacheDir: dir, now: () => NOW, timeoutMs: 500 });
    assert.equal(calls, 1);
    assert.equal(first.stale, false);
    assert.equal(first.fetchedAt, NOW);
    assert.ok(first.byCve.has('CVE-2021-44228'));
    assert.ok(fs.existsSync(path.join(dir, 'kev.json')));

    const second = await loadKev({ fetchImpl, cacheDir: dir, now: () => NOW, timeoutMs: 500 });
    assert.equal(calls, 1, 'a fresh cache must skip the network');
    assert.equal(second.stale, false);
    assert.deepEqual([...second.byCve.keys()], ['CVE-2021-44228']);
  } finally {
    cleanup(dir);
  }
});

test('loadKev: a fetch failure returns an empty map instead of throwing', async () => {
  const dir = tempCacheDir();
  try {
    const result = await loadKev({ fetchImpl: failingFetch, cacheDir: dir, now: () => NOW, timeoutMs: 500 });
    assert.ok(result.byCve instanceof Map);
    assert.equal(result.byCve.size, 0);
    assert.equal(result.stale, true);
    assert.equal(result.fetchedAt, null);
  } finally {
    cleanup(dir);
  }
});

test('loadKev: a fetch failure reuses the previous disk cache with stale: true', async () => {
  const dir = tempCacheDir();
  try {
    const old = NOW - 48 * HOUR;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'kev.json'),
      JSON.stringify({ source: KEV_URL, fetchedAt: old, count: 1, vulnerabilities: [kevEntry('CVE-2020-17519')] }),
      'utf8',
    );
    const result = await loadKev({ fetchImpl: failingFetch, cacheDir: dir, now: () => NOW, timeoutMs: 500 });
    assert.equal(result.stale, true);
    assert.equal(result.fetchedAt, old);
    assert.ok(result.byCve.has('CVE-2020-17519'));
  } finally {
    cleanup(dir);
  }
});

test('loadKev: a hanging fetch times out and fails open quickly', async () => {
  const dir = tempCacheDir();
  try {
    const started = Date.now();
    const result = await loadKev({ fetchImpl: () => new Promise(() => {}), cacheDir: dir, now: () => NOW, timeoutMs: 40 });
    assert.ok(result.byCve instanceof Map);
    assert.equal(result.byCve.size, 0);
    assert.equal(result.stale, true);
    assert.ok(Date.now() - started < 2000, 'the timeout must bound the wait');
  } finally {
    cleanup(dir);
  }
});

// ---------- FIRST EPSS: chunking, cache, fail-open ----------

test('loadEpss: requests go out in chunks of 100 and the responses merge', async () => {
  const dir = tempCacheDir();
  try {
    const urls = [];
    const fetchImpl = async (url) => {
      urls.push(url);
      const cves = url.split('cve=')[1].split(',');
      return jsonResponse(epssPayload(cves.map((cve) => [cve, 0.5, 0.9])));
    };
    const cves = Array.from({ length: 250 }, (_, index) => `CVE-2024-${1000 + index}`);
    const scores = await loadEpss(cves, { fetchImpl, cacheDir: dir, now: () => NOW, timeoutMs: 500 });

    assert.equal(urls.length, 3);
    assert.deepEqual(urls.map((url) => url.split('cve=')[1].split(',').length), [100, 100, 50]);
    assert.ok(urls.every((url) => url.startsWith(EPSS_URL)));
    assert.equal(scores.size, 250);
    assert.deepEqual(scores.get('CVE-2024-1000'), { score: 0.5, percentile: 0.9, date: '2026-12-09' });
  } finally {
    cleanup(dir);
  }
});

test('loadEpss: a fresh cache answers without a call', async () => {
  const dir = tempCacheDir();
  try {
    let calls = 0;
    const fetchImpl = async (url) => {
      calls += 1;
      const cves = url.split('cve=')[1].split(',');
      return jsonResponse(epssPayload(cves.map((cve) => [cve, 0.31, 0.8])));
    };
    const first = await loadEpss(['CVE-2021-44228'], { fetchImpl, cacheDir: dir, now: () => NOW, timeoutMs: 500 });
    assert.equal(calls, 1);
    assert.equal(first.get('CVE-2021-44228').score, 0.31);

    const second = await loadEpss(['CVE-2021-44228'], { fetchImpl, cacheDir: dir, now: () => NOW, timeoutMs: 500 });
    assert.equal(calls, 1, 'a fresh cache must skip the network');
    assert.equal(second.get('CVE-2021-44228').score, 0.31);
  } finally {
    cleanup(dir);
  }
});

test('loadEpss: a fresh cache still fetches a CVE it has never seen', async () => {
  const dir = tempCacheDir();
  try {
    const requested = [];
    const fetchImpl = async (url) => {
      const chunk = url.split('cve=')[1].split(',');
      requested.push(...chunk);
      return jsonResponse(epssPayload(chunk.map((cve) => [cve, 0.2, 0.7])));
    };
    await loadEpss(['CVE-2021-44228'], { fetchImpl, cacheDir: dir, now: () => NOW, timeoutMs: 500 });
    assert.deepEqual(requested, ['CVE-2021-44228']);

    const both = await loadEpss(['CVE-2021-44228', 'CVE-2022-22965'], { fetchImpl, cacheDir: dir, now: () => NOW, timeoutMs: 500 });
    assert.deepEqual(requested, ['CVE-2021-44228', 'CVE-2022-22965'], 'only the missing CVE is requested');
    assert.equal(both.size, 2);
    assert.equal(both.get('CVE-2021-44228').score, 0.2);
  } finally {
    cleanup(dir);
  }
});

test('loadEpss: failure returns an empty map, or the stale cached scores', async () => {
  const emptyDir = tempCacheDir();
  const staleDir = tempCacheDir();
  try {
    const empty = await loadEpss(['CVE-2021-44228'], { fetchImpl: failingFetch, cacheDir: emptyDir, now: () => NOW, timeoutMs: 500 });
    assert.ok(empty instanceof Map);
    assert.equal(empty.size, 0);

    fs.mkdirSync(staleDir, { recursive: true });
    fs.writeFileSync(
      path.join(staleDir, 'epss.json'),
      JSON.stringify({ fetchedAt: NOW - 48 * HOUR, byCve: { 'CVE-2021-44228': { score: 0.97, percentile: 0.99, date: '2024-01-01' } } }),
      'utf8',
    );
    const stale = await loadEpss(['CVE-2021-44228'], { fetchImpl: failingFetch, cacheDir: staleDir, now: () => NOW, timeoutMs: 500 });
    assert.equal(stale.size, 1, 'the previous disk cache is still used');
    assert.equal(stale.get('CVE-2021-44228').score, 0.97);
  } finally {
    cleanup(emptyDir);
    cleanup(staleDir);
  }
});

test('loadEpss: no CVEs means no request at all', async () => {
  const dir = tempCacheDir();
  try {
    let calls = 0;
    const fetchImpl = () => { calls += 1; throw new Error('must not be called'); };
    const scores = await loadEpss([], { fetchImpl, cacheDir: dir, now: () => NOW, timeoutMs: 500 });
    assert.equal(scores.size, 0);
    assert.equal(calls, 0);
  } finally {
    cleanup(dir);
  }
});

// ---------- enrichFindings ----------

test('enrichFindings: no CVE in any finding means no network at all', async () => {
  const dir = tempCacheDir();
  try {
    let calls = 0;
    const fetchImpl = () => { calls += 1; throw new Error('must not be called'); };
    const result = await enrichFindings(
      [{ title: 'Zwakke kop', lede: 'Geen identifier hier.' }, { title: 'Iets anders' }],
      { fetchImpl, cacheDir: dir, now: () => NOW, timeoutMs: 500 },
    );
    assert.equal(calls, 0);
    assert.deepEqual(result, [{ cves: [], kev: [], epss: null }, { cves: [], kev: [], epss: null }]);
  } finally {
    cleanup(dir);
  }
});

test('enrichFindings: reads title/where/_raw evidence and loads the union once', async () => {
  const dir = tempCacheDir();
  try {
    const fetched = [];
    const fetchImpl = async (url) => {
      fetched.push(url);
      if (url === KEV_URL) {
        return jsonResponse(kevPayload([
          kevEntry('CVE-2021-44228', { knownRansomwareCampaignUse: 'Known' }),
          kevEntry('CVE-2022-22965'),
        ]));
      }
      const cves = url.split('cve=')[1].split(',');
      return jsonResponse(epssPayload(cves.map((cve) => [cve, 0.94, 0.99])));
    };
    const findings = [
      {
        title: 'Log4Shell in de login',
        where: 'POST /login',
        lede: 'De login parseert invoer onveilig.',
        risk: '',
        fix: '',
        cause: '',
        solution: '',
        status_note: '',
        _raw: [{ title: 'header', evidence: 'server header toont cve-2021-44228', endpoint: 'https://example.test/login' }],
      },
      { title: 'Spring4Shell', _raw: [{ description: 'CVE-2022-22965 in de parameter' }] },
      { title: 'Geen identifier', _raw: [] },
    ];
    const result = await enrichFindings(findings, { fetchImpl, cacheDir: dir, now: () => NOW, timeoutMs: 500 });

    assert.equal(result.length, 3);
    assert.deepEqual(result[0].cves, ['CVE-2021-44228']);
    assert.equal(result[0].kev.length, 1);
    assert.equal(result[0].kev[0].ransomware, 'Known');
    assert.deepEqual(result[0].epss, { score: 0.94, percentile: 0.99 });
    assert.deepEqual(result[1].cves, ['CVE-2022-22965']);
    assert.deepEqual(result[2], { cves: [], kev: [], epss: null });

    assert.equal(fetched.filter((url) => url === KEV_URL).length, 1);
    const epssCalls = fetched.filter((url) => url.startsWith(EPSS_URL));
    assert.equal(epssCalls.length, 1);
    assert.ok(epssCalls[0].includes('CVE-2021-44228'));
    assert.ok(epssCalls[0].includes('CVE-2022-22965'));
  } finally {
    cleanup(dir);
  }
});

test('enrichFindings: a failing network and clock never throw', async () => {
  const dir = tempCacheDir();
  try {
    const result = await enrichFindings(
      [{ title: 'Kwetsbaarheid CVE-2021-44228' }],
      { fetchImpl: failingFetch, cacheDir: dir, now: () => { throw new Error('clock broken'); }, timeoutMs: 500 },
    );
    assert.deepEqual(result, [{ cves: ['CVE-2021-44228'], kev: [], epss: null }]);
  } finally {
    cleanup(dir);
  }
});
