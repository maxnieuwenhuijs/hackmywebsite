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

- `swarm.mjs` now runs **ten specialist lanes** (mapper, frontend, api, cloud, authz, session, injector, logic, exploiter, chain) plus the in-run **Overseer** which independently re-proves claims and removes rejected/unaudited findings. Roster tiers depend on mode and budget: core 3 below $8, recon 6, standard 8, full 10 on aggressive runs from $18. Budget shares are dynamic: 85% of the run budget split by role weight, 15% reserved for the Overseer. Capacity: up to 10 concurrent agents and 64 agent attempts per run (`capacityFor`).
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
- [ ] Run `node overseer-selftest.mjs` on Linux (87 passed / 0 failed).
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

The script installs the **worker** host; the portal host needs only Docker and Compose. The nuclei
command in `prompts/pentest.md` is portable now: on Linux it runs `nuclei` from PATH with
`$HMW_NUCLEI_TEMPLATES`, and the legacy Windows path is kept for the current laptop worker.

## Requirements if the spike passes

- Ubuntu 24.04 LTS
- Node.js 24.9 or newer
- 8 vCPU, 16 GB RAM for one active full-tier (ten-lane) run; 4 vCPU / 8 GB only for core/standard tiers with monitoring
- Chromium/Chrome and Playwright dependencies
- nuclei and templates
- `verify_claims.mjs`, `overseer-selftest.mjs` and the report pipeline scripts in the checkout
- `node overseer-selftest.mjs` = 87/0 and the two-gate pipeline verified on a fixture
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
