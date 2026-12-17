// Reads a guide out of the message files, in the request's language, ready to render.
//
// The shape of a guide (how many paragraphs, sections, steps and questions) is read from the English
// text, so a locale file that translates only part of a guide still gives a whole page: the rest
// falls back to English, like every other message.

import { englishMessages } from "@/i18n/messages";
import type { Formatters, Messages, Translate, Values } from "@/i18n/translator";
import { durationBand } from "@/lib/assessments";
import screenSizes from "@/lib/guide-figures.json";
import { anchorOf, figuresOf, plainText, screenPath, type CodeSample, type Guide, type GuideFigure, type GuideValueName } from "@/lib/guides";
import { formatPrice, packagePriceCents, priceForTier, type PackageTier } from "@/lib/packages";
import { CLEAN_FEE_CENTS, CLEAN_REVIEW_THRESHOLD_CENTS, CREDIT_EXPIRY_DAYS, ELITE_CLEAN_FEE_CENTS } from "@/lib/pricing";
import { DELIVERY_CODE_TTL_MS, REPORT_RETENTION_DAYS } from "@/lib/report-delivery";
import { CODE_TTL_MINUTES, VERIFICATION_VALID_DAYS } from "@/lib/verification-core";

type ScreenFile = { src: string; width: number; height: number };

/** A screen as the page shows it: the picture for a wide window, the one for a narrow window, and its words. */
export type GuidePicture = {
  name: string;
  /** What the screen shows, for a reader who cannot see it. */
  alt: string;
  caption: string;
  wide: ScreenFile;
  narrow: ScreenFile | null;
};

type Size = { width: number; height: number };
// Written by scripts/capture-guide-screens.mjs: the size of every picture, by language and name.
const SCREENS = screenSizes as Record<string, Record<string, { desktop?: Size; mobile?: Size }>>;
const SCREEN_FALLBACK = "en";

/**
 * The language of the pictures in a guide shown in `language`: its own screens when they were made,
 * otherwise the English ones. Pass the language of the text on the page, not the reader's.
 */
function screenLanguage(language: string, name: string): string | null {
  if (SCREENS[language]?.[name]?.desktop) return language;
  return SCREENS[SCREEN_FALLBACK]?.[name]?.desktop ? SCREEN_FALLBACK : null;
}

function picture(figure: GuideFigure, language: string, text: (key: string) => string): GuidePicture | null {
  const from = screenLanguage(language, figure.name);
  if (!from) return null;
  const { desktop, mobile } = SCREENS[from][figure.name];
  if (!desktop) return null;
  return {
    name: figure.name,
    alt: text(`figures.${figure.name}.alt`),
    caption: text(`figures.${figure.name}.caption`),
    wide: { src: screenPath(from, figure.name), ...desktop },
    narrow: mobile ? { src: screenPath(from, figure.name, true), ...mobile } : null,
  };
}

/** The addresses of the pictures of a guide shown in `language`, each once, in the order of the page. */
export function guideScreens(guide: Guide, language: string): string[] {
  const seen = new Set<string>();
  for (const figure of figuresOf(guide)) {
    const from = screenLanguage(language, figure.name);
    if (from) seen.add(screenPath(from, figure.name));
  }
  return [...seen];
}

export type GuideSection = {
  /** The anchor of the heading, made from the English title so a link works in every language. */
  id: string;
  title: string;
  paragraphs: string[];
  /** Numbered steps, each with the screens that belong to it. */
  steps: { title: string; text: string; figures: GuidePicture[] }[];
  /** Named points without an order. */
  points: { title: string; text: string }[];
  list: string[];
  table: { head: string[]; rows: string[][] } | null;
  code: CodeSample[];
  /** Screens that belong to the section as a whole, under its text and code. */
  figures: GuidePicture[];
  /** Paragraphs under the list, table, code or screens. */
  after: string[];
};

export type GuideContent = {
  guide: Guide;
  title: string;
  metaTitle: string;
  metaDescription: string;
  summary: string;
  intro: string[];
  takeaways: string[];
  sections: GuideSection[];
  faq: { q: string; a: string }[];
  /** Whether this language has its own text for the guide, or shows the English one. */
  translated: boolean;
  minutes: number;
};

/** "€249" in English as on the homepage; other locales get their own currency format, without cents for whole euros. */
export function priceIn(f: Formatters, cents: number): string {
  if (f.locale === "en") return formatPrice(cents);
  return f.number(cents / 100, { style: "currency", currency: "EUR", minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });
}

/**
 * What a guide may name without writing it down: every price, period and run time comes from the
 * code that enforces it. `bands` is the translator of tiers.bands, where the run times are.
 */
export function guideValues(f: Formatters, bands: Translate): Record<GuideValueName, string | number> {
  const price = (cents: number) => priceIn(f, cents);
  const usually = (tier: PackageTier) => bands(`${durationBand(packagePriceCents(tier)).id}.typical`);
  return {
    quick: price(packagePriceCents("RECON")),
    pentest: price(packagePriceCents("PENTEST")),
    deep: price(packagePriceCents("DEEP")),
    eliteQuick: price(priceForTier("RECON", true)),
    elitePentest: price(priceForTier("PENTEST", true)),
    eliteDeep: price(priceForTier("DEEP", true)),
    // The guides say "you pay at most {cleanFee}", so they quote the highest fee of the
    // packages (Deep: €275 on Flash and €390 on Elite since 2026-12-14): the lower packages pay less.
    cleanFee: price(CLEAN_FEE_CENTS.DEEP),
    eliteCleanFee: price(ELITE_CLEAN_FEE_CENTS.DEEP),
    cleanReview: price(CLEAN_REVIEW_THRESHOLD_CENTS),
    quickTime: usually("RECON"),
    pentestTime: usually("PENTEST"),
    deepTime: usually("DEEP"),
    creditDays: CREDIT_EXPIRY_DAYS,
    proofDays: VERIFICATION_VALID_DAYS,
    codeHours: Math.round(DELIVERY_CODE_TTL_MS / (60 * 60 * 1000)),
    codeMinutes: CODE_TTL_MINUTES,
    reportDays: REPORT_RETENTION_DAYS,
  };
}

function child(node: Messages | string | undefined, key: string): Messages | string | undefined {
  return node && typeof node === "object" ? node[key] : undefined;
}

/** The keys of a numbered list in a message file ("0", "1", ...), in order. */
function numbered(node: Messages | string | undefined): string[] {
  if (!node || typeof node !== "object") return [];
  return Object.keys(node)
    .filter((key) => /^\d+$/.test(key))
    .sort((a, b) => Number(a) - Number(b));
}

const ENGLISH_ITEMS = child(child(englishMessages, "guides"), "items");

/** Whether the English message file has text for this guide. */
export function hasGuideText(guide: Guide): boolean {
  return typeof child(ENGLISH_ITEMS, guide.key) === "object";
}

/** The title and the one-line summary of a guide: what a card shows. `t` is the translator of "guides". */
export function guideCard(guide: Guide, t: Translate, values: Values): { title: string; summary: string } {
  return { title: t(`items.${guide.key}.title`, values), summary: t(`items.${guide.key}.summary`, values) };
}

/** A whole guide. `t` is the translator of "guides" in `locale`, `english` the same for English. */
export function loadGuide(guide: Guide, t: Translate, english: Translate, values: Values, locale: string): GuideContent {
  const shape = child(ENGLISH_ITEMS, guide.key);
  const base = `items.${guide.key}`;
  const text = (key: string) => t(`${base}.${key}`, values);
  const title = text("title");
  // A guide this language has no text for is shown in English, with the English screens.
  const translated = title !== english(`${base}.title`, values);
  const pictures = (figures: GuideFigure[]) =>
    figures.map((figure) => picture(figure, translated ? locale : SCREEN_FALLBACK, (key) => t(key, values))).filter((entry): entry is GuidePicture => entry !== null);
  const list = (node: Messages | string | undefined, path: string) => numbered(node).map((index) => text(`${path}.${index}`));
  const pairs = (node: Messages | string | undefined, path: string) =>
    numbered(node).map((index) => ({ title: text(`${path}.${index}.title`), text: text(`${path}.${index}.text`) }));

  const sectionsShape = child(shape, "sections");
  const sections = numbered(sectionsShape).map((key, index): GuideSection => {
    const section = child(sectionsShape, key);
    const path = `sections.${key}`;
    const table = child(section, "table");
    const englishTitle = child(section, "title");
    const figures = guide.figures?.[index] ?? [];
    const steps = pairs(child(section, "steps"), `${path}.steps`);
    return {
      id: anchorOf(typeof englishTitle === "string" ? englishTitle : "", index),
      title: text(`${path}.title`),
      paragraphs: list(child(section, "p"), `${path}.p`),
      steps: steps.map((step, stepIndex) => ({ ...step, figures: pictures(figures.filter((figure) => figure.step === stepIndex)) })),
      points: pairs(child(section, "points"), `${path}.points`),
      list: list(child(section, "list"), `${path}.list`),
      table: table
        ? {
            head: list(child(table, "head"), `${path}.table.head`),
            rows: numbered(child(table, "rows")).map((row) => list(child(child(table, "rows"), row), `${path}.table.rows.${row}`)),
          }
        : null,
      code: guide.code?.[index] ?? [],
      // A screen whose step does not exist is not lost: it follows the section.
      figures: pictures(figures.filter((figure) => figure.step === undefined || figure.step >= steps.length)),
      after: list(child(section, "after"), `${path}.after`),
    };
  });

  const faqShape = child(shape, "faq");
  const faq = numbered(faqShape).map((index) => ({ q: text(`faq.${index}.q`), a: text(`faq.${index}.a`) }));
  const intro = list(child(shape, "intro"), "intro");
  const takeaways = list(child(shape, "takeaways"), "takeaways");

  const everything = [
    ...intro,
    ...takeaways,
    ...sections.flatMap((section) => [
      section.title,
      ...section.paragraphs,
      ...section.steps.flatMap((step) => [step.title, step.text]),
      ...section.points.flatMap((point) => [point.title, point.text]),
      ...section.list,
      ...(section.table ? [...section.table.head, ...section.table.rows.flat()] : []),
      ...section.after,
    ]),
    ...faq.flatMap((item) => [item.q, item.a]),
  ];
  const words = everything.reduce((sum, part) => sum + plainText(part).split(/\s+/).filter(Boolean).length, 0);

  return {
    guide,
    title,
    metaTitle: text("metaTitle"),
    metaDescription: text("metaDescription"),
    summary: text("summary"),
    intro,
    takeaways,
    sections,
    faq,
    translated,
    minutes: Math.max(1, Math.round(words / 220)),
  };
}
