# Linux server TODO: worker with DeepSeek Harness

Status: planning and partial validation. The Linux headless DSH path is smoke-tested. A full Chromium, nuclei and controlled scan still has to pass before Linux replaces the Windows worker. Since 2026-11-13 the worker must also run the **ten-lane swarm with the in-run Overseer** and the **deterministic two-gate report pipeline**; see `docs/HOSTING-PLAN.md` section 17, `docs/OVERSEER.md` and `docs/VERIFICATION.md`.

## First use: portal go-live on the LeaseWeb server (2026-12-07)

The first workload on the ordered LeaseWeb server is **not the worker**: it hosts the portal stack (Next.js web + MariaDB + Caddy) as a public preview. The worker stays a separate host until the real scan adapter, measured source address and request log are finished.

- Server expectation: Dell R730XD, 2x Xeon E5-2620v4 (16 cores / 32 threads), 32 GB RAM, 2x 480 GB SSD RAID 1, 1 Gbps, 30 TB, Amsterdam, Ubuntu 24.04, 1 IPv4.
- Go-live runbook (DeepSeek version): [`docs/deepseek/GO-LIVE-SERVER.md`](deepseek/GO-LIVE-SERVER.md).
- Deploy-day checklist: [`docs/deepseek/DEPLOY-DAY-CHECKLIST.md`](deepseek/DEPLOY-DAY-CHECKLIST.md).
- Launch scope tomorrow: portal preview only; **Stripe empty, no worker, no scan traffic** until S1/S2 and the abuse desk are done.
- The provider/worker checks in this document still apply before any scan traffic; they are not satisfied by the portal deploy.

Related docs:

- [Linux worker feasibility](LINUX-WORKER.md)
- [Worker API](WORKER-API.md)
- [Worker client](../worker/README.md)
- [Overseer gate](OVERSEER.md)
- [Verification gate](VERIFICATION.md)
- [Hosted launch plan, section 17](HOSTING-PLAN.md#17-implementation-update-2026-11-13-ten-lane-swarm-and-the-two-gate-report-pipeline)
- [Launch TODO](TODO.md)

## 1. Choose the right provider first

Do not order a normal VPS for scanning unless the provider's binding policy permits authorized scanning and our legal/compliance basis is recorded (LeaseWeb: AUP 5.4(xv), 2026-12-02).

Required:

- [ ] Provider explicitly allows authorized vulnerability scanning and penetration testing
- [ ] No bespoke written confirmation available: record the binding-policy interpretation + legal sign-off instead ([`PROVIDER-AUP-LEASEWEB.md`](PROVIDER-AUP-LEASEWEB.md), 2026-12-02)
- [ ] Dedicated public IPv4, not CGNAT or a shared proxy pool
- [ ] Provider permits the planned outbound traffic
- [ ] Abuse contact and escalation process known
- [ ] Provider abuse deadline recorded (LeaseWeb: forwarded notices, typically 24h, sometimes shorter) and an on-call desk that can answer within it
- [ ] Provider abuse sender addresses monitored, including any sender from `leaseweb.com` (`noreply_abuse@nl.leaseweb.com`, `abusedesk@global.leaseweb.com`; examples may change) and no dedicated escalation contact assumed
- [ ] Provider policy reviewed and archived (LeaseWeb `LSWNL_B2B_V.1` -> [`PROVIDER-AUP-LEASEWEB.md`](PROVIDER-AUP-LEASEWEB.md))
- [ ] Abuse response runbook live and exercised ([`ABUSE-RESPONSE.md`](ABUSE-RESPONSE.md)); log retention 2 years per LeaseWeb C 12.3
- [ ] Location chosen for target latency

Candidate providers are tracked in the egress research. BinaryLane is the current verified example. LeaseWeb's policy has been reviewed (2026-12-02): compliance cannot confirm anything in writing because it is not contractually binding, the binding Policies permit authorized (not non-authorized) scanning, abuse notices arrive from several `leaseweb.com` addresses, rDNS/PTR is a plus, and there is no dedicated escalation contact. The policy-based acceptance and residual risk are recorded in [`PROVIDER-AUP-LEASEWEB.md`](PROVIDER-AUP-LEASEWEB.md). OVHcloud, Vultr and Linode/Akamai require their own confirmation.

## 2. Provision the worker VPS

Minimum for one concurrent scan:

- [ ] Ubuntu 24.04 LTS
- [ ] 4 to 8 vCPU
- [ ] 8 to 16 GB RAM
- [ ] 100 GB or more NVMe
- [ ] Dedicated public IPv4
- [ ] Inbound ports closed
- [ ] Outbound HTTPS allowed
- [ ] SSH key access
- [ ] Swap enabled if RAM is 8 GB or less
- [ ] Size for the new swarm: 8 vCPU / 16 GB for the full ten-lane tier, one active run per worker; 4 vCPU / 8 GB only for core/standard tiers with RAM and child-process monitoring
- [ ] Verify RAM headroom with 10 concurrent DSH child agents plus Chromium/nuclei (see `docs/HOSTING-PLAN.md` section 17.5)

Do not install the customer database, Stripe secret, portal sessions or customer report private keys on this worker.

## 3. Base hardening

- [ ] Create a non-root `hmw` user
- [ ] Add the deployment SSH key
- [ ] Disable password SSH login
- [ ] Disable direct root SSH login
- [ ] Enable unattended security updates
- [ ] Enable a host firewall
- [ ] Allow SSH only from the admin IP
- [ ] Deny all inbound ports except SSH
- [ ] Set the hostname and timezone
- [ ] Enable NTP
- [ ] Configure log rotation
- [ ] Confirm no database or customer secrets exist on the host

Example checks:

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow from <ADMIN_IP> to any port 22 proto tcp
sudo ufw enable
```

## 4. Install the runtime

On a clean host, `sudo bash scripts/install-worker-ubuntu.sh` does every step below (Node 24, DSH,
nuclei with templates, Chromium and Playwright dependencies, the worker user and the systemd unit)
and verifies them. The rest of this section stays as the manual reference.

- [ ] Install Node.js 24.9 or newer with a version manager
- [ ] Confirm `node --version` is 24.9+
- [ ] Install Git, curl, jq, unzip and build essentials
- [ ] Install Chromium or Chrome
- [ ] Install Playwright browser dependencies
- [ ] Install nuclei and update templates
- [ ] Install DeepSeek Harness CLI
- [ ] Confirm the checkout contains `verify_claims.mjs`, `overseer-selftest.mjs`, `swarm.mjs`, `report_ai.mjs`, `advisor.mjs`, `report_kit_build.mjs` and `report-kit/bundle.mjs`
- [ ] Run `node --check` on all scan/report scripts
- [ ] Run `node overseer-selftest.mjs` and `node swarm-gate-selftest.mjs` and expect 0 failed

Commands:

```bash
npm install -g @deepseek-ai/dsh --allow-scripts=@deepseek-ai/dsh-subprocess-local,koffi,node-pty,@google/genai,protobufjs
dsh --version
```

Install browser dependencies:

```bash
npx playwright install --with-deps chromium
```

Install nuclei:

```bash
go install -v github.com/projectdiscovery/nuclei/v3/cmd/nuclei@latest
nuclei -update-templates
```

If Go is not available, use the official nuclei release binary and verify the checksum.

## 5. Configure DeepSeek and DSH

- [ ] Create a dedicated DeepSeek API key for this worker
- [ ] Do not put the key in the repository
- [ ] Add it to `/etc/hmw/worker.env` with mode `600`
- [ ] Set `DEEPSEEK_API_KEY`
- [ ] Set `DSH_HOME` to a worker-owned directory
- [ ] Verify the model list is reachable
- [ ] Confirm the key has a spend limit
- [ ] Keep the two-gate report pipeline and the 85%/15% exploration/Overseer split fixed in the worker environment
- [ ] Confirm there is no production `--force`/`--allow-unverified` path
- [ ] Tune the DeepSeek rate/spend limits for up to ten concurrent agents plus the Overseer

```bash
sudo install -d -m 700 -o hmw -g hmw /etc/hmw
sudo install -m 600 -o hmw -g hmw /dev/null /etc/hmw/worker.env
```

Example:

```env
DEEPSEEK_API_KEY=replace-me
DSH_HOME=/home/hmw/.dsh
HMW_WEB_URL=https://app.example.com
HMW_WORKER_TOKEN=replace-me
HMW_RUNS_DIR=/home/hmw/runs
```

## 6. Check out the code and install

- [ ] Clone the repository
- [ ] Check out the intended release commit
- [ ] Run `node --check` on the worker and report scripts
- [ ] Confirm `verify_claims.mjs`, `overseer-selftest.mjs`, `swarm.mjs` and the report pipeline scripts are present and executable
- [ ] Run `node overseer-selftest.mjs` and `node swarm-gate-selftest.mjs` (expect 0 failed)
- [ ] Run the two-gate report pipeline on a fixture scan (`evidence_build -> verify_claims -> report_ai -> verify_claims --copy --lang -> advisor -> report_kit_build -> bundle`)
- [ ] Confirm a blocked fixture fails the copy phase and the builder refuses without `--force`
- [ ] Install only the dependencies required by the worker

The worker does not need the Next.js database connection.

## 7. Add the worker to the portal

- [ ] Generate a unique worker token
- [ ] Store only its hash in the `Worker` table
- [ ] Use the same `WORKER_TOKEN_PEPPER` as the portal
- [ ] Set the worker name
- [ ] Confirm the worker appears in `/admin/workers`
- [ ] Send the plaintext token only to the worker host

Current limitation: worker registration is manual. A production admin registration page is still needed.

## 8. Egress

- [ ] Decide one static IP or a routed `/28`
- [ ] If using WireGuard, create the peer and keys
- [ ] Add the peer to the gateway
- [ ] Confirm the worker's outbound IP is the approved egress IP
- [ ] Set reverse DNS on the egress IP
- [ ] Publish an abuse contact
- [ ] Add the IP to the admin egress inventory
- [ ] Confirm the gateway fails closed

Check the exit IP:

```bash
curl -fsS https://ifconfig.me
```

## 9. Smoke tests

- [ ] `dsh --version`
- [ ] `node scripts/linux-dsh-smoke.mjs`
- [ ] Run a read-only headless task
- [ ] Confirm the event stream uses `status`, `tool_call`, `tool_result` and `final`
- [ ] Confirm token usage appears on `step_end`
- [ ] Run a controlled scan against a local lab
- [ ] Confirm Chromium launches
- [ ] Confirm nuclei runs with a scoped target
- [ ] Confirm the worker can claim a queued run
- [ ] Confirm heartbeat and cancellation
- [ ] Confirm encrypted upload
- [ ] Confirm the portal decrypts the uploaded report
- [ ] `node overseer-selftest.mjs` and `node swarm-gate-selftest.mjs` on Linux → 0 failed
- [ ] Fixture scan: claims phase writes `verification.json`; copy phase blocks an overclaiming fixture (exit 1) and passes a clean one (exit 0)
- [ ] Builder refuses without a fresh passing copy audit; with an internal `--force` rebuild the report contains no unearned `HMW{...}`
- [ ] Full report pipeline runs in the Linux worker in the documented order
- [ ] Confirm `overseer.json`, `verification.json` and the dossier are only included inside the encrypted bundle, not uploaded raw

## 10. Run the worker as a service

Use systemd. Do not rely on an interactive terminal.

Create `/etc/systemd/system/hmw-worker.service`:

```ini
[Unit]
Description=hackmywebsite.ai scan worker
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=hmw
Group=hmw
WorkingDirectory=/opt/hackmywebsite
EnvironmentFile=/etc/hmw/worker.env
ExecStart=/usr/bin/node worker/worker.mjs
Restart=always
RestartSec=10
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/home/hmw/runs
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
```

- [ ] `systemctl daemon-reload`
- [ ] `systemctl enable --now hmw-worker`
- [ ] Check `systemctl status`
- [ ] Check journal logs
- [ ] Reboot and confirm the worker returns
- [ ] Confirm no secrets appear in logs

## 11. Full Linux validation

- [ ] Run a full swarm on a controlled lab target
- [ ] Compare findings with a Windows run
- [ ] Confirm the full ten-lane roster and the Overseer are active (`scan.json` `rosterTier`, `state.roster`, `state.overseer`)
- [ ] Confirm Overseer verdicts: PROVEN/PARTIAL/REJECTED counts, penalties/termination, dossier entry, and `findings.json` contains only approved findings
- [ ] Confirm the two-gate pipeline: an overclaimed fixture is blocked, a clean fixture publishes, stale content blocks
- [ ] Soak a full-tier run: 10 concurrent agents plus Chromium/nuclei; monitor RAM, CPU, child processes and DeepSeek rate limits
- [ ] Calibrate cost per step across roster tiers ($5 core, $20 standard/full edge, $500 full) against DeepSeek billing
- [ ] Confirm report quality and that unearned flags are masked outside the encrypted raw evidence
- [ ] Confirm the budget advisor works on Linux
- [ ] Confirm a rerun receives previous findings and advice
- [ ] Confirm cost per step is calibrated against DeepSeek billing
- [ ] Confirm Chromium does not leak or crash
- [ ] Confirm nuclei templates are current
- [ ] Confirm the worker stops at budget and cancellation
- [ ] Confirm there is no unverified/`--force` publish path in the worker

Do not switch production traffic to Linux until these pass.

## 12. Acceptance

- [ ] Worker has no database credentials
- [ ] Worker has no Stripe secret
- [ ] Worker has no customer report private key
- [ ] Egress IP is the approved IP
- [ ] All scans are within customer scope
- [ ] Report upload contains ciphertext only
- [ ] Plaintext report is deleted
- [ ] Service restarts automatically
- [ ] Lease recovery works
- [ ] Admin sees worker status and last heartbeat
- [ ] In-run Overseer produced a usable gate report; `findings.json` contains only Overseer-approved findings
- [ ] `verify_claims.mjs --copy` exits 0 for every published language
- [ ] `report_kit_build.mjs` builds without `--force`; unearned flags are masked and not presented as proof
- [ ] `verification.json`/`overseer.json` are uploaded only inside the encrypted bundle
- [ ] Any gate failure marks the run unverified/inconclusive for admin review instead of publishing
- [ ] Runbook and incident contact are current

## 13. Open questions

- [ ] Which provider is approved for the worker?
- [ ] One static IP or routed `/28`?
- [ ] Full Linux or Windows fallback for the first paid customer?
- [ ] Who owns the DeepSeek spend limit?
- [ ] Which Chromium version is pinned?
- [ ] Which nuclei template version is pinned?
- [ ] What is the target concurrency per worker (one full-tier run per worker initially)?
- [ ] Which roster tier should map to each production price band (core < $8, standard, full >= $18 for aggressive)?
- [ ] Keep the 85% exploration / 15% Overseer split fixed in pricing, or expose it as a product setting?
- [ ] What are the DeepSeek rate and spend limits for ten concurrent agents plus the Overseer?
- [ ] Should the portal surface `rosterTier`/`state.overseer` verdicts to customers or only to admins?
