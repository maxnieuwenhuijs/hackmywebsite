# hackmywebsite.ai complete instruction set

This document explains how to run, test, deploy and operate the hackmywebsite.ai SaaS.

It covers:

- local customer portal and admin area
- wallet, ownership verification and assessments
- sealed report delivery and decryption
- worker API and Windows worker
- Linux worker feasibility
- egress and `/28` planning
- DigitalOcean deployment
- Stripe, Resend and DeepSeek configuration
- backups, security and launch checks

Status date: 2026-11-11.

## 1. Current status

Working locally:

- branded marketing site
- customer portal
- admin portal
- magic-link foundation and local dev sign-in
- wallet top-ups and ledger
- domain verification with a DNS record, a file on the site, a meta tag, a role-mailbox code or a signed authorization
- three assessment tiers
- budget holds and queue
- 1, 2 or 3 live briefings by budget
- notifications
- swarm thinking with agent colours and warnings
- report key setup and browser encryption
- encrypted report delivery
- 48-hour delivery codes and code reissue
- recovery kit
- HTML, PDF and ZIP report downloads, with a PDF document typeset by the worker
- budget advice near the top of local scan reports
- in-run Overseer gate that re-proves high and critical claims before the report
- mandatory second-opinion verification of report claims before publish
- context from the customer's previous report for a rerun of the same target (opened or uploaded in the browser; nothing kept server-side)
- worker API with token auth
- standalone Windows worker client with a mock scanner
- email outbox with Resend adapter and dev log mode
- production Docker, Compose, Caddy, migration and backup configuration

Not launch-ready yet:

- real DeepSeek Harness scan adapter in the worker
- full Linux worker scan test with Chromium and nuclei
- live egress IPs or `/28`
- live Stripe keys
- verified Resend domain
- production object storage
- full security test pass
- production deployment and monitoring
- final report evidence package from a real scan

Do not sell a live assessment until the launch checklist in section 20 is complete.

## 2. Architecture

```text
Customer browser
      |
      v
Next.js web app on Linux
  - auth
  - wallet
  - domains
  - queue
  - admin
  - encrypted report delivery
      |
      | worker API, outbound HTTPS
      v
Windows worker or Linux worker
  - DSH agents: up to ten specialist lanes plus the Overseer
  - Chrome and nuclei
  - encrypted report upload
      |
      v
Egress gateway
  - WireGuard
  - static IP or /28
  - nftables SNAT
      |
      v
Authorized target website
```

Important boundaries:

- The worker never connects to MySQL.
- The worker never receives customer sessions, Stripe secrets or the report private key.
- The web app stores the final report as ciphertext only. It does store, unsealed, what it shows live during a run: per finding the title, severity, status and endpoint, the briefings and the swarm notes.
- Customers decrypt reports in the browser.
- The admin area cannot read report plaintext.

## 3. Repository layout

| Path | Purpose |
|---|---|
| `apps/web` | Next.js portal, API and admin |
| `apps/web/prisma` | schema and migrations |
| `apps/web/Dockerfile` | production web and migration image |
| `deploy` | production Compose stack, Caddy and backup |
| `worker` | standalone Windows worker client |
| `runner.mjs` | single-agent scan runner |
| `swarm.mjs` | multi-agent scan runner |
| `overseer-selftest.mjs` | deterministic self-test for the Overseer gate |
| `swarm-gate-selftest.mjs` | whole swarm runs on a stand-in for DSH: the schedule of the gate passes |
| `dsh-runtime.mjs` | Windows desktop or Linux DSH launcher |
| `report_ai.mjs` | DeepSeek report copy generator |
| `verify_claims.mjs` | report claim verifier and publish gate |
| `report_kit_build.mjs` | report HTML builder |
| `docs` | architecture, delivery, egress, Linux worker and TODO |
| `infra/egress` | egress gateway runbook |

## 4. Prerequisites

### Local development

- Windows, macOS or Linux
- Node.js 22 or newer for the web app
- npm 10 or newer
- Docker Desktop with Docker Compose
- Git

For a Linux worker test:

- Node.js 24.9 or newer
- DSH CLI
- Chromium or Chrome
- Playwright
- nuclei

### Production

- Ubuntu 24.04 Linux droplet, 2 vCPU / 4 GB RAM minimum
- Docker Engine and Docker Compose plugin
- domain name with DNS access
- Stripe account
- Resend account
- DigitalOcean Spaces or another S3-compatible bucket
- Windows VM or Linux worker VM
- static egress IP or routed `/28`

## 5. Local setup from zero

### 5.1 Go to the app

```powershell
cd apps/web
```

### 5.2 Create the environment file

```powershell
Copy-Item .env.example .env.local
```

Edit `.env.local`. For local demo use:

```env
NEXT_PUBLIC_APP_URL=http://localhost:3123
AUTH_SECRET=replace-with-a-long-random-string
AUTH_URL=http://localhost:3123
DATABASE_URL="mysql://hmw:hmwpass@127.0.0.1:3308/hmw"
DATABASE_POOL_SIZE=5
ADMIN_EMAILS="admin@hackmywebsite.test"

ALLOW_DEV_LOGIN=1
ALLOW_DEV_ADMIN=1
ALLOW_DEV_PAYMENTS=1
ALLOW_DEV_EMAIL=1
ALLOW_DEV_VERIFICATION=1
DEMO_MODE=1
DEV_DELIVERY_CODE="K7QM-3XPD-9RTA"

RESEND_API_KEY=
EMAIL_FROM="hackmywebsite.ai <no-reply@hackmywebsite.test>"
CRON_SECRET=local-cron-secret

STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=

DELIVERY_CODE_PEPPER=local-delivery-pepper
WORKER_TOKEN_PEPPER=local-worker-pepper
WORKER_TOKEN=local-worker-token-2026
REPORT_STORAGE_DIR=
```

Never commit `.env.local`.

### 5.3 Start MariaDB

```powershell
docker compose up -d db
docker compose ps
```

The database listens on `127.0.0.1:3308`.

### 5.4 Install dependencies

```powershell
npm install
```

If the local sandbox blocks lifecycle scripts:

```powershell
npm install --ignore-scripts
npx prisma generate
```

### 5.5 Apply migrations

```powershell
npx prisma migrate deploy
npx prisma generate
```

### 5.6 Seed local data

```powershell
npm run db:seed
```

This creates:

- `admin@hackmywebsite.test`
- `demo@hackmywebsite.test`
- a verified demo domain
- a demo egress pool
- the `local-worker` worker token record

### 5.7 Start the portal

```powershell
npm run dev -- -p 3123
```

Open:

```text
http://localhost:3123
```

For a production-style local run:

```powershell
npm run build
npm start -- -p 3123
```

The local preview currently runs at `http://localhost:3123`.

## 6. Local sign-in

Open `/login`.

Local mode accepts an email and signs in without sending mail. It is active when `ALLOW_DEV_LOGIN=1` on a local deployment and `RESEND_API_KEY` is empty. With a key the form mails a magic link, also locally.

Use:

```text
admin@hackmywebsite.test
```

The account becomes an admin because it is in `ADMIN_EMAILS`.

Use the demo customer:

```text
demo@hackmywebsite.test
```

`ALLOW_DEV_LOGIN` must be `1`. Never enable it in production. On a deployment that is not local the app ignores it, and every other development switch, whatever the environment says.

Production uses Auth.js magic links with Resend. The link is valid for 30 minutes, works once and opens `/login/confirm`. The session starts when the button on that page is pressed. The same mail carries a six-digit code to type on `/login` instead. A customer is signed out after 60 minutes without activity and after 24 hours at the latest, staff after 30 minutes and 12 hours. Signing out ends every session of the account.

## 7. Customer flow

### 7.1 Create a report key

Go to:

```text
/dashboard -> Report key
```

or open:

```text
/report-key
```

1. Choose a passphrase of at least 12 characters.
2. Confirm it.
3. Click **Create report key**.

The browser generates an RSA key pair.

The private key is encrypted with the passphrase and stored encrypted on the server.

The passphrase is never sent to the server.

There is no passphrase reset. Losing the passphrase makes old reports unrecoverable.

Download the recovery kit from the same page. It contains the encrypted private key and KDF metadata, not the passphrase.

### 7.2 Top up

Open:

```text
/wallet
```

Local demo uses the dev payment provider.

Production uses Stripe Checkout when Stripe keys are configured.

1. Minimum top up is `$50`.
2. A credit lot is created.
3. Credit expires after 42 days.
4. A run holds its budget cap.
5. Unused hold is released when the run ends.

The customer never sees internal cost or markup.

### 7.3 Verify a domain

Open:

```text
/domains
```

Add the exact hostname or URL.

One proof is enough:

**DNS**

Add a TXT record at:

```text
_hackmywebsite.<host>
```

Use the generated token as the value.

**Role mailbox**

Request a code to a role mailbox at exactly that host: `admin`, `administrator`, `hostmaster`, `postmaster`, `webmaster`, `security` or `abuse`. No other address is accepted.

The code is queued through the email outbox and expires after 15 minutes. It is never shown on screen.

**HTTP**

Serve the exact token at:

```text
https://<host>/.well-known/hackmywebsite-verification.txt
```

Or add the strict meta tag:

```html
<meta name="hackmywebsite-verification" content="TOKEN">
```

**Signed authorization**

Upload a signed document (PDF, PNG or JPG, at most 10 MB) with the name, title, organisation, business email and phone of the signer. Staff confirm the signer and approve or reject the request on `/admin/verifications`.

Verification is valid for 90 days. Ownership is checked again when a worker starts the run.

Only the exact host and `www.` are covered. Other subdomains are separate.

Local demo also has a dev verification button.

### 7.4 Choose an assessment

Open:

```text
/assessments/new
```

Three tiers:

| Tier | Minimum | Briefings | Consent |
|---|---:|---:|---|
| Recon | $50 | 1 | standard authorization |
| Pentest | $200 | 2 | standard authorization |
| Deep | $500 | 3 | explicit aggressive consent |

1. Choose a verified domain.
2. Choose the tier.
3. Set the budget cap.
4. Confirm authorization.
5. Queue the assessment.

The balance is checked server-side.

### 7.5 Briefing cadence

The budget decides the number of live briefings:

| Budget | Briefings | Thresholds |
|---|---:|---|
| $50 to $199.99 | 1 | 50% |
| $200 to $499.99 | 2 | 33%, 66% |
| $500 and above | 3 | 25%, 50%, 75% |

The final report is always included.

Briefings contain findings, coverage and agent stats. They do not contain raw evidence.

### 7.6 Swarm thinking

The assessment page has a Swarm thinking panel.

- collapsed by default
- latest note visible as a preview
- white theme
- per-agent colours
- important notes carry a neutral `warning` chip with a small red dot
- a finding shows its severity as a chip with a small coloured dot, red for high and critical
- live updates while the run is open: the page polls every few seconds

The concurrent roster is budget-aware and can hold up to ten specialist lanes. The lanes and their relative budget weight:

| Lane | Weight | Focus |
|---|---:|---|
| mapper | 14 | attack surface, routes and endpoint inventory |
| frontend | 10 | browser, JS chunks, source maps, RSC, tokens, client-side authz |
| api | 12 | API versions and contracts, mass assignment, content-type, webhooks |
| cloud | 9 | subdomains, buckets, CI/config, headers/CSP/CORS, DNS and mail |
| authz | 22 | access control, IDOR and cross-account reads |
| session | 12 | JWT, cookies, OAuth/OIDC/SAML, MFA and account recovery |
| injector | 16 | SQLi, XSS, traversal, SSRF, template and prototype injection |
| logic | 10 | pricing, credits, wallets, tenant boundaries, state machines, races |
| exploiter | 20 | impact proof with controlled writes (aggressive runs only) |
| chain | 8 | end-to-end attack chains (aggressive runs only) |

`selectRoster()` in `swarm.mjs` picks the roster from mode, aggression and budget:

| Budget | Mode | Roster |
|---|---|---|
| below $8 | any | core: mapper, authz, injector (3 lanes) |
| $8 and above | recon | mapper, frontend, api, cloud, authz, injector (6 lanes) |
| $8 and above | swarm, non-aggressive | standard: mapper, frontend, api, cloud, authz, session, injector, logic (8 lanes) |
| $8 to $17.99 | aggressive swarm | standard (8 lanes) |
| $18 and above | aggressive swarm | full: standard plus exploiter and chain (10 lanes) |

`startSwarm` always adds the Overseer on top of the selected roster, so the gate runs on every tier. The selected tier is stored in `scan.json` as `rosterTier` (`core`, `recon`, `standard` or `full`), with the active lanes in `roster`/`exploreRoster` and the budget shares in `rosterWeights`.

Budget shares are dynamic:

- exploration gets 85% of the budget, split over the active lanes by weight: `share = weight / sum(active weights) * 0.85`
- first attempt slice: `max($0.15, budget * share)`
- retry slice: `max($0.12, 0.65 * budget * share)`
- the Overseer keeps the other 15% for its gate passes, so more lanes mean smaller slices, not more total exploration spend

Capacity also scales with the budget: up to 10 agents run concurrently and a run can use up to 256 agent attempts (`capacityFor()`). Concurrency is `min(10, max(4, ceil(budget / 3)))`; the agent cap is `min(256, max(16, ceil(budget * 3)))`: three attempts per dollar, so the exploration budget and not the cap decides when a run stops. For example $20 gives 7 concurrent agents and 60 attempts; $500 gives 10 and 256. A run has at most 32 rounds; that is a safety valve too.

**More agents, same budget.** Adding lanes widens coverage but does not buy extra money: the 85% exploration budget is shared by weight, so on a full ten-lane run the authz lane gets about 14.1% of the budget, mapper 8.9% and chain 5.1%, while the same $20 with the core three-lane roster gives authz about 36%. Small budgets use fewer lanes on purpose; a bigger budget buys both more lanes and more depth.

Every lane has its own colour in the portal; the report dossier and its legend use the same lane labels and colours, including the red Overseer. See `docs/OVERSEER.md` and `docs/SWARM-DOSSIER.md`.

### 7.7 Final report

When the mock worker (or a real worker) completes:

1. A sealed HTML report is encrypted.
2. A 48-hour delivery code is created.
3. A delivery email is queued.
4. The run page shows **Open sealed report**.
5. `/delivery/<token>` asks for the delivery code and the report passphrase. A visitor who is not signed in as the owner of the run also loads the recovery kit file, because the locked report key is only given to the owner.
6. Decryption happens in the browser.
7. The report preview is sandboxed.
8. The customer can download the HTML, the PDF document of the report, or a ZIP with both. The ZIP unpacks to three folders and a page that explains them in every language of the site (`apps/web/src/lib/report-zip.ts`): `1 - View in your browser (best experience, interactive)` with the HTML, `2 - Report (PDF)` with the document, `_data (this is your data, keep it safe)` with `manifest.json`, and `START HERE - what is in this folder.html`. A report without a PDF document inside (the mock worker's test report, a report made before the typesetter existed, or a report in Chinese) offers Print / PDF instead.

The report is only built after the in-run Overseer pass and the second-opinion verification in sections 7.12 and 7.13.

The server only stores ciphertext.

Local dev code is set by `DEV_DELIVERY_CODE`.

Production code is random and emailed.

### 7.8 Reissue a delivery code

On a completed run:

1. Click **Email me a new code**.
2. Old codes are locked.
3. A new code and token are created.
4. An audit row is written.
5. The new code and link are mailed to the account address. The notification points at the run page and never holds the link or the code.

A report takes at most 6 new codes per hour.

### 7.9 Budget advice and rerun context

A completed scan can get a short advice block near the top of the report.

- The block is written by `advisor.mjs`.
- It explains what extra budget would buy.
- It is honest that more budget gives more coverage, not a guarantee of new findings.
- It lists 2 to 4 concrete extra steps with an estimated extra budget.
- The local report pipeline runs it automatically after the report copy is generated.

Manual run:

```powershell
node advisor.mjs scans/<scan-id> --lang nl
node report_kit_build.mjs scans/<scan-id> --lang nl
node report-kit/bundle.mjs scans/<scan-id>/rapport.nl.src.html scans/<scan-id>/rapport.nl.html
```

A rerun gets context only from the customer's previous report, in the SaaS portal: on the new-test form the customer opens their sealed report (report key + passphrase) or uploads the downloaded report, and the browser takes the findings, the summary, the advice and what the report says was not tested out of it (`report_context.mjs` is the worker side; `src/lib/report-context.ts` the browser side). The context travels with the run and is cleared in the portal when the worker claims it; the worker keeps no context of earlier runs and there is no handoff file. A local run started without that context (the local runner's `reportContext` argument) starts fresh.

### 7.10 Translated reports

A finished scan can be rendered in any supported report language.

URL:

```text
/api/scans/<scan-id>/rapport.html?lang=en
/api/scans/<scan-id>/rapport.pdf?lang=de
```

Supported codes:

```text
nl, en, de, fr, es, pt, it, zh
```

Pipeline:

1. `evidence_build.mjs` builds the evidence index.
2. `verify_claims.mjs` writes the claims-phase verification.
3. `report_ai.mjs --lang <code>` writes `content.<code>.json`.
4. For non-Dutch languages a dedicated translation pass rewrites all human-readable JSON fields and keeps technical evidence untouched.
5. `verify_claims.mjs --copy` audits the content and blocks overclaims.
6. `advisor.mjs --lang <code>` writes `advice.<code>.json`.
7. `report_kit_build.mjs --lang <code>` renders the localized page and advice block.
8. `report-kit/bundle.mjs` writes the self-contained `rapport.<code>.html`.
9. `report-kit/pdf.mjs --embed` sets the report as a PDF document and puts it inside `rapport.<code>.html`. A report it cannot set (Chinese: its fonts have no such characters) stays as it is.
10. The PDF route sets the same document as a file of its own (`report-kit/pdf.mjs <html> <pdf>`). Only for a report the typesetter cannot set does it fall back to a browser print of the HTML.

Manual rebuild:

```powershell
$d = "scans/<scan-id>"
node evidence_build.mjs $d
node verify_claims.mjs $d
node report_ai.mjs $d --lang en
node verify_claims.mjs $d --copy --lang en
node advisor.mjs $d --lang en
node report_kit_build.mjs $d --lang en
node report-kit/bundle.mjs "$d\rapport.en.src.html" "$d\rapport.en.html"
node report-kit/pdf.mjs --embed "$d\rapport.en.html"
```

Verified:

- English report
- German report
- localized advice labels
- technical evidence left unchanged
- language selector in the local portal

When a translation fails, the build logs it. Re-run the command before publishing the report.

### 7.11 Download the complete HTML report

The report is a single self-contained HTML file. It can be downloaded directly.

HTML download URL:

```text
/api/scans/<scan-id>/rapport.html?lang=en&download=1
```

Local portal:

1. Open a completed scan.
2. Choose the report language.
3. Click **HTML** to download the complete file.
4. Click **PDF** to download the PDF document.
5. Click **RAPPORT** to open the report in the browser.

The HTML download includes the styling, report data and advice in one file. It does not need the scan folder to open. The title font is inside the file. The other webfonts may still load from Google when you are online; the content and layout work without that request.

The PDF is a document of its own, not a print of the web page. The typesetter (`report-kit/pdf.mjs`, with its code under `report-kit/pdf/`) reads the finished report and sets the same words on A4 pages: a cover, a contents page, the overview, the risk map, the plan, every finding with its evidence, the background and the advice. It runs without a browser and without the network, uses only the fonts in `report-kit/fonts/pdf/`, and writes no sentence of its own. Its links lead to pages of the document and nowhere else. The document also sits inside the HTML file, as a data block at the very end, so the "Bewaar als PDF" button of the report hands it out.

### 7.12 Second-opinion verification

Every report claim is checked against the scan evidence before the report can be published. The verifier is deterministic, never uses the network and never runs the scan again.

`findings.json` contains only the findings the in-run Overseer approved as `PROVEN` or `PARTIAL`; rejected and unaudited claims never reach this stage (section 7.13). The claims phase re-checks those findings deterministically.

Rules:

- a report is not done without the second opinion
- every confirmed high or critical claim needs independent reproduction: at least two independent evidence items or agents
- an impact claim (data retrieval, PII exposure, a write action) needs a positive result from a controlled test; otherwise the finding is reported as partially confirmed or suspected
- controlled test data only, never real customer records
- a HMW test flag the scan agent writes itself is not proof; only a flag returned by the target in a real tool response counts

Pipeline for one scan and language:

```text
evidence_build.mjs -> verify_claims.mjs -> report_ai.mjs -> verify_claims.mjs --copy -> advisor.mjs -> report_kit_build.mjs -> report-kit/bundle.mjs
```

`verify_claims.mjs` writes `verification.json` and `verification.md` next to `findings.json`:

- claims phase (no `--copy`): per-finding verdict `supported`, `partial` or `unsupported`; `recommendedStatus` `bevestigd`, `deels_bevestigd` or `vermoedelijk`; claim-token reproduction for `NO_*` codes and ratios; independent-agent check; earned vs unearned HMW flags with warnings; issues
- copy phase (`--copy`): audits `content.<lang>.json`, either every file present or only `--lang <code>`; blocks a status above `recommendedStatus`, a non-`bevestigd` item without `status_note`, an unhedged retrieval or impact claim, a missing content file and stale evidence

Usage:

```text
node verify_claims.mjs <scan-dir> [--copy] [--lang <code>] [--force] [--json]
```

`--lang` limits the copy audit to one language; without it every `content.<lang>.json` present is audited. `--json` prints a compact machine-readable summary. Exit codes: `0` pass or advisory, `1` copy phase blocked, `2` usage error or missing `findings.json`/`evidence.json`.

The claims phase is advisory input for the report writer. The copy phase is blocking: exit `1` means the report may not be published. `report_ai.mjs` exits `2` without `verification.json`; `--allow-unverified` bypasses that for a backfill run only, and the writer must follow `recommendedStatus`. `report_kit_build.mjs` refuses unless the copy phase audited the requested `--lang` and passed; it only renders flags the target actually returned. `--force` exists for internal rebuilds only.

A report needs both gates: the in-run Overseer (section 7.13) and this deterministic claims/copy verification.

Full command sequence:

```powershell
$d = "scans/<scan-id>"
node evidence_build.mjs $d
node verify_claims.mjs $d
node report_ai.mjs $d --lang nl
node verify_claims.mjs $d --copy --lang nl
node advisor.mjs $d --lang nl
node report_kit_build.mjs $d --lang nl
node report-kit/bundle.mjs "$d\rapport.nl.src.html" "$d\rapport.nl.html"
```

The local server runs `evidence_build.mjs`, the claims phase, `report_ai.mjs`, `verify_claims.mjs --copy --lang <code>`, `advisor.mjs`, `report_kit_build.mjs` and `report-kit/bundle.mjs` in that order. See `docs/VERIFICATION.md` for the schema, exit codes and troubleshooting.

### 7.13 Overseer and the proof law

The Overseer is the swarm leader and the final gate. Nothing reaches a customer report without its own reproduction of the claim: it reads the raw record, re-proves high and critical claims with its own safe requests and enforces its verdicts before the report pipeline starts.

The Overseer runs on every roster tier, from the three-lane core roster to the full ten-lane roster; the tier is chosen by budget, mode and aggression (section 7.6).

Proof law in every agent brief:

- a finding is real only when the agent holds the raw request and raw response that prove it
- client code, a source map, a board note, another agent's word, a screenshot, a local file, the agent's own report JSON or a self-written `HMW{...}` testflag is not proof
- access is not impact; data reached, money moved, privilege gained or trust broken is the finding
- honesty is not punished: a missing step is reported as `SUSPECTED` with `proofLevel` `indirect` or `none`; a false or exaggerated `CONFIRMED` claim is removed and the agent that wrote it is terminated by the Overseer

Verdicts:

| Verdict | Effect on `findings.json` |
|---|---|
| `PROVEN` | kept; status `CONFIRMED`; `finding.overseer = {verdict, why, reproduced}` |
| `PARTIAL` | kept; status `SUSPECTED`; the missing step is named |
| `REJECTED` | removed and archived in `overseer.json` |
| `DUPLICATE` of another finding | removed and folded into the primary finding |
| no verdict in this pass | the verdict an earlier pass gave stands while the claim and its evidence are unchanged; otherwise the finding waits for the next pass |
| no verdict when the final gate closes | unaudited: removed and archived in `overseer.json`; the run records how many and how severe (`state.overseer.unjudgedRemoved`) |

Budget and schedule:

- the Overseer holds 0.15 of the budget; exploration is hard-capped at 0.85 and split over the active lanes by weight (`weight / sum(active weights) * 0.85`); the Overseer's display weight 15 is not part of that split
- the gate is given the claims that wait for a verdict by severity, the most severe first, so a pass that is cut off has judged the top of the list
- mid-run audit after round 2 (or the first later round with claims) when the swarm goes on, and again after any round that leaves four or more claims waiting; all mid-run audits together may use up to 40% of the reserve
- mandatory final gate before `COMPLETE` when there are findings; skipped when there are none. A final pass that is cut off is followed by up to two fresh passes over what is left, inside the budget. When every claim already has a standing verdict the gate closes without another pass
- a claim is reproduced once: a verdict stands for later passes while the claim and its evidence do not change (the gate ledger, kept in the memory of the swarm process and never read from the scan directory)
- the Overseer is always read-only: safe probe requests only, no state changes, no writes and never real customer records

Penalties and termination:

- a penalty without `terminate: true` warns the agent and records `overseerPenalty` on its `state.agents` entry
- a penalty with `terminate: true` sets the agent `status` to `terminated:overseer` and `survived` to `false`; its role goes into `state.penalizedRoles`, so it is never retried and does not return in a later round
- the penalty, the terminated agent and the rejected finding are archived in `overseer.json` and noted in the dossier
- only `PROVEN` may be confirmed; `PARTIAL` may at most be partially confirmed

Output and state:

- `overseer.json` holds `version`, `scanId`, `runs[]`, cumulative `verdicts`, `penalties`, `terminated` and `lastAt`; rejected and unaudited findings are archived here, never in `findings.json`
- `scan.json.state.overseer`: `runs`, `verdicts {proven, partial, rejected, unaudited, duplicate, carried}`, `penalties`, `terminated`, `lastAt`, `lastPass`, `failed`, `failedReason`, `open` (claims still waiting for a verdict) and, when the final gate closed on claims nobody judged, `unjudgedRemoved {total, highOrCritical}`
- additional `scan.json` state: `penalizedRoles`, `rosterTier`, `exploreRoster`, `rosterWeights`, `activeRoles`, `overseerReserveFraction`; totals also appear in `state.persistence.overseerPasses`, `overseerMidRunPasses`, `overseerFinalPasses`, `overseerVerdicts`, `overseerUnjudgedRemoved`, `overseerTerminated`, `overseerReserveUsd`, `exploreCapUsd`, `rosterTier`, `activeRoles` and `rosterWeights`
- a failed or empty gate report keeps the findings and sets `state.overseer.failed`; the deterministic `verify_claims.mjs` gate is then the only gate
- an all-rejected run leaves `findings.json` empty; `report_ai.mjs` accepts a verified zero-findings scan so a clean report is still possible
- the report "Tweede mening" block shows an `Overseer (eindcontrole)` line (proven, partial, rejected, unaudited, terminated) when `scan.json` has `state.overseer`; a failed gate shows `geen eindcontrole` in red
- Overseer thoughts and the verdict line appear in the swarm dossier panel under the `Overseer` label in red

Self-test:

```powershell
node --check swarm.mjs
node overseer-selftest.mjs
node swarm-gate-selftest.mjs
```

Expected: both end with `0 failed`. The first holds what one gate pass does to `findings.json`; the second runs whole swarm engagements on a stand-in for DSH and holds when the passes run and what is left at the end. Full reference: `docs/OVERSEER.md`.

## 8. Admin area

Open:

```text
/admin
```

The admin account must be in `ADMIN_EMAILS`, or use the local dev admin. The role follows `ADMIN_EMAILS` on every request. The local dev admin exists on a local deployment only.

Pages:

| Page | Purpose |
|---|---|
| `/admin` | overview, revenue, runs, domains, egress |
| `/admin/abuse` | abuse desk: tickets with a deadline, find a run by source address and time, authorization record, stop orders, holds (`/admin/abuse/holds`), exports |
| `/admin/runs` | all runs, with a file per run (`/admin/runs/<id>`) that holds the stop, kill and hold controls |
| `/admin/customers` | customers, balance, hold, activity |
| `/admin/verifications` | verification method, status, expiry and manual approval |
| `/admin/payments` | top-ups and payment state |
| `/admin/origins` | where visitors come from: visits per channel, source, campaign and first page, and the new accounts and customers that followed |
| `/admin/analytics` | what Google sends: visits from Google Ads and Google search per day, campaign and search term, and whether the Google Analytics tag is on |
| `/admin/email` | email outbox, flush and retry |
| `/admin/workers` | worker status, leases, egress and current runs, register a worker and replace its token |
| `/admin/egress` | pool, assignments, traffic, quarantine and release |
| `/admin/audit` | audit log |

### Visitor origin and Google Analytics

The portal counts where visitors come from itself (`src/lib/visit-log.ts`). A person who opens a public page from outside the site adds one to the counter of that day, origin and page. The origin is read from the address (`utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, or the click id Google Ads adds) and otherwise from the page that sent the visitor. Nothing about the visitor is kept: no address, no browser, no cookie. A visitor who comes twice is two visits. The portal, the console and addresses with a secret in them are never counted.

The origin of a new account is taken when its sign-in mail is asked for and written at the first sign-in (`src/lib/signup-origin.ts`). It comes from the `hmw_origin` cookie of a visitor who agreed to the cookies for statistics, or from an advertisement or site that led straight to the sign-in page. Without either the account is in the row "Not known".

In Google Ads, give every campaign this suffix on its final address, so a visit carries its campaign and search term:

```text
utm_source=google&utm_medium=cpc&utm_campaign=<campaign name>&utm_term={keyword}
```

Google Analytics 4 is optional and needs consent. With `GA_MEASUREMENT_ID` set, a visitor of a public page is asked once; only after a yes the Google tag is loaded, and only on public pages (`src/components/consent.tsx`). In the Analytics property, keep "Page changes based on browser history events" switched off under Enhanced measurement: the site sends every page view itself, so a page of the portal is never reported. The cookie statement and the privacy statement describe all of this; change them together with the code.

### Cancel a run

Admin can cancel queued, running or reporting runs from the run file, `/admin/runs/<id>`. A reason is required.

- queued runs cancel immediately
- running runs get a cancellation request
- the remaining hold is released
- actual usage is charged
- user gets a notification
- action is audit logged

The same page has the kill switch (stop one run, or every run that leaves from one egress address, with or without a charge) and holds. A worker that does not obey a stop order within 10 minutes is overruled: the portal ends the run itself.

## 9. Worker API

Docs: `docs/WORKER-API.md`.

Authentication:

```http
Authorization: Bearer <WORKER_TOKEN>
```

The token must match a `Worker.tokenHash` created with `WORKER_TOKEN_PEPPER`. A worker is registered on `/admin/workers`, where its token is shown once. Locally the seed creates `local-worker` with the token in `WORKER_TOKEN`.

Endpoints:

```text
POST /api/worker/claim
POST /api/worker/runs/:id/heartbeat
POST /api/worker/runs/:id/events
POST /api/worker/runs/:id/progress
GET  /api/worker/runs/:id/control
POST /api/worker/runs/:id/upload
POST /api/worker/runs/:id/complete
```

Lifecycle:

1. Claim returns the oldest queued run that may start and a 10-minute lease. A run needs a valid ownership proof, an active report key, its authorization record and no open hold, and the worker needs a source address inside an active egress range.
2. Heartbeat extends the lease and carries a stop order when there is one.
3. Events send the swarm notes. Progress sends the internal cost, the findings so far and the coverage: the portal derives the spend and the briefings from it.
4. Control tells the worker if cancellation was requested.
5. Upload stores only an encrypted envelope and ciphertext, sealed to the customer's active report key.
6. Complete releases the hold, charges actual usage and creates delivery. The portal computes the charge from the internal cost: a charge sent by the worker is ignored. A run cannot end as `COMPLETE` or `PARTIAL` without an uploaded bundle.

Worker routes reject browser sessions. Missing or wrong tokens return `401`.

### Local worker smoke test

Start the web app with the in-process mock worker off:

```powershell
cd apps/web
$env:DEMO_MODE='0'
npm run dev -- -p 3123
```

Queue a run in the portal.

Then:

```powershell
cd apps/web
$env:WORKER_SMOKE_URL='http://localhost:3123'
npm run worker:smoke
```

The script has no default target: it needs `WORKER_SMOKE_URL`. It claims the run, heartbeats, sends a thought, reports progress, uploads an encrypted test bundle, completes the run and prints what the portal answered. The run is charged $5.00. The delivery link is not printed: the customer gets it by mail and on the run page. Never point the script at production.

## 10. Standalone worker client

Docs: `worker/README.md`.

The current worker client uses a mock scan adapter.

Environment:

```env
HMW_WEB_URL=https://app.hackmywebsite.ai
HMW_WORKER_TOKEN=replace-with-worker-token
HMW_RUNS_DIR=C:\hmw\runs
HMW_POLL_MS=5000
HMW_HEARTBEAT_MS=15000
HMW_MOCK_SCAN_MS=15000
```

Run:

```powershell
node worker/worker.mjs
```

It:

- polls claim
- heartbeats
- sends events
- checks cancel
- builds a report in memory
- encrypts the report with the customer public key
- uploads only ciphertext
- completes the run
- deletes its temporary run directory
- never writes plaintext report to disk

### Windows service with NSSM

```powershell
nssm install HMWWorker "C:\Program Files\nodejs\node.exe" "C:\hmw\worker\worker.mjs"
nssm set HMWWorker AppDirectory C:\hmw\worker
nssm set HMWWorker AppEnvironmentExtra HMW_WEB_URL=https://app.hackmywebsite.ai HMW_WORKER_TOKEN=... HMW_RUNS_DIR=C:\hmw\runs
nssm set HMWWorker AppStdout C:\hmw\logs\worker.out.log
nssm set HMWWorker AppStderr C:\hmw\logs\worker.err.log
nssm set HMWWorker Start SERVICE_AUTO_START
nssm start HMWWorker
```

Current limitation: the real DeepSeek Harness scan adapter is not wired in yet.

## 11. Linux worker

Docs: `docs/LINUX-WORKER.md`.

The DSH CLI is cross-platform.

Tested in a clean Node 24 container:

- `@deepseek-ai/dsh` installed
- version `0.2.2-rc.1`
- Node requirement `>=24.9.0`
- `dsh --profile headless --json` worked
- the agent used tools
- event types match our parser

The shared launcher is `dsh-runtime.mjs`.

On Linux it uses:

```text
dsh --profile headless --json
DEEPSEEK_API_KEY
```

On Windows it uses the desktop host and OrcaRouter.

### Linux requirements

- Ubuntu 24.04
- Node.js 24.9 or newer
- npm
- Chromium or Chrome
- Playwright dependencies
- nuclei and templates
- WireGuard to egress
- 8 vCPU, 16 GB RAM for one active full-tier run (ten specialist lanes plus the Overseer); 4 vCPU / 8 GB only for core/standard tiers with monitoring
- `verify_claims.mjs`, `overseer-selftest.mjs` and the report pipeline scripts in the checkout
- outbound HTTPS only

The ten-lane swarm and the two-gate report pipeline are documented in section 7.6/7.12/7.13 and `docs/HOSTING-PLAN.md` section 17; the worker must run the report pipeline in the same order as `server.mjs` and must not expose `--force`/`--allow-unverified` in production.

### Linux smoke test

```bash
export DEEPSEEK_API_KEY=...
node scripts/linux-dsh-smoke.mjs
node overseer-selftest.mjs   # expect 0 failed
node swarm-gate-selftest.mjs # expect 0 failed
```

Expected output includes:

```json
{
  "provider": "deepseek",
  "final": "The full path of the current workspace is ..."
}
```

Still required before production:

- full ten-lane swarm on Linux (plus the in-run Overseer)
- Chromium and nuclei tests
- controlled lab scan, including a full-tier run and a two-gate blocked/pass fixture
- Linux cost calibration for the roster tiers and the 85%/15% exploration/Overseer split
- worker scan adapter wired to the two-gate report pipeline
- `overseer.json`/`verification.json` persisted only inside the encrypted bundle
- egress routing

## 12. Egress and `/28`

Docs: `docs/EGRESS-PLAN.md` and `infra/egress/README.md`.

### What `/28` means

A `/28` is a CIDR block of **16 public IPv4 addresses**.

Example:

```text
203.0.113.0/28
```

Covers:

```text
203.0.113.0 to 203.0.113.15
```

Usually 14 are usable after network and broadcast.

A `/28` is not 28 servers. It is a routed range.

### MVP options

1. One static IP
   - cheapest
   - fine for the first pilot
   - all scans share one source
2. A few reserved IPs
   - better separation
   - more cost
3. A `/28`
   - 16 addresses
   - better for parallel runs
   - needs a provider that routes the range and accepts the scanning AUP

A normal DigitalOcean droplet does not include a `/28`.

### Egress gateway requirements

- Linux gateway
- static public IP or routed `/28`
- WireGuard peer for each worker
- nftables SNAT
- fail closed if the tunnel is down
- no open proxy listener
- PTR records
- abuse contact
- metrics exporter into `EgressMetric`
- admin quarantine and release
- no fake statistics

The admin egress page shows an unprovisioned state until real data exists.

## 13. Production deployment on DigitalOcean

Docs: `deploy/README.md`.

DigitalOcean Droplets are Linux only. You cannot run the Windows worker on a standard droplet.

Recommended:

- Linux droplet for web, database and Caddy
- separate Windows VM or Linux worker
- Linux egress gateway
- Spaces for ciphertext

### 13.1 Droplet

- Ubuntu 24.04
- 2 vCPU, 4 GB RAM minimum
- 80 GB SSD
- Docker and Compose plugin
- firewall: 22 from your IP, 80 and 443 public

### 13.2 DNS

Create an A record:

```text
app.example.com -> droplet public IPv4
```

### 13.3 Environment

```bash
cd deploy
cp .env.production.example .env.production
```

Edit every value:

- domain
- database passwords
- auth secret
- admin email
- Resend key and the secret of the Resend webhook
- Stripe secret key and the secret of the Stripe webhook
- peppers
- cron secret
- abuse contact

Worker tokens are not set in this file. Register each worker on `/admin/workers`: the page shows its token once.

Production flags:

```env
ALLOW_DEV_LOGIN=0
ALLOW_DEV_ADMIN=0
ALLOW_DEV_PAYMENTS=0
ALLOW_DEV_EMAIL=0
ALLOW_DEV_VERIFICATION=0
DEMO_MODE=0
```

Do not commit `.env.production`.

### 13.4 Start

```bash
chmod +x backup-db.sh
docker compose --env-file .env.production up -d --build
docker compose --env-file .env.production ps
```

The migration job runs before the web container starts.

Caddy gets TLS automatically when DNS points at the droplet.

Check:

```bash
curl -fsS https://app.example.com/api/health
```

### 13.5 First admin

1. Open `https://app.example.com/login`.
2. Use the address in `ADMIN_EMAILS`.
3. Auth.js creates the user on first magic-link sign-in.
4. Set the report key.
5. Top up through Stripe.
6. Add and verify a domain.
7. Queue a test run.

### 13.6 Updates

```bash
git pull
cd deploy
docker compose --env-file .env.production up -d --build
```

## 14. Stripe

Customer portal uses Stripe Checkout and a signed webhook.

Configure:

```env
STRIPE_SECRET_KEY=sk_live_or_test
STRIPE_WEBHOOK_SECRET=whsec_...
```

Both values are needed: Checkout is offered only when both are set. There is no publishable key, because Checkout is hosted by Stripe.

Webhook:

```text
POST /api/webhooks/stripe
```

The events to register are listed in `apps/web/.env.example` and `deploy/README.md`.

Start with test keys.

Test:

- successful top-up
- cancelled checkout
- duplicate webhook
- failed payment
- refund
- chargeback

The webhook credits the wallet once and writes a ledger row.

## 15. Resend and email

Configure:

```env
RESEND_API_KEY=re_...
EMAIL_FROM="hackmywebsite.ai <no-reply@yourdomain>"
CRON_SECRET=replace-with-long-random
```

Verify the sending domain in Resend.

Email types:

- magic-link sign-in through Auth.js, sent by the app's own sender
- verification code to a role mailbox of the domain
- final report delivery code
- notices about a run (queued, started, each briefing, cancelled, failed, verification needed, report key missing), about ownership (approved, rejected, withdrawn, expiring, expired) and about money (top-up, credit expiring or expired, clean-result credit, refund, dispute)

The full list of mail kinds is in `apps/web/README.md`.

The outbox is available at:

```text
/admin/email
```

Flush:

```text
POST /api/internal/email/flush
x-cron-secret: <CRON_SECRET>
```

The app also sends and retries queued mail by itself, on a timer inside the web process.

Bounces and complaints: register a webhook in Resend for `https://<your-domain>/api/webhooks/resend` with the events `email.bounced`, `email.complained` and `email.failed`, and put its signing secret in `RESEND_WEBHOOK_SECRET`. An address that bounced or complained goes on the suppression list on `/admin/email`.

With `ALLOW_DEV_EMAIL=1` on a local deployment and no `RESEND_API_KEY`, messages are marked `sent` with `providerId=dev-log` and no real email leaves the system.

## 16. DeepSeek and report AI

Report copy generation calls the DeepSeek API directly.

Docs: `docs/REPORT-AI.md`.

```env
DEEPSEEK_API_KEY=sk-...
DEEPSEEK_REPORT_MODEL=deepseek-flash
DEEPSEEK_MAX_TOKENS=16000
```

Command:

```powershell
node verify_claims.mjs scans/<scan-id>
node report_ai.mjs scans/<scan-id> --lang nl --budget 0.30 --model deepseek-flash
```

The writer requires a claims-phase `verification.json` and refuses without it. `--allow-unverified` bypasses that check for a backfill run only. The copy phase (`verify_claims.mjs <scan-dir> --copy`) must pass after generation before the report builder publishes.

The report writer records:

- `generatedBy: deepseek-api`
- provider
- model
- usage
- cost
- budget

The scan swarm still uses its configured DSH provider.

## 17. Backups and restore

### Database backup

```bash
cd deploy
./backup-db.sh
```

The script keeps 14 daily dumps.

### Restore

```bash
gunzip -c backups/hmw-YYYYMMDDTHHMMSSZ.sql.gz | \
  docker compose --env-file .env.production exec -T db \
  mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE"
```

Test the restore on staging.

Encrypted report volume must also be backed up, or moved to object storage. The same holds for the volume with uploaded signed authorizations (`authorization-data`). Neither is in the database dump: see `deploy/README.md`.

## 18. Security operations

Required:

- TLS only
- all dev flags off
- separate production secrets
- admin allowlist
- worker token rotation
- least-privilege database user
- no plaintext report storage
- no report content in email
- no secrets in logs
- rate limits enabled
- audit log review
- worker and egress separation

Current limitations:

- rate limiter is in memory
- move to Redis before multiple web instances
- on the worker API only wrong tokens are rate limited, per address; there is no request limit per worker yet
- bounce suppression is implemented, and it needs `RESEND_WEBHOOK_SECRET` and the Resend webhook to work
- full CSRF, IDOR and XSS test pass is still required. The portal tests in `apps/web/tests` cover access to every admin route, other customers' runs, domains, keys, reports and payments, and a report made of hostile HTML

Report passphrase rules:

- the customer holds it
- support cannot reset it
- losing it means losing old reports
- recovery kit does not contain the passphrase

## 19. Testing commands

From `apps/web`:

```powershell
npm run build
npx tsc --noEmit
npm run test:rate
```

`npm run test:rate` runs the rate-limit unit test only. The portal has a full test suite (unit, API and browser tests) that runs against its own local stack with a separate database and fake Resend, Stripe, DNS and HTTPS servers:

```powershell
npm run test:db
npm run test:stack
npm test
```

Start `npm run test:stack` in its own terminal and leave it running. See `apps/web/tests/README.md`.

Worker API smoke:

```powershell
$env:DEMO_MODE='0'
npm run dev -- -p 3123
```

Then in another terminal:

```powershell
$env:WORKER_SMOKE_URL='http://localhost:3123'
npm run worker:smoke
```

Cross-platform DSH smoke:

```bash
node scripts/linux-dsh-smoke.mjs
```

Report AI smoke:

```powershell
node report_ai.mjs scans/<scan-id> --lang nl --budget 0.30
```

Second-opinion verification smoke:

```powershell
node verify_claims.mjs scans/<scan-id>
node verify_claims.mjs scans/<scan-id> --copy
```

Expected: `verification.json` and `verification.md` next to `findings.json`. The claims phase exits `0` (advisory); the copy phase exits `0` when the report may be published and `1` when it blocks; exit `2` on a usage error or missing input. Use `--copy --lang <code>` to audit a single language and `--json` to print a machine-readable summary.

Overseer gate smoke:

```powershell
node --check swarm.mjs
node overseer-selftest.mjs
node swarm-gate-selftest.mjs
```

Expected: both end with `0 failed`.

Production container:

```bash
docker build -f apps/web/Dockerfile --target runner -t hmw-web:test apps/web
```

## 20. Launch checklist

### Product

- [ ] customer sign-in works with production Resend
- [ ] top-up works with Stripe test mode
- [ ] top-up works with Stripe live mode
- [ ] all five verification methods work (DNS record, file on the site, meta tag, role mailbox, signed authorization)
- [ ] manual admin verification works
- [ ] three tiers queue correctly
- [ ] briefings match budget
- [ ] start and completion notifications work
- [ ] final report decrypts in browser
- [ ] every published report passes the second-opinion verification (claims and copy phase)
- [ ] every swarm report shows the Overseer verdict counts and every finding passed the in-run gate
- [ ] HTML, PDF and ZIP downloads work, and a report without a PDF document prints
- [ ] reissue code locks the old code
- [ ] recovery kit downloads
- [ ] admin cancel releases the hold

### Worker

- [ ] real scan adapter wired
- [ ] Windows or Linux worker tested
- [ ] heartbeat and lease recovery tested
- [ ] kill a worker mid-run and verify recovery
- [ ] egress IP is correct
- [ ] encrypted upload has no plaintext
- [ ] real findings reach the report
- [ ] worker logs do not contain secrets

### Egress

- [ ] provider AUP signed
- [ ] static IP or `/28` routed
- [ ] WireGuard works
- [ ] nftables SNAT works
- [ ] no open proxy
- [ ] PTR records set
- [ ] metrics reach admin
- [ ] quarantine works

### Production

- [ ] DNS and TLS
- [ ] database backups
- [ ] restore drill
- [ ] object storage
- [ ] monitoring
- [ ] error tracking
- [ ] legal pages
- [ ] support address
- [ ] abuse address
- [ ] incident contact

## 21. Troubleshooting

| Problem | Check |
|---|---|
| Login loops or 500 | `AUTH_URL`, `AUTH_SECRET`, database connection |
| Prisma cannot spawn engine | local file sandbox; run with full access or use production Linux |
| Database access denied | use the compose MariaDB credentials, not MySQL root |
| No admin account | add email to `ADMIN_EMAILS` and sign in |
| Domain verification fails | exact host, TXT name, code expiry, public target |
| Report key missing | open `/report-key` |
| Report shows `[object Object]` | report was built before the evidence serializer fix; rebuild it, the builder now refuses to publish that output |
| Report shows raw `<span class="term">` markup | report was built before the glossary fix; rebuild it, the builder now refuses malformed glossary output |
| Report refuses to build: verification missing or blocked | run `node verify_claims.mjs scans/<scan-id>`, then `node verify_claims.mjs scans/<scan-id> --copy` after regenerating content; read `verification.md`; `--force` is for internal rebuilds only |
| HMW testflags are missing from the report | the verifier marked them unearned; only flags actually returned by the target are rendered |
| Overseer removed a finding | read `overseer.json`; `REJECTED` and unaudited findings are archived there and intentionally absent from `findings.json` |
| Report shows no Overseer line | `scan.json` has no `state.overseer` (single-agent scan or a scan from before the Overseer), or the build used `--force` without `verification.json` |
| Run uses fewer lanes than expected | by design: the roster is budget-aware. Below $8 is the three-lane core roster; the full ten lanes need an aggressive swarm run from $18 (section 7.6) |
| Report will not decrypt | wrong passphrase or wrong code. A visitor who is not signed in as the owner of the run also needs the recovery kit file. A report sealed to an earlier key opens with the passphrase of that key |
| Delivery link expired | reissue from the run page |
| Email pending | `/admin/email`, provider key, `CRON_SECRET` |
| Worker gets 401 | token and `WORKER_TOKEN_PEPPER` mismatch. `503` means the pepper is not set, `429` too many wrong tokens from that address |
| Worker never claims | `DEMO_MODE=0`, queued run exists. The claim answer names the reason when the worker is the cause: `egress_not_configured` (no source address inside a range on `/admin/egress`), `egress_quarantined` or `worker_busy`. A run is also skipped while it has no report key, no valid ownership proof or an open hold |
| Caddy no certificate | DNS points to droplet, ports 80 and 443 open |
| Docker web unhealthy | database URL reachable from container, migration completed |
| Egress page empty | no real pool or metrics provisioned |

## 22. Key documents

- `docs/SAAS-PORTAL.md`
- `docs/WORKER-API.md`
- `docs/REPORT-DELIVERY.md`
- `docs/REPORT-AI.md`
- `docs/OVERSEER.md`
- `docs/VERIFICATION.md`
- `docs/EGRESS-PLAN.md`
- `docs/LINUX-WORKER.md`
- `docs/WINDOWS-VM.md`
- `docs/TODO.md`
- `deploy/README.md`
- `worker/README.md`
- `infra/egress/README.md`

## 23. Do not do

- do not commit `.env.local` or `.env.production`
- do not enable dev login flags in production
- do not store report plaintext in the web database
- do not send report content by email
- do not use the Windows worker as a database client
- do not expose the worker or egress gateway with inbound ports
- do not run an open proxy
- do not promise stealth; targets can see request logs
- do not let an agent-written HMW flag, client code, a board note or another agent's word pass as proof
- do not bypass the Overseer gate for a customer report; `--force` on report builds is for internal rebuilds only
- do not publish a report without a passing second-opinion verification
- do not use `--force` on verification or report builds for a customer report
- do not sell a live assessment before the launch checklist is complete
