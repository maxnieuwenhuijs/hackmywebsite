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

# New keys of the guides (10 December 2026)

The guides under `/guides` are written in English only. `guides.*` is in `en.json` and in no other
locale file, so every other language shows the guides in English (the fallback) until they are
translated. To translate a guide, copy its `guides.items.<key>` from `en.json` into the locale file and
translate it whole; `messages/README.md` ("Guides") explains the two marks and the placeholders.

| Group | Keys |
|---|---|
| `guides.*` without `items` (the guides page and the labels of a guide page) | 23 |
| `guides.items.firstTest.*` | 47 |
| `guides.items.verifyDomain.*` | 58 |
| `guides.items.prepareSite.*` | 44 |
| `guides.items.readReport.*` | 55 |
| `guides.items.whyTest.*` | 57 |
| `guides.items.choosePackage.*` | 75 |
| `guides.items.aiPentest.*` | 52 |
| `guides.items.onlineShop.*` | 52 |
| `guides.items.saas.*` | 46 |
| `guides.items.agencyClients.*` | 44 |
| `guides.items.beforeLaunch.*` | 45 |

Translated in every locale file already, because they show on pages that were translated before:
`siteHeader.guides`, `footer.guides` and `home.guides.*` (the title, the text, the link and the three
group headings of the homepage section). The titles and one-line summaries of the guides in that
section come from `guides.items.<key>` and stay English until the guide is translated.

Search engines read the English text: an address carries no language (`src/i18n/config.ts`), and a
crawler sends no language preference.
