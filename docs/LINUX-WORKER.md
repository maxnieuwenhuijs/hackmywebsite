# Linux worker feasibility

Status: research note, 2026-11-11. No Linux worker is running yet.

## What changed

Earlier planning assumed DSH itself was Windows-only. That is too strong.

The DSH CLI is a cross-platform Node package:

- npm package: `@deepseek-ai/dsh`
- current version checked: `0.2.2-rc.1`
- Node engine: `>=24.9.0`
- entry modes include `dsh web` and `dsh --profile headless "job"`
- official CLI reference: https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/README.md

There is also an independent community Linux guide:

- https://deepseekdsh.com/tutorials/linux

That guide is not official and only covers the local Web UI. It is useful as a starting point, not as proof that our scan runner works on Linux.

## What changed 2026-11-13: ten-lane swarm and the two-gate report pipeline

The scan and report engine grew, but it stays plain Node 24.9+ and adds no new Linux services:

- `swarm.mjs` now runs **ten specialist lanes** (mapper, frontend, api, cloud, authz, session, injector, logic, exploiter, chain) plus the in-run **Overseer** which independently re-proves claims and removes rejected/unaudited findings. Roster tiers depend on mode and budget: core 3 below $8, recon 6, standard 8, full 10 on aggressive runs from $18. Budget shares are dynamic: 85% of the run budget split by role weight, 15% reserved for the Overseer. Capacity: up to 10 concurrent agents and 256 agent attempts per run (`capacityFor`).
- The report path is gated by `verify_claims.mjs`: a claims phase (raw evidence vs claim, earned/unearned testflags, double-opinion, recommended status) and a blocking `--copy` phase. `report_ai.mjs` refuses to run without `verification.json`; `report_kit_build.mjs` refuses to publish without a fresh passing copy audit and only renders target-returned flags. The production worker must run the pipeline in this order:

```text
evidence_build -> verify_claims -> report_ai -> verify_claims --copy --lang -> advisor -> report_kit_build -> bundle
```

- Consequences for the Linux worker: no `--force`/unverified publish path; a gate failure marks the run unverified/inconclusive for admin review; `verification.json`, `overseer.json` and the dossier are plaintext scan artifacts and must only travel inside the encrypted report bundle, never raw to object storage or the web database.
- Resource impact: a full-tier run spawns ten DSH child agents plus the Overseer together with Chromium/nuclei, so size the worker for 8 vCPU / 16 GB for one active full-tier run (4 vCPU / 8 GB only for core/standard tiers with monitoring) and watch DeepSeek rate/spend limits. Existing egress, isolation and scope rules are unchanged; the deterministic gate makes no network calls.

## What is still Windows-specific in our code

- `runner.mjs` launches `DeepSeek Harness.exe` with the desktop host CLI.
- `swarm.mjs` passes Windows paths and environment settings.
- The worker runbook uses NSSM, PowerShell and `C:\hmw` paths.
- Report generation and sealed delivery are already platform-neutral Node.

The blocker is our scan orchestration, not the DSH package itself.

## Cross-platform runtime port

Implemented on 2026-11-11:

- `dsh-runtime.mjs` selects the Windows desktop host or the Linux `dsh` CLI.
- Windows keeps the existing desktop transport.
- Linux uses `dsh --profile headless --json` with `DEEPSEEK_API_KEY`.
- `runner.mjs` and `swarm.mjs` now use the shared launcher.
- Linux uses `pricing.deepseek.json`; Windows keeps `pricing.json`.
- `scripts/linux-dsh-smoke.mjs` verifies the headless JSON path.

Smoke results:

- Linux container: provider `deepseek`, final answer returned from `/repo`.
- Windows host: provider `orca`, final answer returned from the workspace path.

This proves the process/spawn/event path on both platforms. A full agent swarm and a controlled target scan on Linux are still required before switching the production worker.

The Linux cost table is a peak-rate estimate. Recalibrate it from real scans before pricing a Linux worker.

## Spike result: 2026-11-11

Passed in a clean `node:24-bookworm-slim` container:

- `@deepseek-ai/dsh` installed successfully on Linux.
- Installed version: `0.2.2-rc.1`.
- `dsh --version` and `dsh --help` work.
- `dsh --profile headless` completed a read-only task.
- The agent used the `working_directory` and `bash` tools correctly.
- It reported `/tmp/dsh-test` and the test file without modifying anything.
- `dsh --profile headless --json` emitted newline-delimited events.
- Event types matched what `runner.mjs` already parses: `session`, `status`, `step_start`, `step_end`, `tool_call`, `tool_result`, `final`.
- Token usage is present on `step_end` events.

Not yet tested:

- Chromium and Playwright in the Linux worker.
- nuclei and templates.
- Browser-heavy or exploitation-focused scans.
- Streaming events into the portal worker API.
- Full swarm concurrency on Linux.
- Cost calibration for the DeepSeek model API.

The test container was removed after the check. No API key was written to the workspace.

## Linux spike checklist

- [x] Provision an Ubuntu-compatible Node 24.9+ environment.
- [x] Install `@deepseek-ai/dsh` globally.
- [x] Run `dsh --version` and `dsh --help`.
- [x] Run one read-only headless task in a fresh workspace.
- [x] Confirm tool calls work in headless mode.
- [x] Confirm `--json` event output.
- [ ] Install Chromium, Playwright and nuclei.
- [ ] Run a controlled scan against a local authorized lab.
- [x] Port `runner.mjs` and `swarm.mjs` to the shared DSH launcher.
- [ ] Run a full swarm on Linux (full ten-lane tier, not the old five roles).
- [ ] Run `node overseer-selftest.mjs` and `node swarm-gate-selftest.mjs` on Linux (both: 0 failed).
- [ ] Run the two-gate report pipeline on a fixture: blocked copy → exit 1; clean copy → exit 0; builder refuses without `--force`.
- [ ] Confirm `overseer.json`, `verification.json` and the dossier are only inside the encrypted bundle.
- [ ] Soak a full-tier run (10 agents + Chromium/nuclei) and monitor RAM, child processes, DeepSeek rate limits and cost per step.
- [ ] Route all traffic through WireGuard to the egress gateway.
- [ ] Run the standalone worker service on Linux with the ported adapter.
- [ ] Compare a full report against a Windows run.
- [ ] Decide: Linux becomes primary, or Windows remains the fallback.

## Install a fresh worker host (2026-12-10)

`scripts/install-worker-ubuntu.sh` installs everything the worker needs on Ubuntu 24.04 and is safe to
run again:

```bash
sudo bash scripts/install-worker-ubuntu.sh            # install and verify
sudo bash scripts/install-worker-ubuntu.sh --check    # only show what is there and what is missing
```

It installs Node 24 (NodeSource), `@deepseek-ai/dsh` globally with the documented allow-scripts list,
nuclei from the signed release (checksum verified) into `/usr/local/bin`, the nuclei templates into
`/opt/hmw/nuclei-templates`, Chromium (native package when the distro has one; on Ubuntu 24.04, where
`chromium` is a snap stub, it installs Google Chrome stable instead), the Playwright browser
dependencies when `apps/web/node_modules` exists, creates the `hmw` user and `/var/lib/hmw`, copies
`deploy/worker.env.example` to `/etc/hmw/worker.env` (mode 600) and installs
`deploy/hmw-worker.service`.

Verified in a clean `ubuntu:24.04` container on 2026-12-10 (with Chromium skipped): Node `v24.24.0`,
`dsh 0.2.2-rc.5`, nuclei `v3.11.1` with a verified checksum, 14,727 templates, the worker user and
the mode-600 env file. The Chromium fallback path is exercised on the host itself, not in the
container.

Then:

1. fill `/etc/hmw/worker.env` (portal URL, worker token, model, pricing file),
2. write the model key to `/var/lib/hmw/.dsh/.credentials.yaml` (`DEEPSEEK_API_KEY`, `ORCAROUTER_API_KEY`),
3. register the host on `/admin/workers` and its source address on `/admin/egress`,
4. `systemctl enable --now hmw-worker` and watch `journalctl -u hmw-worker -f`.


The installer also adds **mitmproxy** in a venv at `/var/lib/hmw/.venvs/mit`. The worker starts one
`mitmdump` per scan as the request-log proxy (`worker/egress-proxy.py`), so probe.mjs, curl, nuclei
(through the `worker/bin/nuclei` shim) and raw sockets all end up in the run's request log. It is
fail-open: without mitmproxy the worker still scans and the log falls back to probe.mjs rows. Set
`HMW_EGRESS_PROXY=0` to switch the proxy off. Keep `/var/lib/hmw/.venvs` owned by the worker user.
The script installs the **worker** host; the portal host needs only Docker and Compose. The nuclei
command in `prompts/pentest.md` is portable now: on Linux it runs `nuclei` from PATH with
`$HMW_NUCLEI_TEMPLATES`, and the legacy Windows path is kept for the current laptop worker.

## From the userland worker (tmux) to the systemd service

The first setup on a host can run without sudo (Node/DSH/nuclei under `~/`, the worker in tmux). To
move that worker to the service, once `sudo` is available:

```bash
# one command that installs the system packages, Chromium, /etc/hmw and the unit
sudo bash /opt/hackmywebsite/scripts/install-worker-ubuntu.sh

# the env for systemd: EnvironmentFile does not expand $HOME, so write absolute paths
sudo install -d -m 700 -o hmw -g hmw /etc/hmw
sudo install -d -m 750 -o hmw -g hmw /var/lib/hmw /var/lib/hmw/.dsh /var/lib/hmw/worker-runs
sed -e 's|^HMW_RUNS_DIR=.*|HMW_RUNS_DIR=/var/lib/hmw/worker-runs|' \
    -e 's|^DSH_HOME=.*|DSH_HOME=/var/lib/hmw/.dsh|' \
    -e 's|^HMW_NUCLEI_TEMPLATES=.*|HMW_NUCLEI_TEMPLATES=/opt/hmw/nuclei-templates|' \
    -e 's|^HOME=.*|HOME=/var/lib/hmw|' \
    ~/hmw-worker.env | sudo tee /etc/hmw/worker.env >/dev/null
sudo chown hmw:hmw /etc/hmw/worker.env && sudo chmod 600 /etc/hmw/worker.env

# the model key travels with the credentials file the unit's DSH home uses
install -m 600 ~/.dsh/.credentials.yaml /var/lib/hmw/.dsh/.credentials.yaml

# switch over
sudo systemctl enable --now hmw-worker
tmux kill-session -t hmw-worker 2>/dev/null || true
sudo journalctl -u hmw-worker -f
```

The token is copied inside `~/hmw-worker.env` and never has to be typed:
`sudo grep -c '^HMW_WORKER_TOKEN=' /etc/hmw/worker.env` prints `1`.

## A release reaches the workers by itself

The host runs eight workers from the one checkout in `/opt/hackmywebsite`: `hmw-worker` (user `hmw`) and `hmw-worker@2`..`@8` (users `hmw2`..`hmw8`). A worker loads its code once, so a release, which only moves the checkout to another commit, reached a worker after a restart and not before. `sudo systemctl restart hmw-worker` restarts one of the eight: on 2026-12-15 the other seven still ran the code of the day before.

A worker with `worker/release.mjs` follows the checkout by itself ("Following a release" in `worker/README.md`). Between two runs it sees the new commit, waits until that has stood for five minutes (the portal is rebuilt first), checks that the code on disk loads, and stops; systemd starts it again within seconds (`Restart=always`). There is nothing to do after a release and no scan is cut short.

- **The first time**, a worker that started before this code was released cannot do this: restart the pool once by hand with the command below.
- **Which code a worker runs**: `/admin/workers` shows it per worker (`worker-service-0.5+<commit>`). Without the portal: the start time per worker (`ps -eo user:10,pid,etime,args | grep worker/worker.mjs`) against `git -C /opt/hackmywebsite reflog --date=iso`.
- **Off**: `HMW_SELF_RESTART=0` in the environment file of that instance.
- **By hand**, for the whole pool, without cutting a scan short (a busy worker finishes its run first, then its service starts it again):

```bash
sudo systemctl kill --kill-whom=main -s TERM 'hmw-worker*'
```

`systemctl restart` gives a running scan 30 seconds and then kills it: keep that for a worker that hangs. The first worker runs as the login user, so `kill -TERM <its pid>` does the same for that one without sudo.

## Scan traffic from the scan address, never the website address

On the LeaseWeb portal host the scan address (95.211.87.72/26) and the website address
(5.79.121.17/26) are both on eno1; the default route uses the website address. A worker that
sends traffic without a policy route would be seen by targets as the website address. Route the
worker user out through the scan address and its gateway (95.211.87.126):

`ash
cd /opt/hackmywebsite
sudo bash scripts/worker-egress-route.sh apply      # table 100 + uid rule + verification
sudo bash scripts/worker-egress-route.sh install-service   # keep it across reboots
sudo systemctl restart hmw-worker
`

erify prints the route decision for the worker user and fetches https://api.ipify.org as that
user: it must answer 95.211.87.72. Without the route the portal's heartbeat check ends a run
inconclusive at no charge, so no scan traffic can leave from the website address. Also keep the
portal's egress pool on the scan address only: a pool for the website address must never be ACTIVE
(the portal would hand it out as a scan address). The PTR of the scan address is
scan01.hackmywebsite.ai (set by LeaseWeb, checked on 2026-12-10). Customers see that name: keep
the same one under Reverse DNS on the range in /admin/egress.

## Switch the scan model to OrcaRouter

The worker chooses the model **per claimed run**, from what the portal puts in the claim:

| Claim | Model | Pricing | DSH overlay |
|---|---|---|---|
| normal run | Orca Flash 1214 `orca/orcacyber-flash-1214` | `pricing.orca-flash.json` | `worker/model-orca-flash.patch.yml` |
| Elite run (`run.premium === true` / `run.requestedModel` contains `ultra`) | Orca Ultra `orca/orcacyber-ultra-1.0` | `pricing.orca-ultra.json` | `worker/model-orca-ultra.patch.yml` |
| no OrcaRouter key | `HMW_SCAN_MODEL` / `HMW_SCAN_PROVIDER` fallback (DeepSeek) | `DSH_PRICING_FILE` | none |

The normal-run Flash model is the 14 December 2026 build (`orca/orcacyber-flash-1214`, DeepSeek V4.1 Flash 1214). Its list prices are twice the old Flash 1.0 rates: $1.60 input, $3.20 output, $0.30 cache read per 1M (checked 2026-12-16), so the same internal budget buys about half the tokens of a Flash 1.0 run. `pricing.orca-flash.json` carries those rates and `worker/scan-adapter.mjs` reports the model; the portal's `ai-costs.ts` has both Flash 1214 (current) and Flash 1.0 (historic runs).

The two overlays are in the checkout and are passed with `dsh --patch <file>` for the run:
`scan-adapter.mjs` sets `DSH_EXTRA_PATCHES` to the chosen absolute path before `startScan`, and
`dsh-runtime.mjs` appends `--patch` to the DSH command line on both platforms. They define the
OrcaRouter provider (`apiKeyEnv: ORCAROUTER_API_KEY`) and `agent-default-model`; the Ultra overlay
omits `reasoningEffort`, which Ultra does not support. The adapter also switches the runner's cost
meter with `setPricingFile()`, so each run is metered with its own price table. The portal gives a
worker one active run at a time, so this is a per-run switch in one long-lived worker process.

**The OrcaRouter key is all the host needs.** Store it in the DSH home the worker uses and restart
the worker:

```bash
cd /opt/hackmywebsite
ORCAROUTER_API_KEY='sk-...' bash scripts/worker-set-orca.sh
```

The script stores the key in `~/.dsh/.credentials.yaml` (mode 600) and, when that home exists, in
`/var/lib/hmw/.dsh/.credentials.yaml`, so both the tmux worker and the systemd unit find it. It
does **not** install the Orca profile any more: the per-run `--patch` overlay supplies the provider
and model, so there is nothing to set up front and no Ultra host variant to configure. Re-run it
idempotently to rotate the key.

`HMW_SCAN_MODEL` / `HMW_SCAN_PROVIDER` are now only the fallback default (used when no OrcaRouter
key is configured); leave the production values out of `/etc/hmw/worker.env` or keep them as the
DeepSeek fallback. `DSH_PRICING_FILE` is likewise only the fallback price table. For a normal run
the worker uses Flash and for an Elite run Ultra automatically from `run.premium` — there is no
`--model` / `--pricing` flag to pass and no DSH smoke test needed for the switch.

## Zero Data Retention at OrcaRouter, and what the worker itself keeps

OrcaRouter's default for every workspace is that prompt and response **bodies are not logged**
unless the workspace owner turns request logging on in the console; only billing and security
metadata is kept. A **Zero Data Retention agreement** is stronger: it is a per-workspace grant
backed by an executed DPA, logging cannot be turned on, traffic goes only to zero-retention
upstreams (no fallback), and every response carries `X-Orca-ZDR: active`.

Status on 2026-12-17: the workspace of the `live` key (`workspace_id` 286893) has **no ZDR grant
yet** - the header is absent. ZDR cannot be turned on from code or with an API key: it is not a
console toggle and there is no per-request switch. The workspace owner signs the DPA under
**Compliance -> Data Processing Agreement -> Review and sign** in the OrcaRouter console (the
agreement shows `Awaiting countersignature` until OrcaRouter signs, then `Executed`), and asks the
OrcaRouter account manager to enable ZDR. Once granted, the console shows `Zero Data Retention -
Active` and nothing changes in the worker. Check it, and record the proof, with:

```bash
cd /opt/hackmywebsite
node scripts/orca-zdr-check.mjs      # exit 0: X-Orca-ZDR: active; exit 2: header missing
```

That makes one tiny request to `orca/orcacyber-flash-1214` and prints the `X-Orca-ZDR` header (and
the workspace id). Under ZDR a model with no zero-retention route fails closed with
`503 model_not_found` (never a fallback to a non-ZDR upstream); the OrcaRouter model catalogue
marks which models have one.

**Our own worker must not keep the bodies either.** ZDR covers OrcaRouter and the upstream, not
the worker. Every `dsh` agent call writes a persisted transcript under the worker's `DSH_HOME`
(`/var/lib/hmw/.dsh`: `sessions/<project>/session-<id>/session.v4.jsonl.zstd`, a session row in
`storages/session_projcache/sessions/` and attachments) with the prompts, the model's answers and
the tool output, including what the target answered. The runner resumes the same session between
phases of one run, so it is kept during the run; when the run ends the worker removes the run's
transcripts (`pruneDshSessions()` in `scan_retention.mjs`, called in the run's `finally` block),
and at startup and every half hour it removes anything a crash or a killed run left (during a run
only transcripts older than that run). `node dsh-retention-selftest.mjs` checks that. Transcripts
from manual benchmark runs in `/home/hmw/.dsh` are not touched by the worker: prune them by hand
with `node -e "import('./scan_retention.mjs').then(m => console.log(m.pruneDshSessions({ home: '/home/hmw/.dsh' })))"`
from `/opt/hackmywebsite`.

## Requirements if the spike passes

- Ubuntu 24.04 LTS
- Node.js 24.9 or newer
- 8 vCPU, 16 GB RAM for one active full-tier (ten-lane) run; 4 vCPU / 8 GB only for core/standard tiers with monitoring
- Chromium/Chrome and Playwright dependencies
- nuclei and templates
- `verify_claims.mjs`, `overseer-selftest.mjs` and the report pipeline scripts in the checkout
- `node overseer-selftest.mjs` and `node swarm-gate-selftest.mjs` = 0 failed, and the two-gate pipeline verified on a fixture
- outbound HTTPS only
- WireGuard to the egress gateway
- worker token and run directory
- no database, customer sessions, Stripe secret or report private key
- no production `--force`/`--allow-unverified` path

A single DigitalOcean droplet could host the worker if CPU and RAM allow. Keep the web app and worker on separate droplets for isolation.

## Recommendation

Run the Linux spike before buying more Windows capacity. If headless DSH and the scan tools pass the controlled lab test, the Linux port removes the Windows VM from the critical path.

Until then, keep the Windows worker as the supported path.

## Related docs

- `docs/COMPUTE-DECISION.md`
- `docs/WINDOWS-VM.md`
- `docs/WORKER-API.md`
- `docs/OVERSEER.md`
- `docs/VERIFICATION.md`
- `docs/LINUX-SERVER-TODO.md`
- `worker/README.md`
