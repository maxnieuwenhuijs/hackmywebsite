# hackmywebsite.ai web portal

Customer portal and private operations console for hackmywebsite.ai.

This app owns accounts, the prepaid wallet, domain ownership proof, the run queue, briefings, mail, sealed report delivery and the staff tools. The scanner runs on a separate worker that talks to the worker API over HTTPS. The egress gateway is a separate Linux service. The app stores a final report as ciphertext only and has no way to open it.

Read the wider architecture:

- `../../docs/SAAS-PORTAL.md`
- `../../docs/WORKER-API.md`
- `../../docs/REPORT-DELIVERY.md`
- `../../docs/ABUSE-RESPONSE.md`
- `../../docs/NEXTJS-PORTAL.md`
- `../../docs/EGRESS-PLAN.md`
- `../../docs/WINDOWS-VM.md`
- `../../deploy/README.md`
- `tests/README.md` for the test stack, `tests/CONTRACT.md` for the decisions (D1 to D27) behind the current behaviour

## Stack

- Next.js 16.2.0 App Router with standalone output, React 19, TypeScript
- Tailwind CSS v4
- Prisma 7.5 with the MariaDB driver adapter
- MariaDB 11 locally and in the Compose stack (MySQL 8 compatible schema)
- Auth.js v5 with the Prisma adapter: magic links and codes by mail, JWT sessions
- Resend for every mail the app sends
- Stripe Checkout (hosted by Stripe) and a signed webhook
- `node:test` and Playwright for the tests

## Local setup

```bash
cd apps/web
cp .env.example .env.local
# set DATABASE_URL, AUTH_SECRET and ADMIN_EMAILS in .env.local
docker compose up -d db
npm install --ignore-scripts
npx prisma generate
npx prisma migrate deploy
npm run db:seed
npm run dev -- -p 3123
```

Open http://localhost:3123.

`npm run dev` without a port serves on 3000. `AUTH_URL` and `NEXT_PUBLIC_APP_URL` must be the address you open, because sign-in links, links in mail and the Stripe return address are built from them. The example file uses port 3123, so either start on 3123 as above or change both values.

The database container is published on port 3308 (`docker-compose.yml` in this folder), which is the port in the example `DATABASE_URL`.

`npm run db:seed` creates:

- the first address in `ADMIN_EMAILS` as an admin (`admin@hackmywebsite.test` when the variable is empty)
- `demo@hackmywebsite.test`, a customer with €500 of credit and a verified demo domain (`demo.hackmywebsite.test`)
- a demo egress pool (`203.0.113.0/28`, a documentation range that is never published as ours) with about an hour of traffic samples
- the worker `local-worker`, whose token is `WORKER_TOKEN` from `.env.local`

With the example file as it is, nobody can sign in: there is no mail provider and every development switch is off. Set `RESEND_API_KEY`, or use the switches below.

### Development switches

```env
ALLOW_DEV_LOGIN=1
ALLOW_DEV_ADMIN=1
ALLOW_DEV_PAYMENTS=1
ALLOW_DEV_EMAIL=1
ALLOW_DEV_VERIFICATION=1
DEMO_MODE=1
ADMIN_EMAILS="admin@hackmywebsite.test"
```

Every switch is read through `devFlag()` in `src/lib/dev-flags.ts` and works on a local deployment only: a development build, or a production build whose `AUTH_URL` (or `NEXT_PUBLIC_APP_URL`) points at `localhost`, `127.0.0.1`, `::1`, a `.localhost` name or a `.test` name. On a real host a switch that is set to 1 is ignored, the app logs that at startup (`src/instrumentation.ts`) and the admin console shows a notice.

| Switch | What it does on a local deployment |
|---|---|
| `ALLOW_DEV_LOGIN` | Adds a sign-in that needs no mail. The form on `/login` uses it only when `RESEND_API_KEY` is empty. With a key the form mails a magic link. |
| `ALLOW_DEV_ADMIN` | `/dev-login` gives a one-click admin session as `dev@hackmywebsite.ai`: a signed cookie that lasts 12 hours. It needs `DEV_ADMIN_SECRET` or `AUTH_SECRET` of 16 characters or more. |
| `ALLOW_DEV_PAYMENTS` | Without Stripe keys a top-up, or the payment for one test, credits the balance at once, without a card; a paid test is then queued at once. |
| `ALLOW_DEV_EMAIL` | Without `RESEND_API_KEY` mail is marked sent with `providerId=dev-log` and only a masked recipient is logged. The switch also makes `DEV_DELIVERY_CODE` the fixed delivery code, shown on the run page and the delivery page. |
| `ALLOW_DEV_VERIFICATION` | Adds a button on `/domains` that verifies a domain without proof. |
| `DEMO_MODE` | Starts the in-process demo worker (`src/lib/mock-worker.ts`). It claims queued runs through the same code as a real worker, publishes briefings, makes up findings, completes the run and seals a small demo report. It sends no traffic. |
| `RATE_LIMIT_DISABLED` | Switches every rate limit off. |

## Customer flow

1. **Sign in.** The customer enters an address on `/login` and gets a mail with a link and a six-digit code, sent by the app's own sender (`src/lib/email-sender.ts`). Both are valid for 30 minutes and work once: using one ends the other. The link opens `/login/confirm`, which names the account. The session starts only when the button there is pressed, so a mail scanner that fetches the link does not use it up. The code is typed on `/login` instead, in the browser that asked for the mail (`src/lib/sign-in-code.ts`). Five wrong codes stop the code for 15 minutes, never the link. The first sign-in creates the account and its wallet.
2. **Verify a domain.** One of five methods proves control of the host. A verification is valid for 90 days.
3. **Set a report passphrase** on `/report-key`. The browser makes the key pair and locks the private half with the passphrase.
4. **Choose a package.** On `/assessments/new` the customer goes through three steps, one screen each: a verified domain, one of three packages, and the price with the language of the report (`src/lib/report-languages.ts`) and the authorization statement to accept. When the available balance covers the price, the button reads "Start with €990 from your balance" and the test is queued at once. Otherwise it reads "Pay €990 and start": a Stripe Checkout for exactly that price, whose line names the test, and the payment queues the test exactly once (see Packages and payment). Either way the price is held on the balance while the test is open.
5. **Top up, optional.** €50 to €100,000 per top-up on `/wallet`, for customers who want credit in advance. Each payment, a top-up or the payment for one test, is a credit lot that expires after 42 days.
6. **Wait in line.** The queue is first in, first out. The run page shows the position and an estimated start window.
7. **Follow the run.** The customer gets a mail and a notification when the run starts and at each briefing: one, two or three, depending on the package.
8. **Open the report.** The final report is sealed to the customer's key. A 48-hour code and a link arrive by mail. The browser decrypts the report with the passphrase. The report of a Deep test is released first, after a member of staff has reviewed its findings, and then comes with a link to plan a call about it (see Expert review of a Deep test).

Sessions are signed cookies (JWT) that are checked on every request, against the account and against the row of that sign-in (`Session`, `src/lib/sessions.ts`). A customer is signed out after 60 minutes without activity and 24 hours after the sign-in at the latest, staff after 30 minutes and 12 hours (`src/lib/session-core.ts`). Opening a page, sending a form, typing and scrolling are activity; what an open page fetches by itself is not. The login page says why somebody was signed out. Signing out ends every session of the account, on every device (`User.sessionsValidFrom`, `src/auth.ts`). Sign-in mail is limited to 3 links per address in 15 minutes and 10 per day, and to 10 requests per network address in 10 minutes. A network address may try 20 codes in 10 minutes.

### Packages and payment

Fixed packages in euros, excluding VAT (owner decision of 3 December 2026). `src/lib/packages.ts` is the single source of names, prices and contents; the new-assessment page, the checkout, the hold and the swarm's internal budget all read it. `src/lib/assessments.ts` holds the technical side of each tier (mode, consent).

| Package | Tier | Price | Mode | Consent |
|---|---|---|---|---|
| Quick scan | `RECON` | €249 | recon: a map of the site and light checks with read-only requests, nothing exploited | the authorization statement |
| Pentest | `PENTEST` | €990 | pentest: the full swarm without changing data | the authorization statement |
| Deep | `DEEP` | from €2,490 (held and charged as €2,490) | pentest, with tests that change data on objects the agents create themselves | the authorization statement and a second box for tests that change data |
| Larger or recurring | none | on request | several domains or periodic tests, agreed by mail: the card links to the support address with the subject "Larger or recurring tests" | |

There is no budget to type. A test holds its price when it is queued, and the swarm gets an internal budget of the price divided by the markup (12.5).

When the available balance does not cover the price, the customer pays for exactly that test (`src/lib/test-orders.ts`). The form writes a `TestOrder` with its own `Payment` and the authorization as accepted at that moment, then opens a Stripe Checkout for the price, with one line that names the test ("Pentest of example.com") and an invoice of its own. The payment is credited to the balance like a top-up (ledger: "Payment for Pentest of example.com"), and the test is queued from it at once. Whichever comes first queues it: the webhook, the return page `/orders/<id>` (which asks Stripe itself) or the hourly `credits` job for a paid order that neither reached. The order is claimed with its run under the wallet lock, so a test is queued exactly once. A paid order that cannot be queued any more (the domain lost its proof, a hold was opened, the report key is gone) is closed as failed: the money stays on the balance and the customer is told why. A cancelled checkout queues nothing. Top-ups keep working as before and are optional.

### No free retest

A Pentest and a Deep test included one free retest until 9 December 2026, when the owner ended it (`src/lib/retests.ts`). No package includes one now, and no page or mail offers one. Nothing starts one: there is no form, server action or helper for it. A form from a page opened before then names an action that no longer exists, so Next.js refuses it and nothing is queued. A new test of the same domain is a new test at its price.

A retest queued before then keeps `Run.retestOfRunId` (the column stays) and stays free to the end. Nothing is held or charged for it, whatever its status (`free` in `pricing.computeSettlement`, `wallet.settleRun`), and no ledger row is written. While it runs its charge stays at zero and its page shows the meter from its cost (`meterCents`). Its customer texts say it is free without naming a retest. The staff run file and its export still link the two runs, and its authorization words stay in its `RunAuthorization` record.

### Expert review of a Deep test

The report of a Deep test (also of a free retest queued before that offer ended) goes to the customer only after a member of staff with the Ops or Admin role has reviewed its findings and released it (`expertReview` in `src/lib/packages.ts`, `src/lib/deep-review.ts`, staff action `run.review`). When such a run ends with a report (COMPLETE or PARTIAL), `run-lifecycle.finishRun` opens a `RunReview` in the transaction that settles the run, and from then on `report-bundle.issueDeliveryCode` issues no code for it: not the first code, not "Email me a new code" and not a new code sent by staff. The customer gets the notice and mail "Expert review of <host> started", and the run page says that an expert from our team is reviewing the findings and that a message follows on release, without a duration (the review has no deadline). The staff on `OPS_EMAILS` and `ADMIN_EMAILS` get the mail "Deep test waiting for review: <host>", without findings; the console overview counts the waiting reviews and links to `/admin/runs?review=waiting`. In the run file, section "Expert review", Ops and Admin see every finding as stored (title, severity, status, endpoint) and release the report with a note of at least 10 characters and a tick; nobody releases the review of a test on their own account. The release is a compare-and-set on the review with the audit row `run.review.release` (the note, counts per severity, how long it waited); then the code is issued and mailed as for every report, and a second mail, "Report released after review: <host>", carries the button "Plan a call about this report": a mail link to the support address with the subject "Call about the report for <host>". The released run page shows the same link. The note is not mailed and stays out of the run file's export. A report withdrawn while its review waits (`report-bundle.withdrawReportForRun`) closes the review as `withdrawn`: nothing is left to release. The money of the run is settled when it ends, as for every test.

Briefing thresholds follow the package:

- Quick scan: one briefing at 50%.
- Pentest: two briefings at 33% and 66%.
- Deep: three briefings at 25%, 50% and 75%.

The worker reports where the run stands (`POST /api/worker/runs/:id/progress`) and the portal creates each briefing once when its threshold is passed. The final report is always included.

Every run gets one `RunAuthorization` row when it is queued: who accepted, when, from which address and browser, the exact words with their version and hash (`src/lib/authorization.ts`), the tier and a snapshot of the ownership proof.

### Verification

`src/lib/verification*.ts` and `src/app/(portal)/domains`. The five methods:

- **DNS record:** a TXT record at `_hackmywebsite.<host>` with the value shown on the page. The portal also asks the domain's own name servers, because a resolver can keep saying for half an hour that a new record does not exist.
- **File on the site:** the value on a line of its own in `https://<host>/.well-known/hackmywebsite-verification.txt`.
- **Meta tag:** `<meta name="hackmywebsite-verification" content="<value>">` in the head of the home page.
- **Role mailbox:** an eight-digit code mailed to `admin`, `administrator`, `hostmaster`, `postmaster`, `webmaster`, `security` or `abuse` at the exact host. Nothing else is accepted as a recipient. The code expires after 15 minutes and locks after five wrong tries. It is never shown on screen and never put in a URL. Limits per hostname (scenario S4 of `docs/SIMULATION-OPEN-DECISIONS.md`): an owner of the host (an account whose own domain row for it has a valid verification) may request 5 codes per hour; all other accounts together 3 per hour and 10 per 24 hours. Ten wrong codes within 24 hours, over all codes and accounts, pause mailbox codes for the host for 15 minutes; while that count stands every further wrong code pauses them again, and the third pause within 24 hours lasts 24 hours and opens an abuse-desk ticket. The first pause tells the owners and the abuse desk. Only an owner (on `/domains`) or staff (on `/admin/verifications`, with a reason) can switch mailbox codes off. Pauses, lifts and switches are audit rows with the target `host:<hostname>`.
- **Signed authorization:** the customer downloads the statement for the domain as a PDF (`/api/domains/<id>/letter`): the signature page first, then twelve articles on who gives the permission, what a test may and may not do, for how long, the risks and the liability, and how to withdraw it (`src/lib/authorization-letter.ts`, statement version 3, a draft no lawyer has reviewed yet). Every page carries a checksum of the text for that host, account and reference. The customer uploads the signed document (PDF, PNG or JPG, at most 10 MB) with the signer's name, title, organisation, business email and phone. Staff confirm the signer through a separate channel and approve or reject it on `/admin/verifications`, where the checksum the signed page must carry is shown. Staff cannot decide on their own request. After the upload the customer can download a record as a PDF (`GET /api/domains/<id>/authorization`): the signer, the file with its SHA-256, when and from which address it came, the outcome of the check and the statement it was signed under. The PDF files are made by the app itself (`src/lib/pdf-core.ts`), without an extra package or program.

The value to publish looks like `hmw-verify=` followed by 40 hex characters. It is derived from the domain row, so it stays the same and can be shown again at any time. It changes only after staff revoke a verification.

Rules:

- Only the exact hostname and its `www.` form are covered. Other subdomains are separate domains.
- Refused when a domain is added: IP addresses, hosts with a port, single-label and internal names, `.gov` and `.mil` zones (also `gov`, `mil`, `gob`, `gouv` and `govt` under a country code), public suffixes such as `github.io`, and any name that resolves to a private, loopback, link-local, metadata or reserved address. The DNS, file and meta checks and a code request resolve the host again and refuse it on the same grounds.
- The HTTPS checks connect only to an address that was resolved and found public, validate the certificate and follow at most three redirects, only to the same host or its `www.` form.
- Every successful verification writes one `OwnershipProof` row that is never changed, except to mark it revoked.
- A reminder goes out 7 days before a verification expires. An expired or revoked domain can be verified again from the same page.
- Ownership is checked again when a worker claims the run: DNS, file and meta proofs are looked up live, the other two by status and expiry. When the proof is gone the run is parked as `PENDING_VERIFICATION`, keeps its hold, and the customer is mailed. It returns to its place in the queue when the domain is verified again, and is cancelled at no cost after 7 days. A lookup that merely fails leaves the run queued and the next customer is served. When the lookup keeps failing for 30 minutes the run is parked as well.

### Runs and the queue

`src/lib/run-lifecycle.ts`, `queue.ts`, `worker-service.ts`.

- A run is handed to a worker only with a verified domain, an active report key, its authorization record and no open hold. The worker itself needs a source address inside an active egress pool that is not quarantined.
- A worker keeps a run through a 10-minute lease that its heartbeat, event, progress and upload calls renew. A run that loses its worker goes back into the queue with its original queue time, so ahead of newer runs, and is tried at most 3 times. The interrupted attempt is not charged. After the third attempt the run fails at no charge.
- The customer can cancel. A waiting run ends at once and costs nothing. A run that is being worked on gets a stop order and is charged for the work done.
- Staff can stop one run, or every run that leaves from one egress address. The worker reads a stop order on its next heartbeat or control call. After 10 minutes the portal ends the run itself.
- A hold on a run, a customer or a host keeps runs away from workers until staff release or reject it.
- A run that shows no progress for `RUN_STALL_MINUTES` (default 60) is stopped and tried again. A run that passes the time limit of its duration band, which follows the price (`DURATION_BANDS` in `src/lib/assessments.ts`), is stopped.
- Run statuses: `QUEUED`, `PENDING_VERIFICATION`, `RUNNING`, `REPORTING`, then `COMPLETE`, `PARTIAL`, `INCONCLUSIVE`, `FAILED` or `CANCELLED`.

The run page polls `/api/assessments/[id]/events` every few seconds while the run is open. It shows the status, the queue position, the spend against the cap, the briefings, a short list of findings (title, severity, status and endpoint only) and the **Swarm thinking** panel. The panel is collapsed by default with a one-line preview of the latest note. Each agent has its own colour. An important note carries a neutral `warning` chip with a small red dot.

### Money

`src/lib/wallet.ts`, `pricing.ts`, `stripe-payments.ts`.

- Available balance is balance minus what is held for open runs.
- Credit lots are used first in, first out and expire 42 days after the top-up. Credit that is held for a queued or running run does not expire. Reminders go out on day 30 and day 38.
- All money is in euros (EUR, euro cents): the wallet, Stripe Checkout, invoices, credit notes, mails and every page. Wallets that existed before 3 December 2026 were switched to EUR without converting their amounts.
- The cap of a run is the price of its package. `COMPLETE` costs the price, whatever the run used. `PARTIAL` and `CANCELLED` (a stop while the run is being worked on) are metered: `min(price, ceil(internal cost x 12.5))`. The worker reports cost. A charge sent by the worker is ignored.
- `FAILED` and `INCONCLUSIVE` cost nothing, and so do a run cancelled before it started and a stop for an abuse complaint when no valid authorization is on file.
- A clean result (complete coverage, no confirmed finding of medium severity or higher, no suspected high or critical one, a sealed report present) keeps `min(charge, €50)` and credits the rest back. A credit above €250 waits for a staff decision on `/admin/payments`; approving it is a money action above €100, so a second member of staff with the Admin role approves it before it is added (S3d). With the fixed packages that is every clean Pentest and Deep test.
- The charge of a test paid at its own checkout is taken from the credit of that payment first.
- A free retest queued before that offer ended on 9 December 2026 holds nothing and costs nothing, whatever its status (No free retest).
- The expert review of a Deep test does not change its money: the run is charged when it ends, before the review (Expert review of a Deep test).
- Every movement writes a ledger row (`TOPUP`, `HOLD`, `RELEASE`, `CHARGE`, `CLEAN_CREDIT`, `REFUND`, `EXPIRY`, `ADJUSTMENT`). The rows of a customer add up to what they can spend.

The internal cost and the multiplier are never shown to a customer.

### Sealed reports

`src/lib/report-bundle.ts`, `report-delivery.ts`, `src/app/delivery`, `src/components/delivery-unlock.tsx`.

- The report key is RSA-OAEP 3072, made in the browser. The private half is locked with AES-256-GCM under a key derived from the passphrase (PBKDF2-SHA-256, 600,000 rounds). The server stores the public key and the locked private key. The passphrase never leaves the browser.
- The customer can download a recovery kit: the locked private key and its settings, without the passphrase.
- The worker uploads the report as ciphertext with an envelope (`AES-256-GCM`, file key wrapped with `RSA-OAEP-256`). The portal refuses anything that is not a sealed bundle for the customer's active key, and accepts one HTML document of at most 25 MB.
- The delivery link plus the code returns ciphertext only. The locked private key goes only to the signed-in owner of the run. Anybody else needs the recovery kit file, which is read in the browser and never uploaded.
- A code is 12 symbols (`XXXX-XXXX-XXXX`), lasts 48 hours and allows 5 unlocks. The passphrase is tried on the key in the browser before the code is sent, so a typo does not use an unlock. 10 wrong codes lock the code.
- The owner can ask for a new code on the run page, at most 6 times per report per hour. A new code ends the old one. Staff can have a new code sent to the owner from `/admin/customers/<id>` and never see the code or the link.
- Replacing the key retires the old one. Reports sealed before stay sealed to the old key and open with the old passphrase. There is no passphrase reset.
- The decrypted HTML is treated as hostile input: it is shown in a sandboxed frame with a content security policy injected in front of it. The same holds for the print copy. The customer can download the HTML, a ZIP with the HTML and a manifest, or print to PDF.
- Only hashes of codes and links are stored. A notification never carries a link or a code.

### Demo account

`/demo` signs a visitor in to one shared account (`demo@hackmywebsite.ai`) with a name and a password, to look around in the portal. It shows one finished test of demosite.com with its report. Nothing links to the page and it is `noindex`: whoever is to see the demo gets the address.

- It looks at everything and changes nothing. `requireWriter()` (`src/lib/authz.ts`) refuses every form of the portal, and the API routes that change something refuse it themselves. A new form uses `requireWriter()`, not `requireUser()`: `tests/unit/demo-account.test.mjs` fails otherwise.
- No mail ever leaves for it, it can never be staff, and signing out ends the session of that visitor only.
- What it shows stands on the server and never in this repository: `pack.json` (`runId`, `findings`, `thoughts`) and `report.html` in `REPORT_STORAGE_DIR/demo`. Without them the sign-in says that the demo is not available. The first demo sign-in makes the account and its test (`src/lib/demo-account.ts`); a newer `pack.json` is taken over at the next one.
- Everybody with the demo password can read that report. Put an anonymised one there, never the report of a customer.
- The password is stored as a hash in `src/lib/demo-account-core.ts`.

## Mail

Every mail goes through `src/lib/email-sender.ts`, in one house template: `queueEmail()` for everything except the sign-in mail, which `sendSignInEmail()` sends at once. The outbox (`EmailOutbox`) gives each queued mail five attempts, with waits of 1, 5, 15 and 60 minutes. A mail with an expiry is never sent late. A newer mail with the same dedupe key replaces an older unsent one. The body is removed as soon as the mail has left. The sign-in mail is tried once, and its link and code are never stored.

Resend reports bounces, complaints and late failures to `POST /api/webhooks/resend` (signed with `RESEND_WEBHOOK_SECRET`). A hard bounce or a complaint puts the address on the suppression list (`EmailSuppression`), and the customer who caused the mail gets a notice in the portal.

Mail kinds:

| Area | Kinds |
|---|---|
| Sign-in and console | `sign_in`, `test` |
| Ownership | `domain_verification` (to the role mailbox), `staff_authorization_review` (to the addresses in `ADMIN_EMAILS`), `verification_approved`, `verification_rejected`, `verification_revoked`, `verification_expiring`, `verification_expired` |
| Runs | `queued`, `started`, `briefing`, `cancelled`, `failed`, `verification_needed`, `report_key_missing` |
| Reports | `report_ready` (carries the delivery code), `report_key_replaced`, `report_key` (demo mode only) |
| Money | `topup`, `order_failed` (a paid test that could not be queued), `credit_expiring`, `credit_expired`, `clean_credit`, `clean_credit_review`, `clean_credit_declined`, `refund`, `refund_failed`, `dispute` |

Without `RESEND_API_KEY` on a real host there is no sign-in by mail and queued mail waits.

## Stripe

Checkout is offered only when `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are both set. With the key alone a customer could pay and never be credited. There is no publishable key: Checkout is hosted by Stripe. Without both values the wallet takes no payments, except on a local deployment with `ALLOW_DEV_PAYMENTS=1`.

The webhook endpoint is:

```text
POST /api/webhooks/stripe
```

Register it in Stripe for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.succeeded`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed` and `refund.failed`.

The app writes its own `Payment` row before the Checkout Session exists. The webhook verifies the signature and credits that payment exactly once, however often the event arrives. When the customer returns before the webhook, the wallet page (or, for the payment of one test, `/orders/<id>`) asks Stripe itself. Every session is in euros; a session in another currency is refused. A session for one test carries the order in its metadata (`orderId`), names the test on its line and returns to `/orders/<id>`; crediting it queues the test (Packages and payment). Refunds of unused credit, refunds made at Stripe, refunds that fail later and card disputes are handled in `src/lib/wallet.ts`. Staff start a refund, handle a failed one and decide clean-result credits on `/admin/payments`. The address Stripe sends the customer back to is `AUTH_URL`.

## Admin area

`/admin` is for staff: the addresses in `ADMIN_EMAILS`, `OPS_EMAILS` and `SUPPORT_EMAILS`. The role follows those lists on every request, whatever role is stored for the account: an address that is on no list has no access, and an address on several lists has the highest role. Every page, server action and route under `/admin` calls `requireAdmin()` itself (`src/lib/authz.ts`). A signed-out visitor is sent to `/login`, a customer gets a 404. Every staff action writes an audit row. The lists are read from the environment of the web process, so a change to one needs a restart of the web service.

### Staff roles and the second approver

Three roles (scenario S3d of `docs/SIMULATION-OPEN-DECISIONS.md`, `src/lib/staff-roles.ts`). Every role reads every page of the console, which shows the role under "Signed in as". What a role may change:

| Role | List | May |
|---|---|---|
| Support | `SUPPORT_EMAILS` | work abuse tickets: log a notice, correct its facts, link or unlink the run, record the acknowledgement, close, reopen. Nothing else changes anything. |
| Ops | `OPS_EMAILS` | everything Support may, plus: cancel and stop runs (one run or every run on an address), place and decide holds, withdraw a report, send a new delivery code, release the report of a Deep test after its expert review (never on their own account), quarantine and release addresses and ranges, decide signed authorizations, re-check and withdraw proofs, switch and lift mailbox codes, retry mail, run the mail job, remove a suppression, reset a sign-in limit, send a test mail, switch a worker off or on, re-sync a payment, mark a failed refund handled, decline a clean-result credit, and refund, adjust or approve a clean-result credit up to €100 at once |
| Admin | `ADMIN_EMAILS` | everything, plus the settings (register a worker, give it a new token, set its source address, add and edit address ranges), approving or rejecting money actions above €100, and resetting another staff member's second factor |

The matrix is `STAFF_ACTIONS` in `src/lib/staff-roles.ts`: every server action names its key right after `requireAdmin()` with `requireStaffAction(admin, "<key>")`, and the pages show a form only to a role that may send it (`staffCan`). A form sent anyway by a role that may not use it changes nothing: the refusal is an audit row `staff.refused` and the staff member lands on `/admin/not-allowed`, which says "Your role does not allow this.", names the role the action needs and leads back.

Money actions above €100, either way, wait for a second person (`src/lib/money-approvals.ts`): a refund of unused credit, a manual adjustment and approving a clean-result credit. The wallet is in euros, so the threshold is €100.00; exactly €100.00 still acts at once. Above it the same form writes a request after the same checks as the real action, the page says "Waiting for a second approver.", and nothing moves: no ledger row, no refund, nothing to Stripe. A different member of staff with the Admin role approves or rejects it on `/admin/payments` under "Money actions waiting for a second approver". The approval moves the money through the same wallet function, with the approver as actor, and claims the request (`MoneyApproval`, status `pending` to `approved`) in the same transaction, so the money moves once or not at all. Nobody approves their own request, and nobody approves a money action on their own account. A rejection needs a note and moves nothing. A request that nobody decides lapses after 7 days and can then only be rejected. Audit rows: `money.approval.request`, `money.approval.approve` and `money.approval.reject` with the target `approval:<id>`, and the row of the money itself (`payment.refund`, `wallet.adjust`, `clean_credit.approve`) carries `requestedBy`, `approvedBy` and `approvalId` in its details. The actor of every staff role is `admin:<email>`.

### Second factor for staff

Every staff address, whatever its role, must enter a code from an authenticator app before the console opens (`src/lib/staff-2fa.ts`, `src/app/login/two-factor`). Customers never see any of it.

- First sign-in: every console page sends the staff member to `/login/two-factor/setup`, which shows a setup link (`otpauth://`, issuer `hackmywebsite.ai`) and the key in groups of four. TOTP as in RFC 6238: HMAC-SHA1, 6 digits, 30-second steps. The second factor is turned on only after one valid code; then ten single-use recovery codes are shown once.
- Every later sign-in: `/login/two-factor` asks "Enter the 6-digit code from your authenticator app." A code is accepted one step either side of now and works once. The passed check is a signed HttpOnly cookie bound to the account and the sign-in time of that session, so a new sign-in needs a new code; it lasts until the session ends, at most 12 hours. Until then pages and server actions send the staff member to the code page (the page asked for is kept in `next`), and the route handlers under `/admin` answer 404, as they do for a customer.
- Five wrong codes in a row lock the account for 15 minutes (audit row `staff.2fa.lock`). A recovery code opens the console once and says how many are left.
- Nobody can switch off their own second factor. Another member of staff with the Admin role resets it on the staff member's page under `/admin/customers` (a reason and a tick, audit row `staff.2fa.reset`); every session of that account ends and its next sign-in sets up a new one (`staff.2fa.enroll`). Ask the person by phone or in person before a reset: whoever holds the mailbox at the moment of the new set-up gets the console.
- Stored: the key encrypted with AES-256-GCM under a key derived from `AUTH_SECRET` (HKDF), the recovery codes as keyed hashes only. Changing `AUTH_SECRET` makes every stored second factor unreadable: reset each staff account afterwards.
- Break-glass, when no admin can get in: `npm run staff:reset-2fa -- --email <address> --reason "<why>"` (`scripts/reset-staff-2fa.mjs`) does the same reset from a shell on the server, with the audit actor `cli`. In the deploy stack it runs from the migrate image (`deploy/README.md`).
- The local dev admin (`ALLOW_DEV_ADMIN`, local deployments only) has no account and no second factor.

- `/admin`: what needs attention, and the service at a glance, including the Deep tests waiting for their expert review.
- `/admin/abuse`: the abuse desk. A ticket per notice with a deadline, find the run by source address and time, link it, the frozen authorization record as a printable page, reply drafts, stop the run or every run on an address, quarantine the address, close. `/admin/abuse/holds` lists and decides holds. The log exports as CSV or JSON, one ticket as JSON.
- `/admin/runs`: search by run, host, customer, source address and time. A run file shows the authorization record, the ownership proof, worker and source address per attempt, stops and holds, the timeline and the controls: stop, kill switch by run or by address, hold. For a Deep test the section "Expert review" holds its report until Ops or Admin release it (`?review=waiting` lists the waiting ones). The file exports as JSON.
- `/admin/customers`: accounts, and per account the balance, domains, runs, payments, ledger, credit, holds and recent activity. Staff can have a new delivery code sent to the owner. On a staff account: its second factor, and the reset by another admin.
- `/admin/verifications`: signed authorizations waiting for review, with the uploaded document as a download, approve and reject. Per domain: check the proof now, and revoke.
- `/admin/payments`: money actions waiting for a second approver, top-ups with their state at Stripe, refunds, failed refunds, clean-result credits waiting for a decision, manual adjustments and a check that every wallet adds up.
- `/admin/email`: the outbox by state, retry, the suppression list, a test mail and a button that runs the mail job. Mail content is never shown.
- `/admin/workers`: register a worker (the token is shown once, only its hash is stored), give it a new token, switch it off or on, set its source address.
- `/admin/egress`: address ranges, assignments, the last 24 hours of traffic, quarantine and release per range and per address. Nothing on the page is estimated.
- `/admin/audit`: the audit log.

No admin page shows report content or swarm notes. A run file shows how many findings there are per severity, nothing more, with one exception: while the expert review of a Deep test waits, its section "Expert review" shows the findings as stored (title, severity, status, endpoint) to Ops and Admin, so they can review them. Support does not see them, and the export does not hold them.

## Public pages

- `/` (with the pricing section, `/pricing` redirects to it) and `/sample-report`
- `/guides` and `/guides/<slug>`: tutorials, explainers and use cases for site owners, one page each, all linked from the homepage. The list is `src/lib/guides.ts` (address, kind, icon, dates, code samples, related guides); the words are in `messages/en.json` under `guides.items.<key>`. To add a guide, add an entry to the list and its text to `en.json`: the page, the homepage section, the guides page and the sitemap pick it up, and `tests/unit/guides.test.mjs` says what is missing. Prices, periods and run times are placeholders filled in from the code (`guideValues` in `src/lib/guide-content.ts`), never written out. Each guide has a canonical address, Open Graph data and structured data (article, breadcrumbs, questions, and how-to steps for a tutorial). The guides are translated into Dutch (`messages/nl.json`); a translation of a guide in a message file gives that language the guide's address by itself.
- Guide screens: the guides show screens of the portal and of the sample report (`figures` in `src/lib/guides.ts`, by section and step; the words are `guides.figures.<name>` in the message files). The pictures are `public/guide-screens/<language>/<name>.webp` for a wide window and `<name>-mobile.webp` for a window as narrow as a phone (`src/components/guides/guide-figure.tsx` serves the second one below 640px), in English and Dutch; a guide shown in another language uses the English ones. Their sizes are in `src/lib/guide-figures.json`, so the page reserves the room before a picture loads. The first screen of each how-to step and all screens of a guide are in its structured data, and the sitemap lists them per language.
  - `scripts/capture-guide-screens.mjs` makes them. It runs one whole test as a customer in the local test stack (`tests/README.md`): it signs in as `owner@example.com`, adds `example.com`, proves control with a DNS record that the stack's DNS server serves, sets a report passphrase, pays for a Pentest at the stack's checkout, follows the run and opens the sealed report. Every page in the pictures is the real portal. The stack has no scan engine, so the script plays the scanner through the worker API, as the browser tests do: the notes of the agents, the findings and the small report in the pictures are example data written in that script, not the result of a scan. The three pictures of a report's parts come from `/sample-report`.
  - To make them again after a change to a page they show: `npm run test:db` once, start the stack (`TEST_APP_PORT=3134 node tests/support/stack.mjs`) and run `TEST_APP_PORT=3134 node scripts/capture-guide-screens.mjs`. It writes both languages and the sizes; `--locales nl` does one language, `--whole --out <folder>` saves whole pages to choose a crop from. A run sets aside the account of the run before it, so it can be repeated. `tests/unit/guides.test.mjs` checks that every screen a guide names has its pictures, its recorded size and its words, and that no picture is left over.
- Language addresses: the homepage, the sample report, the guides page and every guide have one address per language. English keeps the address without a prefix; every other language has its code in front (`/nl`, `/nl/sample-report`, `/nl/guides`, `/nl/guides/<slug>`). The scheme is the last part of `src/i18n/config.ts` and it is pure. `src/proxy.ts` rewrites a language address to the page that already exists and passes the language on in the request header `x-hmw-locale`, which it removes from every other page request; `getLocale()` (`src/i18n/server.ts`) reads the address first, then the `hmw-locale` cookie, then Accept-Language. `/en/...` answers 308 to the address without a prefix. A language code in front of any other page (`/nl/login`) is not an address and is not found.
  - A language only has an address for a page when its message file has its own text for it (`src/lib/page-languages.ts`: one marker message per page, for a guide its title). That one rule feeds the links on a page, the canonical address, the `hreflang` alternates (with `x-default`, the English address) and the sitemap. A language address without its own text answers 307 to the English address (`leaveAddressWithoutText` in `src/i18n/page.ts`), so `/de/guides/<slug>` never serves the English guide as German and starts to work by itself once the guide is translated. Today the homepage and the sample report have 31 languages and the guides two (English and Dutch).
  - An address without a prefix behaves as before: a visitor with the cookie or a browser language gets that language there, without a redirect, and the page then names the language address as its canonical. A crawler sends neither, so it reads English there and each other language at its own address.
  - On a page shown in Dutch, links to these four kinds of page lead to the Dutch address where there is one (`hrefFor`). The language picker goes to the matching address on these pages with a full page load, and refreshes in place everywhere else. Opening a language address does not set the cookie: the cookie also becomes the language of an account at sign-in. The root layout is shared by all languages, so `src/components/locale-sync.tsx` refreshes it once when a visitor moves between a language address and a page that is shown in another language.
  - To give a new page language addresses: add it to `isLocalizedPath` in `src/i18n/config.ts` and to `markerOf` in `src/lib/page-languages.ts`, call `leaveAddressWithoutText` first in the page, take `alternates` from `pageAlternates`, pass its links through `hrefFor` and add it to `src/app/sitemap.ts`.
- The package of a price card travels with the visitor. A "Start" button on a card of the homepage is `/start?package=pentest` (`quick-scan`, `pentest`, `deep`; `pakket` is read too), with `&premium=1` for the Elite agents (`startPath` in `src/lib/packages.ts`). `/start` (`src/app/start/route.ts`) sends the visitor on to `/assessments/new?tier=PENTEST`. Someone who is not signed in lands on `/login`, which then reads "Start your first test." and shows the package and its price above the form, first on a phone. The choice is also kept in the cookie `hmw_package` (7 days, not readable by scripts), for a new customer who first has to prove a domain and make a report key: the order page reads it when its address names no package, and ordering the test removes it. The cookie is in the cookie statement (`src/lib/legal/cookies.*.ts`).
- The head of the homepage carries structured data (`Organization`, `Service` with one `Offer` per package at the price of `src/lib/packages.ts`, and `FAQPage` with the questions on the page), in the language of the page.
- A shared link gets a picture of 1200 by 630 in the language of the page: `public/og/<language>.png`, named in the head by `shareImages` (`src/lib/share-image.ts`). `node scripts/make-share-images.mjs` draws all 31 from the headline (`home.hero.title`) and the name of the service (`home.hero.service`) in the message files, with the installed Chrome and the fonts of `public/fonts`. Next to those words stands a drawing of a test at work: the five agents by name with how far each is, and the findings of the sample report by severity. It has no words but the agents' names, so it is the same in every language, and it mirrors for a language written from right to left. Run the script again when one of the two texts changes (`--only nl,en --out <folder>` tries a change without touching `public/og`); the pictures hold no price.
- A page that does not exist answers 404 with the menu of the site, in the language of its address (`/nl/...`) or else of the visitor (`src/app/not-found.tsx`, `prefixLocale` in `src/i18n/config.ts`).
- `/sitemap.xml` (`src/app/sitemap.ts`): the homepage, the sample report and the guides, one entry for every language version with its `hreflang` alternates and, for a guide, the screens it shows in that language, and `/abuse`. `public/robots.txt` names it. Nothing of the portal is listed.
- `/abuse`: who to contact about scan traffic, what to send and what happens next. It lists the active egress ranges. A documentation range such as the seeded demo pool is never listed.
- `/.well-known/security.txt`: the contact from `ABUSE_EMAIL` and `ABUSE_PHONE`, with `/abuse` as the policy.
- `/delivery/<token>`: the delivery page.
- `/api/health`

## Background jobs

`src/lib/scheduler.ts` runs five jobs on timers inside the app process. They start from `src/instrumentation.ts`. Each job is safe to run twice at once.

| Job | Default interval | What it does |
|---|---|---|
| `email` | 30 seconds | recovers interrupted sends, expires late mail, sends what is due, removes stored bodies, trims the log |
| `runs` | 1 minute | enforces stop orders, recovers runs whose worker is gone, stops stalled and overdue runs, returns parked runs, cancels runs that waited 7 days |
| `credits` | 1 hour | expires credit, sends the reminders, settles card payments that are still pending a day after checkout |
| `verification` | 1 hour | marks lapsed verifications as expired, sends the reminder 7 days before |
| `retention` | 6 hours | removes delivery codes that expired or were locked more than 90 days ago, reports bundle files without a row and rows without a file. It never deletes a report. |

A job can also be run from outside:

```text
POST /api/internal/jobs/<email|runs|credits|verification|retention>
x-cron-secret: <CRON_SECRET>
```

`POST /api/internal/email/flush` with the same header sends the mail that is due. `CRON_SECRET` must be 16 characters or more. `SCHEDULER_DISABLED=1` switches the timers off. An interval of 0 switches one job off.

## Client address, rate limits and headers

- The client address is read from the right-hand end of `x-forwarded-for`, counted by `TRUSTED_PROXY_HOPS` (default 1, see `src/lib/rate-limit.ts`). It is only trustworthy when the app is reachable through the proxy alone, so the app port must never be published.
- Rate limits cover sign-in, top-ups, adding and verifying domains, code requests, authorization uploads, queueing and cancelling runs, report key changes and delivery codes. Wrong worker tokens are counted per address: twenty in ten minutes and the address is refused. All counters are in memory per process, so they hold for one web instance only.
- `next.config.ts` sends `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy` and a `Content-Security-Policy` on every response. Pages under `/delivery` and `/login` send `Referrer-Policy: no-referrer`.
- The content security policy lets a page load from this site only: `default-src 'self'`, no plugins (`object-src 'none'`), no framing by anyone (`frame-ancestors 'none'`), and a form may only go to this site or to Stripe's checkout (`form-action`). `data:` and `blob:` are allowed for what a page makes itself (a QR code, the textures of the 3D models, the pictures inside a sealed report). Inline scripts and styles are still allowed, because Next writes the data of a page in inline scripts: refusing those takes a nonce per request and a check on a production build, and is not done yet. A service that loads from another host (analytics, a chat widget, a payment script) must be added to the policy in `next.config.ts` first, or the browser blocks it. `tests/unit/site-assets.test.mjs` holds the policy of a build to this, and `tests/e2e/public-site.spec.mjs` opens the public pages in Chrome and fails on any rule that is broken or any request to another host.
- Fonts and flags are the site's own files, so no visitor's address goes to a third party: `public/fonts/v1` (Inter, Fraunces, Reddit Sans, Fira Sans and the Material Symbols icons, with their licences and one stylesheet, `fonts.css`) and `public/flags/v1` (the round flags of the language picker). `node scripts/fetch-site-assets.mjs` fetches them again; `src/lib/site-assets.ts` names the folders. The folder carries a version, so the files are sent with a cache time of a year: a changed file goes into a new folder (`v2`) and the three places that name the version change with it.

## Environment

`.env.example` documents every variable. The ones the app reads:

| Variable | Purpose |
|---|---|
| `DATABASE_URL`, `DATABASE_POOL_SIZE` | database connection and pool size (default 5) |
| `AUTH_SECRET` | the secret behind sessions and sign-in tokens, and the keys of the staff second factor. Changing it makes every stored second factor unreadable. |
| `AUTH_URL`, `NEXT_PUBLIC_APP_URL` | the public address of the app. `AUTH_URL` is required in production. |
| `ADMIN_EMAILS`, `OPS_EMAILS`, `SUPPORT_EMAILS` | comma separated staff addresses, one list per role (Admin, Ops, Support). The highest list an address is on decides. |
| `RESEND_API_KEY`, `EMAIL_FROM`, `SUPPORT_EMAIL`, `EMAIL_REPLY_TO` | mail provider, sender, support address in every mail, reply address |
| `RESEND_WEBHOOK_SECRET` | signing secret of the Resend webhook. Without it the route answers 503. |
| `EMAIL_LOG_RETENTION_DAYS` | days to keep finished rows of the mail log (default 180, 0 keeps them) |
| `CRON_SECRET` | secret for the internal job routes |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe Checkout and its webhook |
| `DELIVERY_CODE_PEPPER` | hashes delivery codes and role-mailbox codes, derives delivery links. Required on a real host, 16 characters or more. Changing it ends every outstanding code and link. |
| `REPORT_STORAGE_DIR` | where sealed bundles are stored (default `data/reports`) |
| `AUTHORIZATION_STORAGE_DIR` | where uploaded signed authorizations are stored (default `data/authorizations`) |
| `WORKER_TOKEN_PEPPER` | hashes worker tokens. Without it on a real host every worker request answers 503. |
| `ABUSE_EMAIL`, `ABUSE_PHONE`, `ABUSE_OFFICER_NAME` | public abuse contact, and the name on abuse reply drafts |
| `TRUSTED_PROXY_HOPS` | reverse proxies in front of the app (default 1) |
| `RUN_STALL_MINUTES` | minutes without progress before a run is stopped and tried again (default 60) |
| `SCHEDULER_DISABLED`, `EMAIL_FLUSH_INTERVAL_MS`, `RUN_RECONCILE_INTERVAL_MS`, `CREDIT_EXPIRY_INTERVAL_MS`, `VERIFICATION_SWEEP_INTERVAL_MS`, `RETENTION_INTERVAL_MS` | background jobs |
| `ALLOW_DEV_*`, `DEMO_MODE`, `RATE_LIMIT_DISABLED`, `DEV_ADMIN_SECRET`, `DEV_ADMIN_SECURE`, `DEV_DELIVERY_CODE`, `MOCK_RUN_DURATION_MS` | local development only |
| `WORKER_TOKEN`, `WORKER_SMOKE_URL` | read by `scripts/seed.mjs` and `scripts/worker-smoke.mjs`, not by the app |
| `STRIPE_API_BASE`, `RESEND_BASE_URL`, `VERIFY_*`, `HMW_TEST_STACK` | the automated test stack only. They are honoured on a local deployment only. |
| `NEXT_IGNORE_TYPES` | `1` lets `next build` skip type checking |

`COOKIE_SECURE`, `SCAN_ENGINE`, `SCAN_PORTAL_URL` and the `SPACES_*` variables are in `.env.example` but the app code does not read them today.

## Database

Prisma 7 reads the datasource URL from `prisma.config.ts`, which loads `.env.local` or `.env`. Migrations live in `prisma/migrations`. The adapter is configured in `src/lib/db.ts`.

```bash
npm run db:generate
npm run db:migrate
npm run db:deploy
npm run db:seed
```

## Tests

Three layers run against a local stack that uses its own database (`hmw_test`), a fake Resend server, a fake Stripe server, a fake DNS server and a fake HTTPS site. Nothing in it reaches the real providers.

```bash
npm run test:db      # once, and after every schema change
npm run test:stack   # the app on http://localhost:3124 plus the fake servers
npm run test:unit
npm run test:api
npm run test:e2e
```

`npm test` runs the three layers in that order. See `tests/README.md`.

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Next dev server |
| `npm run build` | production build |
| `npm run start` | serve the production build with `next start`. The Docker image runs `node server.js` from the standalone output. |
| `npm run db:generate` | generate the Prisma client |
| `npm run db:migrate` | create and apply a dev migration |
| `npm run db:push` | push the schema without a migration (the test database uses this) |
| `npm run db:deploy` | apply migrations in production |
| `npm run db:seed` | local admin, demo customer, worker and egress data |
| `npm run staff:reset-2fa -- --email <address> --reason "<why>"` | break-glass: reset the second factor of one staff account, end its sessions and write an audit row with the actor `cli` (`scripts/reset-staff-2fa.mjs`). For when no admin can reset it in the console. |
| `npm run db:studio` | Prisma Studio |
| `npm run worker:smoke` | walk one queued run through the worker API by hand. It needs `WORKER_SMOKE_URL`, claims a real queued run of that portal and completes it, and the customer is charged the price of the run's package. Never point it at production. |
| `node scripts/fetch-site-assets.mjs` | fetch the fonts and the round flags again into `public/fonts/v1` and `public/flags/v1`, with their licences |
| `node scripts/make-share-images.mjs` | draw the picture of a shared link for every language into `public/og` (needs the installed Chrome) |
| `npm run test:db` | bring `hmw_test` in line with the schema and seed it |
| `npm run test:stack` | start the test stack |
| `npm run test:unit`, `test:api`, `test:e2e`, `test` | the test layers |
| `npm run test:rate` | the rate-limit unit test only (`tests/unit/rate-limit.test.mjs`) |

## What is not built or not configured

- The demo worker is for a local preview only. The worker API is implemented, with tests in `tests/api/runs-*.test.mjs`. The state of the real worker is in `../../worker/README.md` and `../../docs/WORKER-API.md`.
- The portal accepts one sealed HTML document per run. PDF is the browser's print dialog and the ZIP is made in the browser. A report made of several files, and server-side PDF, are not built.
- Sealed bundles and signed authorizations are files on local disk. There is no object storage. Both directories must be backed up: they are not in the database dump.
- Rate limits and sign-in counters live in memory. A second web instance needs a shared store first.
- Checkout has no tax handling and the app makes no invoices. It keeps the receipt link that Stripe sends.
- A customer cannot change the address of the account.
- Egress data is seeded demo data locally. A real range is added on `/admin/egress`. The gateway is described in `../../docs/EGRESS-PLAN.md` and `../../infra/egress/README.md`.
- Real mail needs `RESEND_API_KEY`, a verified sending domain and the Resend webhook. Real payments need both Stripe values and the Stripe webhook.
