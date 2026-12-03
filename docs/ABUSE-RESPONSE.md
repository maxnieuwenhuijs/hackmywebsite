# Abuse response runbook

Status: draft, 2026-12-02. Owner: [abuse officer]. Covers abuse notices about scan traffic from our worker/egress IPs, including notices forwarded by the hosting provider (e.g. LeaseWeb under Policies Chapter C 12-13).

Related: [`docs/PROVIDER-AUP-LEASEWEB.md`](PROVIDER-AUP-LEASEWEB.md), [`docs/EGRESS-PLAN.md`](EGRESS-PLAN.md), [`docs/LINUX-SERVER-TODO.md`](LINUX-SERVER-TODO.md).

## Contacts and roles

| Role | Who | Contact | Backup |
|---|---|---|---|
| Abuse desk (24/7) | [name] | `abuse@<domain>` / [phone] | [name] |
| Technical on-call | [name] | [phone] | [name] |
| Legal / counter-notice | [name] | [email] | [name] |
| LeaseWeb abuse senders (examples, may change) | LeaseWeb | `noreply_abuse@nl.leaseweb.com`, `abusedesk@global.leaseweb.com` | any sender from `leaseweb.com` |
| LeaseWeb appeals | LeaseWeb | `dsa@global.leaseweb.com` (Policies C 14.5) | provider portal |
| Customer/target contact | per run | target authorization record | account owner |

There is **no dedicated LeaseWeb escalation contact for customers**. Monitor all senders from `leaseweb.com` (not only the two examples), keep the mailbox 24/7 with paging, and treat a missed deadline as a suspension risk. "Someone reads it" is not enough.

## Deadlines (working assumption)

| Event | Target | Hard limit |
|---|---|---|
| Acknowledge provider notice | within 1 hour | before Remedy Period ends |
| Pause/kill the run | within 1 hour of confirmation | before Remedy Period ends |
| Substantive reply with evidence | within 4 hours | Remedy Period set by provider (typically 24h, sometimes shorter) |
| Log entry complete | same shift | same day |
| Log retention | 2 years | per LeaseWeb C 12.3 |

If the deadline is unclear or shorter than 24 hours: treat it as urgent, reply immediately and ask the sender for the exact deadline. There is no dedicated escalation contact; escalate inside our team and keep replying on the same thread (and via the provider portal if one is available).

## Procedure

1. **Receive and log.** Every notice (provider, target, CERT, law enforcement) gets a ticket with: received-at, sender, sender domain (accept any `leaseweb.com` sender), channel, provider notice ID if any, deadline stated, source IP, target host, run ID if identifiable, nature (scan/exploit/vuln test/copyright/other), raw message attached.
2. **Acknowledge.** Reply to the sender that we are investigating, state our abuse officer and phone number, and promise a substantive answer within the deadline (or ask for it if missing).
3. **Identify.** Map source IP + timestamp to the egress assignment and run: `EgressPool`/`Run` records, worker logs, run id, target, scan window, user agent, authorization record.
4. **Verify authorization.** Look up the target's ownership record (DNS record/file/meta tag/role mailbox/signed authorization), timestamp, scope and consent for aggressive tests. If authorization is missing or out of scope: treat as a real incident, stop everything that matches, escalate to legal, and do not defend it.
5. **Contain.** Pause the run (kill switch by run ID and by source IP), quarantine the egress IP if needed, and note the action time. Preserve logs and request/response evidence; do not delete anything.
6. **Respond.** Reply to the provider/target with: source IP, run id, target, authorization type and timestamp, scan window, scope, user agent, rate limits applied, `security.txt`/contact on our side for the target, and what we have stopped or changed. Attach the authorization record (redacted where needed). Offer a call.
7. **Close.** Record resolution: authorized scan (with evidence), false positive (with explanation/counter-notice), real incident (with remediation, customer notification, legal review). Close the ticket only when the sender confirms or the appeal path is done.
8. **Learn.** Update target allow/deny data, rate limits, scan windows, provider IP reputation, and the ticket log. If it was our mistake, add a regression test.

## Decision paths

- **Authorized scan, correctly reported:** respond with authorization evidence and a copy of the scope; ask the target to allowlist our published egress IPs; close. Log under `authorized`.
- **Authorized scan, but the reporter is a third party (e.g. their SOC/upstream):** same evidence; explain we are the assessor and the target owner authorized it; provide the target's security contact; offer a call. If the reporter is the provider, follow their counter-notice route if available.
- **False positive (no traffic from us / different IP):** provide our logs showing no matching request from that IP at that time; ask them to re-check; log under `false-positive`.
- **Unauthorized/out-of-scope activity:** stop it immediately, preserve evidence, involve legal, and send a corrective statement. Do not claim authorization that does not exist.
- **Law enforcement request:** do not answer technically until legal has reviewed. Acknowledge, preserve data, escalate to legal.

## Reply templates (English)

**Initial acknowledgement**

> Subject: Re: abuse notice [ID] - acknowledgement
>
> Thank you for your message of [date]. We have opened ticket [our ID] and are investigating the traffic from [IP] to [target].
> Our abuse officer is [name], reachable at abuse@[domain] / [phone].
> We will provide a substantive response with the evidence and any action taken by [time], within the deadline you set. If we have the wrong contact or the deadline differs, please tell us immediately.
>
> [Name], security@[domain]

**Substantive response - authorized assessment**

> Subject: Re: abuse notice [ID] - authorized security assessment, traffic stopped/explained
>
> We have identified the traffic as part of an authorized security assessment for the owner of [target].
> - Source IP: [IP], run id [id], scan window [UTC start-end], user agent [UA].
> - Authorization: [DNS record/file/meta tag/role mailbox/signed authorization] from the target owner, recorded [date/time]; evidence attached.
> - Scope: [hosts, methods, limits]. Rate limit [x req/s], one active scan per worker, no DoS/volumetric testing.
> - Action: [the run was paused at [time] / no further traffic will be sent to this host / the target has been asked to allowlist our published range].
> We are the assessor acting for the site owner; we are not a third party. Our egress IPs are published to the customer and can be allowlisted. We are happy to join a call with the target owner. Our abuse log for this ticket will be retained for two years and can be provided on request.
>
> [Name], abuse@[domain], [phone]

**Counter-notice (provider process)**

> We contest this notice. The traffic was an authorized assessment for the owner of [target], and the authorization record is attached. Please accept this as our counter-notice under your abuse procedure and tell us which form or address you require. We will provide any further documents on request and keep the run paused until this is resolved.

Attach: authorization record (redacted), run/scan log excerpt, request/response sample, egress assignment, our published abuse/security contact.

## Log fields (minimum)

`ticket_id, received_at, channel, sender, provider_notice_id, deadline_at, source_ip, target, run_id, nature, raw_message_ref, first_response_at, action_taken, run_stopped_at, authorization_type, authorization_at, evidence_ref, resolution, resolved_at, closed_by, provider_confirmed, notes`

Retention: 2 years after resolution (LeaseWeb C 12.3). Export on provider request.

## TODO before production

- [ ] Publish `abuse@` mailbox, phone and `security.txt`. Portal side done 2026-12-02: the public page `/abuse` (the contact, what to send, what happens next, the active scanner ranges) and `/.well-known/security.txt` are served by the portal and take the contact from `ABUSE_EMAIL` and `ABUSE_PHONE`. The same contact is in the footer of every mail the portal sends. Open: create the mailbox, have it watched around the clock, set the phone number and deploy.
- [x] Wire the run/kill switch and egress quarantine to this runbook. Done 2026-12-02 in the portal, on the ticket page of the abuse desk (`/admin/abuse/<id>`): stop the linked run, stop every run on a source address, place a hold on a run, a customer or a host (`/admin/abuse/holds` lists and decides them) and quarantine the source address. Each action needs a written reason and a tick, and adds a line under "action taken" on the ticket. A stop also records the stop time. A worker reads a stop order on its next heartbeat or control call, and after 10 minutes the portal ends the run itself. A stop for a run without a valid authorization on file costs the customer nothing.
- [x] Add abuse ticket, deadline and log tables to the portal/worker. Done 2026-12-02 in the portal: `/admin/abuse` holds a ticket per notice with the log fields above and its deadline (24 hours when the notice names none), finds the run by source address and time (step 3), shows the frozen authorization record of the run as a printable page with a redacted version (steps 4 and 6), fills the reply drafts from the templates above and keeps a timeline per ticket. The log exports as CSV or JSON for a date range, and one ticket as JSON with its notice, authorization record and timeline. Code: `apps/web/src/app/admin/abuse`, `apps/web/src/lib/abuse.ts`, models `AbuseTicket`, `AbuseFlag`, `EgressIpState`, `RunAuthorization` and `OwnershipProof`. Tickets are never deleted by code. Per run the portal keeps the source address of every attempt and the User-Agent the worker reported for its scanner. Since 3 December 2026 (scenario S2) it also measures the source address on every check-in of the scanner, and keeps a request log per run: one row per request (time, method, host, path, status, bytes, duration, user agent), never a body or a header, the full log for 90 days and its summary for two years. A ticket with a linked run shows the summary under "Request log" and exports the rows as CSV for the reply. Request and response contents (step 5) are not in that log: they come from the worker.
- [ ] Train the on-call and run a tabletop exercise with a 6-hour deadline.
- [ ] Legal review of counter-notice and law-enforcement handling.
- [ ] Keep the provider's abuse notification address and escalation path current.

## Escalation

Internal: abuse officer -> technical on-call -> legal.
Provider: compliance contact (per notification) -> ask for supervisor if deadline is unclear -> formal objection to `dsa@global.leaseweb.com` within six months, with all documents (LeaseWeb Policies C 14.5). Provider termination/blocking is a business risk: keep a second provider option warm.
