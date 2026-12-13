// The fonts and the flags are files of our own (public/fonts, public/flags), fetched once by
// scripts/fetch-site-assets.mjs. A visitor's browser asks no other party for them, and the content
// security policy (next.config.ts) lets a page load from this site only.
//
// Both folders carry a version, because the files are cached for a year: a changed file goes into a
// new folder. Raise the version here and in the script together.

/** The folder of the fonts and of fonts.css. */
export const FONTS_URL = "/fonts/v1";

/** The folder of the round flags of the language picker, with the slash the picker puts a file name behind. */
export const FLAGS_URL = "/flags/v1/";

/** The fonts of the first screen: asked for at once, next to the stylesheet that names them. */
export const FIRST_FONTS = ["inter-latin.woff2", "fraunces-latin.woff2", "material-symbols-outlined.woff2"] as const;
