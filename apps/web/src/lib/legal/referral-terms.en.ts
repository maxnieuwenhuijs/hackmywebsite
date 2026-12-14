import type { LegalText } from "./types";

// The English text of referral-terms.nl.ts, article by article. Change one and change the other.
// The referral programme itself is described in docs/REFERRAL-PLAN.md; the fee percentages and the
// attribution rules here must match src/lib/referrals.ts and docs/CLEAN-FEE-PER-PACKAGE.md.
export const referralTermsEn: LegalText = {
  title: "Referral terms",
  summary:
    "The rules of the referral programme: who can take part, how a new customer is attributed to you, what fee you earn and when and how we pay it out.",
  preamble: [
    "These referral terms apply between Nerd B.V. and everyone Nerd admits to its referral programme (a referrer). They sit next to the general terms and conditions: those continue to apply to every test a referrer or a referred customer orders.",
  ],
  articles: [
    {
      title: "The programme",
      clauses: [
        "hackmywebsite.ai is a service of Nerd B.V., established in Almere, the Netherlands, and registered with the Dutch Chamber of Commerce under number 97323284. 'We' and 'us' mean Nerd B.V.",
        "As a referrer you receive one or more personal links from us. Through a link you can point new customers to hackmywebsite.ai. For each new customer who comes in through your link and orders a paid test, you can earn a fee under these terms.",
        "Referrers are independent. A referrer is not an employee, agent or partner of Nerd and may not act or speak on Nerd's behalf.",
        "We may refuse or end a participation in the programme, without stating a reason, when we have reason to believe these terms or the law are not respected.",
      ],
    },
    {
      title: "How a new customer is attributed to you",
      clauses: [
        "A new customer is attributed to you when the visitor opens your link, an address of the form hackmywebsite.ai/r/<code>, and then creates a new account in the same browser within 90 days. Your link leaves a first-party cookie (hmw_ref) for that period; the cookie statement and the privacy statement say what we do with it.",
        "Attribution happens once, at the moment the account is created. The first valid link through which an account arrives counts. Every account has at most one referrer, and a later link or a later visit does not change that.",
        "Only new customers count. An account that already existed when the link was opened, or that existed before, is never attributed. If the email address of the account is the same as the referrer's email address, the account is not attributed either (self-referral).",
        "A referrer may also be a customer. Purchases of the referrer's own account, and tests ordered from it, are never attributed to that referrer.",
        "We decide, in the light of these terms and our records, whether an account is attributed to a referrer. If we find that a link was used in a misleading way, or that an account was created only to earn a fee, we may withhold or void the fee.",
      ],
    },
    {
      title: "What you earn",
      clauses: [
        "For every paid test of an attributed account that is settled within the attribution window, the fee is 20% of the net received revenue of that test, excluding VAT, rounded down to whole cents.",
        "Net received revenue is the amount actually charged for the test. For a test with a clean result the net received revenue is the clean fee we keep of that test's package, also while the clean-result credit is still being checked or if it is not applied: the fee is then 20% of the clean fee, and not 20% of the price. For a test that ends early or is stopped while it is running, the net received revenue is the work charged, up to the price.",
        "No fee is due on a test that costs nothing: a test that fails, ends without a usable result, is cancelled before it starts or is waived; nor on a top-up of credit or any other payment that is not a charge for a test. When the net received revenue is zero, the fee is zero.",
        "If a payment for a test is later refunded, reversed or disputed, or a credit is withdrawn, we may correct or void a fee that has not yet been paid out.",
      ],
    },
    {
      title: "The attribution window",
      clauses: [
        "The attribution window is 12 calendar months from the first paid test of the attributed account. That first paid test counts and starts the window. A test that is settled after those 12 months gives no fee, even when the customer still orders.",
        "A test counts as paid when it is settled and the net received revenue is more than zero.",
      ],
    },
    {
      title: "Payouts",
      clauses: [
        "We pay out once a month. A payout is made only when at least €50 in fees is due and unpaid. Fees below that amount stay due and are paid with a later month.",
        "We pay out manually, by bank transfer to the details we received from you, or in another way we agree in writing. We mark the payout as paid with the date, the method and a reference; the fees concerned are then paid.",
        "We may withhold a payout while we investigate whether a fee respects these terms, and while a fee is corrected or voided.",
        "You are responsible for the taxes and the administration of your fee. If you are registered for VAT, you send us an invoice or a receipt for the payout as the law requires.",
        "A payout that is not collected or that cannot be made because the details are not correct stays due; we contact you about it.",
      ],
    },
    {
      title: "When we void or correct a fee",
      clauses: [
        "We may void a fee, or end a participation, when the fee was earned through a breach of these terms, spam, misleading claims, fake accounts or any other misuse. We may also do so when a payment for the test is refunded, reversed or disputed.",
        "We keep the records of clicks, attributions, fees and payouts to account for the programme.",
      ],
    },
    {
      title: "Personal data",
      clauses: [
        "We process your name and email address to run the programme and to pay your fee. We also keep the clicks on your links (with a hashed IP address and the type of browser), the attribution of accounts, the fees and the payout records. The privacy statement tells you why, on which basis, how long and what your rights are.",
        "As a referrer you can see the overview of your own clicks, sign-ups, paid tests, revenue and fees. You may not share the data of referred customers with third parties.",
      ],
    },
    {
      title: "Changes, end of the programme and applicable law",
      clauses: [
        "We may change these terms or end the programme. A change applies from the moment we publish it on this page; fees that were earned before the change are paid under the terms that applied when they were earned, unless the law or these terms require otherwise.",
        "Either of us may end a participation at any time. Fees earned before the end are paid out when the payout conditions are met. A link can be deactivated at any time.",
        "These terms are governed by Dutch law. A dispute is submitted to the competent court in the Netherlands, unless the law requires otherwise.",
        "The privacy statement and the cookie statement apply to the programme as well.",
      ],
    },
  ],
};
