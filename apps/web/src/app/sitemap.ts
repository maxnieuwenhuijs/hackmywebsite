import type { MetadataRoute } from "next";
import { hasGuideText } from "@/lib/guide-content";
import { GUIDES, GUIDES_PATH, guidePath } from "@/lib/guides";
import { SITE_URL } from "@/lib/site";

// /sitemap.xml: the public pages a search engine should know, and nothing of the portal.
// public/robots.txt points here. A new guide in src/lib/guides.ts is listed by itself.
export default function sitemap(): MetadataRoute.Sitemap {
  const guides = GUIDES.filter(hasGuideText);
  const latest = guides.map((guide) => guide.updated).sort().at(-1);
  return [
    { url: `${SITE_URL}/`, changeFrequency: "weekly", priority: 1 },
    { url: `${SITE_URL}/sample-report`, changeFrequency: "monthly", priority: 0.8 },
    { url: `${SITE_URL}${GUIDES_PATH}`, lastModified: latest, changeFrequency: "weekly", priority: 0.8 },
    ...guides.map((guide) => ({
      url: `${SITE_URL}${guidePath(guide)}`,
      lastModified: guide.updated,
      changeFrequency: "monthly" as const,
      priority: 0.7,
    })),
    { url: `${SITE_URL}/abuse`, changeFrequency: "yearly", priority: 0.3 },
  ];
}
