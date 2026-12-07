# LeaseWeb Netherlands B.V. - AUP review for the scan worker

Status: **policy-based path - no bespoke written confirmation available** (compliance advisory only, 2026-12-02).

Source documents:

- LeaseWeb Netherlands B.V. **Policies**, version `LSWNL_B2B_V.1`, November 2026 (15 pages). Archived as [`leaseweb-policies-lswnl-b2b-v1-2026-11.pdf`](reference/leaseweb-policies-lswnl-b2b-v1-2026-11.pdf) with extracted text in the neighbouring `.txt`.
- LeaseWeb compliance/abuse reply on Question 3 (abuse notices), received 2026-11-27 from **Walter da Silva** (last mail in the thread):
  > "If we receive abuse notices, they will be automatically forwarded with a deadline, typically 24 hours (some cases have shorter deadlines). As long as the customer replies within the deadline there will be no service interruptions."

Related: [`docs/ABUSE-RESPONSE.md`](ABUSE-RESPONSE.md), [`docs/EGRESS-PLAN.md`](EGRESS-PLAN.md), [`docs/LINUX-SERVER-TODO.md`](LINUX-SERVER-TODO.md).

## Update 2026-12-02 - LeaseWeb compliance position

Walter da Silva answered on 2026-12-02:

- Compliance **cannot confirm anything in writing** because such a statement is not contractually binding; they can only advise.
- The **Policies are contractually binding**. They repeat that non-authorized scanning is not allowed and ask us to review the Policies again.
- Abuse notifications can originate from several LeaseWeb addresses, **examples subject to change**:
  - `noreply_abuse@nl.leaseweb.com`
  - `abusedesk@global.leaseweb.com`
- **rDNS/PTR is always a plus**.
- There is **no dedicated escalation contact** for customers; deadlines differ per notice, and the customer must address each notice within its deadline.

Consequence: there will be no special approval letter. The contractual basis is the binding policy itself: AUP 5.4(xv) prohibits **non-authorized** scanning, and our service scans only domains whose owner has documented authorization. We must therefore prove authorization per target and answer abuse notices in time, rather than rely on a provider waiver. This is a policy-based acceptance with residual risk, not a written approval.

## Verdict

LeaseWeb's binding policy **permits authorized** security testing and our abuse process matches their notice flow if we answer fast. Compliance will not issue a bespoke written approval; their position is advisory only. We should rely on the binding Policies, keep a per-target authorization record and scope, monitor both abuse sender addresses (and any `leaseweb.com` sender), set rDNS/PTR, and respond before the deadline in each notice.

Decision: **acceptable for the worker under the binding policy for authorized scans**, with the minimum controls below and a recorded legal sign-off. Residual risk: a notifier or LeaseWeb may treat scan traffic as abuse until we supply the authorization evidence, and repeated notices can still lead to measures under Chapter H. Do not claim that LeaseWeb approved the model in writing; it did not.

## Relevant clauses

| Clause | What it says | Consequence for us |
|---|---|---|
| AUP 5.3 | No use that harms LeaseWeb's name/standing, its business, or exposes it to litigation. | Abuse complaints and blocklisting can qualify; keep scan traffic low and clean. |
| AUP 5.4(xi), (xii), (xiii) | No compromising/tampering with systems without proper authorization; no DoS/DDoS/DRDoS without proper authorization; no unauthorized access. | Our scans must always be strictly authorized and rate-limited. No stress/DoS testing. |
| AUP 5.4(xv) | Prohibits **non-authorized scans and/or penetration testing**. | **Authorized** scanning is the permitted side of this line. This is our legal basis, and it requires demonstrable per-target authorization. |
| AUP 5.5 | Breach can mean criminal/civil liability plus LeaseWeb action under Chapter H. | Abuse handling is not cosmetic; a breach can suspend the service. |
| C 12.1-12.5 | Customer must adopt and apply an abuse-handling procedure compliant with the Policies/law (incl. DSA); log every Abuse Notification with date/time, nature, response and resolution; keep the log for **2 years**; provide it to LeaseWeb on request; have sufficient trained personnel; handle volume without backlogs. | We need a real abuse desk, not an alias that nobody reads: named owner, mailbox, log, retention, SLA. |
| C 13.1-13.3 | LeaseWeb runs the Abuse Procedure at <https://www.leaseweb.com/abuse-handling>; it notifies Customer by email; Customer must take remedial action and report back **within the Remedy Period set in the notification**. | Our deadline comes per notification. Treat 24 hours as the default maximum and short deadlines as urgent. |
| C 13.4-13.5 | Counter-notice procedure is available; LeaseWeb can require security/deposit and attorney details within 2 days if we contest. | We need a prepared counter-notice path for false positives and a legal contact. |
| C 13.6 | Provide all documents/information about the Abuse Notification, free of charge, on first demand. | Authorization evidence must be retrievable in minutes, not days. |
| C 13.7-13.8 | LeaseWeb can require a cease-and-desist declaration and written confirmation that the responsible End User was excluded; failure to respond/remedy in time leads to measures. | Our own controls include excluding a target/run and documenting it. |
| C 14.5 | If we object to a measure, we can send a motivated response with all documents to `dsa@global.leaseweb.com` within six months. | Last-resort appeal path; preserve evidence. |
| Clause 25, Pentest Audit | Customer may perform a Pentest Audit **on LeaseWeb's Equipment** (max 1x/month). Permitted: testing own web applications, vulnerability scanning, fuzz/port scanning "of the Services", PCI-DSS, monitoring tests. Prohibited: other customers' services, shared network/virtual/shared-hosting infrastructure, DoS, phishing/social engineering. Auditor has a duty of care; Customer liable. | **This is not the permission we need.** It covers testing the service LeaseWeb provides to us, not scanning external third-party domains from our worker. Do not claim clause 25 for external scans. |

## What this means for the worker

1. **Authorization is the product, not a checkbox.** Every scan needs a stored, timestamped authorization record for the target (our DNS TXT/file/meta/work-email flow or a signed authorization). It must be retrievable within minutes when LeaseWeb forwards a complaint.
2. **No DoS-like traffic.** Keep request-rate limits, one active scan per worker initially, no brute-force/volumetric tests, no scanning of LeaseWeb infrastructure or other customers, no shared-hosting/shared-infrastructure targets.
3. **Abuse notices are operational, not exceptional.** Assume complaints will happen: targets' SOCs see scanning. The provider forwards them with a 24h-ish deadline. We need an on-call abuse desk that acknowledges, pauses/kills the run, and replies with authorization evidence within the Remedy Period.
4. **Log and retain.** A logged abuse ticket per C 12.2, kept 2 years, with nature, response and resolution. Provide on first demand.
5. **Counter-notice.** If a complaint is a false positive (for example an authorized test that the target's own SOC reported), use the counter-notice path and preserve the authorization evidence.
6. **Reputation.** AUP 5.4(xiv) calls out activities that may blacklist our IPs. Publish and monitor the egress range/PTR, and make it easy for customers to allowlist us.

## Open / advisory items with LeaseWeb (non-blocking)

- [x] Compliance position: no written confirmation possible; the binding Policies are the basis (2026-12-02).
- [ ] Advisory confirmation of our reading: authorized scanning of customer-owned domains with documented authorization falls on the permitted side of 5.4(xv) (advisory only, not contractual).
- [x] Abuse-notification senders known (examples, subject to change): `noreply_abuse@nl.leaseweb.com`, `abusedesk@global.leaseweb.com`.
- [ ] Whether LeaseWeb wants us to register `abuse@`/technical contact or pre-notify the scan egress IP(s) and rDNS/PTR before the first run.
- [ ] Any rate/volume/target-type conditions for outbound scan traffic (there is no dedicated escalation contact; deadlines differ per notice).
- [ ] Whether **Clause 25** applies at all to external scans (our reading: no).
- [ ] Confirmation that law-enforcement requests also arrive through the same abuse addresses and how deadlines are communicated.

## Minimum controls before production traffic

- [ ] Public abuse contact live: `abuse@<domain>` (plus phone/on-call), monitored 24/7, including both LeaseWeb sender addresses and any sender from `leaseweb.com` (messages may come from other addresses).
- [ ] Named abuse officer and backup; escalation to legal.
- [ ] Runbook [`docs/ABUSE-RESPONSE.md`](ABUSE-RESPONSE.md) exercised with a tabletop drill.
- [ ] Authorization lookup + pause/kill switch per run ID and per source IP.
- [ ] Abuse log (2 years) and a way to export it for LeaseWeb.
- [ ] Rate limits and no-DoS guardrails enforced by the worker/egress gateway.
- [ ] PTR/rDNS, whois and blocklist monitoring for the scan range; rDNS is a plus for LeaseWeb.
- [ ] Counter-notice template and legal review.
- [ ] Record the policy-based interpretation and legal sign-off (this memo) instead of a provider approval letter.

## Documents and references

- Policy PDF and extracted text: [`docs/reference/`](reference/).
- LeaseWeb abuse procedure: <https://www.leaseweb.com/abuse-handling>
- LeaseWeb abuse-notification handling KB: <https://kb.leaseweb.com/kb/compliance-security/compliance-and-security-handling-abuse-notifications/>
- Draft reply to LeaseWeb: [`docs/LEASEWEB-ABUSE-REPLY.md`](LEASEWEB-ABUSE-REPLY.md)
