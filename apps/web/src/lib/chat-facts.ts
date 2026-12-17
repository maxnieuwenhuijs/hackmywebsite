// What the chat knows (chat-core.ts): the text the model must keep to.
//
// Nothing is written down twice. The prices come from packages.ts and pricing.ts, the questions from
// the homepage, the rules about money from the wallet page and the how-to from the guides, all in
// English: the model translates. So a price or a rule that changes on the site changes here as well.
// The few lines that no page has (REFUNDS, ACCOUNT and the like) must be true of the code and of the
// general terms, as every line of the site must.
//
// Only what any visitor may read belongs here: whatever is in this text, a visitor can get out of it.

import type { Locale } from "@/i18n/config";
import { englishMessages, messagesFor } from "@/i18n/messages";
import { createFormatters, createTranslator } from "@/i18n/translator";
import { COOLING_OFF_DAYS } from "@/lib/account-deletion-core";
import type { PackageNames } from "@/lib/chat-core";
import { CONTACT_EMAIL } from "@/lib/chat-shared";
import { COMPANY } from "@/lib/company";
import { guideValues, loadGuide, type GuideContent } from "@/lib/guide-content";
import { GUIDES, guidePath } from "@/lib/guides";
import { REPORT_RETENTION_DAYS } from "@/lib/report-delivery";
import { ON_REQUEST, PACKAGES, PREMIUM_NOTE, formatPrice, type PackageTier } from "@/lib/packages";
import { CLEAN_FEE_CENTS, CLEAN_REVIEW_THRESHOLD_CENTS, ELITE_CLEAN_FEE_CENTS, MIN_TOPUP_CENTS } from "@/lib/pricing";
import { CUSTOMER_IDLE_MINUTES, CUSTOMER_MAX_HOURS } from "@/lib/session-core";

/** The guides the chat knows by heart. Of the others it knows the title and the address. */
const WHOLE_GUIDES = ["verifyDomain", "firstTest", "prepareSite", "choosePackage", "aiPentest", "readReport", "agencyClients"];

/** The lines of the wallet page that say how money works (portal.wallet in the message file). */
const WALLET_LINES = ["payWhenStart", "explainer.holdText", "explainer.releaseText", "explainer.cleanRuleTitle", "explainer.cleanRule", "amounts.topup", "explainer.expiry", "vatNote", "stripeInvoiceNote"];

const formatters = createFormatters("en");
const translate = (namespace: string) => createTranslator("en", englishMessages, englishMessages, namespace);

function packageLines(usually: Record<PackageTier, string | number>): string[] {
  const price = (cents: number, from: boolean) => `${from ? "from " : ""}${formatPrice(cents)}`;
  const lines = PACKAGES.map((entry) => {
    const elite = entry.premium ? `, or ${price(entry.premium.priceCents, entry.fromPrice)} with Elite agents` : "";
    return `- ${entry.name}: ${price(entry.priceCents, entry.fromPrice)}${elite}. ${entry.summary} In it: ${entry.contents.join("; ")}. Usually takes ${usually[entry.tier]} once it starts.`;
  });
  const clean = PACKAGES.map(({ tier, name }) => `${name} ${formatPrice(CLEAN_FEE_CENTS[tier])} (${formatPrice(ELITE_CLEAN_FEE_CENTS[tier])} with Elite agents)`);
  return [
    "One fixed price per test of one website, in euros, excluding VAT. A test never costs more than its price.",
    ...lines,
    `- ${ON_REQUEST.name}: ${ON_REQUEST.priceLabel.toLowerCase()}, by mail. ${ON_REQUEST.summary}`,
    `Elite agents: ${PREMIUM_NOTE}`,
    `What we keep of the price when the result is clean: ${clean.join(", ")}. The rest goes back to the balance. When that is more than ${formatPrice(CLEAN_REVIEW_THRESHOLD_CENTS)}, our team checks it first.`,
  ];
}

function guideLines(content: GuideContent): string[] {
  return [
    ...content.sections.flatMap((section) => [
      `${section.title}:`,
      ...section.paragraphs,
      ...section.steps.map((step, index) => `${index + 1}. ${step.title}: ${step.text}`),
      ...section.points.map((point) => `- ${point.title}: ${point.text}`),
      ...section.list.map((line) => `- ${line}`),
      ...(section.table ? [section.table.head, ...section.table.rows].map((row) => row.join(" | ")) : []),
      ...section.code.map((sample) => `${sample.label}: ${sample.code.replace(/\s*\n\s*/g, " / ")}`),
      ...section.after,
    ]),
    ...content.faq.flatMap(({ q, a }) => [`Q: ${q}`, `A: ${a}`]),
  ];
}

function buildFacts(): string {
  const bands = translate("tiers.bands");
  const values = guideValues(formatters, bands);
  const usually = { RECON: values.quickTime, PENTEST: values.pentestTime, DEEP: values.deepTime };
  const price = (tier: PackageTier) => formatPrice(PACKAGES.find((entry) => entry.tier === tier)?.priceCents ?? 0);

  const faq = translate("home.faq");
  const faqValues = {
    prices: PACKAGES.map((entry) => `${entry.name} ${entry.fromPrice ? "from " : ""}${price(entry.tier)}`).join(", "),
    onRequest: ON_REQUEST.name,
    recon: usually.RECON,
    pentest: usually.PENTEST,
    deep: usually.DEEP,
  };
  const questions = Object.keys((englishMessages.home as { faq: Record<string, unknown> }).faq);

  const wallet = translate("portal.wallet");
  const guides = translate("guides");
  const whole = GUIDES.filter((guide) => WHOLE_GUIDES.includes(guide.key));
  const others = GUIDES.filter((guide) => !WHOLE_GUIDES.includes(guide.key));

  const chapters: [string, string[]][] = [
    ["Packages and prices", packageLines(usually)],
    ["Questions from the homepage", questions.flatMap((key) => [`Q: ${faq(`${key}.q`, faqValues)}`, `A: ${faq(`${key}.a`, faqValues)}`])],
    [
      "Balance, payment and refunds (the Wallet page, /wallet)",
      [
        ...WALLET_LINES.map((key) => wallet(key, { min: formatPrice(MIN_TOPUP_CENTS) })),
        `A refund: bought credit that is not used and has not expired goes back to the card it was paid with when the customer asks by mail (${CONTACT_EMAIL}). Expired credit and credit we gave for free are not paid out.`,
        "A question about one payment or charge: the ledger on the Wallet page shows every amount. If something does not add up, our team looks at it by mail.",
      ],
    ],
    [
      "Permission to test",
      [
        "Only the owner of a website, or someone the owner has authorized, may have it tested. The domain must be proven first (the Domains page, /domains), and with every order the customer confirms being the owner or authorized.",
        "A Deep test also asks for explicit consent to tests that change data.",
        "Someone who sees our test traffic and did not expect it reports that on the page /abuse.",
      ],
    ],
    [
      "The risk of a test",
      [
        "A test is a controlled attack and is never without risk, not even a Quick scan, which only reads. The site can be slow, show errors or be out of reach for a while, alarms can go off, and test data can stay behind.",
        "Our fixed rules keep that risk small, and the customer can stop a running test at any moment. Pick a quiet moment and make a backup first. Safest is a test environment that is the same as the real site.",
        "A test does not prove that a site is safe, and the report is not a certificate.",
      ],
    ],
    [
      "The account",
      [
        "Signing in needs no password: fill in your email address on /login. The mail we send has a link and a six-digit code, and either one is enough. A new customer starts on /start.",
        `A customer is signed out after ${CUSTOMER_IDLE_MINUTES} minutes without activity, and at most ${CUSTOMER_MAX_HOURS} hours after signing in.`,
        `A report stays available for ${REPORT_RETENTION_DAYS} days after the end of the test. After that it is erased automatically, so download it in time. The customer can ask by mail to have it erased earlier.`,
        `The sign-in address is changed on /account. The account is deleted there too: ${COOLING_OFF_DAYS} days after the request, and until then it can be cancelled.`,
        "The service is for businesses and professionals.",
        "The legal documents (terms, privacy, cookies, data processing agreement) are on /legal.",
      ],
    ],
    [
      "This chat",
      [`An AI writes the answers. We do not keep the conversation. Who gets to see what is typed here is in the privacy statement, /legal/privacy. People answer mail at ${CONTACT_EMAIL}.`],
    ],
    [
      "The company",
      [`hackmywebsite.ai is a service of ${COMPANY.name} in Almere, the Netherlands. Trade register (KvK) ${COMPANY.kvk}, VAT ${COMPANY.vat}. Mail ${COMPANY.email}, phone ${COMPANY.phone}. Questions: ${CONTACT_EMAIL}.`],
    ],
    ...whole.map((guide): [string, string[]] => {
      const content = loadGuide(guide, guides, guides, values, "en");
      return [`Guide: [${content.title}](${guidePath(guide)})`, guideLines(content)];
    }),
    ["Other guides", others.map((guide) => `- [${guides(`items.${guide.key}.title`, values)}](${guidePath(guide)}): ${guides(`items.${guide.key}.summary`, values)}`)],
  ];
  return chapters.map(([title, lines]) => `# ${title}\n${lines.join("\n")}`).join("\n\n");
}

let built: string | null = null;

/** The facts, built once: they only change with a new version of the site. */
export function chatFacts(): string {
  return (built ??= buildFacts());
}

/** What the site calls each package in a language, next to the name that the facts use. */
export function packageNames(locale: Locale): PackageNames {
  const own = createTranslator(locale, messagesFor(locale), englishMessages, "packages");
  return PACKAGES.map(({ tier, name }) => [name, own(`${tier}.name`)]);
}
