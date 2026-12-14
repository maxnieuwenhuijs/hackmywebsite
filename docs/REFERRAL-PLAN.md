# Referral program (plan, 2026-12-14)

Status: **built (2026-12-14).** The owner asked for a way to add a referrer by
**name and e-mail** in the admin and to generate a **referral link** per referrer. The fee question
is answered in the same breath: 20% of the net received revenue is affordable on normal runs (72% of
the price stays after the fee and the internal cap). On a clean result the fee is 20% of the clean
fee that is kept, not of the full price; to fund that, the clean fees are raised (decision A, see
section 2 and `docs/CLEAN-FEE-PER-PACKAGE.md`).

## 1. What the owner wants

- In the admin: a **Referrals** page where a referrer is created with a **name** and an **e-mail**;
  the page generates one or more **links** for that referrer (and can deactivate them).
- A visitor who comes through a link is attributed to that referrer; orders from that account
  produce a fee line for the referrer.
- An overview per referrer of clicks, sign-ups, paid runs, net revenue and the fee due, with a
  payout status and an export; the referrer gets an e-mail with their link(s) and, later, their
  payout overview.

## 2. Fee rule (decided 2026-12-14)

```
fee per run = floor(20% x fee base (excl. VAT)) in whole euro cents
fee base    = clean run: keepCents (the clean fee kept, also while a credit is under review
                          or is declined)
              otherwise: netChargeCents (what the customer actually pays)
```

- **Normal run** (COMPLETE/PARTIAL/CANCELLED, charged): 20% of the amount actually charged.
  Examples: Quick scan EUR 249 -> fee EUR 49.80, margin EUR 179.28 after the internal cap;
  Deep EUR 2,490 -> fee EUR 498, margin EUR 1,792.80.
- **Clean run**: 20% of the clean fee that is kept, not of the price. The clean fee is the base even
  when the clean-result credit is above EUR 300 and waits for review (the full price stands for a
  while) or is declined; the fee row is written at settlement and staff can void it before payout.
  Examples: Quick EUR 50 -> EUR 10, Pentest EUR 125 -> EUR 25, Deep EUR 275 -> EUR 55; Elite
  EUR 20 / EUR 34 / EUR 78.
- **Decision A (owner, 2026-12-14): raise the clean fees to fund the 20% referral fee.** A fee has
  to cover the run's internal cap, the referral fee and at least EUR 20 of margin after it:

  | Package | cap Flash | clean fee Flash | cap Elite | clean fee Elite |
  |---|---:|---:|---:|---:|
  | Quick scan (`RECON`) | EUR 19.92 | EUR 50 (unchanged) | EUR 28.88 | EUR 100 (unchanged) |
  | Pentest (`PENTEST`) | EUR 79.20 | EUR 125 (was EUR 100) | EUR 114.88 | EUR 170 (was EUR 150) |
  | Deep (`DEEP`) | EUR 199.20 | EUR 275 (was EUR 200) | EUR 288.88 | EUR 390 (was EUR 300) |

  With 20% of the clean fee going to the referrer, the margin over the cap is EUR 20.08 to EUR 20.80
  on Flash and EUR 21.12 to EUR 51.12 on Elite. The derivation and the margin table are in
  `docs/CLEAN-FEE-PER-PACKAGE.md`; `cleanFeeCents` in `apps/web/src/lib/pricing.ts` and the unit
  test `apps/web/tests/unit/money-pricing.test.mjs` hold the invariant. The clean fees were raised
  on 14 December 2026 for all clean results, with or without a referrer.
- No fee on FAILED, INCONCLUSIVE or waived charges (0 charged), nor on a free retest; no fee on
  top-ups or any other payment that is not a charge for a test; no fee on credit that is only
  refunded to the customer's balance and not earned.
- The fee is computed at settlement (`wallet.settleRun`, pure helper `referralFeeForRun` in
  `src/lib/referrals.ts`) as one fee row per run, with a status (`PENDING`, `PAID` or `VOID`) so a
  later refund, chargeback or correction by staff can void it. A refund or chargeback does not void
  it automatically in v1: staff void the fee by hand.
- Attribution (decided): **new customers only**; existing accounts and self-referral (same e-mail)
  do not count; one referrer per account; first valid touch wins and is stored on the account at
  creation; all paid runs within **12 months** of the first paid order (the first paid test counts
  and starts the window). A referrer may also be a customer; their own purchases are not attributed.
- Payouts (decided): monthly, minimum EUR 50 of due fees, paid manually by bank transfer (no Stripe
  Connect in v1); amounts below the minimum stay due and are paid with a later month; the referrer
  invoices us with VAT if registered, otherwise a receipt; keep the payout ledger and export.

## 3. Flow

1. Admin -> `/admin/referrals` -> **Add referrer**: name, e-mail (optionally a fee % and a note).
   The system creates a referrer code (e.g. `hmw-ref-<name>-<4 chars>`) and a link
   `https://hackmywebsite.ai/r/<code>`; more links per referrer (campaign labels) are possible.
2. The referrer receives an e-mail with the link(s) (and can be resent); admin can copy or revoke
   a link.
3. `GET /r/<code>`: records a click (keyed hash of the IP, user agent capped at 300 characters, time,
   link), sets a first-party cookie (`hmw_ref`, 90 days, HttpOnly, SameSite=Lax, Secure in
   production, Path=/) and redirects to `/` or `/start`. The cookie is set only for an active link
   and is not gated on the statistics consent; the cookie statement lists it as a functional cookie.
   The account stores the referrer when it is created (first valid touch wins; a later click does
   not overwrite it).
4. Each settled run of an attributed account within the 12-month window produces a fee line; no fee
   on top-ups, failed/inconclusive/waived/free runs or a zero charge.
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
- **Copy and legal** (done 2026-12-14): cookie statement article on `hmw_ref` (functional cookie,
  `cookies.en.ts` / `cookies.nl.ts`; the other languages read one of those two), privacy paragraph
  on the referral programme (referrer's name and e-mail, clicks, fees and payout records) in
  `privacy.en.ts` / `privacy.nl.ts`, referral terms at `/legal/referral-terms`
  (`src/lib/legal/referral-terms.en.ts` / `.nl.ts`, linked from the footer), and the partner e-mail
  template.
- **Public information page** (done 2026-12-14): `/referral` (`src/app/referral/page.tsx`,
  messages namespace `referral`, translated in all 31 languages) is the page a prospective referrer
  reads. It says: refer a website owner and earn 20%; how it works in five steps (personal link,
  `hmw_ref` cookie for 90 days, new customer signs up, fee on every paid test within 12 months of
  the first, monthly payout from €50 by bank transfer); what you earn with examples for each
  package (20% of the price, or 20% of the clean fee kept: €10/€25/€55 on Flash, €20/€34/€78 on
  Elite); the rules (new customers only, first valid link at account creation, one referrer per
  account, self-referral and existing accounts excluded, no fee on failed/inconclusive/waived/free
  tests or top-ups, VAT outside the base, fees can be corrected or voided before payout); payouts;
  and how to join by mailing info@hackmywebsite.ai (there is no form). It has an FAQ and links to
  `/legal/referral-terms`; the footer links it and the header deliberately has no referral entry. The example amounts come from
  `packages.ts`, `pricing.ts` and `referrals.ts` (`FEE_PCT`, `PAYOUT_MIN_CENTS`,
  `REFERRAL_COOKIE_DAYS`, `REFERRAL_WINDOW_MONTHS`), not from the texts. The legal text renderer
  cannot carry a hyperlink, so `/legal/referral-terms` does not link back to `/referral`.
- **Tests**: `tests/unit/referrals.test.mjs` (attribution: first touch, self-referral, existing
  customer; fee math: normal, clean, Deep clean, partial, cancelled, refunded; fee reversed on
  refund); admin page and route tests following the existing patterns.

## 5. Acceptance

- [x] Admin adds a referrer with a name and e-mail and gets a link; a second link can be created
      and a link can be revoked.
- [x] `/r/<code>` sets the cookie and redirects; the admin shows the click.
- [x] Signing in through a link attributes the account (first touch); an existing customer or the
      referrer's own e-mail is not attributed.
- [x] A paid run of an attributed account creates the fee line (20% of net; clean rule; Deep clean
      decision applied); a refund/chargeback is corrected by staff (no automatic void in v1); a
      failed/inconclusive run creates none.
- [x] Admin shows clicks, sign-ups, paid runs, net revenue and fee due per referrer; a payout can
      be marked paid; CSV export works; the referrer can be mailed the link and the overview.
- [x] Cookie statement, privacy note and referral terms are updated.
- [x] Unit tests pass (`tests/unit/referrals.test.mjs`); a route test for `/r/<code>` and an admin
      page test are still open.

## 6. Decisions taken (2026-12-14)

1. 20% of net on every paid run within **12 months** of the first paid order (not only the first
   order).
2. Clean fee: **decision A**, raise the fees (Flash EUR 50 / EUR 125 / EUR 275, Elite EUR 100 /
   EUR 170 / EUR 390) so that the 20% referral fee on a clean result leaves at least EUR 20 of margin
   over the cap. See section 2 and `docs/CLEAN-FEE-PER-PACKAGE.md`.
3. Payout minimum and frequency: **EUR 50, monthly, manual bank transfer**.
4. A referrer may also be a customer; the fees on their own purchases are excluded.
5. Links belong to one referrer; v1 has a fixed fee of 20% and no per-campaign percentages.

Still open: a route test for `/r/<code>`, the admin page test, the lawyer's review of the referral
terms and the `hmw_ref` classification, and the automatic fee void/reversal follow-ups.
