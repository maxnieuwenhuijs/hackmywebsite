// The languages a test report comes in: the ones the report engine has its fixed texts in (LANGS in i18n.mjs at
// the root of the repository; tests/unit/report-languages.test.mjs keeps the two lists the same). The customer
// picks one on the new-test form. It is kept on the order of a test that is paid at checkout, then on its run,
// and the worker gets it with the job.

/** Each language by its own name, in the order of the language picker. */
export const REPORT_LANGUAGES = [
  { code: "en", name: "English" },
  { code: "de", name: "Deutsch" },
  { code: "fr", name: "Français" },
  { code: "nl", name: "Nederlands" },
  { code: "es", name: "Español" },
  { code: "it", name: "Italiano" },
  { code: "pt", name: "Português" },
  { code: "zh", name: "中文" },
] as const;

export type ReportLanguage = (typeof REPORT_LANGUAGES)[number]["code"];

export function isReportLanguage(value: unknown): value is ReportLanguage {
  return REPORT_LANGUAGES.some((language) => language.code === value);
}

/** The first of these choices that a report comes in, otherwise English. */
export function reportLanguage(...choices: unknown[]): ReportLanguage {
  return choices.find(isReportLanguage) ?? "en";
}

/** How a language calls itself: "nl" is "Nederlands". */
export function reportLanguageName(code: string): string {
  return REPORT_LANGUAGES.find((language) => language.code === code)?.name ?? code;
}
