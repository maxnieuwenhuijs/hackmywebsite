# Worker client

`worker.mjs` is the reference client for the hackmywebsite.ai worker API (`docs/WORKER-API.md`). It is one standalone Node file: no database, no Next.js imports, no customer secrets.

It runs a mock scan. It proves the whole life of a run against a portal without the swarm runtime and without sending any traffic. The real scan adapter is plugged in at `runScan()`.

## What it does

1. Polls `POST /api/worker/claim` and tells the portal which User-Agent its scanner sends (`scannerUserAgent`).
2. For the run it is given: sends a heartbeat every 15 seconds, with the egress address it observes when `HMW_EGRESS_IP` is set.
3. Sends notes for the customer's Swarm thinking panel (`events`), numbered from `nextEventSeq` of the claim.
4. Reports where the run stands (`progress`): internal cost, the current findings, coverage and phase. The portal turns that into the spend meter, the live findings and the briefings.
5. Obeys a stop order. Every answer of the portal can carry one. The scan is aborted at once and the stop is confirmed with `complete`.
6. Builds the report in memory, encrypts it with the customer's report key from the claim and uploads only the envelope and the ciphertext. If the customer replaced the key meanwhile (`409 stale_key`), it seals to the new key and uploads once more.
7. Completes the run with its internal cost, the final findings and the coverage.
8. Deletes its temporary run directory.

It never connects to the database and never holds a customer session, a report private key or a payment secret. It does not write a readable report to disk.

## What it never does

- Name a price. The worker reports `internalCostCents`. The portal derives what the customer pays and answers it as `chargedCents`.
- Decide that a result is clean. It reports its final findings and `coverage.complete`. The portal applies the rule.
- Keep working on a run the portal took away. `401`, `403`, `404` and `409` on a run mean "this run is no longer mine": all traffic for it stops and nothing more is reported about it.
- Send traffic from another address than the one in the claim (`egress.ip`). There is no fallback.

## Environment

```env
HMW_WEB_URL=https://app.hackmywebsite.ai
HMW_WORKER_TOKEN=replace-with-worker-token
HMW_RUNS_DIR=C:\hmw\runs
HMW_EGRESS_IP=203.0.113.10
HMW_SCANNER_USER_AGENT=hackmywebsite.ai-scanner/0.3 (+https://hackmywebsite.ai/abuse)
HMW_POLL_MS=5000
HMW_HEARTBEAT_MS=15000
HMW_REQUEST_TIMEOUT_MS=60000
HMW_UPLOAD_TIMEOUT_MS=300000
HMW_MOCK_SCAN_MS=15000
```

- `HMW_WORKER_TOKEN`: staff register the worker on `/admin/workers` of the portal and get the token there, once. Only its hash is stored. A new token from that page replaces the old one at once.
- `HMW_EGRESS_IP`: the address the egress gateway gives this worker. It must be the source IP the worker is registered with, inside an active egress pool, and no other worker may use it. A worker without one is given no runs (`egress_not_configured`). When the address the worker reports differs from the assigned one, the portal ends the run.
- `HMW_SCANNER_USER_AGENT`: the User-Agent every request of the scan carries, at most 300 characters. The portal keeps it with the run (`Run.scannerUserAgent`) and staff quote it in the reply to an abuse notice, so the scan adapter must send exactly this value.

Twenty requests without a valid token from one address in ten minutes lock that address out of the worker API for the rest of the ten minutes (`429 too_many_attempts`). After fixing a wrong token, wait for that.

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

5. Watch the run page: notes, spend, findings and briefings appear without a reload. When the run completes, open the sealed report from the run page.

`apps/web/scripts/worker-smoke.mjs` walks one queued run through the API by hand (it needs `WORKER_SMOKE_URL`). The automated version of both is `apps/web/tests/api/runs-*.test.mjs`, where the test plays the worker.

## Windows service

Install with NSSM:

```powershell
nssm install HMWWorker "C:\Program Files\nodejs\node.exe" "C:\hmw\worker\worker.mjs"
nssm set HMWWorker AppDirectory C:\hmw\worker
nssm set HMWWorker AppEnvironmentExtra HMW_WEB_URL=https://app.hackmywebsite.ai HMW_WORKER_TOKEN=... HMW_EGRESS_IP=... HMW_RUNS_DIR=C:\hmw\runs
nssm set HMWWorker AppStdout C:\hmw\logs\worker.out.log
nssm set HMWWorker AppStderr C:\hmw\logs\worker.err.log
nssm set HMWWorker Start SERVICE_AUTO_START
nssm start HMWWorker
```

## What the portal does when the worker fails

- No heartbeat, note or progress report for 10 minutes: the run goes back to the queue and another worker takes it. The interrupted attempt is not charged. After three attempts the run fails at no charge.
- Alive but no note and no progress for an hour: the run is told to stop and is tried again.
- Past the time limit of its budget band: the run is told to stop. A report that is uploaded in time still counts as a partial result.
- Switched off on `/admin/workers`: every request answers `403 worker_disabled` and its run goes back to the queue at once.

## Not done yet

- The real scan adapter (the swarm runtime) behind `runScan()`.
- The live bridge from the swarm's own events to `events` and `progress`.
- Egress binding through WireGuard, and reporting the observed address from the gateway instead of from `HMW_EGRESS_IP`.
- Evidence packaging for the sealed report (the mock report lists titles only).
- Signed service binaries and auto-update.

## Related docs

- `docs/WORKER-API.md`
- `docs/LINUX-WORKER.md`
- `docs/WINDOWS-VM.md`
- `docs/EGRESS-PLAN.md`
