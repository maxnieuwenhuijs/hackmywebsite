# Next.js customer portal plan

Status: proposed 2026-11-04. Supersedes the zero-dependency Node portal for the hosted product.
Companion docs: `docs/HOSTING-PLAN.md`, `docs/WINDOWS-VM.md`, `docs/REPORT-DELIVERY.md`.

## Status on 2026-12-02

This document is the original plan. The portal now exists in `apps/web`, and several parts were built differently from the plan below. Where the two differ, the code is the source of truth, described in `apps/web/README.md` (the app as it is), `docs/WORKER-API.md` (the worker contract) and `apps/web/tests/CONTRACT.md` (the decisions, D1 to D27). Each section below that differs has a short status note. Paths in the table are relative to `apps/web`.

| Part of this plan | Status | Where |
|---|---|---|
| Sign-in (section 7) | Built: a magic link and a code from the app's own sender, a confirmation page, JWT sessions that end without activity and that sign-out revokes | `src/auth.ts`, `src/app/login`, `src/lib/email-sender.ts` |
| Ownership verification (section 7) | Built: five methods, one immutable proof per verification, a re-check when a worker claims the run | `src/lib/verification*.ts`, `src/app/(portal)/domains`, `src/app/admin/verifications` |
| Wallet, pricing and Stripe (section 8) | Built, without tax handling and invoices | `src/lib/wallet.ts`, `src/lib/pricing.ts`, `src/lib/stripe-payments.ts`, `src/app/api/webhooks/stripe` |
| Queue and worker API (section 9) | Built, with a different shape | `src/lib/queue.ts`, `src/lib/run-lifecycle.ts`, `src/lib/worker-service.ts`, `src/app/api/worker`, `docs/WORKER-API.md` |
| Live updates (section 10) | Built as polling, not SSE | `src/app/api/assessments/[id]/events`, `src/components/portal/swarm-thinking.tsx` |
| Report delivery (section 11) | Built for one sealed HTML document per run | `src/lib/report-bundle.ts`, `src/lib/report-delivery.ts`, `src/app/delivery` |
| Mail | Built: outbox with retries, suppression list, Resend webhook | `src/lib/email-sender.ts`, `src/app/api/webhooks/resend`, `src/app/admin/email` |
| Admin area (section 5) | Built, with an abuse desk that this plan did not have | `src/app/admin`, `src/lib/authz.ts`, `src/lib/abuse.ts` |
| Background jobs (the cron routes of section 5) | Built as timers inside the app process, also callable over HTTP | `src/lib/scheduler.ts`, `src/app/api/internal/jobs` |
| Tests (section 15) | Unit, API and browser tests against a local stack | `tests/` |
| Hosting (section 12) | A Docker Compose stack with Caddy exists in `deploy/`. The hosting choices in this document are unchanged | `../../deploy` |

The local setup and the Compose stack run MariaDB 11 (`mariadb:11`); the Prisma datasource provider is `mysql`. The web image is built on Node 22 (`apps/web/Dockerfile`).

Not built: the `apps/worker` and `packages/shared` layout of section 4, SSE and Redis, object storage, Stripe Tax and invoices, a language choice in the run form, and an admin cost overview (the run file in the console shows the internal cost of one run). The app has no second factor for staff, and nothing in `deploy/` sets up Cloudflare Access.

## 1. Decision

Build the hosted customer portal as a **self-hosted Next.js 16 application on our own Linux droplet**, with the scan worker on a **self-hosted Windows VM**.

- Web: Next.js 16.2.0 App Router, TypeScript, Tailwind CSS v4, React 19.
- Data: Prisma 7.5.0 + MySQL 8.0.
- Auth: Auth.js v5 with the Prisma adapter and email magic links (Resend).
- Payments: Stripe Checkout + webhook; wallet and ledger in our database.
- Reports: generated on the Windows worker, encrypted to the customer's public key, stored as ciphertext; the web app never receives report plaintext.
- Model: scan-agent inference uses OrcaRouter as an API. Report copy generation uses the DeepSeek API directly (`report_ai.mjs`). There is no GPU in our infrastructure.
- Hosting: our own small Linux droplet (DigitalOcean or equivalent), Node 24, MySQL 8, PM2 or systemd, Cloudflare Tunnel/WAF. Not Vercel for the MVP because of long-lived SSE, worker APIs and database control; revisit later.

The current `server.mjs` portal stays as the owner's local debugging tool until the Next.js app reaches parity.

## 2. Why split web and worker

- The scanner must run on Windows (DSH); the portal should not.
- The worker has no customer database, no Stripe secret, no report private key, no customer session. A compromise of the scanner host does not expose customer accounts or payments.
- The web app stores only ciphertext for reports, so support cannot read them.
- The worker is disposable and can be rebuilt from an image without losing the queue, wallet or delivered reports.
- Next.js on Linux is standard, cheap and easier to operate than a Windows web host.

## 3. Architecture

```
Browser
  -> Cloudflare
     -> Next.js web app (Linux droplet, Node 24, MySQL 8)
        - Auth.js, wallet, Stripe, domains, queue, SSE, delivery, admin
        - stores: MySQL, encrypted report bundles (Spaces or local disk)
     <- worker API (outbound HTTPS from the Windows VM)
        -> Windows worker VM
           - claims jobs, runs DSH agents, generates report, encrypts bundle
           - no customer DB, no customer private keys, no Stripe
           - uploads ciphertext only, then deletes plaintext
```

The web app is the source of truth. The worker never talks to MySQL directly.

## 4. Repository layout

Target monorepo:

```
vaultscan/
  apps/
    web/                 Next.js portal
    worker/              Windows scan worker (runner, swarm, report, upload)
  packages/
    shared/              types, pricing, findings schema, crypto envelope, validation
  docs/
  prisma/                schema and migrations for the web app
```

Interim during P0: keep the current worker files at the repo root so the live local portal keeps working. Create `apps/web` first; move the worker into `apps/worker` after the crash-safe work and the live run are finished.

## 5. Web app structure

```
apps/web/
  src/app/
    page.tsx                          marketing and pricing
    (auth)/login/page.tsx             magic-link sign-in
    (auth)/verify/page.tsx
    dashboard/page.tsx                wallet, active runs, reports
    domains/page.tsx                  add and verify a domain
    runs/page.tsx                     archive with status and queue position
    runs/[id]/page.tsx                run detail, live progress, report delivery
    runs/new/page.tsx                 target, budget, mode, language wizard
    wallet/page.tsx                   balance, credit lots, expiry, top-up
    wallet/ledger/page.tsx
    invoices/page.tsx
    settings/page.tsx                 profile, report passphrase, key rotation
    delivery/[token]/page.tsx         public 48h code download and browser decrypt
    admin/page.tsx                    queue, workers, verification review
    admin/runs/[id]/page.tsx          metadata only, no report content
    admin/workers/page.tsx
    admin/refunds/page.tsx
    admin/costs/page.tsx              internal cost vs charge, margin
    api/auth/[...nextauth]/route.ts
    api/runs/route.ts
    api/runs/[id]/route.ts
    api/runs/[id]/stream/route.ts     SSE
    api/runs/[id]/cancel/route.ts
    api/domains/route.ts
    api/domains/[id]/verify/route.ts
    api/payments/checkout/route.ts
    api/payments/webhook/route.ts
    api/delivery/[id]/route.ts
    api/delivery/[id]/download/route.ts
    api/worker/claim/route.ts
    api/worker/heartbeat/route.ts
    api/worker/runs/[id]/events/route.ts
    api/worker/runs/[id]/upload/route.ts
    api/worker/runs/[id]/complete/route.ts
    api/worker/runs/[id]/control/route.ts
    api/cron/expire-credits/route.ts
    api/cron/reconcile-runs/route.ts
  src/components/                     shared UI, forms, tables, charts
  src/lib/
    db.ts, auth.ts, stripe.ts, mail.ts, pricing.ts, queue.ts,
    verification.ts, crypto.ts, ratelimit.ts, audit.ts, sse.ts
  prisma/schema.prisma
  next.config.ts
  package.json
```

Status: built with other route names. The customer area is the `(portal)` route group: `/dashboard`, `/assessments`, `/assessments/new`, `/assessments/[id]`, `/domains`, `/wallet`, `/report-key` and `/notifications`. Sign-in is `/login` and `/login/confirm`. Delivery is `/delivery/[token]` with `POST /api/delivery/[token]`. The admin area is `/admin` with `abuse`, `runs`, `customers`, `verifications`, `payments`, `email`, `workers`, `egress` and `audit`. A top-up is a server action on `/wallet` plus `POST /api/webhooks/stripe`. The worker routes are in `docs/WORKER-API.md`. The cron routes became `POST /api/internal/jobs/[name]`. There are no `invoices`, `settings`, `wallet/ledger`, `admin/refunds` or `admin/costs` pages: the ledger is part of `/wallet`, refunds are part of `/admin/payments` and the report passphrase is on `/report-key`.

Conventions follow the existing Next.js/Prisma/Tailwind rules: params are Promises in Next 16, Tailwind v4 uses `@theme` in `globals.css` and no `tailwind.config.ts`, Prisma client is generated and imported from the generated path, no em dashes in user-facing copy, no emoji, border radius from the brand scale.

## 6. Data model (Prisma / MySQL)

Auth.js: `User`, `Account`, `Session`, `VerificationToken`.
Portal:
- `Domain(id, userId, hostname, status, verifiedAt, expiresAt, method, evidenceJson)`
- `DomainVerification(id, domainId, token, method, expiresAt, usedAt, ip, userAgent)`
- `Wallet(id, userId, currency, balanceCents, updatedAt)`
- `CreditLot(id, userId, cents, remainingCents, expiresAt, source, createdAt)`
- `LedgerEntry(id, userId, runId?, kind, amountCents, balanceAfterCents, metaJson, createdAt)`
- `Payment(id, userId, provider, providerId, amountCents, status, invoiceUrl, rawJson, createdAt)`
- `Refund(id, userId, paymentId?, runId?, amountCents, reason, status, createdAt)`
- `UserKey(id, userId, keyId, publicKeySpki, encryptedPrivateKey?, kdfSalt, kdfIters, createdAt, revokedAt)`
- `Run(id, userId, domainId, url, host, mode, engine, status, customerBudgetCents, internalCapCents, internalCostCents, chargedCents, cleanCert, language, queuedAt, startedAt, finishedAt, workerId, leaseExpiresAt, heartbeatAt, cancelRequested, error)`
- `RunAgent(id, runId, agentId, role, round, retry, status, steps, internalCostCents, findingsCount, survived, error)`
- `RunEvent(id, runId, seq, type, payloadJson, createdAt)` (metadata only; no report plaintext)
- `ReportBundle(id, runId, keyId, storageKey, envelopeJson, sha256, bytes, createdAt, plaintextDeletedAt)`
- `DeliveryCode(id, bundleId, userId, codeHmac, tokenHash, expiresAt, maxDownloads, downloads, attempts, lockedAt, createdAt, lastUsedAt)`
- `Worker(id, name, tokenHash, status, lastSeenAt, version, capabilitiesJson)`
- `AuditLog(id, actor, action, target, metaJson, ip, userAgent, createdAt)`
- `AbuseFlag(id, runId, userId, reason, status, createdAt)`
- `Setting(key, valueJson)`

Money is integer cents. Every wallet change writes a ledger row. Report content is not stored in MySQL; only the encrypted bundle reference and hash.

Status: the schema as built is `apps/web/prisma/schema.prisma`. Models added since this list: `OwnershipProof`, `RunAuthorization`, `AbuseTicket`, `EgressIpState`, `EmailSuppression`, `EmailOutbox`, `Notification`, `RunBriefing`, `DeliveryEvent`, `EgressPool`, `EgressAssignment`, `EgressMetric` and `SignInCode`. Fields added: `User.sessionsValidFrom`, `Session.lastSeenAt`, `Wallet.heldCents`, `UserKey.rotatedFrom`, `Payment.paymentIntentId`, `CreditLot.paymentId`, `Run.attempts`, `Run.stopRequestedAt`, `Run.stopReason`, `Run.stopActor` and the hold fields on `AbuseFlag`. The portal does store what it shows live for a run: per finding the title, severity, status and endpoint (`cleanFindings()` in `src/lib/assessments.ts` drops every other field a worker sends), the briefings, and the swarm notes a worker sends as events. The final report is stored as ciphertext only.

## 7. Auth and ownership verification

- Auth.js email provider (Resend) with single-use magic links; JWT sessions (not database sessions, as first planned) that are checked against the account on every request, end after 60 minutes without activity (staff 30) and 24 hours after the sign-in at the latest (staff 12), and are all revoked by a sign-out (`User.sessionsValidFrom`); secure, HttpOnly cookies; `AUTH_SECRET` in env. The link is sent by the app's own sender, is valid 30 minutes and opens a confirmation page: the session starts when the button there is pressed (`src/auth.ts`, `src/app/login/confirm`). The same mail carries a six-digit code to type on the login page instead (`src/lib/sign-in-code.ts`).
- Role `ADMIN` for staff; admin routes also behind Cloudflare Access and 2FA. In the code the role follows `ADMIN_EMAILS` on every request, and every admin page, action and route calls `requireAdmin()` itself (`src/lib/authz.ts`).
- Domain verification methods: DNS TXT `_hackmywebsite.<domain>`, HTTP file `/.well-known/hackmywebsite-verification.txt`, meta tag, a code mailed to one role mailbox at the exact host (`admin`, `administrator`, `hostmaster`, `postmaster`, `webmaster`, `security` or `abuse`), or a signed authorization that staff review. Mail to a WHOIS registrant was planned here and is not built.
- The value to publish is stable per domain and does not expire (the planned token TTL of 7 days is gone); a mailbox code lasts 15 minutes. Verification valid 90 days, checked when a run is queued and again, live, when a worker claims it; DNS must resolve only to public IPs; block private, loopback, link-local, metadata, `.gov`, `.mil` by default; IP-literal targets are refused (the plan said manual review).
- All verification evidence stored in `DomainVerification` with IP, UA, method and timestamp. Every successful verification also writes one immutable `OwnershipProof`.
- Run creation fails closed if the domain is unverified or expired. Whether the host resolves to public addresses only is checked when the domain is added, at every DNS, file or meta check, when a mailbox code is requested and, for DNS, file and meta proofs, again when a worker claims the run. For role-mailbox and signed-authorization proofs the claim-time check looks at status and expiry only and does not resolve the host again.

## 8. Wallet, pricing, payments

- Stripe Checkout for top-ups; minimum $50 (and at most $100,000 per top-up); metadata `kind=hmw_topup`, `paymentId`, `userId` and `topupCents`; success/cancel URLs.
- Webhook `checkout.session.completed` is idempotent and creates a credit lot plus ledger row. As built it is idempotent through our own `Payment` row, which moves from `PENDING` to `PAID` exactly once under the wallet lock, not by event id.
- `internalCap = customerBudget / 12.5`; the worker enforces the cap; the web settles after completion.
- Dirty run: charge = min(cap, ceil(cost × 12.5)). Clean run: keep min(charge, $15) and credit back the rest; a credit above $250 waits for a staff decision. Failed and inconclusive: full release. See `docs/HOSTING-PLAN.md`.
- Credit lots expire after 42 days; active holds and queued runs pause expiry; reminders at day 30 and 38; an hourly job inside the app process (`credits` in `src/lib/scheduler.ts`), not a daily cron.
- VAT: prices ex-VAT; Stripe Tax; EU VAT ID validation and reverse charge; 21% NL otherwise; invoices stored. Status: not built. Checkout Sessions are created without tax settings and the app stores no invoices, only the receipt link Stripe sends.
- Internal costs and token counts are admin-only. Customer API responses never include them.

## 9. Queue and worker API

Status: built, with a different shape. `docs/WORKER-API.md` is the contract, and the text below is the original plan. The main differences: an empty queue answers `200` with `{"run": null}`, not `204`. A run is claimed with a guarded `UPDATE`, not `SKIP LOCKED`. The heartbeat is per run (`POST /api/worker/runs/:id/heartbeat`) and the lease is 10 minutes. The worker reports cost, findings and coverage to `POST /api/worker/runs/:id/progress`, and the portal makes the briefings from that. The upload is JSON with base64 ciphertext. A worker without a source address in an active egress pool gets no run. A stop order (cancel, kill, hold, stall or timeout) travels in the heartbeat and control answers. Tokens are made and replaced on `/admin/workers`; nothing rotates them on a schedule. Wrong tokens are rate limited per address.

Claim:
```
POST /api/worker/claim
Authorization: Bearer <worker-token>
-> 200 {runId, url, host, mode, engine, language, internalBudgetUsd,
        customerBudgetUsd, publicKey, keyId, deliveryPreference}
```
or `204 No Content`.

The web selects the oldest queued run with `SELECT ... FOR UPDATE SKIP LOCKED`, sets `workerId`, status `running`, lease and heartbeat.

Heartbeat: `POST /api/worker/heartbeat` every 30 s, extends the lease and reports version/capabilities.

Events: `POST /api/worker/runs/:id/events` with a batch of progress and cost events, idempotent by `(runId, seq)`. Payloads are metadata only: phase, step, internal cost, agent status, budget remaining. No report text, no findings evidence.

Cancel: `GET /api/worker/runs/:id/control` returns `{cancelRequested}`; the worker kills the run and reports partial.

Upload: `POST /api/worker/runs/:id/upload` multipart or presigned Spaces URL. Only the encrypted envelope, wrapped key, IV, tag, sha256 and size are accepted. The web rejects any request that is not ciphertext.

Complete: `POST /api/worker/runs/:id/complete` with status, internal cost, coverage, clean-certificate inputs and bundle id. The web settles the wallet, writes the ledger and triggers delivery.

Security: worker tokens are hashed in the database, scoped to one worker, rotated quarterly, rate-limited and audited. Worker routes reject browser sessions. The worker connects outbound over HTTPS; no inbound ports on the Windows VM.

## 10. Live updates

Status: not built as SSE. The run page polls `GET /api/assessments/[id]/events` every few seconds while the run is open and refreshes itself when the state of the run changes (`src/components/portal/swarm-thinking.tsx`). There is no in-memory hub and no Redis. The customer sees status, spend in dollars, queue position and an ETA window, never tokens or internal cost. The list below is the original plan.

- `GET /api/runs/:id/stream` is an SSE route handler with `runtime = 'nodejs'`.
- Worker events are stored in `RunEvent` and published to an in-memory hub keyed by run id.
- The stream replays the last N events, then goes live; heartbeat comments every 15 s.
- Single web instance for the MVP. When we need more than one instance, move the hub to Redis pub/sub and keep SSE on one connection per run.
- The customer sees status, budget usage in customer currency, queue position and ETA; never tokens or internal cost.

## 11. Report delivery and E2EE

Detailed contract in `docs/REPORT-DELIVERY.md`.

Status: built, and `docs/REPORT-DELIVERY.md` has the details as built. Differences from the list below: the worker uploads one sealed HTML document, not a ZIP. PDF is the browser's print dialog and the ZIP is made in the browser. There is no download of the encrypted file. The passphrase-wrapped private key is given only to the signed-in owner of the run: anybody else needs the recovery kit file. A code allows 5 unlocks and 10 wrong codes lock it.

- The browser creates an RSA-OAEP key pair; the private key is encrypted with the customer's report passphrase and stored as ciphertext.
- The run claim includes the public key and key id.
- The worker generates the ZIP bundle, encrypts it with AES-256-GCM and a random file key, wraps the file key with the public key, uploads the envelope and deletes plaintext.
- The web stores ciphertext; it cannot open reports.
- On completion the web creates a 48-hour code and emails the link plus code.
- The delivery page fetches the envelope, asks for the passphrase, decrypts in the browser, previews the HTML in a sandboxed frame and offers PDF/ZIP/encrypted download.
- The customer can reissue a code from the account; support can reissue but cannot decrypt.
- If the worker dies before upload, the run is failed/partial and no plaintext report exists on the web; the customer can re-run.

## 12. Hosting the web app

- New Linux droplet: Ubuntu 24.04, 2 vCPU / 4 GB / 80 GB (DigitalOcean or equivalent), separate from the RLM production droplet.
- Node 24 LTS, MySQL 8 on the same droplet for the MVP, or a managed MySQL when we need failover.
- Next.js standalone build; PM2 or systemd with one instance; Nginx/Caddy or Cloudflare Tunnel; Cloudflare WAF and rate limits.
- SSE requires a single instance initially. Do not run a multi-instance PM2 cluster until the Redis hub exists.
- Backups: nightly MySQL dump plus encrypted bundle storage; retention and restore drill.
- Monitoring: uptime, queue depth, failed webhooks, SSE connections, error rate, disk, DB.
- Secrets: `AUTH_SECRET`, `RESEND_API_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `DATABASE_URL`, `WORKER_TOKEN_PEPPER`, `DELIVERY_CODE_PEPPER`, object storage keys. No secrets in the repo.
- Environments: local, staging, production. Staging shares no customer data.

## 13. Local development

- `npm install` (npm workspaces) or pnpm via corepack; lockfile committed.
- `docker compose` for MySQL, Redis (later) and Mailpit, or point `DATABASE_URL` at a dev database.
- `npx prisma migrate dev`; seed an admin user and a test domain.
- `npm run dev` for the web app; `npm run worker:mock` to claim jobs and emit recorded events without spending model tokens.
- Stripe CLI for webhook forwarding; test cards; no live keys.
- Playwright E2E against a controlled fixture target; no live scans without explicit approval.

Status: there is no `worker:mock` script. `DEMO_MODE=1` on a local deployment starts an in-process demo worker (`apps/web/src/lib/mock-worker.ts`), and the tests play the worker through the real worker API. `docker compose` in `apps/web` starts MariaDB only. The tests use fake Resend, Stripe, DNS and HTTPS servers instead of Mailpit and the Stripe CLI: see `apps/web/tests/README.md`.

## 14. Migration from the current portal

1. Keep `server.mjs` and `public/` as the local owner portal; do not restart or replace them during the live agent101 run.
2. Extract shared logic into `packages/shared`: pricing, findings schema, clean certificate, report envelope format.
3. Build the Next.js app with mocked worker events first; verify pages, auth, wallet math, verification and delivery with fixtures.
4. Add the worker API and a mock worker; run a full lifecycle with no model spend.
5. Point the real Windows worker at staging; run one small authorized scan; verify encryption, upload, code email and decryption.
6. Cut over the customer product to production; keep the local portal for owner debugging.
7. Retire the old portal only after the Next.js app passes the acceptance suite.

## 15. Testing

- Unit: pricing, ledger invariants, clean settlement, expiry, queue ETA, target policy, crypto envelope (server and browser).
- Integration: Stripe webhook fixtures, domain verification with stub DNS/HTTP, worker claim/heartbeat/upload, SSE replay.
- E2E: signup, verify, top up (test mode), create run, mock worker completes, code email, decrypt, clean refund, expiry.
- Security: auth/CSRF/IDOR, worker route isolation, upload validation, XSS in target-controlled evidence (must be escaped or decrypted client-side), SSRF target policy, rate limits.
- Crash: kill mock worker mid-run; lease recovery; no plaintext report in web storage; no double charge.
- Performance: SSE with 50 concurrent viewers; queue 100 runs.

Status: the tests are in `apps/web/tests` (unit, API and browser). They cover pricing, the ledger adding up, clean settlement, credit expiry, queue position and ETA, the target policy, the crypto envelope in Node and in the browser, Stripe webhooks against a fake Stripe server, ownership checks against a fake DNS server and a fake HTTPS site, the worker API, the customer journey in a browser, access to every admin route, hostile report HTML and a worker that dies in the middle of a run. Not covered: SSE (not built) and the performance tests.

## 16. Build order

1. Scaffold `apps/web` with Next.js 16, TypeScript, Tailwind v4, Prisma, Auth.js, Stripe, Resend.
2. Prisma schema, migrations, seed, `lib/db`, `lib/auth`, `lib/pricing`, `lib/queue`.
3. Marketing, auth, dashboard shell, wallet, domains and verification.
4. Run wizard, run list/detail, SSE, mock worker.
5. Stripe checkout, webhook, ledger, invoices, expiry cron.
6. Worker API, Windows worker integration, E2EE envelope, delivery codes and email.
7. Admin pages, audit, abuse flags, monitoring.
8. Staging deploy on the Linux droplet; Windows worker VM; end-to-end test.
9. Production cutover.

Status: steps 1 to 7 are built in `apps/web`, with these exceptions: SSE (step 4, polling instead), invoices (step 5) and monitoring (step 7). In step 6 the worker API, the sealed envelope, delivery codes and mail are built on the portal side; the state of the worker itself is in `worker/README.md` and `docs/WORKER-API.md`. Steps 8 and 9 are open.

## 17. Costs (web side)

| Item | Monthly |
|---|---|
| Linux droplet 2 vCPU / 4 GB | $24-48 |
| MySQL self-hosted | included |
| Object storage / backups | $5-15 |
| Cloudflare | $0-20 |
| Email (Resend) | $0-15 |
| Domain | $1 |
| Total web | roughly $30-100 |

Combined with the Windows worker ($50-200), fixed infrastructure is roughly $80-300/month before payment fees and support.

## 18. Risks and open decisions

- **SSE on one instance**: acceptable for beta; add Redis before scaling the web tier.
- **MySQL on the web droplet**: simple but a single point of failure; managed MySQL or a replica before paying customers depend on it.
- **Next.js/Auth.js/Prisma versions**: pin exact versions; Next 16 params are Promises; Prisma 7.5 generated client import path; test upgrades on staging.
- **Vercel alternative**: easier deploy but constraints on SSE, worker APIs and database; revisit after the MVP if traffic is low.
- **E2EE key loss**: unrecoverable by design; warn at setup, require a recovery kit download. As built: the warning is shown at setup and the kit download is offered and recommended, but not enforced. A lost passphrase can be answered by replacing the key for future reports (`/report-key`).
- **Worker compromise**: no customer data on the VM; rotate model key; phase 2 local proxy.
- **All-in-one alternative**: Next.js can run on the Windows VM, but it puts customer accounts on the same host as the scanner. Not recommended.
