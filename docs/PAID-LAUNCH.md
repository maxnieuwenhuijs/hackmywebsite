# Full go-live: what is ready, what is missing, and the order

Status: **2026-12-10: the worker runs on the server and is registered; the portal still runs the
previous build; the first real run is the next step.** The owner asked to go fully live: portal,
real worker and payments. This file records the state, what is still missing, and the order. The
preview runbook is [`deepseek/GO-LIVE-SERVER.md`](deepseek/GO-LIVE-SERVER.md) and the app contract is
[`../deploy/README.md`](../deploy/README.md); where they say "preview, no payments, no worker", this
file is the paid-launch variant.

## 1. Ready in the repository

- [x] Portal code, legal pages and the order-to-legal tie-up: branch `claude/homepage-landing-portal-01d8b2`
      merged into `main` (merge commit `345f11c`), together with the two commits of 2026-12-10
      (`5661de2` clean fee, `843009c` real worker adapter). The guides/language-address line from
      origin was merged on top and pushed (`1abbe22`).
- [x] **The worker host is set up and running (2026-12-10, 11:45 UTC).** On the LeaseWeb server
      (`s146123`, Ubuntu 24.04, user `hmw`) the checkout is at `1abbe22` and Node `24.24.0`, the DSH
      CLI (`0.2.2-rc.1`, headless profile on the DeepSeek default), nuclei `v3.11.1` with 14,727
      templates are installed under `~/`. The worker runs from a tmux session `hmw-worker` with a
      restart loop (`~/run-worker.sh`, log `~/hmw-worker.log`), is registered in the portal database
      as `leaseweb-worker` with its source address `5.79.121.17/32` in an ACTIVE egress pool, and
      answers `POST /api/worker/claim` with `200 {"run":null}`. Its heartbeat (`Worker.lastSeenAt`)
      updates every few seconds.
      Still open on the host: the systemd unit is installed but not enabled and Chromium is not
      installed, both because `sudo` needs a password on this host; the userland setup bridges that
      for HTTP scans and the HTML report.
- [x] Real scan adapter in the worker: `worker/scan-adapter.mjs` (single agent via `runner.mjs`, or the
      ten-lane swarm via `swarm.mjs` with `HMW_SCAN_ENGINE=swarm`), `worker/report-pipeline.mjs`
      (gated report, fails closed), wired in `worker/worker.mjs`.
- [x] Threat intel (KEV/EPSS in report and run page, `/intel` feed), per-package clean fees.
- [x] Verified locally on the merged tree: TypeScript clean, `124` unit tests pass, `npm run build`
      succeeds, `node --check` on the worker, worker runs against the local portal and claims runs.
- [x] Local worker start script: `scripts/start-worker.ps1`.

## 2. Hard blockers for going live now

| # | Blocker | What is needed |
|---|---|---|
| 1 | **Server access** | The domain resolves to Cloudflare; the origin host is not in this repository and port 22 is not reachable on the public IPs. Need the origin IPv4 and SSH access (or the deploy method you use), plus the server's `deploy/.env.production` (only `deploy/.env.production.example` exists here). |
| 2 | **Production env values** | `DOMAIN`, `AUTH_URL`, `NEXT_PUBLIC_APP_URL`, `AUTH_SECRET`, `DATABASE_URL`, `WORKER_TOKEN_PEPPER`, `DELIVERY_CODE_PEPPER`, `REPORT_STORAGE_DIR`, `AUTHORIZATION_STORAGE_DIR`, `RESEND_API_KEY`, `EMAIL_FROM`, `RESEND_WEBHOOK_SECRET`, `ADMIN_EMAILS`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `CRON_SECRET`, `ABUSE_EMAIL`, `ABUSE_PHONE`. The Stripe pair is empty in the local `.env.local`; for a test launch they are the **test-mode** keys (`sk_test_…`, `whsec_…` from `stripe listen` or the test webhook endpoint). |
| 3 | **Worker host** | The real worker must run where the scan traffic leaves from. Today it runs on this laptop and reports the local override `203.0.113.10`. For production: a dedicated worker VM (Windows per `WINDOWS-VM.md`, or the Linux worker after `LINUX-WORKER.md`) with the repo checkout, DSH, Chrome, nuclei and the model key. |
| 4 | **Egress and measured source address** | The portal assigns an address from an ACTIVE egress pool and ends the run when the measured address does not match. Live scanning needs the real gateway (`EGRESS-PLAN.md`), the /28 or a static IP, rDNS/PTR, and a measured source. Without it, the s2 gate ends every run as inconclusive at no charge. The local demo uses the override, which is not acceptable for a paid run. |
| 5 | **Abuse desk** | The AUP answer, the monitored mailbox and phone, 24/7 reachability and the runbook (`ABUSE-RESPONSE.md`, `PROVIDER-AUP-LEASEWEB.md`). LeaseWeb can suspend the service on an unanswered notice; this is a launch requirement for scan traffic. |
| 6 | **Production data** | A database backup before migration, `prisma migrate deploy` on the server (the two new migrations `20261209130000_ai_token_costs` and `20261209170000_premium_agents` are in the repo), and the backup/restore procedure for the reports and authorizations volume. |
| 7 | **Legal content** | The legal documents are in the repo (`src/lib/legal/*`), but the texts must be checked for the real company details, and the order-and-acceptance flow needs the legal version the branch introduced. A paid order without that check is a legal risk. |
| 8 | **Stripe mode** | Decide: **test mode on production** for the end-to-end test (no real money, webhooks via `stripe listen` or a test endpoint), then **live mode** for real orders. Checkout needs both keys; invoices/credit notes need the webhook events listed in `deploy/README.md`. |

## 3. Order of work once the blockers are answered

1. **Portal deploy (preview scope first).** On the server checkout the merge commit, write
   `deploy/.env.production` with the values above (Stripe test keys first), `docker compose --env-file
   .env.production up -d --build`, run the migrate service, then check `/api/health`, `/legal/terms`
   and an admin sign-in with the second factor.
2. **Worker on its host.** Deploy the same commit to the worker host, install DSH + Chrome + nuclei,
   put the model key in `~/.dsh/.credentials.yaml`, register the worker on `/admin/workers` with its
   source address inside an ACTIVE pool, and start it with `scripts/start-worker.ps1` (or the Linux
   equivalent) with `HMW_SCAN_ADAPTER=swarm`, `HMW_SCAN_ENGINE=swarm` and the real pricing file for
   the production model (OrcaRouter needs its key; without it the scan runs on DeepSeek and the price
   is wrong).
3. **One controlled paid test.** A test-mode checkout with a known test card, the run against a
   domain we control, the request log visible on the run and the sealed report delivered. Then check
   the ledger settlement, the clean-fee rule and the report gates on `/admin/costs`.
4. **Flip Stripe to live**, switch the marketing claims on, and only then advertise paid scans.

## 4. What I can do without the missing information

- Anything on this machine: the production build is verified, the local stack and the real worker
  already run here; a local end-to-end test can be run with the dev payment button or with Stripe test
  keys.
- Prepare the server-side runbook, the `deploy/.env.production` template with the missing values as
  placeholders, and the worker registration/egress checklist.

## 5. The one-line summary

The code is ready to go live; the launch itself is blocked on **server access**, **production env and
Stripe keys**, a **worker host with a measured egress address**, and the **abuse desk**. Send those,
and the deploy is a checkout, a migration and a compose up, followed by the controlled test run.
