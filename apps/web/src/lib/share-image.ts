import type { Locale } from "@/i18n/config";

// The picture a link to the site gets on LinkedIn, WhatsApp, Slack and the like: one per language,
// 1200 by 630, in public/og. scripts/make-share-images.mjs draws them from the headline of the
// homepage, and tests/unit/site-assets.test.mjs checks that every language has one of that size.
//
// A page that sets its own openGraph replaces the one of the root layout as a whole, so such a page
// names the picture again: shareImages() is the `images` of both its Open Graph and its Twitter part.

export const SHARE_IMAGE_SIZE = { width: 1200, height: 630 } as const;

/** The address of the picture of one language, from the root of the site. */
export function shareImagePath(locale: Locale): string {
  return `/og/${locale}.png`;
}

/** The `images` of an openGraph or twitter block. `alt` says what the picture shows: the headline on it. */
export function shareImages(locale: Locale, alt: string) {
  return [{ url: shareImagePath(locale), ...SHARE_IMAGE_SIZE, alt, type: "image/png" }];
}
