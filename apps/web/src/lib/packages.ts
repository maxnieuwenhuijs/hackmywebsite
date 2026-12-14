// What the portal sells: fixed packages in euros, as the owner decided on 3 December 2026.
//
// One price per test, excluding VAT, and one invoice per test that a business can buy. This file is the
// single source of the packages: the new-test page, the checkout, the hold, the swarm's internal budget
// (the price divided by the markup, pricing.ts), the charge at the end and the copy all read it. The report
// of a Deep test is released after an expert review by staff (expertReview, src/lib/deep-review.ts).
//
// No package includes a retest: the free retest of a Pentest and a Deep test ended on 9 December 2026, by
// decision of the owner (src/lib/retests.ts). A new test of the same domain is a new test at its price.
//
// Pure and without imports on purpose: the unit tests load it directly and client components may
// import it without pulling in server code.
//
// Every line a customer reads here must be true of what the code does. The Quick scan runs the swarm in
// RECON mode (swarm.mjs): a mapper and five other agents that may only send GET, HEAD and OPTIONS
// requests. That is not "without touching the site": its access-control and injection agents probe with
// read-only requests. So it is sold as light checks without exploitation, never as a passive map.

export type PackageTier = "RECON" | "PENTEST" | "DEEP";

export type TestPackage = {
  tier: PackageTier;
  /** The name on the card: "Quick scan", "Pentest", "Deep". */
  name: string;
  /** One test of it in a sentence or on an invoice line: "Quick scan", "Pentest", "Deep test". */
  testName: string;
  /** The price of one test in euro cents, excluding VAT. Held when the test is queued, paid in full when it completes. */
  priceCents: number;
  /** Shown as "from": a larger scope of this package is made on request (ON_REQUEST), never sold here for more. */
  fromPrice: boolean;
  /**
   * The report is held until a member of staff with the Ops or Admin role has reviewed the findings and released it,
   * and the released report comes with a link to plan a call about it (src/lib/deep-review.ts).
   */
  expertReview: boolean;
  /**
   * The optional Elite-agent variant of this package (2026-12-09). An Elite run keeps the lanes on
   * Flash and puts the final gate on Ultra with gate multiplier 4 (swarm.mjs), so the price is
   * (1 - 0.15) + 0.15 x 4 = 1.45 times the normal price, rounded to whole euros. The unit test
   * premium.test.mjs holds that derivation against swarm.mjs.
   */
  premium: PremiumOption | null;
  summary: string;
  contents: string[];
};

export type PremiumOption = {
  /** The price of one premium test in euro cents, excluding VAT. */
  priceCents: number;
  /** The provider model the worker must use for this test. */
  model: string;
  /** The sentence under the checkbox. */
  label: string;
};

/** The premium model both the benchmark and this option use. */
export const PREMIUM_MODEL = "orca/orcacyber-ultra-1.0";

/** What the customer reads next to the Elite checkbox. No token counts or provider costs. */
export const PREMIUM_NOTE =
  "Our latest Elite agents work more thoroughly and use more tokens per task, so the price is higher.";

/** The currency of every price, balance, checkout and invoice (Stripe's code). */
export const PRICE_CURRENCY = "eur";

export const PACKAGES: TestPackage[] = [
  {
    tier: "RECON",
    name: "Quick scan",
    testName: "Quick scan",
    priceCents: 24_900,
    fromPrice: false,
    expertReview: false,
    premium: {
      priceCents: 36_100,
      model: PREMIUM_MODEL,
      label: "Elite agents",
    },
    summary: "Maps the outside of the site and runs light checks, without exploitation.",
    contents: [
      "A map of the pages, routes and endpoints the site exposes",
      "Light checks of access control and input handling, with read-only requests only (GET, HEAD and OPTIONS)",
      "Nothing is exploited and nothing on the site is changed",
      "Sealed final report",
    ],
  },
  {
    tier: "PENTEST",
    name: "Pentest",
    testName: "Pentest",
    priceCents: 99_000,
    fromPrice: false,
    expertReview: false,
    premium: {
      priceCents: 143_600,
      model: PREMIUM_MODEL,
      label: "Elite agents",
    },
    summary: "The swarm actively tests access control, injection, sessions, APIs and business logic, read-only.",
    contents: [
      "The full agent swarm, without changing data on the site",
      "Verified findings: every high and critical claim is reproduced before it reaches the report",
      "Sealed final report",
    ],
  },
  {
    tier: "DEEP",
    name: "Deep",
    testName: "Deep test",
    priceCents: 249_000,
    fromPrice: true,
    expertReview: false, // gate retired 2026-12-10: a Deep report is released as soon as it is ready
    premium: {
      priceCents: 361_100,
      model: PREMIUM_MODEL,
      label: "Elite agents",
    },
    summary: "As Pentest, plus proof of impact on test objects the agents create themselves, with your consent.",
    contents: [
      "Everything in the Pentest",
      "Proof of impact: the agents may change objects they create themselves, and revert them",
      "Only with your explicit consent for tests that change data",
    ],
  },
];

/** The fourth card: no checkout, a mail to us. The subject of that mail is packages.onRequest.mailSubject, in the visitor's language. */
export const ON_REQUEST = {
  name: "Larger or recurring",
  priceLabel: "On request",
  summary: "Several domains or periodic tests, agreed with us first.",
  contents: ["Several domains", "Periodic tests"],
} as const;

export function packageForTier(tier: string | null | undefined): TestPackage | null {
  return PACKAGES.find((entry) => entry.tier === tier) ?? null;
}

// ------------------------------------------------------------ the package a visitor picked
//
// A "Start" button on a price card names its package: "/start?package=pentest", with "&premium=1" for the
// Elite agents. /start hands the choice to the order page ("/assessments/new?tier=PENTEST"), the sign-in
// page shows it while the visitor signs in, and a cookie keeps it for a new customer who first has to
// prove a domain and make a report key (src/app/start/route.ts).

/** The name of a package in an address. */
export const PACKAGE_SLUGS: Record<PackageTier, string> = { RECON: "quick-scan", PENTEST: "pentest", DEEP: "deep" };

/** The package an address names, by its slug ("quick-scan") or its tier ("RECON"), in any case. Null for anything else. */
export function tierFromAddress(value: unknown): PackageTier | null {
  if (typeof value !== "string") return null;
  const asked = value.trim().toLowerCase();
  if (!asked || asked.length > 20) return null;
  return PACKAGES.find((entry) => PACKAGE_SLUGS[entry.tier] === asked || entry.tier.toLowerCase() === asked)?.tier ?? null;
}

/** The address behind a "Start" button: "/start", "/start?package=pentest", "/start?package=pentest&premium=1". */
export function startPath(tier?: PackageTier | null, premium = false): string {
  const query = [tier ? `package=${PACKAGE_SLUGS[tier]}` : "", premium ? "premium=1" : ""].filter(Boolean).join("&");
  return query ? `/start?${query}` : "/start";
}

/** The order page with the choice filled in: "/assessments/new?tier=PENTEST&premium=1". */
export function orderPath(tier?: PackageTier | null, premium = false): string {
  const query = [tier ? `tier=${tier}` : "", premium ? "premium=1" : ""].filter(Boolean).join("&");
  return query ? `/assessments/new?${query}` : "/assessments/new";
}

export type PackageChoice = { tier: PackageTier | null; premium: boolean };

/**
 * The cookie that keeps the choice until the test is ordered, and how long it lasts: a new customer first proves
 * a domain, which can take a few days. It is in the cookie statement (src/lib/legal/cookies.*.ts).
 */
export const PACKAGE_CHOICE_COOKIE = "hmw_package";
export const PACKAGE_CHOICE_DAYS = 7;

/** The value of that cookie: "PENTEST", "PENTEST.elite", or ".elite" when only the Elite box was ticked. */
export function packageChoiceValue(choice: PackageChoice): string {
  return `${choice.tier ?? ""}${choice.premium ? ".elite" : ""}`;
}

/** The choice a cookie value names. The value comes from a browser, so anything unknown means no choice. */
export function packageChoiceFrom(value: unknown): PackageChoice | null {
  if (typeof value !== "string" || !value || value.length > 20) return null;
  const [name, flag, ...rest] = value.split(".");
  if (rest.length || (flag !== undefined && flag !== "elite")) return null;
  const tier = name ? (packageForTier(name)?.tier ?? null) : null;
  if (name && !tier) return null;
  const premium = flag === "elite";
  return tier || premium ? { tier, premium } : null;
}

/** The price of a tier's package in euro cents. Throws for a tier that is not sold. */
export function packagePriceCents(tier: PackageTier): number {
  const found = packageForTier(tier);
  if (!found) throw new Error(`no package for tier ${tier}`);
  return found.priceCents;
}

/** The priced premium variant of a tier, or null when that tier has not been benchmarked for it. */
export function premiumForTier(tier: string | null | undefined): PremiumOption | null {
  return packageForTier(tier)?.premium ?? null;
}

/** The amount to hold and charge: the premium price when premium is chosen, the normal package price otherwise. */
export function priceForTier(tier: PackageTier, premium = false): number {
  const found = packageForTier(tier);
  if (!found) throw new Error(`no package for tier ${tier}`);
  if (!premium) return found.priceCents;
  if (!found.premium) throw new Error(`no premium option for tier ${tier}`);
  return found.premium.priceCents;
}

/** "€249", "€2,490", and "€12.50" when there are cents. */
export function formatPrice(cents: number): string {
  const value = Number.isFinite(cents) ? Math.round(cents) : 0;
  const whole = Math.floor(Math.abs(value) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const rest = Math.abs(value) % 100;
  return `${value < 0 ? "-" : ""}€${whole}${rest ? `.${String(rest).padStart(2, "0")}` : ""}`;
}

/** The price as a card shows it: "€990", or "from €2,490". */
export function priceLabel(entry: Pick<TestPackage, "priceCents" | "fromPrice">): string {
  return `${entry.fromPrice ? "from " : ""}${formatPrice(entry.priceCents)}`;
}

/** What one test is called on its checkout line, its invoice and in the ledger: "Pentest of example.com". */
export function testLabel(entry: Pick<TestPackage, "testName">, host: string): string {
  return `${entry.testName} of ${host}`;
}

/** The package name for a run's tier, or the tier itself for a run from before the packages. */
export function packageName(tier: string): string {
  return packageForTier(tier)?.name ?? tier;
}

/** Whether the report of a test of this tier waits for an expert review by staff before it is released. */
export function needsExpertReview(tier: string): boolean {
  return packageForTier(tier)?.expertReview === true;
}
