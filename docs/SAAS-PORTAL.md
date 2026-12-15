# SaaS portal

Status: foundation implemented in `apps/web` on 2026-11-10. This document is the working contract for the customer portal and the private admin area.

Status on 2026-12-02: the portal was hardened. Sign-in, mail, ownership verification, the run queue, money, sealed reports and the admin area now work as described below, and each section has an "Implemented" note that names the code. The decisions behind the changes are D1 to D27 in `apps/web/tests/CONTRACT.md`. `apps/web/README.md` describes the app as it is. Paths in the notes are relative to `apps/web`.

## Product shape

hackmywebsite.ai is a prepaid, authorized security assessment SaaS.

The customer signs in, tops up a wallet, proves ownership of the target domain, chooses one of three assessment tiers, sets a budget cap and queues the run. The scanner runs on the Windows worker. The portal owns the account, money, ownership proof, queue state, briefings, notifications and admin controls.

The provider never gets a plaintext final report. The final bundle is end-to-end encrypted and delivered through the existing 48-hour code flow. Interim briefings are portal and email metadata, not raw evidence.

## Customer journey

1. Magic-link sign-in. Auth.js v5 with Resend in production and a local dev sign-in behind `ALLOW_DEV_LOGIN=1`. The link is valid for 30 minutes, works once and opens `/login/confirm`: the session starts when the button there is pressed. The same mail carries a six-digit code to type on `/login` instead.
2. Top up. Minimum $50. Credit lots expire after 42 days. The account has a balance, a held amount and a ledger.
3. Verify ownership of the target. One sufficient method, under the name it has everywhere in the portal:
   - DNS record: a TXT record at `_hackmywebsite.<host>`.
   - File on the site: `/.well-known/hackmywebsite-verification.txt`.
   - Meta tag: the strict meta tag in the head of the home page.
   - Role mailbox: an eight-digit code mailed to `admin`, `administrator`, `hostmaster`, `postmaster`, `webmaster`, `security` or `abuse` at the exact host, and to no other address. Ten wrong codes for a host within 24 hours pause mailbox codes for 15 minutes; only a verified owner or staff can switch them off (S4 of `SIMULATION-OPEN-DECISIONS.md`).
   - Signed authorization: a signed document the customer uploads and staff review.
4. Choose a tier and a budget cap of $50 to $10,000. The tier minimum and the available balance are enforced server-side. The customer accepts the authorization statement for every tier, and a Deep run needs a second, explicit box.
5. The run is placed in `QUEUED`. The run page shows the position in the queue and an estimated start window. The customer gets a notification and a mail when the run is queued and when a worker starts it.
6. Depending on the budget, 1, 2 or 3 live briefings are published during the run.
7. The run completes and the final sealed report is delivered. In local preview, the mock worker seals a branded HTML bundle with the customer report key. In production, the Windows worker will add the full evidence bundle. The portal shows status and delivery messaging, never plaintext report content.

Ownership proof is valid for 90 days. Only the exact host and `www.` are covered. Other subdomains are separate. Verification is checked when a run is queued and again when a worker claims the run.

Implemented:

- Sign-in: `src/auth.ts`, `src/app/login`, `src/app/login/confirm`. Sessions are JWT cookies that are checked against the account on every request. Signing out ends every session of the account.
- Verification: `src/lib/verification*.ts`, `src/app/(portal)/domains`, `src/app/admin/verifications`. The value to publish is stable per domain and is never put in a URL. Every success writes an immutable `OwnershipProof`. A reminder goes out 7 days before expiry, and an expired or revoked domain can be verified again from the same page.
- Queueing: `src/app/(portal)/assessments/actions.ts` writes the run, the hold and one `RunAuthorization` record in one transaction. `src/lib/queue.ts` gives the position and the estimate.
- At claim time (`src/lib/worker-service.ts`) a run needs its authorization record, an active report key, a valid ownership proof and no open hold. When the proof is gone the run is parked as `PENDING_VERIFICATION`, keeps its hold, and is cancelled at no cost after 7 days unless the domain is verified again.
- The customer can cancel a run. A waiting run costs nothing, a run that is being worked on is charged for the work done (`src/lib/run-lifecycle.ts`).

## Swarm thinking

The assessment page includes a live "Swarm thinking" panel. It is a curated, human-readable stream of short operator notes from the swarm, not raw model reasoning or private chain-of-thought.

- The panel opens collapsed by default and shows the latest note in a one-line preview.
- The panel uses the site's white theme. There is no local theme toggle; a dark panel only returns if the whole product gets a dark theme.
- The expand button opens the full stream, legend and warnings. The choice is per page view.
- Each agent has a fixed colour: Mapper emerald, Authz sky, Injector amber, Chain fuchsia, Exploiter violet and Reporter orange. The lanes added since have their own: Frontend cyan, Api lime, Cloud slate, Session rose, Logic yellow and Overseer red (`src/lib/swarm-agents.ts`).
- Notes are stored as `RunEvent` rows with `type = "thought"` and a payload of `agent`, `text`, `tag`, `step` and `important`.
- The panel polls `/api/assessments/[id]/events` every few seconds while the run is open (queued, waiting for verification, running or reporting) and stops shortly after the run has ended.
- An important note carries a neutral `warning` chip with a small red dot, and its text is set in a slightly heavier weight. The agent name and tag keep the agent colour so the source stays distinguishable. The earlier treatment (red text, red underline, a red left border and a `WARNING` label) was replaced by this calmer one.
- A finding on the run page shows its severity as a neutral chip with a small coloured dot: red for high and critical, amber for medium.
- The dossier section of the final report has its own treatment: each agent gets a colour, important quotes are red and underlined, and a `WAARSCHUWING` label is rendered.
- The stream contains only current findings and safe observations. It never contains raw evidence or the sealed final report.

The mock worker generates a representative thought sequence for local preview. The Windows worker can publish the same event shape over the worker API when that integration lands.

## Tiers and briefings

| Tier | Minimum | Internal mode | Briefings | Consent |
|---|---|---|---|---|
| Recon | $50 | recon, non-invasive | 1 | standard authorization |
| Pentest | $200 | pentest, read-only exploitation | 2 | standard authorization |
| Deep | $500 | pentest, full aggressive swarm | 3 | explicit aggressive consent |

The briefing count in this table is the one at the tier minimum. The cadence follows the budget cap, not the tier, so a Recon run with a cap of $500 or more gets three briefings.

Briefing cadence:

| Budget cap | Briefings | Thresholds |
|---|---|---|
| $50 to $199.99 | 1 | 50% |
| $200 to $499.99 | 2 | 33%, 66% |
| $500 and above | 3 | 25%, 50%, 75% |

The final report is always included. Briefings contain current findings, coverage, agent stats and a timestamp. They do not contain raw evidence or the sealed bundle.

Implemented: the tiers and the budget range ($50 to $10,000) are in `src/lib/assessments.ts` and `src/lib/pricing.ts`. The worker reports cost, findings and coverage to `POST /api/worker/runs/:id/progress`, and the portal creates each briefing once when its threshold is passed (`reportProgress()` in `src/lib/worker-service.ts`). Of a finding the portal keeps the title, severity, status and endpoint only. Each briefing is also mailed, with the number of findings so far and no finding titles.

## Wallet contract

- `Wallet.balanceCents` is the topped-up balance.
- `Wallet.heldCents` is the sum of active run caps.
- Available = balance minus held.
- A run creation writes a `HOLD` ledger entry and increments held.
- Completion releases the hold with a `RELEASE` ledger entry, writes a `CHARGE` entry and decrements the balance by the actual charge. A clean result adds a `CLEAN_CREDIT` entry.
- Stripe Checkout is used when `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are both set. There is no publishable key. The webhook verifies the signature, credits our own `Payment` row exactly once however often the event arrives, writes a credit lot and ledger entry and emits a notification and a mail.
- The local dev provider is only for local testing.
- The customer never sees the internal cost multiplier. Prices, caps and the clean fee are customer-facing only.

Implemented in `src/lib/wallet.ts`, `src/lib/pricing.ts`, `src/lib/stripe-payments.ts` and `src/lib/stripe-core.ts`:

- The charge for a run is `min(cap, ceil(internal cost x 12.5))`. Complete, partial and cancelled runs are metered. Failed and inconclusive runs cost nothing, and so does a stop for an abuse complaint when no valid authorization is on file.
- A clean result keeps the clean fee of the package and model (2026-12-10: €50/€125/€275 on Flash, €100/€170/€390 on Elite, see [`CLEAN-FEE-PER-PACKAGE.md`](CLEAN-FEE-PER-PACKAGE.md)) and credits the rest back. A credit above €300 waits for a staff decision on `/admin/payments`.
- Credit lots are used first in, first out and expire after 42 days. Credit that is held for an open run does not expire. Reminders go out on day 30 and day 38. The `credits` job runs hourly.
- Every mutation locks the wallet row first, so two requests for one customer cannot spend the same credit.
- Refunds of unused credit, refunds made at Stripe, refunds that fail later and card disputes are handled, and staff can make a manual adjustment with a reason. `/admin/payments` also checks that every wallet adds up.
- Not built: tax handling and invoices.

## Auth and roles

- Auth.js v5 magic links with the Prisma adapter.
- Production email provider: Resend. Sender is `EMAIL_FROM`.
- Local dev provider: enabled only by `ALLOW_DEV_LOGIN=1`, never in production. On a deployment that is not local the switch is ignored, whatever the environment says.
- The `ADMIN_EMAILS` allowlist decides who is `ADMIN`. The role follows the list on every request, not only at sign-in: once the app runs with a list that no longer has an address, that address has no access, also in a session that was already open.
- Customer routes are under the `(portal)` route group and require a session.
- `/admin/**` requires an address on `ADMIN_EMAILS`, or a local dev-admin session when `ALLOW_DEV_ADMIN=1` on a local deployment. Every page, server action and route under `/admin` calls `requireAdmin()` itself. A signed-out visitor is sent to `/login`, a customer gets a 404.
- The old public `/start` file flow and `/api/start/*` routes have been removed. `/start` now redirects into the signed-in assessment flow.

Implemented in `src/auth.ts`, `src/lib/authz.ts`, `src/lib/dev-flags.ts` and `src/lib/dev-admin.ts`:

- The sign-in mail, with a magic link and a six-digit code, is sent by the app's own sender in the house template (`src/lib/email-sender.ts`) and is limited per address and per network address. Link and code are valid for 30 minutes and work once. Five wrong codes stop the code for 15 minutes, never the link (`src/lib/sign-in-code.ts`).
- Sessions are JWT cookies, checked on every request against the account and the row of that sign-in. A customer's ends after 60 minutes without activity and 24 hours after the sign-in at the latest, that of staff after 30 minutes and 12 hours (`src/lib/session-core.ts`). Signing out ends every session of the account on every device.
- The first sign-in creates the wallet and sets the role.
- Every development switch (`ALLOW_DEV_*`, `DEMO_MODE`, `RATE_LIMIT_DISABLED`) is read through `devFlag()` and works on a local deployment only. `/dev-login` and `/api/dev/*` answer 404 anywhere else.

## Admin area

- Overview: what needs attention first (open abuse notices, stuck runs, failed mail, quarantined egress), then accounts, paid top-ups, running and queued runs, verified domains and the latest runs.
- Abuse desk (`/admin/abuse`): a ticket per abuse notice with its deadline, the search for the run behind a source address and a time, the frozen authorization record as a printable page, reply drafts, stop a run or every run on an address, quarantine an address, holds (`/admin/abuse/holds`) and exports of the log.
- Runs: target, customer, tier, budget, charged, status, and a file per run with its authorization record, ownership proof, worker and source address per attempt, stops and holds, timeline and the controls (stop, kill switch by run or by address, hold).
- Customers: email, role, balance, held, runs, domains, and a page per account with payments, ledger, credit, holds and recent activity. Staff can have a new delivery code sent to the owner of a report and never see the code or the link.
- Verifications: domain, customer, method, status, expiry, the review of signed authorizations (approve or reject with a note), a live re-check and revocation.
- Payments: provider, amount, status, timestamp, refunds of unused credit, refunds that did not arrive, clean-result credits that wait for a decision, manual adjustments and a check that every wallet adds up.
- Email: outbox with waiting, sent, failed and bounced states, retry, the suppression list, a test mail and dev log mode. Mail content is never shown.
- Workers: status, version, last seen, egress assignment, lease expiry, active runs and worker API state (a notice when `WORKER_TOKEN_PEPPER` is not set), plus register a worker, replace its token, switch it off or on and set its source address.
- Egress: pools, status, assignments, 24-hour request, error and byte counts, quarantine and release per pool and per address.
- Audit: admin, worker, customer and system actions.

Implemented in `src/app/admin`, `src/lib/authz.ts`, `src/lib/audit.ts` and `src/lib/abuse.ts`. Every staff action writes an audit row through `audit()`. No admin page shows report content, finding titles or swarm notes.

The egress page is driven by `EgressPool`, `EgressAssignment` and `EgressMetric`. It must show an empty or unprovisioned state rather than fake gateway numbers. The local seed creates a clearly marked demo pool for UI work.

## Data model additions

- `AssessmentTier`, `BriefingStatus`, `EgressStatus` enums.
- `Run`: `tier`, `briefingPlan`, `briefingsSent`, `egressIp`, `egressRange`, `egressAssignedAt`, `coverage`, `findings`.
- `RunBriefing`: `runId`, `seq`, `thresholdPct`, `status`, `findings`, `coverage`, `agentStats`, delivery timestamp.
- `Notification`: user, kind, title, body, href, read state.
- `EmailOutbox`: queued notifications and delivery metadata.
- `EgressPool`, `EgressAssignment`, `EgressMetric`.
- `Domain`: `verifiedMethod`, `verificationVersion`.
- `DomainVerification`: hashed token, method, attempts, expiry, evidence.
- `Wallet`: `heldCents`.
- `User` relations for notifications and email outbox.

Added with the hardening of 2026-12-02 (`apps/web/prisma/schema.prisma`):

- `OwnershipProof`: one immutable row per successful verification, never deleted with the user or the domain.
- `RunAuthorization`: one row per run with who accepted, when, from where, the statement with its version and hash, and a snapshot of the proof.
- `AbuseTicket`: one abuse notice and how it was handled.
- `EgressIpState`: per-address state of a scanner egress address. A quarantined address is never handed to a run.
- `EmailSuppression`: addresses that must not be mailed again.
- `Run`: `attempts`, `stopRequestedAt`, `stopReason`, `stopActor`, `scannerUserAgent`, `ownershipRetrySince`.
- `AbuseFlag` (the hold): `host`, `note`, `ticketId`, `createdBy`, `clearedAt`, `clearedBy`.
- `EmailOutbox`: `lockedAt`, `nextAttemptAt`, `expiresAt`, `dedupeKey`.
- `User.sessionsValidFrom`, `UserKey.rotatedFrom`, `Payment.paymentIntentId`, `CreditLot.paymentId`.

Migrations are in `apps/web/prisma/migrations`.

## Local preview

The preview is at http://localhost:3123 while the app runs. Use:

- `admin@hackmywebsite.test` for the admin area.
- `demo@hackmywebsite.test` for a customer with $500 and a verified demo domain.
- `ALLOW_DEV_VERIFICATION=1` for the local dev verification button.
- `DEMO_MODE=1` for the in-process mock worker. It starts queued runs, sends 1, 2 or 3 briefings by budget and completes the run with mock findings.

The mock worker is not production behavior. Production uses the Windows worker and the worker API.

## Local sealed delivery

- Report passphrase setup in the browser. The private key is encrypted client-side; the server stores only the encrypted key and public key.
- The mock worker builds an HTML report, encrypts it with AES-256-GCM, wraps the file key with RSA-OAEP, stores ciphertext on disk and creates a 48-hour delivery code.
- The delivery page decrypts in the browser, verifies the plaintext SHA-256 and previews the report in a sandboxed iframe.
- The customer can download the HTML, the PDF document that the worker set and sealed inside the report, or a ZIP with the report, the PDF and a manifest. A report without a PDF document has Print / Save as PDF.
- Rate limits protect top-up, assessment creation, domain verification, report key setup and delivery attempts. The current limiter is in memory and must move to Redis before multi-instance web hosting.
- The account can download a recovery kit with the encrypted private key and key metadata. It cannot decrypt without the passphrase.
- The customer can reissue a 48-hour delivery code. Old codes are locked and an audit row is written.
- The local delivery code is fixed by `DEV_DELIVERY_CODE` when `ALLOW_DEV_EMAIL=1`. Production generates a random code and emails it.
- The report bundle is deliberately HTML only in local preview. The real evidence bundle, PDF/ZIP packaging and object storage come from the production worker.

Implemented, and the same for a worker upload as for the local preview (`src/lib/report-bundle.ts`, `src/lib/report-delivery.ts`, `src/app/delivery`, `src/components/delivery-unlock.tsx`, `src/components/portal/report-key-setup.tsx`):

- New report keys are RSA-OAEP 3072. The private key is locked with at least 600,000 PBKDF2 rounds. The server refuses a weaker key.
- The delivery link plus the code returns ciphertext only. The locked private key goes only to the signed-in owner of the run. Anybody else reads it from the recovery kit file, in the browser.
- A code lasts 48 hours and allows 5 unlocks. The passphrase is tried in the browser before the code is sent, so a typo does not use an unlock. 10 wrong codes lock the code.
- The owner can request a new code at most 6 times per report per hour. Staff can have a new code sent to the owner and never see the code or the link.
- Replacing a key retires the old one. Reports sealed before stay readable with the old passphrase.
- The decrypted HTML is shown, and printed, in a sandboxed frame with a content security policy in front of it.
- The portal accepts one sealed HTML document per run, at most 25 MB, stored as a file under `REPORT_STORAGE_DIR`. A worker upload that is not a sealed bundle for the customer's active key is refused.
- The mock worker path runs only with `DEMO_MODE=1` on a local deployment.

## Production gaps

- Stripe live keys and webhook registration.
- Resend sender domain verification.
- Real Windows worker service and scanner integration. The local worker API contract, token auth, claim, heartbeat, events, encrypted upload and completion are implemented. A standalone Windows worker service client with a mock scan adapter has completed the full run and delivery flow; the real scanner adapter is still pending.
- Production report bundle from real evidence and PDF/ZIP packaging. Done since this list was written: the recovery kit and code reissue.
- Real egress `/28` procurement, gateway, nftables SNAT, PTR and live metrics.
- Production object storage for encrypted bundles.
- Email sender domain verification. Done since: bounce handling (suppression list and the Resend webhook at `/api/webhooks/resend`). It works once `RESEND_WEBHOOK_SECRET` is set and the webhook is registered in Resend.
- Done since: admin review of signed authorizations (`/admin/verifications`) and the abuse workflow (`/admin/abuse`). The abuse mailbox itself, and the people who watch it, are arranged outside the portal: an open item in `docs/ABUSE-RESPONSE.md`.
- Load tests. Done since: a test suite with unit, API and browser tests (`apps/web/tests`).
- Tax handling and invoices for top-ups.
- A shared store for rate limits before a second web instance.

## Related documents

- `docs/EGRESS-PLAN.md`
- `infra/egress/README.md`
- `docs/NEXTJS-PORTAL.md`
- `docs/WORKER-API.md`
- `docs/REPORT-DELIVERY.md`
- `docs/REPORT-AI.md`
- `deploy/README.md`
- `docs/WINDOWS-VM.md`
- `docs/HOSTING-PLAN.md`
