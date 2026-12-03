// What the portal sells: fixed packages in euros, as the owner decided on 3 December 2026.
//
// One price per test, excluding VAT, and one invoice per test that a business can buy. This file is the
// single source of the packages: the new-test page, the checkout, the hold, the swarm's internal budget
// (the price divided by the markup, pricing.ts), the charge at the end and the copy all read it. A Pentest
// and a Deep test include one free retest (retestDays, src/lib/retests.ts). The report of a Deep test, its
// retest included, is released after an expert review by staff (expertReview, src/lib/deep-review.ts).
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
   * Days after a test of this package completes in which its one free retest can be started (src/lib/retests.ts):
   * the same domain and package, nothing held and nothing charged. Null: the package has no retest.
   */
  retestDays: number | null;
  /**
   * The report is held until a member of staff with the Ops or Admin role has reviewed the findings and released it,
   * and the released report comes with a link to plan a call about it (src/lib/deep-review.ts).
   */
  expertReview: boolean;
  summary: string;
  contents: string[];
};

/** The currency of every price, balance, checkout and invoice (Stripe's code). */
export const PRICE_CURRENCY = "eur";

/** How long after its completion the free retest of a Pentest or a Deep test can be started. */
export const RETEST_DAYS = 30;

const RETEST_LINE = `One free retest of the same domain, started within ${RETEST_DAYS} days after the test completes`;

export const PACKAGES: TestPackage[] = [
  {
    tier: "RECON",
    name: "Quick scan",
    testName: "Quick scan",
    priceCents: 24_900,
    fromPrice: false,
    retestDays: null,
    expertReview: false,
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
    retestDays: RETEST_DAYS,
    expertReview: false,
    summary: "The swarm actively tests access control, injection, sessions, APIs and business logic, read-only.",
    contents: [
      "The full agent swarm, without changing data on the site",
      "Verified findings: every high and critical claim is reproduced before it reaches the report",
      "Sealed final report",
      RETEST_LINE,
    ],
  },
  {
    tier: "DEEP",
    name: "Deep",
    testName: "Deep test",
    priceCents: 249_000,
    fromPrice: true,
    retestDays: RETEST_DAYS,
    expertReview: true,
    summary: "As Pentest, plus proof of impact on test objects the agents create themselves, with your consent.",
    contents: [
      "Everything in the Pentest",
      "Proof of impact: the agents may change objects they create themselves, and revert them",
      "Only with your explicit consent for tests that change data",
      "A person on our team reviews every finding before the report is released to you, also for the retest",
      "With the released report, a link to plan a call with us about it",
      RETEST_LINE,
    ],
  },
];

/** The fourth card: no checkout, a mail to support. */
export const ON_REQUEST = {
  name: "Larger or recurring",
  priceLabel: "On request",
  summary: "Several domains or periodic tests, agreed with us first.",
  contents: ["Several domains", "Periodic tests"],
  mailSubject: "Larger or recurring tests",
} as const;

export function packageForTier(tier: string | null | undefined): TestPackage | null {
  return PACKAGES.find((entry) => entry.tier === tier) ?? null;
}

/** The price of a tier's package in euro cents. Throws for a tier that is not sold. */
export function packagePriceCents(tier: PackageTier): number {
  const found = packageForTier(tier);
  if (!found) throw new Error(`no package for tier ${tier}`);
  return found.priceCents;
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

/**
 * The last moment the free retest of a test of this tier can be started: its completion plus the
 * package's retest days. Null when the package has no retest or the test has not finished.
 */
export function retestDeadline(tier: string, finishedAt: Date | null | undefined): Date | null {
  const days = packageForTier(tier)?.retestDays ?? null;
  if (!days || !finishedAt) return null;
  return new Date(finishedAt.getTime() + days * 24 * 60 * 60 * 1000);
}
