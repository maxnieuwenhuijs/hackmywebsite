# DeepSeek deploy-day checklist - 2026-12-07

One page, ordered. Full detail and explanations: [`GO-LIVE-SERVER.md`](GO-LIVE-SERVER.md).

**Launch scope:** public portal preview over HTTPS, admin sign-in with 2FA, mail working, abuse page live. **Stripe empty, no worker, no scan traffic.**

## T-1 (today)

- [ ] LeaseWeb handover confirmed: IPv4, root password, Ubuntu 24.04, RAID 1, rDNS/PTR requested.
- [ ] DNS A record `<DOMAIN>` -> `<SERVER_IP>`, TTL 300. Verified with `Resolve-DnsName`/`dig`.
- [ ] Resend domain records published and verifying.
- [ ] `abuse@hackmywebsite.ai` mailbox live and watched.
- [ ] Secrets generated and stored offline: DB root, DB user, `AUTH_SECRET`, `WORKER_TOKEN_PEPPER`, `DELIVERY_CODE_PEPPER`, `CRON_SECRET`.
- [ ] GitHub read access ready (deploy key or token).
- [ ] This repository pushed; note the commit hash to deploy.

## T-0 (deploy morning)

| # | Action | Command / check | Expected | If it fails |
|---|---|---|---|---|
| 0 | Pre-flight | `ssh root@<IP>`, `lsb_release -a` | Ubuntu 24.04 | Stop; ask LeaseWeb |
| 1 | User + key | `adduser hmw`, `ssh-copy-id hmw@<IP>`, test new session | Key login works | Keep root session, fix key |
| 2 | Harden SSH | `PermitRootLogin no`, `PasswordAuthentication no`, reload ssh | `hmw` key login remains | Revert the drop-in |
| 3 | Firewall | `ufw allow OpenSSH/80/443`, `ufw enable` | `ufw status` = 22/80/443 | Do not proceed exposed |
| 4 | Updates + tools | `apt update && apt upgrade -y`, install ufw/fail2ban/git/curl/gnupg | No errors | Re-run; snapshot |
| 5 | Docker | official repo, install docker + compose plugin, `usermod -aG docker hmw` | `docker run --rm hello-world` | Re-login; check repo |
| 6 | Code | `git clone <repo> /opt/hackmywebsite` | `apps/web`, `deploy` present | Check deploy key/token |
| 7 | Secrets | `cp deploy/.env.production.example deploy/.env.production`, `chmod 600`, fill | `grep -E 'replace-with|example\.com'` = none | Stop; fill all |
| 8 | Start | `docker compose --env-file .env.production up -d --build` | `db` healthy, `migrate` exited 0, `web` healthy, `caddy` running | `docker compose logs` |
| 9 | TLS | `curl -fsS https://<DOMAIN>/api/health` | HTTP 200 | DNS/ports 80/443/Caddy logs |
| 10 | Ports | `ss -tlnp`, `docker compose ps` | only 80/443 public; no 3000/3306 | Remove published ports |
| 11 | Admin | `/login` with `ADMIN_EMAILS`, magic link | Signed in | Fix Resend/mail first |
| 12 | 2FA | Enroll TOTP, store 10 recovery codes offline | `/admin` opens after code | Do not skip |
| 13 | Mail | `/admin/email` -> test mail | Delivered | Check Resend domain/key |
| 14 | Resend webhook | register `/api/webhooks/resend`, set `RESEND_WEBHOOK_SECRET`, restart web | 200 test event | Without it bounces are not processed |
| 15 | Abuse page | `/abuse`, `/.well-known/security.txt` | 200, shows `abuse@hackmywebsite.ai` | Check env + restart |
| 16 | No scans | `/admin/workers`, `/admin/egress` | Both empty | Do not register a worker today |
| 17 | No payments | `/wallet` / checkout | Checkout hidden (Stripe empty) | Remove Stripe keys |
| 18 | Backups | `./backup-db.sh`, `ls -lh backups/`, install cron | Dump exists, cron installed | Do not launch without a dump |
| 19 | Volume backup | tar `/app/data/reports` + `/app/data/authorizations` | Archive created | Fix before any report exists |
| 20 | Record | write `DEPLOY-RECORD.md` (commit, domain, IP, secrets location, backups, what is off) | File exists | Do before sign-off |

## Abort criteria

Stop and fix before calling it live if any of these is true:

- `https://<DOMAIN>/api/health` is not 200, or the certificate is invalid.
- Port 3000 or 3306 is reachable from outside.
- No admin can sign in, or the admin console opens without a 2FA code.
- Resend cannot deliver the sign-in mail.
- Stripe is configured with live keys, or checkout is visible.
- A worker is registered, an egress range is active, or any scan run can be queued.
- The database dump or the volume backup cannot be created.

## Definition of live (tomorrow)

- [ ] `https://<DOMAIN>` loads over valid HTTPS.
- [ ] `https://<DOMAIN>/api/health` = 200.
- [ ] Admin signs in with magic link + TOTP; recovery codes stored offline.
- [ ] Test mail delivered; Resend webhook registered.
- [ ] `/abuse` and `/.well-known/security.txt` show the abuse contact.
- [ ] `/admin/workers` and `/admin/egress` empty; checkout hidden.
- [ ] `backup-db.sh` dump + volume archive exist; cron installed.
- [ ] `DEPLOY-RECORD.md` written and secrets stored offline.

## Post-launch (not tomorrow)

1. Real scanner (S1) and measured IP/request log (S2) before any scan traffic.
2. Worker registration, egress range, rDNS/PTR, first controlled test scan.
3. Stripe live keys only after VAT/accountant sign-off and an invoice + credit-note test.
4. Offsite backup copy and a restore drill; uptime monitor; staff roles.
