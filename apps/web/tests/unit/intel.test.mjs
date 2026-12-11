// Threat intel for the intel feed and the run page: the pure helpers and the fail-open fetchers.
// Offline: every fetch below is a fake, and the app's own fetchers are never called by the tests
// that are not about them.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";

// The app's TypeScript files import each other without an extension. Node needs one.
register(
  `data:text/javascript,${encodeURIComponent(
    `export async function resolve(specifier, context, next) {
       try { return await next(specifier, context); }
       catch (error) {
         if (specifier.startsWith(".") && !/\\.[a-z]+$/i.test(specifier)) return next(specifier + ".ts", context);
         throw error;
       }
     }`,
  )}`,
  import.meta.url,
);

const {
  dataClassKey,
  extractCves,
  stripHtml,
  recentBreaches,
  mergeEnrichment,
  formatPercent,
  enrichRunFindings,
  getKevCatalog,
  getEpss,
  getRecentBreaches,
  resetIntelCache,
} = await import("../../src/lib/vuln-intel.ts");

const answer = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });

const KEV_ENTRY = {
  cveID: "CVE-2021-44228",
  vulnerabilityName: "Apache Log4j2 Remote Code Execution Vulnerability",
  vendorProject: "Apache",
  product: "Log4j2",
  dateAdded: "2021-12-10",
  knownRansomwareCampaignUse: "Known",
};

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

test("extractCves returns unique uppercase ids, in the order they appear", () => {
  const cves = extractCves([
    "see https://example.test/CVE-2021-44228 and cve-2021-44228",
    undefined,
    null,
    "also CVE-2024-3400",
    "nothing here",
  ]);
  assert.deepEqual(cves, ["CVE-2021-44228", "CVE-2024-3400"]);
  assert.deepEqual(extractCves([]), []);
  assert.deepEqual(extractCves(["CVE without digits", "CVE-2024-12"]), []);
  // A CVE-shaped token inside a longer word is not a CVE.
  assert.deepEqual(extractCves(["XCVE-2021-44228"]), []);
});

test("stripHtml drops tags, decodes entities and collapses whitespace", () => {
  const html = '<p>Adobe &amp; <strong>Sony</strong></p>\n\n<p>&lt;script&gt; &quot;x&quot; &#39;y&#39; &nbsp; z</p>';
  assert.equal(stripHtml(html), 'Adobe & Sony <script> "x" \'y\' z');
  assert.equal(stripHtml(""), "");
  assert.equal(stripHtml("<b>  a\n\t b  </b>"), "a b");
});

const HIBP_LIST = [
  {
    Name: "OldSite",
    Title: "OldSite",
    Domain: "oldsite.test",
    BreachDate: "2010-01-01",
    AddedDate: "2024-01-01T00:00:00Z",
    PwnCount: 10,
    DataClasses: ["Email addresses"],
    IsRetired: false,
  },
  {
    Name: "RetiredSite",
    Title: "RetiredSite",
    Domain: "retired.test",
    BreachDate: "2011-01-01",
    AddedDate: "2025-06-01T00:00:00Z",
    PwnCount: 5,
    DataClasses: ["Passwords"],
    IsRetired: true,
  },
  {
    Name: "NewestSite",
    Title: "NewestSite",
    Domain: "newest.test",
    BreachDate: "2013-10-04",
    AddedDate: "2025-03-01T10:00:00Z",
    PwnCount: 20,
    DataClasses: ["Passwords", "Email addresses"],
    IsRetired: false,
  },
  {
    Name: "MiddleSite",
    Title: "MiddleSite",
    Domain: "middle.test",
    BreachDate: "2012-05-05",
    AddedDate: "2024-09-01T00:00:00Z",
    PwnCount: 30,
    DataClasses: [],
    IsRetired: false,
  },
];

test("recentBreaches skips retired entries, sorts newest first and keeps the shown fields", () => {
  const recent = recentBreaches(HIBP_LIST, 2);
  assert.deepEqual(recent.map((breach) => breach.Name), ["NewestSite", "MiddleSite"]);
  assert.deepEqual(Object.keys(recent[0]).sort(), [
    "AddedDate",
    "BreachDate",
    "DataClasses",
    "Domain",
    "Name",
    "PwnCount",
    "Title",
  ]);
  assert.deepEqual(recent[0].DataClasses, ["Passwords", "Email addresses"]);
  assert.equal(recent[0].PwnCount, 20);
  assert.deepEqual(recentBreaches(HIBP_LIST, 0), []);
  assert.equal(recentBreaches(HIBP_LIST, 99).length, 3);
});

test("mergeEnrichment attaches the KEV entry and EPSS score of the first CVE that has one", () => {
  const kevMap = new Map([[KEV_ENTRY.cveID, KEV_ENTRY]]);
  const epssMap = new Map([[KEV_ENTRY.cveID, { score: 0.999, percentile: 0.9994 }]]);
  const findings = [
    { title: "Log4Shell in a request header", endpoint: "/api/search?q=CVE-2021-44228" },
    { title: "Missing security header", endpoint: "/login" },
    { title: "CVE-2024-3400 first, CVE-2021-44228 second" },
  ];
  const merged = mergeEnrichment(findings, kevMap, epssMap);

  assert.deepEqual(merged[0].cves, ["CVE-2021-44228"]);
  assert.equal(merged[0].title, "Log4Shell in a request header");
  assert.deepEqual(merged[0].kev, {
    name: "Apache Log4j2 Remote Code Execution Vulnerability",
    vendor: "Apache",
    product: "Log4j2",
    dateAdded: "2021-12-10",
    ransomware: true,
  });
  assert.deepEqual(merged[0].epss, { score: 0.999, percentile: 0.9994 });

  // A finding without a CVEs gets no badge at all.
  assert.deepEqual(merged[1].cves, []);
  assert.equal(merged[1].kev, null);
  assert.equal(merged[1].epss, null);

  // The first CVE has no data, so the second one supplies it.
  assert.deepEqual(merged[2].cves, ["CVE-2024-3400", "CVE-2021-44228"]);
  assert.equal(merged[2].kev?.name, "Apache Log4j2 Remote Code Execution Vulnerability");
});

test("formatPercent gives a locale-aware percentage", () => {
  assert.equal(formatPercent(0.999), "99.9%");
  assert.equal(formatPercent(0.5), "50%");
  assert.equal(formatPercent(1), "100%");
  assert.equal(formatPercent(1.7), "100%");
  assert.equal(formatPercent(Number.NaN), "0%");
  assert.equal(formatPercent(0.999, "nl-NL"), "99,9%");
});

// ---------------------------------------------------------------------------------------------
// enrichRunFindings: the run page never pays for a feed it does not need
// ---------------------------------------------------------------------------------------------

const countingSources = () => {
  const calls = { kev: 0, epss: 0, epssCves: [] };
  return {
    calls,
    sources: {
      kev: async () => {
        calls.kev += 1;
        return { byCve: new Map([[KEV_ENTRY.cveID, KEV_ENTRY]]), fetchedAt: 1, unavailable: false };
      },
      epss: async (cves) => {
        calls.epss += 1;
        calls.epssCves = cves;
        return new Map([[KEV_ENTRY.cveID, { score: 0.999, percentile: 0.9994 }]]);
      },
    },
  };
};

test("a run without a CVE makes no kev or epss request", async () => {
  const { calls, sources } = countingSources();
  const findings = [
    { title: "Missing security header", endpoint: "/login" },
    { title: "Directory listing", endpoint: "/files/" },
  ];
  const enriched = await enrichRunFindings(findings, sources);
  assert.equal(calls.kev, 0, "no KEV request for a run without CVEs");
  assert.equal(calls.epss, 0, "no EPSS request for a run without CVEs");
  assert.deepEqual(enriched.map((finding) => finding.cves), [[], []]);
  assert.deepEqual(enriched.map((finding) => finding.kev), [null, null]);
  assert.equal(enriched[0].title, "Missing security header");
});

test("a run with a CVE asks both sources once and gets its badges", async () => {
  const { calls, sources } = countingSources();
  const enriched = await enrichRunFindings([{ title: "Log4Shell", endpoint: "CVE-2021-44228" }], sources);
  assert.equal(calls.kev, 1);
  assert.equal(calls.epss, 1);
  assert.deepEqual(calls.epssCves, ["CVE-2021-44228"]);
  assert.equal(enriched[0].kev?.ransomware, true);
  assert.equal(enriched[0].epss?.score, 0.999);
});

test("enrichRunFindings keeps the plain list when a source throws", async () => {
  const enriched = await enrichRunFindings([{ title: "Log4Shell", endpoint: "CVE-2021-44228" }], {
    kev: async () => {
      throw new Error("kev down");
    },
    epss: async () => {
      throw new Error("epss down");
    },
  });
  assert.deepEqual(enriched[0].cves, ["CVE-2021-44228"]);
  assert.equal(enriched[0].kev, null);
  assert.equal(enriched[0].epss, null);
});

// ---------------------------------------------------------------------------------------------
// The cached fetchers: fail-open, and one request per source while the cache is warm
// ---------------------------------------------------------------------------------------------

test("getKevCatalog caches a good fetch and maps the catalog by CVE id", async () => {
  resetIntelCache();
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return answer({ vulnerabilities: [KEV_ENTRY, { vulnerabilityName: "entry without a CVE" }] });
  };
  const catalog = await getKevCatalog(fetcher);
  assert.equal(catalog.unavailable, false);
  assert.equal(catalog.byCve.size, 1);
  assert.equal(catalog.byCve.get("CVE-2021-44228").vulnerabilityName, "Apache Log4j2 Remote Code Execution Vulnerability");
  const again = await getKevCatalog(fetcher);
  assert.equal(calls, 1, "the second call comes from the six-hour cache");
  assert.equal(again.byCve.size, 1);
});

test("a failed KEV fetch comes back empty and unavailable instead of throwing", async () => {
  resetIntelCache();
  const catalog = await getKevCatalog(async () => answer({}, false, 503));
  assert.equal(catalog.unavailable, true);
  assert.equal(catalog.fetchedAt, null);
  assert.equal(catalog.byCve.size, 0);
});

test("getEpss chunks by a hundred, caches and skips an empty list", async () => {
  resetIntelCache();
  const urls = [];
  const fetcher = async (url) => {
    urls.push(url);
    const asked = url.split("?cve=")[1].split(",");
    return answer({ data: asked.map((cve) => ({ cve, epss: "0.5", percentile: "0.9" })) });
  };
  assert.equal((await getEpss([], fetcher)).size, 0);
  assert.equal(urls.length, 0, "an empty list never reaches the network");

  const cves = Array.from({ length: 150 }, (_, index) => `CVE-2024-${1000 + index}`);
  const scores = await getEpss(cves, fetcher);
  assert.equal(urls.length, 2);
  assert.equal(urls[0].split("?cve=")[1].split(",").length, 100);
  assert.equal(urls[1].split("?cve=")[1].split(",").length, 50);
  assert.equal(scores.size, 150);
  assert.deepEqual(scores.get("CVE-2024-1000"), { score: 0.5, percentile: 0.9 });

  await getEpss(cves, fetcher);
  assert.equal(urls.length, 2, "a warm cache adds no request");
});

test("an EPSS miss is cached too, so an old CVE is asked only once", async () => {
  resetIntelCache();
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return answer({ data: [] });
  };
  assert.equal((await getEpss(["CVE-1999-0001"], fetcher)).size, 0);
  assert.equal((await getEpss(["CVE-1999-0001"], fetcher)).size, 0);
  assert.equal(calls, 1, "a CVE without a score is cached like one with a score");
});

test("a failed EPSS request leaves the map empty instead of throwing", async () => {
  resetIntelCache();
  const scores = await getEpss(["CVE-2024-3400"], async () => answer({}, false, 429));
  assert.equal(scores.size, 0);
});

test("the kinds of leaked data have a text in the visitor's language", () => {
  const texts = JSON.parse(fs.readFileSync(new URL("../../messages/en.json", import.meta.url), "utf8")).intel.dataClasses;
  for (const [key, name] of Object.entries(texts)) assert.equal(dataClassKey(name), `dataClasses.${key}`, "the source's own name leads to its text");
  assert.equal(dataClassKey("Driver's licenses"), "dataClasses.drivers-licenses");
});

test("getRecentBreaches parses the HIBP list and marks a failed source unavailable", async () => {
  resetIntelCache();
  let headers = null;
  const feed = await getRecentBreaches(2, async (_url, init) => {
    headers = init?.headers;
    return answer(HIBP_LIST);
  });
  assert.equal(feed.unavailable, false);
  assert.deepEqual(feed.breaches.map((breach) => breach.Name), ["NewestSite", "MiddleSite"]);
  assert.match(headers["user-agent"], /hackmywebsite\.ai/);

  resetIntelCache();
  const down = await getRecentBreaches(2, async () => answer([], false, 429));
  assert.equal(down.unavailable, true);
  assert.deepEqual(down.breaches, []);
});
