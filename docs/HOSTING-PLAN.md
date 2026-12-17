# hackmywebsite.ai: findings recovery, real cost model, and prepaid hosted launch

Approved 2026-11-04. Canonical plan for the vaultscan / hackmywebsite.ai project.
Supersedes ad-hoc decisions; the original build notes live in `default-workspace/vaultscan-PLAN.md`.

## Live status snapshot (checked 2026-11-04 12:50 CET)

- **agent101.nl run `scan-mw1x6of3-bd2bc4` finished at 12:34:47 CET.** The portal reports `status=COMPLETE`, phase `done`, round **3 of 3**, **411 steps, $8.6443 of $10**, **24 merged findings**.
- Round 3 ran only `exploiter-r3` (15 steps, $0.2307, 5 findings). It read the shared board and salvaged part of the no-report evidence, including the board-confirmed malformed-input 500 (`IMPACT-5`). `mapper-r2` and `injector-r2` still have no parseable final; their provenance, leads and raw RSC-header evidence remain board-only.
- Final findings include the clickjacking correction (`X-02`, `IMPACT-1`), dataset export and cost amplification proofs (`IMPACT-2`, `IMPACT-3`), and the negative write-ACL proof (`IMPACT-4`). `findings.json` still uses mixed keys and lacks canonical request/response fields for some findings; normalize in recovery.
- **The five stale "running" runs were retired at 11:53:54 CET by the owner session** (only agent101 was kept). They are now `INTERRUPTED` / phase `done` with reason `stopped by owner during cleanup; run was orphaned`; no data was deleted.
- The portal is serving on `127.0.0.1:7777`; it has not been restarted. A post-completion snapshot is still needed before the recovery run.
- Changes so far: this plan, `docs/STATUS-2026-11-04.md`, `docs/REPORT-DELIVERY.md`, `docs/NEXTJS-PORTAL.md`, `docs/WINDOWS-VM.md`, `docs/COMPUTE-DECISION.md`, the read-only snapshot, and the Next.js scaffold under `apps/web`. No changes to the scan portal/worker source yet.

## 0. Ground truth verified before planning

| Fact | Evidence |
|---|---|
| Portal = local zero-dependency Node app (`server.mjs`), UI in `public/`, scans in `scans/<id>/` | `server.mjs`, `public/app.js` |
| Swarm writes findings only after each agent's process closes; a killed run leaves `scan.json` status `running` forever | `swarm.mjs` `mergeReport`, `runAgent` |
| Agent101 run is the only genuinely live one; 5 stale `running` rows exist | portal API + file mtimes |
| Findings use mixed schema (`confidence`, `evidence`, `impact`) and have no request/response, so the portal's COPY CURL and evidence panes render empty | `findings.json` of that run, `public/app.js` |
| Board (`board.jsonl`) holds the strongest round-2 evidence and a correction that is not surfaced in the portal | `scans/.../board.jsonl` |
| 21 runs: **$28.46 internal spend, 1,254 steps, 128 findings** => **$0.0227/step, $0.222/finding**; `pricing.json` claims **$0.0113/step** (2x understated) | aggregated from all `scan.json`/`findings.json` |
| Report AI costs **$0.0034 per language** on `deepseek-flash` for the tested report (4,598 in / 4,533 out tokens); PDF is Chrome print of the same HTML | `report_ai.mjs`, `report_kit_build.mjs`, `report_kit/bundle.mjs` |
| Repo root has **778 files / 40 MB**, 458 scratch `.mjs` probes; workspace 113.8 MB; scans 10.3 MB | filesystem count |
| No auth, no accounts, no queue, no payments, no ownership verification; budget $0.05-$50 internal; binds 127.0.0.1 | `server.mjs` |
| DSH scanner runtime is Windows-only (Electron `.exe` + `dsh.cmd` + registry), so production scanning needs Windows | `runner.mjs`, `runtimes/cli/bin/dsh.cmd` |
| Node 24 ships `node:sqlite` (tested here), so the hosted MVP can stay dependency-free | `node:sqlite` smoke test |
| Agent shell access + model API key in env = prompt-injection/exfiltration risk for a public paid service | `runner.mjs` env |

## 1. Goal and success criteria

**Goal:** (A) recover the agent101 findings and make every run crash-safe and debuggable in the portal; (B) clean the project; (C) measure true cost per run; (D) launch a hosted, prepaid, ownership-verified service at 12.5x markup, $50 minimum, with queue/ETA, wallet, clean-result guarantee and expiry; (E) make large budgets drive proportionally larger swarms; (F) deliver every report by email with a 48-hour access code, encrypted end-to-end so staff cannot open stored reports; (G) run the customer product as a Next.js app on Linux with the scanner on a separate worker VM, Windows as fallback until the Linux worker is validated.

Success criteria:
1. Portal shows the agent101 run as **PARTIAL/COMPLETE** with normalized findings, evidence, board posts and per-agent diagnostics; no run can stay `running` after a crash.
2. Killing any agent/run mid-flight never loses already-produced findings or board entries.
3. Root has <= ~30 files; agents write only inside their run workspace; per-run cost is recorded in `cost.json`.
4. A new customer can sign up, verify ownership of a domain, top up $50+, queue a run, see position/ETA, receive findings + report, and get the clean-result credit. An unverified or private-IP target cannot start.
5. Internal costs and token counts are never exposed in the customer UI; only budget, charges and fees are.
6. Large budgets ($250/$1,000/$10,000) scale roster, rounds and workers without breaking the budget guard.
7. Every completed report is emailed as a 48-hour code plus an encrypted bundle; decryption needs the owner's passphrase; no plaintext report survives on our disk, logs, email or backups, and support cannot open it.
8. The customer product is a Next.js app on Linux; the separate worker VM holds no customer database, payment secret, session or report private key, and the web app stores only report ciphertext. The worker may be Windows or a validated Linux worker.
9. Every completed local scan report has a budget advice block near the top, generated by the advice agent, with concrete extra work and an honest statement that more budget does not guarantee findings.
10. A rerun can receive the context of the previous report (findings, summary, advice, limits) when the customer opens their sealed report or uploads it on the new-test form. We keep no context of our own, and the sealed report itself stays unreadable to us.
11. A finished report can be rendered in every supported language without changing the technical evidence.

## 2. Save locations

- This file: `vaultscan/docs/HOSTING-PLAN.md` (canonical).
- Delivery contract: `vaultscan/docs/REPORT-DELIVERY.md`.
- Next.js portal plan: `vaultscan/docs/NEXTJS-PORTAL.md`.
- Windows worker VM plan: `vaultscan/docs/WINDOWS-VM.md`.
- Linux worker plan: `vaultscan/docs/LINUX-WORKER.md`.
- Linux server setup TODO: `vaultscan/docs/LINUX-SERVER-TODO.md`.
- Canonical launch checklist: `vaultscan/docs/TODO.md`.
- Operator instructions: `vaultscan/INSTRUCTIONS.md`.
- Compute decision (no Runpod): `vaultscan/docs/COMPUTE-DECISION.md`.
- Original build notes remain at `default-workspace/vaultscan-PLAN.md`; a pointer is kept in the team log rather than overwriting the old plan.
- Status log: `vaultscan/docs/STATUS-2026-11-04.md`.

## 3. P0 order of operations (live run finished 12:34:47)

1. Save the plan files.
2. Take a post-completion snapshot of the run: copy `scan.json`, `findings.json`, `board.jsonl` and agent event tails into `scans/<id>/snapshot-<timestamp>/` so nothing can be lost.
3. Implement recovery/crash-safety/portal-debug code in place; the running portal keeps its old code until restart.
4. Run recovery/normalizer on fixtures first, then on the snapshot and the final run.
5. Restart the portal on the new code, run `recover --all`, normalize findings, keep the five orphaned runs `INTERRUPTED`/`PARTIAL`, and re-enable normal operation.
6. Clean the workspace, run the cost ledger over all 21 scans, generate `docs/COST-MODEL.md`, then proceed to the hosted MVP.

## 4. Workstream A - Record and communicate findings

### A1. Recover `scan-mw1x6of3-bd2bc4`
- `lib/findings.mjs` normalizer: map `confidence -> status`, `evidence -> evidence`, `impact -> impact`, derive `category`, keep `severity`, assign IDs, add `provenance {agent, round, sources}`. Extract request/response only when evidence holds a real HTTP exchange; otherwise render evidence/impact.
- `tools/recover.mjs <scan-id|--all>`: merge every agent `final` (salvage the last `final` from `events.jsonl`), ingest `board.jsonl` (`finding|lead|endpoint`), turn board findings into findings and leads/endpoints into `diagnostics.json`, apply the round-2 clickjacking correction, mark `PARTIAL`/`INTERRUPTED` with reason/endedAt/coverage/agent outcomes, write atomically, regenerate the report on demand.
- **`completed-no-report` salvage:** an agent that closes without a parseable final must not be treated as "clean". Extract its board posts, last final text if any, and tool results; classify as `salvaged` or `no-report`; never drop board findings. Agent101's `mapper-r2` and `injector-r2` are the first test case, including the RSC-header 500 finding.
- Acceptance: agent101 appears with all merged findings + r2 evidence, status not `running`, report builds, no secrets leaked.

### A2. Crash-safe pipeline (all future runs)
- Atomic temp-file + rename writes for `scan.json`/`findings.json`.
- Persist findings after **every** agent round and phase; keep `findings.partial.json` during a run.
- Heartbeat per agent/run; `reconcileScans()` on portal/worker start: any `running` run without a live child/lease becomes `PARTIAL` (has findings) or `INTERRUPTED`, with recovery metadata.
- On kill/cancel/watchdog: salvage reports, board and partial state first; never erase confirmed findings when a later phase returns empty.
- Move each agent's cwd to `scans/<id>/work/`; copy `probe.mjs`; board at `scans/<id>/work/board.jsonl`; update prompts; verify with a test that the child cannot write outside it.

### A3. Portal "debug" surfaces ("communicate")
- Routes: `GET /api/scans/:id/diagnostics`, `GET /api/scans/:id/board`, `GET /api/scans/:id/findings`.
- UI: per-run debug panel (agent table, board feed, coverage goal, `PARTIAL/INTERRUPTED` banner), "Copy diagnostics", "Download debug.json" (masked), "Open raw events".
- Findings cards render evidence/impact/request/response and provenance; COPY CURL only for real requests.
- Completion/partial notification hook (email + optional webhook), SSE updates for agent/board; keep raw `events.jsonl` replay with size caps.

### A4. Report generation must not block the portal

The first agent101 PDF request froze the local portal on 7777. `server.mjs` builds reports with `spawnSync` inside the HTTP handler, so a slow AI report writer (or a stuck child process tree) blocks the entire Node event loop. Fix:

- Run report generation as an async child process with a hard wall-clock timeout and a process-tree kill.
- Persist a report job state (`queued|running|done|error`, startedAt, finishedAt, language, error) and expose a status endpoint. The HTTP request returns 202 instead of holding the connection.
- Queue one report job at a time per scan; cache each language; never regenerate a fresh HTML/PDF when the cached artifact is newer than the findings.
- Run the AI writer once per language with the existing budget, then build the kit HTML and print the PDF in a separate renderer. Do not hold the portal event loop open.
- The UI polls the report status and enables the RAPPORT/PDF buttons when ready.
- Add a test that starts a report job with a deliberately slow mock child and proves the portal still serves `/api/scans` and SSE during generation.

## 5. Workstream B - Clean-up

- Inventory then quarantine: move root agent scratch into `archive/agent-scratch/2026-11-04/`; keep evidence (`w-clickjack-proof.png`, EVIDENCE docs) in the relevant scan's `evidence/`. Delete duplicates (`chunks*`, `A_chunks*`, repeated HTML dumps) only after reference check.
- New tree: `server.mjs`, `worker.mjs`, `runner.mjs`, `swarm.mjs`, `config.mjs`, `db.mjs`, `lib/`, `prompts/`, `public/`, `report-kit/`, `tools/`, `docs/`, `scans/` (gitignored), `archive/` (gitignored), `README.md`, `.env.example`, `.gitignore`.
- Replace every hardcoded `C:\Users\maxni\...` path with `config.mjs` (env overrides + Windows defaults: `DSH_EXE`, `DSH_CLI`, `CHROME`, optionally `PYTHON/LO` for the legacy DOCX path).
- Keep **one** report pipeline (kit HTML + Chrome PDF); remove the legacy `/report.html` + `report_pdf.py` path after a fallback test.
- `probe.mjs` becomes `tools/probe.mjs`, copied per run; prompts reference `./probe.mjs`; probe UA -> `hackmywebsite.ai/2.0`.
- Add `README`, `docs/ARCHITECTURE.md`; init git and commit the cleaned baseline (no scans, secrets, `.dsh-home`).

## 6. Workstream C - Real cost accounting

Deliverables: `lib/cost.mjs`, `cost.json` per scan, `tools/cost-report.mjs`, `docs/COST-MODEL.md`, admin cost dashboard.

| Item | Value | Notes |
|---|---|---|
| LLM rates (at the time, Flash 1.0) | $0.80/M in, $1.60/M out, $0.15/M cache-read; since 2026-12-16 Flash 1214: $1.60/$3.20/$0.30 per 1M (`docs/COST-MODEL.md`) | `pricing.json` |
| Measured average | $0.0227/step, $0.222/finding | 21 runs, 1,254 steps, $28.46 |
| Variance | ~3x per run ($0.013-$0.134/step) | long transcripts pricier; use per-mode medians |
| Report AI | $0.066/language measured | 8 languages ~ $0.53 if all generated |
| PDF/HTML | ~5 s worker time | no API cost |
| Storage | ~0.5 MB/run | negligible |
| Payment fee | assume 2.5% + $0.30 (verify at launch) | $1.55 on $50, $25.30 on $1,000 |
| Fixed infra | Linux web droplet + MySQL + worker VM + backups + email + domain ~ $80-300/mo | allocate per run at volume |
| Support | 5-10 min/run at $30/h | $2.50-5.00 |
| Reserve | 1% of charge | chargebacks/fraud |

Formulas: `cost = Σ in*0.8 + out*1.6 + cache*0.15 /1e6`; `charge = ceil_cent(cost * 12.5)`; report/render costs included before markup.

Examples (dirty, full spend): $50 charge, ~$10.30 cost, ~$39.70 margin (79%); $250 charge with $150 used, ~$21.70 cost; clean at min ticket with flat $15: ~$4.70 margin.

Recalibrate `pricing.json` presets and UI estimates; add optimization backlog (cheaper mapper model, tool-output caps, fewer continuation phases, translation cache, report reuse).

## 7. Workstream D - Hosted product architecture

**Split architecture:** a self-hosted Next.js 16 customer portal on our own Linux droplet (MySQL, Auth.js, Stripe, queue, SSE, delivery, admin) plus a separate self-hosted worker VM that runs only the scanner. Scan-agent inference stays with OrcaRouter as an API; report copy generation and the budget advisor call the DeepSeek API directly. There is no GPU in our infrastructure. Full plans: `docs/NEXTJS-PORTAL.md`, `docs/WINDOWS-VM.md`, `docs/LINUX-WORKER.md`, `docs/COMPUTE-DECISION.md` and `docs/REPORT-AI.md`.

**Why split:** the current runner was built around the Windows desktop host, but the DSH CLI itself is cross-platform and a Linux headless port is now smoke-tested. The worker VM holds no customer database, payment secret, session or report private key, so a scanner compromise cannot reach customer accounts. Report plaintext exists only transiently on the worker; the web stores ciphertext envelopes only.

**Web stack:** Next.js 16.2.0 App Router, TypeScript, React 19, Tailwind v4, Prisma 7.5.0 + MySQL 8, Auth.js v5 (magic links via Resend), Stripe Checkout + signed webhook. Deploy standalone on a 2 vCPU / 4 GB Ubuntu droplet with PM2 or systemd, Cloudflare WAF/Tunnel. One web instance for SSE initially; add Redis pub/sub before scaling the web tier.

**Worker:** Windows Server 2022/2025 VM, 8 vCPU / 16-24 GB / 200 GB NVMe, EU region, static IP, no inbound ports, Cloudflare Access or Tailscale for RDP. Node 24, pinned DSH, Chrome, nuclei, NSSM service. It claims jobs over outbound HTTPS, posts metadata progress and internal cost, generates and encrypts the report bundle, uploads ciphertext only, then deletes plaintext. It never connects to MySQL.

**Data model:** Prisma/MySQL plus object storage. Tables include users/sessions, domains/verifications, wallets/credit lots/ledger, payments/refunds, runs/agents/events, report bundles, delivery codes, user keys, workers, audit log, abuse flags, settings. Integers in cents. The web stores report ciphertext and metadata, never plaintext findings. See `docs/NEXTJS-PORTAL.md`.

**Run statuses:** `pending_verification -> queued -> running -> reporting -> complete | partial | inconclusive | failed | cancelled`, plus `refunded`.

**Worker API:** claim, heartbeat, batch events, encrypted upload, complete, control. Worker tokens are hashed, scoped to one worker, rotated quarterly, rate-limited and audited; worker routes reject browser sessions.

**Customer UI:** Next.js pages for wallet and expiry, domains and verification, new-run wizard (target, budget $50-$10,000, scope/ETA, mode, language), queue position and ETA, live progress without internal cost or tokens, report delivery by 48-hour code with browser decryption, ledger and invoices. Admin pages show queue, workers, verification, refunds, cost-vs-charge and abuse, never report content.

## 8. Workstream E - Ownership verification

Methods, any one sufficient:
1. DNS TXT `_hackmywebsite.<domain>` = `hmw-verify=<token>`.
2. HTTP file `https://<domain>/.well-known/hackmywebsite-verification.txt` or meta tag.
3. Email at the domain (`security@`, `admin@`, `hostmaster@`, `postmaster@`, `abuse@`, WHOIS registrant); clicking the link proves control. Account email on the same company domain counts as work-email evidence.
4. Manual review for agencies/staging/IP targets: signed authorization letter + support approval.

Rules: token TTL 7 days; verification valid 90 days, re-checked at run start; target must be the verified domain/subdomain; DNS must resolve only to public IPs at verification and run start; block private/reserved/loopback/link-local/cloud-metadata; block `.gov`/`.mil`/critical infrastructure by default; IP-literal targets only by manual approval; rate-limit attempts; store method, evidence hash, IP/UA, timestamps and TOS version.

## 9. Workstream F - Pricing, wallet, refunds, expiry

Defaults (config): `MARKUP=12.5`, `MIN_TOPUP_USD=50`, `MIN_RUN_BUDGET_USD=50`, `MAX_RUN_BUDGET_USD=10000`, `CREDIT_EXPIRY_DAYS=42`, `CLEAN_FEE_USD=15`, `CLEAN_REFUND_REVIEW_USD=250`, USD, B2B only at launch.

Money flow:
- Top-up >= $50 creates a credit lot with its own expiry + ledger row.
- Run start reserves the full budget (hold); unused is released at end.
- `internal_cap = customer_budget / 12.5`; meter real cost; `charge = ceil_cent(cost * 12.5)`.
- **Dirty run** (confirmed medium/high/critical): charge stands; show only charge, never tokens/cost.
- **Clean run** (certificate below): reverse the charge, release the hold, debit the flat **$15 assessment fee**; the rest stays on account. Refunds/credits above the review threshold go to admin review (TOS fair-use) because a flat $15 on a fully-spent $1,000 clean run would lose ~$65. This is the one economics item to confirm before public launch.
- **Inconclusive** (goal unmet, target unreachable, auth-blocked, our fault): full release, no fee, free re-run offer.
- **Cancel by customer:** charge actual metered cost, release the rest.
- Clean certificate = `COMPLETE` + coverage goal met + zero confirmed medium/high/critical + zero suspected high/critical + target reachable throughout + report generated. Low/info only still counts as clean.
- Expiry: per-lot 42 days; reminders at day 30 and 38; active holds/queued runs pause expiry; daily expiry job; forfeiture audited; TOS reviewed by Dutch counsel (B2B only at launch).
- VAT: prices ex-VAT; Stripe Tax; validate EU VAT IDs; reverse charge; 21% NL otherwise; invoices stored; accountant sign-off.

## 10. Workstream G - Queue, ETA, scopes, large swarms

- FIFO queue with visible position; `ETA = ceil(active_ahead / workers) * rolling_median_duration(class)`, shown as a window (0.7x-1.5x), updated as history grows. Seed table:
  - $50-$99: queue + 1-3 h
  - $100-$249: 2-6 h
  - $250-$499: 4-12 h
  - $500-$999: 12-24 h
  - $1,000-$4,999: 1-3 business days (scheduled)
  - $5,000+: custom, up to 5-10 business days in waves
- One active run per worker initially; later 2-3 workers. Deep runs (>=$250) can be scheduled outside peak so they do not block small tickets; state this in the wizard.
- Big-budget scaling and persistence (updated 2026-11-13, see section 17): ten specialist lanes (mapper, frontend, api, cloud, authz, session, injector, logic, exploiter, chain) plus the in-run **Overseer** final gate; budget-aware roster tiers (`selectRoster`, core 3 < $8, standard 8, full 10 on aggressive >= $18); dynamic budget shares = weight / sum(active weights) of the 85% exploration budget, with 15% reserved for the Overseer; `max_agents = min(256, max(16, ceil(internalBudget * 3)))`; up to 32 rounds, up to 5 fresh-angle retries per role, retry slice 0.65, concurrency `min(10, max(4, ceil(internalBudget / 3)))`, 85% exploration cap, 99.5% budget guard, resumable waves, checkpointing, per-agent survival rule, 7-day wall-clock cap, daily progress email. Retries cover clean, no-report and test-failed outcomes. Each mode gets a `capacityFor(budget)` and `selectRoster(...)` unit test. The swarm also writes a short human dossier (`dossier.jsonl`) plus `overseer.json` and the Overseer's dossier verdicts for the report.
- Report publication is gated twice: the in-run Overseer must re-prove/partially confirm every finding (rejected claims are removed), then the deterministic `verify_claims.mjs` claims + copy audit must pass before `report_kit_build.mjs` will publish. See section 17 for the full contract.
- Notifications: queued (position + window), started, 50%, completed/partial/failed, report ready, credit expiry, refund settled.

## 11. Workstream H - Security, isolation, legal

Top risk: the scanned site can prompt-inject the agent; agents have shell + API key.
- Per-run workspace only; agents cannot write the project or other runs; escape test required.
- Dedicated non-admin Windows scan user; worker holds no customer credentials/payment secrets; report generation outside the agent process.
- Phase 2: local model proxy with a per-run token (real provider key never in the child), egress allowlist (target host + model proxy) with logging; optional per-run Hyper-V sandbox for enterprise.
- Target policy server-side before enqueue and inside `probe.mjs` (private ranges, metadata IP, DNS rebinding, redirects, non-http schemes, userinfo, ports; block `.gov/.mil`/critical infra).
- Rate limits/concurrency caps; provider monthly spend cap; kill switch; abuse queue; suspend on suspicious patterns.
- App security: single-use magic links, secure cookies, CSRF, XSS escaping of findings (target-controlled text), path/id validation, signed report URLs, admin 2FA, Cloudflare WAF, audit log, no secrets in logs, encryption at rest, backups.
- Legal: B2B TOS, acceptable use, authorization representation, verification evidence retention, refund/expiry terms, DPA + privacy policy, GDPR retention (raw events 90 days, findings/reports 12 months, billing 7 years), jurisdiction NL, liability insurance review before launch.

## 11a. Workstream I - Sealed report delivery (48h code + end-to-end encryption)

Full contract in `docs/REPORT-DELIVERY.md`. Summary:

- **Honest boundary:** the AI scan and report generation see plaintext transiently; after generation the bundle is encrypted to a customer-held public key, plaintext is securely deleted, and all stored/emailed artifacts are ciphertext. Staff, support and DB/storage admins cannot open a stored report. Do not claim the scan process is zero-knowledge.
- **Keys:** at account setup the browser generates an RSA-OAEP 3072 key pair; the private key is encrypted with a customer passphrase (PBKDF2-SHA-256 600k iterations + AES-256-GCM) and stored only as ciphertext; the passphrase never leaves the browser. No escrow, no master key. Recovery kit downloadable; lost passphrase means old reports are unrecoverable. Key ids support rotation.
- **Bundle:** ZIP with `report.html`, `report.pdf`, `findings.json`, evidence index and scan summary; AES-256-GCM file key wrapped with RSA-OAEP; envelope stores `wrappedKey`, `iv`, `tag`, `sha256`; integrity checked before decrypt; 250 MB limit, split parts for larger.
- **Email code:** 12-character base32 code + separate URL token; only HMAC hashes stored; 48h expiry; max 5 downloads, max 10 attempts; rate-limited and lockable; no findings or report content in the email; code authenticates ciphertext download only, decryption still needs the passphrase.
- **UX:** email with code, link and expiry; `/delivery` page fetches the envelope, asks for the passphrase, decrypts locally, previews HTML in a sandboxed frame and offers PDF/ZIP/encrypted-copy download; logged-in owner can reissue a code; support can only reissue, never decrypt.
- **Finalize:** generate bundle in a locked temp dir, encrypt, write only the envelope, securely delete plaintext, redact logs, and assert with a test that a known report phrase appears nowhere on disk, in logs, email payloads or backups.
- **Dependencies:** needs the P1 accounts/DB; can be prototyped now with fixture bundles and a local key pair.
- **Edge cases:** missing key (`pending_key` email), expired/reissued code, leaked code (ciphertext only), forgotten passphrase, key rotation, tampered bundle, large bundles, mobile, optional encrypted attachment under 10 MB, legal deletion.

## 12. Tests and acceptance

- Unit (`node --test`): normalizer/dedupe, board ingestion, clean certificate, wallet holds, ledger invariants, clean settlement, expiry, ETA math, target policy, verification tokens.
- Crash tests: kill an agent mid-step and the whole worker; assert findings/board survive, status reconciles, no orphan `running`.
- Replay tests: recorded `events.jsonl` through the pipeline with no LLM spend.
- Integration: Stripe checkout/webhook fixtures, full lifecycle top-up to credit, PDF/HTML fixtures, auth/CSRF/IDOR tests.
- E2E Playwright: signup -> verify a local test domain -> pay (test mode) -> queue -> run against a controlled fixture site -> findings -> report -> clean refund -> expiry.
- Next.js portal: auth/CSRF/IDOR, wallet and ledger math, queue claim/lease/reclaim, SSE replay, Stripe webhook idempotency, domain verification, worker route isolation, encrypted upload only, delivery code expiry, no plaintext report in the web database or storage.
- Report advice: advisor block first in the report, 2 to 4 concrete items, no invented findings, partial status respected, no em dash.
- Rerun context: the customer can add the context of their previous report (taken from the report in their browser) to the next test; the worker adds none by itself and the portal clears its copy at the claim.
- Windows worker: service auto-start after reboot, heartbeat, lease expiry, cancel, target policy, ciphertext-only upload, plaintext deletion, disk cleanup.
- Cost test: one cheap real scan; ledger vs provider usage within 1%; `cost.json` matches; no internal fields in customer responses.
- Isolation test: prompt-injected fixture tries to read the API key/write outside workspace; must fail.
- Overseer gate (section 17): every active lane prompt contains the proof law and `proofLevel` requirement; a synthetic Overseer report keeps PROVEN→CONFIRMED and PARTIAL→SUSPECTED, removes REJECTED/unaudited, penalises/terminates agents, writes `overseer.json`, preserves report fields and renumbers ids (`node overseer-selftest.mjs` = 0 failed).
- Verification gate (section 17): claims phase on a real scan marks the receipt finding partial, finds all 39 agent-written flags unearned and detects earned lab flags; copy phase blocks confirmed status where only partial evidence exists, unknown status, unhedged affect claims, flags in copy; negation/hedge probes pass; builder fails closed on stale/missing `publishable` and masks unearned flags in content.
- Ten-lane roster and capacity: `selectRoster` tiers for $5/$10/$20 and aggressive/non-aggressive/recon, effective exploration shares sum to 0.85, `capacityFor($20)=7/40` and `capacityFor($500)=10/64`; report pipeline order enforced on a Linux fixture.

## 13. Phases

- **P0 (after the live run finishes):** save plan, snapshot, A1 recovery, A2 crash-safety, A3 debug panel, cost ledger v0 + `docs/COST-MODEL.md`, cleanup script, mark the 5 stale runs INTERRUPTED.
- **P1 (1-2 weeks):** Next.js portal MVP: Prisma/MySQL schema, Auth.js magic links, domain verification, Stripe top-ups/wallet, queue + worker API, customer pages, SSE, sealed delivery, Linux web droplet staging, worker VM staging (Windows fallback or validated Linux). Closed beta with 1-5 customers.
- **P2 (1-2 weeks):** Redis pub/sub and web scaling, worker isolation and egress proxy, admin console, refund/expiry automation, legal pages, backups/monitoring, load and security tests, production launch. The ten-lane swarm and the two-gate report pipeline are implemented locally (section 17); P2 covers wiring them into the SaaS worker/portal report path, persisting `overseer.json`, surfacing tier/verdicts in the UI, and full Linux validation.
- **P3:** multi-worker/scheduler, priority/enterprise, team accounts, SLA, public API, self-serve translations.

## 14. Assumptions / decisions to confirm

1. "The portal" = this hackmywebsite portal, and "findings" = agent101 recovery + all future runs (your choice).
2. Clean result = credit back 100% of the charge, flat $15 assessment fee (your choice). Economics caveat: above ~$120 of actual charge the flat fee loses money on fully-spent clean runs; the plan adds admin review for credits above $250 and a TOS fair-use clause. Set `CLEAN_FEE_PCT=15` above $100 charge if you prefer a safer guarantee.
3. Split hosting: Next.js customer portal on a Linux droplet and the scanner on a dedicated worker VM. Windows remains the fallback; the validated Linux worker can replace it. This supersedes the earlier single Windows VPS choice. Stripe default (cards + iDEAL + SEPA); Mollie fallback.
4. USD pricing, B2B only, 42-day credit expiry, EU/NL hosting. Web: Next.js 16.2.0, Prisma 7.5.0, MySQL 8, Auth.js v5, Stripe, Redis later. Worker: Node 24 plus the Windows DSH runtime, or the Linux DSH CLI after full validation.
5. `scans/` and raw agent output are evidence and are kept/archived, not deleted.
6. No scans are started during implementation; only fixtures/free targets until you approve a paid test. The live agent101 run is not killed or restarted.
7. Sealed delivery requires every owner to set a report passphrase at account setup. The emailed 48-hour code is an access token, not the decryption key. If the code itself must decrypt the files, that cannot be zero-knowledge: we generate and email it, and the email provider sees it. The recommended passphrase design is the only one that matches "even we cannot see the report".
8. The AI scan and report generation necessarily process target data in plaintext. The zero-knowledge guarantee applies to stored and delivered report artifacts, not to the live scan pipeline; this wording must be used in the TOS and marketing.
9. Vercel is not the MVP host because of SSE, worker APIs and database control. It stays an option after the Redis/SSE work if a static/serverless split makes sense.
10. Runpod is not used for the MVP. The agents are API-driven, not GPU workloads. The original Windows-only assumption is superseded: the DSH CLI is cross-platform and the Linux headless profile is smoke-tested, but full scan validation is still pending. The worker VM remains the scanner host; Runpod is reconsidered only for self-hosted models or after a full Linux migration. See `docs/COMPUTE-DECISION.md` and `docs/LINUX-WORKER.md`.

## 15. Out of scope for this plan

- Rewriting the scan engine in another language. Moving the worker to Linux is a validated port of the existing engine, not a rewrite.
- Consumer (B2C) sales, subscriptions, SSO, public API, on-prem installs.
- Replacing the current swarm roles with a different agent framework.
- Fixing the findings in the target sites themselves (that is the customer's work).

## 16. Implementation update 2026-11-11

This section records what changed after the original plan. It does not replace the plan above; where the two conflict, this section wins.

### 16.1 Budget advice agent

New file: `advisor.mjs`.

After a scan finishes, a separate advice agent reads the findings, budget, spend and coverage, then writes `advice.json` next to the report.

The report renders a **Meer budget, meer dekking** block directly below the hero, before the overview:

- headline
- short summary
- 2 to 4 concrete extra steps
- estimated extra budget per step
- why that work is still missing
- expected outcome
- explicit limit: more budget buys coverage and verification, not a guarantee of new findings

The advice is generated with `deepseek-flash`. If the model is unavailable, a heuristic fallback keeps the report usable.

Pipeline order in `server.mjs`:

```text
evidence_build -> report_ai -> advisor -> report_kit_build -> bundle
```

Acceptance:

- advice block appears at the top of the report
- no invented findings
- unproven impact stays explicitly suspected
- no em dash, no emoji
- the advice is useful even when the run found little

Status: implemented in the local scan pipeline. The SaaS sealed-report pipeline still needs the same advisor.

### 16.2 Context from a previous report

A run gets context from one place only: the customer's own previous report, when the customer takes
it out of that report on the new-test form. **We keep no context of earlier runs.** There is no
handoff file, no stored preview row and no server-side summary of a previous report: after a run its
scan directory is removed and nothing of it stays on our side. The sealed report stays sealed to the
customer's key; we cannot read it.

How the customer adds it (start step of `/assessments/new`, only for a domain with an earlier test
within 90 days; `src/components/portal/report-context-panel.tsx`):

1. **Open the sealed report** — enter the **pickup code** from the email about that report (for
   example `2GM5-678H-8H5J`) and the **passphrase**, then press "Context halen uit rapport" / "Get
   context from report". The browser sends the chosen domain and the code to
   `POST /api/assessments/report-context`; the portal checks the code against the delivery codes of
   the reports of that domain that are still there (90 days after the run): the same code as on the
   delivery page, but for this it stays usable as long as the report exists and it does not count
   as a download. The answer is the ciphertext plus the wrapped private key of the key the report
   was sealed to (audit-logged as `report.context`). The browser unwraps that key with the
   passphrase and decrypts the report there (`openSealedReport`). The passphrase never leaves the
   browser and the portal never decrypts anything. A lost code can be requested again on the run
   page ("email me a new code"). The customer needs no key file for this: the portal holds the
   wrapped key; the recovery kit is only for opening a report without being signed in.
2. **Or upload the report** — pick the report file the customer downloaded (`rapport.html`); it is
   read in the browser and never sent to the server. The host in the report must be the chosen
   domain and the report at most 90 days old (its `hmw-report` meta tag, or the date in its header
   for reports built before that tag existed).

From the opened report the browser takes the compact context (`src/lib/report-context.ts`,
`extractReportDocument`): the findings (title, severity, status, place — read from the
`data-finding` blocks), the summary at the top (`.story__title`, `.story__lede`), the advice block
(`#advies`: headline, summary, steps) and what the report says was not tested (`#grenzen`). The
customer sees that summary in the panel and can untick "Neem deze context mee" or remove it; without
it the test starts with no context at all. The context is usable up to 90 days after the test.

**Nothing is kept of it.** The summary travels as a hidden form field; the server checks it again
(`sanitizeReportContext`: known fields only, host must be the chosen domain, date at most 90 days
old, `source: sealed` only with a run of this customer on this domain; migration
`20261216140000_report_context` adds `Run.reportContext` and `TestOrder.reportContext`). The order
carries it until the run is queued; the run carries it until the worker claims it. The claim hands
it to the worker and the portal clears the column right after (`worker-service.ts`, claim). The
worker keeps it only in the run's scan directory (`report-context.json`), which is removed when the
run ends. The retention job clears `Run.reportContext`, `TestOrder.reportContext`, `Run.coverage`
and `Run.findings` 90 days after the run as a belt, together with the sealed report. The report
itself never reaches us; the passphrase and the report key never leave the browser.

The worker side (`report_context.mjs`): every lane prompt and the Overseer prompt carry the context
under "Previous report on this same target (added by the customer)": known findings (most severe
first), the report's summary, its advice and its limits, with the instruction to verify findings
with their own raw request and response, to go deeper, and to test what the report says was not
tested. The advisor gets the same context (`advisor.mjs` reads `report-context.json`) so the new
advice can build on the report. The paths the report's findings name are seeded as routes in the
coverage map (`seedPriorCoverage`), so they show up in the lanes' gap lists. The prompt says the
report was opened by the customer and that we never read it.

Acceptance:

- no server-side context of earlier runs exists any more: no handoff file, no stored preview, no
  backfill (all removed in this change)
- a run gets context only when the customer takes it from their report (pickup code + passphrase,
  or upload a downloaded report) in the browser, and that context is checked again on the server
  (shape, host, 90 days); the code is checked against the report's delivery codes and counts as no
  download; a report older than 90 days has no code that works and is gone
- the claim hands the context over once and the portal clears it at that moment
- the sealed report, the passphrase, the report key and the uploaded report file stay out of the
  portal; the report stays unreadable to us
- a report older than 90 days cannot be used (the report is erased then anyway)
- `node report-context-selftest.mjs` (15 passed, 0 failed)

Status: implemented in the portal and the worker.

The same 90-day window applies to a scan directory that stays on the worker (kept only when a
report was blocked for staff review, or left over from a local run): `scan_retention.mjs` >
`pruneOldScans()` removes it on the same schedule (benchmark and demo directories are left alone),
so no plaintext evidence or report content sits on the worker past the retention window.

The agents' own DSH transcripts are not kept either. Every agent call writes a persisted session
under the worker's DSH_HOME (`sessions/`, `storages/session_projcache/`, `attachments/`) with the
prompts, the model's answers and the tool output (including the target's responses). The runner
resumes the same session between the phases of a run, so it exists during the run; the worker
removes the run's transcripts in its `finally` block (`pruneDshSessions()` in
`scan_retention.mjs`), and at startup and every half hour removes anything a crash or a killed
run left (during a run: only transcripts older than that run). `node dsh-retention-selftest.mjs`
checks that. This is what makes "we keep nothing" true on our own side too. OrcaRouter's default
already does not log prompt or response bodies unless request logging is switched on; the
stronger per-workspace Zero Data Retention agreement is not active yet (see
`docs/LINUX-WORKER.md` > Zero Data Retention at OrcaRouter).

### 16.3 Report accuracy corrections

The report pipeline now treats confirmed access and unproven impact separately:

- new status `deels_bevestigd`
- visible note that says what is confirmed and what is not
- `report_ai` prompt updated to use the partial status
- report builder no longer shows `[object Object]`
- glossary terms are inserted with placeholders and word boundaries
- evidence selection excludes file reads, board logs, `HTTP/1.1` and content types
- technical evidence must contain the request path or a finding-specific marker
- the receipt finding was corrected: rate limiting exists, but `X-Forwarded-For` bypassed it; real receipt disclosure remains suspected

This is now a quality gate, not just a presentation fix. A report must not call an impact confirmed when the scan only proved access.

### 16.4 Linux worker and hosting

The DSH CLI was verified on Linux with the headless JSON profile. The event schema matches `runner.mjs`.

New file: `dsh-runtime.mjs`.

It selects:

- Windows desktop host and OrcaRouter on Windows
- Linux `dsh --profile headless --json` and DeepSeek on Linux

`runner.mjs` and `swarm.mjs` both use it.

This supersedes the original Windows-only assumption in section 14, item 10 and in `docs/COMPUTE-DECISION.md`. The current runner is still tested primarily on Windows. The Linux worker requires:

- full swarm test (see section 17: ten specialist lanes plus the Overseer, not the old five roles)
- the two-gate report pipeline in the same order as `server.mjs`: `evidence_build -> verify_claims -> report_ai -> verify_claims --copy --lang -> advisor -> report_kit_build -> bundle`
- `node overseer-selftest.mjs` and `node swarm-gate-selftest.mjs` (0 failed) and `node --check` on all report scripts on the worker checkout
- Chromium and nuclei
- controlled lab scan, including a full-tier (10-lane) run and a gate-refusal/gate-pass fixture
- cost calibration for the dynamic roster tiers (85% exploration / 15% Overseer reserve)
- egress routing

Status: headless runtime smoke-tested on Linux and Windows. Full Linux scan and the two-gate worker path are still pending; section 17.6 lists the exact validation additions.

### 16.5 Production deployment artifacts

Added:

- `apps/web/Dockerfile` with build, migrator and runner stages
- `deploy/docker-compose.yml` with MariaDB, migration job, web and Caddy
- `deploy/Caddyfile`
- `deploy/.env.production.example`
- `deploy/backup-db.sh`
- `deploy/README.md`

Verified locally:

- production standalone server
- web container against MariaDB
- migration container with no pending migrations
- Docker Compose configuration
- backup script runbook

No production droplet is deployed yet.

### 16.6 Remaining P0 after this update

- real DeepSeek Harness scan adapter in the worker
- full Linux worker validation and cost calibration (now also includes the ten-lane swarm and the two-gate report pipeline; see section 17.6/17.7)
- wire `verify_claims.mjs` (claims + copy phases) and the Overseer artifacts (`overseer.json`) into the SaaS worker/portal report path; no production `--force`
- live egress IP or `/28`
- production Resend domain and Stripe keys
- object storage for encrypted reports
- SaaS sealed report using the budget advisor and the context from the customer's own report
- full security test pass
- production deployment, restore drill and monitoring

### 16.7 Plan correction
The original plan says DSH is Windows-only. That is no longer accurate. The DSH CLI is cross-platform. Our runner was Windows-specific, and that porting work is now partially complete. The Windows worker remains the fallback until the Linux scan path is fully validated.

The canonical operational docs for this update are:

- `INSTRUCTIONS.md`
- `docs/LINUX-WORKER.md`
- `docs/LINUX-SERVER-TODO.md`
- `docs/OVERSEER.md`
- `docs/VERIFICATION.md`
- `deploy/README.md`
- `docs/TODO.md`

### 16.8 Translated reports

Added on 2026-11-13.

Supported report languages:

```text
nl, en, de, fr, es, pt, it, zh
```

Per-language artifacts:

- `content.<lang>.json`
- `advice.<lang>.json`
- `rapport.<lang>.src.html`
- `rapport.<lang>.html`
- `rapport.<lang>.pdf`

Flow:

1. `report_ai.mjs --lang <code>` writes the report copy.
2. Non-Dutch content goes through `translate-json.mjs` so every human-readable field is translated while request, response, evidence and technical identifiers stay unchanged.
3. `advisor.mjs --lang <code>` writes the localized budget advice. Non-English advice gets a translation pass when needed.
4. `report_kit_build.mjs --lang <code>` renders localized UI labels and the localized advice block.
5. The report route serves `?lang=<code>` and the PDF route prints the same localized HTML.

Verified:

- English report
- German report
- localized advice block
- technical evidence unchanged
- language selector in the local scan UI

Remaining:

- review French, Spanish, Portuguese, Italian and Chinese with a native reviewer
- localized SaaS sealed-report delivery
- test the language selector against every supported language after a fresh scan

## 17. Implementation update 2026-11-13: ten-lane swarm and the two-gate report pipeline

This section records the post-16.x change set and the Linux worker build implications. Where it conflicts with earlier sections, this section wins. Canonical operational docs: `INSTRUCTIONS.md`, `docs/OVERSEER.md`, `docs/VERIFICATION.md`, `docs/LINUX-WORKER.md`, `docs/LINUX-SERVER-TODO.md`, `docs/TODO.md`.

### 17.1 What is already implemented locally

- **Bigger swarm.** `swarm.mjs` runs ten specialist lanes plus the in-run Overseer. Budget-aware roster tiers, dynamic per-role shares and higher concurrency replace the old fixed five-role/32-agent model.
- **Overseer gate.** A firm proof law is in every agent prompt (raw request+response only; client code, board notes, own report JSON and self-written `HMW{...}` flags are not proof; access is not impact). The Overseer independently re-proves high/critical claims and returns PROVEN / PARTIAL / REJECTED. Rejected and unaudited findings are removed from `findings.json` and archived in `overseer.json`; fabricating agents are penalised and terminated, not retried.
- **Deterministic second opinion.** `verify_claims.mjs` runs a claims phase (raw evidence vs claim; earned vs unearned flags; independent-agent/double-opinion check; recommended status) and a blocking copy phase (status may not exceed what was proven; partial claims need `status_note` and real hedging; negation-aware; unknown status blocks; flags in copy audited).
- **Report pipeline gates.** `report_ai.mjs` refuses to run without `verification.json` and must follow the recommended statuses. `report_kit_build.mjs` refuses to publish without a passing, fresh copy-phase audit, fails closed when `publishable` is missing or the content changed after the audit, renders only target-returned flags, hides `Testbewijs`, and masks unearned flags in evidence and in generated content.
- **Tests.** `node overseer-selftest.mjs` and `node swarm-gate-selftest.mjs` = 0 failed; deterministic verifier and copy-audit probes pass; gate refusal/pass paths are covered on synthetic scans.

### 17.2 Ten-lane roster, tiers and budget model

Weights (sum 133): mapper 14, frontend 10, api 12, cloud 9, authz 22, session 12, injector 16, logic 10, exploiter 20, chain 8. The Overseer is added on every tier with 15% of the run budget reserved.

`selectRoster({ mode, aggressive, budgetUsd })` (exported from `swarm.mjs`) decides the active lanes:

| Budget / mode | Active lanes (plus Overseer) |
|---|---|
| any mode, `< $8` | core 3: mapper, authz, injector |
| recon, `>= $8` | mapper, frontend, api, cloud, authz, injector |
| non-aggressive pentest, `>= $8` | standard 8: mapper, frontend, api, cloud, authz, session, injector, logic |
| aggressive, `$8 - $17.99` | standard 8 |
| aggressive, `>= $18` | full 10: standard 8 + exploiter, chain |

Budget split: exploration gets 85% of the run budget, divided as `weight / sum(active weights)`; per-agent slice = `max($0.15, budget * 0.85 * share)`; retries are `0.65x` with a `$0.12` floor. Capacity: `maxConcurrent = min(10, max(4, ceil(budget / 3)))`, `agentCap = min(256, max(16, ceil(budget * 3)))`. Examples: $20 → 7 concurrent / 60 attempts / full tier; $500 → 10 / 256 / full tier; $5 → 4 / 16 / core tier.

The same total exploration spend buys breadth instead of depth: more lanes on the same budget means a smaller slice per lane. That trade-off is deliberate and must stay visible in customer-facing expectations.

### 17.3 In-run Overseer contract

- Runs outside the concurrent queue: a mid-run audit after round 2 when findings exist and the swarm goes on (and again after a round that leaves four or more claims waiting), and the final gate before COMPLETE, which goes on in up to two fresh passes when a pass is cut off; skipped only when there are no findings. See `docs/OVERSEER.md`.
- Output contract: `overseer.verdicts[]` (findingId/title, PROVEN|PARTIAL|REJECTED, why, raw reproduced excerpt) and `overseer.penalties[]` (agent, reason, terminate).
- `findings.json` after the final pass contains only Overseer-approved findings: PROVEN → `CONFIRMED`, PARTIAL → `SUSPECTED`, each with `overseer:{verdict,why,reproduced}`. REJECTED and unaudited findings are archived in `overseer.json` and never reach the writer or verifier.
- `scan.json` records `state.overseer` (+ `rosterTier`, `rosterWeights`, `activeRoles`), so the portal can show tier, verdict counts and penalties.
- If the Overseer pass fails to produce a usable report, findings stay in place and the deterministic `verify_claims.mjs` copy gate is the backstop; the run must be treated as unverified, not silently published.

### 17.4 Deterministic verification gate and pipeline order

```text
evidence_build.mjs
  -> verify_claims.mjs <scan-dir>                       # claims phase (advisory input to writer)
  -> report_ai.mjs <scan-dir> --lang <code>             # refuses without verification.json
  -> verify_claims.mjs <scan-dir> --copy --lang <code>  # copy phase (BLOCKING)
  -> advisor.mjs <scan-dir> --lang <code>
  -> report_kit_build.mjs <scan-dir> --lang <code>      # refuses without a fresh passing copy audit
  -> report-kit/bundle.mjs <in.html> <out.html>
```

- `verify_claims.mjs` exits `0` in the claims phase (advisory) and `1` in the copy phase when publication is blocked. `2` = missing input/usage.
- `report_kit_build.mjs` fail-closed conditions: no `verification.json`; no copy-phase audit for the requested language; `copy.publishable !== true`; no per-finding verdicts; `content.<lang>.json` newer than the audit. `--force` is for internal rebuilds only and must never be used by the production worker or portal.
- `report_ai.mjs` exits `2` without a valid `verification.json`; `--allow-unverified` exists only to backfill old scans. The copy gate still blocks those reports afterwards.
- The local server pipeline already follows this order (`server.mjs`); the SaaS worker report path must be wired to the same order.

### 17.5 Linux worker build implications

- **No new system services or dependencies.** All new scripts are plain Node 24.9+ (`swarm.mjs`, `verify_claims.mjs`, `report_ai.mjs`, `advisor.mjs`, `report_kit_build.mjs`, `report-kit/bundle.mjs`). The deterministic gate makes no network calls.
- **Swarm concurrency.** The Linux worker now spawns up to ten DSH child agents per round plus the Overseer, and runs Chromium/nuclei inside the same run. Size accordingly: 8 vCPU / 16 GB for the full tier and one concurrent run per worker; 4 vCPU / 8 GB is only acceptable for core/standard tiers with monitoring. Watch RAM and child-process count; keep the existing isolation rules (one run workspace, no DB/Stripe/report key, outbound HTTPS only).
- **DeepSeek API pressure.** Ten concurrent agents plus retries multiply model calls compared with the old five-role swarm. Keep the per-worker spend cap, one active run per worker initially, and monitor rate limits; the 15% Overseer reserve and 85% exploration cap must not be reconfigured away for production.
- **Artifacts and privacy.** `findings.json`, `evidence.json`, `verification.json/.md`, `overseer.json` and the dossier are plaintext scan artifacts. They must be included only inside the encrypted report bundle (or reduced to non-sensitive metadata for the portal); never upload them raw to object storage or the web database. The worker still uploads ciphertext only and deletes plaintext after upload.
- **Fail closed.** The worker must abort the report step on any nonzero exit from `verify_claims.mjs --copy` or `report_kit_build.mjs` and mark the run `inconclusive`/`failed` for admin review. Never pass `--force` from the worker.
- **Cost accounting.** Only the swarm steps spend model budget (85% exploration + 15% Overseer); verification, advisor fallback and report rendering are deterministic/local. Update cost calibration for the new lane count and tier selection.
- **Egress.** Unchanged: target traffic still goes through the approved egress IP(s); the gate adds no outbound calls. Keep request-rate and target-scope protections.

### 17.6 Linux validation additions

Add these to `docs/LINUX-SERVER-TODO.md` section 11 and the worker acceptance:

- [ ] `node --check swarm.mjs verify_claims.mjs report_ai.mjs report_kit_build.mjs server.mjs` on the worker checkout.
- [ ] `node overseer-selftest.mjs` and `node swarm-gate-selftest.mjs` → 0 failed on Linux.
- [ ] `verify_claims.mjs` claims + copy phases on a fixture scan: blocked content → exit 1; clean content → exit 0.
- [ ] `report_kit_build.mjs` refuses without a fresh passing copy audit and with `--force` only for an internal rebuild; no unearned `HMW{...}` appears in the built report.
- [ ] Full ten-lane swarm against the controlled lab target; confirm roster tier, `overseer.json`, PROVEN/PARTIAL/REJECTED counts, penalties/termination and dossier verdicts.
- [ ] Confirm the report pipeline order above and that `verification.json` + `overseer.json` are inside the encrypted bundle only.
- [ ] Soak one full-tier run: 10 concurrent agents + Chromium/nuclei, monitor RAM/CPU, DeepSeek rate limits and cost per step; calibrate against billing.
- [ ] Confirm no `--force` and no unverified publish path exists in the worker/portal.
- [ ] Backfill/rerun existing scan-* fixtures under the two-gate system before switching traffic.

### 17.7 Remaining P0 after this update

- Wire the two-gate report pipeline (claims + copy, fail-closed) into the SaaS worker and portal report path, and persist `overseer.json` through upload.
- Run and calibrate the full ten-lane swarm on Linux against the controlled lab; confirm capacity for one full-tier run per worker.
- Surface roster tier, Overseer verdicts/penalties and verification status in the portal/worker UI and admin views.
- Backfill `verification.json`/`overseer.json` for existing scans and re-check already-published reports for overclaims.
- Production gating and monitoring: alert on gate failures, block `--force`, keep the 15%/85% budget split.
- All earlier P0 items still apply: real worker adapter, live egress, production auth/email/Stripe/storage, sealed delivery, full security pass, deployment/monitoring.

### 17.8 Acceptance for the Linux build

A Linux worker run is report-ready only when: (1) the in-run Overseer produced a usable gate report and `findings.json` contains only approved findings; (2) `verify_claims.mjs --copy --lang <code>` exits 0 for every published language; (3) `report_kit_build.mjs` builds without `--force`; (4) `verification.json`, `overseer.json` and the dossier are inside the encrypted bundle only; (5) no unearned testflag or unproven impact appears in the customer report. Any failure marks the run unverified/inconclusive for admin review instead of publishing.

