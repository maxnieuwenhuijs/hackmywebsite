# Worker API

Status: contract of 2026-12-02, with the measured source address and the request log of 2026-12-03 (scenario S2). Implemented in `apps/web/src/lib/worker-service.ts`, `run-egress.ts` and `request-log.ts`, and covered by `apps/web/tests/api/runs-*.test.mjs`, `worker-egress.test.mjs` and `request-log.test.mjs`, in which the test plays the worker over HTTP. The reference client is `worker/worker.mjs`. The real scanner adapter is still pending.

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

Every route has a body limit (64 kB for a heartbeat, 1 MB for progress, 2 MB for complete, 3 MB for events, 36 MB for an upload, 48 MB for a request log). A larger body answers `413 body_too_large`, whether its length was declared or not. When the body was far over the limit the answer carries `Connection: close`: open a new connection for the next request.

A worker treats `401`, `403`, `404` and `409` on a run as "this run is no longer mine": it stops all traffic for that run at once and reports nothing more about it. The one exception is `409 request_log_exists` on the request log route, which only says that this attempt's log is already there.

Every request of a worker leaves through the egress tunnel (`docs/EGRESS-PLAN.md`), also its calls to this API. The portal therefore takes the address a request comes from, as its own proxy reports it (`TRUSTED_PROXY_HOPS`, default 1), as the address the worker's traffic leaves from, and measures it on every heartbeat (see Heartbeat).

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
{ "version": "worker-service-0.5+1cf0d52", "scannerUserAgent": "hackmywebsite.ai-scanner/0.3 (+https://hackmywebsite.ai/abuse)" }
```

The body is optional. `scannerUserAgent` is the User-Agent the scanner of this worker sends with its traffic. The portal keeps it with the run that is handed out (`Run.scannerUserAgent`, one line, at most 300 characters) and staff quote it in the reply to an abuse notice, so the scanner must send exactly this value. A worker that learns it later may send it with a progress report instead.

`version` says what the worker runs: the client version and, when it runs from a checkout, the commit it started from. The portal keeps it with the worker (`Worker.version`, one line, at most 100 characters) and shows it on `/admin/workers`. It comes with every claim and every heartbeat, so the page is right for an idle worker too, and a worker that fell behind a release is visible there.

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
    "priorContext": true,
    "reportContext": { "version": 1, "source": "sealed", "runId": "...", "host": "example.com", "reportDate": "2026-12-15T10:00:00.000Z", "story": { "title": "...", "lede": "..." }, "findings": [ { "title": "...", "severity": "high", "status": "CONFIRMED", "endpoint": "/admin" } ], "findingsTotal": 1, "advice": null, "limits": [] },
    "status": "RUNNING", "aggressive": false, "attempt": 1,
    "customerBudgetCents": 99000, "internalCapCents": 7920,
    "briefingPlan": { "thresholds": [33, 66], "version": 1 },
    "queuedAt": "...", "startedAt": "..."
  },
  "domain": { "hostname": "example.com", "verifiedAt": "...", "expiresAt": "..." },
  "authorization": { "version": "2026-12-03.2", "acceptedAt": "...", "aggressive": false },
  "reportKey": { "keyId": "rk_...", "publicKeySpki": "base64" },
  "egress": { "ip": "203.0.113.10", "range": "203.0.113.0/28", "region": "EU" },
  "nextEventSeq": 1,
  "leaseExpiresAt": "..."
}
```

- `aggressive` is true only for a Deep run, where the customer gave explicit consent for tests that change data. Without it the worker changes nothing on the target.
- `language` is the language of the report, as the customer picked it before the test: one of the eight the report engine writes in (`LANGS` in `i18n.mjs`).
- `reportContext` is the context the customer took out of their previous report in the browser on the new-test form (`report_context.mjs`): the findings, the summary, the advice and the limits of that report. It is `null` when the customer added no context; the worker never reads a previous run by itself and keeps no context of its own. The portal holds it only until the claim hands it over and clears its copy at that moment; the worker keeps it in the run's scan directory (`report-context.json`) until the run ends. The context is usable up to 90 days after the test; older reports are erased, so no older context exists.
- `priorContext` is `true` when `reportContext` is present (a convenience flag for the worker; `false`/missing means no context). A claim from an older portal has neither field; treat it as no context.
- There is no `coverage.context` any more: the portal keeps no context of earlier runs, so the final `complete` call only reports the coverage numbers (`routesProbed`, `routes`, `injectionTests`, `nucleiRun`, `complete`, and `swarm` for a swarm run).
- `customerBudgetCents` is the price of the run's package in euro cents (`apps/web/src/lib/packages.ts`: Quick scan 24900, Pentest 99000, Deep 249000); the example is a Pentest. `internalCapCents` is the budget of the worker: that price divided by 12.5. It stops exploring when it is used up.
- `egress` is the address this run's traffic must leave from. There is no fallback to another address. A run is only handed out with one: a worker without a usable address gets `egress_not_configured` or `egress_quarantined` (the in-process demo worker of a local preview, which sends no traffic, is the only exception).
- `attempt` counts claims of this run. After a restart the worker numbers its events from `nextEventSeq`.

### Source address

```http
GET /api/worker/egress
```

```json
{ "sourceIp": "203.0.113.10", "measuredAt": "2026-12-03T10:18:34.950Z" }
```

The address the portal sees this worker's requests come from. The worker asks it through its normal route before every heartbeat and reports the answer there as `egressIp`: an observation, not a copy of its configuration. `sourceIp` is null when the portal cannot tell (no address from a proxy it trusts).

### Heartbeat

```http
POST /api/worker/runs/:id/heartbeat
```

```json
{ "version": "worker-service-0.5+1cf0d52", "egressIp": "203.0.113.10" }
```

The body is optional. The portal measures the address this request comes from and keeps it with the run (`Run.sourceIpMeasured`, `Run.sourceIpMeasuredAt`). `egressIp` is the address the worker observes itself (see Source address). Both are compared with the run's assigned address, `egress.ip` of the claim (scenario S2, D2):

| The heartbeat shows | What happens |
|---|---|
| The measured address is the assigned one, and `egressIp` is too or is left out | The run goes on. The answer carries `sourceIpMeasured`. |
| No measured address (the proxy reported none, or `unknown`) | Tolerated once: the answer says `sourceIpMeasured: null`. The second heartbeat in a row without one ends the run as `INCONCLUSIVE` with the reason "egress address not measured", and the answer is `409 egress_not_measured`. `egressIp` does not replace the measurement. |
| The measured address or `egressIp` is another address | The run ends at once as `INCONCLUSIVE` with the reason "egress address mismatch", and the answer is `409 egress_mismatch`. The abuse desk is alerted: the portal opens a ticket with the run linked (and mails the desk), or adds a line to the open ticket about this run or about the same wrong address. |

Both refusals carry `{ "status": "INCONCLUSIVE", "cancelRequested": true, "reason": "..." }`: stop all traffic for the run. An inconclusive run costs nothing, its whole hold is released (a `RELEASE` row in the customer's ledger) and it has no report: what the scanner uploaded is withdrawn. The customer reads on the run page "Measured source: 203.0.113.10 (matches the address assigned to this run).", or "Measured source: not measured." for a run without a measurement.

Send no scan traffic before a heartbeat answer's `sourceIpMeasured` is the assigned address. The reference worker sends its first heartbeat right after the claim, and a second one at once when the first was not measured.

```json
{
  "status": "RUNNING",
  "leaseExpiresAt": "2026-12-02T10:28:34.950Z",
  "heartbeatAt": "2026-12-02T10:18:34.950Z",
  "cancelRequested": false,
  "budgetExhausted": false,
  "sourceIpMeasured": "203.0.113.10"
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
  "internalCostCents": 2614,
  "findings": [{ "title": "Password reset reveals which accounts exist", "severity": "medium", "status": "confirmed", "endpoint": "/api/reset" }],
  "coverage": { "routesProbed": 12, "complete": false },
  "agentStats": { "active": 3, "completed": 1, "failed": 0 },
  "phase": "scanning",
  "summary": "One finding so far. The reset flow leaks which accounts exist.",
  "model": "orca/orcacyber-ultra-1.0",
  "provider": "OrcaRouter",
  "tokens": { "input": 1200000, "output": 45000, "cacheRead": 800000 }
}
```

Only `internalCostCents` is required. `scannerUserAgent` is accepted here too (see Claim). The worker says where the run stands; the portal turns that into what the customer sees:

- The spend is `min(cap, ceil(internalCostCents x 12.5))`. Cost only goes up: a late, lower report changes nothing.
- `tokens` is optional and is `{input, output, cacheRead}`, each a whole number, zero or more. `inputTokens`, `outputTokens` and `cacheReadTokens` are accepted too. The counts only go up per attempt, like the cost. An invalid object answers `400 invalid_tokens`: a bad meter must not look cheaper.
- `model` (the provider's exact id, e.g. `orca/orcacyber-ultra-1.0`) and `provider` (`OrcaRouter`) are optional. The portal stores the tokens, looks the model's list price up in `src/lib/ai-costs.ts`, and freezes the provider cost in USD cents and EUR cents with the FX rate used. Staff see it on `/admin/costs` and on the run file. A model the portal does not know stores the tokens but no provider cost; send a known id.
- `findings` is the current list. The portal keeps title, severity, status and endpoint of each finding and drops everything else. Evidence belongs in the sealed report. Severities are `critical`, `high`, `medium`, `low` and `info`; a finding without a known severity is shown as `medium`, and a finding without a title as "Untitled finding".
- A briefing is published each time the spend passes a threshold of the briefing plan, with the snapshot of that moment. `summary` is optional words for it. The same report twice publishes nothing twice.
- `phase: "reporting"` moves the run to `REPORTING` while the report is checked and written.

```json
{
  "status": "RUNNING", "leaseExpiresAt": "...", "cancelRequested": false, "budgetExhausted": false,
  "spentCents": 32675, "spentPct": 33, "briefingsSent": 1, "briefingsCreated": [1]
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

### Request log

```http
POST /api/worker/runs/:id/request-log
```

```json
{ "format": "jsonl", "jsonl": "{\"ts\":\"2026-12-03T10:15:01.204Z\",\"method\":\"GET\",\"scheme\":\"https\",\"host\":\"example.com\",\"path\":\"/login\",\"status\":200,\"bytes\":5120,\"ms\":84,\"ua\":\"hackmywebsite.ai-scanner/0.3 (+https://hackmywebsite.ai/abuse)\",\"runId\":\"...\"}\n" }
```

The request log of this attempt (scenario S2, D3): one JSONL row per outbound request of the scan, `{ ts, method, scheme, host, path, status, bytes, ms, ua, runId }`, as the worker's logging helper writes it (`worker/request-log.mjs`). `status` is 0 when no answer came, `bytes` is the length of the answer's body, `path` has no query string.

- Uploaded once per attempt, at the end, with the report: after the upload and before `complete`, and also before confirming a stop order (`cancel`, `kill`, `hold`, ...): the log is evidence for the abuse desk, not a report. A scan that sent nothing uploads an empty log.
- Only the holder of the run, while it is `RUNNING` or `REPORTING`.
- Only the ten fields are kept. Anything else in a row is dropped, and a query string is cut off the path, so bodies, cookies and authorization headers can never be stored. A row that cannot be read (another `runId`, a status that is not a number, no user agent, ...) refuses the whole log: `400 invalid_request_log` with the line number. At most 100,000 rows.
- The same log again answers the same (`200`). A different log for an attempt that already has one is refused (`409 request_log_exists`).

Answer:

```json
{
  "attempt": 1,
  "rows": 12,
  "summary": {
    "version": 1, "requests": 12, "hosts": 1, "hostNames": ["example.com"],
    "status2xx": 11, "status3xx": 0, "status4xx": 1, "status5xx": 0, "statusOther": 0,
    "bytes": 61440, "firstAt": "...", "lastAt": "...",
    "sourceIp": "203.0.113.10", "sourceIps": ["203.0.113.10"], "userAgents": ["..."], "attempts": [ ... ]
  }
}
```

The portal keeps the summary on the run (`Run.requestLogSummary`, two years) and the full log as a file next to the sealed reports, for staff and the abuse desk only, for 90 days after the run's last upload (the retention job removes it, D11). Staff export the rows as CSV, with the attempt and the measured source address, from the abuse ticket of the run. The customer never sees the rows.

A run that the portal ends itself (an egress check, a lost lease, a stop order past its ten minutes) gets no log: the worker hears `409` and reports nothing more.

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
  "error": null,
  "model": "orca/orcacyber-ultra-1.0",
  "provider": "OrcaRouter",
  "tokens": { "input": 2400000, "output": 120000, "cacheRead": 1500000 }
}
```

Statuses: `COMPLETE`, `PARTIAL`, `FAILED`, `INCONCLUSIVE`, and `CANCELLED` to confirm a stop order.

- `COMPLETE` and `PARTIAL` need an uploaded bundle (`409 bundle_required` without one). The customer gets one mail at that moment: the delivery mail with the code. A clean result adds a mail about the credit.
- `CANCELLED` without a stop order is a worker that gave up: the run ends as `FAILED`, at no charge.
- `internalCostCents` is a whole number of cents, zero or more. Anything else is a `400` and changes nothing.
- `tokens`, `model` and `provider` are the same optional AI-usage block as Progress. Send the final counts here too; they are stored (and the provider cost frozen) before the run is settled, also when a stop order ends it.
- `findings` and `coverage` of this call are the final ones. The portal keeps the short form of the findings (see Progress).

Answer: `{ "status": "COMPLETE", "chargedCents": 99000, "bundleId": "report_..." }` for the Pentest of the claim example: a completed test costs its price, and the credit of this clean result (€865.00, the €990.00 price less the €125.00 clean fee of a Pentest) is above €300, so it waits for staff and the full price stands until then. A second completion answers `409 run_not_active` and moves no money.

### What the customer pays

The worker never names a price. It reports its internal cost, and the portal settles the run once, in one transaction with the customer's wallet. A `chargedCents` in a request is ignored.

`chargedCents` in the answer is what the customer pays for this run:

| The run ends as | `chargedCents` |
|---|---|
| `COMPLETE` | The price of the package (`customerBudgetCents`), whatever the cost |
| `PARTIAL` | `min(price, ceil(internalCostCents x 12.5))`: the work done, never more than the price |
| `CANCELLED` after a stop order | The same formula on the cost up to the stop: the work done is charged. `0` when staff waived the charge |
| `FAILED`, `INCONCLUSIVE` | `0`. The whole hold is released |
| `COMPLETE` with a clean result | What the portal keeps: the clean fee of the package and model (2026-12-10: €50/€125/€275 for Quick scan/Pentest/Deep on Flash, €100/€170/€390 on Elite, `cleanFeeCents(run.tier, run.premium)`), never more than the price. The rest of the price is credited back in the same settlement. When that credit is above €300.00 (with the fixed packages: every clean Pentest and Deep test) it waits for a check by staff, and until then `chargedCents` is the full price |
| Any status, for a free retest queued before that offer ended on 9 December 2026 | `0`. Nothing was held for it, so nothing is released either |

All amounts are in euro cents. During the run, `spentCents` in the answer to a progress report is `min(price, ceil(internalCostCents x 12.5))` on the cost so far. It is the meter the customer sees, not a charge. No new retest is queued any more (`apps/web/src/lib/retests.ts`). One that was queued before looks like any run of its package to the worker: the same `customerBudgetCents`, `internalCapCents` and briefing plan as the test it retests, and the claim does not say that it is a retest. Only its charge stays `0`.

The report of a Deep test is no longer held for an expert review: since 10 December 2026 every package has `expertReview: false` (`apps/web/src/lib/packages.ts`), so the customer gets the delivery code as soon as the report is ready. Nothing changed for the worker: `complete` answers as for any run, with the charge and the `bundleId`.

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
- A run past the time limit of its duration band (which follows the price) gets a `timeout` stop order.
- A run that waits for a new ownership proof or for a report key is cancelled at no charge after seven days.
- The proof of a parked run is looked at again every ten minutes. When it is valid again, the run takes its old place in the queue back.

## Local test

Never point a test at the preview on port 3123. Use the test stack from `apps/web/tests/README.md` (port 3124, database `hmw_test`):

```powershell
cd apps/web
npm run test:stack
node --test --test-concurrency=1 "tests/api/runs-*.test.mjs"
```

The test stack has no egress tunnel. A test worker says the address its requests come from in `x-forwarded-for`, which the app trusts with one proxy hop: the run's assigned address, as through the tunnel (`tests/support/worker.mjs`). A worker started by hand against a local portal is seen from the loopback address, so its first runs end with "egress address mismatch" unless a proxy in front reports the assigned address.

`scripts/worker-smoke.mjs` walks one queued run through the API by hand. It needs `WORKER_SMOKE_URL` and refuses to run without it.

## Standalone worker service

`worker/worker.mjs` is the reference client: it polls claim with its scanner's user agent, asks the portal which address it sees and reports that on every heartbeat, sends no scan traffic before the portal has measured the assigned address, sends notes and progress, obeys stop orders, logs every request of the scan through its logging helper (`worker/request-log.mjs`), seals the report in memory, handles `stale_key`, uploads only ciphertext and the request log, and completes with the internal cost, the final findings and the coverage. Its scan adapter is a mock that sends no traffic. See `worker/README.md`.

## Not done yet

- The real scanner adapter behind `runScan()`, including killing the full process tree on a stop order, and sending all of its target traffic through `http.fetch` (the logging helper) so that the request log is complete.
- The egress gateway. The portal measures the source address on every heartbeat and ends a run whose traffic leaves from another address, but it cannot take the address away at the network level, and the gateway's own flow logs are not read. The measurement relies on the gateway sending the worker's calls to the portal from the run's assigned address, not from a separate control address.
- Gateway-side packet capture, full packet storage and request logs for customers are out of scope (S2).
- Presigned object storage upload instead of JSON base64.
- Graceful token rotation with an overlap window. A new token replaces the old one at once.

## Related docs

- `docs/NEXTJS-PORTAL.md`
- `docs/EGRESS-PLAN.md`
- `docs/ABUSE-RESPONSE.md`
- `docs/REPORT-DELIVERY.md`
- `docs/TODO.md`
