# Worker client

`worker.mjs` is the reference client for the hackmywebsite.ai worker API (`docs/WORKER-API.md`). With `request-log.mjs`, its logging HTTP helper, it is a standalone Node client: no database, no Next.js imports, no customer secrets.

**It runs the real scan by default** (`HMW_SCAN_ADAPTER=swarm`): it starts the repo's DSH engine for the claimed run, brokers stop orders and the budget, reports the real token cost, builds the report with the gated pipeline (evidence, claims, copy audit, kit) and uploads only the sealed ciphertext. `HMW_SCAN_ADAPTER=mock` keeps the old hard-coded scan that sends no traffic, for local demos and for a portal test without the DSH runtime. The real run needs a checkout of this repository (the engine, prompts and report kit live next to this folder), the DSH runtime and the model key.

## Real scan (the adapter)

| Variable | Meaning |
|---|---|
| `HMW_SCAN_ADAPTER` | `swarm` (default, real) or `mock` |
| `HMW_SCAN_ENGINE` | `swarm` (default: the swarm via `swarm.mjs`: six read-only lanes for a Quick scan, eight for a Pentest, plus the in-run Overseer; the roster follows the run's mode and the budget, see below) or `agent` (one DSH agent via `runner.mjs`, without lanes and without the Overseer: development only, and only when asked for by name; an unset or unknown value runs the swarm) |
| `HMW_REPORT_LANG` | report language when the run carries none (default `en`) |
| `DSH_HOME` | the DSH home with the profiles and `.credentials.yaml` (default `%USERPROFILE%\.dsh`) |
| `ORCAROUTER_API_KEY` | the OrcaRouter key; normally stored in `~/.dsh/.credentials.yaml`, not exported. It is what enables the Orca models below |
| `DSH_PRICING_FILE` | the **fallback** pricing file, used only when no OrcaRouter key is configured (for a DeepSeek run: `pricing.deepseek.json`). The worker switches the cost meter per run for Orca runs |
| `HMW_SCAN_MODEL` / `HMW_SCAN_PROVIDER` | the **fallback** model/provider reported when no OrcaRouter key is configured (default `deepseek-flash` / `deepseek`); ignored for Orca runs |
| `AI_USD_EUR_RATE` | EUR per USD, for the cap → budget conversion (default 0.92) |
| `HMW_SCAN_MAX_MS` | safety ceiling for one scan (default 6 hours) |
| `HMW_RIVAL_TEAM` | `off` (default, no rival) · `auto` (adaptive: rival lanes start on a 12% probe, promoted or dropped) · `1` (always). The production worker sets `auto` |

## Mode and roster: Quick scan or Pentest

The claim carries the run's `mode` (`RECON` or `PENTEST`). The adapter normalises it to
`recon` / `pentest` and the worker's swarm wrapper forwards it to `startSwarm()` through
`worker/engine-start.mjs` (`swarmEngineArgs`). The swarm picks its roster from it
(`swarm.mjs selectRoster`):

| Run mode | Roster (plus the Overseer) | Brief |
|---|---|---|
| `recon` (Quick scan) | six lanes: mapper, frontend, api, cloud, authz, injector | "RECON. Read-only by design" and GET/HEAD/OPTIONS only |
| `pentest` (Pentest, Deep) | eight lanes: the six above plus session and logic | "ACTIVE PENTEST, read-only on state" (ten lanes with `exploiter`/`chain` on aggressive runs from $18) |

The ladder is budget-aware: below $8 every mode gets the three core lanes (mapper, authz,
injector). With the rival team on (`HMW_RIVAL_TEAM=auto` on the production worker; the code default is off) two rival lanes
(`rival-api`, `rival-flow`) join every roster on top: in `auto` mode they start on a 12% probe share and are promoted to the full rival share or dropped, in `1` mode they are in from the start; `off` (unset) leaves them out.

Never pass the literal `"swarm"` as the mode: `selectRoster` treats anything that is not `recon` as
the Pentest roster. Until 2026-12-14 the worker did exactly that, so every live Quick scan ran the
eight-lane Pentest assignment instead of the six read-only recon lanes the package promises;
`engine-start.mjs` now forwards the run's mode, and `engine-start.test.mjs` holds the recon/pentest
mapping against `selectRoster` itself.

## The model of a run: Flash or Ultra

The portal puts the customer's choice in the claim (`run.premium`, `run.requestedModel`), and the
worker runs each claimed run on that model. The portal gives a worker one active run at a time, so
the adapter switches the model per run inside the one worker process:

| Claim | DSH model | Patch layer | Pricing file |
|---|---|---|---|
| normal run, OrcaRouter key present | `orca/orcacyber-flash-1.0` (Orca Flash) | `worker/model-orca-flash.patch.yml` | `pricing.orca-flash.json` |
| Elite run: `run.premium === true` or `run.requestedModel` contains `ultra` | `orca/orcacyber-ultra-1.0` (Orca Ultra) | `worker/model-orca-ultra.patch.yml` | `pricing.orca-ultra.json` |
| no OrcaRouter key configured (fallback) | `HMW_SCAN_MODEL` (default `deepseek-flash`) | none | `DSH_PRICING_FILE` |

How the switch is applied, before every `startScan`:

- **DSH model:** the adapter sets `process.env.DSH_EXTRA_PATCHES` to the absolute path of the
  chosen overlay (empty string for the fallback, so a previous Elite run cannot leak its overlay
  into the next one). `dsh-runtime.mjs` reads that variable at launch time and appends
  `--patch <path>` per entry, on Windows and Linux. The two overlays define the OrcaRouter
  provider (`apiKeyEnv: ORCAROUTER_API_KEY`, `https://api.orcarouter.ai/v1`) and
  `agent-default-model`: Flash with `reasoningEffort: high`, Ultra without it (Ultra does not
  support `reasoningEffort` and DSH would refuse the run). The host no longer needs an Orca
  profile installed for this: the overlay is layered over the host's headless profile.
- **Cost meter:** the adapter calls `runner.setPricingFile(<repo>/pricing.orca-*.json)` so the
  metered cost belongs to the model of this run, and `runner.setPricingFile()` (no argument) on
  the fallback to restore `DSH_PRICING_FILE`.
- **Report:** the chosen model and provider are in the result and in every progress report, which
  is what the portal shows and costs the run with. Proof that a worker is on Orca is its key in
  `~/.dsh/.credentials.yaml`; `HMW_SCAN_MODEL` / `HMW_SCAN_PROVIDER` are only the fallback.

The adapter (`scan-adapter.mjs`) converts the run's EUR internal cap into the engine's USD budget
(`cap / 100 / AI_USD_EUR_RATE`), streams the engine's bus into progress and notes, stops the whole
process tree on a stop order or when the portal says the budget is spent, and reports
`coverage.complete` only when the engine's own goal check passed. The report (`report-pipeline.mjs`)
runs, in order: `evidence_build`, `verify_claims`, `report_ai`, `verify_claims --copy --lang`,
`advisor`, `report_kit_build`, `report-kit/bundle.mjs`. It **fails closed**: a blocked gate completes
the run as `INCONCLUSIVE` for staff review and no report leaves the worker; `--force` is never passed.

After those seven the typesetter runs (`report-kit/pdf.mjs --embed`): it sets the report as a PDF
document on A4 and puts that inside the report file, as a data block at the very end. It is the one
step that may fail. A report it cannot set (one in Chinese, for which its fonts have no characters), a
timeout or an error is logged and the report goes out as step seven left it. The pipeline takes the
result only when the file is the gated report plus that one block, character for character, so the
typesetter can never change a word of a report. It uses no model and no network.

`probe.mjs` in the repository root appends one request-log row per probe when `HMW_REQUEST_LOG` is set;
the adapter points it at the run's own log. Commands the agents run that do not go through `probe.mjs`
(Chrome, nuclei) are not in that log yet.

Requirements for a real run: DSH installed, a model key in `~/.dsh/.credentials.yaml` (the
OrcaRouter key for the production models, or the DeepSeek key for the fallback), an authorized
target, and the egress tunnel or the local `HMW_EGRESS_IP` override. A premium (Elite) run is
logged and runs on Orca Ultra; a normal run on a host with the OrcaRouter key runs on Orca Flash;
with neither key-configuration the run falls back to `HMW_SCAN_MODEL` (DeepSeek) with a warning in
the worker log. The customer's choice is per run, not a host setting.

## What it does

1. Polls `POST /api/worker/claim` and tells the portal which User-Agent its scanner sends (`scannerUserAgent`) and which release it runs (`version`).
2. For the run it is given: sends a heartbeat every 15 seconds. Before each one it asks the portal which address it sees this worker's requests come from (`GET /api/worker/egress`, through the normal route, the egress tunnel) and reports that as `egressIp`. The portal also measures the heartbeat itself (scenario S2).
3. Sends no scan traffic before a heartbeat answer says the portal measured the run's assigned address (`sourceIpMeasured`). When the first heartbeat was not measured it sends a second one at once; the portal then ends the run ("egress address not measured"). Another address ends the run at once ("egress address mismatch").
4. Sends notes for the customer's Swarm thinking panel (`events`), numbered from `nextEventSeq` of the claim.
5. Reports where the run stands (`progress`): internal cost, the current findings, coverage and phase. The portal turns that into the spend meter, the live findings and the briefings.
6. Logs every request of the scan: the scan adapter sends all its requests through `http.fetch` (`request-log.mjs`), which sends the scanner's User-Agent and writes one JSONL row per request to the run directory.
7. Obeys a stop order. Every answer of the portal can carry one. The scan is aborted at once and the stop is confirmed with `complete`.
8. Builds the report in memory, encrypts it with the customer's report key from the claim and uploads only the envelope and the ciphertext. If the customer replaced the key meanwhile (`409 stale_key`), it seals to the new key and uploads once more.
9. Uploads the request log (`POST /api/worker/runs/:id/request-log`) before every completion it makes: with the report, and also before it confirms a stop order or a failure, because the log is evidence for the abuse desk, not a report.
10. Completes the run with its internal cost, the final findings and the coverage.
11. Deletes its temporary run directory, the request log with it.

## Following a release

A worker loads its code once, when it starts: `worker/*.mjs` and the scan engine (`runner.mjs`, `swarm.mjs`; the log says `scan engine loaded`). So a running worker holds one whole release in memory, whatever is released after it. A release moves the checkout to another commit and restarts nothing, so the worker looks for itself (`release.mjs`):

- Between two runs, never during one, it reads which commit the checkout stands on. It reads the files git keeps and does not start the git program: a pool worker runs as another user than the owner of the checkout, and git refuses to work in such a folder.
- When that is another commit than the one it started from, and it has stood still for five minutes (`HMW_RELEASE_SETTLE_MS`), the worker starts the file on disk as `node worker/worker.mjs --load-check`. The wait lets the release finish on the host: the portal is rebuilt in those minutes, so a worker does not run ahead of the portal it talks to, and a row of releases gives one restart. That prepares the environment as for a run, loads the worker's modules and the scan engine, and leaves. It is started with a portal that does not exist and without the token, so it cannot claim a run.
- When that check passes, the worker logs `new release on disk, stopping so the service starts it` and stops. Its service starts it again on the new code.
- A release that does not load is refused with one log line (`new release does not load, staying on the running code`, with the reason) and looked at again after ten minutes. A broken commit on main therefore does not take the pool down: the workers keep running what they have in memory. The steps a run starts as programs of their own (the report writer, the PDF typesetter, `probe.mjs`) are always read from disk.
- A busy worker keeps looking during its run, with every heartbeat, and stops right after that run, before it claims the next one.

It is on under systemd, where the units say `Restart=always`, and off for a worker somebody started by hand. `HMW_SELF_RESTART=1` or `0` decides otherwise. Under another service manager, set `HMW_SELF_RESTART=1` and let the service start the program again when it exits.

The worker tells the portal what it runs with every claim and heartbeat: `version` is the client version and the commit it started from (`worker-service-0.5+1cf0d52`). `/admin/workers` shows it per worker, so a worker that fell behind a release is visible there.

By hand, when a worker must take new code at once: ask its main process to stop (`SIGTERM`). It finishes a running scan first and its service starts it again. For the whole pool on the Linux host: `sudo systemctl kill --kill-whom=main -s TERM 'hmw-worker*'`. `systemctl restart` gives a running scan 30 seconds and then kills it.

## The request log

`request-log.mjs` exports `createRequestLog({ runId, userAgent, file, fetchImpl })`. The worker makes one per run and hands it to the scan adapter as `http`. `http.fetch(url, init)` is used like `fetch`; every call adds one row to the log:

```json
{"ts":"2026-12-03T10:15:01.204Z","method":"GET","scheme":"https","host":"example.com","path":"/login","status":200,"bytes":5120,"ms":84,"ua":"hackmywebsite.ai-scanner/0.3 (+https://hackmywebsite.ai/abuse)","runId":"..."}
```

- `ua` is always the scanner's own User-Agent: the helper sets it, whatever the adapter put in the headers.
- No bodies, no cookies, no authorization headers, and no query string in `path`: the row has no field for them.
- `status` is 0 when no answer came (refused, reset, timed out, aborted); the row is written anyway and the error is thrown on.
- The helper follows no redirect: every hop is a request of its own. Follow `location` through the helper.
- The body of the answer is read in full before it is handed back, to count its bytes. Read it from the returned `Response` as usual.

The portal keeps the summary of the log on the run and the full log for staff and the abuse desk for 90 days. The real scanner (S1) must send every request to the target through this helper; requests that bypass it are not in the log.

It never connects to the database and never holds a customer session, a report private key or a payment secret. It does not write a readable report to disk.

## What it never does

- Name a price. The worker reports `internalCostCents`. The portal derives what the customer pays and answers it as `chargedCents`.
- Decide that a result is clean. It reports its final findings and `coverage.complete`. The portal applies the rule.
- Keep working on a run the portal took away. `401`, `403`, `404` and `409` on a run mean "this run is no longer mine": all traffic for it stops and nothing more is reported about it (except `409 request_log_exists`, which only says that the log of this attempt is already there).
- Send traffic from another address than the one in the claim (`egress.ip`). There is no fallback, and it sends no scan traffic before the portal measured that address.
- Copy its source address from configuration. It reports what the portal sees.

## Environment

```env
HMW_WEB_URL=https://app.hackmywebsite.ai
HMW_WORKER_TOKEN=replace-with-worker-token
HMW_RUNS_DIR=C:\hmw\runs
# Local test only, against a portal on localhost:
# HMW_EGRESS_IP=203.0.113.10
HMW_SCANNER_USER_AGENT=hackmywebsite.ai-scanner/0.3 (+https://hackmywebsite.ai/abuse)
HMW_POLL_MS=5000
HMW_HEARTBEAT_MS=15000
HMW_REQUEST_TIMEOUT_MS=60000
HMW_UPLOAD_TIMEOUT_MS=300000
HMW_MOCK_SCAN_MS=15000
# Stop between two runs for a new release (default: only under systemd):
# HMW_SELF_RESTART=1
# HMW_RELEASE_SETTLE_MS=300000
```

- `HMW_WORKER_TOKEN`: staff register the worker on `/admin/workers` of the portal and get the token there, once. Only its hash is stored. A new token from that page replaces the old one at once.
- The source address is not configured on the worker. Staff register it with the worker on `/admin/workers`: the address the egress gateway gives this worker, inside an active egress pool, used by no other worker. A worker without one is given no runs (`egress_not_configured`). The worker observes its address through the portal and the portal measures it on every heartbeat; another address, or none on two heartbeats in a row, ends the run as inconclusive at no charge.
- `HMW_EGRESS_IP`: only for a local test, where no egress tunnel stands in front of the portal. When `HMW_WEB_URL` is on `localhost` the worker says this address in `x-forwarded-for`, as the tunnel and the portal's proxy would; set it to the source IP the worker is registered with. It is never sent to any other portal and never reported as the observed address.
- `HMW_SCANNER_USER_AGENT`: the User-Agent every request of the scan carries, at most 300 characters. The portal keeps it with the run (`Run.scannerUserAgent`) and staff quote it in the reply to an abuse notice, so the scan adapter must send exactly this value.
- `HMW_SELF_RESTART`: `1` lets the worker stop between two runs when the checkout stands on a newer commit that loads, `0` forbids it. Left out, the worker does it only as a systemd service. `HMW_RELEASE_SETTLE_MS` is how long the new commit must have stood still first. See "Following a release".

Twenty requests without a valid token from one address in ten minutes lock that address out of the worker API for the rest of the ten minutes (`429 too_many_attempts`). After fixing a wrong token, wait for that.

## Known-vulnerability feeds

The agent has two ways to find a publicly known vulnerability:

- **nuclei** proves it, for the vulnerabilities that have a template: the official set in
  `HMW_NUCLEI_TEMPLATES` plus our own in `nuclei-templates-custom/` (rules for adding one are
  in that folder's README).
- **`stack-intel.mjs`** covers the rest. It reads which software and versions the target runs
  and looks them up: JavaScript libraries in the retire.js repository, server software and
  the WordPress core in the NVD, WordPress plugins and themes in Wordfence Intelligence. Its
  leads are ranked with CISA KEV and EPSS and are always SUSPECTED: a version number is not
  a proof. Its requests to the target go through `probe.mjs`, so they are in the request log.

`scripts/update-scan-feeds.sh` refreshes the nuclei templates and the feed files in
`HMW_FEEDS_DIR`. Run it daily from the worker user's crontab:

```
10 4 * * * cd /opt/hackmywebsite && bash scripts/update-scan-feeds.sh >> /var/lib/hmw/feeds/update.log 2>&1
```

Without `WORDFENCE_API_KEY` the Wordfence feed is skipped and a scan says so in the notes of
`stack-intel.mjs`. The Wordfence parser follows the documented record format (`software[]`
with `slug`, `type` and `affected_versions`); it has not been run against a live feed yet,
because that needs the key. KEV and EPSS need no job: `intel.mjs` fetches them on demand.

Self-test, offline: `node --test stack-intel-selftest.mjs`.

## Local test

Never point the worker at production to try something out: it claims real runs.

1. Start the portal with the in-process demo worker off (`DEMO_MODE=0`), or the demo worker takes the run first.
2. Register a worker on `/admin/workers` with a source IP inside an active egress pool and copy its token.
3. Queue a run in the portal. That needs a balance, a verified domain and a report passphrase.
4. Start the worker, pointed at your local portal (the repository README starts it on port 3123, which is also the default of `HMW_WEB_URL`):

```powershell
$env:HMW_WEB_URL='http://localhost:3123'
$env:HMW_WORKER_TOKEN='the token from step 2'
$env:HMW_EGRESS_IP='the source IP from step 2'
node worker/worker.mjs
```

`HMW_EGRESS_IP` stands in for the egress tunnel here (see Environment). Without it the portal sees the loopback address and ends the run with "egress address mismatch".

5. Watch the run page: notes, spend, findings and briefings appear without a reload, and "Measured source: ... (matches the address assigned to this run)." When the run completes, open the sealed report from the run page.

`apps/web/scripts/worker-smoke.mjs` walks one queued run through the API by hand (it needs `WORKER_SMOKE_URL`). The automated version of both is `apps/web/tests/api/runs-*.test.mjs`, where the test plays the worker.

## Windows service

Install with NSSM:

```powershell
nssm install HMWWorker "C:\Program Files\nodejs\node.exe" "C:\hmw\worker\worker.mjs"
nssm set HMWWorker AppDirectory C:\hmw\worker
nssm set HMWWorker AppEnvironmentExtra HMW_WEB_URL=https://app.hackmywebsite.ai HMW_WORKER_TOKEN=... HMW_RUNS_DIR=C:\hmw\runs
nssm set HMWWorker AppStdout C:\hmw\logs\worker.out.log
nssm set HMWWorker AppStderr C:\hmw\logs\worker.err.log
nssm set HMWWorker Start SERVICE_AUTO_START
nssm start HMWWorker
```

Add `HMW_SELF_RESTART=1` to `AppEnvironmentExtra` to let the worker follow a release: NSSM starts the program again when it exits.

## What the portal does when the worker fails

- No heartbeat, note or progress report for 10 minutes: the run goes back to the queue and another worker takes it. The interrupted attempt is not charged. After three attempts the run fails at no charge.
- Alive but no note and no progress for an hour: the run is told to stop and is tried again.
- Past the time limit of its budget band: the run is told to stop. A report that is uploaded in time still counts as a partial result.
- Switched off on `/admin/workers`: every request answers `403 worker_disabled` and its run goes back to the queue at once.

## Not done yet

- The real scan adapter (the swarm runtime) behind `runScan()`, sending all its target traffic through `http.fetch` so the request log is complete.
- The live bridge from the swarm's own events to `events` and `progress`.
- Egress binding through WireGuard. The portal measures the address the worker's calls come from; the gateway must send those calls from the run's assigned address, not from a separate control address.
- Evidence packaging for the sealed report (the mock report lists titles only).
- Signed service binaries and auto-update.

## Related docs

- `docs/WORKER-API.md`
- `docs/LINUX-WORKER.md`
- `docs/WINDOWS-VM.md`
- `docs/EGRESS-PLAN.md`
