# Full go-live: what is ready, what is missing, and the order

Status: **2026-12-14: LIVE.** Stripe runs on live keys (`rk_live_...`) with a configured webhook
secret, the portal answers 200 on all public pages, the worker runs as the systemd service
`hmw-worker`, and scan traffic leaves from the scan address `95.211.87.72` (uid policy route,
`scripts/worker-egress-route.sh`). Four real runs were processed: three encrypted report bundles were
delivered, including one Elite run on Orca **Ultra**; every run measured the scan address as its
source. mitmproxy now logs every agent request. What remains is the business side: a standing abuse
rota and marketing. The preview runbook is [`deepseek/GO-LIVE-SERVER.md`](deepseek/GO-LIVE-SERVER.md)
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
| 2 | Worker programs and host | **Done (userland).** Node `24.24.0`, DSH `0.2.2-rc.1` (headless profile on the DeepSeek default), nuclei `v3.11.1` with 14,727 templates, worker in tmux with a restart loop. Chromium and the systemd unit need `sudo` (which asks a password on this host). |
| 3 | Worker registration and egress | **Done on the host (2026-12-10 12:30 UTC).** The worker is registered with the **scan address** `95.211.87.72/32` (never the website address `5.79.121.17`); claim answers `200 {"run":null}`. Scan traffic must leave from that address: both IPs are on `eno1`, the scan gateway is `95.211.87.126`, and `scripts/worker-egress-route.sh apply` (root) policy-routes the worker user out via the scan address; verify with the script before a run. Verified: uid rule + table 100 send the worker user out via `95.211.87.126` with source `95.211.87.72` (observed egress `95.211.87.72`), `hmw-egress-route` is enabled, the worker restarted on `ced4650` and claims `200`. The PTR of `95.211.87.72` is `scan01.hackmywebsite.ai` (checked 2026-12-10). Still open: the abuse-desk readiness (`EGRESS-PLAN.md`). The portal measures the source address on every heartbeat and ends a run inconclusive on a mismatch, so a wrong route cannot send scan traffic from the website address. |
| 4 | Stripe | **Test mode is set on the server** (`sk_test_...`). Live keys are the later step. |
| 5 | Portal build | **Open.** The running containers are the previous build (`699873c`): the legal pages, `/intel` and the per-package clean fee are not live yet. `docker compose build` on the server publishes them; the database migrations are already at `20261209170000_premium_agents`. |
| 6 | Abuse desk | **Open.** Monitored mailbox and phone, 24/7 reachability and sign-off (`ABUSE-RESPONSE.md`, `PROVIDER-AUP-LEASEWEB.md`). Required before scan traffic is advertised. |
| 7 | Legal content | **Open.** The texts are in the repo; check the company details before a paid order. |
| 8 | First controlled run | **Next.** Queue one test (Stripe test card) against a domain we control, then watch `~/hmw-worker.log` on the server and the run page. |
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