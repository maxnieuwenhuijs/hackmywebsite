# Final reply to LeaseWeb (Walter da Silva)

Status: final draft, 2026-11-27. This is the reply to the last mail in the thread ("Re: LeaseWeb Policies and abuse handling"). Fill the placeholders in square brackets before sending; everything else is ready.

Assumptions to confirm with Max before sending:

- The public abuse mailbox will be `abuse@hackmywebsite.ai` (activate it before sending, or replace the address).
- The scan egress IP/range is not assigned yet; the reply says we will share it once assigned.
- `[phone]`, `[last name]` and the abuse-officer name are the only personal placeholders left.

---

**To:** Walter da Silva, LeaseWeb
**Subject:** Re: LeaseWeb Policies and abuse handling

Hi Walter,

Thank you for the update and for sharing the compliance feedback. I have reviewed the LeaseWeb Netherlands B.V. Policies (`LSWNL_B2B_V.1`, November 2026) with our team, and we will operate within them. Thank you also for the clarification on Question 3 - that matches how we are set up to handle abuse notices.

**Our use case**

We run authorized security assessments for customers from a dedicated worker (one public IPv4, no inbound ports, outbound HTTPS only). We assess a domain only after its owner has proven control to us (DNS TXT, file/meta tag, work email, or signed authorization), and we store the authorization record and scope for every run. We do not scan LeaseWeb infrastructure, LeaseWeb customers or shared infrastructure, we do not perform DoS or volumetric testing, we keep request-rate limits, and we allow one active scan per worker. We understand Clause 25 (Pentest Audit) covers testing of LeaseWeb-provided infrastructure; it is not our model, and we do not intend to test LeaseWeb's own services.

**Abuse handling**

On Question 3, our process is:

- Public abuse contact `abuse@hackmywebsite.ai`, monitored 24/7, with a named abuse officer and phone escalation.
- On receipt of an abuse notice we acknowledge within one hour, pause or stop the matching run within one hour, and send a substantive reply with the authorization evidence, source IP, run id, scan window, scope and actions taken within the Remedy Period. We treat any deadline shorter than 24 hours as urgent.
- We log every notice (date/time, nature, response, resolution) and retain the log for two years in line with C 12.3; we will provide it and all related documents on first demand (C 13.6).
- We have a counter-notice process for false positives, and our customers can allowlist our published egress IPs.

**Could you confirm in writing**

1. That authorized scanning of third-party domains as described above, with documented authorization from the domain owner, is acceptable under AUP 5.4(xv) and is not treated as a breach of the Policies.
2. The abuse-notification address that will be used for our account, and how to register `abuse@hackmywebsite.ai` and our technical contact with LeaseWeb compliance.
3. Whether you want us to pre-register the scan egress IP(s) and rDNS/PTR before the first run, and whether there are any rate, volume or target conditions for outbound scan traffic.
4. The best escalation contact if we receive a deadline shorter than 24 hours.

We will share the exact egress IP/range once it is assigned, and we are happy to join a short call to walk through the process. Once these points are confirmed, we will start with a small validation run.

Kind regards,
Max [last name]
hackmywebsite.ai
[max@hackmywebsite.ai] / [phone]

---

## Alternative: shorter version

If you prefer a shorter reply, use this instead:

> Hi Walter,
>
> Thank you for the compliance feedback and the clarification on abuse notices - we have reviewed the Policies (`LSWNL_B2B_V.1`, November 2026) and will comply.
>
> To close the loop before we start a small validation run, could you confirm in writing that authorized scanning of third-party domains - with documented authorization from the domain owner and our 24/7 abuse procedure (acknowledge and pause within one hour, substantive reply within the Remedy Period, two-year log, counter-notice route) - is acceptable under AUP 5.4(xv)? We would also like the abuse-notification address for our account and the escalation contact for deadlines shorter than 24 hours. We will share our egress IP and rDNS once assigned.
>
> Happy to jump on a call if that is easier.
>
> Kind regards,
> Max

---

## Follow-up reply 2026-12-02 (compliance cannot confirm in writing)

Status: ready to send. This answers Walter's 2026-12-02 mail. It records that we rely on the binding Policies (not a provider letter), states our reading of 5.4(xv), and asks the two remaining practical questions.

**To:** Walter da Silva, LeaseWeb
**Subject:** Re: LeaseWeb Policies and abuse handling

Hi Walter,

Thanks for clarifying. Understood that compliance can only advise and that the Policies are the contractually binding document. We will rely on the Policies and keep our own authorisation and abuse records.

Our reading is that AUP 5.4(xv) prohibits **non-authorized** scanning, while our scans are limited to domains whose owner has documented authorisation to us (DNS TXT, file/meta tag, work email or signed authorization), with the authorization record and scope stored for every run. We do not scan LeaseWeb infrastructure or other customers, we do not perform DoS or volumetric testing, we apply rate limits and we allow one active scan per worker. If compliance's advisory view differs, please tell us.

Operationally we have noted:

- abuse notices may originate from `noreply_abuse@nl.leaseweb.com`, `abusedesk@global.leaseweb.com` or another `leaseweb.com` address (subject to change), and we will monitor all of them;
- we will set rDNS/PTR on the scan IP(s);
- there is no dedicated escalation contact and deadlines differ per notice, so we will answer each notice within its deadline and treat shorter deadlines as urgent.

Two practical questions (advisory is fine):

1. Is our reading correct that authorised scanning of a customer-owned external domain, with documented authorisation from that owner, is permitted under AUP 5.4(xv) and does not require prior approval from LeaseWeb? If not, please tell us what additional approval you require.
2. Do you want us to pre-notify or register the scan egress IP(s), rDNS/PTR and our abuse contact (`abuse@hackmywebsite.ai`) with your abuse desk before the first run? If yes, to which address and in what format?

We will start with a small validation run once these points are clear, and we will share the exact egress IP/rDNS when it is assigned. Happy to join a short call if that is easier.

Kind regards,
Max [last name]
hackmywebsite.ai
[max@hackmywebsite.ai] / [phone]

