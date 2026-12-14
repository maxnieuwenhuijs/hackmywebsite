import type { MetadataRoute } from "next";
import { localePath, type Locale } from "@/i18n/config";
import { guideScreens, hasGuideText } from "@/lib/guide-content";
import { GUIDES, GUIDES_PATH, guidePath } from "@/lib/guides";
import { languageAddresses, pageLocales } from "@/lib/page-languages";
import { SITE_URL } from "@/lib/site";

type Entry = MetadataRoute.Sitemap[number];

const absolute = (path: string) => `${SITE_URL}${path}`;

/**
 * A page that has an address per language: one entry for every language that has its own text for
 * it, each naming all of them (and x-default), as search engines ask. A language that would only
 * show the English text is not listed (src/lib/page-languages.ts). `images` gives the pictures on
 * the page in one language: the screens of a guide differ per language.
 */
function versions(path: string, entry: Omit<Entry, "url" | "alternates" | "images">, images?: (locale: Locale) => string[]): Entry[] {
  const languages = Object.fromEntries(Object.entries(languageAddresses(path)).map(([language, address]) => [language, absolute(address)]));
  return pageLocales(path).map((locale) => {
    const pictures = images?.(locale).map(absolute) ?? [];
    return { url: absolute(localePath(locale, path)), ...entry, alternates: { languages }, ...(pictures.length ? { images: pictures } : {}) };
  });
}

// /sitemap.xml: the public pages a search engine should know, in every language they exist in,
// with the screens a guide shows, and nothing of the portal. public/robots.txt points here. A new guide in src/lib/guides.ts and
// a new translation of one in a message file are listed by themselves.
export default function sitemap(): MetadataRoute.Sitemap {
  const guides = GUIDES.filter(hasGuideText);
  const latest = guides.map((guide) => guide.updated).sort().at(-1);
  return [
    ...versions("/", { changeFrequency: "weekly", priority: 1 }),
    ...versions("/sample-report", { changeFrequency: "monthly", priority: 0.8 }),
    ...versions("/referral", { changeFrequency: "monthly", priority: 0.7 }),
    ...versions(GUIDES_PATH, { lastModified: latest, changeFrequency: "weekly", priority: 0.8 }),
    ...guides.flatMap((guide) =>
      versions(guidePath(guide), { lastModified: guide.updated, changeFrequency: "monthly", priority: 0.7 }, (locale) => guideScreens(guide, locale)),
    ),
    { url: absolute("/abuse"), changeFrequency: "yearly", priority: 0.3 },
  ];
}
