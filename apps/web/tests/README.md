# Tests

Three layers, all against a local stack that never touches the dev database, the real Resend API or Stripe.

| Layer | Runner | Where | Run |
|---|---|---|---|
| Unit | `node:test` | `tests/unit/**/*.test.mjs` | `npm run test:unit` |
| API | `node:test` | `tests/api/**/*.test.mjs` | `npm run test:api` |
| Browser | Playwright on installed Chrome | `tests/e2e/**/*.spec.mjs` | `npm run test:e2e` |

`npm test` runs all three in that order.

Test files are named after their area: `admin-`, `mail-`, `money-`, `runs-`, `sealed-`, `staff-` and `verify-`. Files without such a prefix are shared: `smoke`, `site-copy`, `abuse-contact`, `dev-flags`, `rate-limit` and the customer journey specs, and `invoice`, `account-lifecycle`, `worker-egress` and `request-log`, which have the names their scenarios give them. The decisions the tests check (D1 to D27) are in `CONTRACT.md`. Two files check S2 of `docs/SIMULATION-OPEN-DECISIONS.md`, the measured source address and the request log of a run: `worker-egress` (a production claim needs an assigned address; a matching measured address passes and the run page says "Measured source: 203.0.113.10 (matches the address assigned to this run)."; no measured address on two heartbeats ends the run INCONCLUSIVE, "egress address not measured"; another address ends it at once INCONCLUSIVE, "egress address mismatch", with an abuse ticket and its alert mail, no report and the hold released in the ledger; old runs without a measurement show "not measured") and `request-log` (12 requests through the worker's logging helper `worker/request-log.mjs` against the fake HTTPS site give 12 JSONL rows with the exact user agent and no bodies or headers; the portal keeps the summary on the run and the ten fields only; staff export 12 CSV rows from the abuse ticket and the customer cannot; the retention job removes the full log after 90 days and keeps the summary; `tests/unit/request-log.test.mjs` checks the rules without the app). Five more files check a scenario of that document: `staff-2fa` checks S3c (the mandatory second factor for staff), `staff-roles` checks S3d (the three staff roles, the role matrix, the second approver above $100, the refusal of a request's own author, and both names in the audit row; `tests/unit/staff-roles.test.mjs` checks the lists, the matrix and the threshold without the app), `role-mailbox-hardening` checks S4 (eight-digit role-mailbox codes, the wrong-code cap of 10 per host per 24 hours with its 15-minute pause, the split code quotas, the switch-off by an owner or staff only, and the alerts and audit rows of a pause), `invoice` checks S3f as the owner decided it: VAT, invoices and credit notes through Stripe (Stripe Tax computes the VAT, Stripe issues the invoices and credit notes, the portal records them; `tests/unit/money-invoice-core.test.mjs` checks what is recorded of them without the app), and `account-lifecycle` checks S3b, the change of a sign-in address (a link to each mailbox, staff with the Ops role apply it, the Stripe Customer gets the new address, every session ends, the old sign-in link stops working, issued invoices stay as they are, no second account), and S3a, the deletion of an account (scheduled 7 days ahead with the scenario's sentence and cancelled while signed in; the export, the checks and the decision about unused credit, with the refund rule, the owner's override and the second admin above $100; after the 7 days sessions, domains, runs, the report file on disk and keys are gone, invoices, credit notes, payments, refunds and ledger rows stay with a legal-basis flag, proofs and run authorizations stay as security records, and the account row keeps no personal data; `tests/unit/account-lifecycle.test.mjs` checks the sentences, the tokens, the stages, the refund rule, what holds a deletion back and the retention dates without the app).

A change of address (S3b) is asked for on `/account` (the form with `name="newEmail"`, or `data-cancel-email-change` to withdraw it) or logged by staff on the customer page (`data-log-email-change`); staff apply it with the form marked `data-apply-email-change` and cancel it with `data-cancel-email-change`, all three on `/admin/customers/<id>` in the section `#sign-in-address`. The confirmation mails carry a link to `/confirm-address?token=...`; opening it changes nothing, pressing the button of the form marked `data-confirm-address` confirms that mailbox. The new addresses of the suite are at `new.test`, so the masked address reads like the scenario's example (`m***@new.test`). A test that needs a lapsed request moves its `expiresAt` into the past.

A deletion (S3a) is asked for on `/account` with the form marked `data-delete-account` (it needs `confirm`) and cancelled there with `data-cancel-deletion`; staff work it in the section `#deletion` of `/admin/customers/<id>`: `data-log-deletion` (a request for the customer), `data-verify-deletion` (`mailbox` is `session` or `mail`; refused before the export), `data-decide-deletion`, `data-override-deletion` (the Admin role only) and `data-cancel-deletion`. The export is `GET /admin/customers/<id>/export` (JSON, Ops role and up). The accounts job (`runJob("accounts")`) completes what is due; a test ends the 7 days of cooling-off by moving `scheduledFor` of its `AccountDeletion` row into the past. While a deletion is scheduled the account takes no top-up (`/wallet?error=deletion`) and queues no run.

Since S3f every Checkout top-up belongs to the account's Stripe Customer, asks Stripe Tax for the VAT and gets an invoice from Stripe, and a card refund of such a top-up is a credit note on that invoice. On the fake Stripe server the buyer is chosen when a session is paid: `POST /__sessions/:id/complete` with `buyer: { country, name, businessName, taxId, ... }`, or the fields on its checkout page. Without a buyer it is the address the customer already has, or a buyer in the United States, who pays no VAT: suites that do not test VAT keep their amounts. A Dutch buyer pays 21% VAT; a buyer elsewhere in the EU with a VAT number gets the reverse charge. A paid session with an invoice sends `invoice.finalized` and `invoice.paid` after `checkout.session.completed`, and a credit note sends `credit_note.created` and `charge.refunded`. The card refund that a credit note makes carries no reason (Stripe's credit notes have their own), and the portal puts its reference (`kind`, `paymentId`, `refundId`) on it afterwards; `/__state` lists `customers`, `invoices` and `creditNotes` next to the refunds.

Staff have three roles (S3d, `src/lib/staff-roles.ts`). A test that moves money above $100 as staff asks first and approves second: the form answers `?ok=approval-requested` ("Waiting for a second approver."), the request is a `MoneyApproval` row, and a different admin posts the form marked `data-approval-approve="<id>"` on `/admin/payments` (`approveWaiting` in `tests/api/money-admin.test.mjs`). Up to $100 the action acts at once, as before. A form that a role may not use answers 303 to `/admin/not-allowed?action=<key>` and writes a `staff.refused` audit row.

Role-mailbox codes are eight digits; `codeFromMail` and `otherCode` in `tests/support/verify.mjs` read and vary them. A code test that must not run into the code quotas uses its own host: all accounts without a valid verification of a host share 3 codes per hour and 10 per 24 hours for it, an owner has 5 per hour of its own, and asking the same mailbox again within 20 seconds is a double submit. The wrong codes, pauses and switches of a host are audit rows with the target `host:<hostname>` (actions `domain.code.wrong`, `domain.mailbox.pause`, `domain.mailbox.unpause`, `domain.mailbox.off`, `domain.mailbox.on`); a test ends a pause by moving `meta.until` of its pause row into the past, and arranges earlier wrong codes as `domain.code.wrong` rows.

## The stack

```bash
cd apps/web
npm run test:db      # once, and after every schema change: push schema to hmw_test and seed
npm run test:stack   # app on http://localhost:3124 plus the fake servers below
```

`npm run test:db -- --reset` drops all data in `hmw_test` first.

After a schema change, also regenerate the client (`npx prisma generate`) and restart the app of the running stack, which keeps the old client in memory. Changing the modification time of `next.config.ts` (for example `touch next.config.ts`) makes `next dev` restart its own server process in place; the fake servers and their captured mail stay. Do not kill the process on port 3124: when the dev server exits, `stack.mjs` stops the whole stack. The stack's watchdog only restarts an app that is still running but no longer answers.

A change to the app's environment in `env.mjs` (`APP_ENV`, for example a staff list) needs a restart of the whole stack: `stack.mjs` reads `APP_ENV` once when it starts, and `next dev` restarts its server in place with the environment it was started with, so touching `next.config.ts` does not pick up a new variable.

A change to `fake-stripe.mjs` needs no restart: the fake Stripe server keeps its state and loads its behaviour from the file again on the first request after the file changed (`GET /__health` reports the `behaviour` it answers with). A version that does not load is skipped and the previous one keeps answering. The other fake servers are loaded once, when the stack starts.

`tests/support/stack.mjs` starts everything in one process tree:

| Part | Address | Stands in for |
|---|---|---|
| The app in dev mode (`next dev`) | http://localhost:3124 | |
| Fake Resend (`fake-resend.mjs`) | http://127.0.0.1:3199 | the Resend API: every mail the app sends is captured here |
| Fake Stripe (`fake-stripe.mjs`) | http://127.0.0.1:3198 | the Stripe API (customers and their updates, Checkout, Stripe Tax, invoices, credit notes, refunds), the hosted checkout page, the invoice PDFs and signed webhooks |
| Fake DNS (`fake-dns.mjs`) | udp://127.0.0.1:18053, control on http://127.0.0.1:18054 | the DNS that ownership checks ask |
| Fake HTTPS site (`fake-site.mjs`) | https on 127.0.0.1:18443, control on http://127.0.0.1:18444 | customer websites, with a throwaway certificate authority; it records every request with its user agent (`GET /__requests`), which the request-log test reads |

`tests/support/env.mjs` defines the environment of the app under test. It is production-like on purpose:

- Database `hmw_test` (same MariaDB container as dev, separate database).
- Mail goes through the real Resend SDK to the fake server (`RESEND_BASE_URL`). `ALLOW_DEV_EMAIL=0`, so there are no dev codes on screen: tests read links and codes from the captured mail.
- Payments go through Stripe Checkout against the fake Stripe server, which is the production path: a test key, a webhook secret and `STRIPE_API_BASE`. `ALLOW_DEV_PAYMENTS=1` is still set but changes nothing about payments, because the local payment provider is only used when Stripe is not configured. The app refuses to call the real Stripe from the test stack.
- Ownership checks run for real against the fake DNS server and the fake HTTPS site (`VERIFY_DNS_SERVER`, `VERIFY_HTTPS_PORT`, `VERIFY_ALLOW_ADDRESSES`, `VERIFY_CA_FILE`). The app honours these only on a local deployment that runs with `HMW_TEST_STACK=1`, and only for loopback addresses.
- `ALLOW_DEV_VERIFICATION=0`, `ALLOW_DEV_ADMIN=0`, `DEMO_MODE=0`. No mock worker: the test plays the worker through the real worker API.
- `ALLOW_DEV_LOGIN=1` keeps the credentials provider for fast sign-ins in tests. The magic link has its own tests.
- Staff, one list per role (S3d): `ADMIN_EMAILS` holds the seeded `admin@hackmywebsite.test` and `second-admin@e2e.test`, an admin that does not exist until its first sign-in; `OPS_EMAILS` holds `ops@e2e.test` (`TEST.opsEmail`) and `SUPPORT_EMAILS` holds `support@e2e.test` (`TEST.supportEmail`), both created by their first sign-in. `TEST.staffEmails` is every address on the three lists. Suites that do not test roles use the two admins, who may do everything.
- Staff of every role must pass a second factor before the console opens (TOTP, S3c), on the test stack as everywhere else. Staff test accounts use one known authenticator key, `TEST.staffTotpSecret` in `env.mjs` (a test value, not a secret). `Client.loginAs()` and `signIn()` of a staff address give the account that key (written encrypted, the way the app stores it) and enter the current code on `/login/two-factor`, so every suite works with the second factor on. A code works once per 30-second step: the helper enters the code of a step the account has not used yet and waits up to 30 seconds when the current and the next step are both taken. `loginAs(email, { secondFactor: false })` gives a staff session that has not passed it. `tests/api/staff-2fa.test.mjs` enrolls the second admin through the real pages with a key the app makes and gives it the known key back at the end. The browser journey (`admin-journey.spec.mjs`, step 1) goes through the real set-up page and the real challenge page.
- Background jobs are off (`SCHEDULER_DISABLED=1`), so tests stay deterministic. A test that needs a job runs it with `runJob(name)` from `tests/support/jobs.mjs`, which calls `POST /api/internal/jobs/<name>` the way a production cron would.
- Rate limiting is on. Each `Client` sends its own `x-forwarded-for`, and each test uses its own customer. The app takes the client address from the right-hand end of that header (`TRUSTED_PROXY_HOPS`, default 1), so send one address, not a list.
- The source address of a run is measured on every heartbeat (S2): the address the request comes from must be the one the claim assigned, or the run ends INCONCLUSIVE. The stack has no egress tunnel, so a `WorkerClient` says the address in `x-forwarded-for` too: for a run, the address its claim assigned; otherwise its `sourceIp` (the seeded worker's 203.0.113.10, the registered address for `createWorker()`). `new WorkerClient({ sourceIp: "198.51.100.7" })` is the seeded worker seen from another address, `sourceIp: "unknown"` from none. A raw `fetch` to a heartbeat must send the run's address itself: without the header Next.js reports the loopback address, which is a mismatch. No restart is needed for any of this.
- Every Playwright run writes traces and screenshots to its own folder under `tests/.results/`, so runs for different areas can go at the same time. Folders older than a day are removed at the start of a run.
- Sealed bundles are written to `data/test-reports`, uploaded signed authorizations to `data/test-authorizations`, and the certificate authority of the fake site to `data/test-verify/ca.pem`.
- Two routes exist only in this stack and answer 404 everywhere else: `/api/internal/email/contract` (lets mail tests call `queueEmail()` and `notify()`) and `/api/domains/test-hooks` (tells the suite that the fake DNS and site are wired).

The stack prints its log to the terminal. When it is started in the background with its output redirected, the log is `tests/.stack.log`.

## Helpers (`tests/support`)

| File | What it gives you |
|---|---|
| `env.mjs` | `TEST` (URLs, secrets read from `.env.local`), `APP_ENV`, the ports |
| `stack.mjs`, `db-setup.mjs` | What `npm run test:stack` and `npm run test:db` run |
| `http.mjs` | `Client`: cookie jar, `loginAs(email, { secondFactor })` (staff of every role pass their second factor unless told not to), `get`, `postJson`, `submitActionForm(page, pick, fields)` for server-action forms, `waitForApp()` |
| `staff-2fa.mjs` | The staff second factor from the test side: `codeForStep`, `totpCode`, `wrongCode` (RFC 6238, written independently of the app), `ensureStaffFactor(email)`, `unusedCode(userId, key)`, `passSecondFactor(client, email)`, `actionFormFields`, `postActionForm`, `isStaffAddress(email)`, `staffRoleOf(email)` (the role the stack's lists give an address) |
| `mail.mjs` | `waitForMail({ to, subject, since })`, `inbox`, `expectNoMail`, `linkFrom`, `matchFrom`, `flushOutbox()` |
| `jobs.mjs` | `runJob(name)`: run one background job now (`email`, `runs`, `credits`, `verification`, `retention`, `abuse`, `accounts`) |
| `fake-resend.mjs` | The fake Resend server. Recipients `fail-422@`, `fail-500@` and `flaky-N@` simulate provider errors |
| `fake-stripe.mjs` | The fake Stripe server: customers (an update changes the address, S3b), Checkout Sessions with automatic tax and invoice creation, a checkout page with buttons to pay or cancel, invoices with numbers and PDFs, credit notes, refunds, signed webhooks, failures on request (`customers.update` among them), and a changed PDF on request (`POST /__pdf/invoices/:id`) |
| `fake-dns.mjs`, `fake-site.mjs`, `verify-stack.mjs` | The fake DNS server and the fake HTTPS site, their ports, and `publishValueFor(domain)` |
| `db.mjs` | `prisma` bound to `hmw_test`, `disconnect()` |
| `factories.mjs` | `uniqueEmail`, `uniqueHost`, `createCustomer`, `addBalance`, `createVerifiedDomain`, `createUserKey`, `createSealedReport` |
| `crypto.mjs` | The browser's crypto in Node: `createReportKey`, `sealForKey` (worker side), `openDelivery` (customer side), `recoveryKitFor` |
| `worker.mjs` | `WorkerClient`: claim, heartbeat, egress, events, control, progress, upload, requestLog, complete, each from the worker's own source address (`x-forwarded-for`, see "The stack") |
| `queue.mjs` | `drainQueue()`, `expireLease(runId)`, `waitForRunStatus(runId, statuses)` |
| `browser.mjs` | Playwright helpers: `signIn(context, email, { secondFactor })`, `trackPageErrors(page)` |
| `admin.mjs` | The console: `adminClient(email)`, `opsClient()`, `supportClient()` (signed in, past the second factor), route and action lists, forged requests, `captureForms` and `replayForm` to post one identity's form with another identity's cookies, and fixtures |
| `mail-area.mjs`, `money.mjs`, `runs.mjs`, `sealed.mjs`, `verify.mjs`, `journey.mjs` | Helpers of one area: fixtures, form helpers and drivers for the fake servers |

## Rules that keep the suite reliable

1. Every test creates its own customer (`uniqueEmail()`), its own hostnames (`uniqueHost()`) and never changes the seeded `admin@hackmywebsite.test` or `demo@hackmywebsite.test` rows. The one exception is the second factor of the staff test accounts, which the sign-in helper keeps on the known test key. A test that locks, resets or re-enrolls a staff account uses `second-admin@e2e.test`, never the seeded admin, and gives it the known key back afterwards (`ensureStaffFactor`): a reset ends every session of that account. A test that asks for a money action above $100 approves or rejects it before it ends, or removes its customer (the request goes with the account), so no request is left waiting on `/admin/payments`.
2. The run queue is global. A test that claims runs must first make sure nothing else is queued, and must finish every run it claims. API files run one at a time (`--test-concurrency=1`) and Playwright uses one worker for this reason.
3. Arrange with factories, assert through HTTP or the UI. A test that only checks rows it inserted itself proves nothing.
4. Call `disconnect()` in a top-level `after()` hook, or the process will not exit.
5. Unit tests import TypeScript directly (`--experimental-strip-types`): the module under test must not use the `@/` alias, enums or parameter properties, and must import types with `import type`. The database-backed money tests are the exception: `loadApp()` in `tests/support/money.mjs` registers a resolve hook that handles the alias.
6. Never run `next build` for tests. The stack runs `next dev`.
7. A known gap in the app is written as a normal browser test that starts with `test.fixme(!RUN_FIXME, "reason")` (`tests/support/journey.mjs`), so it is skipped by default. Run such tests with `HMW_RUN_FIXME=1 npx playwright test tests/e2e/<file>`.
