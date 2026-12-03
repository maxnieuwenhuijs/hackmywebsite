# Simulation: the four open points, resolved

**What this file is.** A normative simulation of the end state after the owner's decisions. It is written so a coding agent (Claude) can implement one scenario at a time without re-litigating the product decisions. It is **not** a claim that all of this exists today: where the code differs, the code is incomplete or wrong.

**Source of the open points:** [`docs/PORTAL-QA.md`](PORTAL-QA.md) (open points 1, 2, 3, 4, 6, 9; questions A15, A16, A18, A20, D5, D23, S23, S37, S39) and the owner's screenshot summary of 2026-12-02.

## TL;DR for Claude (read this first)

- **S1:** real scan adapter connected; `engine=dsh`; mock runs are demo-only and can never be billed or delivered.
- **S2:** the source IP is **measured** on every heartbeat (mismatch stops the run); every run keeps a request log (JSONL) and the abuse ticket can export it.
- **S3:** staff 2FA; roles SUPPORT/OPS/ADMIN + second approver above EUR 100; staff-assisted deletion and address change; invoices/credit notes; team accounts post-launch.
- **S4:** role-mailbox codes go to **8 digits**, 10 wrong tries per domain per 24h, the method pauses for **15 minutes** (never a week), the signed-in owner has a separate quota, and DNS/file/meta stay available.
- Do **one scenario per task**. The detailed simulation and acceptance checks are below.

---

## 0. Rules for Claude

1. **The DECISION lines in this file are final for this simulation.** Implement them. Do not reopen them, do not ask the same question again, and do not propose a third alternative. Only the owner changes a decision.
2. **One scenario = one task = one branch/commit.** Never mix S1, S2, S3 and S4 in one change.
3. Each scenario has **ACCEPTANCE** checks. Run them, paste the exact output, and only then say it works. "Should work" is not a result.
4. If the current code contradicts a scenario, **stop and quote the conflict** (`file:line` + the contradictory scenario line). Do not silently invent new behaviour and do not rewrite the scenario.
5. **OUT OF SCOPE is binding.** Do not implement future items while doing a launch item.
6. Use the existing test commands (section 5). Do not add frameworks or new services.
7. Match the **user-visible strings and states** in the simulations exactly. They are what the owner and the customer will see.

## 1. Facts this simulation builds on

- Portal: Next.js 16 in `apps/web`, local `http://localhost:3123`; worker: `worker/worker.mjs`, mock adapter behind `runScan()`.
- Source address: the worker sends `egressIp` (from `HMW_EGRESS_IP`) on each heartbeat; `apps/web/src/lib/worker-service.ts` > `heartbeatRun` already stops a run when it does not match the assigned address. There is **no request log** per run yet.
- Auth: magic link only; roles are `ADMIN | USER`; staff are the `ADMIN_EMAILS` list; there is no second factor, no account deletion, no address change, no team account.
- Billing: wallet, payments, ledger; no invoice or VAT model.
- Role mailbox: 6-digit code, 15-minute TTL, 5 tries per code, 5 sends/hour/domain/account, 10 sends/24h/domain across all accounts, 7-day switch-off after 3 locked codes, no alert.

## 2. Decision register (assumed final for this simulation)

| ID | Decision | Scope | Consequence if the owner chooses differently |
|---|---|---|---|
| D1 | Connect the real scan adapter before the first paid run; keep the mock for local/demo only. | Launch blocker | Stay on stand-in runs; no paid scans may be sold. |
| D2 | Measure the source address, do not merely register it; mismatch stops the run. | Launch blocker | Registration-only leaves abuse answers unverifiable. |
| D3 | Keep a per-run request log (JSONL at the worker/gateway, summary in the portal, export from an abuse ticket). | Launch blocker | Abuse replies cannot include a request sample. |
| D4 | Account deletion: staff-assisted, audited, with a retention policy and a refund rule. | Launch blocker | Deletion stays ad-hoc engineering work. |
| D5 | Account email and billing address change: staff-assisted, audited; issued invoices stay immutable. | Launch blocker | Lost mailbox strands balance and reports. |
| D6 | Second factor: mandatory TOTP for staff; customers optional later. | Launch blocker for staff | Staff accounts are only as strong as a mailbox. |
| D7 | Staff roles: at least SUPPORT, OPS, ADMIN; a second approver for money actions above EUR 100. | Launch blocker | One compromised staff account can move money. |
| D8 | Team accounts: post-launch. At launch, a shared inbox is accepted and documented. | Not launch-blocking | Do not build now. |
| D9 | VAT/invoices: before the first paid invoice, issue compliant invoices and credit notes (accountant confirms the exact rules). | Launch blocker if charging B2B | No legally usable invoice. |
| D10 | Role-mailbox codes: 8 digits, per-domain wrong-try cap, no anonymous week-long switch-off, other proof methods always available. | Launch blocker | Guessing and denial-of-verification stay possible. |
| D11 | Retention: invoices 7 years, abuse/security records 2 years, request logs 90 days full + 2 years summary (legal confirms). | Launch blocker for D4/D5 | Deletion cannot be specified. |

## 3. Scenarios

### S1 - Real scanner connected (D1)

**Current state:** `worker/worker.mjs` > `runScan()` is a mock. It sends no traffic, returns titles only, and spends 75% of the internal cap in equal steps. The real adapter is plugged in at the same function.

**Target behaviour**

- `HMW_SCAN_ENGINE=dsh` selects the real adapter. `HMW_SCAN_ENGINE=mock` is allowed only on a local deployment; the portal ignores the mock worker outside local (`src/lib/dev-flags.ts` already does this for `DEMO_MODE`).
- The portal stores the engine on the run (`Run.scanEngine = "dsh" | "mock"`; migration required) and exposes it to staff. A mock run is `demo: true`.
- A `demo` run cannot be billed, cannot be sealed into a customer report, and its report page shows: **"Demo run. This report was not produced by the production scanner."**
- The real adapter starts the swarm as a child process, kills the whole process tree on `signal.aborted`, sends every request with `userAgent`, streams phase/cost/finding events, returns `{ findings, coverage, internalCostCents }`, and treats `state.wrapUp` as "stop exploring, write the report".
- Adapter crash or missing evidence => run status `INCONCLUSIVE`, no charge, customer notification: **"We could not complete the assessment because the scanner failed. You have not been charged."**

**Simulated success transcript**

1. Customer queues a paid Standard run for `example.test`.
2. Claim response contains `scanEngine: "dsh"`, `scannerUserAgent`, `egressIp`.
3. Worker logs `claimed ... engine=dsh`; starts the swarm child.
4. Fake target logs 12 requests; every `User-Agent` equals the configured value; no request comes from the mock.
5. Run completes with `status=COMPLETED`, `engine=dsh`, 3 findings, real `internalCostCents` within the cap.
6. Report bundle is sealed; checkout charges the tier price; run page shows **"Scanner: connected (dsh)"**.

**Simulated failure transcript:** stop order mid-run -> adapter kills the child tree within the agreed limit -> run `CANCELLED`, no orphans (`Get-Process`/`ps` check), no partial report delivered.

**Acceptance**

- New test `tests/api/worker-real-engine.test.mjs`:
  - a paid run with `engine=mock` is refused (`409`, "The production scanner is not connected.");
  - a run with `engine=dsh` completes and stores `scanEngine=dsh`;
  - killing the adapter yields `INCONCLUSIVE` and no charge;
  - the fake target records the exact `scannerUserAgent` on every request;
  - no child process survives a stop (assert process-tree cleanup).
- Report/checkout tests: a `demo` run cannot reach `ReportBundle` or `Payment`.

**OUT OF SCOPE:** multiple scan engines, retries, GPU/remote scanners, changing the swarm itself.

---

### S2 - Measured source address and per-run request log (D2, D3)

**Current state:** the worker reports `egressIp` on heartbeat and the portal already stops a run on mismatch; the value is optional (`HMW_EGRESS_IP` may be empty). No request log exists.

**Target behaviour**

- Production claim requires an assigned egress address. The worker reports `{egressIp, egressPeer}` on every heartbeat; the portal stores `Run.sourceIpMeasured`, `Run.sourceIpMeasuredAt` and compares with `Run.egressIp`.
- A missing measured address after two heartbeats stops the run: `INCONCLUSIVE`, reason `"egress address not measured"`.
- A mismatch stops the run immediately and creates/updates an abuse-desk alert; the report is not published and the customer is refunded automatically.
- Request log: the worker writes one JSONL row per outbound request: `{ts, method, scheme, host, path, status, bytes, ms, ua, runId}`. No bodies, cookies or authorization headers.
- At completion the log is uploaded with the report artifacts. The portal stores a summary on the run: total requests, distinct hosts, status classes, bytes, first/last timestamp, measured source IP; the full JSONL is kept for staff/abuse only.
- Staff can export the summary + JSONL from the abuse ticket. Retention: 90 days full log, 2 years summary (D11).
- Customer-visible run page adds: **"Measured source: 203.0.113.10 (matches the address assigned to this run)."**

**Simulated success transcript**

1. Portal assigns `203.0.113.10`; worker heartbeat reports `egressIp=203.0.113.10`; portal stores measured = assigned.
2. Fake target receives 12 requests; JSONL has 12 rows; all `ua` equal the configured value.
3. Run completes; summary shows `requests: 12, hosts: 1, status2xx: 11, status4xx: 1, bytes: ...`.
4. Abuse ticket export contains 12 log rows and the measured IP.

**Simulated mismatch transcript:** heartbeat reports `198.51.100.7` while `Run.egressIp=203.0.113.10` -> run `INCONCLUSIVE`, reason `"egress address mismatch"`, staff alert created, no report, refund entry in the ledger.

**Acceptance**

- `tests/api/worker-egress.test.mjs`: matching IP passes; missing IP after two beats fails; mismatch fails and creates the alert/refund.
- `tests/api/request-log.test.mjs`: 12 fake requests => 12 JSONL rows, correct UA, export CSV count = 12; no bodies/headers stored.
- Migration test: existing runs without measured IP remain readable (`null` shown as **"not measured"**).

**OUT OF SCOPE:** gateway-side packet capture, full packet storage, per-customer log access.

---

### S3 - Account lifecycle, staff security, billing (D4-D9)

All S3 scenarios share the rule: **no silent data destruction and every staff action is audited.**

#### S3a - Account deletion (D4)

**Decision:** staff-assisted flow before launch; self-service later. Cooling-off 7 days. Retention: invoices/ledger 7 years; abuse/security records 2 years; everything else deleted. Refund: unused purchased credit is refunded to the original payment method when the remaining balance is at least EUR 50 and there is no open abuse case; otherwise it is forfeited and the ledger records why. The owner may override a case.

**Simulated success transcript**

1. Customer clicks **"Delete account"** or mails support; status `DELETE_REQUESTED`, date shown: **"Your account is scheduled for deletion on 2026-12-09. Sign in before then to cancel."**
2. Staff verifies mailbox control, checks open runs/abuse tickets/invoices, exports the customer's data, records the refund decision.
3. After the cooling-off period: sessions revoked, domains/proofs/deleted, runs/events/reports/bundles deleted, keys deleted, wallet zeroed, PII removed; invoices and ledger retained with a legal-basis flag.
4. Confirmation email: **"Your account has been deleted. Invoices are kept for tax law; security logs for two years. Your reports are gone."**
5. Audit rows for request, verification, decision and deletion.

**Acceptance:** `tests/api/account-lifecycle.test.mjs` - request, cancel within 7 days, complete after 7 days; sessions invalid; report bundle physically gone; invoice rows still present; wallet refund ledger entry; audit rows; PII absent from `User`, `Domain`, `Run`.

#### S3b - Email and billing address change (D5)

**Decision:** staff-assisted before launch. Require proof of control of the old mailbox and the new address. Sessions are revoked; both addresses get a notice. Issued invoices never change; the next invoice uses the new billing address.

**Simulated success transcript**

1. Customer requests the change from the signed-in account (or support).
2. Staff verifies both mailboxes; updates `User.email` / billing profile in one transaction.
3. Old address receives: **"The sign-in address of your account was changed to m***@new.test on 2026-12-02. If this was not you, contact abuse@..."**
4. Sign-in links now go to the new address only; delivery codes use the new address; historical invoices remain byte-identical.

**Acceptance:** old link no longer signs in; new link does; sessions invalid; invoice file hash unchanged; audit row; no duplicate account created.

#### S3c - Second factor for staff (D6)

**Decision:** TOTP mandatory for every `ADMIN_EMAILS` account before launch; 10 single-use recovery codes; customers may opt in later.

**Simulated success transcript**

1. Staff signs in with a magic link -> challenge: **"Enter the 6-digit code from your authenticator app."**
2. Correct code -> staff console. Wrong code 5x -> 15-minute lock, audit, no email enumeration.
3. Recovery code works once; using it consumes it and warns.
4. Disabling 2FA requires a second admin; both actions audited.
5. A staff account without 2FA cannot access `/admin` (redirect to enrollment).

**Acceptance:** `tests/api/staff-2fa.test.mjs` - enrollment, challenge, lockout, recovery, second-admin disable, audit; existing non-staff users unaffected.

#### S3d - Staff levels and dual approval (D7)

**Decision:** `SUPPORT` (read-only + abuse replies), `OPS` (stop runs, refunds up to EUR 100), `ADMIN` (settings, any refund with a second approver), `SUPERADMIN` only if needed. One person can never both request and approve the same money action. All actions audited.

**Simulated success transcript**

1. SUPPORT sees the abuse queue but no refund button.
2. OPS refunds EUR 50: immediate, ledger entry.
3. OPS requests EUR 500: **"Waiting for a second approver."** Admin approves; only then the ledger moves; both names in the audit row.
4. OPS tries to approve their own request: refused.

**Acceptance:** `tests/api/staff-roles.test.mjs` - role matrix, threshold, self-approval refusal, audit actor pair.

#### S3e - Team accounts (D8)

**Decision:** post-launch. At launch, the shared-inbox model is documented (A17) and no code is written. **OUT OF SCOPE for launch.**

#### S3f - VAT and invoices (D9)

**Decision:** before the first paid invoice, issue compliant invoices and credit notes. The exact VAT treatment is confirmed by the accountant; the simulation assumes NL VAT 21% and EU B2B reverse charge. Invoices are immutable, numbered sequentially per year (`2026-0001`), and credit notes are linked (`2026-0001-C1`).

**Owner decision, 3 December 2026:** invoices, credit notes and VAT go through Stripe. Stripe Tax computes the VAT, including the EU reverse charge; Stripe issues the invoices and the credit notes; the portal records them and links to Stripe's PDF. Stripe's numbering and PDF replace the own numbering (`2026-0001`, `2026-0001-C1`) and the own PDF described here. Amounts are in US dollars, like the wallet.

**Simulated success transcript**

1. Customer tops up EUR 250. Invoice `2026-0001` contains seller/buyer names and addresses, VAT IDs, line item, VAT amount, total, payment reference and the Stripe payment id.
2. Customer refund of EUR 50 -> credit note `2026-0001-C1`, linked to the invoice; the original invoice does not change.
3. EU B2B customer with a valid VAT ID gets the reverse-charge note instead of NL VAT; an invalid VAT ID is refused before checkout.
4. Staff downloads the invoice PDF; the file hash is stored; retention 7 years.

**Acceptance:** `tests/api/invoice.test.mjs` - numbering, required fields, reverse charge, credit note link, PDF immutability (hash), invalid VAT ID refusal. Accountant sign-off recorded before launch.

**OUT OF SCOPE:** automated tax engine, multi-currency, dunning.

---

### S4 - Role-mailbox codes and stranger lockout (D10)

**Current state (facts):** 6-digit code, 15-minute TTL, 5 tries per code, 5 sends/hour/domain/account, 10 sends/24h/domain across all accounts. An attacker who stops at 4 wrong tries per code gets 40 tries/day: **1 chance in 25,000 per day**. A stranger can use up the 10 daily codes, or lock three codes in a row, and switch the mailbox method off for a week; nobody is alerted.

**Decision**

1. **8-digit code** (100,000,000 possibilities).
2. **Wrong-try cap per domain per 24h across all codes: 10.** After that the mailbox method pauses for **15 minutes**, not a week.
3. **Request quotas are split.** Anonymous requests: 3 per hour per domain and 10 per 24h per domain, with CAPTCHA after the first. Signed-in domain owner: 5 per hour, not consumed by anonymous requests. A stranger cannot exhaust the owner's allowance.
4. **Switch-off only by the owner (signed in) or staff**, after review. Anonymous attempts can at most pause the method for 15 minutes; three pauses in 24h => 24h pause plus a staff ticket. No automatic 7-day disable.
5. **Other methods always available.** While the mailbox method is paused, the page says: **"Mailbox codes are paused until 14:32. Verify with DNS, a file or a meta tag instead."**
6. **Notify:** the domain's account and the abuse desk are alerted on the first pause; audit every pause, unlock and switch-off.
7. **Unchanged:** codes are single-use, hashed at rest, compared in constant time, bound to domain + method + account, invalidated by a new request.

**Guessing simulation**

| State | Code space | Attempts/day | Chance/day | Chance in 90 days |
|---|---:|---:|---:|---:|
| Today | 1,000,000 | 40 | 1 / 25,000 | about 0.36% |
| After D10 | 100,000,000 | 10 | 1 / 10,000,000 | about 0.0009% |

**Simulated attack transcript**

1. Stranger requests 10 codes for `victim.test`; anonymous quota returns `429` after 3/h and 10/day: **"Too many codes were requested for this domain. Try again later."**
2. Stranger submits 10 wrong 8-digit codes across the day; the 10th pauses the mailbox method for 15 minutes: **"Mailbox codes are paused until 14:32."**
3. Owner is alerted; abuse desk gets a ticket; audit rows written.
4. Owner opens the page and verifies with DNS instead; the domain is verified. Mailbox method returns after 15 minutes.

**Simulated owner transcript:** signed-in owner requests a code -> not blocked by the stranger's anonymous quota -> enters the correct 8-digit code -> verified; audit row shows method `role_mailbox`.

**Acceptance**

- `tests/api/role-mailbox-hardening.test.mjs`:
  - 8-digit format accepted, 6-digit refused;
  - 10 wrong tries across codes pause the method for 15 minutes, not 7 days;
  - after 15 minutes a new code works;
  - anonymous requests cannot consume the signed-in owner's quota;
  - owner/staff can switch the method off; a stranger cannot;
  - DNS/file/meta verification still succeeds while the mailbox method is paused;
  - first pause writes a notification and an audit row;
  - constant-time compare and single-use are covered (or asserted via existing unit test).
- Update the existing code-limit tests to the new numbers and delete the 7-day expectation.

**OUT OF SCOPE:** SMS, hardware keys, a general CAPTCHA framework.

---

## 4. The definition of "het lukt"

The four scenarios are done when a demo can show all of this without hand-waving:

- **S1:** a paid run reports `engine=dsh`; a mock run is refused; a killed adapter leaves no process and no charge.
- **S2:** the run page shows a measured source IP that matches the assigned one; the abuse ticket exports 12 request rows with the exact User-Agent.
- **S3:** staff without 2FA cannot enter `/admin`; a deletion and an email change each complete through an audited staff flow; an invoice and a credit note have immutable hashes and sequential numbers; support cannot refund, ops needs approval above EUR 100.
- **S4:** an attacker who burns the daily quota pauses the mailbox method for 15 minutes and cannot switch it off; the owner verifies by DNS during the pause; the alert and audit rows exist.

## 5. Test commands

Run from `apps/web`:

```powershell
npm run test:unit
npm run test:api
npm run test:e2e
```

For a single new API test:

```powershell
node --test --test-concurrency=1 --test-timeout=900000 tests/api/<new-test>.test.mjs
```

Report the command, the pass/fail counts and the relevant output lines. Do not paste fabricated results.

## 6. Handoff prompt Claude can use

> Implement one scenario from `docs/SIMULATION-OPEN-DECISIONS.md`. Read section 0 and the scenario's DECISION and ACCEPTANCE first. Do not implement any other scenario. Write the failing test first, then the minimum code to pass it, run the acceptance command and paste the exact output. If the current code contradicts the simulation, stop and quote the conflict instead of changing the scenario.
