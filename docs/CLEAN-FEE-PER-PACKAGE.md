# Clean fee per package (2026-12-10, raised 2026-12-14)

Status: **decided and implemented**. This replaces the flat €50 (Flash) / €100 (Elite) clean fee of
3 December 2026: the fee is per package **and** per model. On 14 December 2026 the owner raised the
fees (decision A) to fund the referral fee of 20% of the clean fee that is kept; see
`docs/REFERRAL-PLAN.md`.

## 1. What the fee is

When a run ends COMPLETE and clean (`isCleanResult` in `apps/web/src/lib/pricing.ts`), we keep the
clean fee of that run and credit the rest of the price back:

```text
keep   = min(charge, cleanFeeCents(run.tier, run.premium))
refund = charge − keep                     (credit to the balance, 42 days; above €300 waits for review)
```

| Package | Price Flash | Keep Flash | Refund Flash | Price Elite | Keep Elite | Refund Elite |
|---|---:|---:|---:|---:|---:|---:|
| Quick scan (`RECON`) | €249 | €50 | €199 | €361 | €100 | €261 |
| Pentest (`PENTEST`) | €990 | €125 | €865 | €1,436 | €170 | €1,266 |
| Deep (`DEEP`) | €2,490 | €275 | €2,215 | €3,611 | €390 | €3,221 |

The Elite price is the base price x 1.45: an Elite run keeps the lanes on Flash and puts the final
gate on Ultra with gate multiplier 4 (swarm.mjs), so the uplift is (1 - 0.15) + 0.15 x 4 = 1.45,
rounded to whole euros. packages.ts is the source of the prices and the unit test
premium.test.mjs holds that derivation against swarm.mjs.

## 2. How the number is calculated

A run's internal budget is its price divided by the markup: `cap = price / 12.5`. That is the most a
run can cost us (`internalCapCents`). A run that ends clean may have spent its whole cap before the
final gate, so the fee must cover the cap. Since the referral programme pays the referrer 20% of the
clean fee we keep, the fee must also cover that and leave a margin:

```text
fee            = max(floor, (cap + €20) / 0.80 rounded up to the next €5)
floor          = €50 (Flash) or €100 (Elite)
after referral = 0.80 x fee                 (20% of the fee goes to the referrer)
margin         = after referral − cap
```

| Package | cap Flash | fee Flash | margin Flash | cap Elite | fee Elite | margin Elite |
|---|---:|---:|---:|---:|---:|---:|
| Quick scan | €19.92 | **€50** (floor) | €20.08 | €28.88 | **€100** (floor) | €51.12 |
| Pentest | €79.20 | **€125** | €20.80 | €114.88 | **€170** | €21.12 |
| Deep | €199.20 | **€275** | €20.80 | €288.88 | **€390** | €23.12 |

The formula gives (cap + €20) / 0.80 = €49.90 (Flash Quick scan), €124.00 (Flash Pentest),
€274.00 (Flash Deep), €61.10 (Elite Quick scan), €168.60 (Elite Pentest) and €386.10 (Elite Deep);
rounded up to the next €5 and held at the floor, that is the table. Before the referral fee
(2026-12-10) the rule was the cap rounded up to the next €50, which gave €50 / €100 / €200 and
€100 / €150 / €300.

Two properties the unit test `apps/web/tests/unit/money-pricing.test.mjs` holds:

1. **The fee covers the run's own cap** for every package and model, and after the 20% referral fee
   at least €20 of margin stays:
   `cleanFeeCents(tier, premium) >= internalCapCents(priceForTier(tier, premium))` and
   `cleanFeeCents(tier, premium) * 0.80 - internalCapCents(priceForTier(tier, premium)) >= 20_00`.
   A clean run that spends its whole internal budget still pays for itself, with the referral fee
   paid.
2. A tier from before the packages, or one we do not know, keeps the Quick-scan fee.

The Elite floor of €100 is not derived from the cap, which would put the Elite Quick scan at about
€65: the benchmark of 9 December 2026 measured Ultra at about 4.7x Flash per confirmed finding
(€30.17 vs €6.19 on the same scope, `docs/ORCA-BENCHMARK-2026-12-09.md`), so the Elite fee floor is
higher.

## 3. Where it lives

- `apps/web/src/lib/pricing.ts`: `CLEAN_FEE_CENTS`, `ELITE_CLEAN_FEE_CENTS` (records by tier) and
  `cleanFeeCents(tier, premium)`. `computeSettlement` still takes the fee as an input; its default is
  the Quick-scan fee, which only old runs without a tier reach.
- `apps/web/src/lib/wallet.ts`: `settleRun` passes `cleanFeeCents(run.tier, run.premium)`.
- `apps/web/src/lib/referrals.ts`: the referral fee is 20% of the fee base of a settled run. On a
  clean run the base is the clean fee we keep (`plan.keepCents`), even while the clean-result credit
  is under review or is declined; on any other run it is the net charge (`plan.netChargeCents`). So
  on a clean run the referral fee is 20% of the clean fee we keep (€10 / €25 / €55 on Flash,
  €20 / €34 / €78 on Elite at the fees of 2026-12-14).
- The new-test page and the home page name the fees of all packages in one note under the cards
  (`packages.cleanNote`, switching with the Elite checkbox); the run page names the fee of that run;
  the guides quote the highest fee ("at most €275" for the Deep test on Flash, "at most €390" with
  Elite); the static texts say "from €50" where they cannot know the package.
- Where the texts state a fee: `home.faq.clean.a`,
  `portal.newTest.packageNote2`, `portal.wallet.amounts.cleanText` (the `{keep}` and `{review}`
  values come from `cleanFeeCents("RECON")` and `CLEAN_REVIEW_THRESHOLD_CENTS`),
  `notifications.walletCleanResultCheck.body` and `admin.payments.reviews.help`; the amounts on the
  cards and the guides come from the records, not from the texts.

## 3a. Translation

The customer texts exist in all 31 languages, and `tests/unit/i18n-messages.test.mjs` holds the
placeholders of every locale against `en.json`. What differs between the languages:

- `packages.cleanNote` is in all 31 languages and names the fees from `CLEAN_FEE_CENTS` and
  `ELITE_CLEAN_FEE_CENTS`, so a fee change needs no translation of the amounts.
- `portal.run.clean.intro` is exact in `en.json` and `nl.json` ("we keep {fee} of the price"); the
  other locales keep their translation ("at most {fee}"), which is still true but less exact.
- `admin.payments.reviews.help` lives in `en.json` and `nl.json` only: the 29 other files carry no
  `admin.*` namespace, so the staff console falls back to English there.
- The review threshold is €300 (since 12 December 2026). The static texts that name it
  (`home.faq.clean.a`, `notifications.walletCleanResultCheck.body`, `admin.payments.reviews.help`)
  say €300; the wallet and run pages get it from `CLEAN_REVIEW_THRESHOLD_CENTS`.

## 4. What this does not change

- The clean definition (`isCleanResult`) is untouched: COMPLETE, sealed bundle, complete coverage, no
  confirmed medium or higher, no suspected high or critical. Low and informational findings still
  count as clean.
- A clean credit above €300 still waits for a decision by staff. The credit goes to the balance as
  42-day credit, not to the card; a card refund stays the staff action on the top-up that paid for the
  run (M21 in `docs/PORTAL-QA.md`).
- PARTIAL and CANCELLED runs are still metered (`min(price, ceil(cost x 12.5))`), FAILED and
  INCONCLUSIVE still cost nothing, and a free retest from before 9 December 2026 still costs nothing.
- The Elite option is still the same package on the other model; the fee follows the model the run
  actually used (`Run.premium`), not what the customer clicked later.

## 5. Consequences

- A clean run is **cost recovery plus a buffer**, not the normal 12.5x margin. On the measured cost of
  a finding-rich run (Flash about €5.69, Ultra about €27.76) the Quick-scan fees of €50 and €100 are
  about 8.8x and 3.6x. That is intended: the guarantee is a sales instrument, and the Deep and
  Pentest caps are what makes the fee large there.
- The fee on the large packages is the part that protects us: keeping €50 of a €2,490 Deep test would
  not cover a clean run that used its cap. After the referral fee of 20% of the clean fee, the margin
  over the cap is €20.08 to €20.80 on Flash and €21.12 to €51.12 on Elite (table in section 2).
- **Watch it.** If a clean run's real cost rises above its fee, or the referral fee is raised, the fee
  or the promise has to change. The inputs are `/admin/costs` (measured API cost per package) and
  `docs/CLEAN-FEE-EARLY-SIGNAL-BENCHMARK-PLAN.md` (cost to the clean signal versus cost to the final
  gate).

## 6. Open, and not part of this change

- **Money back to the card instead of balance credit.** The guarantee is advertised as "you pay only
  the clean fee", but the money comes back as credit on the balance. A real money-back promise needs a
  card refund through a Stripe credit note (with the proportional VAT) and an answer for refunds above
  the €300 review limit. Decision and implementation are separate.
- **The €100 ceiling.** It is now a ceiling only for the Quick scan. Pentest and Deep keep more,
  because their caps are larger. A marketing promise of "at most €100" therefore only holds for the
  Quick scan; the cards name every package's fee instead.
- **A benchmark of clean-run cost per package.** The 9 December benchmark measured finding-rich runs
  on the Quick-scan scope. Until Pentest and Deep clean runs are measured, the caps above are the
  worst case, not the expected cost.
