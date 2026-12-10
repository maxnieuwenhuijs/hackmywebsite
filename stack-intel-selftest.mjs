// stack-intel-selftest.mjs - offline self-test for stack-intel.mjs. No network, no deps.
// Run: node --test stack-intel-selftest.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareVersions,
  fingerprintHeaders,
  fingerprintHtml,
  scriptUrls,
  declaredVersion,
  detectLibraries,
  retireLeads,
  wordfenceLeads,
  nvdLeads,
  rankLeads,
  stackIntel,
} from './stack-intel.mjs';

const REPO = {
  jquery: {
    vulnerabilities: [
      { below: '1.6.3', severity: 'medium', identifiers: { summary: 'XSS with location.hash', CVE: ['CVE-2011-4969'] }, info: ['https://example.test/a'] },
      { atOrAbove: '1.2.0', below: '3.5.0', severity: 'medium', identifiers: { summary: 'XSS in htmlPrefilter', CVE: ['CVE-2020-11022'] }, info: [] },
    ],
    extractors: {
      uri: ['/(§§version§§)/jquery(\\.min)?\\.js'],
      filename: ['jquery-(§§version§§)(\\.min)?\\.js'],
      filecontent: ['/\\*!? jQuery v(§§version§§)'],
    },
  },
};

test('compareVersions orders numeric parts and pre-releases', () => {
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('3.4.1', '3.5.0'), -1);
  assert.equal(compareVersions('2.0', '2.0.0'), 0);
  assert.equal(compareVersions('2.0.0-beta1', '2.0.0'), -1);
  assert.equal(compareVersions('2.0.1', '2.0.0-rc1'), 1);
});

test('fingerprintHeaders reads versions and skips products without one', () => {
  const found = fingerprintHeaders({ server: 'Apache/2.4.49 (Unix) OpenSSL/1.1.1k', 'x-powered-by': 'PHP/7.4.3' });
  assert.deepEqual(found.map((item) => `${item.name} ${item.version}`), ['Apache HTTP Server 2.4.49', 'OpenSSL 1.1.1k', 'PHP 7.4.3']);
  assert.deepEqual(fingerprintHeaders({ server: 'nginx' }), []);
  assert.deepEqual(fingerprintHeaders({ server: 'cloudflare' }), []);
});

test('fingerprintHtml finds WordPress core, plugins and themes', () => {
  const html = `<meta name="generator" content="WordPress 6.4.2">
    <link href="/wp-content/plugins/contact-form-7/includes/css/styles.css?ver=5.8.1">
    <script src="/wp-content/plugins/akismet/_inc/akismet.js?ver=6.4.2"></script>
    <link href="https://site.test/wp-content/themes/astra/style.css?ver=4.5.0">`;
  const found = fingerprintHtml(html, 'https://site.test/');
  const by = Object.fromEntries(found.map((item) => [item.name, item]));
  assert.equal(by.WordPress.version, '6.4.2');
  assert.equal(by['contact-form-7'].version, '5.8.1');
  assert.equal(by['contact-form-7'].versionUrl, 'https://site.test/wp-content/plugins/contact-form-7/readme.txt');
  // ?ver= equal to the core version is the WordPress default, not the plugin's version
  assert.equal(by.akismet.version, null);
  assert.equal(by.astra.kind, 'wordpress-theme');
  assert.equal(by.astra.versionUrl, 'https://site.test/wp-content/themes/astra/style.css');
});

test('declaredVersion reads a readme and a theme stylesheet', () => {
  assert.equal(declaredVersion('=== Plugin ===\nStable tag: 5.8.1\n'), '5.8.1');
  assert.equal(declaredVersion('/*\nTheme Name: Astra\nVersion: 4.5.0\n*/'), '4.5.0');
  assert.equal(declaredVersion('Stable tag: trunk'), null);
});

test('scriptUrls resolves relative sources once each', () => {
  const urls = scriptUrls('<script src="/a.js"></script><script src=\'/a.js\'></script><script src="https://cdn.test/b.js?x=1&amp;y=2">', 'https://site.test/shop/');
  assert.deepEqual(urls, ['https://site.test/a.js', 'https://cdn.test/b.js?x=1&y=2']);
});

test('detectLibraries uses the uri, the file name and the content', () => {
  const found = detectLibraries(REPO, [
    { url: 'https://cdn.test/ajax/libs/jquery/3.4.1/jquery.min.js' },
    { url: 'https://site.test/js/jquery-1.6.2.min.js' },
    { url: 'https://site.test/bundle.js', content: '/*! jQuery v2.2.4 | (c) jQuery Foundation */' },
    { url: 'https://site.test/app.js', content: 'console.log(1)' },
  ]);
  assert.deepEqual(found.map((item) => item.version).sort(), ['1.6.2', '2.2.4', '3.4.1']);
});

test('retireLeads respects below and atOrAbove', () => {
  const ids = (version) => retireLeads(REPO, { name: 'jquery', version }).map((lead) => lead.id);
  assert.deepEqual(ids('1.6.2'), ['CVE-2011-4969', 'CVE-2020-11022']);
  assert.deepEqual(ids('3.4.1'), ['CVE-2020-11022']);
  assert.deepEqual(ids('3.5.0'), []);
  assert.deepEqual(ids('1.1.0'), ['CVE-2011-4969']);
});

test('wordfenceLeads matches slug, type and version range', () => {
  const feed = {
    a: {
      id: 'a', title: 'Contact Form 7 <= 5.8.3 - File Upload', cve: 'CVE-2023-6449', cvss: { rating: 'Medium' },
      software: [{ type: 'plugin', slug: 'contact-form-7', patched_versions: ['5.8.4'],
        affected_versions: { '* - 5.8.3': { from_version: '*', from_inclusive: true, to_version: '5.8.3', to_inclusive: true } } }],
      references: ['https://example.test/wf'],
    },
  };
  const plugin = (version) => wordfenceLeads(feed, { kind: 'wordpress-plugin', name: 'contact-form-7', version });
  assert.equal(plugin('5.8.1')[0].id, 'CVE-2023-6449');
  assert.equal(plugin('5.8.1')[0].fixedIn, '5.8.4');
  assert.deepEqual(plugin('5.8.4'), []);
  assert.deepEqual(wordfenceLeads(feed, { kind: 'wordpress-theme', name: 'contact-form-7', version: '5.8.1' }), []);
  assert.equal(wordfenceLeads(Object.values(feed), { kind: 'wordpress-plugin', name: 'contact-form-7', version: '1.0' }).length, 1);
});

test('nvdLeads reads id, severity and description', () => {
  const leads = nvdLeads({ vulnerabilities: [{ cve: {
    id: 'CVE-2021-41773', descriptions: [{ lang: 'en', value: 'Path traversal in Apache 2.4.49' }],
    metrics: { cvssMetricV31: [{ cvssData: { baseSeverity: 'HIGH' } }] },
  } }, { cve: {} }] });
  assert.equal(leads.length, 1);
  assert.equal(leads[0].severity, 'high');
  assert.match(leads[0].title, /Path traversal/);
});

test('rankLeads puts exploited first, then EPSS, then severity', () => {
  const kev = { byCve: new Map([['CVE-3', {}]]) };
  const epss = new Map([['CVE-2', { score: 0.9 }], ['CVE-1', { score: 0.1 }]]);
  const ranked = rankLeads([
    { id: 'CVE-1', cves: ['CVE-1'], severity: 'critical' },
    { id: 'CVE-2', cves: ['CVE-2'], severity: 'low' },
    { id: 'CVE-3', cves: ['CVE-3'], severity: 'medium' },
    { id: 'none', cves: [], severity: 'high' },
  ], { kev, epss });
  assert.deepEqual(ranked.map((lead) => lead.id), ['CVE-3', 'CVE-2', 'CVE-1', 'none']);
  assert.equal(ranked[0].kev, true);
  assert.equal(ranked[1].epss, 0.9);
});

test('stackIntel ties it together, stays on the target host and marks leads unproven', async () => {
  const requested = [];
  const pages = {
    'https://site.test/': {
      status: 200, finalUrl: 'https://site.test/', headers: { server: 'Apache/2.4.49' },
      body: `<meta name="generator" content="WordPress 6.4.2">
        <script src="/js/jquery-1.6.2.min.js"></script>
        <script src="https://cdn.test/other.js"></script>
        <link href="/wp-content/plugins/contact-form-7/x.css?ver=6.4.2">`,
    },
    'https://site.test/wp-content/plugins/contact-form-7/readme.txt': { status: 200, headers: {}, body: 'Stable tag: 5.8.1' },
    'https://site.test/js/jquery-1.6.2.min.js': { status: 200, headers: {}, body: '' },
  };
  const result = await stackIntel('https://site.test/', {
    get: async (url) => { requested.push(url); return pages[url] ?? { status: 404, headers: {}, body: '' }; },
    repo: REPO,
    wordfence: null,
    kev: { byCve: new Map([['CVE-2021-41773', {}]]) },
    epss: new Map(),
    lookupNvd: async (component) => ({
      leads: component.name === 'Apache HTTP Server'
        ? [{ id: 'CVE-2021-41773', cves: ['CVE-2021-41773'], title: 'Path traversal', severity: 'high', source: 'NVD' }]
        : [],
      note: null,
    }),
  });
  assert.ok(requested.every((url) => new URL(url).host === 'site.test'), 'only the target host is requested');
  assert.equal(result.leads[0].id, 'CVE-2021-41773');
  assert.equal(result.leads[0].kev, true);
  assert.ok(result.leads.every((lead) => lead.status === 'SUSPECTED' && lead.proven === false));
  assert.ok(result.leads.some((lead) => lead.component === 'jquery'));
  assert.equal(result.components.find((item) => item.name === 'contact-form-7').version, '5.8.1');
  assert.ok(result.notes.some((note) => /Wordfence feed missing/.test(note)));
  assert.ok(result.components.every((item) => !('cpes' in item)));
});

test('stackIntel answers with a note when the target is down', async () => {
  const result = await stackIntel('https://down.test/', { get: async () => ({ status: 0, headers: {}, body: '' }) });
  assert.deepEqual(result.leads, []);
  assert.match(result.notes[0], /did not answer/);
});
