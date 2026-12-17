# hackmywebsite.ai launch TODO

Status date: 2026-12-10
Working preview: http://localhost:3123
Current state: working SaaS foundation with mock scan lifecycle and a local end-to-end sealed report delivery path. Production worker and egress integration still outstanding. The real scan engine already exists and runs locally through `server.mjs` (`runner.mjs` + `swarm.mjs` + the report pipeline). Since 2026-12-10 the production worker runs it too: `worker/worker.mjs` uses `worker/scan-adapter.mjs` and `worker/report-pipeline.mjs` (real scan, gated report, sealed upload; `HMW_SCAN_ADAPTER=mock` keeps the old demo scan). What is still open is the production runtime (Orca profile, Chrome/nuclei/egress) and the real end-to-end lab run: section 3a.

Portal status on 2026-12-02: sign-in, mail, ownership verification, runs and queue, money, sealed delivery, the admin area and the abuse desk were hardened in `apps/web`, with tests in `apps/web/tests`. Items in this file that the work closed are ticked below, each with a note that says where the code is. Items that are done on the portal side but still need a key, a webhook, a mailbox or the real worker stay open, with a note. The decisions are D1 to D27 in `apps/web/tests/CONTRACT.md`. Paths in the notes are relative to `apps/web`.

Linux worker setup: [LINUX-SERVER-TODO.md](LINUX-SERVER-TODO.md).

## Progress since 2026-11-10

- [x] Browser-generated report key with a user passphrase.
- [x] Encrypted private key stored server-side; passphrase never leaves the browser.
- [x] Mock worker generates an HTML report, encrypts it with AES-256-GCM, wraps the file key with RSA-OAEP and stores only ciphertext.
- [x] 48-hour delivery code with hashed code and token.
- [x] Delivery page with code validation, browser decryption, sandboxed preview and HTML download.
- [x] Run page links the user to the sealed report and shows the local delivery code in dev mode.
- [x] Wrong delivery code tested at the API.
- [x] Stored report file checked for plaintext leakage.
- [x] Swarm thinking warning styling keeps agent colours on names and tags.
- [x] Worker claim, heartbeat, events, control, encrypted upload and completion endpoints.
- [x] Worker token authentication and rejection tests.
- [x] Worker-uploaded encrypted bundle delivered and decrypted in the browser.
- [x] Local worker smoke test script.
- [x] Recovery kit download containing the encrypted private key and key metadata, without the passphrase.
- [x] Delivery code reissue with old-code invalidation and audit row.
- [x] Admin worker fleet page with status, egress, leases and active runs.
- [x] Admin run cancellation for queued and running runs, with hold release and actual-use charge.
- [x] Email outbox sender with Resend adapter, dev log mode, retry and admin flush.
- [x] Email outbox admin page with pending, sent and failed states.
- [x] Client-side ZIP download with report HTML and manifest.
- [x] Print / Save as PDF from the decrypted report.
- [x] In-memory rate limits for top-up, assessment creation, domain verification, report key setup and delivery codes.
- [x] Rate-limit unit test.
- [x] Standalone Windows worker service client with mock scan adapter, heartbeat, cancel check, encrypted upload and completion.
- [x] Standalone worker end-to-end run delivered and decrypted through the portal.
- [x] Linux DSH install and headless tool-use spike in a Node 24 container.
- [x] Confirm Linux `dsh --profile headless --json` event schema matches `runner.mjs`.
- [x] Cross-platform `dsh-runtime.mjs` launcher for Windows desktop and Linux CLI.
- [x] Port `runner.mjs` and `swarm.mjs` to the shared launcher.
- [x] Smoke-test the launcher on Linux and Windows.
- [x] Work-email verification codes queued through the email outbox and dev sender.
- [x] Fixed structured evidence rendering in reports: object evidence is serialized, never `[object Object]`.
- [x] Added a report build guard that refuses to write a report containing `[object Object]`.
- [x] Rebuilt the latest report with structured proof JSON.
- [x] Fixed glossary term injection corrupting report HTML: terms are now matched with word boundaries and inserted through placeholders.
- [x] Added a report build guard against malformed glossary markup.
- [x] Corrected the receipt finding: rate limiting exists but is bypassable via X-Forwarded-For; real receipt exposure remains suspected.
- [x] Fixed evidence mapping so local lab files and board logs are not shown as technical proof.
- [x] Added a "Deels bevestigd" status for confirmed access with unproven impact.
- [x] Added a budget-advice agent that writes a "Meer budget, meer dekking" block near the top of the report.
- [x] Added a prior-run handoff so a rerun receives findings, tested areas and the previous advice.
- [x] Added translated report pipeline with per-language content and advice files.
- [x] Verified English and German translated reports, including localized advice labels.
- [x] Added a direct complete-HTML download button and attachment endpoint.
- [x] Audited translated report labels: hardcoded labels, JS status/filter/matrix text, dates, budget copy and dossier quotes now translate.
- [ ] Verify the remaining report languages with a native speaker or review pass.
- [ ] Linux DSH worker spike: Chromium, nuclei, controlled lab scan.
- [ ] Full Linux swarm run and cost calibration.
- [x] Standalone production web server verified locally.
- [x] Production Dockerfile, Compose stack, Caddy config, migration service and environment template.
- [x] Web container and migration container built and tested against MariaDB.
- [x] Database backup script for the Compose stack.

## Already done

- [x] Branded marketing site and legal/authorization copy.
- [x] Auth.js magic-link foundation with roles and local dev sign-in.
- [x] Customer portal: dashboard, assessments, domains, wallet, notifications.
- [x] Admin portal: overview, runs, customers, verifications, payments, egress, audit.
- [x] MariaDB schema, migrations and local seed.
- [x] Wallet top-up, credit lots, holds and ledger foundation.
- [x] Stripe Checkout and webhook adapter behind environment keys.
- [x] Domain verification with DNS, work email, HTTP file and meta tag. Since 2026-12-02 there are five methods: DNS record, file on the site, meta tag, role mailbox (the work-email code now goes only to a role mailbox at the exact host) and signed authorization (`src/lib/verification*.ts`).
- [x] Manual admin verification approval. Since 2026-12-02 this is the review of an uploaded signed authorization on `/admin/verifications`.
- [x] Three tiers with budget caps and consent.
- [x] 1, 2 or 3 briefings by budget.
- [x] Live Swarm thinking with per-agent colours, collapsed default, warning styling.
- [x] Report dossier with agent colours and warning labels.
- [x] Report AI switched to direct DeepSeek API for report copy.
- [x] Local mock worker with start, briefings, completion and notifications.
- [x] Egress admin UI with demo pool and metrics.
- [x] Local docs, screenshots and architecture notes.

## P0: paid launch blockers

### 1. Final sealed report pipeline

- [ ] Worker builds `findings.json`, `evidence.json`, report content and HTML in one deterministic pipeline.
- [ ] Wire `verify_claims.mjs` into the SaaS worker and portal report path: claims phase after `evidence_build.mjs`, copy phase after `report_ai.mjs`, and refuse to publish when the copy phase blocks.
- [ ] Backfill `verification.json` for existing scans and re-check published reports for overclaimed findings (for example self-declared HMW testflags shown as proof).
- [ ] Persist `overseer.json` through the SaaS portal and worker report path; the local swarm writes it, the worker upload does not carry it yet.
- [ ] Backfill or rerun existing scans under the two-gate system: in-run Overseer plus deterministic `verify_claims.mjs` claims and copy verification.
- [ ] Validate DeepSeek report JSON against a schema before rendering.
- [ ] Run the two-gate pipeline on the Linux worker fixture: claims + copy verification, builder refusal without `--force`, and gate failures marked inconclusive instead of published.
- [ ] Build HTML, PDF and evidence index.
- [ ] Encrypt the full bundle with AES-256-GCM and the customer public key.
- [ ] Upload only the encrypted envelope, wrapped key, IV, tag, SHA-256 and size.
- [ ] Delete every plaintext copy from the worker after upload.
- [x] Store `ReportBundle` ciphertext metadata in the portal. Done 2026-12-02: `uploadReportBundle()` in `src/lib/worker-service.ts` stores the key id, the envelope, the SHA-256 and the size, and the ciphertext as a file.
- [x] Reject any worker upload that is not a valid encrypted envelope. Done 2026-12-02: `validateBundleUpload()` in `src/lib/report-delivery.ts`. A bundle sealed to a key that is not the customer's active key is refused as well.
- [x] Add a fixture bundle and test decrypt round trip. Done 2026-12-02 on the portal side: `tests/support/crypto.mjs` seals a fixture the way a worker does, and `tests/unit/sealed-crypto.test.mjs` opens it with the browser code.

### 2. Customer report delivery

- [x] Local report passphrase and key setup flow.
- [x] Downloadable recovery kit.
- [x] Local 48-hour delivery code hash and URL token.
- [x] Local `/delivery/<token>` page with code entry.
- [x] Browser-side decryption, never server-side.
- [x] Sandboxed HTML preview.
- [x] Client-side ZIP download with report HTML and manifest.
- [x] Browser print and Save as PDF.
- [ ] Worker-generated PDF and ZIP bundle files.
- [x] Code expiry, max downloads, lockout foundation and audit events.
- [x] Code reissue from the account.
- [x] Final report ready notification and email outbox without report content in email.
- [x] Test: wrong code, wrong passphrase, tampered ciphertext path and plaintext storage check.

### 3. Real worker API and Windows worker

- [x] Local worker claim endpoint with leases.
- [x] Local heartbeat endpoint.
- [x] Local batch event endpoint, idempotent by run and sequence.
- [x] Local control endpoint for cancel.
- [x] Local completion endpoint with cost, coverage and bundle id.
- [x] Local encrypted bundle upload endpoint.
- [x] Hashed worker tokens and token rejection.
- [x] Worker token routes reject browser sessions.
- [x] Lease expiry reset foundation.
- [x] Standalone Windows worker service client with NSSM runbook.
- [ ] Windows service installation on the production VM.
- [ ] Connect the real scanner, Chrome, nuclei and egress assignment. Concrete plan and order: section 3a below.
- [ ] Linux worker: run the full ten-lane swarm plus the Overseer on the controlled lab, confirm `rosterTier`/`state.overseer` and PROVEN/PARTIAL/REJECTED handling.
- [ ] Linux worker: run the report pipeline in the documented order (`evidence_build -> verify_claims -> report_ai -> verify_claims --copy --lang -> advisor -> report_kit_build -> bundle`) and refuse publication when the copy phase blocks.
- [ ] Ensure `overseer.json`, `verification.json` and the dossier travel only inside the encrypted bundle, never raw to storage or the web database.
- [ ] Kill the full process tree on cancel.
- [ ] Replace `DEMO_MODE` mock worker in production. Portal side done 2026-12-02: `DEMO_MODE` is ignored on a deployment that is not local (`src/lib/dev-flags.ts`), so the mock worker cannot start in production. Open: the real scan adapter in `worker/worker.mjs` (section 3a, steps 1 to 6).
- [x] End-to-end run through the standalone worker service with the mock scan adapter.
- [ ] Lease reassignment test under a killed worker. Portal side done 2026-12-02, against the worker API: `tests/api/runs-recovery.test.mjs` (a worker that stops answering loses the run, another worker takes it over, the first one is locked out, the customer pays once, and after three attempts the run fails at no charge). Open: the same test with a real worker process that is killed.
- [ ] Presigned object storage upload and worker rate limits. Partly done 2026-12-02: wrong worker tokens are rate limited per address (`src/lib/worker-auth.ts`). Open: object storage, and a request limit per worker.

#### 3a. The real scan adapter in the production worker (plan of 2026-12-10)

**Status 2026-12-10: steps 1 to 4 and 6 are implemented; step 5 is partial; the real end-to-end run on
an authorized target is still to do.** The worker was started against the local portal in real mode
(`HMW_SCAN_ADAPTER=swarm`, `HMW_SCAN_ENGINE=agent`, DeepSeek model) and is claiming runs (verified:
`POST /api/worker/claim` 200 every 5s, worker row ONLINE). No real scan was run in this step.

**Today.** `worker/worker.mjs` runs a mock: `runScan()` (line ~158) reports four hardcoded findings,
spends a fake 75% of the internal cap and sends no traffic (see `worker/README.md` and the comment at
the top of the file). Everything else in that file is real: claim, heartbeats, egress observation, stop
orders, the request log, AES-256-GCM sealing with RSA-OAEP, the encrypted upload and completion.
**The scan engine itself already exists** and runs end to end locally through `server.mjs`:
`runner.mjs` spawns `dsh headless --json`, meters real tokens and enforces the budget; `swarm.mjs` is
the ten-lane swarm with the in-run Overseer; the report pipeline (`evidence_build -> verify_claims ->
report_ai -> verify_claims --copy --lang -> advisor -> report_kit_build -> bundle`) produces the
sealed HTML. The work below connects the worker to that engine; it does not build a scanner.

Order matters: 1 and 2 first (a run must start and report), then 3 and 4 (money and stop correctness),
then 5 (egress and evidence), then 6 (the publishable report), then 7 (production runtime).

1. [x] **Adapter switch in `worker/worker.mjs`.** Done 2026-12-10: `HMW_SCAN_ADAPTER=swarm|mock`
   (swarm by default); the real adapter lives in `worker/scan-adapter.mjs` behind the same contract
   (`signal.aborted`, `state.wrapUp`, `report(progress)`, `userAgent`, `http.fetch`). The mock stays
   selectable: the test stack has no DSH and plays the worker API itself, and a local demo needs it.
   The mock reproduces today's behaviour exactly.
   *Acceptance:* `HMW_SCAN_ADAPTER=mock` reproduces today's behaviour; the real adapter is chosen on the
   worker host without changing the portal.
2. [x] **Start the real scan.** Done 2026-12-10: the adapter calls the engine with the claimed run's
   host, `mode` (`recon`/`pentest` from `Run.mode`), aggression, the premium model when
   `Run.premium` (`Run.requestedModel` is logged; the model itself follows the DSH profile), and the
   run's User-Agent. `HMW_SCAN_ENGINE=agent` uses `runner.startScan` (one DSH agent);
   `HMW_SCAN_ENGINE=swarm` uses `swarm.startSwarm` (ten lanes plus the Overseer). The EUR internal cap
   is converted to the engine's USD budget with `AI_USD_EUR_RATE`. Still to do: one real run on an
   authorized lab target (not run yet).
   *Acceptance:* a queued run on the lab starts a real swarm, board/agent events stream in, and real
   findings appear in the portal without the mock's canned list.
3. [x] **Report the AI block.** Done 2026-12-10: the adapter reports `tokens { input, output,
   cacheRead }`, `model` and `provider` in progress and complete, derived from the engine's real
   usage. `HMW_SCAN_MODEL`/`HMW_SCAN_PROVIDER` name the model; `DSH_PRICING_FILE` must match it
   (`pricing.deepseek.json` for a DeepSeek run). The old-meter vs token-cost currency caveat in
   `docs/COST-MODEL.md` still stands for the settlement and must be reconciled before changing any
   settlement rule.
   *Acceptance:* `/admin/costs` shows a real factor for the run and `Run.apiCostEurCents` is frozen;
   the settlement still charges what the customer was promised.
4. [x] **Honour the signals.** Done 2026-12-10: `signal.aborted` ends the scan through `stopScan(id)`
   (or `stopSwarm`), which kills the whole DSH process tree; `state.wrapUp` does the same when the
   portal says the budget is spent; the adapter stops reporting at once and still reads the final
   files. Covered by the offline adapter tests; a real-process stop test is still open.
   *Acceptance:* a stop order ends traffic within the documented ten minutes and the run page shows the
   metered charge; `tests/api/runs-stop.test.mjs` passes with a real worker process.
5. [ ] **Egress and evidence.** Partly done 2026-12-10: `probe.mjs` appends one request-log row per
   probe when `HMW_REQUEST_LOG` is set (query string stripped, no bodies/headers), and the adapter
   points it at the run's log. Open: Chrome and nuclei traffic is not in that log yet, and the live
   egress tunnel (`docs/EGRESS-PLAN.md`) is not wired on this machine; the local test uses the
   `HMW_EGRESS_IP` override.
   *Acceptance:* `probe.mjs`, Chrome and nuclei all show the pool address
   (`infra/egress/README.md`); the request log has one row per request and no bodies, headers or query
   strings; `tests/api/request-log.test.mjs` covers the real traffic shape.
6. [x] **Replace the mock report with the real pipeline.** Done 2026-12-10: `worker/report-pipeline.mjs`
   runs the seven steps in order and fails closed (a blocked step or a `copy.publishable !== true`
   gives `INCONCLUSIVE` for staff review; `--force` is never passed). The worker seals and uploads
   only a published report. Still to do: one real build on a real scan dir.
   *Acceptance:* a lab run publishes only after the copy gate passes, `--force` is never used by the
   worker, and the sealed report opens in the portal.
7. [ ] **Production runtime.** Chrome, nuclei with templates, the DSH CLI/headless host, the DeepSeek
   key and the OrcaRouter key on the worker image; then the Linux worker validation of the same path
   (`docs/LINUX-WORKER.md`, `docs/LINUX-SERVER-TODO.md`). Partly done 2026-12-10:
   `scripts/install-worker-ubuntu.sh` (with `--check`), `deploy/hmw-worker.service` and
   `deploy/worker.env.example` install Node 24, DSH, nuclei + templates and Chromium on a clean
   Ubuntu host and verify them; the model keys, worker registration and the soak remain. The nuclei
   command in `prompts/pentest.md` now works on Linux (PATH + `$HMW_NUCLEI_TEMPLATES`) as well as on
   the legacy Windows worker.
   *Acceptance:* the full-tier soak (ten agents plus Chromium/nuclei) passes with RAM, CPU and rate
   limit headroom, and a full report is produced and published from the worker host.

**Dependencies.** Steps 1 to 4 are testable on the local stack (`server.mjs` plus the test stack);
step 5 needs the egress tunnel (`docs/EGRESS-PLAN.md`); step 6 needs the DeepSeek key on the worker;
step 7 needs the Windows/Linux worker host (`docs/WINDOWS-VM.md`, `docs/LINUX-WORKER.md`). Keep the
mock adapter in the repository for local demos and the test stack; it is also the fallback that proves
the worker API without DSH.
**Risk.** The adapter runs the same runtime as the local server, so the two paths can drift. Keep the
adapter thin: start the run, forward signals, map usage, hand the report to the existing sealing code,
and let `runner.mjs`/`swarm.mjs` stay the single place that knows how to scan.

### 4. Live egress and proxy pool

- [ ] Procure the approved static `/28` IPv4 range.
- [ ] Provider AUP review and abuse contact.
- [ ] LeaseWeb: no bespoke written confirmation available (compliance advisory only, 2026-12-02). Record the binding-policy interpretation + legal sign-off (AUP 5.4(xv), `docs/PROVIDER-AUP-LEASEWEB.md`) and monitor all `leaseweb.com` abuse senders (`noreply_abuse@nl.leaseweb.com`, `abusedesk@global.leaseweb.com`; subject to change).
- [ ] Abuse response runbook and 24/7 abuse desk live before scan traffic (`docs/ABUSE-RESPONSE.md`); provider deadlines differ per notice and can be shorter than 24h; there is no dedicated escalation contact. Portal tooling done 2026-12-02: the abuse desk at `/admin/abuse` (tickets with deadlines, find the run by source address and time, the authorization record, stop orders, holds, quarantine, exports), the public `/abuse` page and `/.well-known/security.txt`. Open: the monitored mailbox, the phone number and the people behind them.
- [ ] Reverse DNS / PTR records.
- [ ] WireGuard egress gateway.
- [ ] nftables SNAT and fail-closed policy.
- [ ] No open proxy listener.
- [ ] Verify outbound IP for every assignment. Portal side done 2026-12-02: a heartbeat that reports another source address than the assigned one ends the run as failed, at no charge (`heartbeatRun()` in `src/lib/worker-service.ts`). It depends on the worker reporting the address it observed.
- [ ] Gateway metrics exporter into `EgressMetric`.
- [ ] Real active assignments per run and worker. Portal side done 2026-12-02: every claim writes an `EgressAssignment` for the run and the worker, and the row is released when the attempt ends. A worker without a source address inside an active, unquarantined range gets no run. Open: the live gateway behind it.
- [x] Admin quarantine and release actions with audit. Done 2026-12-02: per range and per address on `/admin/egress` (`src/app/admin/egress/actions.ts`, `src/app/admin/egress/quarantine.ts`), also from an abuse ticket. Each needs a written reason and writes an audit row. A quarantined address or range is never handed to a run.
- [ ] Replace the seeded demo pool with live data. Since 2026-12-02 a range is added and edited on `/admin/egress`. The seeded demo range is a documentation range and is never shown to a customer or on `/abuse`.
- [ ] Alert on pool down, range change or unexpected egress IP.

### 5. Production auth and email

- [ ] Verify the Resend sending domain.
- [ ] Magic-link sign-in with production sender. Code done 2026-12-02: the link is sent by the app's own sender, lasts 30 minutes, works once and opens a confirmation page (`src/auth.ts`, `src/lib/email-sender.ts`, `src/app/login/confirm`). Open: `RESEND_API_KEY`, the verified sending domain, and a sign-in on production.
- [x] Email outbox sender, retry and admin flush.
- [x] Bounce handling and suppression list. Done 2026-12-02: `EmailSuppression`, the Resend webhook at `/api/webhooks/resend` (`email.bounced`, `email.complained`, `email.failed`) and the list on `/admin/email`. It works once `RESEND_WEBHOOK_SECRET` is set and the webhook is registered in Resend.
- [x] Work-email verification codes through the outbox.
- [x] Final report code email.
- [x] Turn off `ALLOW_DEV_LOGIN`, `ALLOW_DEV_ADMIN`, `ALLOW_DEV_PAYMENTS`, `ALLOW_DEV_EMAIL` and `ALLOW_DEV_VERIFICATION`. Done in code 2026-12-02: every development switch is read through `devFlag()` (`src/lib/dev-flags.ts`) and is ignored on a deployment that is not local, whatever the environment says. The app logs ignored switches at startup and the admin console shows them. Still set them to 0 in the production environment.
- [x] Remove or protect the local dev-login routes in production. Done 2026-12-02: `/dev-login`, `/api/dev/login` and `/api/dev/logout` answer 404 unless the dev admin is enabled on a local deployment (`src/lib/dev-admin.ts`), and the dev sign-in provider is only registered there (`src/auth.ts`).
- [x] Test sign-in, sign-out and session expiry. Done 2026-12-02 against the local stack with a fake Resend server: `tests/api/mail-signin.test.mjs` and `tests/e2e/mail-signin.spec.mjs`. Not tested yet with the production sender.

### 6. Stripe production

- [ ] Live Stripe keys in the secret manager. Note: the app needs `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, both. There is no publishable key any more.
- [ ] Create or verify the top-up product and prices. Not needed with the code as it is: the amount travels inline with each Checkout Session (`buildCheckoutParams()` in `src/lib/stripe-core.ts`), so no product or price has to exist in Stripe.
- [ ] Register the production webhook URL. The events to register are listed in `apps/web/.env.example` and `deploy/README.md`.
- [ ] Test checkout success, cancel and duplicate webhook. Done 2026-12-02 against a fake Stripe server (`tests/api/money-topup.test.mjs`, `tests/api/money-webhook.test.mjs`, `tests/e2e/money-wallet.spec.mjs`). Open: the same against Stripe test mode.
- [x] Test ledger credit exactly once. Done 2026-12-02: a payment moves from pending to paid once, under the wallet lock (`creditPayment()` in `src/lib/wallet.ts`). Tested with repeated and simultaneous webhooks in `tests/api/money-webhook.test.mjs` and `tests/api/money-topup.test.mjs`.
- [x] Handle payment failure and abandoned checkout. Done 2026-12-02: failed and expired sessions close the payment, a customer who cancels closes the session at Stripe, and the `credits` job asks Stripe about payments that are still pending a day later (`src/lib/stripe-payments.ts`).
- [x] Define refund and chargeback handling. Done 2026-12-02 in code: staff refund unused credit of a top-up from `/admin/payments`, a refund made at Stripe takes the credit back, a refund that fails later returns it and lands in a staff queue, a card dispute takes the credit out and a won dispute returns it (`src/lib/wallet.ts`, `src/lib/stripe-payments.ts`). The refund policy text for customers is a separate, legal item.
- [ ] Add invoice and receipt references. Partly done 2026-12-02: the receipt link Stripe sends is stored with the payment (`Payment.invoiceUrl`). Open: invoices and tax.
- [ ] Confirm no internal cost or markup leaks to customer receipts. Checked in code 2026-12-02: the Checkout line item carries a product name and the 42-day rule, nothing else. Open: look at a real Stripe receipt.

### 7. Security and ownership hardening

- [x] DNS verification resolves only to public IPs. Done 2026-12-02: `resolvePublic()` in `src/lib/verification-net.ts` with the address rules in `src/lib/verification-core.ts`.
- [ ] Block private, loopback, link-local, metadata and internal targets. Mostly done 2026-12-02: IP addresses, internal names, `.gov` and `.mil` zones and public suffixes are refused when a domain is added, and a host that resolves to a non-public address is refused then, at every DNS, file or meta check and when a mailbox code is requested (`checkHost()`, `isPublicAddress()`). Open: for a domain that was proven by role mailbox or signed authorization the portal does not resolve the host again when a run starts, so a DNS change after verification is not noticed by the portal. The worker or the egress gateway has to refuse non-public destinations as well.
- [x] HTTP verification follows limited redirects and blocks private destinations. Done 2026-12-02: `fetchHttps()` follows at most three redirects, only to the same host or its `www` form, over HTTPS with a valid certificate, and resolves and checks every hop.
- [x] Work-email code attempt limits and resend limits. Done 2026-12-02: five wrong tries lock a code, five codes per domain per hour, ten per host per day across accounts (`src/lib/verification.ts`). The code goes to a role mailbox only.
- [x] Re-check ownership at run start, not only at creation. Done 2026-12-02: `recheckOwnership()` runs when a worker claims the run. A lost proof parks the run and the customer is mailed (`src/lib/worker-service.ts`, `src/lib/run-lifecycle.ts`).
- [x] Rate limit top-up, verification, assessment, report key and report access.
- [ ] CSRF and same-site cookie review.
- [x] IDOR tests on runs, domains, reports and admin pages. Done 2026-12-02: `tests/api/admin-access.test.mjs` asks every admin route signed out, as a customer and with a forged partial-render request. Other accounts' runs, domains, keys, reports and payments are covered in `tests/api/runs-queue.test.mjs`, `runs-stop.test.mjs`, `verify-email.test.mjs`, `sealed-key.test.mjs`, `sealed-delivery.test.mjs`, `sealed-reissue.test.mjs` and `money-topup.test.mjs`.
- [ ] Escape target-controlled evidence everywhere, including decrypted report HTML. Portal side done 2026-12-02: the decrypted report is shown and printed in a sandboxed frame with a content security policy in front of it (`src/app/delivery/_lib/report-crypto.ts`, tested with hostile HTML in `tests/e2e/sealed-delivery.spec.mjs`), the portal keeps only title, severity, status and endpoint of a finding and renders them as text, and mail escapes every value. Open: the same check on the report builder.
- [x] Admin RBAC and audit coverage review. Done 2026-12-02: every admin page, action and route calls `requireAdmin()` itself, the role follows `ADMIN_EMAILS` on every request and every staff action writes an audit row (`src/lib/authz.ts`, `src/lib/audit.ts`, `tests/api/admin-access.test.mjs`).
- [ ] Secret rotation checklist and no secrets in logs.
- [ ] Abuse detection and a manual stop button. The manual stop is done 2026-12-02: stop a run, stop every run on an egress address, and holds, from `/admin/runs` and `/admin/abuse`. Open: automatic detection.
- [ ] Authorization, AUP, privacy policy and DPA text.

### 8. Production infrastructure and backups

- [ ] Deploy the web app to the Linux droplet. Runbook for the LeaseWeb R730XD (2026-12-07): `docs/deepseek/GO-LIVE-SERVER.md`; day-of checklist: `docs/deepseek/DEPLOY-DAY-CHECKLIST.md`. Tomorrow is the portal preview only: Stripe empty, no worker, no scan traffic.
- [x] Production Dockerfile and Docker Compose stack.
- [x] Caddy TLS and security headers configuration.
- [x] Standalone server verified locally.
- [x] Managed or hardened MariaDB with daily backups.
- [x] Database backup script for the Compose stack.
- [ ] Object storage bucket for ciphertext only.
- [ ] Cloudflare WAF, TLS and tunnel or proxy.
- [ ] PM2 or systemd with one web instance.
- [ ] Error tracking and structured logs.
- [ ] Uptime and queue-depth monitoring.
- [ ] Restore drill from a database backup.
- [ ] Retention and deletion jobs for reports, codes and logs. Partly done 2026-12-02: the `retention` job removes delivery codes that expired or were locked more than 90 days ago, the `email` job removes mail bodies once sent and trims the mail log after `EMAIL_LOG_RETENTION_DAYS`, and both run inside the app (`src/lib/scheduler.ts`). Open: reports are never deleted by a job and there is no deletion tool. The audit log and abuse tickets are never removed by code: a closed ticket shows the earliest date it may be removed, two years after it was resolved.
- [ ] Staging environment separate from production.

## P1: pilot hardening

### 9. Wallet and billing correctness

Done 2026-12-02 in `src/lib/wallet.ts` and `src/lib/pricing.ts`, with tests in `tests/unit/money-*.test.mjs` and `tests/api/money-*.test.mjs`:

- [x] Consume credit lots FIFO. The lot that expires first is used first (`planLotConsumption()`).
- [x] Expire credit lots with a scheduled job. The `credits` job runs hourly inside the app. Credit that is held for an open run does not expire. Reminders go out on day 30 and day 38.
- [x] Release unused hold on partial and failed runs. `settleRun()` releases the whole hold and charges in one transaction, for every way a run can end.
- [x] Charge only actual usage. `min(cap, ceil(internal cost x 12.5))`. A charge sent by the worker is ignored.
- [x] Clean-result credit with the $15 fee. We keep `min(charge, $15)` and credit the rest. A credit above $250 waits for a staff decision on `/admin/payments`.
- [x] Refund flow for failed, cancelled and abuse cases. Failed and inconclusive runs cost nothing, a cancelled run is charged for the work done, and a stop for an abuse complaint without a valid authorization on file costs nothing. Unused credit of a top-up can be refunded to the card from `/admin/payments`.
- [x] Ledger invariants and reconciliation report. Every ledger row moves the available amount by exactly its own amount. `walletBooks()` lists wallets that do not add up, and `/admin/payments` shows that list.
- [x] Prevent double spend under concurrent run creation. Every mutation locks the wallet row first (`SELECT ... FOR UPDATE`), and a second click within 30 seconds does not queue a second run.

### 10. Queue and run controls

- [x] Queue ETA and position. Done 2026-12-02: first in, first out, with a position and an estimated start window on the run page (`src/lib/queue.ts`, `etaWindow()` in `src/lib/assessments.ts`).
- [x] Admin cancel with hold release and actual-use charge.
- [x] Customer cancel request. Done 2026-12-02: a waiting run ends at once and costs nothing, a run that is being worked on gets a stop order and is charged for the work done (`cancelAssessmentAction`, `stopRun()` in `src/lib/run-lifecycle.ts`).
- [x] Worker fleet status page.
- [x] Retry policy for transient worker failures. Done 2026-12-02: a run that loses its worker goes back into the queue and is tried at most 3 times, then it fails at no charge. The interrupted attempt is not charged.
- [x] Run timeouts and stall detection. Done 2026-12-02: a time limit per budget band (`DURATION_BANDS` in `src/lib/assessments.ts`) and a stop after `RUN_STALL_MINUTES` without progress, both enforced by the `runs` job.
- [x] Abuse hold before a run starts. Done 2026-12-02: a hold on a run, a customer or a host keeps runs away from workers until staff release or reject it (`placeHold()`, `resolveHold()`, `/admin/abuse/holds`).

### 11. Testing

The portal tests were written on 2026-12-02 and live in `apps/web/tests` (see its README for how to run them):

- [x] Unit tests for wallet, ledger, briefing cadence, verification hashing and permissions. `tests/unit/money-*.test.mjs`, `runs-assessments.test.mjs`, `verify-core.test.mjs`, `admin-dev-admin.test.mjs`, `dev-flags.test.mjs`.
- [x] Playwright E2E: sign in, top up, verify, queue, complete, deliver, decrypt. One spec per area (`tests/e2e/mail-signin`, `money-wallet`, `verify-domains`, `runs-customer`, `sealed-delivery`) and the whole journey in `tests/e2e/customer-journey.spec.mjs` (20 steps, from sign-up by magic link to the settled wallet, plus the unhappy paths). The staff side has its own story in `tests/e2e/admin-journey.spec.mjs`.
- [ ] Authorization tests for every customer and admin route. Done for every admin route (`tests/api/admin-access.test.mjs`). The customer routes are tested per area, not from one list of all routes.
- [x] Worker API contract tests. `tests/api/runs-worker-api.test.mjs`, with `runs-queue`, `runs-recovery`, `runs-stop` and `runs-gates` for the lifecycle.
- [ ] `node overseer-selftest.mjs` and `node swarm-gate-selftest.mjs` (0 failed) and `node --check` on all scan/report scripts in CI and on the worker checkout.
- [ ] Two-gate fixture: copy-blocked content exits 1, clean content exits 0, builder refuses without `--force`, and no unearned `HMW{...}` appears in the built report.
- [ ] Roster-tier and capacity tests (core/standard/full across $5/$10/$20/$500) plus dynamic share sums.
- [ ] Content masking test: an injected unearned HMW flag never appears in a customer report.
- [ ] Linux worker gate smoke test: claims + copy phases and builder refusal before switching production traffic.
- [x] XSS test with hostile target evidence. Done 2026-12-02 for the portal: a report made of hostile HTML runs, loads and submits nothing in the preview and in the print copy (`tests/e2e/sealed-delivery.spec.mjs`), and swarm notes and findings a worker sends are shown as plain text (`tests/api/runs-worker-api.test.mjs`). The report builder has its own item under security.
- [ ] Load test for SSE and 50 concurrent viewers. Note: the run page polls every few seconds, SSE was not built. The load test is still open.
- [ ] Crash test: kill worker mid-run, verify no double charge and no plaintext. Portal side done 2026-12-02 in `tests/api/runs-recovery.test.mjs`: a worker that dies mid-run or after the upload, one charge, the half-finished bundle dropped. Open: the test with a real worker process, and the check for plaintext on the worker.

### 12. UX and accessibility

- [ ] Mobile pass on every customer page.
- [ ] Keyboard pass on Swarm thinking, forms and delivery.
- [ ] Empty, loading and error states.
- [ ] Report history and reissue code in the account. Partly done 2026-12-02: "Email me a new code" is on the run page, in the final report card (`src/components/portal/final-report-card.tsx`). There is no separate report history: finished runs are listed on `/assessments`.
- [ ] Redacted proof preview decision.
- [ ] Clear run cancellation and refund messaging.
- [ ] Contrast and focus-state audit.

### 13. Report quality

- [ ] DeepSeek output schema validation.
- [ ] Prompt-injection defense for target-controlled text.
- [ ] Sample review of 10 reports.
- [ ] Full-tier (10-lane) report review after Linux validation: check roster tier, Overseer counts and that only approved findings are shown.
- [ ] Evidence-to-finding matching review.
- [ ] Cost cap per report.
- [ ] Fallback when the model returns invalid JSON.
- [x] Sealed bundle hash shown in the customer UI. Done 2026-12-02: the SHA-256 of the sealed bundle is on the run page (final report card) and on the delivery page after decryption.
- [ ] Surface Overseer verdicts, penalties and terminated agents in the SaaS portal and the local swarm UI (today only the report "Tweede mening" line shows the counts).

## P2: after launch

- [ ] Team accounts and multiple users.
- [ ] Scheduled recurring assessments.
- [ ] API access for customers.
- [ ] Multilingual report delivery.
- [ ] More granular agent activity and proof preview.
- [x] Referral program (built 2026-12-14, `docs/REFERRAL-PLAN.md`): admin adds a referrer by
      **name and e-mail** and generates **referral link(s)** (`/r/<code>`); a new account is attributed
      from the link, and each paid run writes a fee line at 20% of net received revenue (clean runs:
      20% of the clean fee kept; clean fees raised to EUR 50/125/275 and EUR 100/170/390). Admin
      overview with clicks, sign-ups, paid runs, net revenue, fee due, payout status and CSV; link and
      payout mails; referral terms, cookie statement and privacy updated. Follow-ups: automatic void
      when a charge is refunded or a clean credit is declined; the referral terms need a lawyer's
      review before launch.
- [ ] Analytics dashboard for the customer.
- [ ] Automated retest of fixed findings.
- [ ] Customer data-leak check (C of `docs/INTEL-PLAN.md`): paid HIBP/vendor lookup of the customer's
      proven addresses, shown as advisory context. Needs the vendor and DPA decision first, plus
      consent, retention and a spend cap; not advertised before that.

## Critical path

1. Final report bundle and 48-hour delivery.
2. Real worker API and Windows/Linux worker, including the ten-lane swarm and the two-gate report pipeline (the adapter plan: section 3a).
3. Live egress pool and gateway.
4. Production auth, email, Stripe and object storage.
5. Security, legal and backup readiness.
6. One paid pilot run with full evidence and delivery.

## Definition of launched

A new customer can:

1. Sign in with a magic link.
2. Top up with a live card.
3. Verify a domain they own.
4. Choose a tier and budget.
5. Have a real worker run the assessment through the live egress pool.
6. Receive start and briefing notifications.
7. Receive a report whose findings passed the in-run Overseer and the deterministic copy gate, with no unproven claim published.
8. Receive a 48-hour code.
9. Download and decrypt the sealed final report.
10. Get correct ledger settlement and a refund if the run fails.
11. Contact support with no staff access to plaintext report content.
