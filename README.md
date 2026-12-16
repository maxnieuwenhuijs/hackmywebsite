# hackmywebsite.ai

Authorized security assessments with a branded customer portal, an admin area and sealed report delivery.

This repository contains the web portal, worker API, report pipeline, deployment configuration and the setup plan for a Linux worker with DeepSeek Harness.

## Start here

- [Complete instruction set](INSTRUCTIONS.md)
- [Overseer and the proof law](docs/OVERSEER.md)
- [Second-opinion verification](docs/VERIFICATION.md)
- [Launch TODO](docs/TODO.md)
- [Canonical build plan](docs/HOSTING-PLAN.md)
- [Linux server TODO](docs/LINUX-SERVER-TODO.md)
- [Worker API](docs/WORKER-API.md)
- [Deployment guide](deploy/README.md)

## What is included

- Next.js 16 customer portal and admin area
- Wallet, domain verification and assessment queue
- Worker API with token auth, leases and encrypted upload
- Sealed report delivery with a browser-held passphrase
- In-run Overseer gate over up to ten specialist lanes: every high and critical claim is re-proved before it can reach the report
- Mandatory second-opinion verification before any report is published
- Budget advice agent near the top of scan reports
- Translated reports for Dutch, English, German, French, Spanish, Portuguese, Italian and Chinese
- Download the complete HTML report as one file or download a PDF
- Context from the customer's previous report for swarm reruns (opened or uploaded in their own browser; nothing of it is kept)
- DSH launcher for Windows desktop and Linux headless
- Local scan runner and a budget-tiered swarm of up to ten specialist lanes plus the Overseer
- Docker, Compose, Caddy and migration configuration
- Local lab applications for controlled testing

## Quick local start

```powershell
cd apps/web
Copy-Item .env.example .env.local
docker compose up -d db
npm install
npx prisma migrate deploy
npx prisma generate
npm run db:seed
npm run dev -- -p 3123
```

Open `http://localhost:3123`.

Local seed accounts:

```text
admin@hackmywebsite.test
demo@hackmywebsite.test
```

## Scan report pipeline

The local scanner pipeline is:

```text
evidence_build.mjs -> verify_claims.mjs -> report_ai.mjs -> verify_claims.mjs --copy -> advisor.mjs -> report_kit_build.mjs -> report-kit/bundle.mjs
```

`verify_claims.mjs` writes `verification.json` and `verification.md` per scan. The claims phase is advisory input for the report writer; the copy phase is blocking. No report is published without a passing copy-phase verdict for the requested language, and the builder only renders HMW flags that were actually returned by the target. `--force` exists for internal rebuilds only. See [Second-opinion verification](docs/VERIFICATION.md).

The swarm has its own in-run gate before this pipeline: the Overseer re-proves every high and critical claim, and only `PROVEN` or `PARTIAL` findings reach `findings.json`. The roster scales with the budget, from three core lanes up to ten specialist lanes (see `INSTRUCTIONS.md` section 7.6), and the Overseer runs on every tier. A report needs both gates: the in-run Overseer and the deterministic claims/copy verification. See [Overseer and the proof law](docs/OVERSEER.md).

The budget advice is written to `advice.json` and rendered near the top of the report. A rerun gets context only when the customer takes it out of their previous report in the browser on the new-test form (`report_context.mjs`); the worker keeps no context of earlier runs.

## Security and privacy

This is a security product. Do not commit:

- customer evidence
- scan output
- access tokens, API keys or credentials
- Stripe or Resend secrets
- report private keys
- personal data

`scans/`, runtime data and environment files are excluded by `.gitignore`.

Only scan targets for which you have explicit written authorization. Provider AUP approval is required for the worker egress host.

Every claim in a customer report must be independently reproduced. A HMW test flag that the scan agent writes itself, client code, a board note or another agent's word is never proof: the in-run Overseer and the deterministic verifier both exist to keep unsupported claims out of a report.

## Status

The SaaS foundation and local sealed-report flow work. The production worker adapter, live egress and production credentials are still outstanding. See `docs/TODO.md`.
