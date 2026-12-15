# Portal questions and answers

Reference for support. It describes how the hackmywebsite.ai portal behaves on 2 December 2026 (working tree, around 17:15), after the hardening along `apps/web/tests/CONTRACT.md` (decisions D1 to D27) and the round of fixes that followed it the same afternoon. On 3 December 2026 the mandatory second factor for staff was added (scenario S3c of [`SIMULATION-OPEN-DECISIONS.md`](SIMULATION-OPEN-DECISIONS.md)); A15, S1, S6, S11 and open point 9 describe it. Later that day the role-mailbox codes were hardened (scenario S4: eight digits, a cap on wrong codes per domain with a 15-minute pause, separate code quotas for owners, switch-off by an owner or staff only); D4, D5, D23, S32 and open point 6 describe it. After that, staff got three roles (Support, Ops, Admin) and money actions above €100 a second approver (scenario S3d); A15, M14, M21, M27, S4 to S7, S11, S17, S19 and open point 10 describe it. Then VAT, invoices and credit notes were added through Stripe, as the owner decided that day (scenario S3f): Stripe Tax computes the VAT, Stripe issues the invoices and credit notes, and the portal records them; M1, M21, M23, M25, M26 and open point 12 describe it. After that the sign-in address of an account became changeable, staff-assisted (scenario S3b): a link proves each mailbox, staff with the Ops role apply the change, the account and its Stripe customer change together and every session ends; A13, A16, K17, S7, S11 and open point 4 describe it. Then an account could be deleted, staff-assisted, with a retention policy and a refund rule (scenario S3a): the deletion is scheduled 7 days ahead and can be cancelled until then, staff check, export and decide about unused credit, and the accounts job deletes what is not kept; A20, K29, K30, L1, S7, S11 and open point 4 describe it. In the evening the pricing was rebuilt around fixed packages in euros, as the owner decided that day (phase 1 of three): a Quick scan costs €249, a Pentest €990 and a Deep test from €2,490 (held and charged as €2,490), and larger or recurring work is on request by mail. The new-assessment page sells the packages instead of asking for a budget; a test starts from the balance when the balance covers its price, and otherwise through a Stripe Checkout for exactly that price with an invoice of its own, after which the payment queues the test once. Every amount in the portal, in mails, on Checkout and on invoices is in euros; existing wallets were switched to EUR without converting, and the thresholds kept their numbers (a second approver above €100, the deletion refund from €50, a clean result at most €15, a clean credit above €250 reviewed). A2, M1, M5, M9 to M17, M20, M25, M26, M28, R1 to R4, R7, R9 and open point 17 describe it. Then a Pentest and a Deep test got their free retest (phase 2): once, within 30 days after the test completed, the same domain and package again, started from the page of that test with a new authorization and a valid ownership proof, holding nothing and costing nothing; the retest and its test link to each other for the customer and in the staff run file. R3, R32, M10, D21 and open point 17 describe it. Then the Deep test got its expert review and its call link (phase 3): the report of a Deep test, and of its free retest, goes to the customer only after a member of staff with the Ops or Admin role has reviewed its findings and released it with a note. Until then no delivery code exists and none can be asked for, the run page says that a person on our team is reviewing the findings and that a message follows, the staff on the Ops and Admin lists get a mail, and the waiting reviews are on the console overview and in the list of runs. The released report has "Plan a call about this report", a mail link to the support address whose subject names the host, on the run page and in the release mail. R3, R33, S7, S15 and open point 17 describe it. On 9 December 2026 the owner ended the free retest: no package includes one, nothing offers or starts one, and a retest queued before then stays free. The texts around the review now say that an expert from our team reviews the findings. R32, R33 and open point 17 describe it. On 10 December 2026 a sign-in started to end by itself (a customer after 60 minutes without activity and 24 hours at most, staff after 30 minutes and 12 hours), and the sign-in mail got a six-digit code next to its link. A1 to A3, A5, A10, A12, A14, A16, A17 and S6 describe it.

## How to read this

- Every answer was checked in the source code and against the tests on that date. Nothing is taken from the contract alone. Where code and contract disagree, the code is described and the difference is listed under "Open points".
- **Proof** names the file and function that implement the behaviour and the test that covers it. Paths are relative to `apps/web`. Every quoted test name was checked to exist in the named file. No test suite was run for this document, so "there is a test" does not mean "it passed today".
- **Status** is `works` (implemented and it behaves as described), `partly` (implemented, with a gap that is named) or `open` (not implemented, broken or undefined).
- Everything is judged as production: development switches off, real mail provider, external scanner. The scanner program in `worker/worker.mjs` still runs a stand-in scan, so statements about what a real scan does are marked as not confirmed.
- What staff can and cannot see. The final report is stored only as a sealed file, and only the customer can open it. What the run page shows live (finding titles with severity, status and endpoint, briefings, agent notes, progress) is stored readable in our database. The staff console shows counts per severity and progress. Never tell a customer that nobody at our end can see anything; the wording to use is in `docs/REPORT-DELIVERY.md` section 1.

## Counts

| Topic | Questions | Works | Partly | Open |
|---|---|---|---|---|
| 1. Account and sign-in | 21 | 13 | 7 | 1 |
| 2. Domain verification | 24 | 21 | 3 | 0 |
| 3. Balance and payments | 28 | 23 | 5 | 0 |
| 4. Runs and queue | 33 | 28 | 5 | 0 |
| 5. Reports and keys | 32 | 25 | 7 | 0 |
| 6. Mail | 19 | 17 | 1 | 1 |
| 7. Abuse and staff | 40 | 25 | 13 | 2 |
| Total | 197 | 152 | 41 | 4 |

The 66 questions of the first audit are all in here, together with the questions the new features raise. The last section, "Open points", lists everything that is still undefined or broken, most serious first.

## 1. Account and sign-in

### A1. I made a typo in my email address when I signed up. Where did the link go?
The link goes to the address as typed, so whoever owns that mailbox receives it. Asking for a link creates no account; one only appears when somebody opens that mail and presses "Sign in", or types the code from it. The next screen shows the typed address back: "Sign-in link on its way to <address>". Is it wrong, then "Back" leads to the screen before, where the address still stands and can be corrected. The address is kept for 30 minutes in a cookie of the sign-in page only, never in the address bar.

Proof: `src/app/login/page.tsx` > `LoginPage`, `loginAction`. Test: `tests/api/mail-signin.test.mjs` > "a new customer signs in with the link from the mail and gets a complete account" (asserts that a request alone creates no account). Showing the address: `tests/e2e/mail-signin.spec.mjs` > "the login page mails a link and says how long it lasts"; going back to it: "the code from the mail signs in on the login page, without opening the link".

Status: works.

### A2. What is created for me the first time I sign in?
Nothing exists until "Sign in" is pressed on the confirmation page, or the code from the mail is typed. Then the account is created with the address marked as verified, an empty wallet (€0.00), the customer role (a staff role when the address is on one of the staff lists, S7) and a display name taken from the part before the @. You land on the dashboard with "0 of 3 done": verify a domain, set the report passphrase, start an assessment. No welcome mail is sent.

Proof: `src/auth.ts` > `bootstrapAccount`. Test: `tests/api/mail-signin.test.mjs` > "a new customer signs in with the link from the mail and gets a complete account".

Status: works.

### A3. How long is a sign-in link valid, and what do I see when it is too old?
30 minutes from the moment it was requested. The mail says "Works once, valid for 30 minutes." An older link leads to the sign-in page with "That sign-in link is no longer valid. A link works once and expires after 30 minutes. Ask for a new one below." The form is right underneath. The six-digit code in the same mail lasts as long and works once too, and using one ends the other (A5).

Proof: `src/lib/email-core.ts` > `SIGN_IN_LINK_MINUTES`; `src/auth.ts` > `signInLinkIsValid`; `src/lib/sign-in-code.ts` > `takeSignInCode`. Test: `tests/api/mail-signin.test.mjs` > "an expired or altered link signs nobody in"; `tests/api/mail-code.test.mjs` > "a code ends with its 30 minutes".

Status: works.

### A4. I clicked the sign-in link twice. What do I see the second time?
If "Sign in" was not pressed yet, the "Confirm sign-in" page simply opens again: opening the link uses nothing up. After the button was pressed, the same browser goes straight to the dashboard, or to the page that was asked for (A11). Any other browser shows the "no longer valid" message from A3, with the form to ask for a new link.

Proof: `src/app/login/confirm/page.tsx` > `ConfirmSignInPage`; `src/app/login/page.tsx` > `errorMessage`. Test: `tests/e2e/mail-signin.spec.mjs` > "a used link is explained and a new one can be requested from the same page".

Status: works.

### A5. I asked for the link on my laptop and opened it on my phone. Which device is signed in?
The phone. The browser in which "Sign in" is pressed is the one that is signed in. The laptop keeps showing that the link is on its way and never signs in by itself. If the phone was already signed in to another account, the page says so first. To sign in on the laptop, type the six-digit code from the mail on the sign-in page there. A code works only in the browser that asked for the mail. Five wrong codes stop the code for 15 minutes ("Too many wrong codes. Use the link in the mail, or wait 15 minutes."); the link keeps working, and the lock is in the audit log as `auth.code.lock`.

Proof: `src/app/login/confirm/page.tsx` > `ConfirmSignInPage`; `src/app/login/page.tsx` > `codeAction`; `src/lib/sign-in-code.ts` > `takeSignInCode`. Test: `tests/api/mail-signin.test.mjs` > "the link works once, and only pressing the button uses it"; `tests/api/mail-code.test.mjs` > "a new customer signs in with the code from the mail, and the link in that mail is used up with it", "a code only works in the browser that asked for the mail, and nobody else can use up its tries" and "five wrong codes: no code for 15 minutes, an audit row, and the link keeps working"; `tests/e2e/mail-signin.spec.mjs` > "the code from the mail signs in on the login page, without opening the link".

Status: works.

### A6. Our mail security scanner opens every link before I do. Does that use up my sign-in link?
No. The link opens a page "Confirm sign-in" that names the account and changes nothing. The link is used up only when the "Sign in" button on that page is pressed, and a scanner that merely opens the link is not signed in either. A scanner that also presses buttons would use the link up; that case could not be checked here.

Proof: `src/auth.ts` > `deliverSignInLink`; `src/app/login/confirm/page.tsx` > `ConfirmSignInPage`. Test: `tests/e2e/mail-signin.spec.mjs` > "the confirmation page names the account, and a scanner that fetched the link did not use it up".

Status: works.

### A7. The sign-in mail does not arrive. What can I do, and what can staff see?
The page says the link is on its way to the typed address, with "Nothing yet? Check your spam folder" and a button "Send a new code", which mails a new link and a new code. Under it stands "At most 3 links per 15 minutes, 10 per day": a request above that is dropped without a message. The subject is "Your sign-in link for hackmywebsite.ai". A sign-in mail gets one try and is not sent again by itself, so the customer asks again. Staff find each sign-in mail on the Email page by searching the recipient, with its state (Sent, Failed, Bounced or reported) and the provider's error; "Sent" means the provider accepted it, not that it reached the inbox. Staff cannot resend a link, but they can reset the limit of the address (A9).

Proof: `src/app/login/page.tsx` > `LoginPage`; `src/lib/email-sender.ts` > `sendSignInEmail`; `src/app/admin/email/page.tsx` > `AdminEmailPage`. Test: `tests/api/mail-admin.test.mjs` > "the console shows why a mail did not leave, never what was in it" and "the console finds mail and suppressed addresses by recipient".

Status: partly. A request dropped by a limit leaves no row, so the Email page cannot show that the customer asked.

### A8. Your mail provider is down at the moment I ask for a link. What do I see?
"We could not send the sign-in mail just now. Try again in a minute." It appears at once, or after about ten seconds when the provider does not answer. The mail is not retried in the background, so ask again later. Each try counts toward the limit of 10 requests per 10 minutes per network. Staff see the attempt as Failed with the provider's error.

Proof: `src/lib/email-sender.ts` > `sendSignInEmail`; `src/app/login/page.tsx` > `errorMessage`. Test: `tests/api/mail-signin.test.mjs` > "when the mail cannot be sent the visitor is told, on our own page".

Status: works.

### A9. Somebody keeps entering my address in your sign-in form. What limits exist?
Nobody gets in without the mail, and unwanted mails can be ignored. Per address at most 3 sign-in mails leave per 15 minutes and 10 per 24 hours; above that nothing is sent, and the notice on the page says so for every request ("a request above that is dropped without a message"). Per network address: 10 requests per 10 minutes, then "Too many sign-in requests from this network. Wait 10 minutes and try again." A stranger can use up the daily 10 of the owner's address. Staff then reset it on the Email page under "Reset the sign-in limit for an address" (the address, a reason of at least 10 characters and a tick, recorded as `email.sign_in_limit.reset`), and the owner can ask for a link at once.

Proof: `src/lib/email-core.ts` > `SIGN_IN_LIMITS`; `src/lib/email-sender.ts` > `sendSignInEmail`, `resetSignInLimit`; `src/app/admin/email/actions.ts` > `resetSignInLimitAction`; `src/auth.ts` > `signInAllowedFrom`. Test: `tests/api/mail-signin.test.mjs` > "an address gets at most three sign-in mails in a quarter of an hour, and the answer never changes" and "one network address can ask for ten links in ten minutes, then it is told to wait"; `tests/api/mail-admin.test.mjs` > "staff reset the sign-in limit of an address: with a reason and a tick, audited, and its owner gets a link at once". The 24-hour cap: no test.

Status: works.

### A10. Does the sign-in form reveal whether an address already has an account?
No. A known and an unknown address get the same answer, and a mail goes out in both cases. Typing a code gives the same answers for every address too, the pause after five wrong codes included. One exception says something about a mailbox, not about an account: an address on our do-not-mail list gets a different message (see L12).

Proof: `src/app/login/page.tsx` > `loginAction`; `src/auth.ts` > `deliverSignInLink`. Test: `tests/api/mail-signin.test.mjs` > "a known and an unknown address get the same answer"; `tests/api/mail-code.test.mjs` > "an account, no account, staff, and an address past its mail limit all get the same answers".

Status: works.

### A11. I was signed out and clicked a link to a run or a notification. Where do I land after signing in?
On the page you asked for. A signed-out visitor is sent to the sign-in page with that page remembered (`/login?next=...`), and the page travels through the sign-in mail and the confirmation page. The same happens after "Start" on the website (it leads to the new assessment page) and after a button in one of our mails. Only a path on our own site is kept: anything else, and the dashboard itself, leads to the dashboard. One exception: "Sign in to reissue" on a dead delivery link opens plain sign-in, so that click lands on the dashboard (K13).

Proof: `src/proxy.ts` > `proxy`; `src/app/login/return-path.ts` > `safeReturnPath`, `loginPathFor`; `src/app/(portal)/layout.tsx` > `PortalLayout`; `src/app/login/confirm/page.tsx` > `ConfirmSignInPage`; `src/auth.ts` > `callbacks.redirect`. Test: `tests/api/return-path.test.mjs` > "the page that was asked for travels to the login page" and "a client cannot choose the page by sending the header itself"; `tests/unit/mail-return-path.test.mjs` > "another host is refused in every spelling". The landing after the mailed link and the confirmation page: no test.

Status: works.

### A12. How long do I stay signed in? Does signing out on one device sign out my other devices?
Until you have done nothing for 60 minutes, and 24 hours from the sign-in at most. Opening a page, sending a form, typing and scrolling count; a page that refreshes itself does not. A page that is left open goes to the sign-in page by itself, which says "You were signed out after 60 minutes without activity." and brings you back after signing in. Every device has its own clock. Staff have 30 minutes and 12 hours (S6). Signing out anywhere signs the account out on every device at once. There is no way to sign out a single device.

Proof: `src/lib/session-core.ts` > `sessionLimits`, `isActivity`; `src/lib/sessions.ts` > `readSession`, `noteActivity`; `src/components/session-watch.tsx` > `SessionWatch`; `src/auth.ts` > `checkSession`, `events.signOut`; `src/lib/authz.ts` > `loadSessionUser`. Test: `tests/api/session-length.test.mjs` > "a customer is signed out after 60 minutes without activity, and the login page says why", "however busy, a customer signs in again after 24 hours and staff after 12" and "what an open page does by itself does not keep somebody signed in, what a person does is"; `tests/e2e/mail-signin.spec.mjs` > "a page left open goes to the login page by itself, says why, and comes back after signing in" and "signing out ends the session here and in every other browser".

Status: works.

### A13. I am on my phone. Where are the sign-out button and my account address?
Sign-out is the small icon button in the top bar, after the balance and the bell; it has no visible text. The account address is not shown in the portal frame on a phone: the name and address block exists on wide screens only. It is on the Account page ("You sign in with", the last item of the menu, A16) and on the Domains page, in a domain's details.

Proof: `src/components/portal/shell.tsx` > `PortalShell`; `src/app/(portal)/account/page.tsx`. Test: `tests/e2e/mail-signin.spec.mjs` > "on a phone the customer can sign out too". The address on a phone: no test.

Status: partly. The frame on a phone does not show which account is signed in.

### A14. My laptop was stolen while it was signed in. Can you end that session or block the account?
Sign in on another device and press "Sign out": that signs out every device, the stolen one included, and is recorded as `auth.sign_out`. Staff have no button to sign a customer out or to block sign-in; a staff hold only stops runs from being queued or started. Staff can see the last sign-in with its network address and browser on the customer page (A21), which helps to tell whether somebody else signed in. Otherwise the laptop is signed out by itself after 60 minutes without activity, and at most 24 hours after it signed in. Reports stay protected by the passphrase.

Proof: `src/auth.ts` > `events.signOut`, `callbacks.jwt`; `src/app/admin/customers/actions.ts` (its only action is `reissueDeliveryAction`). Test: `tests/api/mail-signin.test.mjs` > "signing out ends the session everywhere, also for a copied cookie".

Status: partly. Staff cannot sign a customer out or block sign-in.

### A15. Can I set a password or two-step verification?
There is no password: the mailed link is the only way in. Customers cannot turn on two-step verification yet; it is planned as an option after launch. Whoever controls the mailbox controls a customer account, so protect the mailbox itself with two-step verification. Staff accounts are different: every staff address, whatever its role (S7), must enter a 6-digit code from an authenticator app before the staff console opens (S6). A customer never sees that step, its pages or its cookie.

Proof: `src/auth.ts` > `providers`; `src/lib/authz.ts` > `requireAdmin`, `requireStaffSession`; `src/lib/staff-2fa.ts`. Test: `tests/api/staff-2fa.test.mjs` > "customers never see any of this: no challenge, no set-up page, no cookie, and the console stays a plain 404".

Status: partly. Staff have a mandatory second factor; customers have none (decided: optional, after launch).

### A16. My work email address changed, or I no longer have access to that mailbox.
Since 3 December 2026 (scenario S3b) the sign-in address can be changed; our staff complete the change. Signed in, open Account and enter the new address under "New sign-in address": the signed-in session proves the current mailbox, and a link mailed to the new address proves that one. The link works once and for 24 hours; opening it changes nothing, the button "Confirm this address" does, and nobody needs to be signed in for it. The current address gets a notice that a change was asked for, with the new address masked, and the Account page shows what the request waits for, with "Cancel the change". A customer who wrote to support from the current address instead gets a request logged by staff with the Ops role; then a link goes to both addresses. Once both mailboxes are proven, staff with the Ops role apply the change on the customer page. In one go the account and its Stripe customer get the new address and every session of the account ends, on every device; a sign-in link that was still out for either address stops working. From then on sign-in links, notices and report codes go to the new address, and mail that was still waiting to leave goes there too. Balance, domains, runs, reports and invoices stay with the account: issued invoices do not change, and the next top-up uses the billing details entered at checkout. The old address reads "The sign-in address of your account was changed to m***@new.test on 2026-12-02. If this was not you, contact abuse@..." (with the new address masked like that, the date of the change and our abuse address), and the new address gets a notice that it is now the sign-in address. An address that belongs to another account, or to a member of staff, is never used: the form answers as for any address, so it tells nobody which addresses have an account, and the link says "This address already belongs to an account, so it cannot become the sign-in address of another account." A customer can ask three times in 24 hours, a new request replaces the open one, and a request that staff did not apply lapses after 7 days. A staff account is not changed this way: its address follows the staff lists. Without access to the current mailbox there is no change, as decided: a browser that is still signed in (at most 24 hours after its sign-in, A12) proves it; otherwise staff can only move credit by hand (A19).

Proof: `src/lib/email-change.ts` > `requestEmailChange`, `confirmEmailChange`, `applyEmailChange`, `cancelEmailChange`; `src/app/(portal)/account/page.tsx`; `src/app/confirm-address/page.tsx`; `src/app/admin/customers/actions.ts` > `logEmailChangeAction`, `applyEmailChangeAction`, `cancelEmailChangeAction`; `src/lib/stripe-payments.ts` > `setStripeCustomerEmail`. Test: `tests/api/account-lifecycle.test.mjs` > "S3b: a signed-in customer changes the sign-in address: the new mailbox confirms, Ops applies it in one go, the old link and every session stop working, issued invoices stay as they are, and both addresses are told", "S3b: an address that already belongs to another account is never used: the form says nothing, the link says so, staff are told at once, a forced apply changes nothing" and "S3b: staff log a change for a customer: both mailboxes confirm by link, a lapsed request is not applied, and the customer can cancel"; `tests/unit/account-lifecycle.test.mjs`.

Status: partly. As decided, a change needs proof of the current mailbox: a lost mailbox without a signed-in browser still strands the account.

### A17. We use a shared inbox, for example security@, as the account address. Who can sign in?
Anyone who can read that inbox: the mailed link or code is the only key. Sign-in links, notices and report codes all go to that one address; opening a report still needs the report passphrase. The address gets at most 3 links per 15 minutes and 10 per 24 hours for everybody together (staff can reset that, A9), and one colleague signing out signs everybody out.

Proof: `src/lib/email-sender.ts` > `sendSignInEmail`; `src/lib/report-bundle.ts` > `sendDeliveryMail`; `src/auth.ts` > `events.signOut`. Test: shared use has no test.

Status: partly. There is no per-person access or trail.

### A18. A colleague needs access to the same account. Are there team accounts?
No. One account is one email address: there are no members, invitations or roles inside an account. A colleague only gets in by reading the account mailbox (A17). A different address is a separate account with its own balance, domains and reports.

Proof: `prisma/schema.prisma` > `User` (no team or member model). Test: no test.

Status: open.

### A19. I have two accounts under two addresses. Can they be merged?
Accounts cannot be merged, and domains, report keys, runs and reports cannot be moved. Staff can move credit by hand with two entries under "Manual adjustment" on the Payments page: a minus on one address and a plus on the other, each with a reason the customer reads in a notice, a mail and the ledger ("Adjustment by support: <reason>"). Added credit gets a fresh 42 days.

Proof: `src/app/admin/payments/actions.ts` > `adjustWalletAction`; `src/lib/wallet.ts` > `adjustWallet`. Test: `tests/api/money-admin.test.mjs` > "a manual adjustment adds or removes credit, shows its reason to the customer and is audited".

Status: partly. No merge, and no single transfer that books both sides together.

### A20. Please delete my account.
Since 3 December 2026 (scenario S3a) an account can be deleted; our staff carry the deletion through. Signed in, open Account, tick "I want my account deleted." and press "Delete account", or write to support, and staff with the Ops role log the request. The deletion is scheduled 7 days ahead: the Account page and a mail to the account address say "Your account is scheduled for deletion on 2026-12-09. Sign in before then to cancel." (with the real date), and signed in, "Cancel the deletion" stops it. Until then nothing is deleted, no credit can be added, no assessment can be queued and the address stays as it is. Before the date, staff with the Ops role download the customer's data as a JSON file (account, domains, proofs, runs, authorizations, payments, refunds, the ledger, invoices, credit notes, notifications, report keys and sign-ins; no findings, report content, key material or delivery codes), record how mailbox control was verified (the signed-in session that asked, or a mail from the account address) after checking open runs, abuse cases and invoices, and record the decision about unused credit. The rule: purchased credit goes back to the card when it is at least €50 and no abuse case is open, through a Stripe credit note when the top-up has an invoice; otherwise it is forfeited, and the ledger row says why. The Admin role may override the rule with a reason, and a refund above €100 waits for a second admin ("Waiting for a second approver."). After the 7 days the accounts job deletes the account once nothing holds it back: no run open, no abuse case open (nothing is deleted during an abuse case), checks and decision recorded, the refund gone through. Then every session ends; domains, runs with their events, sealed reports with their files on disk, delivery codes and report keys are deleted; the wallet goes to zero; and the account keeps no address, name or Stripe customer. Invoices, credit notes, payments, refunds and ledger rows stay 7 years for tax law, ownership proofs and run authorizations stay 2 years as security records (each authorization keeps the window and source address of its deleted run), and so do audit rows and abuse tickets. The old address then reads "Your account has been deleted. Invoices are kept for tax law; security logs for two years. Your reports are gone." The address is free again: signing in with it opens a new, empty account. A staff account is not deleted this way.

Proof: `src/lib/account-deletion.ts` > `requestDeletion`, `cancelDeletion`, `exportAccountData`, `verifyDeletion`, `decideDeletion`, `completeDeletion`, `runAccountDeletionJobs`; `src/lib/account-deletion-core.ts` > `refundRule`, `deletionBlockers`; `src/lib/wallet.ts` > `forfeitCreditInTx`; `src/app/(portal)/account/page.tsx`; `src/app/admin/customers/[id]/deletion.tsx`; `src/app/admin/customers/[id]/export/route.ts`; `src/app/admin/customers/actions.ts` > `logDeletionAction`, `verifyDeletionAction`, `decideDeletionAction`, `cancelDeletionAction`. Test: `tests/api/account-lifecycle.test.mjs` > "S3a: a customer asks for deletion: it is scheduled 7 days ahead with the scenario's sentence, top-ups pause, and the customer cancels it while signed in", "S3a: staff export, check and decide, unused credit goes back through a credit note, and after 7 days the account is deleted: sessions, domains, runs, the report file and keys gone, invoices and the ledger kept with their legal basis" and "S3a: below €50 the credit is forfeited and the ledger says why; an open abuse case forfeits too unless the owner overrides, a refund above €100 waits for a second admin, and the deletion waits for both"; `tests/unit/account-lifecycle.test.mjs`.

Status: works. Self-service deletion without staff is planned for later, as decided.

### A21. Staff: can I see when a customer last signed in, or from which device?
The last sign-in, yes. Every completed sign-in writes the audit row `auth.sign_in` with the network address and the browser, and every sign-out writes `auth.sign_out`. The customer page shows "Last sign-in: <time> UTC from <address>" with the browser, or "not recorded" for an account that has not signed in since these rows exist. There is no list of devices or open sessions; the audit page filtered on the account lists every sign-in.

Proof: `src/auth.ts` > `callbacks.jwt`, `events.signOut`; `src/app/admin/customers/[id]/page.tsx` > `AdminCustomerPage`. Test: `tests/api/admin-console.test.mjs` > "the customer page shows the last sign-in with its address and browser, and says when none was recorded".

Status: works.

## 2. Domain verification

### D1. In which ways can I prove that a domain is mine, and is one enough?
Five ways: DNS record, File on the site, Meta tag, Role mailbox, Signed authorization. One is enough; after the name of the domain the page asks "How do you prove it is yours?" and you choose one. Each success verifies the domain for 90 days.

Proof: `src/lib/verification.ts` > `METHOD_NAMES`, `completeVerification`. Test: `tests/api/verify-domains.test.mjs` > "the published record verifies the domain and is kept as evidence (D7)".

Status: works.

### D2. Which mailbox can receive the email code? Can I type my own address?
Only seven role mailboxes at exactly the domain you added: admin, administrator, hostmaster, postmaster, webmaster, security or abuse. Anything else is refused with "The code can only go to a role mailbox: admin, administrator, hostmaster, postmaster, webmaster, security or abuse." or "The mailbox must be at exactly this domain."

Proof: `src/lib/verification-core.ts` > `parseRoleMailbox`. Test: `tests/api/verify-critical.test.mjs` > "hole 2: a code goes to a role mailbox at the exact host and to nobody else (D1)".

Status: works.

### D3. None of those role mailboxes exists at our domain. What then?
Use one of the other four methods, or create one of the seven mailboxes. A code sent to a mailbox that does not exist still shows as on its way; when the bounce comes back you get a portal notification "Mail to <address> bounced" with "Choose another mailbox or another way to verify." After that the mailbox is refused: "We cannot mail that mailbox: an earlier message to it bounced or was reported as unwanted. Choose another role mailbox or another method."

Proof: `src/lib/verification.ts` > `sendEmailCode`; `src/app/api/webhooks/resend/route.ts` > `tellCustomer`. Test: `tests/api/mail-webhook.test.mjs` > "a hard bounce suppresses the mailbox, tells the customer and leaves an audit row".

Status: works.

### D4. The code mail did not arrive, the code expired, or I typed a wrong code several times.
A code is eight digits, valid for 15 minutes and allows 5 tries. Six digits get "Enter the eight digits from the mail." A wrong try shows "That code is not correct.", the fifth wrong try "Too many wrong codes. That code is locked. Request a new one.", a late try "That code has expired. Request a new one." "Send code" mails a new code that replaces the old one. How many depends on whether your account owns the domain, that is, holds a valid verification of it: an owner may ask 5 per hour for itself ("You requested several codes for this domain in the last hour. Wait before requesting another one."). All other accounts that hold the domain share 3 per hour and 10 per 24 hours ("Too many codes were requested for this domain. Try again later."), and what they ask never counts against an owner. Asking the same mailbox again within 20 seconds sends no second mail. Ten wrong codes for the domain within 24 hours, from any account, pause mailbox codes for 15 minutes; the page then says "Mailbox codes are paused until 14:32 UTC. Verify with DNS, a file or a meta tag instead." and offers no form (D23). A request during the pause gets "No code was sent: mailbox codes for this domain are paused.", a code "That code was not checked: mailbox codes for this domain are paused.", and the wrong code that started it "That code is not correct. Too many wrong codes were entered for this domain, so mailbox codes are paused."

Proof: `src/lib/verification.ts` > `sendEmailCode`, `confirmEmailCode`, `codeRefusal`; `src/lib/verification-core.ts` > `codeRequestRefusal`. Test: `tests/api/verify-email.test.mjs` > "five wrong codes lock the code, and then even the right one is refused", "accounts that do not own the host share three codes per hour for it, counted in the database (S4)" and "a verified owner can request five codes per hour for its host, counted in the database (S4)"; `tests/api/role-mailbox-hardening.test.mjs` > "strangers share 3 codes per hour and 10 per 24 hours for a host, and cannot use up the owner's own 5 per hour".

Status: works.

### D5. We receive code mails for our domain that nobody here asked for.
Any account can add any domain and request a code to its role mailboxes. The mail names the account that asked, and without the code nothing is verified. Accounts that do not hold a valid verification of the domain can together send 3 such mails per hour and 10 per 24 hours ("Too many codes were requested for this domain. Try again later."). An account that does hold one, the owner, has 5 per hour of its own, so a stranger cannot use up the owner's mailbox method. A stranger who enters wrong codes can at most pause mailbox codes: 15 minutes after the tenth wrong code within 24 hours, again for 15 minutes with every further one, and for 24 hours at the third pause within 24 hours, which also opens a ticket on the abuse desk. Nothing switches the method off by itself, and a stranger cannot switch it off. The first pause tells every owner, in the portal and by mail ("Mailbox codes for <domain> are paused"), and mails the abuse desk "Mailbox codes paused for a domain", with a link to the staff record and without the domain or the customer. A DNS record, a file and a meta tag keep working throughout.

If the mails keep coming, an owner can switch mailbox codes off on the Domains page: the domain, "Verify again", Role mailbox, "Mailbox codes for this domain" ("Switch mailbox codes off"); then nobody gets a code for the domain, in any account, until an owner switches them on again. Staff can do the same on the Verifications page with a reason; a switch-off by staff can only be undone by staff, and the owner then reads "Switched off by our staff on <date>. Only our staff can switch them on again: contact support." Every wrong code, pause, lift and switch is in the audit log under the target `host:<domain>`.

Proof: `src/lib/verification.ts` > `sendEmailCode`, `recordWrongTry`, `announcePause`, `switchMailboxByOwner`, `switchMailboxByStaff`, `liftMailboxPause`; `src/lib/abuse.ts` > `mailboxPauseAlertMail`. Test: `tests/api/role-mailbox-hardening.test.mjs` > "strangers share 3 codes per hour and 10 per 24 hours for a host, and cannot use up the owner's own 5 per hour", "the first pause tells the owner and the abuse desk, and opens no ticket" and "only a verified owner or staff can switch mailbox codes off, a stranger cannot, and while they are off nobody gets a code"; `tests/api/verify-email.test.mjs` > "accounts that do not own the host share ten codes per 24 hours for it (S4)".

Status: works. A stranger can still use up the shared 3 per hour and 10 per day, which also holds up a real owner whose account is not verified yet, and pause the method; using up the shared quota alerts nobody. Both are as decided in S4.

### D6. I added the DNS record and the check says it is not found.
It must be a TXT record named `_hackmywebsite.<your domain>` (only `_hackmywebsite` if your DNS panel adds the domain itself) whose whole value is the `hmw-verify=...` text on the DNS record screen. The portal asks your domain's own name servers as well as its own resolver, so a record counts as soon as your DNS provider has published it, usually within a few minutes. Messages: "We found no TXT record at that name yet. DNS changes can take a while. The value stays the same, so you can check again later." or "There is a TXT record at that name, but not with your value. Copy the value exactly as shown." "Check now" is limited to 30 checks per 10 minutes per account; after that: "Too many attempts in a short time. Wait a few minutes and try again."

Proof: `src/lib/verification.ts` > `liveCheck`; `src/app/(portal)/domains/actions.ts` > `verifyDomainAction`. Test: `tests/api/verify-domains.test.mjs` > "no record, a wrong value and a value inside a longer string do not verify"; `tests/unit/verify-net.test.mjs` > "a record our resolver does not know yet is found at the domain's own name servers". The check limit: no test.

Status: works.

### D7. I came back the next day. Is my value still the same, and is a code ever visible in the address bar?
Open Domains, follow the link on the domain's card and choose the method again: the DNS record, File and Meta tag screens show the same value as before. It has no end date. It changes only when staff withdraw a verification of that domain or you remove the domain from your account. The address bar carries the domain's internal id, the method, the step and a message key, never the value or a mailbox code.

Proof: `src/lib/verification-core.ts` > `publishValue`; `src/app/(portal)/domains/actions.ts` > `back`. Test: `tests/api/verify-domains.test.mjs` > "it is the same on every tab, on every visit and in a new session, and never in a URL".

Status: works.

### D8. The file method: which address is fetched, and what about a site that only answers on www or only on http?
The portal fetches `https://<your domain>/.well-known/hackmywebsite-verification.txt` and needs status 200 with your value on a line of its own. It uses HTTPS only, with a valid certificate, and follows up to three redirects within the same name or to its www form. When the bare domain gives no HTTPS answer at all (no address, no connection, no accepted certificate or no answer in time), the www form is fetched instead; a domain that does answer, with any status or redirect, is taken at its word. A site without HTTPS on either name cannot use the file or the meta tag. It reads "We could not connect to the site over HTTPS, on the domain or on its www form.", and the message ends with "If the site has no HTTPS, use the DNS record."

Proof: `src/lib/verification.ts` > `liveCheck`; `src/lib/verification-net.ts` > `fetchSite`, `fetchHttps`. Test: `tests/api/verify-domains.test.mjs` > "when only the www form has an address, the file is fetched there" and "when the domain gives no answer over HTTPS, the file is fetched from its www form"; `tests/unit/verify-net.test.mjs` > "when neither name answers, the name that exists speaks, and tryWww: false asks only once".

Status: works.

### D9. The file is there, but the check still says it is not found.
The screen of the method shows what we received at the last check: "Last result: ..." followed by, for example, "What we received: <address> answered with status 403." A firewall or bot protection that answers with 401, 403 or 451 gets its own message: "The site refused our request for the file. A firewall or bot protection is probably turning us away. Let our request through, or use the DNS record." A missing file (404 or 410), another status, other content and a redirect we do not follow each have their own message too. Staff see the same line in the domain's attempts list on the Verifications page.

Proof: `src/lib/verification.ts` > `statusFailure`, `liveCheck`; `src/app/(portal)/domains/panel.tsx` > `lastResult`; `src/app/(portal)/domains/messages.ts` > `ERROR_MESSAGES`. Test: `tests/api/verify-domains.test.mjs` > "the last result says what we received: blocked, not found, other content or a redirect we do not follow".

Status: works.

### D10. The meta tag method: where must the tag be, and what is compared?
The tag `<meta name="hackmywebsite-verification" content="hmw-verify=...">` must be in the head of the home page at `https://<your domain>/`, in the HTML as the server sends it; when the domain gives no HTTPS answer at all, the home page of the www form is read instead (D8). Its content must equal your value exactly. A tag in the body, in a comment, inside a script or style block, or added later by JavaScript does not count. Messages: "We found no hackmywebsite-verification meta tag in the head of the home page." and "We found the meta tag, but its content is not your value."

Proof: `src/lib/verification-core.ts` > `extractMetaValues`. Test: `tests/api/verify-domains.test.mjs` > "a tag that a visitor could have placed does not count".

Status: works.

### D11. Does a verification of example.com also cover www.example.com and other subdomains?
It covers the exact name and its www form, nothing else; the page says "Covers <domain> and www.<domain>." A name typed with www is stored without it. Any other subdomain, such as shop.example.com, must be added and verified as a domain of its own.

Proof: `src/lib/verification-core.ts` > `proofScope`, `checkHost`. Test: `tests/unit/verify-core.test.mjs` > "a proof covers the exact host and www for 90 days".

Status: works.

### D12. Can I add an IP address, localhost, an internal name, or a government domain?
No. An IP address gets "IP addresses are not accepted. Enter a domain name."; localhost or any single word "Enter a full domain name, for example example.com."; names like db.internal or printer.local "Local and internal names are not accepted. Enter a public domain."; .gov, .mil and gov, mil, gob, gouv or govt under a country code "Government and military domains are not accepted." A name whose domain or www form resolves to a private, loopback, link-local or reserved address gets "This host points at a private or reserved address. Only sites on a public address can be verified and tested." That is checked for every method: when you add the domain, at every "Check now" and every HTTPS request and redirect, when a mailbox code is sent and when it is entered, when a signed authorization is uploaded and when staff approve it, and at every run start.

Proof: `src/lib/verification-core.ts` > `checkHost`, `isPublicAddress`; `src/lib/verification.ts` > `hostAddresses`, `publicAddressCheck`, `recheckOwnership`; `src/lib/verification-manual.ts` > `approveManualRequest`. Test: `tests/api/verify-domains.test.mjs` > "hosts that can never be a target are refused with a reason (D5)"; `tests/api/verify-manual.test.mjs` > "an upload and an approval are refused while the host points at a private address (D5)"; `tests/api/verify-lifecycle.test.mjs` > "a role-mailbox proof for a host that now points at a private address fails (D5)".

Status: partly. Government names under other labels (for example go.jp, gc.ca) pass.

### D13. My site is on shared hosting or on a platform subdomain. Can I verify and test it?
A site on shared hosting with its own domain verifies like any other; nothing looks at who else uses the server. A platform subdomain such as myshop.someplatform.com can be added and verified too, if the platform lets you place the file or the meta tag. Only the bare suffix itself is refused (for example github.io or myshopify.com): "That is a public suffix that many sites share, not a domain of your own. Enter your own domain."

Proof: `src/lib/verification-core.ts` > `isPublicSuffix`. Test: `tests/unit/verify-core.test.mjs` > "bare public suffixes are refused, names under them are not (D5)".

Status: partly. There is no rule, warning or staff review for a host on somebody else's platform, although the provider policy asks us to stay away from shared infrastructure.

### D14. We are an agency and test a client's site. How does the signed authorization work?
You download a statement that names the site, your account and a reference, have it signed by a person who may authorize testing (for an agency: someone at the client), and upload a scan or photo (PDF, PNG or JPG, at most 10 MB) with the signer's name, job title, organisation, business email and phone. Staff get a mail about the upload and confirm the signer through a separate channel. Meanwhile the domain shows "In review" and the other methods stay available. Approval verifies the domain for 90 days from the approval, as the current statement (version 2) says, and you get a notification and a mail "Signed authorization for <domain> approved". A rejection comes with the reason, the page shows "The last document was not accepted", and you can upload again. The client can also simply place the DNS record, file or meta tag for you.

Proof: `src/lib/verification-manual.ts` > `submitManualRequest`, `approveManualRequest`, `rejectManualRequest`; `src/lib/verification-core.ts` > `authorizationLetter`. Test: `tests/e2e/verify-domains.spec.mjs` > "a signed authorization is uploaded by the customer and approved by staff"; `tests/api/verify-manual.test.mjs` > "new requests are signed under version 2, which counts the 90 days from the day staff confirm it".

Status: works.

### D15. Staff: how do I approve or reject a signed authorization?
Open Verifications, pick the request under "Signed authorizations waiting for review" and click Review. You see the signer's details, what the document must name, the statement version and a link that downloads the document. To approve, choose how you confirmed the signer, write a note of at least 10 characters and press "Approve for 90 days"; the domain's address is checked first, and a private address or a failed lookup stops the approval. To reject, choose what you did to check the request ("No contact: the document itself was not acceptable" or a contact channel) and write a reason of at least 10 characters, which the customer reads. A request from your own account is refused: "You cannot decide on a request from your own account. Ask another member of staff." Approval, rejection and every download go to the audit log.

Proof: `src/app/admin/verifications/actions.ts` > `approveRequestAction`, `rejectRequestAction`; `src/lib/verification-manual.ts` > `approveManualRequest`, `rejectManualRequest`, `isRequester`. Test: `tests/api/verify-manual.test.mjs` > "an approval needs a channel and a note, then verifies the domain with a full proof", "a rejection needs a reason, tells the customer and lets them upload again" and "staff cannot decide on a request from their own account"; `tests/unit/verify-core.test.mjs` > "rejection channels add 'no contact' to the review channels, and approval still needs real contact (D6)".

Status: works.

### D16. How long does a verification stay valid, and am I warned before it runs out?
90 days from the moment the proof succeeds; for a signed authorization, from the staff approval (for an older statement without a version line, from its upload). You are warned once, seven days before the date, by a notification and a mail "Verification of <domain> expires in N days", and the Domains list shows "(N days left)" during the last 14 days. You can renew early: a new proof is valid for 90 days from that day.

Proof: `src/lib/verification-core.ts` > `validUntilFrom`; `src/lib/verification.ts` > `runVerificationJobs`. Test: `tests/api/verify-lifecycle.test.mjs` > "the customer is reminded once, seven days before the date".

Status: works.

### D17. My verification is older than 90 days. What do I see and how do I renew?
Once the date has passed the domain shows "Expired" ("Expired on <date>. Verify again to start new assessments.") and cannot be chosen for a new assessment. A background job named "verification" runs every hour (first run an hour after a restart), marks the domain expired and sends a notification and a mail "Verification of <domain> has expired". To renew, click "Verify again" and use any method. If your DNS record, file or meta tag is still in place, one press on "Check now" is enough.

Proof: `src/lib/verification.ts` > `runVerificationJobs`; `src/lib/scheduler.ts` > `JOBS`, `startScheduler`. Test: `tests/api/verify-lifecycle.test.mjs` > "the job marks a lapsed verification EXPIRED once and tells the customer".

Status: works.

### D18. Can I remove a domain from my account?
Yes. The domain's panel has "Remove domain" with a confirmation step. The domain leaves your list and frees its place (an account holds at most 50 domains at a time), its verification ends at once and an open signed authorization request is closed; the ownership proofs stay on record, marked as given up, together with the authorization records of earlier runs. Removal is refused while a run for the domain is open: "This domain has an assessment that is queued, running or waiting. Cancel it or wait until it has finished, then remove the domain." You can add the domain again later and verify it anew with a new value to publish; staff still see a removed domain, marked as removed.

Proof: `src/lib/verification.ts` > `removeDomain`, `addDomain`; `src/app/(portal)/domains/actions.ts` > `removeDomainAction`. Test: `tests/api/verify-remove.test.mjs` > "it leaves the list, its proofs and authorization records stay, and it is audited" and "an open assessment blocks it with a plain message, and once it has ended the domain can go".

Status: works.

### D19. Another account has verified the same domain. Is that allowed, and is anyone told?
It is allowed: an agency and its client may both hold a proof. Each account adds the domain itself and gets its own value, so both can be verified at the same time. Neither account gets a message. Staff see it on the Verifications page, under "Hosts verified by more than one account" and as "Also verified by ..." on the domain's proof record. Only the role mailbox method reaches the domain's own people, because the code mail names the account that asked.

Proof: `src/lib/verification.ts` > `sharedHosts`, `otherHolders`, `addDomain`; `src/app/admin/verifications/page.tsx` > `AdminVerificationsPage`. Test: `tests/api/verify-domains.test.mjs` > "two accounts get different values for the same host"; `tests/api/verify-lifecycle.test.mjs` > "it shows which other accounts hold a valid proof for the same host, until they remove theirs (PORTAL-QA D19)".

Status: works.

### D20. I sold the domain or lost control of it. Is my old verification still valid?
Nothing ends by itself: the verification stays valid until its 90 days are over, unless you remove the domain from your account, which ends it at once (D18). DNS record, file and meta tag proofs are looked up again when a run starts, so no run starts once the record, file or tag is gone. Role mailbox and signed authorization proofs are not looked up again: only status, date and the host's address count, so they stay usable until the date. Staff can end a verification too (Verifications page, "Withdraw", with a reason). A verification by the new owner's own account does not end the old one.

Proof: `src/lib/verification.ts` > `recheckOwnership`, `removeDomain`, `revokeDomain`. Test: `tests/api/verify-lifecycle.test.mjs` > "a role-mailbox proof passes on status and date; only the host's address is looked up (D5)"; `tests/api/verify-remove.test.mjs` > "it leaves the list, its proofs and authorization records stay, and it is audited".

Status: partly. Mailbox and signed proofs outlive a loss of control for up to 90 days unless the old owner removes the domain.

### D21. Staff withdrew my verification. What happens to my runs, and can I verify again?
Queued and waiting runs for that domain are cancelled at no charge and what was held for them returns to your balance. A run that is already working gets a stop order and is not charged. You get a notification and a mail "Verification of <domain> was withdrawn" with the reason, and the Domains card says "Withdrawn by our staff. You can verify again." You can verify again with any method, but the value to publish has changed, so an old DNS record, file or tag no longer counts.

Proof: `src/lib/verification.ts` > `revokeDomain`; `src/lib/run-lifecycle.ts` > `cancelRunsForDomain`. Test: `tests/api/verify-runs.test.mjs` > "queued and parked runs are cancelled, the hold comes back and the customer reads why".

Status: works.

### D22. What exactly is stored as proof when a verification succeeds, and can it be changed afterwards?
Each success writes one new proof record: account, domain name, method, time, valid-until date, the customer's IP address and browser, what it covers, the evidence and a hash of it. The evidence is what was seen: the TXT values, the file's content, the page's tag, the mailbox with send and confirm times (never the code), or the signer, the document's hash and the staff review. The portal has no function that edits or deletes a proof; the only later change is the mark "revoked" with who, when and why, set by a staff withdrawal or when the customer removes the domain. The database itself does not enforce this.

Proof: `src/lib/verification.ts` > `completeVerification`; `prisma/schema.prisma` > `OwnershipProof`. Test: `tests/api/verify-email.test.mjs` > "the right code verifies the domain for 90 days and leaves one complete proof (D7)".

Status: works.

### D23. Could somebody get a domain verified without controlling it?
The two holes found in the first audit are closed. Choosing the role mailbox creates nothing. A code exists only after "Send code", goes to one of the seven role mailboxes at the exact domain, and is never returned to the browser, shown on a page or put in an address. Since 3 December 2026 (S4) the code is eight digits from the server's cryptographic random source, 100,000,000 possible codes; a six-digit code is refused with "Enter the eight digits from the mail." before it costs a try. Only a keyed hash bound to the domain row of the account that asked is stored, it is compared in constant time, it works once, a new code replaces it, and the mail text is wiped once the mail has left. Domains of mail providers (gmail.com, outlook.com and the like), where a role mailbox can belong to anybody, do not get the role mailbox method. Limits: a code lives 15 minutes and allows 5 tries, and wrong codes are also counted per domain name over 24 hours, over all codes and all accounts: the tenth pauses mailbox codes for that domain for 15 minutes, in every account; while ten or more stand, every further wrong code starts a new 15-minute pause, and the third pause within 24 hours lasts 24 hours and opens a ticket on the abuse desk. During a pause no code is sent or checked, and nothing is spent on an open code. A guesser therefore gets at most 12 wrong codes per domain in about 24.5 hours: about 1 chance in 8.5 million per day, about 0.001% over 90 days, and every code is mailed to the domain's own role mailbox. The first pause tells the owners and the abuse desk (D5). The local development shortcut is ignored on a real host.

Proof: `src/lib/verification.ts` > `sendEmailCode`, `confirmEmailCode`, `recordWrongTry`, `devVerify`; `src/lib/verification-core.ts` > `generateCode`, `normalizeCode`, `hashCode`, `safeEqual`, `pauseAfterWrongTry`, `isMailProviderDomain`. Test: `tests/api/verify-critical.test.mjs` > "hole 1: a mailed code never appears in a URL or on the page (D2)"; `tests/api/verify-email.test.mjs` > "a mail-provider domain is not offered the role mailbox, and a request that gets through anyway is refused (PORTAL-QA D23)"; `tests/api/role-mailbox-hardening.test.mjs` > "codes are eight digits: a mailed code verifies, a six-digit code is refused before it costs a try, and a code works once", "ten wrong codes across codes and accounts pause mailbox codes for 15 minutes, not 7 days, for everyone" and "while ten wrong codes stand in the 24 hours each further wrong code pauses again, and the third pause lasts 24 hours and opens a staff ticket"; `tests/unit/verify-core.test.mjs` > "codes are eight digits from a cryptographic source and are stored as a keyed hash (S4)".

Status: works. The guessing chance above is what remains by decision (S4, D10). The constant-time comparison is checked in the source, not measured.

### D24. Is ownership checked again when a run starts?
Yes. A domain that was withdrawn, never verified or is past its date fails for every method. For every method the domain and its www form are then resolved: a private or reserved address is a definite failure, and a host without any address passes this step. For role mailbox and signed authorization proofs that is all. For a DNS record proof the TXT record is read again; for file and meta tag proofs the file or the home page is fetched again. Value found is a pass; value gone or a redirect elsewhere is "proof missing". A failed lookup, a timeout, a certificate or server error decides nothing. What happens to the run is in R13 to R16.

Proof: `src/lib/verification.ts` > `recheckOwnership`, `publicAddressCheck`, called by `src/lib/run-lifecycle.ts` > `checkOwnershipAtStart` (used by `src/lib/worker-service.ts` > `startGate`) and by `src/app/admin/verifications/actions.ts` > `recheckDomainAction`. Test: `tests/api/verify-lifecycle.test.mjs` > "a DNS proof is looked up again: present passes, removed fails, a broken lookup decides nothing" and "a role-mailbox proof for a host that now points at a private address fails (D5)"; `tests/api/runs-ownership.test.mjs` > "the host now points at a private address: the run is parked with a sentence about the address, and returns by itself once the address is public again". Re-check of a meta tag proof: no test.

Status: works.

## 3. Balance and payments

### M1. How do I add balance, and what are the minimum, the maximum and the currency?
A top-up is optional since the fixed packages: a test that the balance does not cover is paid at its own checkout (M28). To top up anyway, press a button such as "Add €50.00" under "Top up, optional" on the wallet page, or fill in "Custom amount (EUR), excluding VAT" and press "Add balance". You pay by card on Stripe's page and return to the wallet. Above the buttons the page says "Amounts exclude VAT. Where VAT applies, Stripe adds it at checkout, and your balance gets the amount you choose.": you pay the amount plus the VAT that Stripe Tax computes, and the balance gets the amount itself (M25). A top-up is €50 to €100,000, always in euros. Outside that you see "Enter an amount of at least €50." or "A single top-up can be at most €100,000."; after 10 attempts in 10 minutes "Too many top-up attempts. Try again in a few minutes."

Proof: `src/app/(portal)/wallet/actions.ts` > `topUpAction`; `src/lib/pricing.ts` > `parseTopupAmount`; `src/app/(portal)/wallet/page.tsx` (the VAT sentence). Test: `tests/api/money-topup.test.mjs` > "amounts a client can post: only €50 to €100,000 starts a checkout"; `tests/api/invoice.test.mjs` > "a Dutch consumer's top-up of €100 gives a paid invoice with 21% VAT, €100 in the wallet, and the invoice number on the wallet page and the payments page".

Status: works.

### M2. I left Stripe's payment page without paying. What happens?
Stripe's back link returns you to the wallet with "Checkout cancelled. Nothing was charged."; that checkout is closed for good and shows "Cancelled". Closing the tab leaves it "Not paid yet" with "Finish payment" until it expires, then "Expired, not paid".

Proof: `src/lib/stripe-payments.ts` > `cancelStripeCheckout`. Test: `tests/api/money-topup.test.mjs` > "cancelling closes the session at Stripe and our payment: it can never be paid or credited later".

Status: works.

### M3. I paid and I am back on the wallet page, but the balance has not changed.
While the payment is not confirmed the wallet says "Confirming your payment with the payment provider. This page refreshes by itself." and asks Stripe again every 4 seconds. After ten tries it stops with "We are still waiting for the payment provider to confirm this payment. You get a notification as soon as the balance is added. Nothing is added before that." and the payment shows "Not paid yet". Once confirmed: "Balance added. You can start an assessment now." If it stays stuck, staff can press "Re-sync with Stripe" (M8).

Proof: `src/app/(portal)/wallet/page.tsx` > `returnBanner`. Test: `tests/api/money-topup.test.mjs` > "back without having paid: the page says it is confirming, credits nothing and stops asking after ten tries".

Status: works.

### M4. My payment is still pending. When is the balance added, and what if the payment fails afterwards?
Checkout offers cards only, and a card payment is confirmed when checkout completes, so normally nothing stays pending. If a later-settling method were ever used, nothing is added at checkout: the payment stays "Not paid yet" and the balance is added, with the usual "Balance added" mail, when Stripe reports the money as received. If it fails, the payment is closed as "Not completed"; nothing was added, so nothing is taken back.

Proof: `src/lib/stripe-core.ts` > `buildCheckoutParams`, `evaluateCheckoutSession`. Test: `tests/api/money-webhook.test.mjs` > "completed but not paid waits; the later payment credits it once".

Status: partly. A failed later-settling payment sends no notice or mail. This only matters if a bank method is switched on.

### M5. I clicked the top-up button twice, or I paid twice.
A second press for the same amount within ten minutes goes back to the checkout that is still open: one checkout, one line under "Payment history". Another amount, a press after ten minutes, or a checkout that is no longer open at Stripe opens a new checkout with its own line. Nothing is charged until you pay on Stripe's page, and one checkout is credited once only. Completing two different checkouts means two charges and two credits: two lines "Paid", each with a "Receipt" link. Support can send an unused second top-up back to the card (M21). The same goes for paying for one test (M28): the same package for the same domain asked again within ten minutes goes back to the checkout that is still open, and one paid checkout queues one test.

Proof: `src/lib/stripe-payments.ts` > `createStripeTopup`, `openCheckoutUrl`; `src/lib/wallet.ts` > `openTopupPayment`, `creditPayment`; `src/lib/test-orders.ts` > `startTestOrder`. Test: `tests/api/money-topup.test.mjs` > "a second press for the same amount within ten minutes goes back to the checkout that is still open; later, or for another amount, a new one starts"; `tests/e2e/money-wallet.spec.mjs` > "pressing the same top-up button again leads back to the checkout that is still open, and paying it credits once"; `tests/api/packages.test.mjs` > "paying for one test: one checkout for exactly the euro price whose line names the test, and the webhook queues the run once".

Status: works.

### M6. Stripe's confirmation arrives twice, or two arrive at the same moment. Is the balance credited twice, or lost?
Neither. The first confirmation marks the payment paid and adds the balance in one guarded step; every other copy finds it paid and changes nothing, also when ten arrive together, and you get one "Balance added" mail. If our side fails, Stripe is told to send it again. The return page, the staff re-sync and the hourly job (for payments open longer than 25 hours) each fetch the result from Stripe as well.

Proof: `src/lib/wallet.ts` > `creditPayment`. Test: `tests/api/money-webhook.test.mjs` > "ten signed copies at the same moment credit exactly once".

Status: works.

### M7. Can I see the "Balance added" message without having paid?
No. "Balance added. You can start an assessment now." appears only when the payment named in the address is yours and is really marked paid. The success address without a payment, with someone else's payment or with a made-up one shows no message and adds nothing.

Proof: `src/app/(portal)/wallet/page.tsx` > `returnBanner`. Test: `tests/api/money-topup.test.mjs` > "the success address alone proves nothing: no banner without a paid payment of this customer".

Status: works.

### M8. Staff: a customer paid, but the balance was never added. What do I do?
On the admin Payments page, find the payment that says "Not paid yet" and press "Re-sync with Stripe". You get "Stripe reports this payment as paid. It is now credited." or "Nothing changed: Stripe still reports this payment as not paid." Each press is audited.

Proof: `src/app/admin/payments/actions.ts` > `resyncPaymentAction`. Test: `tests/api/money-admin.test.mjs` > "re-sync credits a payment that was paid at Stripe but whose webhook never arrived".

Status: works.

### M9. What does a test cost, and can I choose another amount?
Every test has the fixed price of its package, excluding VAT: Quick scan €249, Pentest €990, Deep €2,490 (the card says "from €2,490"; the portal holds and charges exactly €2,490). There is no amount to choose: the form has no budget field, the price comes from `src/lib/packages.ts`, and a budget or price sent along with the form is ignored. A package the portal does not sell is refused with "Choose a package." and nothing is queued or held. Larger or recurring work (several domains, periodic tests) is not sold in the portal: the line "Larger or recurring" with "On request", under the packages, has the link "Ask for a quote", a mail to support with the subject "Larger or recurring tests". The money side still refuses a hold outside €50 to €10,000, as a guard.

Proof: `src/lib/packages.ts` > `PACKAGES`, `ON_REQUEST`; `src/app/(portal)/assessments/actions.ts` > `createAssessmentAction`; `src/lib/wallet.ts` > `createRunWithHold`. Test: `tests/api/runs-gates.test.mjs` > "only the three packages are sold, at their price: anything else is a friendly refusal, never an error page, and a posted budget changes nothing (D13)"; `tests/api/packages.test.mjs` > "the new-assessment page offers the three packages at their euro prices and a fourth card on request, without a budget field".

Status: works.

### M10. What does a run cost, and where do I see the amount?
A completed test costs the price of its package, whatever the scanner used, and a clean result keeps only the clean fee of its package (M13: €50, €125 or €275 for a Quick scan, Pentest or Deep test on the Flash agents, €100, €170 or €390 on Elite). The scanner reports only its own cost; for a test that ends early with a partial result, or that you stop while it is being worked on, the portal multiplies that cost by 12.5 and rounds up to the cent: you pay the work done, never more than the price. Failed, inconclusive and never-started runs cost nothing, and so does a free retest queued before that offer ended on 9 December 2026, whatever its result (R32). A charge figure sent by the scanner is ignored. The scanner works within an internal budget of the price divided by 12.5. You see the amount on the run page under "Charged" and in the wallet. The internal cost and the multiplier are not shown to customers.

Proof: `src/lib/wallet.ts` > `settleRun`; `src/lib/pricing.ts` > `computeSettlement`; `src/lib/run-lifecycle.ts` > `finishRun` (the only caller of `settleRun`); `src/lib/test-orders.ts` > `queueTestRun` (the internal budget). Test: `tests/api/money-settlement.test.mjs` > "a completed run with findings pays its package price, whatever it used; a partial run pays min(price, ceil(cost x 12.5))"; `tests/api/packages.test.mjs` > "a completed test with findings pays its package price, whatever the swarm used", "a partial result pays what it used, cost times the markup, and never more than the package price" and "a test the customer stops while it is being worked on still pays the work done, up to the price, as the authorization says"; `tests/unit/money-wallet-db.test.mjs` > "PARTIAL and CANCELLED are metered, FAILED and INCONCLUSIVE cost nothing".

Status: works. That a test stopped while it is being worked on pays the work done, as before and as the authorization says, was accepted as built on 3 December 2026 (open point 17).

### M11. The run used up its budget. What happens?
The portal tells the scanner that the budget is used up once the work it reported is worth the price of the package. The scanner stops exploring, writes the report and hands it in. The scanner program as it stands then reports the run as PARTIAL ("The run ended early with a partial result."). The charge is exactly the price, never more.

Proof: `src/lib/worker-service.ts` > `workerView`; `../../worker/worker.mjs` > `processRun`. Test: `tests/api/runs-lifecycle.test.mjs` > "the charge never passes the cap, whatever cost the worker reports".

Status: partly. The portal only signals: a scanner that ignores the signal runs on until the time limit, although the charge stays capped, and the name of the result is the scanner's choice.

### M12. The run failed. Do I pay?
No. The full hold returns. The page shows FAILED with "The run ended before a report could be sealed. Nothing was charged and the hold is back on your balance."; a notification and a mail "Assessment failed for <domain>" say the same. Nothing is retried after a final failure: queue a new run.

Proof: `src/lib/run-lifecycle.ts` > `finishRun`, `announceFinish`. Test: `tests/api/runs-lifecycle.test.mjs` > "a failed run costs nothing and the customer is told, in the portal and by mail"; `tests/api/money-settlement.test.mjs` > "FAILED and INCONCLUSIVE cost nothing, whatever the worker spent".

Status: works.

### M13. Nothing was found. What do I pay?
The clean fee of the package: the completed test is charged its price, and we keep the clean fee of its package and model and credit the rest back (2026-12-10). On the Flash agents a Quick scan keeps €50.00 and gets €199.00 back at once, a Pentest keeps €125.00 and a Deep test €275.00; on Elite the fees are €100.00, €170.00 and €390.00, so a clean Elite Quick scan gets €261.00 back at once. The credit of every clean Pentest and Deep test is above €300, so it waits for staff first (M14). A result counts as clean only when the run is COMPLETE, a sealed report was uploaded, the scanner's closing message says coverage was complete, and its findings hold nothing confirmed at medium or higher and nothing suspected at high or critical (an unknown severity counts as medium, an unknown status as confirmed). The wallet shows the lines Release, Charge and Clean credit, and you get the notice and mail "Clean result: €X credited back".

Proof: `src/lib/pricing.ts` > `isCleanResult`; `src/lib/run-lifecycle.ts` > `finishRun`; `src/lib/wallet.ts` > `settleRun`. Test: `tests/api/money-settlement.test.mjs` > "a clean result under €300: the price is charged, all but €50.00 comes back at once, and the customer gets one mail about it"; `tests/api/packages.test.mjs` > "a clean Quick scan keeps €50: the rest of the price comes back to the balance".

Status: works.

### M14. My clean result credit is above €300. Why is it not on my balance yet?
A credit above €300 is not applied by itself; with the fixed packages that is the credit of every clean Pentest and Deep test, the price less the clean fee of its package (€125 for a Pentest, €275 for a Deep test on Flash; €170 and €390 on Elite, see [`CLEAN-FEE-PER-PACKAGE.md`](CLEAN-FEE-PER-PACKAGE.md)): the full charge stands and the credit waits under "Clean results waiting for a decision" on the admin Payments page, where a staff member with the Ops or Admin role presses "Approve credit" or "Decline" (a decline needs a note and acts at once). Such a credit is always above €100, so "Approve credit" is a request: "Waiting for a second approver.", and a different member of staff with the Admin role approves it before the credit is added (S7). There is no time limit for the decision on the credit itself; a request to approve it lapses after 7 days and can be asked again. Meanwhile you see "Clean result credit is being checked" (notice and mail), a banner on the wallet page and "Credit under review" on the run page. The decision sends "Clean result credit added" or "Clean result credit not applied". An approved credit is added as fresh 42-day credit of the top-ups that paid for the run, so it can also go back to the card (M21).

Proof: `src/lib/wallet.ts` > `settleRun`, `decideCleanCredit`; `src/app/admin/payments/actions.ts` > `decideCleanCreditAction`, `approveMoneyAction`. Test: `tests/api/money-settlement.test.mjs` > "a clean result with a credit above €300 waits for staff: the full charge stands, approving adds the credit once, declining moves nothing"; `tests/api/runs-money.test.mjs` > "a clean credit above €300 waits for staff, the full charge stands until then, and the run page says the credit is under review"; `tests/api/money-admin.test.mjs` > "a clean credit above €300 waits in the review queue; approving it credits the customer once" (the second approver); `tests/api/staff-roles.test.mjs` > "a request that is rejected moves nothing, and approving a clean-result credit waits for a second approver too".

Status: works.

### M15. Two runs are queued at the same instant. Can they together hold more than my balance?
No. Checking the balance and holding the price is one step per customer: the second request waits and then sees what is left. The test that does not fit is refused with "Your available balance no longer covers this package. Choose it again to pay for it at checkout." and nothing is held for it.

Proof: `src/lib/wallet.ts` > `createRunWithHold`. Test: `tests/unit/money-wallet-db.test.mjs` > "eight simultaneous runs with money for one: exactly one is queued".

Status: works.

### M16. After a run my balance is lower than the price of a package. Can I still use it?
Not on its own. A test starts from the balance only when the available balance covers its whole price: the form then says "Start with €249 from your balance". Below that the button reads "Pay €249 and start", and the checkout charges the whole price: the leftover is not taken off it and stays on the balance (open point 17). A top-up that brings the balance up to a price lets the next test start from the balance, and the leftover is used first. Otherwise the leftover expires 42 days after its own top-up, or support can refund it to the card (M21).

Proof: `src/app/(portal)/assessments/new/page.tsx` > `NewAssessmentPage`; `src/app/(portal)/assessments/actions.ts` > `createAssessmentAction`. Test: `tests/e2e/runs-customer.spec.mjs` > "what is missing before a run can be queued is named, with the way to fix it"; `tests/api/packages.test.mjs` > "the new-assessment page offers the three packages at their euro prices and a fourth card on request, without a budget field".

Status: works.

### M17. The page shows enough balance, but queueing is refused. Why?
Not because of expired credit: every page that shows the balance (the header, the dashboard, the new assessment page and the wallet) first takes off credit that passed its 42 days, and queueing checks the same figure. "Your available balance no longer covers this package. Choose it again to pay for it at checkout." then means that between opening the page and pressing the button the available balance dropped below the price, for example because another test was queued; money held for other open runs does not count. Choosing the package again offers the checkout. Other refusals have their own message on the form, for example a domain or an account under review (S28).

Proof: `src/lib/wallet.ts` > `walletForDisplay`, `createRunWithHold`; `src/app/(portal)/layout.tsx` > `PortalLayout`; `src/app/(portal)/assessments/actions.ts` > `createAssessmentAction`. Test: `tests/api/money-wallet-page.test.mjs` > "once credit has expired, the wallet page, the dashboard, the new assessment page and the header show the same available balance, whichever is opened first"; `tests/unit/money-wallet-db.test.mjs` > "expired credit cannot pay for a new run".

Status: works.

### M18. When does my credit expire, in which order is it used, and which reminders do I get?
Each top-up is its own block of credit that expires 42 days after it was added. What is left of it then expires, except the part reserved for an open run. Charges use the credit that expires first. "Credit lots" on the wallet shows "€X left", "expires <date>" and, from 12 days before, a chip such as "4 days left"; expired credit is in the ledger as "Unused credit expired after 42 days". Notices and mails: "Credit expires in 12 days", "Credit expires in 4 days", then "Credit expired"; credit that came back from a run with a new date (M19) gets no reminder. The job is called `credits` and runs every 60 minutes; opening any portal page also removes expired credit.

Proof: `src/lib/wallet.ts` > `expireCreditLots`; `src/lib/scheduler.ts` > `JOBS`. Test: `tests/api/money-credits-job.test.mjs` > "the job reminds once at 12 days and once at 4 days before credit expires".

Status: works.

### M19. My credit reaches its expiry date while a queued or running run holds it. What happens?
The held amount does not expire while the run is open; the wallet shows it as "past its date since <date>" with the chip "kept for your active run". When the run ends, the charge is paid from that credit first. What the hold gives back from credit whose 42 days are over, or end within 7 days, stays valid for 7 days after the run ended. The wallet shows that lot as "came back from a run, valid 7 days from then", the ledger reads "Hold released: €X of it stays valid until <date>", and the customer gets the notice and mail "Released credit stays valid until <date>". Credit with more time left keeps its own date.

Proof: `src/lib/pricing.ts` > `planLotExpiry`, `planHoldRelease`; `src/lib/wallet.ts` > `settleRun`. Test: `tests/api/money-settlement.test.mjs` > "credit that passes its 42 days while a run holds it is kept for that run; what the run leaves over stays valid for 7 more days (D11)"; `tests/unit/money-wallet-db.test.mjs` > "a run that ends at €0 after the date gives the whole hold back, usable for 7 days".

Status: works.

### M20. What do the lines on my wallet page mean?
Top-up is money paid in; the payment for one test reads "Payment for Pentest of example.com" (M28). Hold ("Price held for a run") reserves a test's price and lowers what is available, not the balance. Release ("Hold released", or "Hold released: €X of it stays valid until <date>" when part of it got a new date, M19) returns the whole hold when the run ends. Charge ("Charged for the run", for a stopped run "Charged for the work done before the run was stopped") is what the run used. Clean credit returns part of a charge. Refund is credit sent back to the card or taken out for a dispute. Expiry is credit past its 42 days. Adjustment is a correction by support, or credit returned after a failed refund or a won dispute. Every hold gets a release line when its run ends; a charge line follows only when something was charged, so a failed run shows hold and release only.

Proof: `src/app/(portal)/wallet/ledger-text.ts` > `describeLedgerEntry`; `src/lib/wallet.ts` > `settleRun`. Test: `tests/unit/money-ledger-text.test.mjs` > "every ledger kind has a plain sentence"; `tests/e2e/money-settlement.spec.mjs` > "four runs with four endings: for each one the wallet's rows add up to what its run page says was charged".

Status: works.

### M21. Can I get my unused balance paid back to my card?
Only through support: the portal has no refund button. Staff with the Ops or Admin role refund per payment (a top-up, or the payment of one test) on the admin Payments page ("Refund unused credit": amount, reason, "Send back to card"). Up to €100 the refund happens at once. Above €100 it waits: the page says "Waiting for a second approver.", and only when a different member of staff with the Admin role approves it does the credit leave the balance and Stripe send the money back (S7). Only unused credit of that top-up can go back, never held, spent or expired credit. The credit leaves the balance first (ledger: "Refunded to your card"), the payment shows "Paid, partly refunded" or "Refunded", and the customer gets the notice and mail "Refund sent". If Stripe refuses, the credit returns at once with "Refund could not be sent". Every refund is audited. A card top-up with a Stripe invoice (every Checkout top-up since S3f) is refunded through a Stripe credit note on that invoice: the note credits the refunded amount plus its share of the VAT, Stripe refunds that total to the card, the balance and the ledger move the amount without VAT, and the invoice does not change. The notice then says, for example, "€40.00 of unused credit is on its way back to your card, €48.40 with the VAT you paid on it."; the credit note is listed with its invoice on the wallet page and on the Payments page. Above €100 the credit note is made only when the second person approves. A top-up without an invoice (paid before S3f) is refunded as before, without a credit note. A clean-result credit approved after review goes back to the top-ups that paid for the run, so it is refunded the same way, as unused credit of such a top-up; only a part that no paid top-up covers (for example when the run was paid with credit from a manual adjustment) is credit of its own and cannot go to a card.

Proof: `src/lib/stripe-payments.ts` > `refundTopup`, `refundThroughCreditNote`, `invoiceForRefund`; `src/lib/wallet.ts` > `refundPayment`, `noteRefundCardAmount`, `cleanCreditParts`; `src/lib/money-approvals.ts` > `approveMoneyApproval`. Test: `tests/api/money-admin.test.mjs` > "refunding a card payment sends the money back through Stripe, and Stripe's own report adds nothing" and "an approved clean credit is unused credit of the top-up that paid for the run: a normal refund of that top-up sends it back to the card"; `tests/unit/money-wallet-db.test.mjs` > "an approved clean credit without a top-up to go back to is credit of its own"; `tests/api/staff-roles.test.mjs` > "OPS asks for a €500 card refund: Waiting for a second approver; an ADMIN approves, only then the ledger and Stripe move, and the audit row names both"; `tests/api/invoice.test.mjs` > "a refund of part of the unused credit is one credit note on the invoice: the card gets the share with VAT, the wallet moves the share without, and the invoice does not change", "above €100 the refund waits for a second admin, and the credit note is only made when the money moves on approval" and "a top-up without an invoice is still refunded the old way: a plain card refund, no credit note".

Status: works.

### M22. My refund never arrived on my card. What now?
When the bank sends a refund back, the credit returns to the balance with a fresh 42 days and the customer gets the mail "Refund could not be sent". Staff find it under "Card refunds that did not arrive". A second refund to that card is blocked, so staff agree another way with the customer, remove the credit by manual adjustment and press "Mark handled" with a note.

Proof: `src/lib/wallet.ts` > `failRefund`; `src/app/admin/payments/actions.ts` > `handleFailedRefundAction`. Test: `tests/api/money-webhook.test.mjs` > "a refund that fails at the bank later gives the credit back, once, whichever event reports it".

Status: works.

### M23. A refund was made directly in the Stripe dashboard instead of in the staff console. Is the wallet corrected?
Yes, when Stripe reports it. The part we had not recorded is taken off the available balance (ledger: "Refunded to your card by the payment provider"), the payment turns "Refunded" once all of it went back, and the customer gets the notice and mail "Payment refunded". Stripe's figures include the VAT of the top-up (S3f): only the share without VAT leaves the balance, so €48.40 back on a card charged €121.00 for a top-up of €100.00 takes out €40.00 ("€48.40 of a top-up was refunded to your card. €40.00 of unused credit was removed from your balance."). A refund made this way is not a credit note of ours: the invoice gets no credit note unless staff make one in Stripe. The balance never goes below zero and held money is not touched: what was already spent or held stays with the customer, and the difference is only in the audit log.

Proof: `src/lib/wallet.ts` > `applyProviderRefund`; `src/lib/invoice-core.ts` > `walletShareOfCard`. Test: `tests/api/money-webhook.test.mjs` > "a refund made at Stripe takes the unused credit back, once per report"; `tests/api/invoice.test.mjs` > "a refund made in the Stripe Dashboard on a top-up with VAT takes only its share without VAT out of the wallet".

Status: works.

### M24. I asked my bank to reverse the payment (a dispute or chargeback). What does the portal do?
When the bank opens a dispute, the disputed amount is taken off the available balance at once, as far as it is there (ledger: "Taken out for a card dispute"), with the notice and mail "Card dispute opened". Closed in our favour, the credit returns with a fresh 42 days ("Card dispute closed"). If the cardholder wins it stays out and the payment shows "Refunded". Runs are not touched: queued and running runs go on, held or spent money is not recovered, and the account can still top up and queue. Staff see open and decided disputes under "Card disputes" on the admin Payments page.

Proof: `src/lib/wallet.ts` > `applyDispute`; `src/app/admin/payments/page.tsx` (section "Card disputes"). Test: `tests/api/money-webhook.test.mjs` > "a card dispute takes the credit out; a won dispute returns it; each step once".

Status: partly. A dispute does not pause runs or the account, and nothing alerts staff when one opens.

### M25. Can I get an invoice or a receipt, and what about VAT?
Both, from Stripe (scenario S3f, as the owner decided on 3 December 2026). Every card payment, a top-up or the payment of one test (M28), goes through the account's own Stripe Customer, which is made at the first payment and reused. Stripe Tax computes the VAT on top of the amount: a buyer in the Netherlands pays 21% Dutch VAT; a business elsewhere in the EU that enters a valid VAT number in Checkout gets the reverse charge and pays no VAT; Stripe checks the number before the payment, so a number Stripe refuses never reaches the portal. The balance always gets the amount without VAT. Stripe issues an invoice for every card payment, with Stripe's number (a prefix and a sequence set in the Stripe Dashboard) and Stripe's PDF, and a credit note on that invoice for every refund to the card (M21); an issued invoice never changes. The wallet page lists the invoices under "Invoices" (number, date, the amount plus the VAT or "VAT reverse charged", a "View" link to Stripe's invoice page and a "PDF" link) with their credit notes. Staff see each invoice and credit note with its payment on the Payments page (with the SHA-256 of the PDF as it was first recorded, and "Fetch the invoice from Stripe" for one that is not recorded yet) and on the customer page. "Payment history" still shows the "Receipt" link to Stripe's receipt. Stripe keeps the invoices and credit notes (7 years, D11). A test paid at its own checkout has an invoice of its own, whose line names the test ("Pentest of example.com") and whose description reads "Security test on hackmywebsite.ai: Pentest of example.com."; the wallet page shows the test next to that payment and invoice. A test started from the balance appears as ledger lines only, because the balance was invoiced at the top-up.

Proof: `src/lib/stripe-core.ts` > `buildCheckoutParams`; `src/lib/stripe-payments.ts` > `createStripeTopup`, `createStripeTestCheckout`, `recordInvoice`, `refundThroughCreditNote`, `handleStripeWebhook`; `src/lib/invoice-core.ts`; `src/app/(portal)/wallet/page.tsx`; `src/app/admin/payments/page.tsx`. Test: `tests/api/invoice.test.mjs` > "a Dutch consumer's top-up of €100 gives a paid invoice with 21% VAT, €100 in the wallet, and the invoice number on the wallet page and the payments page", "an EU business with a VAT number gets the reverse charge and no VAT", "a VAT number that Stripe refuses never reaches the portal: the checkout stays open and nothing is credited or invoiced", "what the portal sends Checkout: invoice creation, tax ID collection, automatic tax, a tax-exclusive price and the account's own customer, reused" and "the stored PDF hash does not change on later reads, so a later change of the PDF shows"; `tests/api/money-webhook.test.mjs` > "a charge event adds the receipt, before or after the credit, without losing anything"; `tests/api/packages.test.mjs` > "paying for one test: one checkout for exactly the euro price whose line names the test, and the webhook queues the run once" and "euros on the wallet page, the staff payments page and the invoice of a paid test". All against the stand-in Stripe of the test stack.

Status: partly. The code is complete; three things only the owner can do are open (`deploy/README.md`, Stripe): switch on Stripe Tax with the business address and the tax registrations (until then every checkout fails, because it asks for automatic tax), set the business details, the VAT number and the invoice numbering in the Dashboard's invoice settings, and have the accountant confirm the VAT treatment before the first paid invoice.

### M26. Does a top-up, a charge or a refund send me an email?
A top-up: yes, one notice and one mail "Balance added". The payment for one test sends no "Balance added": the "Assessment queued" notice and mail start with "Your payment of €990.00 is in.", and a paid test that cannot be queued brings "Your Pentest of <domain> could not start" (M28). A refund: yes, "Refund sent", "Refund could not be sent" or, for a refund made at Stripe, "Payment refunded". A charge has no mail of its own: a finished run brings "Sealed report ready for <domain>", which does not state the amount; a stopped run brings "Assessment cancelled for <domain>" with the amount charged; a clean result brings "Clean result: €X credited back". A manual adjustment brings "Support added €X to your balance" or "Support removed €X from your balance" with the reason, and credit that came back from a hold with a new date brings "Released credit stays valid until <date>". Not mailed at all: a failed or expired checkout. The portal does not mail invoices or credit notes; whether Stripe mails them (and its receipts) is a setting in the Stripe Dashboard (`deploy/README.md`, Stripe). Both are on the wallet page (M25).

Proof: `src/lib/stripe-payments.ts` > `applyCompletedSession`; `src/lib/wallet.ts` > `tell`, `adjustWallet`, `settleRun`. Test: `tests/api/money-mail.test.mjs` > "a card top-up is announced once, also when Stripe delivers the paid event three times and the customer returns" and "a manual adjustment by staff is announced once, in the portal and by mail, with the reason they gave; a refused one is not".

Status: works.

### M27. Staff: can I correct a customer's balance by hand?
Yes, with the Ops or Admin role (S7), on the admin Payments page under "Manual adjustment": customer email, an amount in euros (a minus removes credit) and a reason of at least 3 characters. Up to €100 either way it is applied at once. Above €100 either way it is a request: "Waiting for a second approver.", nothing moves and the customer hears nothing yet, until a different member of staff with the Admin role approves it under "Money actions waiting for a second approver"; a rejection needs a note and moves nothing. One adjustment is at most €100,000 either way; removing is limited to what is available, never money held for a run ("You cannot remove more than the customer has available."), checked when it is asked for and again when it is approved. It is audited with staff member, amount and reason, and after an approval with both names (`requestedBy`, `approvedBy`). The customer gets a notice and a mail ("Support added €X to your balance" or "Support removed €X from your balance") with the reason when the money moves, and sees "Adjustment by support: <reason>" in the ledger. Your own account is refused, for the person who asks and for the person who approves: "You cannot adjust the balance of your own account, or decide a credit on it. Ask another staff member to do it. Nothing changed."

Proof: `src/lib/wallet.ts` > `adjustWallet`, `previewAdjustment`; `src/app/admin/payments/actions.ts` > `adjustWalletAction`, `approveMoneyAction`, `rejectMoneyAction`; `src/lib/money-approvals.ts`. Test: `tests/api/money-admin.test.mjs` > "a manual adjustment adds or removes credit, shows its reason to the customer and is audited" and "staff cannot adjust the balance of their own account: the console refuses with a plain message and nothing moves"; `tests/api/money-mail.test.mjs` > "a manual adjustment by staff is announced once, in the portal and by mail, with the reason they gave; a refused one is not"; `tests/api/staff-roles.test.mjs` > "nobody approves their own request: the admin who asked is refused, a different admin approves, and both names are in the audit row".

Status: works.

### M28. My balance does not cover the package. How do I pay for one test?
Press "Pay €990 and start" (the button names the price of the chosen package; with enough balance it reads "Start with €990 from your balance" and the test is queued at once). You go to Stripe's page for exactly the price of that one test, plus VAT where it applies, with one line that names the test ("Pentest of example.com") and an invoice of its own. Nothing is queued while you are on that page. Once Stripe confirms the payment, the amount is added to your balance like a top-up (the ledger reads "Payment for Pentest of example.com") and the test is queued from it at once and holds its price: you land on the run page, and the "Assessment queued" notice and mail start with "Your payment of €990.00 is in.". The test is queued once only, whichever comes first: Stripe's confirmation, your return to the portal, or the hourly credits job for a paid order that neither of them queued. What you authorized is recorded with the moment you pressed the button. If you cancel on Stripe's page you come back to "Checkout cancelled. Nothing was charged." and nothing is queued. If the test cannot start after you paid (the domain is no longer verified, its proof expired, a review was opened, the passphrase is gone), the payment stays on your balance, you get "Your Pentest of <domain> could not start" with the reason, and starting that test again runs it from the balance without paying again. Pressing the button again within ten minutes goes back to the checkout that is still open (M5). When payments are not available the button is disabled and the page says "Payments are not available right now. A package your balance covers can still start."

Proof: `src/app/(portal)/assessments/actions.ts` > `createAssessmentAction`; `src/lib/test-orders.ts` > `startTestOrder`, `fulfilOrder`, `fulfilPaidOrders`; `src/lib/wallet.ts` > `openTestOrder`, `createRunWithHold`; `src/lib/stripe-payments.ts` > `createStripeTestCheckout`, `applyCompletedSession`; `src/app/(portal)/orders/[id]/page.tsx`; `prisma/schema.prisma` > `TestOrder`. Test: `tests/api/packages.test.mjs` > "paying for one test: one checkout for exactly the euro price whose line names the test, and the webhook queues the run once", "back before the webhook: the return page asks Stripe, queues the run once, and the late webhook queues nothing more", "the order survives a lost return page and a lost webhook: the credits job queues the paid test once", "a cancelled checkout queues nothing and charges nothing, and a payment that arrives for it later cannot queue it" and "a test from enough credit needs no checkout: it is queued at once and holds the price, and the swarm gets the price divided by the markup"; `tests/unit/money-stripe-core.test.mjs` > "the checkout of one test: exactly its price in euros, one line that names the test, back to the order"; `tests/e2e/customer-journey.spec.mjs` > "6. new test: a Quick scan is paid at checkout, needs the consent box, is queued once the payment is in, holds its price and shows position and estimate". A paid test that cannot start: no test.

Status: works.

## 4. Runs and queue

The run area finished its last integration shortly before this document was written (settlement through one function, the ownership check when a run is handed to a scanner, one message when a report is ready). The answers below were read from that code. What could not be confirmed is listed at the end of "Open points".

### R1. What must be in place before I can queue a run?
A domain with a valid ownership proof and a report passphrase. A balance is not needed: a test that the balance does not cover is paid at its own checkout (M28). If one of the two is missing, the form is replaced by "Two things are needed before a test can start." with a card per item, marked "ready" or "needed", and a link to fix it. An account under an open hold sees "This account is being reviewed. You cannot queue a new assessment until the review is closed." instead of the form, and a domain under a hold cannot be chosen (S28).

Proof: `src/app/(portal)/assessments/new/page.tsx` > `NewAssessmentPage`; `src/app/(portal)/assessments/actions.ts` > `createAssessmentAction`. Test: `tests/e2e/runs-customer.spec.mjs` > "what is missing before a run can be queued is named, with the way to fix it".

Status: works.

### R2. What do I agree to when I queue a run, and what is recorded?
You confirm that you own the domain or act for its owner, authorize the assessment in the package you selected, and accept that its price is held when it is queued: a completed assessment costs that price, and one that ends early with a partial result, or that you cancel while it is running, costs the work done, up to that price. Kept with the run: account, time, IP address, browser, the statement with its version and hash, the package (its tier), target and a copy of the ownership proof. For a test paid at checkout the time is the moment you pressed the button, not the moment the payment came in. The box is required for every package; Deep has a second box for tests that change data.

Proof: `src/app/(portal)/assessments/actions.ts` > `createAssessmentAction`; `src/lib/authorization.ts` > `authorizationStatement`. Test: `tests/api/runs-gates.test.mjs` > "every run has one authorization record: who, when, from where, which words, which scope (D7)".

Status: works.

### R3. Which packages exist, and how many briefings do I get?
Quick scan, €249: a map of the pages, routes and endpoints the site exposes and light checks with read-only requests (GET, HEAD and OPTIONS); nothing is exploited. Pentest, €990: the full agent swarm without changing data, and every high and critical claim reproduced before it reaches the report. Deep, from €2,490: everything in the Pentest, plus proof of impact on objects the agents create themselves and revert, only with a second consent. Larger or recurring work is on request (M9). No package includes a retest (R32). The report of a Deep test is delivered as soon as it is ready, like every report: no package waits for an expert review or comes with a call (R33). Briefings follow the package: one for a Quick scan (at 50% of the price), two for a Pentest (at 33% and 66%), three for a Deep test (at 25%, 50% and 75%).

Proof: `src/lib/packages.ts` > `PACKAGES`; `src/lib/assessments.ts` > `ASSESSMENT_TIERS`, `briefingThresholds`. Test: `tests/unit/runs-assessments.test.mjs` > "the three tiers are the three packages, at their prices in euros (contract D13)", "the Quick scan is never sold as passive: its copy says read-only checks without exploitation", "no test waits for an expert review, and no card or guide promises a review or a call" and "progress updates follow the package: 1 for a Quick scan, 2 for a Pentest, 3 for a Deep test"; `tests/unit/runs-no-retest.test.mjs` > "the package cards show the lines of packages.ts, and none names a retest".

Status: works.

### R4. Can I queue two runs for the same domain at the same time?
Yes. Only an identical form (same domain and package) sent again within 30 seconds counts as a double click and opens the first run. Otherwise each run gets its own hold and place in the queue, and with two scanners online both can work on the same site at once.

Proof: `src/app/(portal)/assessments/actions.ts` > `createAssessmentAction`. Test: `tests/api/runs-queue.test.mjs` > "a second click on the form does not queue and hold a second run".

Status: works.

### R5. How long is the queue, and when will my run start?
The queue is first in, first out and has no maximum. The run page shows, for example, "Position 2 of 4" and "Estimated start: in 1.5 to 3 hours."; the list of assessments and the "Assessment queued" mail say the same. The estimate: runs ahead of you (waiting or being worked on) divided by the scanners online, times the usual duration for those budgets (a fixed table for now), shown as 0.7 to 1.5 times that.

Proof: `src/lib/queue.ts` > `queueViewFrom`. Test: `tests/e2e/queue.spec.mjs` > "13. a queued run shows its position in the queue and an ETA, and moves up without a reload".

Status: works.

### R6. No scanner is online. What do I see, and what happens to my run?
It stays queued and keeps its place and its held budget. The page shows "Estimated start: not known while the scanner is offline. Your place is kept." and the list shows "scanner offline". Only a scanner that called in within the last two minutes and may be handed a run counts as online: one without a usable source address, or on a quarantined address or range, does not. Nothing cancels the run; you can cancel it yourself at no cost.

Proof: `src/lib/queue.ts` > `liveWorkerCount`, `queueSentence`. Test: `tests/api/runs-reports.test.mjs` > "a scanner that calls in but cannot be handed a run does not count as online for the customer".

Status: partly. Waiting has no maximum, and nothing alerts staff when the queue stands still: the overview only shows a line when runs are queued and no scanner called in for two minutes, and it counts a scanner that cannot take runs as reporting.

### R7. How long can a run wait or run at most?
Waiting has no limit, except seven days for a run that waits for a new verification or for a passphrase. A scanner that is silent for ten minutes loses the run. One that reports nothing new for an hour is told to stop and the run is tried again. One attempt may last 18 hours for a Quick scan, 3 days for a Pentest and 7 days for a Deep test (the duration bands follow the price); past that it fails at no charge unless a partial report is handed in. A background job called "runs" does this every minute.

Proof: `src/lib/run-lifecycle.ts` > `reconcileRuns`; `src/lib/scheduler.ts` > `JOBS`. Test: `tests/api/runs-recovery.test.mjs` > "a run that passes its time limit is stopped: it may still hand in a partial report, otherwise it fails at no charge".

Status: works.

### R8. Which statuses can I see on a run, and what do they mean?
Waiting: QUEUED (for a scanner, or paused for a review) and PENDING VERIFICATION (waiting for a new ownership proof). Working: RUNNING and REPORTING. Ended with a report: COMPLETE and PARTIAL (ended early, with a report on what was tested). Ended without one: CANCELLED (stopped, with or without a charge), FAILED and INCONCLUSIVE (both at no charge). The list adds notes such as "scanner offline", "paused for review", "verify the domain again", "set a report passphrase to start", "checking the domain proof" and "stop requested".

Proof: `src/app/(portal)/assessments/[id]/page.tsx` > `statusSentence`. Test: `tests/api/runs-pages.test.mjs` > "the run page has one true sentence for every state of a run, and offers only what is possible in it".

Status: works.

### R9. What does the run page show while the run is active?
Status, the package and its price ("Package", "Price"), "Budget used" ("used so far"), a bar "% of cap" (the part of the price used, not site covered), briefings, live findings (title, endpoint, severity and status, never the evidence) and the "Swarm thinking" notes. The page asks for news about every 3.5 seconds and updates itself. It opens with the newest 100 notes and keeps at most 400 ("Showing the latest 400 of 670 notes.").

Proof: `src/components/portal/swarm-thinking.tsx` > `SwarmThinking`; `src/app/api/assessments/[id]/events/route.ts` > `GET`. Test: `tests/e2e/runs-customer.spec.mjs` > "the live notes keep coming, also past the first hundreds, and the page stays light".

Status: works.

### R10. Where are my briefings, and do I get a mail?
On the run page under "Briefings". The portal creates one each time the reported spend reaches a threshold of the plan (R3), once per threshold; none after a stop was requested. Each brings a notification and a mail "Briefing 1 ready for <domain>", which gives the number of findings but no titles.

Proof: `src/lib/worker-service.ts` > `reportProgress`. Test: `tests/e2e/customer-journey.spec.mjs` > "7. worker claims: started mail, live notes, spend and findings, and a briefing at half the budget, all without a reload"; `tests/api/runs-lifecycle.test.mjs` > "a €990 Pentest run: queued, claimed, two briefings at 33% and 66%, sealed, charged its price".

Status: works.

### R11. For which run events do I get a mail as well as a notification in the portal?
Mail and portal: queued, started (first start only), each briefing, report ready, failed, inconclusive (with its own message), cancelled (also seven-day cancellations and staff stops), a report withdrawn by staff, verification needed, passphrase missing, clean-result credit. Portal only: restarted after an interruption, cancellation requested, paused or stopped for a review, back in the queue. No mail goes to an address on the do-not-mail list.

Proof: `src/lib/run-lifecycle.ts` > `announceFinish`; `src/lib/notifications.ts` > `notify`. Test: `tests/api/runs-lifecycle.test.mjs` > "a failed run costs nothing and the customer is told, in the portal and by mail".

Status: works.

### R12. I had no report passphrase when my run reached the front. What happens?
Normally you cannot queue without one. If the key is missing when the run reaches the front, the run stays queued and is skipped until a passphrase exists; others are served meanwhile. The run page says "This run cannot start yet: there is no report passphrase on your account, and the report has to be sealed to it. Set a passphrase and the run starts by itself. Without one it is cancelled after 7 days, at no charge." You are told once, in the portal and by mail: "Set a report passphrase to start your assessment of <domain>". After seven days without one the run is cancelled at no charge; the sweep goes through every queued run, a page at a time.

Proof: `src/lib/worker-service.ts` > `startGate`; `src/lib/queue.ts` > `queueSentence`; `src/lib/run-lifecycle.ts` > `cancelOverdueWaiting`. Test: `tests/api/runs-gates.test.mjs` > "no report key: the run cannot be queued, and a queued run waits for one (D8)" and "seven days without a report key: the run is cancelled at €0".

Status: works.

### R13. My verification expired while my run was waiting in the queue. What happens?
At expiry you get the mail "Verification of <domain> has expired"; the run stays queued. When it reaches the front the proof is checked, the run is set aside as PENDING VERIFICATION with its budget still held, and the next customer is served. You get "Verify <domain> again to start your assessment" and have seven days.

Proof: `src/lib/worker-service.ts` > `startGate`; `src/lib/run-lifecycle.ts` > `parkForVerification`. Test: `tests/api/runs-gates.test.mjs` > "the ownership proof is checked again when the run starts: an expired proof parks the run and the next customer is served (D4)".

Status: works.

### R14. I removed the DNS record, the file or the meta tag after I queued the run. What happens?
When the run reaches the front the portal looks the proof up again. If it is gone the run is set aside and the mail says: "Put it back and the run returns to the queue by itself within a quarter of an hour." If the lookup itself fails, the run keeps its place and is tried again about once a minute; only after half an hour of failed lookups is it set aside. For role mailbox and signed authorization proofs only status, date and the host's address count. A host that now points at a private address sets the run aside too ("Point <domain> at a public address to start your assessment"), until it points at a public address again.

Proof: `src/lib/worker-service.ts` > `startGate`; `src/lib/run-lifecycle.ts` > `checkOwnershipAtStart`. Test: `tests/api/runs-ownership.test.mjs` > "the record was removed after queueing: the run is parked at claim, the next customer is served, and the run returns when the record is back".

Status: works.

### R15. My run says it waits for verification. What must I do, and how long do I have?
The ownership proof was not valid when the run was about to start. Verify the domain again; the run page links to it. You have seven days from the moment the run was set aside, and the budget stays held meanwhile. After that the run is cancelled at no charge and the hold returns.

Proof: `src/lib/run-lifecycle.ts` > `parkForVerification`, `cancelOverdueWaiting`. Test: `tests/api/runs-gates.test.mjs` > "a revoked proof parks the run too, and after seven days it is cancelled at €0"; `tests/api/money-settlement.test.mjs` > "a parked run that is not verified again within seven days is cancelled at €0 and its hold comes back".

Status: works.

### R16. I verified again. Does my waiting run go back in the queue by itself?
Yes, at once and by itself, whichever method you use. It keeps its original queue time, so it stands in front of every run queued later. The portal shows "Your assessment of <domain> is back in the queue".

Proof: `src/lib/run-lifecycle.ts` > `resumeRunsForDomain`. Test: `tests/api/verify-runs.test.mjs` > "the page says what is waiting, and the role-mailbox proof brings it back".

Status: works.

### R17. Can I cancel a run that is still waiting? What does it cost?
Yes. Tick "Yes, cancel this assessment." and press "Cancel assessment". It ends at once and costs nothing: "The assessment was cancelled before it started. Nothing was charged and the hold is back on your balance." A mail "Assessment cancelled for <domain>" follows.

Proof: `src/lib/run-lifecycle.ts` > `stopRun`; `src/app/(portal)/assessments/actions.ts` > `cancelAssessmentAction`. Test: `tests/e2e/customer-journey.spec.mjs` > "12a. on the way: a run that still waits is cancelled with one tick, and costs nothing"; `tests/api/money-settlement.test.mjs` > "a customer who cancels pays nothing while the run waits, and for the work done once it runs".

Status: works.

### R18. Can I cancel a run that is already running? What do I pay?
Yes. The page states the price first: "The work done so far is charged (€10.00 at this moment) and the rest of the hold is released." After "Stop assessment" the run stays RUNNING until the scanner confirms at its next check-in; if it stays silent the portal ends the run itself after ten minutes. It ends as CANCELLED without a report, and you pay for the work reported up to the stop.

Proof: `src/lib/run-lifecycle.ts` > `stopRun`, `finalizeStop`. Test: `tests/api/runs-stop.test.mjs` > "a customer stops a run that is being worked on: the worker gets a stop order and the work done is charged (D17, D18)".

Status: works.

### R19. I cancelled while the scanner had silently died. What do I pay?
By reading the code: the cost that scanner had reported before it fell silent. Without the cancel the run would have been restarted and that interrupted attempt would have been free. So the same failure has two outcomes, depending on whether the customer pressed cancel.

Proof: `src/lib/run-lifecycle.ts` > `finalizeStop`. Test: `tests/api/runs-stop.test.mjs` > "a stop for a run whose worker is gone ends it at once and never restarts it" (no cost had been reported in that test).

Status: partly. The charge is not waived when a stop is carried out because the scanner is gone.

### R20. Staff stopped my run. What do I see, what do I pay, and can it start again?
A stop by the abuse desk shows "This run is being stopped" on the page and "Your assessment of <domain> is stopped for a review" in the portal; the reason and the staff name are not shown. It ends as CANCELLED: at once if it was waiting, otherwise within about ten minutes. You pay for the work done up to the stop unless staff waived the charge; a waiting run costs nothing. A stopped run never starts again. A plain cancel by staff looks and costs like your own cancel.

Proof: `src/lib/run-lifecycle.ts` > `killRuns`, `finalizeStop`. Test: `tests/api/runs-stop.test.mjs` > "the kill switch for one run: no report is accepted, the run ends cancelled, and a waived charge is €0 (D9, D18)"; `tests/api/money-settlement.test.mjs` > "a stop by staff with the charge waived costs nothing, also when the worker reports a finished run".

Status: works.

### R21. My run is paused for a review. What does that mean, and can I cancel it meanwhile?
No scanner gets the run until staff decide: "This run is paused for a review by our abuse desk. It keeps its hold and is not charged while it waits." A run that was already working is told to stop and goes back to the queue; that attempt costs nothing, and meanwhile the page says "This run is being paused for a review" and "It goes back to the queue as soon as the worker confirms". A release returns it to its old place; a rejection cancels it at no charge. Once it waits in the queue you can cancel it yourself at no cost. A hold has no time limit.

Proof: `src/lib/run-lifecycle.ts` > `placeHold`, `resolveHold`; `src/app/(portal)/assessments/[id]/page.tsx` > `stopSentence`. Test: `tests/api/runs-stop.test.mjs` > "a hold keeps a run out of a worker's hands until staff decide: release puts it back, reject cancels it at €0 (D19)" and "a run that is paused for a review can still be cancelled by its customer, at no cost (R21)".

Status: partly. While a working run is being paused, for up to ten minutes, the page offers no way to cancel it, and a hold has no time limit.

### R22. The scanner crashed or lost its connection in the middle of my run. What happens?
A scanner that shows no sign of life for ten minutes loses the run. The run returns to the queue at its original place, the interrupted attempt is not charged, and the next attempt starts from the beginning. You get a portal notification only: "Your assessment of <domain> is being restarted". After three attempts the run ends as FAILED at no charge, with a mail.

Proof: `src/lib/run-lifecycle.ts` > `recoverExpiredLeases`, `requeueRun`. Test: `tests/api/runs-recovery.test.mjs` > "a run that keeps losing its worker is tried three times, then it fails at no charge and stops blocking the queue" and "a worker dies in the middle of a run: another worker takes it over, the first one is locked out, and the customer pays once".

Status: works.

### R23. The scanner died after it uploaded the report but before it reported that it was done. What happens?
The run shows REPORTING until ten minutes pass without a sign of life. Then it returns to the queue: the uploaded report is withdrawn (codes, record and file deleted, with the audit row `report.withdraw`) and never delivered, that attempt is not charged, and the next attempt writes its own report.

Proof: `src/lib/run-lifecycle.ts` > `requeueRun`, `withdrawReport`; `src/lib/report-bundle.ts` > `withdrawReportForRun`. Test: `tests/api/runs-recovery.test.mjs` > "a worker dies after the upload: the half-finished report is dropped and the next attempt delivers its own"; `tests/api/runs-reports.test.mjs` > "a run that is interrupted after the upload goes back to the queue without its report, and the removal is on record".

Status: works.

### R24. My run was restarted. Do I get a new "started" message?
No. "Your assessment started" is sent for the first start only, also after a release from a review. An interruption brings the portal notice "Your assessment of <domain> is being restarted". The pages promise nothing more: a run that waits again reads "Waiting for a worker. The run was interrupted and starts again from the beginning when it is its turn.", and the release notice says only that the run "starts when it is its turn".

Proof: `src/lib/worker-service.ts` > `claimNextRun`; `src/app/(portal)/assessments/[id]/page.tsx` > `statusSentence`. Test: `tests/api/runs-recovery.test.mjs` > "a worker dies in the middle of a run: another worker takes it over, the first one is locked out, and the customer pays once"; `tests/api/runs-pages.test.mjs` > "the run page has one true sentence for every state of a run, and offers only what is possible in it".

Status: works.

### R25. My website went down during the run, or the scanner could not reach it. How can the run end?
FAILED (no report) and INCONCLUSIVE (no usable result) cost nothing; an inconclusive run is announced as "Assessment inconclusive for <domain>", with the advice to wait until the site is reachable again. PARTIAL means the run ended early with a sealed report on what was tested; the work done is charged and no clean-result credit applies. The scanner decides which of these it reports; the portal does not test whether your site is reachable.

Proof: `src/lib/worker-service.ts` > `completeRun`; `src/lib/run-lifecycle.ts` > `announceFinish`. Test: `tests/api/runs-lifecycle.test.mjs` > "INCONCLUSIVE costs nothing and is told as what it is, PARTIAL with a sealed report is metered".

Status: partly. The scanner program still runs a stand-in scan and never reports INCONCLUSIVE, so the outcome of a real outage is undefined.

### R26. Can a scanner finish a run as complete without uploading a report?
No. The portal refuses it ("Upload the sealed report before completing a run as COMPLETE or PARTIAL."). The run stays as it was and nothing is charged.

Proof: `src/lib/worker-service.ts` > `completeRun`. Test: `tests/api/runs-lifecycle.test.mjs` > "a €990 Pentest run: queued, claimed, two briefings at 33% and 66%, sealed, charged its price".

Status: works.

### R27. The run finished. How many messages do I get when the report is ready?
One notification and one mail, both titled "Sealed report ready for <domain>"; the mail carries the 48-hour code and the link. A clean result adds one notification and one mail about the credit. Only when the code could not be issued does the portal show "Run finished for <domain>" instead.

Proof: `src/lib/worker-service.ts` > `completeRun`; `src/lib/report-bundle.ts` > `issueDeliveryCode`. Test: `tests/api/runs-money.test.mjs` > "the moment the report is ready, the customer gets exactly one mail and one notice: the delivery mail with the code".

Status: works.

### R28. The run ended failed, inconclusive or cancelled after the scanner had already uploaded a report. Can the customer open that report?
No. A report is released only for a run that ended COMPLETE or PARTIAL. Whatever the scanner uploaded before another ending (failed, inconclusive, cancelled, or stopped by staff with or without a charge) is withdrawn at once: the delivery codes, the record and the file are deleted and the audit row `report.withdraw` is written. The customer's message about the ending adds that the uploaded report was removed and cannot be opened, the "Final report" card says "No report", and a new code, the unlock and a staff reissue are all refused. The runs job removes any leftover the same way.

Proof: `src/lib/run-lifecycle.ts` > `finishRun`, `withdrawLeftoverReports`; `src/lib/report-bundle.ts` > `runHasReport`, `withdrawReportForRun`, `unlockDelivery`, `finalReportState`. Test: `tests/api/runs-reports.test.mjs` > "a report that was uploaded before the run failed or ended inconclusive is gone: no card, no code, no file" and "staff stop a run with the charge waived after the upload: the customer pays nothing and no report can be had, not with a borrowed form either".

Status: works.

### R29. The scanner reports another source address than the one assigned to the run. What happens?
Since S2 the portal measures the address itself: on every check-in it takes the address the request came from, behind our own proxy, and the scanner reports the address it observes (asked from the portal, not from its configuration). When either is another address than the one assigned, the run ends at once as INCONCLUSIVE with the reason "egress address mismatch", the scanner is told to stop all traffic, nothing is charged and the whole hold goes back (a release row in the customer's ledger), and a report the scanner had uploaded is withdrawn. The abuse desk gets a ticket with the run linked and its authorization record frozen, and the "new ticket" mail; a second run from the same wrong address adds a line to that open ticket. When the portal cannot measure any address on two check-ins in a row, the run ends the same way with the reason "egress address not measured", without a ticket. The customer receives "Assessment inconclusive for <domain>" with "Our scanner's traffic did not leave from the address assigned to this run, so a safety check stopped it." (or "We could not confirm the address our scanner's traffic left from, so a safety check stopped it."), and the run page shows "Measured source: <address>".

Proof: `src/lib/run-egress.ts` > `checkHeartbeatEgress`, `raiseEgressAlert`; `src/lib/worker-service.ts` > `heartbeatRun`; `src/app/api/worker/runs/[id]/heartbeat/route.ts`. Test: `tests/api/worker-egress.test.mjs`, the tests that start with "another address stops the run at once" and "no measured address on two heartbeats stops the run".

Status: works. The measurement is as good as the route of the scanner's own calls: the egress gateway must send them from the run's address (see open point 2).

### R30. A scanner keeps calling for a run that was stopped or paused in the meantime. What does it get back?
While the order is pending, a check-in is accepted and carries the order with its kind and deadline; the scanner gets no more time on the run. A progress report still counts for the cost, but no briefing is published. An upload is refused after an abuse stop or a pause ("This run was stopped. Do not upload a report for it."). Completing ends the run as the order says: cancelled, back in the queue (pause, no progress) or failed (time limit). Afterwards every call for that run is refused.

Proof: `src/lib/worker-service.ts` > `heartbeatRun`, `uploadReportBundle`, `completeRun`. Test: `tests/api/runs-stop.test.mjs` > "the kill switch for one run: no report is accepted, the run ends cancelled, and a waived charge is €0 (D9, D18)".

Status: works.

### R31. My firewall blocks unknown scanners. Which addresses do I allowlist?
The public abuse page lists them under "Our scanner addresses". The first step of a new test shows them under "Where the scan comes from": the name in DNS, such as scan01.hackmywebsite.ai, with the number under it and "Allowlist this address at your firewall or WAF." The run page shows the run's own address the same way, and the "Your assessment started" mail repeats it. While no range is in service the customer reads "The address range our scans come from is published on the abuse page before the first production assessment starts. Until then there is nothing to allowlist."

Proof: `src/app/(portal)/assessments/allowlist-note.tsx` > `AllowlistNote`; `src/app/abuse/page.tsx` > `publishedRanges`. Test: `tests/api/runs-pages.test.mjs` > "the customer is told which range to allowlist, and a documentation range is never shown as ours".

Status: works. No range is provisioned yet, so today the pages show the "nothing to allowlist" text.

### R32. Does my Pentest or Deep test include a free retest?

No. The free retest of a Pentest and a Deep test ended on 9 December 2026, by decision of the owner. No package card, page or mail offers one, and the page of a completed test has no retest card or button. A new test of the same domain is a new test at its price. A retest form from a page that was opened before then is refused, because the app no longer has its action, and nothing is queued.

A retest that was queued before then stays what it was: free to the end. Nothing is held or charged for it, whatever its result, and no ledger row is written for it. Its run page shows "Price: Free" (nothing held) and "Charged: €0.00" (nothing is charged for this run), and cancelling or stopping it costs nothing. Its texts do not name a retest. Staff still see the link both ways in the run file ("Free retest of run <id>", "Its free retest is run <id>") and in its export, and the list of runs says "free retest" instead of a budget.

Proof: `src/lib/retests.ts` > `meterCents` (and the history of the offer); `src/lib/packages.ts` > `PACKAGES` (no package has `retestDays`); `src/app/(portal)/assessments/actions.ts` (no retest action); `src/lib/wallet.ts` > `settleRun` (a retest releases and charges nothing); `src/lib/pricing.ts` > `computeSettlement` (`free`); `src/lib/worker-service.ts` > `reportProgress` (the charge of a retest stays at zero); `prisma/schema.prisma` > `Run.retestOfRunId` (kept for the history). Test: `tests/api/retest.test.mjs` > "a retest queued before the offer ended stays free to the end, and staff still see its links" and "cancelling a retest queued before the offer ended costs nothing, while it waits and while it runs"; `tests/unit/runs-no-retest.test.mjs` > "no customer text offers or names a retest, in any language" and "the package cards show the lines of packages.ts, and none names a retest"; `tests/unit/money-pricing.test.mjs` > "a free retest queued before the offer ended costs nothing whatever its status, and a clean one has nothing to credit or review".

Status: works. A refused old form gets the error page of Next.js, not a message of our own.

### R33. Is the report of a Deep test reviewed by an expert first, and can I plan a call about it?
No, not since 10 December 2026. Every package has `expertReview: false`, so the report of a Deep test is delivered as soon as it is ready, like a Quick scan and a Pentest: notice and mail "Sealed report ready for <domain>" with the code. No review is opened, the run page shows no card "Expert review", no review mail is sent and the release mail with "Plan a call about this report" is not sent either. The Deep card, the guides and the chat promise neither a review nor a call. A customer who wants to talk the report through mails support.

The code of the review stays in place but is switched off: `src/lib/deep-review.ts`, `src/app/(portal)/assessments/review-card.tsx` and the staff action `run.review` only work again when a package gets `expertReview: true`. What follows is how it worked until 10 December 2026.

The report of a Deep test (also of a free retest queued before 9 December 2026) is held until an expert from our team has reviewed its findings and released it. When the run ends with a report (complete or partial), the report is sealed to your key as always, and the notice and mail "Expert review of <domain> started" say that an expert from our team is now reviewing its findings and that you get a message with the code when the report is released. The run page says the same in the card "Expert review" ("In review") and in the card "Final report" ("In expert review"). No code exists yet and "Email me a new code" is not offered. The review has no deadline in the code, so no page or mail names a duration. The live findings on the run page (title, endpoint, severity and status) stay visible, as during the run: what waits is the sealed report with the evidence.

The staff on the Ops and Admin lists get the mail "Deep test waiting for review: <domain>", without findings. The console overview says how many Deep tests wait and links to the list of runs filtered on them ("expert review waiting"). In the run file the section "Expert review" shows every finding as the scanner reported it (title, severity, status and endpoint) to the roles that may release it; Support sees that the review waits, and no findings. Releasing needs a note on what was checked, at least 10 characters, and a tick ("I reviewed every finding of this test, and its report may go to the customer."). Nobody releases the review of a test on their own account. The audit log has `run.review.open` when the review opens and one `run.review.release` with the note, the number of findings per severity and how long it waited. Until the release no code can be issued at all: not the first code, not "Email me a new code" (a form sent anyway is refused) and not a new code sent by staff ("This Deep report waits for its expert review. No code was sent: it goes to the customer when the review is released in the run file.").

At the release the customer gets the code as for every report (notice and mail "Sealed report ready for <domain>") and a second mail, "Report released after review: <domain>", with the button "Plan a call about this report". That button, and the same link on the run page, is a mail link to the support address with the subject "Call about the report for <domain>". The release mail names no finding and does not contain the reviewer's note, and the note stays out of the run file's JSON export. The money of the test is settled when the run ends, as for every test: the review does not change it. A report that the abuse desk withdraws while its review waits (S26) closes the review as withdrawn: nothing is left to release, the overview no longer counts it, and the run page shows the withdrawn report instead of the review. A Quick scan and a Pentest are delivered at once, without a review.

Proof: `src/lib/deep-review.ts` > `openReviewInTx`, `announceReviewWaiting`, `releaseReview`, `callLink`; `src/lib/run-lifecycle.ts` > `finishRun` (opens the review in the transaction that settles the run); `src/lib/report-bundle.ts` > `issueDeliveryCode` (no code while the review waits), `withdrawReportForRun` (closes a waiting review); `src/app/admin/runs/actions.ts` > `releaseReviewAction`; `src/app/admin/runs/[id]/page.tsx` (section "Expert review"); `src/app/admin/runs/dossier.ts` > `auditDetail`; `src/app/(portal)/assessments/review-card.tsx` > `ReviewCard`; `src/components/portal/final-report-card.tsx` > `FinalReportCard`; `src/lib/email-core.ts` > `mailtoLink`; `prisma/schema.prisma` > `RunReview`. Test: `tests/api/deep-review.test.mjs` > "a Deep test that ends with a report waits for its expert review: no code, no delivery mail, and both the customer and staff are told", "before the release neither the customer nor staff can get a code for a Deep report, while a Quick scan is delivered at once", "only Ops or Admin release a review, with a note and a tick; the release is audited once and sends the code and the call link", "nobody releases the review of a test on their own account: another member of staff does", "a report withdrawn while its review waits closes the review: nothing is left to release, and no page says it is being reviewed", "a free retest of a Deep test, queued before that offer ended, goes through the review too" and "the Deep card states the review and the call, and no other card does"; `tests/unit/runs-assessments.test.mjs` > "only a Deep test waits for an expert review, and its card says so and names the call"; `tests/unit/mail-core.test.mjs` > "mailtoLink allows a mail link to one address with a subject, and nothing else".

Proof that it is switched off: `src/lib/packages.ts` > `PACKAGES` (`expertReview: false` for every package), `needsExpertReview`. Test: `tests/unit/runs-assessments.test.mjs` > "no test waits for an expert review, and no card or guide promises a review or a call". The tests of the review itself (`tests/api/deep-review.test.mjs`) were removed with it.

Status: switched off since 10 December 2026. When it worked, the review covered the findings as our database holds them: staff cannot open the sealed report (S15), so the evidence in it was not part of the review.

## 5. Reports and keys

### K1. What is the report passphrase, when do I set it, and what are the rules?
A phrase you choose on the Report key page, in three steps: the passphrase, the same one again, and the recovery kit to save. It locks the key that opens your final reports and never leaves your browser. It must exist before a run can be queued. Rules: at least 12 characters, typed twice, not repetitive, no keyboard or counting sequence, no common word with numbers. The browser makes an RSA-OAEP key pair of 3072 bits and locks the private half with the passphrase.

Proof: `src/app/delivery/_lib/report-crypto.ts` > `passphraseStrength`, `createReportKeyMaterial`. Test: `tests/unit/sealed-crypto.test.mjs` > "a new report key is RSA-OAEP 3072 with 600,000 PBKDF2 rounds, and the passphrase is not in it".

Status: works.

### K2. How can I check that I still know my passphrase?
On the Report key page, use "Check your passphrase or a recovery kit". It answers "Correct. This passphrase opens key rk_..." or "That is not the passphrase for key rk_...". Nothing is sent to us and no code is used.

Proof: `src/components/portal/report-key-setup.tsx` > `PassphraseCheck`. Test: `tests/e2e/sealed-delivery.spec.mjs` > "the passphrase check and the kit check run in the browser and tell the truth".

Status: works.

### K3. I lost my passphrase. What about my older reports, and can I receive new ones?
There is no reset: we never receive the passphrase. Reports sealed to that key stay closed for good; only a new run brings that content back. For future reports, replace the key on the Report key page (K4). First try "Check your passphrase or a recovery kit" there: it costs nothing.

Proof: `src/components/portal/report-key-setup.tsx` > `KeySteps`; `src/lib/report-bundle.ts` > `saveReportKey`. Test: `tests/api/sealed-key.test.mjs` > "replacing the key retires the old one, and each report opens with the passphrase of its own key".

Status: works.

### K4. Can I change my passphrase or replace my report key?
The passphrase of an existing key cannot be changed. You can replace the key: Report key page, "Lost the passphrase? Replace the report key". You need to be signed in, a new passphrase typed twice, and a tick at "I understand that reports sealed to the current key cannot be opened with the new passphrase." The old passphrase is not asked. A notice and a mail "Your report key was replaced" follow.

Proof: `src/lib/report-bundle.ts` > `saveReportKey`; `src/app/api/report-key/route.ts` > `POST`. Test: `tests/api/sealed-key.test.mjs` > "a second key is refused unless the customer asks to replace the first".

Status: partly. There is no passphrase change that keeps the same key.

### K5. I replaced my key. Can I still open older reports, and which key do new runs use?
Yes. Older reports stay sealed to the old key and open only with the old passphrase. The old key stays in the account under "Earlier keys", and the delivery page says "(rk_..., an earlier key: use the passphrase you had for it)". New runs are sealed to the new key.

Proof: `src/lib/report-bundle.ts` > `saveReportKey`, `unlockDelivery`. Test: `tests/api/sealed-key.test.mjs` > "replacing the key retires the old one, and each report opens with the passphrase of its own key".

Status: works.

### K6. I replaced my key while a run was in progress. Which key is that report sealed to?
The key that is current when the scanner uploads the report, so normally the new one. A scanner that sealed to the old key is refused, receives the new key and seals again. A report uploaded before the replacement stays on the old key. The run page shows the key under "Sealed to key".

Proof: `src/lib/worker-service.ts` > `uploadReportBundle`; `../../worker/worker.mjs` (retry after a stale key answer). Test: `tests/api/runs-worker-api.test.mjs` > "upload: only a sealed bundle for the customer's active key is accepted (D21)".

Status: works.

### K7. What is the recovery kit, what is in it, and when do I need it?
A file, `hackmywebsite-report-key-<key id>.json`, from "Download recovery kit" on the Report key page. It holds the key id, the public key, the locked private key and the settings to unlock it, not the passphrase. You need it to open a report in a browser where you are not signed in as the account owner. The browser reads the file; it is never uploaded.

Proof: `src/app/delivery/_lib/report-crypto.ts` > `buildRecoveryKit`. Test: `tests/unit/sealed-crypto.test.mjs` > "a recovery kit holds the locked key and no passphrase, and opens a report without the server".

Status: works.

### K8. I lost the recovery kit. Is that a problem?
Not while you can sign in. The account keeps the locked key, the delivery page uses it for the signed-in owner, and the kit can be downloaded again on the Report key page, also for earlier keys ("Kit for rk_..."). It only matters once you can no longer sign in.

Proof: `src/components/portal/report-key-setup.tsx` > `downloadKit`. Test: `tests/e2e/sealed-delivery.spec.mjs` > "the recovery kit from the page opens a report on a device that is not signed in".

Status: works.

### K9. No report key existed when the run finished. What happens then?
Normal use cannot get there. A run cannot be queued without a key, and a queued run without one is not started (R12). A key can be replaced but not removed. An upload that still finds no key is refused and nothing is stored; the scanner program then reports the run as failed, at no charge.

Proof: `src/lib/worker-service.ts` > `startGate`, `uploadReportBundle`; `src/lib/report-bundle.ts` > `activeReportKey`. Test: `tests/api/runs-gates.test.mjs` > "no report key: the run cannot be queued, and a queued run waits for one (D8)".

Status: works.

### K10. The notification says my report is ready. How do I open it from the run page?
"Sealed report ready for <site>" links to the run page and holds no code and no delivery link. On the run page the card "Final report" shows "Code active" and the button "Open sealed report"; then enter the code from the mail and your passphrase. Without that button, use the link in the mail or request a new code.

Proof: `src/lib/report-bundle.ts` > `issueDeliveryCode`, `finalReportState`; `src/components/portal/final-report-card.tsx` > `FinalReportCard`. Test: `tests/e2e/sealed-delivery.spec.mjs` > "the final report card shows the state of the delivery code, the bundle hash and an honest reissue".

Status: works.

### K11. I am on a new computer or phone. What do I need to open a report?
Signed in as the account owner: the link (from the mail, or "Open sealed report" on the run page), the 48-hour code and your passphrase. Not signed in: link, code, recovery kit file and passphrase. Without a kit you read "Load your recovery kit file first, or sign in as the account owner. Your code has not been used."

Proof: `src/app/delivery/[token]/page.tsx` > `DeliveryPage`; `src/lib/report-bundle.ts` > `unlockDelivery`. Test: `tests/api/sealed-delivery.test.mjs` > "the signed-in owner of the run also gets the wrapped key".

Status: works.

### K12. I typed the wrong passphrase. Does that use up one of my downloads?
No. The passphrase is tried on your key inside the browser before the code is sent. You see "Wrong passphrase. The report was not decrypted. Your code was not used." and can try again.

Proof: `src/components/delivery-unlock.tsx` > `open`. Test: `tests/e2e/sealed-delivery.spec.mjs` > "passphrase typos are caught in the browser: no request, no unlock used, then one unlock for the right one".

Status: works.

### K13. My code is older than 48 hours. What do I see and what do I do?
The link shows "This delivery link is not available." with "This delivery code has expired. A code is valid for 48 hours. The sealed report itself is still stored in the account. Its owner can request a new code after signing in." The signed-in owner gets the button "Request a new code", which opens the run; anybody else gets "Sign in to reissue". A page that was still open answers "This delivery code has expired". The report is untouched: open the run and press "Email me a new code".

Proof: `src/app/delivery/[token]/page.tsx` > `DeliveryPage`, `problemText`. Test: `tests/e2e/sealed-delivery.spec.mjs` > "an expired link tells the owner where to get a new code"; `tests/api/sealed-pages.test.mjs` > "a delivery link that cannot be used says why, in its own words, and tells a stranger nothing more than the link already does".

Status: partly. "Sign in to reissue" opens plain sign-in, so after signing in the customer lands on the dashboard, not on the run.

### K14. The page says the download limit is reached. What counts as a download?
One download is one exchange of the right code for the encrypted file; each code allows 5. The page says so: "A download is one fetch of the encrypted file with this code. Saving or printing the opened report does not count." A wrong passphrase and a wrong code do not count either; reloading the page and opening again does. At the limit an open page answers "This delivery code has reached its download limit", the link shows "This delivery code has been used 5 times, which is its limit.", and the run page shows "Code used up" and offers "Email me a new code".

Proof: `src/lib/report-bundle.ts` > `unlockDelivery`; `src/app/delivery/[token]/page.tsx` > `DeliveryPage`. Test: `tests/api/sealed-delivery.test.mjs` > "a code works exactly five times"; `tests/api/sealed-pages.test.mjs` > "an open link says what a download is: one fetch of the encrypted file with the code".

Status: works.

### K15. I typed a wrong code several times. When is it locked, and what now?
Each wrong code gives "That delivery code is not correct". The tenth locks the code for good; wrong tries add up over the whole 48 hours. Then you see "This delivery code is locked", and the link shows "This delivery code was locked after too many wrong codes and no longer works." One network address also gets only 8 tries per 10 minutes per link ("Too many requests. Try again shortly."). The owner gets the notice and the mail "Delivery code locked for <site>" and requests a new code on the run page; it comes with a new link.

Proof: `src/lib/report-bundle.ts` > `unlockDelivery`; `src/app/api/delivery/[token]/route.ts` > `POST`. Test: `tests/api/sealed-delivery.test.mjs` > "wrong codes are counted, the tenth locks the code, and the owner is told in the portal and by mail (K19)".

Status: works.

### K16. I asked for a new code. Does the old one still work, and how often can I ask?
No. The old code and its link stop working at once ("A new delivery code was created. The old code no longer works."); the old link then says "A newer code was issued for this report, so this code and its link no longer work." You can ask 6 times per hour per report; the code that came with the report does not count. After that you read "You requested 6 new codes in the last hour. The next one is possible after <time>."

Proof: `src/lib/report-bundle.ts` > `issueDeliveryCode`, `reissueDeliveryForOwner`. Test: `tests/api/sealed-reissue.test.mjs` > "at most six new codes per hour: the seventh request changes nothing and sends nothing" and "a new code is mailed to the owner, the old code stops working, and nothing secret stays behind".

Status: works.

### K17. The mail with the code did not arrive, or I lost that mailbox. What now?
The run page says what happened to the mail, for example "The code was mailed to m***@...", "The mail with the code has not left yet" or "came back undelivered". Request a new code there. The code always goes to the account address; nobody can send it elsewhere. A mailbox you lost can only be replaced by a change of the account address, which needs proof of the current mailbox: a browser that is still signed in proves it (A16).

Proof: `src/components/portal/final-report-card.tsx` > `MailLine`. Test: `tests/e2e/sealed-delivery.spec.mjs` > "the final report card shows the state of the delivery code, the bundle hash and an honest reissue" (the sent state); `tests/api/sealed-pages.test.mjs` > "the final report card: a code that is gone, a mail that came back, and a run without a report each get a true sentence" (the bounced state).

Status: partly. Without the mailbox there is no code and no sign-in.

### K18. I want to read the report again next week. Do I need a code every time?
Yes. The opened report lives only in the open browser tab. Every new visit needs a working code (5 uses, 48 hours), after that "Email me a new code". To keep the report, download the HTML, PDF or ZIP; the page says that such a copy is no longer protected once it is on your device (K26), so it is yours to protect.

Proof: `src/components/delivery-unlock.tsx` > `DeliveryUnlock`. Test: no test.

Status: works.

### K19. Somebody else has my delivery link, but not the code. What can they do?
They see which website was tested, when the link expires and how many downloads are left. They cannot get the file. They can type wrong codes, and after 10 the code is locked, so they can lock it on purpose; the owner is then told in the portal and by mail. A new code comes with a new link, so theirs is then dead, and a dead link names no site.

Proof: `src/app/delivery/[token]/page.tsx` > `DeliveryPage`; `src/lib/report-bundle.ts` > `unlockDelivery`. Test: `tests/api/sealed-delivery.test.mjs` > "wrong codes that arrive together are all counted, never pass ten, and the lock is told once (K19)".

Status: partly. A working link alone shows the tested site and allows a deliberate lock.

### K20. Somebody else has the link and the code. What do they get, and what are they still missing?
The encrypted file, and nothing that opens it. Each fetch uses one of the 5 downloads, visible on the run page ("4 of 5 downloads left"). They still miss your report key (given only to the signed-in owner, or read from your kit) and your passphrase. Request a new code and the leaked pair stops working.

Proof: `src/lib/report-bundle.ts` > `unlockDelivery`. Test: `tests/api/sealed-delivery.test.mjs` > "link plus code returns ciphertext and envelope, and nothing that can open them".

Status: works.

### K21. Can I open the report under a different email address, or without signing in? Can a colleague open it?
Signed in to another account you are treated as a visitor ("You are signed in to an account that does not own this report."): you need the kit and the passphrase, as when not signed in. The code always goes to the address of the account that owns the run; neither the customer nor staff can send it elsewhere. A colleague needs all four: link, code, kit and passphrase.

Proof: `src/lib/report-bundle.ts` > `issueDeliveryCode`, `unlockDelivery`. Test: `tests/e2e/customer-journey.spec.mjs` > "10b. delivery rules: another customer who has the link and the code gets ciphertext and no way to open it"; `tests/api/sealed-delivery.test.mjs` > "another signed-in account gets the ciphertext but not the key".

Status: works.

### K22. I forwarded the delivery mail to a colleague. What can they do with it?
Fetch the encrypted file, which uses up your downloads. They cannot read it without your recovery kit and your passphrase. There is no function to share one report with a second person; kit plus passphrase is the key to every report sealed to it, so think before handing those over.

Proof: `src/lib/report-bundle.ts` > `unlockDelivery`. Test: `tests/api/sealed-delivery.test.mjs` > "another signed-in account gets the ciphertext but not the key".

Status: works.

### K23. Somebody got into my mailbox or my account. Can they read my reports?
They can sign in, request new codes and download the locked key, so only your passphrase still protects the reports. They can also replace the key, so later reports would be sealed to a key they hold; you get the notice and mail "Your report key was replaced". Sign out everywhere (A12) and secure the mailbox first.

Proof: `src/lib/report-bundle.ts` > `saveReportKey`; `src/app/(portal)/report-key/page.tsx` > `ReportKeyPage`. Test: no test.

Status: partly. No fresh sign-in is asked before a key replacement or a kit download.

### K24. Could somebody guess a delivery link or a code?
Not realistically. The link carries a 256-bit value and the code has 12 random characters from 32 symbols (60 bits). We store only hashes. A code dies after 10 wrong tries, 5 downloads or 48 hours, and one network address gets 8 tries per 10 minutes per link. Requests that arrive together cannot slip past the counters.

Proof: `src/lib/report-delivery.ts` > `createDeliveryCode`, `deriveDeliveryToken`; `src/lib/report-bundle.ts` > `unlockDelivery`. Test: `tests/api/sealed-delivery.test.mjs` > "twelve requests at the same moment still give exactly five unlocks".

Status: works.

### K25. In which formats and languages can I get the report, and is there a size limit?
HTML (the report exactly as sealed), PDF (a document of its own on A4, set by the worker from the same report and sealed inside it) and ZIP (the HTML, the PDF and a manifest with the hashes). A report without a PDF document inside, which is a report in Chinese or one made before the document existed, has Print / PDF through the browser's print dialog instead. We do not make a data file. A sealed report is one HTML document of at most 25 MB, the PDF included.

It is in English, German, French, Dutch, Spanish, Italian, Portuguese or Chinese. The customer picks the language on the new-test form, which opens on the language of the site. A report that is made cannot be had in another language.

Proof: `src/components/delivery-unlock.tsx` > `download`, `savePdf`, `downloadZip`, `printPdf`; `src/app/delivery/_lib/report-crypto.ts` > `embeddedReportPdf`; `report-kit/pdf.mjs`; `src/lib/report-delivery.ts` > `validateBundleUpload`; `src/lib/report-languages.ts`. Test: `tests/unit/sealed-delivery.test.mjs` > "a bundle above the size limit is refused before it is decoded"; `tests/e2e/sealed-delivery.spec.mjs` > "hands out the document: from the bar, from the report's own button, from the menu and in the ZIP"; `worker/report-pdf.test.mjs`; `tests/api/packages.test.mjs` > "the picked language goes with the test to the worker, also through a checkout".

Status: works.

### K26. The report contains content taken from the tested website. Is it safe to preview, print and download?
Preview: yes. The frame runs only the report's own code, so its buttons, filters and risk map work as in the downloaded file; each of its scripts is allowed by its hash, and nothing else in the report runs. The frame cannot send forms, load anything from outside, open windows or reach the page. A report that tries to leave the frame is shown again as a still page, without any script. PDF: yes. The document is set by the worker from the same report; it holds pages, fonts and links to its own pages, and no address, script, form or attachment. The page takes it only from the very end of the report file and hands it out only when it is a whole PDF. A report without a document prints instead: the preview prints itself, with every finding open; a still page prints from a second locked frame with the same rules; if the browser refuses you read "This browser blocked printing from the page. Download the HTML and print that file." Download (HTML, PDF or ZIP): you get the report exactly as it was sealed, without these protections, and the page says so next to the buttons: "A downloaded HTML, PDF or ZIP file is no longer protected once it is on your device: it is not encrypted, and the safeguards of this preview do not apply to it."

Proof: `src/app/delivery/_lib/report-crypto.ts` > `hardenReportHtml`, `REPORT_SCRIPT_HASHES`, `REPORT_FRAME_SANDBOX`, and `stillReportHtml` (the still page: the same guard, and links to the report's own sections stay inside the frame); `src/components/delivery-unlock.tsx` > `frameLoaded`, `savePdf`, `printPdf`, `download`; `src/app/delivery/_lib/report-crypto.ts` > `embeddedReportPdf`. Test: `tests/e2e/sealed-delivery.spec.mjs` > "nothing in it runs, loads, submits or leaves the frame: not in the preview and not when printing", "works in the preview as the downloaded file does: risk map, filters, open all, print and full screen", "a link in the report to one of its own sections scrolls inside the report, also on the still page" and "the signed-in owner opens the report with code and passphrase, and sees the hash of the sealed bundle" (the sentence next to the download buttons); `worker/report-frame.test.mjs` (every script of a new report is on the list); `tests/unit/sealed-crypto.test.mjs` > "the PDF document of a report is taken from the very end of the file, and from nowhere else"; `worker/report-pdf.test.mjs` > "a link in a report leads to a place in the document, never out of it".

Status: works.

### K27. Can your staff read my report?
Staff cannot open the final report: we store it as an encrypted file, and the key that opens it is locked with a passphrase we never receive. Staff can see what the portal stores in readable form: finding titles with severity, status and the affected address, briefing summaries, the agents' live notes and the progress of the run. The staff console shows only counts of these, but they sit unencrypted in our database. Our scanner also handles the readable report while writing it, before sealing.

Proof: `prisma/schema.prisma` > `Run.findings`, `RunBriefing`, `RunEvent`; `src/app/admin/runs/dossier.ts` > `loadRunDossier`; `../../docs/REPORT-DELIVERY.md` section 1. Test: `tests/api/admin-console.test.mjs` > "no admin page shows a delivery code, a token, a hash, key material, a mail body or a finding".

Status: works.

### K28. Does a raw code or link stay stored anywhere after it was sent?
No. The database keeps a keyed hash of the code and a hash of the link. Notices point to the run page. The stored copy of the mail is replaced by "[removed after sending]" as soon as it has left. A mail that has not left yet keeps code and link until it is sent, replaced by a newer one, or the code expires, 48 hours at most.

Proof: `src/lib/report-bundle.ts` > `issueDeliveryCode`; `src/lib/email-sender.ts` > `attemptRow`, `runEmailJobs`. Test: `tests/api/sealed-reissue.test.mjs` > "a new code is mailed to the owner, the old code stops working, and nothing secret stays behind".

Status: works.

### K29. How long do you keep my sealed report, the codes and the access log?
The sealed report is kept without an end date while the account exists. Deleting the account removes every sealed report of it, its file on disk included (A20); otherwise nothing deletes a delivered report except a withdrawal from an abuse ticket (S26). Codes and their access log (time, address and browser per attempt) are removed 90 days after the code expired or was locked. The job is called `retention` and runs every six hours. Files without a record, and records without a file, are reported to staff, never deleted.

Proof: `src/lib/report-bundle.ts` > `runRetention`; `src/lib/scheduler.ts` > `JOBS`. Test: `tests/api/sealed-retention.test.mjs` > "codes that expired or were locked more than 90 days ago are purged with their events, nothing newer is".

Status: partly. There is no retention period for a sealed report, and one report is only deleted with its account.

### K30. Can you delete my sealed report?
Not one report on its own: there is no button for the customer and no staff function for a single report. Deleting the account deletes every sealed report of it, with its file on disk and its delivery codes (A20); the confirmation mail says "Your reports are gone." The only function that deletes one sealed report is the withdrawal from an abuse ticket, meant for a run whose authorization proves invalid (S26), not for a deletion request.

Proof: `src/lib/account-deletion.ts` > `completeDeletion`; `src/lib/report-bundle.ts` > `runRetention` (never deletes a report), `withdrawReportForRun`. Test: `tests/api/account-lifecycle.test.mjs` > "S3a: staff export, check and decide, unused credit goes back through a credit note, and after 7 days the account is deleted: sessions, domains, runs, the report file and keys gone, invoices and the ledger kept with their legal basis" (the bundle file is gone from the disk). A single report on request: no test.

Status: partly. One report cannot be deleted without deleting the account.

### K31. My account was deleted, or the stored file is missing. What does the link show?
With a missing or damaged file the page opens normally. After the right code you see "The encrypted bundle is not available." or "The stored bundle failed its integrity check and was not sent.", then "Nothing was used up. Contact support and name the tested site, <site>." No download is counted, and staff get an audit entry and a line in the report's access log (K32). Such a report cannot be rebuilt: a new run is needed. The portal has no account deletion (A20); when the delivery record is gone the link shows "This delivery link is not available." with "This link does not lead to a report."

Proof: `src/lib/report-bundle.ts` > `readBundleCiphertext`, `unlockDelivery`. Test: `tests/api/sealed-delivery.test.mjs` > "a bundle whose file is gone is reported, not counted".

Status: works.

### K32. Staff: can I send a customer a new code, and can I see whether a report was opened?
Yes. Admin, Customers, the customer, table Runs, column "Sealed report": "Send a new code", tick the box, "Send". The code goes to the account address only, you never see the code or the link, and the current code stops working. It is recorded as `delivery.reissue.staff` under your name. The same cell shows the latest code, for example "valid until ..., 2 of 5 unlocks used", and an "Access log": every code issued, every opening, wrong codes, locks and replacements, with time and network address, for the codes that are still stored (the retention job removes old codes with their lines, K29). For a run that did not end with a report no code can be sent.

Proof: `src/app/admin/customers/actions.ts` > `reissueDeliveryAction`; `src/lib/report-bundle.ts` > `reissueDeliveryAsStaff`; `src/components/admin/delivery-log.ts` > `deliveryLog`. Test: `tests/api/sealed-reissue.test.mjs` > "staff can send the owner a new code: past the customer's limit, to the owner only, without seeing code or link"; `tests/api/admin-console.test.mjs` > "per report, the customer page lists when codes were issued, opened and replaced, and never a code or a link".

Status: works.

## 6. Mail

### L1. Which emails do you send me, and which of them also show up inside the portal?
Everything on the list below is sent as a mail and as a portal notification, except where the table says otherwise. Sign-in links and domain check codes are mail only. For the report, the mail carries the code and the notification does not. "Your assessment started" is sent for the first start only.

| Kind | Subject | Mail | In the portal |
|---|---|---|---|
| Queued | Assessment queued (after a payment for the test it starts with "Your payment of €X is in.") | yes | yes |
| Started | Your assessment started | yes | yes |
| Briefing | Briefing N ready for <domain> | yes | yes |
| Report ready | Sealed report ready for <domain>; New delivery code for <domain> | yes, with the code | yes, without the code |
| Report problems | Delivery code locked for <domain>; Report withdrawn for <domain> | yes | yes |
| Failed, cancelled | Assessment failed for <domain>; Assessment inconclusive for <domain>; Assessment cancelled for <domain> | yes | yes |
| Verification needed | Verify <domain> again to start your assessment; Point <domain> at a public address to start your assessment | yes | yes |
| Passphrase missing | Set a report passphrase to start your assessment of <domain> | yes | yes |
| Credit | Credit expires in N days; Credit expired; Released credit stays valid until <date> | yes | yes |
| Payments | Balance added (a top-up); Your <package> of <domain> could not start (a paid test that could not be queued); Refund sent; Payment refunded; Refund could not be sent; Card dispute opened; Card dispute closed | yes | yes |
| Adjustments | Support added €X to your balance; Support removed €X from your balance | yes | yes |
| Clean result | Clean result: €X credited back; Clean result credit is being checked; Clean result credit added; Clean result credit not applied | yes | yes |
| Report key | Your report key was replaced | yes | yes |
| Verification | Verification of <domain> expires in N days; has expired; was withdrawn; Signed authorization for <domain> approved; was not accepted; Mailbox codes for <domain> are paused (first pause within 24 hours, to every owner) | yes | yes |
| Sign-in | Your sign-in link for hackmywebsite.ai | yes | no |
| Domain check code | Verification code for <domain>, sent to the role mailbox | yes | no |
| Address change (A16) | Confirm your new sign-in address for hackmywebsite.ai (to the new address); Confirm the change of your sign-in address (to the current address, when staff logged the change); A change of your sign-in address was requested (to the current address, when the customer asked) | yes, with a link | no |
| Address changed (A16) | The sign-in address of your account was changed (to the old address); This is now the sign-in address of your account (to the new address) | yes | yes, "Sign-in address changed" |
| Deletion (A20) | Your account is scheduled for deletion; The deletion of your account is cancelled | yes | yes |
| Account deleted (A20) | Your account has been deleted (to the old address, after the deletion) | yes | no: the account is gone |

In the portal only, no mail: "New sign-in address confirmed" (both mailboxes of a change are proven), run restarted, cancellation requested, stopped or paused for a review, back in the queue, a finished run whose code could not be issued, domain verified by the customer, signed authorization received, and the bounce and spam notices. Staff addresses get mail of their own: a signed authorization that waits for review, and for the abuse desk a new ticket, a reminder before an unacknowledged deadline and the first pause of mailbox codes for a domain within 24 hours (S32, D5).

Proof: `src/lib/notifications.ts` > `notify`; `src/lib/email-sender.ts` > `queueEmail`; the senders are `createAssessmentAction`, `claimNextRun`, `reportProgress`, `issueDeliveryCode`, `unlockDelivery`, `withdrawReportAction`, `announceFinish`, `parkForVerification`, `startGate`, `settleRun`, `adjustWallet`, `saveReportKey`, `runVerificationJobs`, `revokeDomain`, `approveManualRequest`, `rejectManualRequest`, `sendSignInEmail`, `sendEmailCode`, `requestEmailChange`, `confirmEmailChange` and `applyEmailChange` in `src/lib/email-change.ts`, and `requestDeletion`, `cancelDeletion` and `completeDeletion` in `src/lib/account-deletion.ts`, and `tellQueued` and `fulfilOrder` in `src/lib/test-orders.ts`. Test: `tests/api/runs-lifecycle.test.mjs` > "a €990 Pentest run: queued, claimed, two briefings at 33% and 66%, sealed, charged its price".

Status: works.

### L2. Do your emails contain findings, report content or details about my site?
No finding titles, no evidence and no report content. Mails do name the site, and two kinds say something about the result: the briefing mail gives the number of findings so far, and the clean-result mail says nothing of medium severity or higher was confirmed. The start mail can name the address range the scans come from. Every mail ends with "Evidence and report content are never sent by mail."

Proof: `src/lib/worker-service.ts` > `reportProgress`; `src/lib/wallet.ts` > `settleRun`; `src/lib/email-core.ts` > `ABOUT` (footer). Test: `tests/unit/mail-core.test.mjs` > "the template escapes every value and puts the code first in the text part" (the footer); `tests/e2e/customer-journey.spec.mjs` > "7. worker claims: started mail, live notes, spend and findings, and a briefing at half the budget, all without a reload" (the briefing mail); `tests/api/sealed-reissue.test.mjs` > "a new code is mailed to the owner, the old code stops working, and nothing secret stays behind".

Status: works.

### L3. Which sender address do the mails use, and is there a reply address?
Unless the server settings say otherwise: sender "hackmywebsite.ai <no-reply@hackmywebsite.ai>", replies go to the support address info@hackmywebsite.ai. The footer reads "Questions: <support>. Did not expect this mail, or seeing traffic you did not ask for? <abuse contact>". There is no unsubscribe line.

Proof: `src/lib/email-sender.ts` > `mailFrom`, `mailReplyTo`; `src/lib/email-core.ts` > `contactLine`. Test: `tests/api/mail-queue.test.mjs` > "queueEmail sends a house-style mail at once and removes the body afterwards".

Status: works.

### L4. Can I switch notifications or mails off?
No. There is no setting and no unsubscribe link; "Mark all read" is the only control. Reporting our mail as spam stops everything, sign-in links and codes included (L11), so do not advise that.

Proof: `src/lib/notifications.ts` > `notify` (reads no preference); `prisma/schema.prisma` has no preference field. Test: no test.

Status: open.

### L5. A mail came late or not at all, for example the report-ready mail. How often do you retry?
A mail is tried at once, then after 1, 5, 15 and 60 minutes: five tries, the last about 81 minutes after the first, never after its code has expired. The notification is in the portal from the start. For a report the run page says "The mail with the code has not left yet. We keep trying to deliver it to <address>." and after giving up "The mail with the code could not be sent to <address>. Request a new code." The customer can always press "Email me a new code". Once the provider has accepted a mail, the portal cannot see whether it reached the inbox.

Proof: `src/lib/email-sender.ts` > `attemptRow`; `src/components/portal/final-report-card.tsx` > `MailLine`. Test: `tests/api/mail-queue.test.mjs` > "a mail the provider refuses outright fails at once, a lasting outage fails after five attempts". The two lines on the run page: no test.

Status: partly. Only the report mail shows its state to the customer.

### L6. The mail provider is down for an hour. What happens to waiting mail, and to codes that expire meanwhile?
Mail stays queued and is retried after 1, 5, 15 and 60 minutes, so a mail created when the outage began leaves about 81 minutes later; after a fifth failure staff can retry it. A domain check code (15 minutes) runs out first: its mail is dropped and the customer asks for a new one. A delivery code keeps its 48 hours. Sign-in is not queued: "We could not send the sign-in mail just now. Try again in a minute."

Proof: `src/lib/email-sender.ts` > `attemptRow`, `sendSignInEmail`. Test: `tests/api/mail-queue.test.mjs` > "a provider outage leaves the mail pending with backoff, and a later run delivers it once".

Status: works.

### L7. Can a mail with a code still go out after the code has expired?
No. A code mail carries the end time of its code (15 minutes for a domain check code, 48 hours for a delivery code), and that is checked right before every try. An expired mail is closed and staff cannot retry it: "That mail cannot be retried: what it carried has expired."

Proof: `src/lib/email-sender.ts` > `attemptRow`, `retryOutboxRow`. Test: `tests/api/mail-queue.test.mjs` > "a mail is never sent after expiresAt".

Status: works.

### L8. I asked for a new code twice in a row. Do I get two mails, and which code works?
Only the newest code works. Each "Email me a new code" locks all earlier delivery codes. If the first mail had already left you get two mails; if it was still waiting it is dropped. After six in an hour: "You requested 6 new codes in the last hour." A domain check code asked again for the same mailbox within 20 seconds counts as a double click: one mail, and the code stays valid. Later requests replace it, within the limits of D4: five per hour for an owner of the domain, three per hour and ten per 24 hours shared by all other accounts.

Proof: `src/lib/report-bundle.ts` > `issueDeliveryCode`; `src/lib/verification.ts` > `sendEmailCode`. Test: `tests/api/sealed-reissue.test.mjs` > "a new code is mailed to the owner, the old code stops working, and nothing secret stays behind".

Status: works.

### L9. Two web processes or two job runs send at the same moment. Can I get the same mail twice?
No. A mail is claimed by exactly one sender before it goes out; the others skip it. A send that was cut off by a crash is picked up after two minutes with the same reference, so the provider can recognise a repeat.

Proof: `src/lib/email-sender.ts` > `attemptRow`. Test: `tests/api/mail-outbox.test.mjs` > "two job runs at the same moment do not send a mail twice".

Status: works.

### L10. My mail bounced (mailbox full or address gone). What do you do with my address?
Address gone: the address goes on the do-not-mail list, waiting mail for it is dropped, and the portal shows "Mail to your address bounced" with "Sign-in links and codes cannot reach you there. Write to <support> from a working address." Mailbox full, when the provider calls it temporary: the address stays usable, the notice says "Mail to <address> was not delivered", and the lost mail is not sent again by itself. Only staff can lift a block: admin Email page, Suppression list, Remove. Until then the customer gets no sign-in link.

Proof: `src/lib/email-sender.ts` > `recordDeliveryEvent`; `src/app/api/webhooks/resend/route.ts` > `tellCustomer`. Test: `tests/api/mail-webhook.test.mjs` > "a hard bounce suppresses the mailbox, tells the customer and leaves an audit row".

Status: works.

### L11. I marked one of your mails as spam. What happens next?
We stop mailing that address completely, sign-in links and codes included. The portal shows "Our mail to your address was reported as unwanted" and "If that was a mistake, write to <support>." Staff see it on the abuse desk under "Mail reported as spam" as a signal only: nothing is held or stopped. Staff lift it the same way as a bounce.

Proof: `src/lib/email-sender.ts` > `recordDeliveryEvent`; `src/app/admin/abuse/page.tsx` > `AbuseDeskPage`. Test: `tests/api/mail-webhook.test.mjs` > "a spam complaint suppresses the address, and outranks an earlier bounce".

Status: works.

### L12. My address is blocked. Do I still get sign-in links and delivery codes, and how is the block lifted?
No. The sign-in page says "We do not send mail to this address: earlier mail to it bounced or was reported as unwanted, so no link was sent." and that signing in with another address opens a separate, empty account. A requested delivery code is created and the previous one stops working, but no mail goes out; the run page says "We do not send mail to <address>: earlier mail to this address bounced or was refused. Contact support." Staff find the address with the search on the admin Email page (the list shows the 100 newest, the search finds any) and press Remove under "Suppression list" once the owner confirms the mailbox works; that is recorded as `email.suppression.remove`. Nothing is sent again by itself afterwards, so the customer asks for a new link or code.

Proof: `src/lib/email-sender.ts` > `sendSignInEmail`, `queueEmail`; `src/app/admin/email/actions.ts` > `removeSuppressionAction`; `src/app/admin/email/page.tsx` > `AdminEmailPage`. Test: `tests/api/mail-signin.test.mjs` > "an address that bounced before gets no link and an honest message"; `tests/api/mail-admin.test.mjs` > "an operator can take an address off the suppression list" and "the console finds mail and suppressed addresses by recipient".

Status: works.

### L13. A domain check code went to a role mailbox that does not exist. Do I find out?
First the page says "The code is on its way. It expires after 15 minutes." When the provider reports the bounce, the mail is marked bounced, the mailbox is blocked for every customer, `email.bounce` is written to the audit log, and the requester gets a portal notification "Mail to <mailbox> bounced" with "Choose another mailbox or another way to verify." No mail is sent about it. Trying that mailbox again answers "We cannot mail that mailbox: an earlier message to it bounced or was reported as unwanted."

Proof: `src/lib/email-sender.ts` > `recordDeliveryEvent`; `src/app/api/webhooks/resend/route.ts` > `tellCustomer`. Test: `tests/api/mail-webhook.test.mjs` > "a hard bounce suppresses the mailbox, tells the customer and leaves an audit row".

Status: works.

### L14. What happens to a code inside a stored mail after it was sent? Can staff read codes on the admin mail page?
Once a mail has left, its stored text is replaced by "[removed after sending]"; the same happens when it expires, is replaced, blocked or bounces. A sign-in link is never stored. The admin Email page shows address, subject, state and error, never the text. A failed mail keeps its text in the database, out of sight, until its code expires or 7 days pass.

Proof: `src/lib/email-sender.ts` > `attemptRow`, `runEmailJobs`; `src/app/admin/email/page.tsx` > `AdminEmailPage`. Test: `tests/api/mail-admin.test.mjs` > "the console shows why a mail did not leave, never what was in it".

Status: works.

### L15. Can a notification inside the portal contain a secret link or a code?
No. The report notification links to the run page and only says the code was sent by email. Old notifications that held a delivery link are pointed at the run page by the clean-up job. This rests on every sender keeping the rule, not on a filter.

Proof: `src/lib/report-bundle.ts` > `issueDeliveryCode`, `runRetention`. Test: `tests/api/sealed-retention.test.mjs` > "a notification from before the change stops holding the delivery link".

Status: works.

### L16. Staff: where do I see whether a mail was sent, failed or blocked, and can I send it again?
On the admin Email page: address, subject, state, "N of 5 attempts", error, next try and the provider reference, filtered by Waiting, Sent, Failed, Bounced or reported, Not sent, and searchable by recipient (the search covers the suppression list too). Retry works for a mail that has not left and still has its text; it is refused when the mail left, expired, was replaced or the address is blocked. Every Retry, also a refused one, is recorded as `email.retry`. For a report mail that already left, send a new code from the customer page (K32).

Proof: `src/app/admin/email/page.tsx` > `AdminEmailPage`; `src/app/admin/email/actions.ts` > `retryEmailAction`; `src/app/admin/customers/actions.ts` > `reissueDeliveryAction`. Test: `tests/api/mail-admin.test.mjs` > "Retry is refused when sending the mail now would be wrong" and "the console finds mail and suppressed addresses by recipient".

Status: works.

### L17. Staff: how are the delivery reports from the mail provider checked, and what happens to a forged one?
Each report must carry a signature made with a secret shared with the provider, over the exact message and a time at most five minutes old. Anything else is refused with "Invalid signature" and changes nothing. A report about a mail we did not send is ignored, so nobody can get a stranger blocked.

Proof: `src/app/api/webhooks/resend/route.ts` > `POST`; `src/lib/email-core.ts` > `verifyWebhookSignature`. Test: `tests/api/mail-webhook.test.mjs` > "a webhook without a valid signature changes nothing".

Status: works.

### L18. Staff: how do I know that bounce and spam reports from the provider arrive at all?
The Email page says it under "Bounce and complaint reports": "Configured: yes" when the signing secret is set, or "RESEND_WEBHOOK_SECRET is not set: every report of the mail provider is refused, and no address is ever blocked or flagged." with "Configured: no". It also says when the last report about one of our mails arrived and what it was (a bounce, a spam complaint or a failed delivery), or "No report has arrived yet." The secret itself is never shown.

Proof: `src/app/admin/email/page.tsx` > `AdminEmailPage`; `src/app/api/webhooks/resend/route.ts` > `POST`. Test: `tests/api/mail-admin.test.mjs` > "the console says whether the provider's reports can arrive, when one last did and when the mail job last ran, never the secret".

Status: works.

### L19. Staff: is there a background job for mail, and what if it is switched off?
Yes. It starts with the server and runs every 30 seconds: it picks up interrupted sends, closes expired mail, retries what is due, removes stored text and deletes log rows after 180 days. Switched off, first tries still happen, but nothing is retried or cleaned until staff press "Run the mail job now" on the admin Email page or an outside timer calls the job address. The Email page shows under "Mail job" whether the timer is on ("Timer on" or "Timer off"), the last run by the timer or an outside timer and whether it worked, and the last run from the page with its counts. Runs by a timer are recorded as the setting `job:email:lastRun`, runs from the page as the audit row `email.flush`.

Proof: `src/lib/scheduler.ts` > `startScheduler`, `runJob`, `lastJobRun`; `src/instrumentation.ts` > `register`; `src/lib/email-sender.ts` > `runEmailJobs`; `src/app/admin/email/page.tsx` > `AdminEmailPage`. Test: `tests/api/mail-outbox.test.mjs` > "the mail job answers with what it did"; `tests/api/mail-admin.test.mjs` > "the console says whether the provider's reports can arrive, when one last did and when the mail job last ran, never the secret". The in-process timer itself: no test.

Status: works.

## 7. Abuse and staff

### Access to the staff console

### S1. Can a customer open an admin page, press a staff button or fetch a staff download?
No. A signed-in customer gets the site's plain 404 page ("This page could not be found.") on every console address, on every staff form posted with their own session, and on the staff downloads. A signed-out visitor is sent to the sign-in page. Every page, action and download checks the caller itself as its first step: 19 pages plus the layout, 48 actions in 9 files and 4 route handlers were read, and none lacks the check. The same check also holds back staff who have not entered their second factor in this session (S6). Every action then checks the role of the staff member before it reads or changes anything (S7).

Proof: `src/lib/authz.ts` > `requireAdmin`, `requireStaffAction`. Test: `tests/api/admin-access.test.mjs` > "every admin server action calls requireAdmin() as its first statement" and "an admin's form, replayed with other cookies, is refused: signed out to /login, a customer gets a 404"; `tests/api/staff-roles.test.mjs` > "every staff action checks its lowest role right after requireAdmin(), and the matrix is the decided one"; `tests/e2e/admin-console.spec.mjs` > "a customer has no link to the console and gets a plain 404 for every way in".

Status: works.

### S2. What does a signed-out visitor get on /admin, and what does a forged request for only the page part get?
A signed-out visitor is sent to the sign-in page and receives no console content. A forged request that asks for a page without its surrounding layout gets nothing either, signed out or as a customer, because every page checks the caller itself. The tests first prove that such a request really skips the layout for an admin, then check every console address for leaked data and headings.

Proof: `src/lib/authz.ts` > `requireAdmin`; `src/app/admin/layout.tsx` > `AdminLayout`. Test: `tests/api/admin-access.test.mjs` > "control: a forged partial-render request really renders a page without the admin layout" and, per route, "... gives nothing to a signed-out visitor, a customer or a forged request".

Status: works.

### S3. Can a customer see another customer's run, report, wallet, notifications or domain by changing an id in the address?
No. Every portal page, action and route looks a record up by its id together with the signed-in account. A foreign run id gives the 404 page, the live feed answers 404 "Not found", a cancel form with a foreign run id changes nothing, and "Email me a new code" issues nothing. A foreign payment id in the wallet address shows no banner. A domain action with a foreign id answers "That domain is not in your account." Wallet and notifications carry no id in the address. A report link and code used from another account return the sealed file without the key.

Proof: `src/app/(portal)/assessments/[id]/page.tsx` > `AssessmentDetailPage`; `src/app/api/assessments/[id]/events/route.ts` > `GET`; `src/app/(portal)/domains/actions.ts` > `ownDomain`; `src/app/(portal)/wallet/page.tsx` > `returnBanner`; `src/lib/report-bundle.ts` > `unlockDelivery`. Test: `tests/api/sealed-reissue.test.mjs` > "a run that is not yours cannot be given a new code"; `tests/api/money-wallet-page.test.mjs` > "a customer only ever sees their own money"; `tests/api/verify-email.test.mjs` > "another account's domain id is useless in a forged request"; `tests/api/sealed-delivery.test.mjs` > "another signed-in account gets the ciphertext but not the key". Notifications: no test.

Status: works.

### S4. I added my address to ADMIN_EMAILS. From which moment am I staff?
From your first request once the app runs with the new list. With an account and an open session, the console is yours on your next page load: no need to sign out and in, but it first asks you to set up a second factor (S6). Without an account, you are staff from your first sign-in, again with the set-up before the console opens. The same holds for OPS_EMAILS and SUPPORT_EMAILS, with the Ops or the Support role (S7); an address on more than one list has the highest role. The lists are checked on every request and the stored role is corrected to match. A change to a list needs a restart of the web service: the lists are read from its environment, which is fixed when it starts. On the test stack a list added to its environment was not seen by the running app, also not after the app restarted its server in place.

Proof: `src/lib/authz.ts` > `loadSessionUser`, `currentAdmin`; `src/auth.ts` > `bootstrapAccount`. Test: `tests/api/admin-access.test.mjs` > "an address on ADMIN_EMAILS is an admin from its first sign-in, even when the stored role says USER"; `tests/api/mail-signin.test.mjs` > "an address in ADMIN_EMAILS is an admin from its very first sign-in".

Status: works.

### S5. An admin was removed from ADMIN_EMAILS. When does the access end?
On their next request once the app runs with the new list. An address that is still on OPS_EMAILS or SUPPORT_EMAILS keeps that role instead (S7). The open session is not ended: they stay signed in as an ordinary customer, the console answers with the 404 page, and the Admin link disappears from their portal. What they did as staff stays in the audit log under their address.

Proof: `src/lib/authz.ts` > `requireAdmin`, `loadSessionUser`. Test: `tests/api/admin-access.test.mjs` > "an address that is not on ADMIN_EMAILS has no access, even when the stored role says ADMIN".

Status: works.

### S6. How do staff sign in, and how long does a staff session last?
With the mailed link or code, like customers, and then a second factor that every staff address must use, whatever its role (S7). The first time, every console page sends the staff member to "Set up your second factor": a setup link and a key for an authenticator app (time-based, 6 digits, a new code every 30 seconds, issuer hackmywebsite.ai). It is turned on only after one valid code, and then ten single-use recovery codes are shown once; only keyed hashes of them are stored, and the key itself is stored encrypted. After every new sign-in the console asks "Enter the 6-digit code from your authenticator app." A code works once. The passed check belongs to that one session (account and sign-in time) and lasts until the session ends, at most 12 hours; then the code is asked again. Until the code is entered, every console page and form sends the staff member to the code page and afterwards back to the page that was asked for, and the console downloads answer 404, as they do for a customer. Five wrong codes in a row lock the account for 15 minutes, with an audit row; the sign-in page and its mail stay the same for every address, so nobody learns from them that an address is staff. A recovery code opens the console once, and the page then says how many are left. Nobody can switch off their own second factor: another member of staff with the Admin role resets it on the staff member's page in the console, with a reason and a tick, and every session of that account ends; its next sign-in sets up a new one. Set-up, passed checks, locks and resets are in the audit log (`staff.2fa.enroll`, `staff.2fa.verify`, `staff.2fa.lock`, `staff.2fa.reset`). When no admin can get in at all, `scripts/reset-staff-2fa.mjs` resets one account from a shell on the server, recorded with the actor `cli`. A staff session ends after 30 minutes without activity and 12 hours after the sign-in at the latest, and "Sign out" ends every session of that account on every device.

Proof: `src/lib/authz.ts` > `requireAdmin`; `src/lib/staff-2fa.ts` > `checkStaffCode`, `confirmSetup`, `grantPass`, `resetStaffSecondFactor`; `src/lib/staff-2fa-core.ts`; `src/app/login/two-factor/page.tsx`; `src/app/login/two-factor/setup/page.tsx`; `scripts/reset-staff-2fa.mjs`; `src/auth.ts` > `checkSession`; `src/lib/session-core.ts` > `sessionLimits`. Test: `tests/api/staff-2fa.test.mjs` > "a staff account without a second factor is sent to set one up from every console page, and the page it asked for is kept", "set-up: the key and the setup link are shown, a wrong code turns nothing on, the right code turns it on and shows ten recovery codes once", "a sign-in by magic link is challenged with the 6-digit code, the right code opens the console, and a code works only once", "five wrong codes lock the account for 15 minutes with an audit row, and nothing on the sign-in page tells a stranger the address is staff", "a recovery code works once: it opens the console, says how many are left, and is used up", "nobody can reset their own second factor; another admin can, every session of that account ends, and the new set-up is audited too" and "break-glass: when no admin can get in, a script on the server resets one staff account and writes an audit row with actor cli"; `tests/unit/staff-2fa-core.test.mjs` > "TOTP matches the RFC 6238 test values (SHA-1, the last six of the eight digits)"; `tests/e2e/admin-journey.spec.mjs` > "1. a customer cannot open the console, and the second admin signs in by magic link for the first time and lands as staff" (the set-up page and the code page in a browser); `tests/api/session-length.test.mjs` > "staff are signed out after 30 minutes, everywhere, and the console asks for a new sign-in"; `tests/api/mail-code.test.mjs` > "staff who sign in with the code still enter their second factor before the console opens".

Status: works. A new set-up after a reset trusts whoever holds the mailbox at that moment: confirm the reset with the person by phone or in person.

### S7. Can a colleague get read-only or limited staff access?
Yes. There are three staff roles, each from its own list in the server settings and read on every request: Support (SUPPORT_EMAILS), Ops (OPS_EMAILS) and Admin (ADMIN_EMAILS). An address on more than one list has the highest role. Every role sets up and uses the second factor (S6), every role can read every page of the console, and the console shows the role under "Signed in as".

- Support works abuse tickets: log a notice, correct its facts, link or unlink the run, record the acknowledgement, close and reopen. The reply drafts are on the ticket; replies go out from the abuse mailbox. Support is given no other button.
- Ops can also cancel and stop runs (one run or every run on an address), place, release and reject holds, withdraw a report from a ticket, send a new delivery code, release the report of a Deep test after its expert review (R33, switched off since 10 December 2026; never on their own account), quarantine and release addresses and ranges, approve and reject signed authorizations, re-check and withdraw proofs, switch and lift mailbox codes, retry mail, run the mail job, remove a suppression, reset a sign-in limit, send a test mail, switch a worker off or on, re-sync a payment, mark a failed refund handled and decline a clean-result credit, log, apply and cancel a change of a customer's sign-in address (A16), carry a deletion through (log the request, download the customer's data, record the checks and the decision about unused credit, cancel it, A20), and refund, adjust or approve a clean-result credit up to €100 at once.
- Admin can do everything: also the settings (register a worker, give it a new token, set its source address, add and edit address ranges), approving or rejecting money actions above €100, overriding the refund rule of a deletion, and resetting another staff member's second factor.

Above €100, either way, a refund, a manual adjustment or approving a clean-result credit is a request for every role, Admin included. The page says "Waiting for a second approver.", and nothing moves: no ledger row, no refund and nothing to Stripe. A different member of staff with the Admin role approves or rejects it on the Payments page under "Money actions waiting for a second approver". Only the approval moves the money, through the same steps as an action up to €100, and the audit row of the money names both people (`requestedBy`, `approvedBy`); the request and the money are written in one transaction, so a request moves money once at most. Nobody approves their own request ("You asked for this yourself. A different person with the Admin role approves it. Nothing changed."), and nobody approves a money action on their own account. A rejection needs a note and moves nothing. A request that nobody decides lapses after 7 days and can then only be rejected. The audit log has `money.approval.request`, `money.approval.approve` and `money.approval.reject` (target `approval:<id>`).

A button a role may not use is not shown. A form sent anyway, for example copied from another person's page, changes nothing: it is written to the audit log as `staff.refused` with the role it needs, and the staff member lands on "Your role does not allow this.", which says which role the action needs and that nothing was changed.

Proof: `src/lib/staff-roles.ts` > `STAFF_ACTIONS`, `staffRoleFor`, `needsSecondApprover`; `src/lib/authz.ts` > `requireStaffAction`, `staffCan`, `loadStaffSession`; `src/lib/money-approvals.ts` > `requestMoneyApproval`, `approveMoneyApproval`, `rejectMoneyApproval`; `src/lib/wallet.ts` > `refundPayment`, `adjustWallet`, `decideCleanCredit` (the approval is claimed in the same transaction); `src/app/admin/payments/actions.ts`; `src/app/admin/not-allowed/page.tsx`; `prisma/schema.prisma` > `enum Role`, `MoneyApproval`. Test: `tests/api/staff-roles.test.mjs` > "every staff role passes the second factor before the console opens, and the console names the role", "SUPPORT sees the abuse queue, logs a notice, records the answer and closes the ticket, but is given no containment", "SUPPORT sees no refund button on the payments page, and a forged refund or adjustment is refused with nothing changed", "OPS refunds €50 at once with a ledger entry, and up to €100 an adjustment acts at once as well", "OPS asks for a €500 card refund: Waiting for a second approver; an ADMIN approves, only then the ledger and Stripe move, and the audit row names both", "nobody approves their own request: the admin who asked is refused, a different admin approves, and both names are in the audit row", "a request that is rejected moves nothing, and approving a clean-result credit waits for a second approver too", "the role matrix: SUPPORT is refused what OPS may do, OPS is refused what only ADMIN may do, and nothing changes" and "every staff action checks its lowest role right after requireAdmin(), and the matrix is the decided one"; `tests/unit/staff-roles.test.mjs`.

Status: works as far as tested. The second approver between two admins, the refusal of a request's own author and the role check of every action pass on the test stack; the Support and Ops cases of `tests/api/staff-roles.test.mjs` have not run yet, because the running test stack needs a restart to know their accounts (see "Not confirmed").

### S8. A development switch was left on in production. What stops it from working?
Every switch is read through one check that also asks whether this is a local deployment. Local means: a build that is not a production build, or a production build whose configured site address has the host name localhost, 127.0.0.1 or ::1, or ends in .localhost or .test. An empty or unreadable address, and names such as staging.hackmywebsite.ai, are not local. On a real host the dev sign-in is not offered, a top-up without Stripe answers "Payments are not available right now. Nothing was charged.", and the console shows "Development switches are set but ignored on this host".

Proof: `src/lib/dev-flags.ts` > `isLocalDeployment`, `devFlag`; `src/components/admin/shell.tsx` > `AdminShell`. Test: `tests/unit/dev-flags.test.mjs` > "every switch is ignored in production on a real host" and "a production build is local only on a loopback or reserved test host".

Status: works.

### S9. Do the /dev-login page and the /api/dev routes exist in production?
The files are part of the app, but on a real host they answer 404: the page shows the not-found page, and both routes return "not found" and set no cookie. A correctly signed dev cookie opens nothing there. They work only on a local deployment with the dev admin switch on and a signing secret of 16 characters or more.

Proof: `src/app/dev-login/page.tsx` > `DevLoginPage`; `src/app/api/dev/login/route.ts` > `POST`; `src/lib/dev-admin.ts` > `devAdminEnabled`. Test: `tests/api/admin-access.test.mjs` > "the dev admin does not exist when its switch is off"; `tests/unit/admin-dev-admin.test.mjs` > "the switch is ignored on a real host, whatever the environment says".

Status: works.

### S10. Can staff sign in as a customer or act on a customer's behalf?
No. There is no "view as customer" anywhere; "Customer view" in the console opens the staff member's own portal. Staff act for a customer only through the console's own buttons (stop a run, mail a new code, adjust credit), logged under the staff member's address.

Proof: `src/lib/authz.ts` > `currentAdmin`; `src/components/admin/shell.tsx` > `AdminShell`. Test: no test.

Status: works.

### Support tools

### S11. What can staff see about a customer, and what can staff do to an account?
The list shows address, name, staff or customer, "Under hold", balance, held amount, runs, domains (with how many were removed) and join date (a deleted account shows "Deleted", one with a scheduled deletion "Deletion scheduled"), and above it the changes of sign-in address whose two mailboxes are proven and that wait for staff, and the scheduled deletions with what they still need. The customer page adds the last sign-in with address and browser, how often staff opened the page, the sign-in address with an open change of it (the new address, what proves each mailbox, when it lapses) and the last closed ones, a scheduled deletion with its four steps (the data export, the checks, the decision about unused credit with what the refund rule says, and what still holds the deletion back), domains with proof and expiry (removed ones marked), runs with money, times, worker, source address, the state of the delivery code and its access log, payments, ledger, credit, holds, abuse tickets, notifications, whether a report key is set, recent audit rows and a link to the account's whole audit trail. On a customer account its buttons are "Send a new code"; under "Sign-in address", "Log a change for the customer", "Change the address" (only once both mailboxes are proven) and "Cancel the request" (A16); and under "Deletion", "Log a deletion request for the customer", "Download the data (JSON)", "Record the checks", "Record the decision" and "Cancel the deletion" (A20), all for the Ops role or higher, and "Override the rule" for the Admin role. On a staff account the page also shows the second factor (when it was set up, recovery codes left, a lock) and, for every member of staff with the Admin role but the account itself, "Reset second factor" (S6). Elsewhere staff can adjust credit (not on their own account), refund, reset the sign-in limit of an address, decide on verifications, stop runs, place holds and withdraw a report from an abuse ticket; which of these a staff member may press depends on their role, and money actions above €100 wait for a second approver (S7). Staff cannot replace a report key, block sign-in or sign a customer out; they change an address only after both mailboxes are proven, and an account is deleted by the accounts job after its 7 days, never at once.

Proof: `src/app/admin/customers/[id]/page.tsx` > `AdminCustomerPage`; `src/app/admin/customers/[id]/sign-in-address.tsx` > `SignInAddress`; `src/app/admin/customers/[id]/deletion.tsx` > `Deletion`; `src/app/admin/customers/[id]/export/route.ts`; `src/app/admin/customers/actions.ts` > `reissueDeliveryAction`, `logEmailChangeAction`, `applyEmailChangeAction`, `cancelEmailChangeAction`, `logDeletionAction`, `verifyDeletionAction`, `decideDeletionAction`, `cancelDeletionAction`. Test: `tests/api/admin-console.test.mjs` > "the customer page shows what support needs, and nothing that opens a report"; `tests/api/account-lifecycle.test.mjs` (the S3b and S3a tests).

Status: partly. No tool to block sign-in or sign a customer out.

### S12. Is there a search for a customer, a run or a domain?
Yes, three separate ones. Customers: one box that matches part of the address, the name or a domain, or a full account id or run id. Runs: run id, host or customer address, plus source IP, a moment in UTC (runs worked on within 15 minutes of it) and status, at most 100 results. Domains: the box on Verifications matches part of a hostname or customer address, at most 50 results. There is no single search across everything.

Proof: `src/app/admin/customers/page.tsx` > `AdminCustomersPage`; `src/app/admin/runs/page.tsx` > `AdminRunsPage`; `src/app/admin/verifications/page.tsx` > `AdminVerificationsPage`. Test: `tests/api/admin-console.test.mjs` > "a customer is found by email, by domain and by run id"; `tests/api/runs-admin.test.mjs` > "staff find a run by host, customer, run id, status, and by source address at a moment".

Status: works.

### S13. Can staff open the details of a run and see why it failed?
Yes. The run page shows customer, target, depth, budget, charge and internal cost, the times, attempts, last heartbeat, briefings sent, findings counted per severity, and "Failure reason", the technical reason that the customer's page does not show. Below that: the authorization record, the proof of ownership, worker and source address per attempt, stop orders and holds, the sealed report's id, hash and size, and a timeline. "Export JSON" downloads the same record with the exporter's name, and every export is logged; opening the run file is recorded too (S18).

Proof: `src/app/admin/runs/[id]/page.tsx` > `AdminRunDossierPage`; `src/app/admin/runs/dossier.ts` > `loadRunDossier`; `src/app/admin/runs/[id]/export/route.ts` > `GET`. Test: `tests/api/runs-admin.test.mjs` > "the dossier of a run answers who authorized it, on which proof, who ran it and from where, and exports as JSON". The "Failure reason" field: no test.

Status: works.

### S14. Can staff cancel a run, put it back in the queue or end a stuck one?
With the Ops role or higher (S7), an open run has four controls that each need a reason: "Cancel run" (a waiting run ends at once at no charge, a working run is told to stop and the work done is charged), "Stop this run" under "Stop for abuse" (with a no-charge box), "Stop all runs on this address", and "Place hold" on the run, the customer or the host. Open holds show "Release hold" and "Reject and cancel", which need a reason of at least 10 characters and a tick, as on the Holds page. A stop takes effect when the scanner confirms, after ten minutes at the latest, or at once when the scanner is gone. There is no requeue button and no neutral way to end a stuck run at no charge. Requeueing happens by itself when a scanner goes silent or shows no progress, and when you switch the worker off; after three attempts the run fails at no charge.

Proof: `src/app/admin/runs/actions.ts` > `stopRunAction`, `killRunAction`, `killByIpAction`, `placeHoldAction`, `resolveHoldAction`; `src/lib/run-lifecycle.ts` > `stopRun`, `requeueRun`. Test: `tests/api/runs-admin.test.mjs` > "a control without a reason does nothing, and every control says what it did".

Status: partly. No requeue button and no neutral no-charge end.

### S15. Can staff read a customer's report?
No. The report is stored only as a sealed file. The console shows its id, hash, size and the number of codes issued, and has no way to open or download it. Of the results it shows numbers only: findings per severity, briefings sent, cost and progress lines. The one exception was the expert review of a Deep test (R33), which showed the findings to Ops and Admin while it waited; it is switched off since 10 December 2026, so no run file shows them any more. Finding titles, briefing text and the agents' notes are kept in readable form in our database so the customer's run page can show them, so someone at our end with database access can read those. Only the customer can open the final report. See K27 for the wording towards customers.

Proof: `src/app/admin/runs/dossier.ts` > `loadRunDossier`; `src/app/admin/runs/[id]/page.tsx` (section "Expert review", shown only for a package with `expertReview: true`, so for none); `src/lib/worker-service.ts` > `reportProgress`, `appendRunEvents`. Test: `tests/api/admin-console.test.mjs` > "no admin page shows a delivery code, a token, a hash, key material, a mail body or a finding".

Status: works.

### S16. What is in the audit log, and can I filter it by run, customer or domain?
A row has time, actor, action, target, details and the caller's address. Staff actions are logged (stops, holds, worker changes, refunds and adjustments, verification decisions, mailbox code switches and lifted pauses, mail actions, egress changes, abuse tickets, exports, new delivery codes, report withdrawals), and so are staff views of a customer page or a run file, customer actions such as signing in and out, queueing a run, verifying or removing a domain, a wrong mailbox code, switching mailbox codes off or on, or replacing a report key, plus worker and system events such as a pause of mailbox codes. Filters: actor contains, action starts with, target, from day and to day, "Account" (an address or account id: every row about that account) and "Host" (with or without www: rows whose target is that host or one of its domains, runs, tickets or mailboxes, and rows whose details name it). A run is found with target `run:<id>`, and the customer page links to the account's trail.

Proof: `src/app/admin/audit/page.tsx` > `AdminAuditPage`, `accountFilter`, `hostFilter`, `targetHref`; `src/lib/audit.ts` > `audit`. Test: `tests/api/admin-console.test.mjs` > "the audit page shows actor, action, target and details, and filters on each", "the audit page filters on the account a row is about, by address or by id, and the customer page links to it" and "the audit page filters on a host: targets that are the host or point at what belongs to it, and details that name it".

Status: partly. Run and domain targets have no link to open them; only account, ticket and egress targets do.

### S17. Is every staff action written to the audit log?
Yes, as far as the code reads. Every staff action that changes something leaves a row: some write it themselves, the rest through the shared function they call (run stops, kills and holds and their release or rejection, the new delivery code, report withdrawals, refunds, credit adjustments and clean-credit decisions, sign-in limit resets, verification approvals, rejections and withdrawals, address quarantine). None was found without one. Money actions above €100 add `money.approval.request`, `money.approval.approve` and `money.approval.reject`, and the row of the money names who asked and who approved (S7). A form that a role may not use leaves a `staff.refused` row and changes nothing. Two notes: no single test checks that every action writes its row, though `tests/api/staff-roles.test.mjs` checks that every server action checks its role first; and several rows are written just after the change, not together with it, so a failed write there would leave a change without its row.

Proof: `src/lib/run-lifecycle.ts` > `stopRun`, `killRuns`, `placeHold`, `resolveHold`; `src/lib/wallet.ts` > `refundPayment`, `adjustWallet`, `decideCleanCredit`; `src/lib/verification.ts` > `revokeDomain`; `src/lib/verification-manual.ts` > `approveManualRequest`, `rejectManualRequest`; `src/app/admin/egress/quarantine.ts` > `setIpQuarantine`; `src/lib/report-bundle.ts` > `reissueDeliveryAsStaff`, `withdrawReportForRun`; `src/app/admin/email/actions.ts` > `resetSignInLimitAction`. Test: no single test for all actions together.

Status: works.

### S18. Is it recorded when staff only look at a customer or a run?
Yes, for the page of one customer and the file of one run. Opening it writes `customer.view` or `run.view` with the staff member's address; opening the same page again within 15 minutes adds no second row. The customer page shows "Opened by staff: N times in the last 30 days, last by ..." with a link "Who looked". Lists and searches leave no row. Also logged are the run export, the abuse exports, opening the printable authorization record of an abuse ticket, and downloading a signed authorization document.

Proof: `src/lib/authz.ts` > `recordStaffView`; `src/app/admin/customers/[id]/page.tsx` > `AdminCustomerPage`; `src/app/admin/runs/[id]/page.tsx` > `AdminRunDossierPage`; `src/app/admin/abuse/[id]/record/page.tsx` > `AbuseRecordPage`. Test: no test checks that a view row is written.

Status: works.

### S19. Can a staff member credit their own account or approve their own domain?
A staff member cannot approve or reject a signed authorization of their own account, cannot adjust the balance of their own account, and cannot approve or decline a clean-result credit on their own account: "You cannot adjust the balance of your own account, or decide a credit on it. Ask another staff member to do it. Nothing changed." The account is recognised by its id and by the address in the staff identity. Above €100 a second person approves a money action (S7): nobody approves their own request, and the approver is never the customer whose wallet it is. A refund of one's own top-up up to €100 is not refused.

Proof: `src/lib/verification-manual.ts` > `isRequester`; `src/lib/wallet.ts` > `adjustWallet`, `decideCleanCredit`; `src/lib/money-approvals.ts` > `approveMoneyApproval`. Test: `tests/api/verify-manual.test.mjs` > "staff cannot decide on a request from their own account"; `tests/api/money-admin.test.mjs` > "staff cannot adjust the balance of their own account: the console refuses with a plain message and nothing moves"; `tests/unit/money-wallet-db.test.mjs` > "staff cannot decide a clean credit on their own account, by id or by address"; `tests/api/staff-roles.test.mjs` > "nobody approves their own request: the admin who asked is refused, a different admin approves, and both names are in the audit row". The refusal of an approver on their own account has no test.

Status: works.

### S20. A worker token leaked. Can staff disable the worker or give it a new token?
On Workers, press "New token" for that worker: the old token stops working at once and the new one is shown once ("It is shown once: only its hash is stored here."). "Disable" refuses every request of the worker and puts the runs it held back in the queue; "Enable" switches it on again. A worker is registered at the bottom of the page with a name, source IP and range, and its token appears in the answer. No token can be shown again later, and a worker cannot be deleted. Each step is logged without the token.

Proof: `src/app/admin/workers/actions.ts` > `rotateWorkerTokenAction`, `setWorkerStatusAction`, `registerWorkerAction`; `src/lib/worker-auth.ts` > `withWorker`. Test: `tests/api/runs-admin.test.mjs` > "workers: registered with a token that is shown once, switched off and on, given a new token, and told where to send from".

Status: works.

### S21. I gave a busy worker a new token. What happens to its run?
The old token is refused at once. The worker keeps its runs, because the token only proves which worker is calling, so the run goes on if the new token is installed before the ten-minute lease runs out. Otherwise the run returns to the queue by itself, the interrupted attempt is not charged, and the customer is told it is being restarted.

Proof: `src/app/admin/workers/actions.ts` > `rotateWorkerTokenAction`; `src/lib/run-lifecycle.ts` > `recoverExpiredLeases`, `requeueRun`. Test: no test for this case.

Status: works.

### Abuse desk and authorization

### S22. The target's own security team, its CDN or the hosting provider complains about our scan traffic. Who can show that run X at time T was authorized, by whom and for which scope?
Any staff member, as fast as a page opens. The run file shows "Authorization record" and "Proof of ownership": who agreed, when, from which IP address and browser, for which host and depth, the exact statement with its version and fingerprint, how ownership was proven and until when, and the re-check at the start. Linking the run to an abuse ticket freezes that record on the ticket. Export: "Export JSON" on the run file; on the ticket "Printable record" (also with the customer's details hidden) and JSON.

Proof: `src/app/admin/runs/dossier.ts` > `loadRunDossier`; `src/app/admin/abuse/data.ts` > `loadAuthorizationSnapshot`. Test: `tests/api/admin-abuse.test.mjs` > "linking a run freezes its authorization record, and later changes do not touch it".

Status: works.

### S23. The provider gives us a deadline of a few hours. Can staff find the run from a source IP and a time?
Yes. Step "Find the run" on a ticket searches on source IP, time (UTC), target host or run id, with a clock margin of 5 minutes to 4 hours. It finds a run by the address assigned to it when it was handed out and, since S2, by the address the portal measured for its traffic on every check-in ("The portal measured <address> as the source of this run's traffic."): a run whose traffic left from another address was stopped at once and is found by the address it really used. The linked run shows its request log: the measured source, the number of requests and hosts, the answers by class, and the rows as CSV (S37).

Proof: `src/app/admin/abuse/data.ts` > `findRuns`; `src/lib/run-egress.ts` > `checkHeartbeatEgress`; `src/components/admin/request-log-card.tsx`. Test: `tests/api/admin-abuse.test.mjs` > "a source IP plus a UTC time finds the run that used it, and only that run"; `tests/api/worker-egress.test.mjs`.

Status: works. The measured address of an attempt that went back to the queue is kept in the audit log of the run (`run.egress_measured`), not in the search.

### S24. How does staff stop a run, by run id and by IP address?
A ticket offers "Stop this run" and "Stop every run on this address"; the run file offers "Stop this run" under "Stop for abuse" and "Stop all runs on this address". A waiting run is cancelled at once at no cost. A scan in progress gets a stop order: the scanner reads it at its next check-in, its time on the run is no longer extended, no report is accepted, and after ten minutes the portal ends the run itself; it never starts again. The customer reads "A stop was requested. The worker is told to stop and the run ends within ten minutes." and gets a mail once it has ended, without the reason or the staff name.

Proof: `src/lib/run-lifecycle.ts` > `killRuns`, `stopRun`, called by `src/app/admin/abuse/containment.ts` > `stopRunNow`, `stopAddressNow` and `src/app/admin/runs/actions.ts` > `killRunAction`, `killByIpAction`. Test: `tests/api/runs-stop.test.mjs` > "the kill switch for an egress address stops every run on that address and no other (D18)".

Status: works.

### S25. A run was stopped for abuse and the authorization turned out to be invalid. What is the customer charged?
Nothing. A stop from the ticket reads the record at that moment: without a complete record (no authorization, no proof, a revoked or expired proof, or another host) the charge is waived and the ticket says "No valid authorization is on file for it, so the customer is not charged." With a valid record the customer pays for the work done until the stop. On the run file the waiver is a box staff tick ("Do not charge the customer: there was no valid authorization for this traffic."). Rejecting a hold and withdrawing a verification always stop at no charge.

Proof: `src/app/admin/abuse/containment.ts` > `mustWaive`; `src/app/admin/runs/actions.ts` > `killRunAction`, `killByIpAction`; `src/lib/run-lifecycle.ts` > `resolveHold`, `cancelRunsForDomain`. Test: `tests/api/admin-contain.test.mjs` > "an authorized run pays for the work done until the stop, an unauthorized one pays nothing, and a run nobody holds ends at once".

Status: works.

### S26. The run already finished and was charged, and the authorization proves invalid. Does the abuse desk refund it?
Not on the ticket itself. For a finished run the ticket says "The run has ended. There is nothing left to stop." When the run has a stored report, the ticket offers "Withdraw the report" with a reason the customer reads and a tick: the delivery codes, the sealed file and its record are deleted for good, the customer gets the notice and mail "Report withdrawn for <domain>" with that reason, and the ticket and the audit log record it. For a charged run the ticket points to the customer's payments: the money goes back with a refund or a manual adjustment on the Payments page.

Proof: `src/app/admin/abuse/contain-actions.ts` > `withdrawReportAction`; `src/app/admin/abuse/containment.ts` > `stopRunNow`; `src/lib/report-bundle.ts` > `withdrawReportForRun`. Test: `tests/api/admin-contain.test.mjs` > "the report of a finished run is withdrawn from its ticket: codes, record and file go, the customer is told why, and the ticket and the log say so".

Status: partly. The refund is a separate step on the Payments page.

### S27. What is a hold, what does it block, and how is it lifted or rejected?
A hold covers one run, a customer (all its runs) or a host (every run against it and its www name, from any customer). It is placed from a ticket, the Holds page or the run file. Runs under it are not handed to a scanner, and a held customer or host cannot queue a new run (S28); a scan in progress is paused, goes back in line, and the interrupted attempt is not charged. "Release the hold" lets the runs go on in their old place; "Reject and stop the runs" stops them for good at no charge; both need a reason and a tick. The customer reads "This run is paused for a review by our abuse desk. It keeps its hold and is not charged while it waits." (a notice in the portal, no mail). Each open hold shows how long it has been open, and a hold open for more than seven days gets its own line on the overview.

Proof: `src/lib/run-lifecycle.ts` > `placeHold`, `resolveHold`; `src/components/admin/hold-forms.tsx`; `src/app/admin/page.tsx` > `AdminOverviewPage`. Test: `tests/api/runs-stop.test.mjs` > "a hold keeps a run out of a worker's hands until staff decide: release puts it back, reject cancels it at €0 (D19)"; `tests/api/admin-contain.test.mjs` > "each open hold shows how long it is open, and a hold open for more than seven days is a line of its own on the overview".

Status: works.

### S28. A customer account is on hold. Can the customer still queue a run, top up or open older reports?
Top-ups and older reports, yes; a new run, no. The new assessment page shows "This account is being reviewed. You cannot queue a new assessment until the review is closed." instead of the form, and a domain under a host hold is marked "Under review" and cannot be chosen. The server refuses both too, reserves nothing and records `run.queue.refused`. Runs queued before the hold keep their place and their reserved budget, paused, until staff decide. Staff see "Under hold" on the customer page.

Proof: `src/app/(portal)/assessments/actions.ts` > `createAssessmentAction`; `src/app/(portal)/assessments/new/page.tsx` > `NewAssessmentPage`; `src/lib/queue.ts` > `holdIndex`. Test: `tests/api/runs-gates.test.mjs` > "an account or a domain under review cannot queue a new run, nothing is reserved, and what was queued before stays (D8)".

Status: works.

### S29. How long can a run stay on hold, and can the customer get the money back meanwhile?
Until staff decide: a hold never expires, so the reserved budget stays reserved. The Holds page shows how long each hold is open, and one open for more than seven days gets its own line under "Needs attention" on the overview. The customer can cancel a held run that waits in the queue from its own page at no cost, which frees the budget.

Proof: `src/lib/run-lifecycle.ts` > `cancelOverdueWaiting` (does not cover held runs); `src/app/(portal)/assessments/actions.ts` > `cancelAssessmentAction`; `src/app/admin/page.tsx` > `AdminOverviewPage`. Test: `tests/api/runs-stop.test.mjs` > "a run that is paused for a review can still be cancelled by its customer, at no cost (R21)"; `tests/api/admin-contain.test.mjs` > "each open hold shows how long it is open, and a hold open for more than seven days is a line of its own on the overview".

Status: partly. A hold has no time limit, and the only reminder is the line on the overview.

### S30. How does staff quarantine an IP address, and what does that change?
On a ticket ("Quarantine this address") or on the Egress page ("Quarantine an address" or "Quarantine the range"), with a reason and a tick. A scanner on that address is then given no new run. A scan that already uses it goes on until staff use "Stop every run on this address". One quarantined address does not change the public page; a quarantined range disappears from the public page and from the customer's allowlist text.

Proof: `src/app/admin/egress/quarantine.ts` > `setIpQuarantine`; `src/lib/worker-service.ts` > `egressFor`. Test: `tests/api/admin-console.test.mjs` > "one address is quarantined and released through EgressIpState, with a reason, a tick and an audit row".

Status: works.

### S31. How is a complaint recorded, how does the deadline work, and how long is a ticket kept?
"Log a notice" takes sender, notice id, channel, nature, time of receipt, deadline, source IP, target, time of the traffic and the full notice, and gives a reference such as AB-20261202-7K3Q. The clock starts at receipt; without a stated deadline 24 hours are assumed and noted, and the desk sorts by deadline. Statuses are open, acknowledged and closed. Closing needs a resolution, a note and a tick, and "authorized" is refused without a complete record. No step in the app removes a ticket; a closed one shows "Keep until" two years after closing. "Export the log" gives CSV or JSON for a date range; one ticket exports as JSON with the notice, the frozen record and its timeline.

Proof: `src/app/admin/abuse/actions.ts` > `createTicketAction`, `closeTicketAction`; `src/app/admin/abuse/export/route.ts` > `GET`. Test: `tests/api/admin-abuse.test.mjs` > "the log is exported as CSV with neutralised cells, and as JSON".

Status: works.

### S32. Does anything warn us when a notice arrives or a deadline is about to pass?
Yes, by mail to the abuse address. Notices still reach the mailbox, not the console, and staff log them by hand; logging a ticket mails the desk "New abuse ticket <reference>" at once. An open ticket that nobody acknowledged gets one reminder an hour before its deadline, "Abuse ticket <reference> is due <time>", when it was logged in time for that. Both mails carry the reference, the times and a link, never the notice text or anything about the customer, and each goes once per ticket; a background job named "abuse", every five minutes, sends the reminders and catches an alert that could not be sent at once. The overview and the desk also show "past the deadline" and "Due within 4 hours". A third mail comes from the ownership checks: when mailbox codes for a domain pause for the first time within 24 hours (D5), the desk gets "Mailbox codes paused for a domain", once per pause, with a link to the staff record and without the domain or the customer. The third pause within 24 hours opens a ticket by itself (sender "hackmywebsite.ai portal (automatic)", nature Other, due when the 24-hour pause ends), which brings the usual "New abuse ticket" mail.

Proof: `src/lib/abuse-alerts.ts` > `alertTicketCreated`, `runAbuseJobs`; `src/lib/abuse.ts` > `dueAlerts`, `alertMail`, `mailboxPauseAlertMail`; `src/lib/verification.ts` > `announcePause`, `openPauseTicket`; `src/lib/scheduler.ts` > `JOBS`. Test: `tests/api/admin-abuse.test.mjs` > "logging a notice opens a ticket with a reference, a deadline and an audit row" (the alert for a new ticket); `tests/api/role-mailbox-hardening.test.mjs` > "the first pause tells the owner and the abuse desk, and opens no ticket" and "while ten wrong codes stand in the 24 hours each further wrong code pauses again, and the third pause lasts 24 hours and opens a staff ticket". The reminder before a deadline: no test.

Status: works.

### S33. Is every abuse desk action in the audit log, and can we see the trail per ticket?
Yes for everything done on the abuse desk: logging, correcting, linking a run, acknowledging, stopping, holds, quarantine, withdrawing a report, closing, reopening, opening the printable record and every export each write a row, and so do the alert mails to the desk. The "Timeline" step on the ticket lists them with who and when. A stop or hold made from the run file is in the run's trail only: the "Ticket reference" typed there is free text, so the ticket's timeline, stop time and "Action taken" stay empty.

Proof: `src/app/admin/abuse/data.ts` > `ticketTimeline`; `src/app/admin/runs/actions.ts` > `killRunAction`. Test: `tests/api/admin-abuse.test.mjs` > "acknowledge, correct the facts, quarantine the source, close and reopen: each step is recorded once".

Status: partly. Actions taken from the run file do not reach the ticket.

### S34. Where does a third party find our abuse contact, and are the promises on the abuse page true?
Through "Report abuse" at the foot of every page, the public page /abuse and /.well-known/security.txt. Backed by code: stopping or holding the matching run ("We can order a run to stop at once, it then ends within about ten minutes"), the reply with the authorization record (sent by hand), ownership proof re-checked at the start with a record per run, consent for tests that change data, and "Assessments are assigned to the addresses listed on this page". Backed by people only: the contact address, and "We acknowledge your message. Our target is within one hour.", helped by the desk alerts (S32). Partly true: "we confirm that the traffic was not ours" (by finding no run; since S2 the address of every run is measured on each check-in and each run keeps a request log, S23, S37, but the egress gateway itself reports nothing to the portal). Not backed by anything in this code: the rules "no denial-of-service, no volume testing", which the scanner has to keep.

Proof: `src/app/abuse/page.tsx` > `AbusePage`; `src/app/.well-known/security.txt/route.ts` > `GET`. Test: `tests/api/abuse-contact.test.mjs` > "security.txt is served as plain text with a contact, a policy link and a future expiry"; `tests/api/site-copy.test.mjs` > "money and stop claims say what the code does".

Status: partly. The rules on volume rest on the scanner, and "not ours" rests on finding no run among measured addresses and request logs, without the gateway's own records.

### S35. What does our scanner call itself towards the target?
The scanner program is set to send the user agent "hackmywebsite.ai-scanner/0.3 (+https://hackmywebsite.ai/abuse)", which points to the abuse page; there is no extra header. It reports that text to the portal when it takes a run, and the ticket's record and reply draft quote it. Whether real scan traffic carries it cannot be confirmed: the scanner program here runs a stand-in scan that sends no traffic.

Proof: `../../worker/worker.mjs` > `SCANNER_USER_AGENT`, `runScan`. Test: `tests/api/admin-abuse.test.mjs` > "the reply and the record name the scanner's user agent as the worker reported it, on one line and as plain text".

Status: partly. Nothing proves that the traffic carries the text.

### S36. Is a run refused when there is no source address, or when the scanner's address is outside our ranges?
Yes at hand-out: a worker with no registered address, an address outside every range, a quarantined address or a range that is not active gets no run; the registered one is assigned. During the scan the portal measures the address of every check-in itself (S2): another address ends the run at once, no measurable address on two check-ins in a row ends it too, both as INCONCLUSIVE at no charge with the hold released. The scanner's own report is compared as well, but it cannot replace the measurement, and the reference worker sends no scan traffic before the portal measured the assigned address.

Proof: `src/lib/worker-service.ts` > `egressFor`, `heartbeatRun`; `src/lib/run-egress.ts` > `checkHeartbeatEgress`; `../../worker/worker.mjs` > `processRun`. Test: `tests/api/runs-worker-api.test.mjs` > "a worker without a usable source address is given no run: no address, an address outside every pool, a quarantined address or pool (D8)"; `tests/api/worker-egress.test.mjs`.

Status: works.

### S37. Can staff export what the scanner actually sent?
Yes, since S2, as a request log: one row per request with time, method, scheme, host, path (without its query string), status, bytes, duration, user agent and run id, and never a body, a cookie or an authorization header. The worker writes it through its logging helper and uploads it at the end of the run; the portal keeps the summary on the run (requests, hosts, answers by class, bytes, first and last request, the measured source address) for two years and the full log for staff and the abuse desk only, for 90 days after the run's last upload. On a ticket with a linked run, "Request log" shows the summary and exports the rows as CSV ("Rows as CSV", with the attempt and the measured source address) or as JSON; the ticket's own JSON export carries the summary. The customer never sees the rows. The Egress page counters are still not filled in.

Proof: `src/lib/request-log.ts` > `storeRequestLog`, `loadRequestLog`, `purgeRequestLogs`; `src/app/api/worker/runs/[id]/request-log/route.ts`; `src/app/admin/abuse/[id]/request-log/route.ts`; `../../worker/request-log.mjs`. Test: `tests/api/request-log.test.mjs` > "12 requests through the worker's logging helper give 12 JSONL rows with the exact user agent and no bodies or headers, and the portal keeps a summary" and "staff export the summary and the 12 rows as CSV from the abuse ticket; the customer cannot".

Status: partly. The real scanner is not connected (open point 1): the log is only complete when its adapter sends every request through the helper. A run the portal ends itself (an egress check, a lost lease, a stop past its ten minutes) has no uploaded log.

### S38. A customer verified a host on a shared platform and the platform complains. What can we do?
Place a hold on the host: it covers every run against that exact host and its www name, from any customer. Withdraw the verification on the Verifications page: the proof stays on record as revoked, open runs for the domain end at no charge, and the customer is told with the reason. A hold on the host also keeps every customer from queueing a new run against it (S28). A hold does not cover other names on the same platform, and the customer can verify the same host again after a withdrawal.

Proof: `src/lib/run-lifecycle.ts` > `placeHold`; `src/lib/verification.ts` > `revokeDomain`. Test: `tests/api/admin-contain.test.mjs` > "the holds page places a hold on a host for every customer, and releasing it leaves the waiting run alone".

Status: partly. No hold or block for a whole platform, and nothing stops a new verification of a withdrawn host.

### S39. A law-enforcement request arrives. What can we produce, and what can we never produce?
Staff can produce the ticket as JSON (notice, frozen record, timeline), the printable record, the abuse log, and the run file as JSON (customer, source addresses, stops, holds, audit trail). Per run and per ownership proof we hold the account address plus the IP address and browser used; audit rows of the customer's own actions carry both. There is no legal hold and no law-enforcement category: a "hold" only keeps runs from being queued or started, and no step in the app deletes accounts, runs, tickets or authorization records. We can never produce the readable final report: only the encrypted file is kept, and opening it needs the customer's passphrase. Finding titles, briefings and progress are stored readable on our side, and so is the request log of each run (S37): its summary for two years, the full log, without bodies, cookies or authorization headers, for 90 days, exported from a ticket. The runbook says: answer nothing technical until legal has reviewed.

Proof: `src/app/admin/runs/dossier.ts` > `loadRunDossier`; `prisma/schema.prisma` > `RunAuthorization`, `OwnershipProof`, `AuditLog`; `../../docs/ABUSE-RESPONSE.md`. Test: `tests/api/runs-admin.test.mjs` > "the dossier of a run answers who authorized it, on which proof, who ran it and from where, and exports as JSON".

Status: partly. No "preserve" mark, no law-enforcement category and no single export per customer.

### S40. Is there still a plain report file for a real domain in the public folder?
No. The public folder holds only `robots.txt`, and a unit test fails as soon as any file outside a short allow list (robots.txt, a favicon, icons, a web manifest, fonts) appears there. The earlier file names are ignored by git, were never committed and are not in the history. The stale copies in the old build output on the development machine (`.next/standalone/public`) are gone. The Docker build has no rule of its own: `.dockerignore` does not name such files and the Dockerfile copies the whole public folder, so the guard is the test.

Proof: `tests/unit/public-folder.test.mjs`; `../../.gitignore` (the line for `apps/web/public/agent101-report.*`); `.dockerignore`; `Dockerfile` (the runner stage copies `/app/public`). Test: `tests/unit/public-folder.test.mjs` > "public/ holds only files that are meant to be public".

Status: partly. Nothing in the image build itself refuses such a file; it relies on the test being run first.

## Open points

Everything that is still undefined or broken, most serious first. Each point names the questions it comes from and one recommendation.

> The simulated resolution of the launch-blocking points, with acceptance checks for a coding agent, is in [`SIMULATION-OPEN-DECISIONS.md`](SIMULATION-OPEN-DECISIONS.md).

### High

1. **The real scanner is not connected.** `worker/worker.mjs` runs a stand-in scan. Request rate limits, the user agent on real traffic, stopping within ten minutes, the INCONCLUSIVE result, clean results and the public rules "no denial-of-service, no volume testing" are therefore unproven (R25, M11, S35, S34). Recommendation: connect the real scan adapter and repeat the run, stop and cost tests against it before the first customer run.
2. **Resolved on 3 December 2026 (scenario S2): the source address of a scan is measured, not merely registered.** On every check-in the portal takes the address the scanner's request came from, behind our own proxy, keeps it with the run and compares it, and the address the scanner observes (asked from the portal, not configured), with the address assigned to the run. Another address ends the run at once as inconclusive ("egress address mismatch"): no charge, the hold released, no report, and a ticket for the abuse desk with its alert mail. No measurable address on two check-ins in a row ends it the same way ("egress address not measured"). A run is only handed out with an assigned address. The run page says "Measured source: 203.0.113.10 (matches the address assigned to this run)."; older runs say "not measured". "Find the run by IP" also searches the measured address (S23, S36, R29). What remains: the measurement is only as good as the route of the scanner's own calls. It relies on all worker traffic leaving through the egress tunnel and on the gateway sending the scanner's calls to the portal from the run's assigned address; `docs/EGRESS-PLAN.md` reserves a separate control address, and if the gateway sends control traffic from that one, every run ends with a mismatch. `TRUSTED_PROXY_HOPS` must match the proxies in front of the portal, or no address is measured. The gateway itself still reports nothing to the portal. Recommendation: settle the gateway's mapping for control traffic before the first production run.
3. **Resolved on 3 December 2026 (scenario S2): every run keeps a request log.** The worker writes one JSONL row per request of the scan (time, method, scheme, host, path without the query string, status, bytes, duration, user agent, run id; never bodies, cookies or authorization headers) through its logging helper and uploads it at the end of the run. The portal keeps the summary on the run for two years and the full log for staff and the abuse desk for 90 days; the retention job removes it then. Staff export the rows as CSV, and the summary, from the abuse ticket (S37, S39). What remains: the log is only as complete as the scan adapter's use of the helper, and the real scanner is not connected (open point 1); a run that the portal ends itself has no uploaded log; the summary is kept, not removed, after two years (no job deletes it yet). Recommendation: make the real adapter's use of the helper part of S1's acceptance.
4. **Resolved on 3 December 2026 (scenarios S3b and S3a): an account address can be changed and an account can be deleted, both staff-assisted and audited.** The address change (A16, K17): the customer asks signed in or staff log it, a link proves each mailbox, staff with the Ops role apply it, the account and its Stripe customer get the new address together, every session ends, the old sign-in link stops working, issued invoices stay as they are, and both addresses are told. The deletion (A20, K29, K30, S11): scheduled 7 days ahead and cancelled by signing in; staff export the data, record their checks and decide about unused credit by the rule (€50 or more of purchased credit goes back to the card unless an abuse case is open, otherwise it is forfeited and the ledger says why; the Admin role may override; a refund above €100 waits for a second admin); after the 7 days the accounts job deletes domains, runs, reports with their files and keys, zeroes the wallet and removes the personal data of the account row, which stays for what is kept: invoices, credit notes, payments, refunds and the ledger for 7 years (tax law), ownership proofs and run authorizations for 2 years (security records). What remains, as decided: a lost mailbox without a signed-in browser still strands the account; deletion without staff comes later; one sealed report cannot be deleted on its own. Still for the owner: the scenario lists "proofs" among what a deletion removes, but ownership proofs and run authorizations are the evidence behind every run that the abuse runbook answers with, and the code has always kept them ("never deleted with the user or the domain"); the deletion keeps them as security records for 2 years, and removes only the verification attempts of the deleted domains and uploaded authorization documents that no kept proof refers to. Recommendation: confirm that reading, or decide that proofs go too.
5. **Role mailbox and signed authorization proofs are not looked up again, and a withdrawn host can be verified again.** Only status, date and the host's address count, so such a proof outlives a loss of control for up to 90 days unless the old owner removes the domain; a host that staff withdrew can be verified again at once (D20, D24, S38). Recommendation: keep a block list that is checked at verification.
6. **Resolved on 3 December 2026 (scenario S4): mailbox codes are hardened against guessing and strangers.** Codes are eight digits. Wrong codes are capped at 10 per domain per 24 hours over all codes and accounts: the tenth pauses mailbox codes for 15 minutes, never for a week, and the third pause within 24 hours lasts 24 hours and opens an abuse ticket. A guesser now gets at most 12 wrong codes in about 24.5 hours, about 1 chance in 8.5 million per day, where it was 40 tries and 1 in 25,000. An owner of a domain has its own 5 codes per hour; strangers share 3 per hour and 10 per 24 hours, so they cannot use up the owner's allowance. Only an owner or staff can switch the method off; the automatic seven-day switch-off is gone. The first pause alerts the owners and the abuse desk, and every pause, lift and switch is audited (D23, D4, D5, S32). What remains, as decided: a stranger can use up the shared quota, which also holds up a real owner whose account is not verified yet, and can pause the method; DNS, a file and a meta tag keep working throughout.
7. **Hosts on somebody else's platform get no review.** A platform subdomain verifies like any site, although the provider policy tells us to stay away from shared infrastructure; government names under labels outside the built-in list (go.jp, gc.ca) pass (D13, D12, S38). Recommendation: decide the policy, flag hosts under a known platform suffix for staff review, and extend the government list.
8. **Abuse handling still has manual seams.** Actions taken from the run file do not reach the ticket, because the ticket reference there is free text; there is no law-enforcement category or preserve mark; money for a finished run under an invalid authorization goes back through a separate refund on the Payments page (S33, S39, S26). Recommendation: let the run file pick a real ticket, add a ticket nature and a preserve mark, and offer the refund from the ticket.

### Medium

9. **Sign-in gaps.** Staff of every role now need a second factor (TOTP with recovery codes, reset only by another member of staff with the Admin role, S6). Customers have none, as decided (an option after launch), and staff cannot sign a customer out or block sign-in (A15, A14, S11). Recommendation: an audited staff action that ends every session of an account, and the optional customer second factor after launch.
10. **Resolved on 3 December 2026 (scenario S3d): staff roles and a second approver for money.** Staff have three roles from three lists: Support reads the console and works abuse tickets, Ops also runs the service and moves money up to €100, Admin also has the settings, approves larger money actions and resets another staff member's second factor; every role uses the second factor. Above €100, either way, a refund, an adjustment or approving a clean-result credit waits for a different member of staff with the Admin role ("Waiting for a second approver."), only the approval moves the money, the audit row names both, and nobody approves their own request (S7, M27, M21, M14). What remains, as decided: the charge waiver on a stop for abuse stays part of the stop (Ops), because a stopped run delivers no report and the waiver only leaves the customer's own held money with them; a pending request is shown on the Payments page only, without a mail or an overview line; and a refund of one's own top-up up to €100 is not refused. Still to confirm: the Support and Ops cases of the acceptance test wait for a restart of the test stack (see "Not confirmed").
11. **Report key and delivery gaps.** No fresh sign-in is asked before a key replacement or a kit download; a working delivery link alone shows the tested site and allows a deliberate lock; a passphrase cannot be changed while keeping the key (K23, K19, K4). Recommendation: ask for a new sign-in link before those two actions, leave the site name off the delivery page until the code is entered, and allow re-locking the same key.
12. **Money gaps.** A dispute neither pauses runs nor alerts staff, and a later-settling payment that fails sends no notice (M24, M4). Invoices and VAT go through Stripe since 3 December 2026 (scenario S3f): Stripe Tax computes the VAT, Stripe issues an invoice for every card payment (a top-up or one test) and a credit note on it for every refund to the card, and the portal records both, with the SHA-256 of each PDF (M25, M21). What remains is the owner's, before the first paid invoice: switch on Stripe Tax (until then every checkout fails), set the invoice details and numbering in the Dashboard, and have the accountant confirm the VAT treatment (`deploy/README.md`, Stripe). Recommendation: do those three, then add a dispute alert and a hold on the account while a dispute is open.
13. **Run gaps.** The portal only signals that the budget is used up; a cancel after a silent scanner death charges the reported cost; nothing alerts staff when the queue stands still, and the overview's line about it counts a scanner that cannot take runs (M11, R19, R6). Recommendation: end a run at its cap from the portal side, waive the charge when a stop is carried out because the scanner is gone, and alert on a standing queue with the rule the customer's queue text uses.
14. **Mail gaps.** No opt-out; only the report mail shows its state to the customer; a temporary bounce loses the mail; a sign-in request dropped by a limit leaves no row for staff (L4, L5, L10, A7). Recommendation: decide which mails are essential, show failed mail on the notifications page, and record dropped sign-in requests.
15. **Staff console and hold gaps.** No requeue button and no neutral no-charge end for a stuck run; a hold has no time limit, and while a working run is being paused its customer cannot cancel it; run and domain targets in the audit log have no link (S14, S29, R21, S16). Recommendation: add the requeue button and a no-charge end with a reason, decide a time limit for holds, and link run and domain targets.
16. **No team accounts and no merge.** One account is one address; a shared inbox is the only way to share, without a per-person trail; on a phone the frame does not show which account is signed in, only the Account page does (A18, A17, A19, A13). Recommendation: build members per account, or publish the shared-inbox workaround with its limits.
17. **The fixed packages: what was accepted and what is still asked (3 December 2026).** The choices of phase 1 were accepted as built: a test that is stopped while it is being worked on pays the work done, as the authorization says, and one cancelled while it waits pays nothing (D17, M10, R2); Deep "from €2,490" is held and charged as exactly €2,490, anything larger is agreed by mail; leftover credit is not taken off a checkout (M16); and the internal budget is the price in euro cents divided by 12.5, with the scanner's cost multiplied by 12.5 as before. Still asked of the owner: whether the clean-result credit of a package should come back at once. Today every clean Pentest and Deep test waits for two members of staff before the customer has the credit, because its €940.00 or €2,440.00 is above the €250 review limit and the €100 limit for a second approver (M13, M14). The rule lives in one place (`src/lib/pricing.ts`, `computeSettlement` and `CLEAN_REVIEW_THRESHOLD_CENTS`), so either answer is a small change. The free retest (phase 2) ended on 9 December 2026, by decision of the owner, so its three choices are closed (R32). The expert review of a Deep test (phase 3, R33) adds choices of its own: the review covers the findings as our database holds them (title, severity, status and endpoint), because staff cannot open the sealed report; a partial Deep result is reviewed as well; the live findings stay on the customer's run page during the review; the test is charged when the run ends, not at the release; releasing needs a note of at least 10 characters and a tick, and never on one's own account; the review has no deadline and no reminder; and at the release the customer gets two mails, the code and the call link. Recommendation: decide the clean-credit question, and confirm the review choices.

### Low

18. **The Docker build has no rule of its own against report files in the public folder**: the guard is a unit test (S40). Recommendation: add the file pattern to `.dockerignore`, or run that test in the image build.
19. **"Sign in to reissue" on a dead delivery link opens plain sign-in**, so the owner lands on the dashboard instead of the run (K13). Recommendation: let that button remember the delivery link as the page to return to, so the signed-in owner comes back to "Request a new code".

### Where code and contract disagree

- D2 says the value to publish is stable. A staff withdrawal replaces it, and so does removing the domain from the account (D7, D18, D21).
- D4 says a failing lookup leaves the run queued. The code sets the run aside after 30 minutes of failed lookups, after which the seven-day limit applies (R14).
- D5 asks to refuse bare public suffixes. The code refuses the suffixes of a built-in list plus a country-code rule, not the full Public Suffix List (D13). Private addresses are now refused after DNS resolution for every method (D12).
- D11 says a hold pauses expiry. The code keeps the held amount from expiring while its run is open, and credit that comes back from the hold at or near the end of its 42 days stays valid for seven days after the run ends; the clock of the rest of a lot does not stop (M19).
- D18 says a stopped run is never requeued except by releasing a hold. A run that was stopped for showing no progress goes back in the queue for another attempt; that is intended and tested (R7).
- D22 says no raw secret at rest. A mail that has not left yet, or that failed, keeps its code until it is sent, the code expires or 7 days pass (L14, K28).
- D26 is exceeded, not broken: the code adds a confirmation page before a link is used (A6) and a cap of 10 sign-in mails per address per 24 hours (A9).

### Copy that no longer matches the behaviour

Customer-facing first. The quoted text can be searched for in the named file.

All sentences of the earlier list are corrected in the code (the last one, on the login page, on 2 December 2026). The rules "no denial-of-service, no volume testing" on the abuse page are covered by open point 1.

Since the fixed packages (3 December 2026) some customer copy still speaks of a budget the customer no longer chooses, in files that were being rewritten in the same working tree: the dashboard step "Pick a depth and a budget cap." (`src/app/(portal)/dashboard/page.tsx`); on the run page "of the budget you get a short update" and "Short updates each time the budget passes a threshold." (`src/app/(portal)/assessments/[id]/page.tsx`); in the list of assessments the column "Budget", "Unused budget goes back to your balance." and "Add balance, verify a domain and set a report passphrase to start." (`src/app/(portal)/assessments/page.tsx`); "each time the budget passes a threshold" (`src/app/(portal)/notifications/page.tsx`); the start mail "You get a progress update at 50% of the budget." (`src/lib/worker-service.ts`); "the held budget is back on your balance" (`src/app/(portal)/domains/panel.tsx`, `src/lib/verification.ts`); and the pricing section of the home page (`src/app/page.tsx`), which still sells a budget from $50 to $10,000.

### Not confirmed

- **Test results.** No suite was run for this document. Every quoted test name was checked against the test titles in its file. The full runs of 2 December 2026 (unit, API and browser, on the local test stack) are reported outside this document. For the staff second factor (3 December 2026) the three layers were run in full on the local test stack after the change: unit 341 of 341, API 455 passed and 1 skipped, browser 96 of 96. For the role-mailbox hardening (S4, later on 3 December 2026) `tests/api/role-mailbox-hardening.test.mjs` failed 8 of 9 before the change and passed 9 of 9 after it. The full runs after the change: unit 341 of 342, API 464 passed, 1 failed and 1 skipped of 466, browser 96 of 96. The two failures are outside S4: `tests/unit/public-folder.test.mjs` refuses 300 images under `public/scroll/journey/` that were being added to the home page in the same working tree, and `tests/api/admin-abuse.test.mjs` > "a source IP plus a UTC time finds the run that used it, and only that run" also found two runs that the staff journey had left on the same documentation address the day before, inside the test's four-hour window at that time of day. For the staff roles and the second approver (S3d, later on 3 December 2026) `tests/api/staff-roles.test.mjs` failed 9 of 9 before the change. After it, 2 of 9 pass against the running test stack: "nobody approves their own request: the admin who asked is refused, a different admin approves, and both names are in the audit row" and "every staff action checks its lowest role right after requireAdmin(), and the matrix is the decided one". The other 7 sign in `ops@e2e.test` and `support@e2e.test`, and the running stack does not know them yet: its environment was set when it started, before OPS_EMAILS and SUPPORT_EMAILS were added to `tests/support/env.mjs`, so they still count as customers (404). Those 7 have not passed yet; they need a restart of the whole test stack. `tests/unit/staff-roles.test.mjs` passes 4 of 4. Full runs after the change: unit 345 of 346 (the failure is again `public/scroll/journey/`), API 466 passed, 9 failed and 1 skipped of 476, browser 96 of 96. Of the 9 API failures, 7 are the cases above; the other two were `tests/api/money-mail.test.mjs` and `tests/api/money-settlement.test.mjs`, which still expected one admin to approve a clean-result credit above $100. After they were brought in line with S3d (the second admin approves), both files passed: 18 passed and 1 skipped. For VAT, invoices and credit notes through Stripe (S3f, later on 3 December 2026) the new `tests/api/invoice.test.mjs` passed 12 of 12 against the test stack, after one restart of the stack for the new fake Stripe server (which now reloads its own behaviour when its file changes), and `tests/unit/money-invoice-core.test.mjs` passes 9 of 9. Three existing expectations changed with S3f and were brought in line: in `tests/api/money-topup.test.mjs` the session names the account's Stripe Customer instead of `customer_email`, and a paid session also reports `invoice.finalized` and `invoice.paid`; in `tests/api/money-admin.test.mjs` the card refund of a top-up is the refund of a credit note, which carries no refund reason of its own; in `tests/unit/money-stripe-core.test.mjs` the Checkout parameters carry the customer. Full runs after the change: unit 354 of 355 (the failure is again `public/`), API 484 passed, 3 failed and 1 skipped of 488, browser 81 passed, 2 failed and 13 not run of 96. None of these failures is in S3f. The run page now says "Progress updates appear below as the test goes on." where `tests/api/runs-pages.test.mjs` > "the run page has one true sentence for every state of a run, and offers only what is possible in it" and step 7 of `tests/e2e/customer-journey.spec.mjs` expect "Briefings appear below as the budget thresholds are reached."; the home page that `tests/api/site-copy.test.mjs` > "the homepage sells the three tiers the portal sells, with the same minimums" and "the honest version of the sealing promise is there" and `tests/e2e/smoke.spec.mjs` > "the homepage renders and the agent cards respond to a click" check is being rewritten in the same working tree. Both browser failures came back the same on a second run. The 13 browser tests that did not run are the later steps of that serial journey; a copy of the journey outside the repository with only the step 7 sentence matched to the new run page passed 20 of 20. For the change of a sign-in address (S3b, later on 3 December 2026) the new `tests/api/account-lifecycle.test.mjs` failed 3 of 3 before the change and passed 3 of 3 after it, against the running test stack (the fake Stripe server loaded its customer update by itself, without a restart); `tests/unit/account-lifecycle.test.mjs` passes 3 of 3. The role matrix in `tests/api/staff-roles.test.mjs` gained the three new Ops actions. Suites of the parts it touched, after the change: `staff-roles` 9 of 9, `admin-access` 33 of 33, `admin-console` 16 of 16, `invoice` 12 of 12, `mail-signin` 15 of 15, `money-topup` 18 of 18; unit 357 of 358 (the failure is again `public/`). The full API and browser suites were not run for S3b. For the deletion of an account (S3a, later on 3 December 2026) the three S3a tests of `tests/api/account-lifecycle.test.mjs` failed 3 of 3 before the change and passed 3 of 3 after it; the whole file passes 6 of 6, and `tests/unit/account-lifecycle.test.mjs` 6 of 6. The role matrix in `tests/api/staff-roles.test.mjs` and `tests/unit/staff-roles.test.mjs` gained the six new keys (five for Ops, the override for Admin). Suites of the parts it touched, after the change: `admin-access` 34 of 34 (the export route is a new admin route), `admin-console` 16 of 16, `invoice` 12 of 12, `money-admin` 17 of 17, `money-topup` 18 of 18, `runs-gates` 10 of 10, `sealed-retention` 6 of 6, `staff-roles` 9 of 9; unit 360 of 361 (the failure is again `public/`). The full API and browser suites were not run for S3a. For the fixed packages in euros (phase 1, in the evening of 3 December 2026) the new `tests/api/packages.test.mjs` passed 12 of 12 against the running test stack, without a restart (the fake Stripe server loaded its euro behaviour by itself, and touching `next.config.ts` loaded the new Prisma client). Suites of the parts it touched, after the change: `money-topup` 18 of 18, `money-webhook` 19 of 19, `money-wallet-page` 9 of 9, `money-settlement` 9 of 9, `money-mail` 9 passed and 1 skipped of 10, `money-admin` 17 of 17, `money-credits-job` 7 of 7, `staff-roles` 9 of 9, `invoice` 12 of 12 (on a second run; the first expected a sentence of the old wallet page and had one `fetch failed`), `account-lifecycle` 6 of 6, `admin-console` 16 of 16, `admin-contain` 13 of 13, `runs-gates` 10 of 10, `runs-admin` 5 of 5, `runs-lifecycle` 6 of 6, `runs-money` 7 of 7, `runs-ownership` 6 of 6, `runs-queue` 3 of 3, `runs-recovery` 6 of 6, `runs-reports` 7 of 7, `runs-stop` 10 of 10, `runs-worker-api` 8 of 8, `worker-egress` 5 of 5, `request-log` 3 of 3, `sealed-pages` 4 of 4, `sealed-withdraw` 8 of 8 and `verify-runs` 13 of 13. `runs-pages` passed 2 of 3: the third test still expects the old RUNNING sentence, and a copy with only that sentence matched passed 3 of 3. `site-copy` passed 4 of 7: the tests about the packages and about "at most €15" wait for the home page to read `src/lib/packages.ts`, and the one about the sealing promise is the known failure. Unit 368 of 369 (the failure is again `public/`). Browser, per touched file: `runs-customer` 6 of 6, `live-updates` 2 of 2, `money-settlement` 3 of 3, `money-wallet` 9 of 9, `runs-staff` 2 of 2, `queue` 2 of 2, `magic-link` 1 of 1 and `admin-journey` 13 of 13; `customer-journey` passed steps 1 to 6 and stopped at the known step 7 sentence, and a copy with only that sentence matched passed 20 of 20. The full API and browser suites were not run for phase 1. For the free retest (phase 2, later the same evening) the new `tests/api/retest.test.mjs` passed 9 of 9, twice, against the running test stack without a restart. Suites of the parts it touched, after the change: `packages` 12 of 12 (on a second run; the first had one `fetch failed` while the dev server recompiled), `runs-lifecycle` 6 of 6, `runs-money` 7 of 7, `runs-stop` 10 of 10, `runs-gates` 10 of 10, `runs-worker-api` 8 of 8, `runs-queue` 3 of 3, `runs-recovery` 6 of 6, `runs-reports` 7 of 7, `runs-ownership` 6 of 6, `runs-admin` 5 of 5, `money-settlement` 9 of 9, `money-wallet-page` 9 of 9, `verify-runs` 13 of 13, `admin-contain` 13 of 13 and `worker-egress` 5 of 5; `runs-pages` 2 of 3 with the known RUNNING sentence, and the copy with only that sentence matched 3 of 3. Unit 371 of 372 (the failure is again `public/`). Browser: `runs-customer` 6 of 6, `live-updates` 2 of 2, `money-settlement` 3 of 3, and the customer journey copy with only the step 7 sentence matched 20 of 20. The full API and browser suites were not run for phase 2. For the expert review of a Deep test (phase 3, 3 December 2026) the new `tests/api/deep-review.test.mjs` passed 6 of 6 against the running test stack after the migration `20261204150000_deep_review` (no restart: the regenerated Prisma client was picked up by touching `next.config.ts`), and 7 of 7 after the case of a report withdrawn while its review waits was added. Suites of the parts it touched, one at a time: `staff-roles` 9 of 9, `admin-access` 35 of 35 (the release is a new admin action), `admin-console` 16 of 16, `runs-admin` 5 of 5, `retest` 9 of 9, `packages` 12 of 12, `runs-lifecycle` 6 of 6, `runs-reports` 7 of 7, `runs-money` 7 of 7, `runs-stop` 10 of 10, `runs-worker-api` 8 of 8, `runs-recovery` 6 of 6, `sealed-pages` 4 of 4, `sealed-reissue` 5 of 5, `sealed-delivery` 15 of 15, `sealed-withdraw` 8 of 8, `admin-contain` 13 of 13, `money-settlement` 9 of 9, `mail-queue` 14 of 14 and `mail-outbox` 11 of 11; `runs-pages` 2 of 3 with the known RUNNING sentence. Unit 373 of 374 (the failure is again `public/`). Browser: `runs-customer` 6 of 6, `live-updates` 2 of 2, `runs-staff` 2 of 2, `admin-journey` 13 of 13 (its overview check knows the new line for waiting reviews), and the customer journey copy with only the step 7 sentence matched 20 of 20. The full API and browser suites were not run for phase 3. For the end of the free retest and the expert wording (9 December 2026) no API or browser test was run: `tests/api/retest.test.mjs` was rewritten for the end of the offer and `tests/api/deep-review.test.mjs` brought in line, and both still have to run on the test stack. The new `tests/unit/runs-no-retest.test.mjs` passes 5 of 5. The full unit run: 398 passed, 65 failed and 1 skipped of 464. The failures are outside this change: 64 tests that need the database, which was not reachable on this machine, and `tests/unit/public-folder.test.mjs`, which refuses three models under `public/models/`.
- **Production settings.** The production settings file was not read, so it is unknown whether the scheduler is on, whether the mail webhook secret, the delivery secret and the staff lists are set, and which intervals apply. The Email page now shows whether the mail timer is on and whether the webhook secret is set (L18, L19), but it was not looked at on the server. With the defaults the jobs run every 30 seconds (mail), every minute (runs), every five minutes (abuse), every hour (credits, verification) and every six hours (retention), each for the first time one interval after a restart.
- **Live Stripe and the live mail provider.** All money tests use a stand-in Stripe and all mail tests a stand-in provider. How the provider labels a full mailbox, and how long a Stripe checkout stays payable, are outside this code. For VAT and invoices (S3f) the stand-in follows the Stripe API of SDK 23.1.0 (API version 2026-10-28.endive) as far as it is documented: a Dutch buyer pays 21%, an EU business with a VAT number gets the reverse charge, invoices and credit notes get numbers and PDFs. What a real account does is not confirmed: the rates and rules Stripe Tax applies with the owner's registrations, the text on a reverse-charge invoice, the timing of the invoice events, whether a PDF Stripe serves later is byte for byte the one it served first (if not, its hash would differ although the invoice did not change), and whether Stripe puts a reason or our reference on the card refund a credit note makes (the portal adds the reference itself).
- **Runs, cost, cancel, stop and parking.** What a real scan reports when the target goes down; whether clean results occur with the real scanner; how fast a real scan stops; a partial report at the time limit. No test covers a progress report under a stop order, or a customer cancel while a pause or an abuse stop is pending. The DNS re-check tests skip themselves when the test stack's stand-in DNS is not wired; a meta tag proof at run start has no test; the seven-day limit after failed lookups was read, not tested. The run status REFUNDED is still listed but never set.
- **Smaller points.** What removing an account row directly in the database would do; a mail scanner that presses buttons; the reminder to the abuse desk before a deadline (read, not tested); whether the build on port 3123 runs from the cleaned build folder (no request was sent).

### Questions without any test

A17, A18, K18, K23, L4, S10, S17 (no single test for all audit rows), S18, S21, S37.

Partly untested (the Proof line says which part): A1, A9, A11, A13, D6, D24, M28, R19, K17, K30, L5, L19, S3, S13, S32.
