# DeepSeek files - server go-live

This folder is the **DeepSeek-authored version** of the server go-live documentation for 2026-12-07. It is deliberately separate from the Claude/agent files so the owner can compare and choose; the application contract stays in [`deploy/README.md`](../../deploy/README.md).

| File | Use it when |
|---|---|
| [`DEPLOY-DAY-CHECKLIST.md`](DEPLOY-DAY-CHECKLIST.md) | Tomorrow, on the deploy day. One page, T-1 and T-0, with abort criteria and the definition of live. |
| [`GO-LIVE-SERVER.md`](GO-LIVE-SERVER.md) | Before and during the deploy. Full phase-by-phase runbook, environment table, commands, launch gates, troubleshooting and rollback. |
| [`ORCA-AGENTS-TEST.md`](ORCA-AGENTS-TEST.md) | On the new server, to test the scan agents through OrcaRouter. Includes the DSH profile template (`headless-orca.cordis.patch.yml`). |

## The decision this version records

Tomorrow the **portal** goes live on the LeaseWeb server as a **public preview**:

- web app + MariaDB + Caddy over HTTPS, magic-link sign-in, admin console with mandatory TOTP, abuse page, backups;
- **Stripe empty** - checkout stays hidden, nobody pays for a scan that cannot run;
- **no worker registered, no egress range, no scan traffic** - the real scanner adapter is still a stand-in (open point S1);
- the scan worker is a later, separate host, not part of tomorrow.

That scope is the only one that is honest with the current code. If the owner wants a paid launch, the real scanner (S1), measured source address and request log (S2/D3), the abuse desk and Stripe live + VAT/accountant must be finished first.

## Relationship to the other docs

- [`deploy/README.md`](../../deploy/README.md) is the application deployment contract: Compose stack, secrets, mail, Stripe, backups, updates. Read it for *what the app expects*.
- [`docs/LINUX-SERVER-TODO.md`](../LINUX-SERVER-TODO.md) tracks the worker/server procurement checklist.
- [`docs/SIMULATION-OPEN-DECISIONS.md`](../SIMULATION-OPEN-DECISIONS.md) S1/S2 explain why scans stay off.
- [`docs/PROVIDER-AUP-LEASEWEB.md`](../PROVIDER-AUP-LEASEWEB.md) and [`docs/ABUSE-RESPONSE.md`](../ABUSE-RESPONSE.md) cover the abuse side.

Where this folder and `deploy/README.md` disagree about the application, the app and `deploy/README.md` win. Where they disagree about tomorrow's launch scope, this folder wins.

## Keep it current

After the deploy, record the commit hash, domain, server IP, backup paths and what is off in `DEPLOY-RECORD.md` on the server. Update this folder when the next gate (real scanner / worker / Stripe live) is reached; do not silently widen the launch scope.
