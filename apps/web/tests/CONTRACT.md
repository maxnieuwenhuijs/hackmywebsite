# Hardening contract

Six agents implement in parallel in one working tree. This file is what keeps that safe. Read it fully before you edit anything. The coordinator ("main") owns this file.

## 1. Ground rules

1. **Stay in your files** (section 6). Never edit a file another agent owns. If you need a change there, describe it in your report or `SendMessage` to `main`, and continue with other work.
2. **Never run** `next build`, `prisma db push`, `prisma generate`, `prisma migrate`, `npm install`, and never start, stop or restart a server or container. Never touch port 3123. If you need a schema change, a dependency, a shared helper or a stack restart, `SendMessage` to `main` with the exact request.
3. **Do not run** `npm run worker:smoke` (it targets 3123 and charges a full budget).
4. The test stack is running: app on http://localhost:3124 (dev mode, database `hmw_test`, production-like env), fake Resend on http://127.0.0.1:3199, log in `tests/.stack.log`. Read `tests/README.md`.
5. Background jobs are off in the stack (`SCHEDULER_DISABLED=1`). Trigger a job from a test with `runJob(name)` from `tests/support/jobs.mjs`, which calls `POST /api/internal/jobs/<name>`.
6. Other agents are editing at the same time. If the dev server answers 500 with a compile error in a file that is not yours, wait 20 seconds and retry once. `npx tsc --noEmit -p .` may show errors in other agents' files: yours must be clean. Ignore errors under `.next/types`.
7. Site copy is English. No em dashes, no emoji. Border radius `rounded-[2px]`. Icons through `@/components/icon` (Material Symbols).
8. House style is calm: buttons from `@/lib/ui` (`BTN_PRIMARY`, `BTN_SECONDARY`), explanations with `@/components/portal/explainer`, labels `text-xs font-semibold uppercase tracking-[0.06em]`, status as a neutral chip with a small coloured dot. No coloured left borders, no chevrons on clickable cards, no shouting warning blocks.
9. **Copy must be true.** When you change behaviour, fix the copy in your own files. List copy that is now wrong in files you do not own.
10. Judge everything as production: dev switches off, real Resend, real worker.

## 2. Decisions (cite as D1, D2, ...)

Sources: the owner's docs (`docs/HOSTING-PLAN.md` sections 8 to 10, `docs/SAAS-PORTAL.md`, `docs/REPORT-DELIVERY.md`, `docs/ABUSE-RESPONSE.md`, `docs/PROVIDER-AUP-LEASEWEB.md`, `docs/TODO.md`) and the audits.

**Ownership**
- D1 Email proof goes to one role mailbox at the exact host: `admin`, `administrator`, `hostmaster`, `postmaster`, `webmaster`, `security`, `abuse`. Nothing else, one recipient, no comma lists.
- D2 The value a customer must publish is stable per domain and method and can always be shown again. No code or token ever travels in a URL or is shown on screen for the email method.
- D3 A verification is valid 90 days. A job sets `EXPIRED`. An expired or revoked domain can be verified again from the same page.
- D4 Ownership is re-checked when a run starts: live for DNS, file and meta; status and expiry for email and manual. A definite failure parks the run as `PENDING_VERIFICATION` (hold kept), mails the customer, and the run is cancelled at €0 after 7 days. A transient lookup failure leaves the run queued and serves the next customer.
- D5 Refused as targets: IP literals, private, loopback, link-local and metadata addresses (also after DNS resolution), single-label hosts, bare public suffixes, `localhost` variants, `.gov`, `.mil`.
- D6 "Signed authorization" is a real flow: the customer uploads a signed document (PDF, PNG or JPG, at most 10 MB, stored outside the web root in `AUTHORIZATION_STORAGE_DIR`, default `data/authorizations`) with signer name, title, organisation, business email and phone. Staff approve or reject with a required note and the channel used to confirm the signer. The approver cannot be the requester. Revoking cancels queued runs.
- D7 Every successful verification writes one immutable `OwnershipProof`. Every run gets one `RunAuthorization` at queue time, for every tier: who, when, IP, user agent, statement text with version and hash, tier, scope and a snapshot of the proof. Consent is required for every tier, with a separate explicit box for Deep.
- D8 To be queued and to be handed to a worker, a run needs: a verified unexpired domain, an active report key, a `RunAuthorization`, and no open hold.

**Money**
- D9 The cap of a run is the price of its package (D13), and all money is in euros (EUR, euro cents). COMPLETE costs the cap, whatever the run used. PARTIAL and CANCELLED (a stop while the run is being worked on) are metered: `charge = min(cap, ceil(internalCostCents x 12.5))`. FAILED and INCONCLUSIVE cost €0, and so does a run cancelled before it started. A stop for abuse without valid authorization costs €0. The worker reports cost; a `chargedCents` sent by the worker is ignored. The swarm's internal cap is `cap / 12.5`. A free retest queued before that offer ended (D13) holds nothing and costs €0 whatever its status. (Until 3 December 2026 COMPLETE was metered too, and the cap was a budget in dollars.)
- D10 Clean result = COMPLETE, `coverage.complete === true`, no confirmed medium, high or critical finding, no suspected high or critical, bundle present. We keep `min(charge, fee)` and credit the rest. The fee is per package and model: since 2026-12-14 €50/€125/€275 on Flash for Quick scan/Pentest/Deep and €100/€170/€390 on Elite (`cleanFeeCents(tier, premium)` in `src/lib/pricing.ts`; the fee covers the run's internal cap plus a 20% referral fee and €20 margin, see `docs/CLEAN-FEE-PER-PACKAGE.md`). A credit above €300 waits for admin review.
- D11 Credit lots are consumed first in, first out and expire after 42 days. An active hold or queued run pauses expiry. Reminder mails at day 30 and 38.
- D12 A run's hold is €50 to €10,000, as a guard of the money side. The customer no longer chooses an amount (D13). Outside that: a friendly error, never a throw.
- D13 Fixed packages in euros, excluding VAT (owner decision of 3 December 2026): Quick scan (tier `RECON`) €249, Pentest (`PENTEST`) €990, Deep (`DEEP`) from €2,490, held and charged as €2,490; larger or recurring work is on request, by mail. `src/lib/packages.ts` is the single source of names, prices and contents; `src/lib/assessments.ts` holds the technical side of the tiers (mode, consent). A test starts from the balance when the available balance covers the price, otherwise through a Stripe Checkout for exactly the price, after which the payment queues the run exactly once (`TestOrder`, `src/lib/test-orders.ts`). No package includes a retest: the free retest of a Pentest and a Deep test ended on 9 December 2026, by decision of the owner, and nothing starts one any more (`src/lib/retests.ts`). A retest queued before then keeps `Run.retestOfRunId` and is free to the end: nothing is held or charged for it. The report of a Deep test (also of such a retest) reaches the customer only after a member of staff with the Ops or Admin role (`run.review`) has reviewed its findings and released it with a note: until then no delivery code is issued in any way, the release is audited (`run.review.release`) and nobody releases a test on their own account; the release mail and the released run page carry "Plan a call about this report", a mail link to the support address whose subject names the host (`src/lib/deep-review.ts`). (Until then: Recon from $50, Pentest from $200, Deep from $500, with a budget the customer typed.)

**Runs**
- D14 The queue is first in, first out. The customer sees a position and an ETA window: `ceil(ahead / workers) x median duration of the budget band`, shown as 0.7x to 1.5x, seeded from `docs/HOSTING-PLAN.md` section 10.
- D15 The worker reports progress (cost, findings snapshot, coverage, phase). The portal creates briefings at the budget thresholds, idempotently.
- D16 Mail as well as in-app for: queued (position and window), started, each briefing, report ready, failed, cancelled, verification needed, report key missing, credit about to expire, refund settled.
- D17 The customer can cancel: queued costs €0, running gets a stop order and is metered.
- D18 Stop order: by run id or by egress IP. Heartbeat and control return it, the lease is no longer extended, and after 10 minutes the portal finalises the run itself. A stopped run is never requeued, except by releasing a hold.
- D19 Hold: an open `AbuseFlag` on a run, a customer or a host. Held runs are skipped at claim. Release makes them claimable, reject cancels them.

**Reports**
- D20 Link plus code returns ciphertext only. The passphrase-wrapped private key is given only to the signed-in owner, or read in the browser from a recovery kit file. A code allows 5 unlocks, counted per unlock, not per passphrase attempt. 10 wrong codes lock it. Counters are atomic. Reissue is rate limited and kills the old code.
- D21 Keys can be replaced: the old key is retired (`revokedAt`), the new one records `rotatedFrom`, old bundles stay readable with the old passphrase, new runs seal to the new key. New keys are RSA-OAEP 3072.
- D22 No raw secret at rest: no token in notifications, mail bodies scrubbed after sending, no fixed dev code outside a local deployment.
- D23 Decrypted report HTML is hostile input: sandboxed preview and print, CSP meta injected.

**Access**
- D24 Every admin page, server action and route calls `requireAdmin()` first. The staff role follows `ADMIN_EMAILS`, `OPS_EMAILS` and `SUPPORT_EMAILS` on every request, and every server action then checks its lowest role with `requireStaffAction()` (S3d, `src/lib/staff-roles.ts`). Every admin action writes an audit row through `audit()`.
- D25 Dev switches are read only through `devFlag()` from `@/lib/dev-flags`. Never `process.env.ALLOW_DEV_* === "1"` or `process.env.DEMO_MODE === "1"`.
- D26 Sessions: sign-out revokes (`User.sessionsValidFrom`). A customer's session ends after 60 minutes without activity and 24 hours after the sign-in at the latest, that of staff after 30 minutes and 12 hours (`src/lib/session-core.ts`). The magic link lasts 30 minutes, works once, is sent by our own sender in house style, and is rate limited per address and per IP. The code in the same mail lasts as long, works once and only in the browser that asked for it, and stops for 15 minutes after five wrong codes. First sign-in creates the wallet and sets the role.
- D27 Abuse desk at `/admin/abuse`: tickets with a deadline, find a run by IP and time, show and export the authorization record, stop by run or IP, quarantine an IP, place and lift holds. Tickets are kept two years.

## 3. Schema

`prisma/schema.prisma` already contains everything below. The coordinator pushes it to `hmw_test` and regenerates the client before you start.

- New models: `OwnershipProof`, `RunAuthorization`, `AbuseTicket`, `EgressIpState`, `EmailSuppression`.
- `Run`: `attempts`, `stopRequestedAt`, `stopReason`, `stopActor`, index on `egressIp`.
- `AbuseFlag` (the hold): `host`, `note`, `ticketId`, `createdBy`, `clearedAt`, `clearedBy`.
- `EmailOutbox`: `lockedAt`, `nextAttemptAt`, `expiresAt`, `dedupeKey`.
- `User.sessionsValidFrom`, `UserKey.rotatedFrom`, `Payment.paymentIntentId` (unique), `CreditLot.paymentId`, `Worker.tokenHash` unique.
- Indexes: `EgressAssignment(ip, assignedAt)`, `AuditLog(target)`.

Existing but unused until now, use them: `DomainStatus.EXPIRED` and `REVOKED`, `RunStatus.PENDING_VERIFICATION` and `INCONCLUSIVE`, `DomainVerification.attempts / lastError / ip / userAgent / evidence`, `Refund`, `LedgerKind.RELEASE / CLEAN_CREDIT / REFUND / EXPIRY / ADJUSTMENT`, `Run.cleanCert`.

## 4. Shared modules (owned by main, ready to import)

| Module | Use |
|---|---|
| `@/lib/dev-flags` | `devFlag(name)`, `isLocalDeployment()` |
| `@/lib/request-meta` | `requestMeta()` in actions and pages, `requestMetaFrom(request)` in routes: `{ ip, userAgent }` |
| `@/lib/audit` | `audit({ actor, action, target, meta, userId, tx })`, `adminActor(email)`, `customerActor(email)` |
| `@/lib/scheduler` | Job registry. Export your job function and it runs: `runEmailJobs` (email-sender), `reconcileRuns` (run-lifecycle), `expireCreditLots` (wallet), `runVerificationJobs` (verification), `runRetention` (report-bundle). Each must be safe to run twice at once |
| `POST /api/internal/jobs/<name>` | Runs one job now (cron secret). Names: `email`, `runs`, `credits`, `verification`, `retention` |
| `@/lib/abuse-contact` | `abuseEmail()`, `isPublishableRange(cidr)` (never show a documentation range as ours) |
| `@/lib/ui`, `@/components/portal/explainer` | House style |

Audit conventions: actor `admin:<email>`, `customer:<email>`, `worker:<name>` or `system`. Action dotted (`run.cancel`, `domain.approve`). Target `run:<id>`, `domain:<id>`, `user:<id>`, `abuse:<reference>`, `ip:<address>`. Never put codes, tokens or report content in meta.

## 5. Interfaces between areas

Keep these signatures exactly. Round A: build and export yours. Round B: import the others'.

```ts
// MAIL exports, everyone imports
// @/lib/email-sender
queueEmail(input: {
  kind: string; to: string; userId?: string | null;
  subject: string; title: string; paragraphs: string[];   // plain text, the template escapes
  code?: { label: string; value: string };                // shown prominently, scrubbed after sending
  cta?: { label: string; href: string };                  // app-relative or absolute
  expiresAt?: Date;                                       // never send after this moment
  dedupeKey?: string;                                     // a newer mail with this key replaces older unsent ones
  sendNow?: boolean;                                      // default true: one inline attempt
}): Promise<{ id: string; status: "sent" | "pending" | "suppressed" }>
// @/lib/notifications
notify(input: { userId: string; kind: string; title: string; body?: string; href?: string; email?: boolean }): Promise<Notification>
// email: true also mails the account address through queueEmail.

// MONEY exports, RUNS imports
// @/lib/wallet
settleRun(input: {
  runId: string;
  status: "COMPLETE" | "PARTIAL" | "FAILED" | "CANCELLED" | "INCONCLUSIVE";
  internalCostCents: number;
  clean?: boolean;            // from isCleanResult(), honoured for COMPLETE only
  waiveCharge?: boolean;      // D9: abuse stop without valid authorization
  source: "worker" | "admin" | "customer" | "system" | "mock";
  runData?: { findings?: unknown; coverage?: unknown; error?: string | null };
  inTx?: (tx: Prisma.TransactionClient, run: Run) => Promise<void>;
}): Promise<{ settled: boolean; run: Run; chargedCents: number; cleanCreditCents: number; releasedCents: number; availableCents: number }>
// Owns the transaction: locks the wallet, moves the run from QUEUED, RUNNING, REPORTING or
// PENDING_VERIFICATION to the final status exactly once (a repeat returns settled: false and moves no money),
// releases the hold, charges, applies the clean credit, consumes lots, writes ledger rows.
// @/lib/pricing
isCleanResult(input: { status: string; findings: unknown; coverage: unknown; hasBundle: boolean }): boolean

// VERIFY exports, RUNS imports
// @/lib/verification
recheckOwnership(domainId: string): Promise<
  | { ok: true; proofId: string | null; live: boolean; checkedAt: string }
  | { ok: false; transient: false; reason: "not-verified" | "expired" | "revoked" | "proof-missing" | "private-address"; detail: string }
  // "private-address": the host or www resolves to a private, loopback, link-local or reserved address (every method, round C).
  | { ok: false; transient: true; reason: "lookup-failed"; detail: string }>
currentOwnershipProof(domainId: string): Promise<OwnershipProof | null>

// RUNS exports, VERIFY and ADMIN import
// @/lib/run-lifecycle
killRuns(input: { runId?: string; egressIp?: string; reason: string; actor: string; ticketId?: string; waiveCharge?: boolean }): Promise<{ stopped: Array<{ runId: string; previousStatus: string }> }>
placeHold(input: { runId?: string; userId?: string; host?: string; reason: string; note?: string; actor: string; ticketId?: string }): Promise<{ flagId: string }>
resolveHold(input: { flagId: string; decision: "release" | "reject"; actor: string; note?: string }): Promise<{ affectedRunIds: string[] }>
resumeRunsForDomain(domainId: string): Promise<{ resumed: string[] }>          // PENDING_VERIFICATION back to QUEUED, original queue time kept
cancelRunsForDomain(input: { domainId: string; reason: string; actor: string }): Promise<{ cancelled: string[] }>

// SEALED exports, RUNS and ADMIN import
// @/lib/report-bundle
activeReportKey(userId: string): Promise<{ keyId: string; publicKeySpki: string } | null>
validateBundleUpload(body: unknown): { ok: true; keyId: string; envelope: object; ciphertext: Buffer; sha256: string } | { ok: false; error: string }
reissueDeliveryAsStaff(input: { runId: string; actor: string }): Promise<{ status: "ok" | "missing" }>   // D27 support path, audited, mails the owner only
// src/components/portal/final-report-card.tsx (server component, owned by SEALED)
<FinalReportCard runId={run.id} userId={user.id} />      // RUNS renders it on the run page instead of the inline card

// ADMIN exports, every admin page owner imports
// @/lib/authz
requireAdmin(): Promise<{ email: string; actor: string; userId: string | null; dev: boolean }>
// Signed-out visitors go to /login, customers get a 404. Works in pages, server actions and routes.
```

Rules that cross areas:
- A worker upload whose `keyId` is not the customer's active key answers 409 with `{ error: "stale_key", reportKey: { keyId, publicKeySpki } }` (D21).
- COMPLETE or PARTIAL without an uploaded bundle is refused (D8).
- The admin test suite requests every route under `/admin` signed out, as a customer and with a forged partial-render request. Any page without its own `requireAdmin()` fails that suite.

## 6. File ownership

| Agent | Owns |
|---|---|
| VERIFY | `src/lib/verification*.ts`, `src/app/(portal)/domains/**`, `src/app/api/domains/**`, `src/app/admin/verifications/**` |
| MAIL | `src/auth.ts`, `src/lib/email-sender.ts`, `src/lib/email-core.ts`, `src/lib/notifications.ts`, `src/app/api/internal/email/**`, `src/app/api/webhooks/resend/**`, `src/app/api/auth/**`, `src/app/admin/email/**`, `src/app/login/**`, `src/app/signup/**` |
| SEALED | `src/lib/report-bundle.ts`, `src/lib/report-delivery.ts`, `src/app/api/delivery/**`, `src/app/delivery/**`, `src/components/delivery-unlock.tsx`, `src/app/api/report-key/**`, `src/components/portal/report-key-setup.tsx`, `src/components/portal/final-report-card.tsx`, `src/app/(portal)/report-key/**`, `tests/support/crypto.mjs` |
| RUNS | `src/lib/worker-service.ts`, `src/lib/worker-auth.ts`, `src/lib/mock-worker.ts`, `src/lib/assessments.ts`, `src/lib/run-cancel.ts`, `src/lib/run-lifecycle.ts`, `src/lib/queue.ts`, `src/lib/authorization.ts`, `src/lib/swarm-agents.ts`, `src/app/api/worker/**`, `src/app/api/assessments/**`, `src/app/(portal)/assessments/**`, `src/app/(portal)/notifications/**`, `src/components/portal/swarm-thinking.tsx`, `src/app/admin/runs/**`, `src/app/admin/workers/**`, `scripts/worker-smoke.mjs`, `../../worker/worker.mjs`, `../../docs/WORKER-API.md` |
| MONEY | `src/lib/wallet.ts`, `src/lib/pricing.ts`, `src/lib/stripe-payments.ts`, `src/lib/stripe-core.ts`, `src/app/(portal)/wallet/**`, `src/app/api/webhooks/stripe/**`, `src/app/admin/payments/**`, `scripts/seed.mjs` |
| ADMIN | `src/lib/authz.ts`, `src/lib/dev-admin.ts`, `src/lib/abuse.ts`, `src/app/admin/layout.tsx`, `src/app/admin/page.tsx`, `src/app/admin/customers/**`, `src/app/admin/audit/**`, `src/app/admin/egress/**`, `src/app/admin/abuse/**`, `src/app/api/admin/**`, `src/app/api/dev/**`, `src/app/dev-login/**`, `src/components/admin/**` |
| main | `prisma/**`, `src/instrumentation.ts`, `src/lib/scheduler.ts`, `src/lib/dev-flags.ts`, `src/lib/request-meta.ts`, `src/lib/audit.ts`, `src/lib/abuse-contact.ts`, `src/lib/ui.ts`, `src/lib/db.ts`, `src/lib/rate-limit.ts`, `src/app/page.tsx`, `src/app/layout.tsx`, `src/app/globals.css`, `src/app/abuse/**`, `src/app/sample-report/**`, `src/app/(portal)/layout.tsx`, `src/app/(portal)/dashboard/**`, `src/components/portal/shell.tsx`, `src/components/portal/explainer.tsx`, `src/components/site-header.tsx`, `src/app/api/internal/jobs/**`, `package.json`, `next.config.ts`, `playwright.config.mjs`, `tests/support/*` except as listed, `tests/README.md`, `tests/CONTRACT.md` |

Append-only for everyone: `.env.example` (your variables, with a comment).

Tests: your own files only, named after your area.
- `tests/unit/<area>-*.test.mjs`, `tests/api/<area>-*.test.mjs`, `tests/e2e/<area>-*.spec.mjs`, helpers in `tests/support/<area>.mjs` (areas: `verify`, `mail`, `sealed`, `runs`, `money`, `admin`).
- Run only yours: `node --test "tests/api/<area>-*.test.mjs"`, `node --experimental-strip-types --test "tests/unit/<area>-*.test.mjs"`, `npx playwright test tests/e2e/<area>-`.
- **The queue is global.** In round A only RUNS may call the worker claim endpoint. Everyone else arranges finished runs with `createSealedReport` or their own fixtures.
- Fake servers you need (DNS, HTTPS, Stripe): build them as a module in `tests/support/` that exports a start function, and tell main the env variables. Main wires them into the stack and restarts it.

## 7. Rounds

- **Round A**: implement your area, export your interface from section 5, write and run your tests. Where you need another agent's export that does not exist yet, leave that one integration for round B and say so.
- **Report** (max 600 words): what you changed (files), which decisions and audit findings are done, the exact exports now available, what is left for round B, anything you need from main or another owner, and the final output of your test runs (pass and fail counts).
- **Round B**: integrate the other exports, then the full suite runs.
