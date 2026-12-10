import type { MetadataRoute } from "next";
import { localePath } from "@/i18n/config";
import { hasGuideText } from "@/lib/guide-content";
import { GUIDES, GUIDES_PATH, guidePath } from "@/lib/guides";
import { languageAddresses, pageLocales } from "@/lib/page-languages";
import { SITE_URL } from "@/lib/site";

type Entry = MetadataRoute.Sitemap[number];

const absolute = (path: string) => `${SITE_URL}${path}`;

/**
 * A page that has an address per language: one entry for every language that has its own text for
 * it, each naming all of them (and x-default), as search engines ask. A language that would only
 * show the English text is not listed (src/lib/page-languages.ts).
 */
function versions(path: string, entry: Omit<Entry, "url" | "alternates">): Entry[] {
  const languages = Object.fromEntries(Object.entries(languageAddresses(path)).map(([language, address]) => [language, absolute(address)]));
  return pageLocales(path).map((locale) => ({ url: absolute(localePath(locale, path)), ...entry, alternates: { languages } }));
}

// /sitemap.xml: the public pages a search engine should know, in every language they exist in,
// and nothing of the portal. public/robots.txt points here. A new guide in src/lib/guides.ts and
// a new translation of one in a message file are listed by themselves.
export default function sitemap(): MetadataRoute.Sitemap {
  const guides = GUIDES.filter(hasGuideText);
  const latest = guides.map((guide) => guide.updated).sort().at(-1);
  return [
    ...versions("/", { changeFrequency: "weekly", priority: 1 }),
    ...versions("/sample-report", { changeFrequency: "monthly", priority: 0.8 }),
    ...versions(GUIDES_PATH, { lastModified: latest, changeFrequency: "weekly", priority: 0.8 }),
    ...guides.flatMap((guide) => versions(guidePath(guide), { lastModified: guide.updated, changeFrequency: "monthly", priority: 0.7 })),
    { url: absolute("/abuse"), changeFrequency: "yearly", priority: 0.3 },
  ];
}
