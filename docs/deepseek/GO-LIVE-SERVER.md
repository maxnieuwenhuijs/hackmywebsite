# DeepSeek go-live runbook - portal on the LeaseWeb server

Status: 2026-12-06. This is the **DeepSeek version** of the go-live instructions. It complements, and does not replace, the app contract in [`deploy/README.md`](../../deploy/README.md) and the server checklist in [`docs/LINUX-SERVER-TODO.md`](../LINUX-SERVER-TODO.md). Where this file and those disagree about the application, the app and `deploy/README.md` win; where they disagree about tomorrow's launch scope, this file wins.

Goal for tomorrow: the portal is publicly reachable over HTTPS with a working admin sign-in and second factor. **No paid scans and no scan traffic tomorrow.** The real scanner adapter is still a stand-in (open point S1 in [`docs/SIMULATION-OPEN-DECISIONS.md`](../SIMULATION-OPEN-DECISIONS.md)), so the portal is launched as a public **preview**, not as a paid scanning service.

Related: [`DEPLOY-DAY-CHECKLIST.md`](DEPLOY-DAY-CHECKLIST.md), [`deploy/README.md`](../../deploy/README.md), [`docs/EGRESS-PLAN.md`](../EGRESS-PLAN.md), [`docs/ABUSE-RESPONSE.md`](../ABUSE-RESPONSE.md), [`docs/PROVIDER-AUP-LEASEWEB.md`](../PROVIDER-AUP-LEASEWEB.md).

## 0. Scope of tomorrow's launch

**Goes live**

- The Next.js web app, MariaDB and Caddy from `deploy/docker-compose.yml`.
- Public HTTPS on the chosen domain, the homepage, `/abuse`, `/.well-known/security.txt` and `/api/health`.
- Magic-link sign-in through Resend, customer accounts, domain verification (the proofs themselves, no scan).
- The staff console with mandatory TOTP second factor.
- Daily database backups and the report/authorization volume backup procedure.

**Stays off**

- **Payments.** Leave `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` empty; checkout stays hidden. No customer can pay for a scan that cannot run.
- **Scan runs.** No worker is registered; the mock worker cannot start on a non-local deployment (`DEMO_MODE` is ignored outside local). `/admin/workers` and `/admin/egress` stay empty.
- **Scan egress.** No rDNS/PTR, no /28, no measured source address yet.

If the owner wants a paid launch tomorrow, stop: finish S1 (real scanner), S2 (measured IP + request log) and the abuse desk first. A paid run against a stand-in is a refund case, not a launch.

## 1. Host facts and assumptions

Confirm these against the LeaseWeb order/handover mail before starting:

| Item | Expected | Notes |
|---|---|---|
| Server | Dell R730XD, 2x Intel Xeon E5-2620v4 (16 cores / 32 threads), 32 GB RAM, 2x 480 GB SSD RAID 1 | The portal needs only 2 vCPU / 4 GB; this host is deliberately larger because it can later host heavier work, but the worker stays separate for now. |
| Location | Amsterdam | Good latency for NL/EU customers. |
| OS | **Ubuntu 24.04 LTS** | Do not take a Windows install; the portal stack is Linux. |
| Network | 1 Gbps, 30 TB metered, 1 IPv4 | No extra IP/unmetered/private network needed for the portal. |
| Access | root password or SSH key from LeaseWeb, IPv4 address | Change the password on first login; the portal user is `hmw`, root login is disabled after key access works. |
| Disk layout | RAID 1 confirmed in the configurator or after install | If the order has "No RAID", create a software mirror (`mdadm`) or accept a rebuild plan; note it. |
| Domain | e.g. `hackmywebsite.ai` or `app.hackmywebsite.ai` | `DOMAIN`, `AUTH_URL` and `NEXT_PUBLIC_APP_URL` must match exactly. |

Recommended hostnames:

- **`hackmywebsite.ai`** if the apex is free and the portal is the public site.
- **`app.hackmywebsite.ai`** if the apex will later hold a marketing site on another host. The Caddyfile serves exactly `{$DOMAIN}`; add a `www` redirect later.

Use DNS-only at the registrar (no Cloudflare proxy) for the first deploy. If a CDN is put in front later, set `TRUSTED_PROXY_HOPS=2` and configure Caddy's trusted proxies first.

## 2. Day 0 - do this today

- [ ] Confirm the LeaseWeb handover: IPv4, root password, OS = Ubuntu 24.04, RAID 1. Ask LeaseWeb support for **rDNS/PTR** `scan01.hackmywebsite.ai` now, even though no scan traffic runs tomorrow.
- [ ] Create the DNS A record for the chosen `DOMAIN` -> server IPv4, TTL 300. Check with `Resolve-DnsName <domain>` (Windows) or `dig +short <domain>` (Linux).
- [ ] Start Resend domain verification now: add the domain in Resend and publish the DKIM/SPF records it gives you. Propagation can take longer than the deploy.
- [ ] Create/locate the `abuse@hackmywebsite.ai` mailbox; confirm someone watches it.
- [ ] Generate secrets and store them in the password manager:
  - `MARIADB_ROOT_PASSWORD`, `MARIADB_PASSWORD`
  - `AUTH_SECRET`
  - `WORKER_TOKEN_PEPPER`
  - `DELIVERY_CODE_PEPPER`
  - `CRON_SECRET`
  - Use `openssl rand -base64 48` for each (at least 32 characters; the peppers and cron secret must be 16+ and not the placeholder).
- [ ] Prepare the GitHub access method for the private repo: a deploy key or a fine-grained token with read access.
- [ ] Optional: Stripe **test** keys if you want to test the checkout UI tomorrow; keep live keys out.

## 3. Day 1 - phase by phase

Times are realistic for one person on a fresh server.

### Phase 1 - Access and hardening (20-30 min)

Log in as root from the workstation:

```powershell
ssh root@<SERVER_IP>
```

On the server:

```bash
adduser hmw
usermod -aG sudo hmw
# copy the workstation key; run this from the workstation in a second terminal:
# ssh-copy-id hmw@<SERVER_IP>
```

Test `ssh hmw@<SERVER_IP>` in a second terminal **before** closing root. Then harden:

```bash
sudo tee /etc/ssh/sshd_config.d/99-hmw.conf >/dev/null <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
EOF
sudo systemctl reload ssh
```

Keep the root session open until the `hmw` key login works. Then:

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y ufw fail2ban unattended-upgrades ca-certificates curl gnupg git
sudo timedatectl set-timezone UTC
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw --force enable
sudo systemctl enable --now fail2ban
sudo dpkg-reconfigure -plow unattended-upgrades   # choose Yes
```

Swap for safety (32 GB makes this optional; 4 GB is enough):

```bash
sudo fallocate -l 4G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

Docker Engine + Compose plugin (official repository):

```bash
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | \
  sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker hmw
```

Log the `hmw` user out and back in so the group applies. Optional log rotation:

```bash
sudo tee /etc/docker/daemon.json >/dev/null <<'EOF'
{ "log-driver": "json-file", "log-opts": { "max-size": "50m", "max-file": "3" } }
EOF
sudo systemctl restart docker
```

Expected: `docker run --rm hello-world` succeeds as `hmw`, `sudo ufw status` shows 22/80/443 only.

### Phase 2 - Clone the repository (10 min)

```bash
sudo mkdir -p /opt/hackmywebsite
sudo chown hmw:hmw /opt/hackmywebsite
git clone https://github.com/maxnieuwenhuijs/hackmywebsite.git /opt/hackmywebsite
cd /opt/hackmywebsite
git rev-parse --short HEAD   # record this commit in the deploy record
```

For a private repository, use a deploy key:

```bash
ssh-keygen -t ed25519 -C "hmw-deploy" -f ~/.ssh/hmw_deploy -N ""
cat ~/.ssh/hmw_deploy.pub   # add as a read-only deploy key in GitHub
GIT_SSH_COMMAND='ssh -i ~/.ssh/hmw_deploy' git clone git@github.com:maxnieuwenhuijs/hackmywebsite.git /opt/hackmywebsite
```

Expected: `deploy/`, `apps/web/`, `worker/`, `docs/` are present.

### Phase 3 - Configure the environment (20-30 min)

```bash
cd /opt/hackmywebsite/deploy
cp .env.production.example .env.production
chmod 600 .env.production
nano .env.production
```

Fill these values; leave the rest at the template defaults. Comments in the template explain each key.

| Key | Value for tomorrow |
|---|---|
| `DOMAIN` | `hackmywebsite.ai` (or `app.hackmywebsite.ai`) |
| `MARIADB_ROOT_PASSWORD` | generated secret |
| `MARIADB_DATABASE` | `hmw` |
| `MARIADB_USER` | `hmw` |
| `MARIADB_PASSWORD` | generated secret |
| `DATABASE_URL` | `mysql://hmw:<same MARIADB_PASSWORD>@db:3306/hmw` |
| `AUTH_SECRET` | generated secret |
| `AUTH_URL` | `https://<DOMAIN>` exactly |
| `NEXT_PUBLIC_APP_URL` | `https://<DOMAIN>` exactly |
| `ADMIN_EMAILS` | the owner's real mailbox (works with Resend) |
| `OPS_EMAILS` / `SUPPORT_EMAILS` | empty for tomorrow; add later |
| `ALLOW_DEV_*`, `DEMO_MODE`, `RATE_LIMIT_DISABLED` | `0` |
| `RESEND_API_KEY` | real key after the domain is verified |
| `EMAIL_FROM` | `hackmywebsite.ai <no-reply@hackmywebsite.ai>` (must be a verified Resend sender) |
| `SUPPORT_EMAIL` | `info@hackmywebsite.ai` (the one address a customer is given, the same as on the site) |
| `RESEND_WEBHOOK_SECRET` | set after registering the webhook (see Phase 6) |
| `CRON_SECRET` | generated secret |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | **empty** for tomorrow |
| `ABUSE_EMAIL` | `abuse@hackmywebsite.ai` (mailbox live) |
| `ABUSE_PHONE` | optional |
| `ABUSE_OFFICER_NAME` | the name staff use in abuse replies |
| `WORKER_TOKEN_PEPPER` | generated secret |
| `DELIVERY_CODE_PEPPER` | generated secret |
| `TRUSTED_PROXY_HOPS` | `1` |

Check that no placeholders remain:

```bash
grep -nE 'replace-with|example\.com|you@example\.com' .env.production || echo "no placeholders"
```

Expected: only real values. Do not continue with a placeholder.

> Do not commit `.env.production`; `deploy/.gitignore` excludes it. Keep a copy in the password manager, not in Git.

### Phase 4 - Start the stack (20-40 min)

```bash
cd /opt/hackmywebsite/deploy
docker compose --env-file .env.production up -d --build
docker compose --env-file .env.production ps
```

Expected: `db`, `migrate` (exits 0), `web` (healthy) and `caddy` (running); first build takes several minutes.

Watch the first start:

```bash
docker compose --env-file .env.production logs -f web
```

Wait for the app's start log and health. Then:

```bash
curl -fsS http://127.0.0.1/api/health || true   # Caddy is the only public listener
curl -fsS https://<DOMAIN>/api/health
```

Expected: HTTP 200. If TLS fails, see Troubleshooting.

Check that only 80/443 are published:

```bash
sudo ss -tlnp | grep -E ':(80|443|3000|3306)\b'
docker compose --env-file .env.production ps
```

Expected: Caddy on 80/443; **no** host listener on 3000 or 3306.

### Phase 5 - First admin and second factor (10-15 min)

1. Open `https://<DOMAIN>/login` and sign in with the `ADMIN_EMAILS` address.
2. The magic link is mailed by Resend. If it does not arrive, fix mail first (Phase 6); without mail there is no sign-in.
3. The console forces TOTP setup. Use an authenticator app; store the ten recovery codes offline.
4. Confirm `/admin` loads, `/admin/workers` is empty and `/admin/egress` is empty.
5. Optional: add `OPS_EMAILS`/`SUPPORT_EMAILS` later; every staff member sets up 2FA.

Expected: the owner is the first admin; nobody can enter `/admin` without a second factor.

### Phase 6 - Mail, webhooks and smoke tests (15-20 min)

1. Resend: verify the sending domain and set `RESEND_API_KEY`/`EMAIL_FROM`; restart web if you changed env:
   `docker compose --env-file .env.production up -d web`.
2. Register the Resend webhook `https://<DOMAIN>/api/webhooks/resend` for `email.bounced`, `email.complained`, `email.failed`; put its `whsec_...` in `RESEND_WEBHOOK_SECRET` and restart web.
3. `/admin/email` -> "Send me a test mail" and confirm delivery.
4. Stripe: leave empty tomorrow. If test keys were set, register the webhook `https://<DOMAIN>/api/webhooks/stripe` with the full event list in `deploy/README.md` (including `invoice.finalized`, `invoice.paid`, `credit_note.created`), test one checkout with a test card, then remove the keys for the public preview unless you want the test-mode checkout visible.
5. Public smoke tests:
   - `https://<DOMAIN>/` returns the homepage.
   - `https://<DOMAIN>/abuse` and `https://<DOMAIN>/.well-known/security.txt` return 200 and show `abuse@hackmywebsite.ai`.
   - Sign-up/sign-in works end to end with a second mailbox; a customer sees an empty dashboard and cannot queue a scan (no worker).
   - `/admin` requires 2FA.

### Phase 7 - Backups and monitoring (20-30 min)

Database dump daily:

```bash
cd /opt/hackmywebsite/deploy
chmod +x backup-db.sh
./backup-db.sh
ls -lh backups/
```

Add a cron entry for the `hmw` user (`crontab -e`):

```cron
15 3 * * * cd /opt/hackmywebsite/deploy && ./backup-db.sh >> /var/log/hmw-backup.log 2>&1
```

The report and authorization volumes are not in the database dump. Back them up weekly (test the command first):

```bash
cd /opt/hackmywebsite/deploy
mkdir -p backups
docker compose --env-file .env.production exec -T web \
  tar -czf - -C /app/data reports authorizations \
  > "backups/hmw-files-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
```

Store backups off the server (LeaseWeb object storage, rsync to another host, or an encrypted cloud bucket). A backup on the same disk is not a backup. Test a restore on a staging host before you need it.

Monitoring minimum for tomorrow: an external HTTPS monitor on `https://<DOMAIN>/api/health` and a disk-space check (`df -h`). Docker restart policies are `unless-stopped`.

### Phase 8 - Record the deployment (5 min)

Write `/opt/hackmywebsite/DEPLOY-RECORD.md` (not secret) with:

- date/time, commit hash, domain, server IP;
- where `.env.production` and its secrets live (password manager reference, not the values);
- backup paths and the restore command;
- what is **off** (Stripe, worker, egress) and why;
- the next gate (S1 real scanner) and owner sign-off.

## 4. Launch gates - do not cross these tomorrow

| Gate | State tomorrow | Consequence |
|---|---|---|
| Real scanner connected (S1) | Not done | No paid scans; do not enable Stripe live keys. |
| Linux/Windows worker validated with real adapter | Not done | No runs at all; mock is local-only. |
| Measured egress IP + request log (S2/D3) | Not done | Even a successful scan would be unverifiable for abuse. |
| Abuse desk live 24/7 | Mailbox only, no on-call | Do not send scan traffic. |
| Stripe live + VAT/accountant + invoice/credit-note test | Not done | Checkout stays off. |
| Backup restore tested | Not yet | Launch can proceed as preview, but no paid data. |

The portal going public as a preview is compatible with these gates. Selling a scan is not.

**Known test status (from the Claude livegang note, 2026-12-06).** Unit tests passed 445/445. API tests: 532 pass, 7 fail. E2E: 84 pass, 2 fail. The failures are around the clean-result credit and invoice area after a late money-rule change. The preview is not blocked by them because payments stay off, but do not enable Stripe or serve a paid customer until those tests pass.

## 5. Troubleshooting

**Caddy cannot get a certificate**

- `docker compose logs caddy`; check DNS resolves to this server (`dig +short <DOMAIN>`), ports 80/443 are open, no other service is on 80/443.
- If a proxy/CDN is involved, set it to DNS-only or configure `TRUSTED_PROXY_HOPS=2` and Caddy trusted proxies.

**No magic-link mail**

- `docker compose logs web` for Resend errors; check the domain is verified, `EMAIL_FROM` is on it and `RESEND_API_KEY` is set.
- Without mail nobody can sign in; fix mail before anything else.

**Web unhealthy / migration failed**

- `docker compose logs migrate web db`; check `DATABASE_URL`'s password matches `MARIADB_PASSWORD`, and `db` is healthy.
- Migrations are forward-only; take a database dump before retrying a destructive change.

**Port 3000 or 3306 is reachable**

- Do not proceed. The app trusts `x-forwarded-for`; remove any published port and keep only Caddy's 80/443. Docker publishes past UFW.

**Disk filling**

- `docker system df`; reports and authorizations live in Docker volumes. Check `backups/` and logs; add retention before it fills.

## 6. Rollback and updates

Before every update: `./backup-db.sh`. Then:

```bash
cd /opt/hackmywebsite
git pull
cd deploy
docker compose --env-file .env.production up -d --build
```

Rollback of code: check out the previous commit and rebuild. Rollback of a migration: restore the database dump taken before the update. Do not hand-edit the database.

## 7. After tomorrow

1. Register the worker only after the real adapter and measured egress exist (`/admin/workers` and `/admin/egress`).
2. Request/confirm rDNS/PTR and the egress range; publish it on `/abuse`.
3. Run the first authorized test scan against a controlled domain; verify measured IP, request log, report gate and abuse reply.
4. Stripe live keys only after the accountant confirms VAT and one invoice + credit note are tested.
5. Add `OPS_EMAILS`/`SUPPORT_EMAILS`, an external uptime monitor, offsite backups and a restore drill.
6. Rotate `AUTH_SECRET` only with a planned 2FA reset; rotate worker/delivery peppers only with a planned reset of the affected codes.

## 8. If you actually meant the scan worker

Do not deploy the worker tomorrow expecting scans. `worker/worker.mjs` still runs the stand-in adapter; the real scanner is open point S1. Deploying it now gives a worker that claims runs and sends no traffic; the portal correctly refuses mock runs on a non-local deployment. Read [`docs/SIMULATION-OPEN-DECISIONS.md`](../SIMULATION-OPEN-DECISIONS.md) (S1/S2) and [`docs/LINUX-WORKER.md`](../LINUX-WORKER.md) first. The portal host above is not the scan worker; keep them separate.
