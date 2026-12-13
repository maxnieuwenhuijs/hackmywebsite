// Fetches the fonts and the flags the site serves from its own address, so a visitor's browser asks
// no other party for them:
//
//   public/fonts/v1/   the text fonts, the icon font, fonts.css and the licences
//   public/flags/v1/   one round flag per language of the picker, and the licence
//
// Run it by hand when a font, a weight or a language is added:
//
//   node scripts/fetch-site-assets.mjs
//
// The files are served with a cache time of a year (next.config.ts), so a change to any of them
// goes into a new folder: raise VERSION here, and FONTS_URL and FLAGS_URL in src/lib/site-assets.ts.
// tests/unit/site-assets.test.mjs checks that what the stylesheet and the picker name is on disk.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "v1";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FONTS_DIR = path.join(ROOT, "public", "fonts", VERSION);
const FLAGS_DIR = path.join(ROOT, "public", "flags", VERSION);

// Google's stylesheet differs per browser. A current Chrome gets woff2 files, one per script.
const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const TEXT_FONTS =
  "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Fraunces:wght@400;500;600;700&family=Reddit+Sans:ital,wght@0,400;0,500;1,400;1,500&family=Fira+Sans:wght@400;500;600&display=swap";
// The icons are always drawn at one setting (globals.css: no fill, weight 400, grade 0, size 24), so
// the file of that one setting is enough: a twelfth of the file with every setting.
const ICON_FONT = "https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@24,400,0,0&display=block";
const ICON_FAMILY = "Material Symbols Outlined";

const LICENCES = [
  ["LICENSE-inter.txt", "https://raw.githubusercontent.com/google/fonts/main/ofl/inter/OFL.txt"],
  ["LICENSE-fraunces.txt", "https://raw.githubusercontent.com/google/fonts/main/ofl/fraunces/OFL.txt"],
  ["LICENSE-reddit-sans.txt", "https://raw.githubusercontent.com/google/fonts/main/ofl/redditsans/OFL.txt"],
  ["LICENSE-fira-sans.txt", "https://raw.githubusercontent.com/google/fonts/main/ofl/firasans/OFL.txt"],
  ["LICENSE-material-symbols.txt", "https://raw.githubusercontent.com/google/material-design-icons/master/LICENSE"],
];
const FLAGS_SOURCE = "https://react-circle-flags.pages.dev/";
const FLAGS_LICENCE = "https://raw.githubusercontent.com/HatScripts/circle-flags/gh-pages/LICENSE.md";

async function get(url, as = "text") {
  const response = await fetch(url, { headers: { "user-agent": BROWSER }, signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return as === "bytes" ? Buffer.from(await response.arrayBuffer()) : response.text();
}

/** Every @font-face of a Google stylesheet: { subset, family, style, weight, url, range }. */
function faces(css) {
  const found = [];
  for (const match of css.matchAll(/\/\* ([a-z0-9-]+) \*\/\s*@font-face\s*\{([^}]+)\}/g)) {
    const body = match[2];
    const value = (name) => new RegExp(`${name}:\\s*([^;]+);`).exec(body)?.[1].trim() ?? "";
    found.push({
      subset: match[1],
      family: value("font-family").replace(/['"]/g, ""),
      style: value("font-style"),
      weight: value("font-weight"),
      url: /url\((https:\/\/fonts\.gstatic\.com\/[^)]+\.woff2)\)/.exec(body)?.[1] ?? "",
      range: value("unicode-range"),
    });
  }
  return found;
}

const slug = (family) => family.toLowerCase().replace(/[^a-z0-9]+/g, "-");

async function fonts() {
  await mkdir(FONTS_DIR, { recursive: true });
  const text = faces(await get(TEXT_FONTS));
  const icon = faces(await get(ICON_FONT));
  if (text.length === 0 || icon.length !== 1 || [...text, ...icon].some((face) => !face.url)) throw new Error("Google's stylesheet is not what this script reads");

  // One file may hold several weights (a variable font): then Google names it once per weight.
  const byUrl = new Map();
  for (const face of text) {
    const entry = byUrl.get(face.url) ?? { ...face, weights: [] };
    entry.weights.push(Number(face.weight));
    byUrl.set(face.url, entry);
  }

  const rules = [];
  let bytes = 0;
  for (const entry of byUrl.values()) {
    const variable = entry.weights.length > 1;
    const name = `${slug(entry.family)}${entry.style === "italic" ? "-italic" : ""}${variable ? "" : `-${entry.weights[0]}`}-${entry.subset}.woff2`;
    const file = await get(entry.url, "bytes");
    bytes += file.length;
    await writeFile(path.join(FONTS_DIR, name), file);
    const weight = variable ? `${Math.min(...entry.weights)} ${Math.max(...entry.weights)}` : String(entry.weights[0]);
    rules.push(
      `/* ${entry.family}, ${entry.subset} */\n@font-face {\n  font-family: "${entry.family}";\n  font-style: ${entry.style};\n  font-weight: ${weight};\n  font-display: swap;\n  src: url(/fonts/${VERSION}/${name}) format("woff2");\n  unicode-range: ${entry.range};\n}`,
    );
  }

  const iconName = `${slug(ICON_FAMILY)}.woff2`;
  const iconFile = await get(icon[0].url, "bytes");
  bytes += iconFile.length;
  await writeFile(path.join(FONTS_DIR, iconName), iconFile);
  // "block": the name of an icon ("arrow_forward") is never shown as text while the font is on its way.
  rules.push(
    `/* ${ICON_FAMILY}: the icons, at the one setting the site draws them in */\n@font-face {\n  font-family: "${ICON_FAMILY}";\n  font-style: normal;\n  font-weight: 400;\n  font-display: block;\n  src: url(/fonts/${VERSION}/${iconName}) format("woff2");\n}`,
    `.material-symbols-outlined {\n  font-family: "${ICON_FAMILY}";\n  font-weight: normal;\n  font-style: normal;\n  font-size: 24px;\n  line-height: 1;\n  letter-spacing: normal;\n  text-transform: none;\n  display: inline-block;\n  white-space: nowrap;\n  word-wrap: normal;\n  direction: ltr;\n  -webkit-font-feature-settings: "liga";\n  font-feature-settings: "liga";\n  -webkit-font-smoothing: antialiased;\n}`,
  );

  const header = `/* The fonts of hackmywebsite.ai, served from our own address. Made by scripts/fetch-site-assets.mjs: do not edit by hand.\n   Licences: the LICENSE-*.txt files in this folder. */\n`;
  await writeFile(path.join(FONTS_DIR, "fonts.css"), `${header}${rules.join("\n")}\n`);

  for (const [name, url] of LICENCES) await writeFile(path.join(FONTS_DIR, name), await get(url));
  console.log(`fonts: ${byUrl.size + 1} files, ${Math.round(bytes / 1024)} kB, in ${path.relative(ROOT, FONTS_DIR)}`);
}

async function flags() {
  await mkdir(FLAGS_DIR, { recursive: true });
  const config = await readFile(path.join(ROOT, "src", "i18n", "config.ts"), "utf8");
  const codes = [...new Set([...config.matchAll(/flag: "([a-z-]+)"/g)].map((match) => match[1]))];
  if (codes.length === 0) throw new Error("No flags found in src/i18n/config.ts");
  for (const code of codes) {
    const svg = await get(`${FLAGS_SOURCE}${code}.svg`);
    // A picture and nothing else: no script, no handler, no address of another site.
    if (!/^\s*<svg[\s>]/.test(svg) || /<script|\son[a-z]+\s*=|href\s*=\s*["']\s*(?:https?:|\/\/|javascript:)/i.test(svg)) throw new Error(`${code}.svg is not a plain picture`);
    await writeFile(path.join(FLAGS_DIR, `${code}.svg`), svg);
  }
  await writeFile(path.join(FLAGS_DIR, "LICENSE.txt"), await get(FLAGS_LICENCE));
  console.log(`flags: ${codes.length} files, in ${path.relative(ROOT, FLAGS_DIR)}`);
}

await fonts();
await flags();
