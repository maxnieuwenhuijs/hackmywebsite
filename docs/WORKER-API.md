# Worker API

Status: contract of 2026-12-02. Implemented in `apps/web/src/lib/worker-service.ts` and covered by `apps/web/tests/api/runs-*.test.mjs`, in which the test plays the worker over HTTP. The reference client is `worker/worker.mjs`. The real scanner adapter is still pending.

The portal and the scanner are separate. The worker never connects to the database. It claims a run, reports where the run stands, uploads only an encrypted bundle and completes the run, all over HTTPS, outbound from the worker.

## Authentication

Every worker route requires:

```http
Authorization: Bearer <WORKER_TOKEN>
```

Only a hash of the token is stored (`Worker.tokenHash`, unique), peppered with `WORKER_TOKEN_PEPPER`. Staff register a worker, give it a new token and switch it off on `/admin/workers`. A token is shown once. Every worker is registered with a source IP of its own inside an active egress pool: two workers never share an address, so an abuse notice about an address at a moment always points at one worker and the run it held.

| Answer | Meaning |
|---|---|
| `401 unauthorized` | Missing or wrong token. |
| `403 worker_disabled` | The worker is switched off. Stop all work. |
| `429 too_many_attempts` | Twenty requests without a valid token from one address in ten minutes. That address is refused on every worker route, also with the right token, until the ten minutes are over (`Retry-After` says how long). After fixing a wrong token, wait for that. |
| `503 not_configured` | `WORKER_TOKEN_PEPPER` is not set on the portal. Nobody gets in. |

Browser sessions are not accepted on worker routes. Every refusal has the shape `{ "error": "<code>", "message": "<words>" }`, sometimes with extra fields.

Every route has a body limit (64 kB for a heartbeat, 1 MB for progress, 2 MB for complete, 3 MB for events, 36 MB for an upload). A larger body answers `413 body_too_large`, whether its length was declared or not. When the body was far over the limit the answer carries `Connection: close`: open a new connection for the next request.

A worker treats `401`, `403`, `404` and `409` on a run as "this run is no longer mine": it stops all traffic for that run at once and reports nothing more about it.

## The life of a run

```
QUEUED --claim--> RUNNING --upload or phase "reporting"--> REPORTING --complete--> COMPLETE | PARTIAL
   |                 |  lease lost, no progress or paused for review --> QUEUED (the attempt is counted)
   |                 +- stop order --> CANCELLED (metered) | FAILED (time limit)
   +- ownership proof gone --> PENDING_VERIFICATION --> QUEUED again, or CANCELLED after 7 days
```

A worker holds a run by its lease of 10 minutes. Heartbeat, events and progress extend it. One worker holds one run at a time, unless it is registered with `capabilities.maxConcurrentRuns`.

## Endpoints

### Claim

```http
POST /api/worker/claim
```

```json
{ "scannerUserAgent": "hackmywebsite.ai-scanner/0.3 (+https://hackmywebsite.ai/abuse)" }
```

The body is optional. `scannerUserAgent` is the User-Agent the scanner of this worker sends with its traffic. The portal keeps it with the run that is handed out (`Run.scannerUserAgent`, one line, at most 300 characters) and staff quote it in the reply to an abuse notice, so the scanner must send exactly this value. A worker that learns it later may send it with a progress report instead.

Hands out the oldest run that may start. A run may start when it has an authorization record of the customer, an active report key, a valid ownership proof and no hold. A run that fails one of these is skipped and the next customer is served.

The ownership proof is checked again at this moment. For a proof by DNS record, file or meta tag that is a real look on the internet, so the claim can take a few seconds. When the proof is gone, the run is parked (`PENDING_VERIFICATION`) and the customer is told. When the look itself fails, the run keeps its place and is skipped for this claim; only after half an hour of failed looks is it parked.

Nothing to do:

```json
{ "run": null }
```

Nothing for this worker, with the reason:

```json
{ "run": null, "reason": "worker_busy", "activeRunIds": ["..."] }
```

| Reason | Meaning |
|---|---|
| `worker_busy` | The worker still holds a run. Finish it, or let its lease run out. |
| `egress_not_configured` | The worker has no source IP inside an egress pool. It is given no runs. |
| `egress_quarantined` | Its source IP or pool is quarantined. It is given no runs. |

A run:

```json
{
  "run": {
    "id": "...", "url": "https://example.com/", "host": "example.com",
    "tier": "PENTEST", "mode": "PENTEST", "engine": "SWARM", "language": "en",
    "status": "RUNNING", "aggressive": false, "attempt": 1,
    "customerBudgetCents": 20000, "internalCapCents": 1600,
    "briefingPlan": { "thresholds": [33, 66], "version": 1 },
    "queuedAt": "...", "startedAt": "..."
  },
  "domain": { "hostname": "example.com", "verifiedAt": "...", "expiresAt": "..." },
  "authorization": { "version": "2026-12-02.1", "acceptedAt": "...", "aggressive": false },
  "reportKey": { "keyId": "rk_...", "publicKeySpki": "base64" },
  "egress": { "ip": "203.0.113.10", "range": "203.0.113.0/28", "region": "EU" },
  "nextEventSeq": 1,
  "leaseExpiresAt": "..."
}
```

- `aggressive` is true only for a Deep run, where the customer gave explicit consent for tests that change data. Without it the worker changes nothing on the target.
- `internalCapCents` is the budget of the worker. It stops exploring when it is used up.
- `egress` is the address this run's traffic must leave from. There is no fallback to another address.
- `attempt` counts claims of this run. After a restart the worker numbers its events from `nextEventSeq`.

### Heartbeat

```http
POST /api/worker/runs/:id/heartbeat
```

```json
{ "version": "worker-service-0.2", "egressIp": "203.0.113.10" }
```

The body is optional. `egressIp` is the address the worker observes for its own traffic. When it is not the assigned address, the run ends as failed and the answer is `409 egress_mismatch`: stop all traffic.

```json
{
  "status": "RUNNING",
  "leaseExpiresAt": "2026-12-02T10:28:34.950Z",
  "heartbeatAt": "2026-12-02T10:18:34.950Z",
  "cancelRequested": false,
  "budgetExhausted": false
}
```

`leaseExpiresAt` is the real end of the lease. When a stop order exists the answer carries it, and the lease is no longer extended:

```json
{ "status": "RUNNING", "cancelRequested": true, "stop": { "kind": "cancel", "requestedAt": "...", "deadlineAt": "..." }, "...": "..." }
```

### Control

```http
GET /api/worker/runs/:id/control
```

`{ "cancelRequested": false }`, or with a stop order `{ "cancelRequested": true, "stop": { "kind", "requestedAt", "deadlineAt" } }`. For a run that has ended: `{ "cancelRequested": true, "ended": true, "status": "CANCELLED" }`.

### Events

```http
POST /api/worker/runs/:id/events
```

```json
{
  "events": [
    { "seq": 1, "type": "thought", "payload": { "agent": "mapper", "text": "The login page leaks which emails exist.", "important": true, "tag": "warning" } }
  ]
}
```

- `seq` is a whole number from 1, per run. Events are stored once per `(run, seq)`: sending a batch twice is safe.
- At most 200 events per batch, 12,000 characters of JSON per payload and 20,000 events per run.
- `type` is a short word. The prefix `system.` is reserved for the portal.
- Events are metadata only. The customer's Swarm thinking panel shows `type = "thought"`: `agent`, `text` (cut at 2,000 characters), `tag` and `important`.

Answer: `{ "accepted": 3 }`, or `{ "accepted": 1, "duplicates": 2 }` when some were stored before.

### Progress

```http
POST /api/worker/runs/:id/progress
```

```json
{
  "internalCostCents": 528,
  "findings": [{ "title": "Password reset reveals which accounts exist", "severity": "medium", "status": "confirmed", "endpoint": "/api/reset" }],
  "coverage": { "routesProbed": 12, "complete": false },
  "agentStats": { "active": 3, "completed": 1, "failed": 0 },
  "phase": "scanning",
  "summary": "One finding so far. The reset flow leaks which accounts exist."
}
```

Only `internalCostCents` is required. `scannerUserAgent` is accepted here too (see Claim). The worker says where the run stands; the portal turns that into what the customer sees:

- The spend is `min(cap, ceil(internalCostCents x 12.5))`. Cost only goes up: a late, lower report changes nothing.
- `findings` is the current list. The portal keeps title, severity, status and endpoint of each finding and drops everything else. Evidence belongs in the sealed report. Severities are `critical`, `high`, `medium`, `low` and `info`; a finding without a known severity is shown as `medium`, and a finding without a title as "Untitled finding".
- A briefing is published each time the spend passes a threshold of the briefing plan, with the snapshot of that moment. `summary` is optional words for it. The same report twice publishes nothing twice.
- `phase: "reporting"` moves the run to `REPORTING` while the report is checked and written.

```json
{
  "status": "RUNNING", "leaseExpiresAt": "...", "cancelRequested": false, "budgetExhausted": false,
  "spentCents": 6600, "spentPct": 33, "briefingsSent": 1, "briefingsCreated": [1]
}
```

`budgetExhausted: true` means the cap is reached: stop exploring, write the report, upload and complete.

### Upload encrypted bundle

```http
POST /api/worker/runs/:id/upload
```

```json
{
  "keyId": "rk_...",
  "sha256": "hex of the ciphertext",
  "ciphertext": "base64",
  "envelope": {
    "version": 1, "alg": "AES-256-GCM", "keyAlg": "RSA-OAEP-256",
    "wrappedKey": "base64", "iv": "base64", "tag": "base64",
    "filename": "report.html", "contentType": "text/html", "plaintextSha256": "hex"
  }
}
```

- The run must be `RUNNING` or `REPORTING` and held by this worker.
- The portal cannot decrypt, so it checks what can be checked without the key (`400 invalid_bundle` with the reason in `message`): envelope `version` 1, `alg` `AES-256-GCM`, `keyAlg` `RSA-OAEP-256`, a `wrappedKey` of the length of an RSA-OAEP key wrap, an `iv` of 12 bytes and a `tag` of 16 bytes, a plain `filename`, `contentType` `text/html`, a `plaintextSha256` of 64 lower-case hex characters, strict base64 everywhere, a matching `sha256` of the ciphertext, a ciphertext between 32 bytes and 25 MB, and a ciphertext that is not readable text.
- Only the ciphertext and the known envelope fields are stored. The ciphertext goes to the report storage under a file name, never under a path.
- `keyId` must be the customer's active report key. If the customer replaced the key during the run, the answer is `409 stale_key` with `reportKey: { keyId, publicKeySpki }`: seal again to that key and upload once more.
- The same bundle again answers the same (`200`). A different bundle for the same run is refused (`409 bundle_exists`).
- A run that was stopped for abuse or paused for review accepts no report (`409 run_stopped`).

Answer: `{ "bundleId": "report_...", "bytes": 12345 }`. The run is `REPORTING`.

### Complete

```http
POST /api/worker/runs/:id/complete
```

```json
{
  "status": "COMPLETE",
  "internalCostCents": 1200,
  "coverage": { "routesProbed": 42, "complete": true },
  "findings": [],
  "error": null
}
```

Statuses: `COMPLETE`, `PARTIAL`, `FAILED`, `INCONCLUSIVE`, and `CANCELLED` to confirm a stop order.

- `COMPLETE` and `PARTIAL` need an uploaded bundle (`409 bundle_required` without one). The customer gets one mail at that moment: the delivery mail with the code. A clean result adds a mail about the credit.
- `CANCELLED` without a stop order is a worker that gave up: the run ends as `FAILED`, at no charge.
- `internalCostCents` is a whole number of cents, zero or more. Anything else is a `400` and changes nothing.
- `findings` and `coverage` of this call are the final ones. The portal keeps the short form of the findings (see Progress).

Answer: `{ "status": "COMPLETE", "chargedCents": 15000, "bundleId": "report_..." }`. A second completion answers `409 run_not_active` and moves no money.

### What the customer pays

The worker never names a price. It reports its internal cost, and the portal settles the run once, in one transaction with the customer's wallet. A `chargedCents` in a request is ignored.

`chargedCents` in the answer is what the customer pays for this run:

| The run ends as | `chargedCents` |
|---|---|
| `COMPLETE`, `PARTIAL` | `min(budget cap, ceil(internalCostCents x 12.5))` |
| `CANCELLED` after a stop order | The same formula on the cost up to the stop: the work done is charged. `0` when staff waived the charge |
| `FAILED`, `INCONCLUSIVE` | `0`. The whole hold is released |
| `COMPLETE` with a clean result | What the portal keeps: at most $15.00. The rest of the charge is credited back in the same settlement. When that credit is above $250.00 it waits for a check by staff, and until then `chargedCents` is the full charge |

During the run, `spentCents` in the answer to a progress report is the same formula on the cost so far. It is the meter the customer sees, not a charge.

A result is clean only when the worker says so in this call, and the portal decides: status `COMPLETE`, an uploaded bundle, `coverage.complete` exactly `true`, and a `findings` array without a confirmed finding of medium severity or higher and without a suspected high or critical one. Findings with status `rejected`, `dismissed`, `false-positive`, `invalid` or `withdrawn` do not count. A finding without a known severity counts as medium, one without a known status as confirmed. Leaving `findings` or `coverage` out of the complete call means: not clean.

## Stop orders

A stop order reaches the worker through heartbeat, progress and control. From that moment the lease is not extended. The worker has ten minutes; after that the portal ends the run itself and refuses everything the worker still sends for it.

| Kind | Who | What the worker does | How the run ends |
|---|---|---|---|
| `cancel` | The customer or staff | Stop, complete with `CANCELLED` and the final cost | `CANCELLED`, the work done is charged |
| `kill` | The abuse desk, by run id or by egress IP | Kill the whole process tree now, upload nothing, complete with `CANCELLED` | `CANCELLED`, charged unless the charge was waived |
| `hold` | The abuse desk pauses the run | Kill the process tree, upload nothing, complete with `CANCELLED` | Back to `QUEUED`, held until staff release or reject it |
| `stall` | The portal saw no event and no progress for an hour | Stop, complete with `CANCELLED` | Back to `QUEUED` for another attempt |
| `timeout` | The run passed its time limit | Upload what there is and complete with `PARTIAL`, or stop | `PARTIAL` if a report was uploaded in time, otherwise `FAILED` at no charge |

A run that already finished its work when a `cancel`, `stall` or `timeout` arrived may still complete as `COMPLETE` or `PARTIAL`. After `kill` and `hold` the portal accepts no report.

## What the portal does without the worker

The `runs` job (`POST /api/internal/jobs/runs` with the cron secret, and every minute in process) and every claim:

- A run whose lease ran out goes back to the front of the queue. The interrupted attempt is not charged. After three attempts the run fails at no charge.
- A stop order that is ten minutes old is carried out.
- A worker that heartbeats but sends no event and no progress for an hour (`RUN_STALL_MINUTES`) gets a `stall` stop order.
- A run past the time limit of its budget band gets a `timeout` stop order.
- A run that waits for a new ownership proof or for a report key is cancelled at no charge after seven days.
- The proof of a parked run is looked at again every ten minutes. When it is valid again, the run takes its old place in the queue back.

## Local test

Never point a test at the preview on port 3123. Use the test stack from `apps/web/tests/README.md` (port 3124, database `hmw_test`):

```powershell
cd apps/web
npm run test:stack
node --test --test-concurrency=1 "tests/api/runs-*.test.mjs"
```

`scripts/worker-smoke.mjs` walks one queued run through the API by hand. It needs `WORKER_SMOKE_URL` and refuses to run without it.

## Standalone worker service

`worker/worker.mjs` is the reference client: it polls claim with its scanner's user agent, heartbeats, sends notes and progress, obeys stop orders, seals the report in memory, handles `stale_key`, uploads only ciphertext and completes with the internal cost, the final findings and the coverage. Its scan adapter is a mock. See `worker/README.md`.

## Not done yet

- The real scanner adapter behind `runScan()`, including killing the full process tree on a stop order.
- The egress gateway. The portal assigns and records the source address per run and ends a run that reports another one, but it cannot yet take the address away at the network level.
- Presigned object storage upload instead of JSON base64.
- Graceful token rotation with an overlap window. A new token replaces the old one at once.

## Related docs

- `docs/NEXTJS-PORTAL.md`
- `docs/EGRESS-PLAN.md`
- `docs/ABUSE-RESPONSE.md`
- `docs/REPORT-DELIVERY.md`
- `docs/TODO.md`
