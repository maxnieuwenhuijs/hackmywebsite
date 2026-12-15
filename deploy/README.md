# Production deployment

Target: one Linux host for the web app, database, and Caddy. The scan worker is separate. The host can be a DigitalOcean droplet or the LeaseWeb R730XD dedicated server; the Compose stack is the same.

> **Go-live on the LeaseWeb server (2026-12-07):** use the DeepSeek runbook [`docs/deepseek/GO-LIVE-SERVER.md`](../docs/deepseek/GO-LIVE-SERVER.md) and the one-page [`docs/deepseek/DEPLOY-DAY-CHECKLIST.md`](../docs/deepseek/DEPLOY-DAY-CHECKLIST.md). That scope is the **portal preview**: Stripe keys empty, no worker registered, no scan traffic. This file remains the application deployment contract below.

DigitalOcean Droplets are Linux only. Do not plan to run the Windows scan worker on the same droplet.

## Recommended split

| Component | Host |
|---|---|
| Web, API, admin | Ubuntu droplet, Docker Compose |
| MariaDB | MySQL-compatible container on the same droplet, or managed MySQL |
| TLS | Caddy on the droplet, or Cloudflare proxy |
| Scan worker | Windows VM at Azure, AWS or a Windows VPS |
| Egress | Linux gateway with a static IP, or a /28 provider |

## Droplet

- Ubuntu 24.04 LTS
- 2 vCPU, 4 GB RAM minimum
- 80 GB SSD
- Docker Engine and Compose plugin
- Firewall: 22 from your IP, 80 and 443 from the internet
- DNS A record for `DOMAIN` pointing at the droplet

## First deploy

```bash
git clone <repo> hackmywebsite
cd hackmywebsite/deploy
cp .env.production.example .env.production
# edit every secret and the domain
chmod +x backup-db.sh
docker compose --env-file .env.production up -d --build
docker compose --env-file .env.production ps
```

Caddy obtains a certificate automatically when DNS points at the droplet. The first build can take several minutes.

Health check:

```bash
curl -fsS https://app.example.com/api/health
```

## How the stack is wired

- Only Caddy is reachable from outside, on ports 80 and 443. The `web` service exposes port 3000 to the Compose network and does not publish it on the host. Keep it that way: the app trusts the client address that Caddy reports in `x-forwarded-for`, and Docker publishes ports past the host firewall. With the app port open, anyone could send that header themselves and walk past every per-address limit.
- `TRUSTED_PROXY_HOPS=1` fits this stack: one reverse proxy of our own, Caddy. Use `2` when a CDN stands in front of Caddy and Caddy lists it under `trusted_proxies`. The app reads the client address from the right-hand end of `x-forwarded-for`, counted by this number.
- With Cloudflare in front (orange cloud), four things have to be right:
  1. `TRUSTED_PROXY_HOPS=2` in `.env.production`. The `Caddyfile` already lists Cloudflare's ranges under `trusted_proxies`. With `1` the app takes Cloudflare's address for the visitor's, so every per-address limit, the audit log and the stored authorization record carry the wrong address. Check after the restart: sign in and look at the address on `/admin/audit`; it must be your own, not one of Cloudflare's.
  2. SSL/TLS mode "Full (strict)" in Cloudflare. Caddy needs a certificate Cloudflare accepts: its own (issue it once with the record on "DNS only", and watch the renewal), or a Cloudflare Origin certificate.
  3. Ports 80 and 443 open to Cloudflare's ranges only (`ufw`), so nobody reaches the server around Cloudflare. Docker publishes ports past `ufw`: put the rules in the `DOCKER-USER` chain or they have no effect.
  4. No bot challenge on `/api/*`. Stripe, Resend and the worker call those paths and cannot answer a challenge page.
- The app sends its own security headers (`apps/web/next.config.ts`). The `Caddyfile` adds `Strict-Transport-Security`, removes the `Server` header and fills in `X-Content-Type-Options`, `X-Frame-Options` and `Referrer-Policy` only when a response has none.
- The `migrate` service runs `prisma migrate deploy` before the web container starts.
- Background jobs run on timers inside the web process: mail retries, stuck runs and stop orders, credit expiry, lapsed verifications and retention. No cron entry is needed. If you want to run a job from outside, call `POST /api/internal/jobs/<email|runs|credits|verification|retention>` with the header `x-cron-secret: <CRON_SECRET>`.
- Two volumes hold files that are not in the database: `report-data` (the sealed reports, `/app/data/reports`) and `authorization-data` (uploaded signed authorizations, `/app/data/authorizations`). See Backups.
- The demo account (`/demo`, see `apps/web/README.md`) reads `demo/pack.json` and `demo/report.html` in the `report-data` volume. To put them there, from `deploy`: `tar -C <folder of both files> -cf - pack.json report.html | docker compose --env-file .env.production exec -T web sh -c "mkdir -p /app/data/reports/demo && tar -xmf - -C /app/data/reports/demo"`. The `m` gives the files the time of the copy, which is how the portal sees that they are new.

## Production settings

`.env.production.example` lists every value with a comment. In short:

- `DOMAIN` is the host name. `AUTH_URL` and `NEXT_PUBLIC_APP_URL` are the same address with `https://` in front. `AUTH_URL` is required: sign-in links, links in mail and the address Stripe sends a customer back to are built from it. It also decides whether the deployment counts as local, which is what the development switches look at.
- Real `AUTH_SECRET`, `DELIVERY_CODE_PEPPER`, `WORKER_TOKEN_PEPPER` and `CRON_SECRET`: long random values, 16 characters or more. The app refuses a `CRON_SECRET` or `DELIVERY_CODE_PEPPER` that is short or still the placeholder. Without `WORKER_TOKEN_PEPPER` every worker request answers 503. Changing `DELIVERY_CODE_PEPPER` later ends every outstanding delivery code and link, and changing `WORKER_TOKEN_PEPPER` ends every worker token.
- `ADMIN_EMAILS` set to the owner account, and `OPS_EMAILS` and `SUPPORT_EMAILS` for staff with a narrower role (see First admin)
- Resend: `RESEND_API_KEY`, `EMAIL_FROM`, `SUPPORT_EMAIL` and `RESEND_WEBHOOK_SECRET` (see Mail)
- Stripe: `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, both (see Stripe). There is no publishable key.
- `ABUSE_EMAIL`, `ABUSE_PHONE` and `ABUSE_OFFICER_NAME` (see Abuse contact)
- `DEEPSEEK_API_KEY` for the chat behind "Questions?". Without it the window only offers the mail button. Optional: `CHAT_DAILY_LIMIT` (500 questions a day, 0 switches the chat off) and `CHAT_MODEL`.
- `GA_MEASUREMENT_ID` for Google Analytics 4, optional. With it, visitors of the public pages are asked for consent and the tag is loaded only after a yes. Without it there is no question and nothing of Google in any page.
- `TRUSTED_PROXY_HOPS=1`
- `ALLOW_DEV_LOGIN=0`
- `ALLOW_DEV_ADMIN=0`
- `ALLOW_DEV_PAYMENTS=0`
- `ALLOW_DEV_EMAIL=0`
- `ALLOW_DEV_VERIFICATION=0`
- `DEMO_MODE=0`
- `RATE_LIMIT_DISABLED=0`

The development switches are ignored on a deployment whose `AUTH_URL` is not a local address, whatever their value. The app logs every switch that is set and ignored when it starts, and the admin console shows the same notice. Set them to 0 anyway.

## First admin

The first admin is the address in `ADMIN_EMAILS`. Sign in with it on `/login` after the deploy: the account is created by the first magic-link sign-in, and it is an admin from that moment. The role follows the staff lists on every request: an address that is taken off a list loses that role as soon as the web container runs with the new value (`docker compose --env-file .env.production up -d`).

Staff have one of three roles, each from its own list. `ADMIN_EMAILS`: everything, including workers, address ranges, approving money actions above €100 and resetting another staff member's second factor. `OPS_EMAILS`: stopping runs, holds, quarantine, verification decisions, mail, and refunds, adjustments and clean-result credits up to €100. `SUPPORT_EMAILS`: reading the console and working abuse tickets. An address on more than one list gets the highest role. Above €100 a refund, an adjustment or a clean-result credit waits on `/admin/payments` until a different admin approves it.

Every staff account needs a second factor before the console opens. Have an authenticator app ready for the first sign-in: the console shows a setup link and a key, turns the second factor on after one valid code and shows ten recovery codes once. Store those offline. After that every sign-in asks for the 6-digit code. A staff member who loses the phone uses a recovery code, or asks another admin to reset the second factor on their page under `/admin/customers`. Nobody can switch off their own. Changing `AUTH_SECRET` makes every stored second factor unreadable, so plan that together with a reset of each staff account.

Break-glass, when no admin can get into the console any more (every phone and every recovery code lost): reset one staff account from the droplet. The migrate image carries the script and a generated client:

```bash
docker compose --env-file .env.production run --rm migrate node scripts/reset-staff-2fa.mjs --email <staff address> --reason "<why, 10 characters or more>"
```

It removes that account's key and recovery codes, ends every session of the account and writes an audit row `staff.2fa.reset` with the actor `cli`, the reason, the host name and the system user. Sign in with that address afterwards and set up a new authenticator app at once. It never prints the database address.

Sign-in needs working mail. Without `RESEND_API_KEY` nobody can sign in, staff included, and there is no dev admin on a real host. Set up Resend first.

## Mail

1. Verify the sending domain in Resend and set `RESEND_API_KEY` and `EMAIL_FROM` to an address on that domain.
2. Set `SUPPORT_EMAIL` to a mailbox someone reads. It is in the footer of every mail and on the login page, and the "Plan a call about this report" link of a released Deep report is a mail to it. The addresses on `OPS_EMAILS` and `ADMIN_EMAILS` get a mail each time a Deep test waits for its expert review. Replies go to `EMAIL_REPLY_TO`, or to `SUPPORT_EMAIL` when that is empty.
3. Register a webhook in Resend for `https://<your-domain>/api/webhooks/resend` with the events `email.bounced`, `email.complained` and `email.failed`. Put its signing secret (`whsec_...`) in `RESEND_WEBHOOK_SECRET`. Without the secret the route answers 503 and bounces and spam complaints are not processed.
4. After the first sign-in, open `/admin/email` and use "Send me a test mail".

## Stripe

1. Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. Checkout is offered only when both are set. Without both the wallet takes no payments.
2. Register a webhook in Stripe for `https://<your-domain>/api/webhooks/stripe` with these events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.succeeded`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`, `refund.failed`, `invoice.finalized`, `invoice.paid` and `credit_note.created`. An endpoint that was registered before the last three were added needs them added.
3. No product or price has to be created in Stripe: the amount travels with each Checkout Session. Every session is in euros (EUR). The portal sells fixed packages (`apps/web/src/lib/packages.ts`: Quick scan €249, Pentest €990, Deep €2,490), and a customer whose balance does not cover a package pays for that one test at its own checkout, whose line names the test and which gets an invoice of its own; the payment then queues the test. Top-ups of €50 to €100,000 remain available.
4. Start with test keys and a test card, and check that the balance appears on `/wallet` and the payment on `/admin/payments`. Then pay for one test from a customer without balance: the checkout must ask for exactly the package price, the return page must lead to the queued run, and the invoice must name the test.
5. The migration `20261204090000_fixed_packages_eur` switches every existing wallet to EUR without converting its amounts, and adds the `TestOrder` table. The migration `20261204120000_free_retest` adds `Run.retestOfRunId`, the link of a free retest to its test (unique). The migration `20261204150000_deep_review` adds the `RunReview` table: the report of a Deep test waits there until staff with the Ops or Admin role release it. Apply them with the other migrations (`migrate` service) before the web container starts with this version.

### VAT, invoices and credit notes (S3f)

Stripe does all of it; the portal numbers and renders nothing itself.

- Every account gets one Stripe Customer at its first card payment (`User.stripeCustomerId`), a top-up or the payment for one test, and every later payment reuses it. Checkout saves the billing address, the name and a business's VAT number on it.
- Stripe Tax computes the VAT (`automatic_tax`). The top-up price is sent tax-exclusive, so the customer pays the amount plus VAT and the wallet is credited the amount without VAT. A business can enter its VAT number in Checkout (`tax_id_collection`); Stripe checks its format before the payment, and Stripe Tax applies the EU reverse charge to a valid one. A number Stripe refuses never reaches the portal.
- Stripe issues an invoice for every Checkout payment (`invoice_creation`), a top-up or one test, with Stripe's number and PDF. The invoice of a test names it: its line is "Pentest of example.com" and its description "Security test on hackmywebsite.ai: Pentest of example.com.". The portal records it (`Invoice`: Stripe's id, the number, the amounts with and without VAT, the links to the hosted invoice and the PDF, and the SHA-256 of the PDF as it was first fetched) from the session, `invoice.finalized` and `invoice.paid`. A recorded invoice is never changed. If one is missing on `/admin/payments`, "Fetch the invoice from Stripe" records it.
- A refund of unused credit from a top-up with an invoice is a Stripe credit note on that invoice, with `refund_amount`: it credits the refunded amount plus its share of the VAT and refunds that to the card. The wallet and the ledger move the amount without VAT, the invoice does not change, and the portal records the credit note (`CreditNote`) next to its invoice. Above €100 the refund still waits for a second approver, and the credit note is made only when the money moves on approval. A top-up without an invoice (paid before invoices, or through the local dev provider) is refunded as before.
- Clean-result credits and manual adjustments move wallet balance only. They make no credit note.
- Stripe keeps the invoices and credit notes; the retention of 7 years (D11) is Stripe's. The portal's `Invoice` and `CreditNote` rows refer to the payment and the account by id only, so they stay when those go.

Only the owner can do the following, in the Stripe Dashboard and with the accountant. Without the first step every checkout fails, because Checkout asks for automatic tax.

1. Switch on Stripe Tax (Settings, Tax): the business (head office) address in the Netherlands, the Dutch VAT registration and any other registrations, the default product tax code for the prepaid balance and for a single security test (the portal sends no tax code with either, so the default applies to both), and how cross-border sales to consumers are taxed. The portal sends the price as tax-exclusive itself.
2. Set the invoice details (Settings, Billing, Invoices): the business name and address, the Dutch VAT number as the account tax ID shown on invoices, the invoice numbering (a prefix and a sequence, sequential across the account), a default footer if one is needed, and whether Stripe emails invoices, receipts and credit notes to customers.
3. Have the accountant confirm the VAT treatment before the first paid invoice: VAT on a prepaid balance at the moment of the top-up, VAT on a single test paid at its own checkout at the moment of that payment, 21% Dutch VAT for consumers, the reverse charge for EU businesses with a valid VAT number (Stripe checks the format, and the registry asynchronously), no VAT outside the EU, and the text Stripe prints on a reverse-charge invoice. Then check one invoice and one credit note made with test keys.

## Abuse contact

`ABUSE_EMAIL` (default `abuse@hackmywebsite.ai`) is published on `/abuse`, in `/.well-known/security.txt` and in the footer of every mail the portal sends. The mailbox must exist and be watched before any scan traffic starts: see `docs/ABUSE-RESPONSE.md`. `ABUSE_PHONE` is optional and is shown on `/abuse` and in `security.txt` when set. `ABUSE_OFFICER_NAME` is the name staff sign abuse replies with: it fills the reply drafts in the abuse desk (`/admin/abuse`).

`/abuse` also lists the scanner ranges: every range that is active on `/admin/egress`. A documentation range, such as the demo range of the local seed, is never listed.

## Worker

The worker runs on Windows or on a validated Linux host outside this droplet:

```powershell
$env:HMW_WEB_URL='https://app.example.com'
$env:HMW_WORKER_TOKEN='the production worker token'
$env:HMW_RUNS_DIR='C:\hmw\runs'
node worker\worker.mjs
```

Use the NSSM instructions in `worker/README.md`.

Register the worker in the portal on `/admin/workers`: give it a name and the source address and range its scan traffic leaves from. The page shows the token once. Set it as `HMW_WORKER_TOKEN` on the worker. Only the hash of the token is stored, and the same page makes a new token or switches a worker off. A worker gets runs only when its source address lies inside a range that is active on `/admin/egress` and is not quarantined, so add the range there first. The local seed is for development only, and `WORKER_TOKEN` in an environment file is read by that seed, not by the app.

The worker report path must run the two-gate pipeline in the same order as `server.mjs`:

```text
evidence_build -> verify_claims -> report_ai -> verify_claims --copy --lang -> advisor -> report_kit_build -> bundle
```

Do not expose a production `--force` or `--allow-unverified` path. A blocked copy audit or missing verification means the run is unverified/inconclusive and goes to admin review, not to the customer. The in-run Overseer must finish before the report step; `findings.json` must contain only Overseer-approved findings. The ten-lane swarm plus the Overseer needs roughly 8 vCPU / 16 GB for one active full-tier run (see `docs/HOSTING-PLAN.md` section 17 and `docs/LINUX-WORKER.md`).

## Backups

```bash
cd deploy
./backup-db.sh
```

This keeps 14 daily database dumps. The script does not schedule itself: run it from cron once a day.

Two volumes are separate from the database and are not in the dump:

| Volume | Path in the web container | What it holds |
|---|---|---|
| `report-data` | `/app/data/reports` | the sealed reports (ciphertext). The database holds the envelope, the hash and a file name per report, not the ciphertext. |
| `authorization-data` | `/app/data/authorizations` | signed authorizations that customers uploaded. They are the evidence behind every signed-authorization proof. |

Add a backup of both volumes, or move the reports to object storage, before launch. A database restore without these files leaves every report undeliverable and every signed authorization without its document. One way to copy both directories out of the running container (an example, test it and its restore on staging first):

```bash
cd deploy
mkdir -p backups
docker compose --env-file .env.production exec -T web \
  tar -czf - -C /app/data reports authorizations \
  > "backups/hmw-files-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
```

Manual restore of the database:

```bash
gunzip -c backups/hmw-YYYYMMDDTHHMMSSZ.sql.gz | \
  docker compose --env-file .env.production exec -T db \
  mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" "$MARIADB_DATABASE"
```

Test the restore on a staging droplet before launch.

## Updates

```bash
git pull
cd deploy
docker compose --env-file .env.production up -d --build
```

The `migrate` service runs `prisma migrate deploy` before the web container starts.

## Windows alternative

DigitalOcean does not sell Windows Server droplets. If Windows agents must stay, use a Windows VM from Azure, AWS or a Windows VPS and connect it outbound over HTTPS to this droplet. The worker needs no inbound ports.

The DSH CLI itself is cross-platform and the Linux headless path is smoke-tested; the remaining blocker is the full Linux worker validation (ten-lane swarm, Chromium/nuclei, two-gate report pipeline, egress). See `docs/LINUX-WORKER.md`, `docs/LINUX-SERVER-TODO.md` and `docs/HOSTING-PLAN.md` section 17.

## Not covered yet

- Linux worker validation (full ten-lane swarm, two-gate pipeline, Chromium/nuclei, egress).
- Persisting `overseer.json`/`verification.json` through the worker upload and portal report path.
- Managed MySQL and object storage migration.
- A scheduled backup of the report and authorization volumes (`backup-db.sh` covers the database only).
- A real /28 egress range.
- Monitoring and alerting.
- Automated deploy rollback.
- SSL mode for the database.
- Multi-instance web hosting and Redis rate limits.
