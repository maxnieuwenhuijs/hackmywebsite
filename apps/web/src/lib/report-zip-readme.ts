import { LANGUAGES, directionOf } from "@/i18n/config";
import { englishMessages, messagesFor } from "@/i18n/messages";
import { createTranslator } from "@/i18n/translator";
import { COMPANY } from "@/lib/company";
import { README_TEXT_KEYS, zipReadmeHtml, type ReadmeLanguage, type ReadmeTexts } from "@/lib/report-zip";

// The explanation page that goes into every report ZIP (src/lib/report-zip.ts), with the texts of every
// language of the site (messages/*.json, "reportZip"). The archive is made in the customer's browser,
// which holds the messages of one language only, so the page is put together here and handed to the
// delivery page whole. It is the same for every customer and every report.

let built: string | null = null;

export function reportZipReadme(): string {
  // The message files only change under a running app in development.
  if (built !== null && process.env.NODE_ENV === "production") return built;
  const languages: ReadmeLanguage[] = LANGUAGES.map(({ locale, name }) => {
    const t = createTranslator(locale, messagesFor(locale), englishMessages, "reportZip");
    const texts = Object.fromEntries(README_TEXT_KEYS.map((key) => [key, t(key, { email: COMPANY.email })])) as ReadmeTexts;
    return { locale, name, dir: directionOf(locale), texts };
  });
  built = zipReadmeHtml(languages, COMPANY.email);
  return built;
}
