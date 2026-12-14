# New keys of phase 1b (mail, notifications, sealed report, leftover sentences)

271 new keys, all added to `en.json` and copied in English into the 30 other locale files. Translate these
values in place in every locale file; keep every `{placeholder}` and ICU `plural`/`select` structure exactly
as in English (`tests/unit/i18n-messages.test.mjs` and `tests/unit/i18n-emails.test.mjs` check this).

## New top-level namespaces

| Namespace | Keys | What it is |
|---|---|---|
| `emails` | 70 | Customer mail: subject, title, paragraphs, code labels and buttons. `emails.layout.*` is the fixed footer of every mail. |
| `notifications` | 111 | Portal notifications (title and body), also the mail that repeats them; `notifications.cta.*` are the mail buttons. |
| `report` | 17 | Fixed labels and headings of the sealed HTML report. |
| `queue` | 16 | Queue position sentences and the time estimate. |
| `orders` | 9 | Why a test order failed. |
| `tax` | 3 | The VAT line of invoices and credit notes. |

## New keys inside existing namespaces (45)

`portal.wallet.amounts`, `portal.wallet.lotSource`, `portal.wallet.entryKind`, `portal.swarm.roles`,
`portal.reportKey.setup.strength`.

Note: `portal.wallet.amounts.*` replace the wallet sentences with a literal "€50"
(`portal.wallet.errors.amount`, `errors.max`, `explainer.cleanText`, `explainer.topup`), which were removed from all locale files on 9 December 2026.

Note: `notifications.retestQueued.*` (2 of the 111) was removed again when the free retest ended on 9 December 2026.

Amounts and dates arrive already formatted for the locale; do not write a currency sign next to `{amount}`.

## Per group

| Group | Keys |
|---|---|
| `emails.accountDeleted.*` | 3 |
| `emails.accountDeletionCancelled.*` | 5 |
| `emails.accountDeletionScheduled.*` | 6 |
| `emails.deepReviewReleased.*` | 6 |
| `emails.emailChange.*` | 23 |
| `emails.layout.*` | 4 |
| `emails.reportReady.*` | 10 |
| `emails.signIn.*` | 5 |
| `emails.verificationCode.*` | 8 |
| `notifications.accountDeletionCancelled.*` | 2 |
| `notifications.accountDeletionScheduled.*` | 2 |
| `notifications.cta.*` | 7 |
| `notifications.deepReviewReleased.*` | 2 |
| `notifications.deepReviewStarted.*` | 2 |
| `notifications.deliveryLocked.*` | 2 |
| `notifications.emailChangeApplied.*` | 2 |
| `notifications.emailChangeConfirmed.*` | 2 |
| `notifications.emailDeliveryBouncedOther.*` | 2 |
| `notifications.emailDeliveryBouncedOwn.*` | 2 |
| `notifications.emailDeliveryComplainedOther.*` | 2 |
| `notifications.emailDeliveryComplainedOwn.*` | 2 |
| `notifications.emailDeliveryFailed.*` | 2 |
| `notifications.orderFailed.*` | 2 |
| `notifications.orderQueued.*` | 2 |
| `notifications.paymentCreditRemoved.*` | 2 |
| `notifications.paymentTopup.*` | 2 |
| `notifications.reportKeyNeeded.*` | 2 |
| `notifications.reportKeyReplaced.*` | 2 |
| `notifications.reportReady.*` | 2 |
| `notifications.reportReissued.*` | 2 |
| `notifications.reportWithdrawn.*` | 2 |
| `notifications.runBackAfterReview.*` | 2 |
| `notifications.runBackAfterVerification.*` | 2 |
| `notifications.runBriefing.*` | 2 |
| `notifications.runCancelRequested.*` | 2 |
| `notifications.runCancelRequestedRetest.*` | 2 |
| `notifications.runCancelled.*` | 1 |
| `notifications.runFailed.*` | 1 |
| `notifications.runFinishedNoCode.*` | 2 |
| `notifications.runHold.*` | 2 |
| `notifications.runHoldBeforeStart.*` | 2 |
| `notifications.runHoldRetest.*` | 2 |
| `notifications.runInconclusive.*` | 1 |
| `notifications.runKill.*` | 2 |
| `notifications.runPublicAddressNeeded.*` | 1 |
| `notifications.runReportKeyMissing.*` | 2 |
| `notifications.runRestarted.*` | 2 |
| `notifications.runStarted.*` | 1 |
| `notifications.runVerificationNeeded.*` | 1 |
| `notifications.verificationExpired.*` | 1 |
| `notifications.verificationExpiring.*` | 1 |
| `notifications.verificationMailboxPaused.*` | 2 |
| `notifications.verificationManualReceived.*` | 2 |
| `notifications.verificationManualRejected.*` | 2 |
| `notifications.verificationRevoked.*` | 1 |
| `notifications.verificationVerified.*` | 1 |
| `notifications.walletActionTopup.*` | 2 |
| `notifications.walletAdjustmentAdded.*` | 2 |
| `notifications.walletAdjustmentRemoved.*` | 2 |
| `notifications.walletCleanCreditAdded.*` | 2 |
| `notifications.walletCleanCreditDeclined.*` | 2 |
| `notifications.walletExpired.*` | 2 |
| `notifications.walletExpiring.*` | 2 |
| `notifications.walletPaymentRefunded.*` | 2 |
| `notifications.walletRefundFailed.*` | 2 |
| `notifications.walletRefundSent.*` | 2 |
| `orders.failure.*` | 8 |
| `orders.testFallback.*` | 1 |
| `portal.reportKey.setup.*` | 13 |
| `portal.swarm.roles.*` | 13 |
| `portal.wallet.amounts.*` | 4 |
| `portal.wallet.entryKind.*` | 8 |
| `portal.wallet.lotSource.*` | 7 |
| `queue.duration.*` | 7 |
| `queue.sentence.*` | 9 |
| `report.brand.*` | 1 |
| `report.charged.*` | 1 |
| `report.demoNote.*` | 1 |
| `report.endpointMissing.*` | 1 |
| `report.findings.*` | 1 |
| `report.findingsHint.*` | 1 |
| `report.foot.*` | 1 |
| `report.htmlTitle.*` | 1 |
| `report.noBriefings.*` | 1 |
| `report.noFindings.*` | 1 |
| `report.price.*` | 1 |
| `report.progressHint.*` | 1 |
| `report.progressUpdates.*` | 1 |
| `report.runLine.*` | 1 |
| `report.statusMissing.*` | 1 |
| `report.threshold.*` | 1 |
| `report.untitledFinding.*` | 1 |
| `tax.none.*` | 1 |
| `tax.reverseCharge.*` | 1 |
| `tax.vat.*` | 1 |

## Referral programme copy (14 December 2026)

The public `/referral` page and the links to it and to the legal referral terms, translated in all
31 locale files. Keep every `{placeholder}` exactly as in English: `{pct}`, `{days}`, `{months}`,
`{min}` and `{deep}` are filled in by the page from the referral, package and clean-fee constants
(`src/app/referral/page.tsx`), so do not write an amount next to them.

| Group | Keys | What it is |
|---|---|---|
| `referral.*` | 65 | The public `/referral` page: hero, five steps, example fees, rules, payouts, FAQ and how to join. |
| `siteHeader.referral` | 1 | The header link to `/referral`. |
| `footer.referral` | 1 | The footer link to `/referral`. |
| `footer.legal.referral` | 1 | The footer link to the legal terms at `/legal/referral-terms`. |

The amounts in the examples (20% of each price, 20% of each clean fee, the €50 payout minimum) and
the 90-day cookie and 12-month window come from the code (`packages.ts`, `pricing.ts`,
`referrals.ts`), not from these texts. The referral terms themselves are a legal document and live
in `src/lib/legal/referral-terms.en.ts` and `.nl.ts`; the other languages read the English legal
text with the language note on the page.

## New keys of the intel feed (public /intel page and the run-page badges)

18 new keys, translated in every locale file on 10 December 2026. Keep every `{placeholder}` and ICU
structure exactly as in English when you change one.

| Group | Keys |
|---|---|
| `intel.*` | 17 |
| `siteHeader.intel` | 1 |

`intel.affected` is an ICU plural (`{count, plural, one {# account} other {# accounts}}`): keep
the `count` variable and the `plural` structure. `intel.epssBadge` carries `{pct}`, a percentage
already formatted for the language (for example "99.9%" or "99,9%"), so do not add a percent
sign next to it. The `intel.*` sentences are the public feed page; `intel.kevBadge` and
`intel.epssBadge` are also the short labels on the findings list of a run.

# New keys of the guides (10 December 2026)

The guides under `/guides` are written in English and translated into Dutch (`nl.json`, all eleven
guides and the labels). `guides.*` is in no other locale file yet, so every other language shows the
guides in English (the fallback) until they are translated. To translate a guide, copy its
`guides.items.<key>` from `en.json` into the locale file and translate it whole; `messages/README.md`
("Guides") explains the two marks, the placeholders and what a translation gives the language.

| Group | Keys | Translated in |
|---|---|---|
| `guides.*` without `items` and `figures` (the guides page and the labels of a guide page) | 23 | en, nl |
| `guides.figures.*` (the description and the caption of the 19 screens the guides show) | 38 | en, nl |
| `guides.items.firstTest.*` | 47 | en, nl |
| `guides.items.verifyDomain.*` | 58 | en, nl |
| `guides.items.prepareSite.*` | 44 | en, nl |
| `guides.items.readReport.*` | 55 | en, nl |
| `guides.items.whyTest.*` | 57 | en, nl |
| `guides.items.choosePackage.*` | 75 | en, nl |
| `guides.items.aiPentest.*` | 52 | en, nl |
| `guides.items.onlineShop.*` | 52 | en, nl |
| `guides.items.saas.*` | 46 | en, nl |
| `guides.items.agencyClients.*` | 44 | en, nl |
| `guides.items.beforeLaunch.*` | 45 | en, nl |

Translated in every locale file already, because they show on pages that were translated before:
`siteHeader.guides`, `footer.guides` and `home.guides.*` (the title, the text, the link and the three
group headings of the homepage section). The titles and one-line summaries of the guides in that
section come from `guides.items.<key>` and stay English until the guide is translated.

Search engines read each language at its own address: `/nl/guides/<slug>` is the Dutch guide, and
the English one stays at `/guides/<slug>` (`messages/README.md`, "Language addresses"). A language
gets the address of a guide, a place in the sitemap and an `hreflang` line the moment its file has
that guide: nothing else has to be switched on. Until then its address leads to the English one.

# The agent team on the homepage (14 December 2026)

The team section of the homepage describes every agent at more length, names the other specialists
and introduces the Overseer, the lead agent. Translated in all 31 locale files, because the homepage
is. `tests/unit/home-team.test.mjs` holds these sentences against `swarm.mjs` and checks that every
locale file has all of them.

| Group | Keys | What changed |
|---|---|---|
| `swarmRoles.agents.<id>.text` | 4 | Two more sentences after the first one, which stayed as it was. |
| `swarmRoles.agents.<id>.when` | 4 | New: in which tests the agent works. |
| `swarmRoles.agents.<id>.steps.2` | 4 | New step; the old third step moved to `steps.3`. |
| `swarmRoles.more.*` | 7 | New: the other specialists (Frontend, API, Cloud, Session, Logic). |
| `swarmRoles.more.when.*` | 2 | New (same day, after the worker forwards the run's mode): in which tests the specialists work. `every` repeats the cards' "In every test"; `pentestDeep` is for Session and Logic. |
| `swarmRoles.overseer.*` | 7 | New: the Overseer, its tag, its text and five steps. |

Never translate the agent names (`messages/README.md`, "Never translate"). If the swarm changes
what an agent does or which test it runs in (`ROLES` and `selectRoster` in `swarm.mjs`), change
these sentences with it.
