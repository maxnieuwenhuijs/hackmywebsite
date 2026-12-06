import type { Formatters, Translate } from "@/i18n/translator";
import { formatPrice } from "@/lib/packages";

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
