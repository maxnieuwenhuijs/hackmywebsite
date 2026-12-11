import type { Formatters, Translate } from "@/i18n/translator";
import { PACKAGES, formatPrice, packageForTier, testLabel } from "@/lib/packages";

/** A run status as the customer reads it ("PENDING VERIFICATION"), in the page's language. */
export function runStatusLabel(t: Translate, status: string): string {
  const key = `portal.runStatus.${status}`;
  const label = t(key);
  return label === key ? status.replaceAll("_", " ") : label;
}

/** The customer-facing name of a tier's package, or the tier itself for an old run. */
export function packageLabel(t: Translate, tier: string, field: "name" | "testName" = "name"): string {
  const key = `packages.${tier}.${field}`;
  const label = t(key);
  return label === key ? tier : label;
}

/** What one test is called, in the page's language: "Pentest of example.com". An old run is called by its host. */
export function testText(t: Translate, tier: string, host: string): string {
  return packageForTier(tier) ? t("packages.testLabel", { test: packageLabel(t, tier, "testName"), host }) : host;
}

/** The same for the name a ledger row keeps, which is always English (testLabel in src/lib/packages.ts). */
export function storedTestText(t: Translate, stored: string): string {
  const sold = PACKAGES.find((entry) => stored.startsWith(testLabel(entry, "")));
  return sold ? testText(t, sold.tier, stored.slice(testLabel(sold, "").length)) : stored;
}

/**
 * A word the scanner gives with a finding ("high", "suspected"), as the customer reads it in the page's language.
 * A word the site has no text for stays as it came.
 */
export function findingWord(t: Translate, kind: "severity" | "status", word: string): string {
  const key = `sampleReport.${kind}.${word.toLowerCase()}`;
  const label = t(key);
  return label === key ? word : label;
}

/** A package price as the cards show it: "€249" in English (formatPrice), whole euros where there are no cents. */
export function priceText(f: Formatters, cents: number): string {
  if (f.locale === "en") return formatPrice(cents);
  const whole = Math.round(cents) % 100 === 0;
  return new Intl.NumberFormat(f.intl, { style: "currency", currency: "EUR", minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(cents / 100);
}

/** "€990", or "from €2,490" for a package sold as "from". */
export function priceLabelText(t: Translate, f: Formatters, entry: { priceCents: number; fromPrice: boolean }): string {
  const price = priceText(f, entry.priceCents);
  return entry.fromPrice ? t("packages.from", { price }) : price;
}
