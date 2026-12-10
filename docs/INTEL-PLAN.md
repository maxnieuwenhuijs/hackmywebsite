# Threat intelligence: KEV + EPSS, the public breach feed, and the data-leak check

Status: **A and B implemented on 2026-12-10; C is planned, not built.** All sources here are free
unless stated otherwise; none of them needs a secret in the portal or the worker.

Purpose: a customer should see, next to a finding, whether the world is actually exploiting it, and
the site should show what is being exploited and breached right now. That is content and context, not
a new scanner: the scanner stays `nuclei` with its templates (`prompts/pentest.md`).

## 1. A — KEV + EPSS in the findings and the sealed report

**What the customer sees.** A finding that names a CVE gets, in the sealed report and on the run page:
- **Actively exploited (CISA KEV)** with the date the CVE entered the catalog, and "used in
  ransomware campaigns" when the catalog says `Known`;
- **EPSS 99.9% (top 1%)** when FIRST has a score for it.

**Sources.** CISA KEV
(<https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json>, JSON, ~1.9 MB,
about 1,800 entries) and FIRST EPSS
(<https://api.first.org/data/v1/epss?cve=CVE-…>, JSON, batched 100 CVEs per request). Both are free
and need no API key.

**Where it runs.**
- Worker report pipeline: `intel.mjs` (plain Node, no dependencies) fetches and caches the catalog
  and the scores under `data/intel/` (gitignored), TTL 6 hours, 8-second timeout; `report_kit_build.mjs`
  renders the block per finding. The cache means one report build does not hit the network twice, and
  a build after the first one works from disk.
- Portal: `apps/web/src/lib/vuln-intel.ts` with the same sources and an in-process cache; the run page
  renders the badge in the findings list.

**Rules that keep it safe.**
- **Fail-open.** No intelligence is worth a failed report or a 500 on a run page: timeouts, cached
  data, then an empty result. The report build logs and continues.
- **Only CVEs.** A finding without a CVE id gets nothing; there is no fuzzy product matching, so we
  never claim that an unrelated finding is "known exploited".
- **EPSS is a probability, not a severity.** It never re-grades a finding; the scan's severity stays
  the only severity (the report's two gates already enforce that).
- **No new dependencies**, no API keys, no customer data leaves our systems to make the lookup: we
  look up CVE ids, not hosts.
- **No network call when there is nothing to look up.** A run whose findings have no CVE does not
  touch the network at all.

**Ops.** The worker and the portal hosts must be allowed to reach `www.cisa.gov` and `api.first.org`
over HTTPS. The egress design (`docs/EGRESS-PLAN.md`) is per-run for target traffic; this is the
host's own traffic to two public feeds, like the DeepSeek API calls. Log a warning when a fetch fails
so the badge quietly disappearing does not go unnoticed.

## 2. B — the public "recent breaches & exploits" page

**What it shows.** `/intel`, a public page in the site shell:
- **Recent exploits**: the newest CISA KEV entries — date added, CVE id (links to NVD),
  vendor/product, name, and the ransomware mark.
- **Recent breaches**: the newest entries of the HIBP breach list — title, domain, breach date,
  affected accounts, exposed data classes, a link to the HIBP page for that breach.

Both sources are free: the KEV catalog as above, and the HIBP breach list
(`https://haveibeenpwned.com/api/v3/breaches`) which needs no API key. Pages are cached (`revalidate`
one hour plus an in-process cache), and an unavailable source renders a short sentence instead of the
list; the page always answers 200.

**Why it is safe.** It shows public, already-disclosed incidents. No customer data, no queries about
a visitor's address, no email lookups. HIBP requires attribution: the page names Have I Been Pwned as
the source and does not imply endorsement.

**Why it is worth having.** It is real content on the site (search traffic, proof that we follow the
threat picture) and it explains why the report says "known exploited" — the same catalog feeds both.

## 3. C — the customer data-leak check (planned, not built)

Goal: for a paid test, optionally check whether the customer's domain or its addresses appear in
known breaches, and show the result as advisory context in the report ("this domain's addresses
appear in N known breaches, the newest from …").

**Sources.** HIBP domain or breached-account search (paid API key, per-domain pricing, strict rate
limits); DeHashed, Intelligence X or LeakCheck as commercial alternatives; stealer-log vendors
(Hudson Rock) last. KEV/EPSS do not answer this question; it is a different data set.

**What must be true before it is built.**
1. **Consent and scope.** Looking up an email address is processing personal data of someone who may
   not be the customer. Only addresses the customer proves (the report-key mailbox, a domain
   verification mailbox, an explicit uploaded list) may be queried, and the authorization text must
   say that this lookup happens.
2. **GDPR.** A DPA with the vendor, a legal basis (the test contract plus consent), a retention rule
   (show the result once; do not build a searchable leak database), and a deletion path for the
   result when the account goes. The account export and deletion flows already exist; the leak result
   must join them.
3. **Money.** A paid key with a hard spend cap per run and per month, and a fair-use limit per
   customer. No unbounded queries at checkout.
4. **No false promises.** A hit is a signal, not proof of compromise; a miss is not proof of safety.
   The copy must say both, and the report must keep it advisory, separate from confirmed findings.
5. **Abuse.** Never query third-party addresses. Never store passwords or hashes from a breach; only
   counts, dates and categories.

**Decision gate.** The owner approves the vendor, the price and the DPA first; then a pilot on one
paying customer's domain. Until then nothing of C is advertised, sold or coded.

## 4. Where each piece lives

| Piece | Code | Test |
|---|---|---|
| A, report enrichment | `intel.mjs`, `report_kit_build.mjs`, `report-kit/hackmywebsite-report.css` | `intel-selftest.mjs` |
| A, run page badge | `apps/web/src/lib/vuln-intel.ts`, `(portal)/assessments/[id]/page.tsx` | `apps/web/tests/unit/intel.test.mjs` |
| B, public feed | `apps/web/src/lib/vuln-intel.ts`, `apps/web/src/app/intel/page.tsx`, site header | same unit test |

## 5. Follow-ups

- Add `www.cisa.gov` and `api.first.org` to the documented egress allowlists for the worker and the
  portal host.
- Refresh EPSS and KEV at most every 6 hours (the cache enforces it); prune `data/intel/` on the
  worker with the other run data.
- Revisit C only after the owner's vendor decision; then write its own decision doc.
