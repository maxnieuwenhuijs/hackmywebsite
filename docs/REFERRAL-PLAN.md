# Referral program (plan, 2026-12-14)

Status: **planned, not built.** The owner asked for a way to add a referrer by **name and e-mail**
in the admin and to generate a **referral link** per referrer. The fee question is answered in the
same breath: 20% of the net received revenue is affordable on normal runs (72% of the price stays
after the fee and the internal cap), but not on a clean result if the fee is 20% of the full price
(the clean fee of the package is what we keep there, and it only covers the internal cap).

## 1. What the owner wants

- In the admin: a **Referrals** page where a referrer is created with a **name** and an **e-mail**;
  the page generates one or more **links** for that referrer (and can deactivate them).
- A visitor who comes through a link is attributed to that referrer; orders from that account
  produce a fee line for the referrer.
- An overview per referrer of clicks, sign-ups, paid runs, net revenue and the fee due, with a
  payout status and an export; the referrer gets an e-mail with their link(s) and, later, their
  payout overview.

## 2. Fee rule (proposal, to confirm)

```
fee per run = 20% x net received revenue (excl. VAT)
net received = chargedCents after clean-result credit, refunds and chargebacks
```

- **Normal run** (COMPLETE/PARTIAL/CANCELLED, charged): 20% of the amount actually charged.
  Examples: Quick scan EUR 249 -> fee EUR 49.80, margin EUR 179.28 after the internal cap;
  Deep EUR 2,490 -> fee EUR 498, margin EUR 1,792.80.
- **Clean run**: 20% of the clean fee that is kept, not of the price (Quick EUR 50 -> EUR 10,
  Pentest EUR 100 -> EUR 20). **Deep clean does not fit**: the clean fee is EUR 200 against a cap
  of EUR 199.20. Either raise the Deep clean fee (about EUR 275 for 20% and a EUR 20 margin;
  Elite Deep about EUR 390) or pay a fixed small amount on a clean Deep (e.g. EUR 10). Decision
  for the owner; default proposal: raise the Deep clean fee when referrals go live, or exclude
  clean Deep from the fee.
- No fee on FAILED, INCONCLUSIVE or waived charges (0 charged); no fee on credit that is only
  refunded to the customer's balance and not earned.
- The fee is computed at settlement (where `settleRun` in `src/lib/wallet.ts` already knows the
  charge, the clean credit and the tier), stored as its own ledger row so a later refund or
  chargeback can reverse it.
- Attribution default: **new customers only**; existing accounts and self-referral (same e-mail)
  do not count; one referrer per account; all paid runs within **12 months** of the first paid
  order (open decision: first order only, or lifetime).
- Payouts: monthly, minimum payout amount (e.g. EUR 50), manual payment first (no Stripe Connect
  in v1); referrer invoices us with VAT if registered, otherwise a receipt; keep the payout
  ledger and export.

## 3. Flow

1. Admin -> `/admin/referrals` -> **Add referrer**: name, e-mail (optionally a fee % and a note).
   The system creates a referrer code (e.g. `hmw-ref-<name>-<4 chars>`) and a link
   `https://hackmywebsite.ai/r/<code>`; more links per referrer (campaign labels) are possible.
2. The referrer receives an e-mail with the link(s) (and can be resent); admin can copy or revoke
   a link.
3. `GET /r/<code>`: records a click (hashed IP, user agent, time, code), sets a first-party
   cookie (`hmw_ref`, 90 days, HttpOnly, SameSite=Lax, only after consent where required) and
   redirects to `/` or `/start`. The session/account stores the referrer when the visitor signs in
   (first valid touch wins; a later click does not overwrite it).
4. A paid order/top-up from an attributed account is attributed to the referrer; each settled run
   of that account produces a fee line.
5. Admin sees per referrer: clicks, sign-ups, paid runs, net revenue, fee due, paid out; marks a
   payout as paid; exports CSV for the bookkeeping. The referrer receives the overview by e-mail.

## 4. Where it lives (sketch)

- **Prisma**: `Referrer` (id, name, email, feePct, status, createdAt), `ReferralLink` (id,
  referrerId, code, label, active, createdAt), `ReferralClick` (id, linkId, ipHash, userAgent,
  at), attribution on `User` (`referrerId`, `referralLinkId`, `referredAt`) and on the order/payment
  that carries it, `ReferralFee` (id, referrerId, runId, paymentId, baseCents, feeCents, status,
  payoutId, createdAt), `ReferralPayout` (id, referrerId, amountCents, method, reference, paidAt).
- **Portal**: `apps/web/src/app/admin/referrals/` (page, forms, actions, CSV export),
  `apps/web/src/app/r/[code]/route.ts` (cookie + redirect), attribution in the sign-in and order
  path, fee line in `wallet.settleRun` (pure helper in `src/lib/referrals.ts` with unit tests),
  admin e-mail to the referrer, payout overview mail.
- **Copy and legal**: cookie statement entry for `hmw_ref` (all locales, English fallback),
  privacy note on referrer data and payouts, referral terms page (fee base, clean rule, exclusion,
  payout), and the partner e-mail template.
- **Tests**: `tests/unit/referrals.test.mjs` (attribution: first touch, self-referral, existing
  customer; fee math: normal, clean, Deep clean, partial, cancelled, refunded; fee reversed on
  refund); admin page and route tests following the existing patterns.

## 5. Acceptance

- [ ] Admin adds a referrer with a name and e-mail and gets a link; a second link can be created
      and a link can be revoked.
- [ ] `/r/<code>` sets the cookie and redirects; the admin shows the click.
- [ ] Signing in through a link attributes the account (first touch); an existing customer or the
      referrer's own e-mail is not attributed.
- [ ] A paid run of an attributed account creates the fee line (20% of net; clean rule; Deep clean
      decision applied); a refund/chargeback reverses it; a failed/inconclusive run creates none.
- [ ] Admin shows clicks, sign-ups, paid runs, net revenue and fee due per referrer; a payout can
      be marked paid; CSV export works; the referrer can be mailed the link and the overview.
- [ ] Cookie statement, privacy note and referral terms are updated; unit and route tests pass.

## 6. Open decisions for the owner

1. 20% of net on every paid run within 12 months, or only the first paid order?
2. Deep clean: raise the clean fee to ~EUR 275 (Elite ~EUR 390) or pay a fixed EUR 10 on a clean
   Deep?
3. Payout minimum and frequency (proposal: EUR 50, monthly, manual bank transfer)?
4. Can a referrer also be a customer (fee on their own purchases excluded)?
5. Do links belong to one referrer only, or also to campaigns/partners with their own fee %?

Estimated build: about 1.5 to 2 days for the portal, admin, fee ledger, mails, tests and copy.
