# Worker pool capacity and ops alerts

The owner runs a pool of worker instances on one host. Each instance (`worker/worker.mjs`) claims
one run at a time, and every instance sends its scan traffic through the same egress address.
`/admin/workers` now shows what the pool can take right now, and a background job mails the
operations mailbox when the pool runs out of capacity or a worker dies.

## What is measured

Every worker sends a `host` block with every claim and heartbeat:

| Field | Source | Meaning |
|---|---|---|
| `cpuCount` | `os.cpus().length` | logical CPUs the worker sees |
| `load1`, `load5`, `load15` | `os.loadavg()` | load average over 1, 5 and 15 minutes |
| `memTotalBytes` | `os.totalmem()` | physical memory |
| `memAvailableBytes` | `/proc/meminfo` MemAvailable (fallback `os.freemem()`) | memory that may be handed to a new process: free plus reclaimable page cache |
| `uptimeSeconds` | `os.uptime()` | seconds since the host booted |

`worker/host-metrics.mjs` collects the numbers; there is no configuration on the worker side and
no new worker environment variable. The portal validates the block in
`apps/web/src/lib/capacity.ts` (finite numbers, CPU count 1 to 1024, memory above 0 and at most
1e15 bytes, load and uptime not negative) and stores it on `Worker.hostMetrics`, with the arrival
time in `Worker.hostMetricsAt`. A bad block is ignored and the last good numbers stay; a worker
that sends nothing, such as an older worker, is tolerated and its capacity falls back to the
declared `maxConcurrentRuns`.

Note on Linux: the worker reads `MemAvailable` from `/proc/meminfo` (free plus reclaimable page
cache) and only falls back to `os.freemem()` (MemFree) when that read fails; MemFree alone would
make a busy file-cache host look full.
counted as free, so a host with a large cache can look tighter than it is. Keep
`HMW_HOST_RESERVE_BYTES` realistic for the host, or lower it when the host has spare memory;
the page and the alert show the same number the formula uses.

## Capacity formula

Two memory numbers tune the model, both in the portal environment:

| Variable | Default | Meaning |
|---|---|---|
| `HMW_RUN_MEMORY_BYTES` | 3 GiB (3221225472) | memory one run is assumed to use |
| `HMW_HOST_RESERVE_BYTES` | 4 GiB (4294967296) | memory kept for the OS, the portal and everything that is not a run |

Per worker:

```text
limit    = capabilities.maxConcurrentRuns, 1 when unset or nonsense (1 to 8 allowed)
capacity = min(limit, floor((memAvailableBytes - reserve) / perRun))
capacity = 0 when memAvailableBytes < perRun, or when load1 > cpuCount * 0.9
freeSlots = max(0, capacity - the runs the worker holds right now)
```

The defaults suit a Quick or core run. A full-tier swarm run spawns ten DSH agents plus the
Overseer, and docs/LINUX-WORKER.md sizes that at 8 vCPU and 16 GB for one active run; raise
`HMW_RUN_MEMORY_BYTES` to about 8 GiB before running full-tier scans on a small host, or the
page will keep offering slots the host cannot carry.

Pool totals, shown in the strip at the top of the section:

| Total | Meaning |
|---|---|
| Total slots | sum of the capacity of the workers seen in the last 3 minutes |
| Active runs | runs those workers hold now (RUNNING or REPORTING) |
| Queued runs | runs with status QUEUED |
| Free slots | max(0, total slots - active runs) |
| Verdict | `healthy`, `capacity short`, `worker down` or `host pressure` |

Verdict rules, in order:

- `worker down`: a worker whose status is ONLINE has not called in for over 3 minutes, or the
  whole registered pool is offline.
- `host pressure`: a live worker is at a hard zero (load1 above 90 percent of its CPUs, or less
  than one run of free memory).
- `capacity short`: queued runs exceed the free slots.
- `healthy`: anything else.

Per worker the page shows the same reading: `host pressure` for a hard zero, `capacity short`
for a host that cannot reach the declared limit or a worker with no free slot, `worker down`
for a silent worker, else `healthy`. A worker with no metrics yet shows "no metrics" and keeps
its declared limit instead of looking dead.

## Alerts

The scheduler job `opsAlerts` (`apps/web/src/lib/ops-alerts.ts`) runs every
`OPS_ALERT_INTERVAL_MS` (default 300000, 0 switches it off) and raises three incidents:

| Incident | Condition | Cooldown |
|---|---|---|
| `worker-silent` | a worker whose status is ONLINE was last seen more than 3 minutes ago | 30 minutes |
| `capacity-short` | queued runs exceed the total free slots for more than 15 minutes | 60 minutes |
| `host-pressure` | a live worker reports `memAvailableBytes < 1.5 * perRun` or `load1 > cpuCount * 0.9` | 30 minutes |

Each incident mails one plain-text message per recipient. The mail names the worker(s), the
numbers, the queued runs and a one-line advice, and links to `/admin/workers`. One incident
kind never mails more often than its cooldown.

Recipients: `OPS_ALERT_EMAIL` (comma separated), falling back to `ABUSE_EMAIL` from the
environment. With neither set the job does nothing at all.

The cooldown and the 15 minute clock are stored in the `Setting` table next to the
`job:<name>:lastRun` records:

- `ops:alert:<kind>:lastSent` - when that incident kind last mailed (ISO date)
- `ops:alert:capacity-short:since` - when the queue first exceeded the free slots (ISO date),
  removed when the queue fits again

The first run after a restart has no clock, so a queue that is already over capacity starts its
15 minutes at that run and the first capacity mail can arrive up to 15 minutes later.

## Scaling the pool to N workers

Every worker instance can hold one run by default, so the pool's concurrency is the number of
instances, as long as the host has the memory and the load:

```text
host memory for N runs ~= HMW_HOST_RESERVE_BYTES + N * HMW_RUN_MEMORY_BYTES
host load for N runs   ~= N busy runs at peak
```

To add an instance:

1. Register a new worker on `/admin/workers` with its own token and its own egress source
   address (no two workers share one address, see docs/EGRESS-PLAN.md). The token is shown
   once.
2. Run another `worker/worker.mjs` process on the host with that token. With systemd, use one
   environment file and one unit (or a template unit such as `hmw-worker@.service`) per
   instance, for example `HMW_WORKER_TOKEN` and `HMW_RUNS_DIR` per instance so the run
   directories cannot collide.
3. Watch `/admin/workers`: total slots should rise by the new instance's declared limit and
   free slots by one until a run starts. If the row shows `host pressure` or the memory number
   falls below the reserve, the host is full and the next instance should go on another host.
4. Scale down by stopping an instance and, if the pool should be smaller for good, switching
   the worker off on `/admin/workers` (its runs go back to the queue).

A worker with `maxConcurrentRuns` above 1 (up to 8) holds more than one run at a time, but
one scan is already a multi-process burst; more instances are the safer way to scale.

## Deploy

The change is additive: one nullable JSON column and one nullable timestamp column on `Worker`,
no rewrite of existing rows. The worker change only adds numbers to the claim and heartbeat
body, which an older portal ignores. The portal tolerates workers that send no metrics.

1. `cd apps/web && npx prisma migrate deploy` (migration `20261214093000_worker_host_metrics`).
2. Build and restart the portal: `npm run build`, then restart the app.
3. Set `OPS_ALERT_EMAIL` (and optionally the four variables above) in the portal environment.
4. Restart the workers to pick up the new `worker/host-metrics.mjs` import; a worker that is
   still running an older checkout keeps working and simply sends no metrics.
5. Open `/admin/workers` and check the Capacity section: slots, free slots and the numbers
   should follow the host. Send one test by setting the queue over capacity or stopping a
   worker, or run the job from the internal route (`POST /api/internal/jobs/opsAlerts`).

## One egress address per worker instance

With several public addresses, each pool instance gets its own address so every run leaves from the
address the portal assigned to it (one concurrent run per address).

```bash
sudo bash scripts/worker-egress-pool.sh setup    # addresses, users, routes, pools, systemd instances
sudo bash scripts/worker-egress-pool.sh verify   # what each user leaves from, and the worker rows
```

The instance-to-address map is `/etc/hmw/pool-ips.conf` (one `instance address` per line; instance 1 is
the main worker). Every instance 2..N runs as its own Linux user (`hmw2`..`hmwN`) with a policy route
for that user, its own DSH home and run directory, a systemd unit `hmw-worker@N`, and an `EgressPool`
row of `<address>/32` in the portal. PTR records are set: `scan02`..`scan08.hackmywebsite.ai` for
95.211.87.73..79 (checked 2026-12-14); the portal's egress check does not need them.