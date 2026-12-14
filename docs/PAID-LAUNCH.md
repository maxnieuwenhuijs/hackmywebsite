# Full go-live: what is ready, what is missing, and the order

Status: **2026-12-14: LIVE.** Stripe runs on live keys (`rk_live_...`) with a configured webhook
secret, the portal answers 200 on all public pages, the worker pool runs as the systemd services
`hmw-worker` (instance 1) and `hmw-worker@2`..`@8`: one scan each from `95.211.87.72`..`.79`, with PTR
`scan01.hackmywebsite.ai`..`scan08.hackmywebsite.ai`, every scan leaving from its own address (per-user
policy routing, `scripts/worker-egress-pool.sh`). Six real runs were processed: five encrypted report
bundles delivered, including one Elite run on Orca **Ultra** on 13 December and two Quick scans (Flash,
77 and 63 findings, both COMPLETE) on 14 December; every run measured its assigned scan address as its
source. mitmproxy logs every agent request. The referral programme and the higher clean fees were
deployed on 2026-12-14. What remains is the business side: a standing abuse rota, the lawyer's review
of the referral terms and marketing. The preview runbook is [`deepseek/GO-LIVE-SERVER.md`](deepseek/GO-LIVE-SERVER.md)
and the app contract is [`../deploy/README.md`](../deploy/README.md); where they say "preview, no
payments, no worker", this file is the paid-launch variant.


## Known defect, fixed 2026-12-14: Quick scans ran the Pentest roster

The worker's swarm wrapper passed `mode: "swarm"` to `startSwarm()` instead of the run's mode, and
`selectRoster()` treats anything that is not `recon` as the eight-lane Pentest roster with its
"ACTIVE PENTEST" brief. Every live Quick scan therefore ran the Pentest assignment (eight lanes and
possibly rival lanes) instead of the promised six read-only lanes (GET, HEAD and OPTIONS only); the
reports of the four test runs on reislastminute.nl came from that roster. All four runs belong to the
owner's own account (`info@hackmywebsite.ai`), so no third-party customer was affected. Fixed in
`worker/engine-start.mjs` (+ `engine-start.test.mjs`): the run's `mode` is forwarded, the old `"swarm"`
value can only fall back to the read-only recon roster. A worker restart picks it up. The Quick
scans also came with the pentest roster's larger budget split; the pricing and clean-fee rules are
unchanged and the caps still cover a recon run.

## 1. Ready in the repository

- [x] Portal code, legal pages and the order-to-legal tie-up: branch `claude/homepage-landing-portal-01d8b2`
      merged into `main` (merge commit `345f11c`), together with the two commits of 2026-12-10
      (`5661de2` clean fee, `843009c` real worker adapter). The guides/language-address line from
      origin was merged on top and pushed (`1abbe22`).
- [x] **The worker host is set up and running (2026-12-10, 11:45 UTC).** On the LeaseWeb server
      (`s146123`, Ubuntu 24.04, user `hmw`) the checkout is at `1abbe22` and Node `24.24.0`, the DSH
      CLI (`0.2.2-rc.1`, headless profile on the DeepSeek default), nuclei `v3.11.1` with 14,727
      templates are installed, plus Chromium and the mitmproxy request-log proxy. The worker runs as
      the systemd service `hmw-worker` (enabled, `/etc/hmw/worker.env`, HOME `/var/lib/hmw`) and is
      registered in the portal database as `leaseweb-worker` with source address
      **`95.211.87.72/32`** in an ACTIVE egress pool; `POST /api/worker/claim` answers
      `200 {"run":null}` and the heartbeat updates every few seconds. The host policy-routes the
      worker user's traffic via the scan gateway so targets see `95.211.87.72`, never the website
      address.
- [x] Real scan adapter in the worker: `worker/scan-adapter.mjs` (single agent via `runner.mjs`, or the
      ten-lane swarm via `swarm.mjs` with `HMW_SCAN_ENGINE=swarm`), `worker/report-pipeline.mjs`
      (gated report, fails closed), wired in `worker/worker.mjs`.
- [x] Threat intel (KEV/EPSS in report and run page, `/intel` feed), per-package clean fees.
- [x] Verified locally on the merged tree: TypeScript clean, `124` unit tests pass, `npm run build`
      succeeds, `node --check` on the worker, worker runs against the local portal and claims runs.
- [x] Local worker start script: `scripts/start-worker.ps1`.

## 2. What is still missing (2026-12-10)

| # | Blocker | Status |
|---|---|---|
| 1 | Server access | **Done.** SSH as `hmw@5.79.121.17`; the public name stays behind Cloudflare. |
| 2 | Worker programs and host | **Done.** Node `24.24.0`, DSH `0.2.2-rc.5`, nuclei `v3.11.1`, Google Chrome 159, mitmproxy 12.3.1; systemd `hmw-worker` for the main worker and `hmw-worker@2..8` for the pool, each with its own Linux user (`hmw2`..`hmw8`), DSH home, run directory and policy route. |
| 3 | Worker registration and egress | **Done (2026-12-14).** The pool is registered with the scan addresses `95.211.87.72/32`..`.79/32` (never the website address `5.79.121.17`), each with an ACTIVE `EgressPool` row and PTR `scan01`..`scan08.hackmywebsite.ai` (checked 2026-12-14); gateway `95.211.87.126`. All eight addresses are on `eno1`; each worker user has its own routing table (uid rules 100 and 302..308). `scripts/worker-egress-pool.sh verify` shows what each user leaves from. The portal measures the source address on every heartbeat and ends a run inconclusive on a mismatch; six real runs have measured their assigned address. Still open: the abuse-desk readiness (`EGRESS-PLAN.md`). |
| 4 | Stripe | **Live.** Stripe runs on live keys (`rk_live_...`) with a configured webhook secret; payments and top-ups are recorded in `Payment`, `Wallet` and `LedgerEntry`. |
| 5 | Portal build | **Live.** The containers are rebuilt on the latest build; migrations up to `20261214150000_referral_program` are applied (referral programme, worker host metrics, visitor origin). |
| 6 | Abuse desk | **Configured; rota open.** `ABUSE_EMAIL` and `ABUSE_PHONE` are set and `/abuse` answers 200; the 24/7 rota sign-off (`ABUSE-RESPONSE.md`, `PROVIDER-AUP-LEASEWEB.md`) is still to be arranged. |
| 7 | Legal content | **Live, check open.** `/legal/terms`, `/legal/privacy`, `/legal/cookies` and `/legal/referral-terms` return 200; the company details still need a final check before a paid order. |
| 8 | First controlled run | **Done (2026-12-10..14).** Six real runs; five reports delivered in the portal. On 14 December two Quick scans (Flash, recon roster) on www.ikmaakwebbys.nl and www.poortgenoten.nl delivered 565 kB (77 findings) and 501 kB (63 findings) reports, both COMPLETE. |
## 3. Order of work

1. **Portal deploy.** On the server checkout 1abbe22 (done), docker compose --env-file
   .env.production up -d --build, run the migrate service if needed (already at
   20261209170000_premium_agents), then check /api/health, /legal/terms, /intel and an admin
   sign-in with the second factor. This publishes the legal pages, the intel feed and the clean fee.
2. **Worker on its host.** Done in userland (see section 1): same commit, DSH + nuclei + templates,
   DeepSeek headless profile, registered as leaseweb-worker, running in tmux with a restart loop.
   Remaining once sudo is available: enable deploy/hmw-worker.service and install Chromium (or
   Google Chrome) for the browser tooling. With an OrcaRouter key, copy
   docs/deepseek/headless-orca.cordis.patch.yml into ~/.dsh/profiles/headless/ and switch
   DSH_PRICING_FILE/HMW_SCAN_MODEL in ~/hmw-worker.env to the Orca pair.
3. **One controlled paid test.** A test-mode checkout with a known test card, the run against a
   domain we control, the request log on the run and the sealed report delivered. Then check the
   ledger settlement, the clean-fee rule and the report gates on /admin/costs.
4. **Flip Stripe to live**, switch the marketing claims on, and only then advertise paid scans.

## 4. What still needs the owner or sudo

- sudo (password) on the worker host: enable the systemd unit, install Chromium/Chrome, and the
  Playwright browser dependencies.
- Abuse desk: the monitored mailbox and phone, 24/7 reachability and the sign-off.
- An OrcaRouter key if the production scan model is wanted instead of DeepSeek (the worker currently
  runs the DeepSeek default, so cost and quality are not the production numbers).
- The legal texts checked for the real company details before a paid order.
- The live Stripe keys, later.

## 5. The one-line summary

The worker runs on the server and is registered with the portal; the portal still needs the new build,
the abuse desk and the owner's checks. The next step is one controlled test run (Stripe test card, a
domain we control) while watching ~/hmw-worker.log on the server.