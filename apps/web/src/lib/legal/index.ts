import { acceptableUseEn } from "./acceptable-use.en";
import { acceptableUseNl } from "./acceptable-use.nl";
import { cookiesEn } from "./cookies.en";
import { cookiesNl } from "./cookies.nl";
import { dataProcessingEn } from "./data-processing.en";
import { dataProcessingNl } from "./data-processing.nl";
import { disclaimerEn } from "./disclaimer.en";
import { disclaimerNl } from "./disclaimer.nl";
import { privacyEn } from "./privacy.en";
import { privacyNl } from "./privacy.nl";
import { referralTermsEn } from "./referral-terms.en";
import { referralTermsNl } from "./referral-terms.nl";
import { termsEn } from "./terms.en";
import { termsNl } from "./terms.nl";
import { testingAuthorisationEn } from "./testing-authorisation.en";
import { testingAuthorisationNl } from "./testing-authorisation.nl";
import type { LegalLanguage, LegalText } from "./types";
import { AGREEMENT_EFFECTIVE, AGREEMENT_VERSION } from "./version";

// The legal documents of the site (/legal). They exist in Dutch and in English, and the Dutch text prevails:
// a contract is not something to machine-translate into thirty languages. Every other site language reads the
// English text, with a note that says so.
//
// The first four are the agreement a customer accepts with every order, by the statement of
// src/lib/authorization.ts, and share one version (version.ts). The other four inform and bind nobody to
// anything, so each carries a version of its own.

export type LegalSlug = "terms" | "testing-authorisation" | "acceptable-use" | "data-processing" | "privacy" | "cookies" | "disclaimer" | "referral-terms";

export type LegalDoc = {
  slug: LegalSlug;
  /** Material Symbols name. */
  icon: string;
  version: string;
  /** YYYY-MM-DD. */
  effective: string;
  /** Part of the agreement the order statement names. */
  agreement: boolean;
};

const agreement = { version: AGREEMENT_VERSION, effective: AGREEMENT_EFFECTIVE, agreement: true };

/** In the order the overview shows them. */
export const LEGAL_DOCS: LegalDoc[] = [
  { slug: "terms", icon: "gavel", ...agreement },
  { slug: "testing-authorisation", icon: "verified_user", ...agreement },
  { slug: "acceptable-use", icon: "rule", ...agreement },
  { slug: "data-processing", icon: "handshake", ...agreement },
  { slug: "privacy", icon: "shield_person", version: "1.3", effective: "2026-12-14", agreement: false },
  { slug: "cookies", icon: "cookie", version: "1.4", effective: "2026-12-14", agreement: false },
  { slug: "disclaimer", icon: "info", version: "1.0", effective: "2026-12-10", agreement: false },
  { slug: "referral-terms", icon: "sell", version: "1.0", effective: "2026-12-14", agreement: false },
];

/** The documents a customer accepts with every order, in the order the statement names them. */
export const AGREEMENT_DOCS: LegalDoc[] = LEGAL_DOCS.filter((doc) => doc.agreement);

const TEXTS: Record<LegalSlug, Record<LegalLanguage, LegalText>> = {
  terms: { nl: termsNl, en: termsEn },
  "testing-authorisation": { nl: testingAuthorisationNl, en: testingAuthorisationEn },
  "acceptable-use": { nl: acceptableUseNl, en: acceptableUseEn },
  "data-processing": { nl: dataProcessingNl, en: dataProcessingEn },
  privacy: { nl: privacyNl, en: privacyEn },
  cookies: { nl: cookiesNl, en: cookiesEn },
  disclaimer: { nl: disclaimerNl, en: disclaimerEn },
  "referral-terms": { nl: referralTermsNl, en: referralTermsEn },
};

/** The document of an address like /legal/<slug>, or undefined when there is none. */
export function legalDoc(slug: string): LegalDoc | undefined {
  return LEGAL_DOCS.find((doc) => doc.slug === slug);
}

/** The language a visitor reads the documents in: Dutch for the Dutch site, English for every other. */
export function legalLanguage(locale: string): LegalLanguage {
  return locale === "nl" ? "nl" : "en";
}

export function legalText(slug: LegalSlug, locale: string): { text: LegalText; language: LegalLanguage } {
  const language = legalLanguage(locale);
  return { text: TEXTS[slug][language], language };
}
