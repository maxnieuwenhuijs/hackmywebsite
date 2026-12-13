// The guides: every guide of src/lib/guides.ts has a complete English text in messages/en.json,
// with a title and description that fit a search result, links that lead somewhere, and only
// placeholders the page can fill in. Every screen a guide shows has its picture in both widths, the
// size the page states for it, and words that describe it. A translation of a guide is whole or absent, and the language
// addresses of the public pages ("/nl/guides/<slug>", src/i18n/config.ts) map onto pages that exist.
// No server and no database: the registry and the address scheme are pure.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse, TYPE } from "@formatjs/icu-messageformat-parser";
import {
  GUIDES,
  GUIDE_KINDS,
  GUIDE_LINK_TARGETS,
  GUIDE_VALUE_NAMES,
  anchorOf,
  figuresOf,
  guideByKey,
  guideBySlug,
  guidePath,
  guidesOfKind,
  linksIn,
  parseInline,
  plainText,
  screenPath,
} from "../../src/lib/guides.ts";
import { DEFAULT_LOCALE, LOCALES, isLocalizedPath, localePath, prefixLocale, splitHref, splitLocalePath } from "../../src/i18n/config.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, "../../messages");
const read = (file) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
const english = read("en.json");
const items = english.guides.items;

function strings(node, trail = "", out = []) {
  for (const [key, value] of Object.entries(node)) {
    const at = trail ? `${trail}.${key}` : key;
    if (typeof value === "string") out.push([at, value]);
    else strings(value, at, out);
  }
  return out;
}

function placeholders(message) {
  const names = new Set();
  const walk = (elements) => {
    for (const el of elements) {
      if (el.type === TYPE.literal || el.type === TYPE.pound) continue;
      if (typeof el.value === "string") names.add(el.value);
      if (el.options) for (const option of Object.values(el.options)) walk(option.value);
    }
  };
  walk(parse(message, { ignoreTag: true }));
  return [...names];
}

const numbered = (node) => (node ? Object.keys(node).filter((key) => /^\d+$/.test(key)) : []);

// ------------------------------------------------------------------- registry

test("every guide has its own key and its own address", () => {
  assert.equal(new Set(GUIDES.map((guide) => guide.key)).size, GUIDES.length);
  assert.equal(new Set(GUIDES.map((guide) => guide.slug)).size, GUIDES.length);
  for (const guide of GUIDES) {
    assert.match(guide.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/, `${guide.key}: the address is lower case words with hyphens`);
    assert.ok(guide.slug.length <= 60, `${guide.key}: a short address`);
    assert.ok(GUIDE_KINDS.includes(guide.kind), `${guide.key}: kind`);
    assert.match(guide.published, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(guide.updated, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(guide.updated >= guide.published, `${guide.key}: updated is not before published`);
    assert.equal(guidePath(guide), `/guides/${guide.slug}`);
    assert.equal(guideBySlug(guide.slug), guide);
    assert.equal(guideByKey(guide.key), guide);
  }
  assert.equal(guideBySlug("no-such-guide"), null);
  assert.equal(guideBySlug(undefined), null);
});

test("every kind has guides, and related guides exist", () => {
  for (const kind of GUIDE_KINDS) assert.ok(guidesOfKind(kind).length >= 2, `${kind} has guides`);
  for (const guide of GUIDES) {
    assert.ok(guide.related.length >= 2, `${guide.key}: related guides`);
    assert.equal(new Set(guide.related).size, guide.related.length, `${guide.key}: no related guide twice`);
    for (const key of guide.related) {
      assert.ok(guideByKey(key), `${guide.key}: related guide ${key} exists`);
      assert.notEqual(key, guide.key, `${guide.key} is not related to itself`);
    }
  }
});

// ----------------------------------------------------------------------- text

test("every guide has a complete English text, and no text is left without a guide", () => {
  assert.deepEqual(Object.keys(items).sort(), GUIDES.map((guide) => guide.key).sort());
  for (const guide of GUIDES) {
    const item = items[guide.key];
    for (const field of ["title", "metaTitle", "metaDescription", "summary"]) {
      assert.equal(typeof item[field], "string", `${guide.key}.${field}`);
      assert.ok(item[field].trim().length > 0, `${guide.key}.${field} is not empty`);
    }
    assert.ok(numbered(item.intro).length >= 2, `${guide.key}: an introduction`);
    assert.ok(numbered(item.takeaways).length >= 3, `${guide.key}: the short version`);
    assert.ok(numbered(item.sections).length >= 4, `${guide.key}: sections`);
    assert.ok(numbered(item.faq).length >= 3, `${guide.key}: questions`);
    for (const index of numbered(item.sections)) {
      const section = item.sections[index];
      assert.equal(typeof section.title, "string", `${guide.key}.sections.${index}.title`);
      const filled = ["p", "steps", "points", "list", "table", "after"].some((part) => section[part]) || guide.code?.[Number(index)];
      assert.ok(filled, `${guide.key}.sections.${index} has content`);
      for (const part of ["steps", "points"]) {
        for (const entry of numbered(section[part])) {
          assert.equal(typeof section[part][entry].title, "string", `${guide.key}.sections.${index}.${part}.${entry}.title`);
          assert.equal(typeof section[part][entry].text, "string", `${guide.key}.sections.${index}.${part}.${entry}.text`);
        }
      }
      if (section.table) {
        const width = numbered(section.table.head).length;
        assert.ok(width >= 2, `${guide.key}.sections.${index}: a table has columns`);
        for (const row of numbered(section.table.rows)) {
          assert.equal(numbered(section.table.rows[row]).length, width, `${guide.key}.sections.${index}: row ${row} has ${width} cells`);
        }
      }
    }
    for (const index of numbered(item.faq)) {
      assert.match(item.faq[index].q, /\?$/, `${guide.key}.faq.${index}.q is a question`);
      assert.ok(item.faq[index].a.length > 20, `${guide.key}.faq.${index}.a`);
    }
  }
});

test("titles and descriptions fit a search result", () => {
  const seenTitles = new Set();
  const seenDescriptions = new Set();
  for (const guide of GUIDES) {
    const item = items[guide.key];
    assert.ok(item.metaTitle.length >= 25 && item.metaTitle.length <= 55, `${guide.key}.metaTitle is ${item.metaTitle.length} characters`);
    assert.ok(
      item.metaDescription.length >= 110 && item.metaDescription.length <= 160,
      `${guide.key}.metaDescription is ${item.metaDescription.length} characters`,
    );
    assert.ok(item.summary.length <= 140, `${guide.key}.summary is one line`);
    // Shown as they are in a search result and on a card: no marks, no placeholders.
    for (const field of ["title", "metaTitle", "metaDescription", "summary"]) {
      assert.equal(plainText(item[field]), item[field], `${guide.key}.${field} carries no marks`);
      assert.deepEqual(placeholders(item[field]), [], `${guide.key}.${field} carries no placeholder`);
    }
    assert.ok(!seenTitles.has(item.metaTitle), `${guide.key}.metaTitle is used once`);
    assert.ok(!seenDescriptions.has(item.metaDescription), `${guide.key}.metaDescription is used once`);
    seenTitles.add(item.metaTitle);
    seenDescriptions.add(item.metaDescription);
  }
  assert.ok(english.guides.metaTitle.length <= 55);
  assert.ok(english.guides.metaDescription.length >= 110 && english.guides.metaDescription.length <= 160);
});

test("a guide only uses placeholders the page fills in", () => {
  for (const [key, message] of strings(items)) {
    for (const name of placeholders(message)) {
      assert.ok(GUIDE_VALUE_NAMES.includes(name), `guides.items.${key}: {${name}} is not a value the page provides`);
    }
  }
});

test("prices, periods and run times are never written into a guide", () => {
  // They come from the code as placeholders, so a guide cannot drift from what the portal sells.
  // The one period that is not ours: the 72 hours the GDPR gives to report a data leak.
  const notOurs = /within 72 hours/g;
  for (const [key, message] of strings(items)) {
    assert.doesNotMatch(message, /[€$]\s?\d/, `guides.items.${key}: an amount is written out`);
    assert.doesNotMatch(message.replace(notOurs, ""), /\b\d+ (minutes|hours|days|working days)\b/, `guides.items.${key}: a period is written out`);
  }
});

test("every link in a guide leads to a page of the site", () => {
  const known = new Set([...GUIDE_LINK_TARGETS, ...GUIDES.map((guide) => guidePath(guide))]);
  let count = 0;
  for (const [key, message] of strings(items)) {
    for (const href of linksIn(message)) {
      count += 1;
      assert.ok(known.has(href.split("#")[0]), `guides.items.${key}: ${href} is not a known page`);
    }
    // A link that the page would not draw as one is a mistake in the text.
    for (const match of message.matchAll(/\]\(([^)]*)\)/g)) {
      assert.ok(linksIn(message).includes(match[1]), `guides.items.${key}: (${match[1]}) is not drawn as a link`);
    }
  }
  assert.ok(count >= GUIDES.length, "the guides point to each other");
  // No guide links to itself, and every guide is linked from the text of another one.
  const linked = new Set();
  for (const guide of GUIDES) {
    for (const [key, message] of strings(items[guide.key])) {
      for (const href of linksIn(message)) {
        assert.notEqual(href, guidePath(guide), `${guide.key}.${key} links to its own page`);
        linked.add(href);
      }
    }
  }
  for (const guide of GUIDES) assert.ok(linked.has(guidePath(guide)), `${guide.key} is linked from another guide`);
});

test("code samples and how-to steps belong to a section that exists", () => {
  for (const guide of GUIDES) {
    const sections = numbered(items[guide.key].sections).length;
    for (const [index, samples] of Object.entries(guide.code ?? {})) {
      assert.ok(Number(index) < sections, `${guide.key}: code for section ${index}`);
      for (const sample of samples) {
        assert.ok(sample.label && sample.code, `${guide.key}: a code sample has a label and code`);
        assert.ok(!sample.code.includes("\t"), `${guide.key}: no tabs in code`);
      }
    }
    if (guide.howToSection !== undefined) {
      const steps = numbered(items[guide.key].sections[guide.howToSection]?.steps);
      assert.ok(steps.length >= 3, `${guide.key}: the how-to section has steps`);
    }
  }
});

test("the examples use example.com and no real verification value", () => {
  for (const guide of GUIDES) {
    for (const sample of Object.values(guide.code ?? {}).flat()) {
      for (const host of sample.code.match(/\b[a-z0-9.-]+\.(com|net|org|ai|nl)\b/g) ?? []) {
        assert.match(host, /(^|\.)example\.com$/, `${guide.key}: ${host} is not an example host`);
      }
    }
  }
});

// --------------------------------------------------------------------- screens
//
// The pictures are made by scripts/capture-guide-screens.mjs, which runs a whole test in the local
// test stack and writes the size of every picture to src/lib/guide-figures.json.

const publicDir = path.join(here, "../../public");
const screenSizes = JSON.parse(fs.readFileSync(path.join(here, "../../src/lib/guide-figures.json"), "utf8"));
const screenNames = [...new Set(GUIDES.flatMap((guide) => figuresOf(guide).map((figure) => figure.name)))].sort();

/** Width and height of a WebP file, from its header. */
function webpSize(file) {
  const buffer = fs.readFileSync(file);
  assert.equal(buffer.toString("ascii", 0, 4), "RIFF", `${file} is a WebP file`);
  const kind = buffer.toString("ascii", 12, 16);
  if (kind === "VP8X") return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
  if (kind === "VP8 ") return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
  const bits = buffer.readUInt32LE(21);
  return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
}

test("the guides show screens, each in a section and a step that exist", () => {
  assert.ok(screenNames.length >= 10, "the guides show screens");
  for (const guide of GUIDES) {
    const sections = items[guide.key].sections;
    for (const [index, figures] of Object.entries(guide.figures ?? {})) {
      assert.ok(sections[index], `${guide.key}: screens for section ${index}`);
      const steps = numbered(sections[index].steps).length;
      const seen = new Set();
      for (const figure of figures) {
        assert.match(figure.name, /^[a-z]+(-[a-z]+)*$/, `${guide.key}: "${figure.name}" is a file name in lower case`);
        assert.ok(!seen.has(figure.name), `${guide.key}: section ${index} shows ${figure.name} once`);
        seen.add(figure.name);
        if (figure.step !== undefined) assert.ok(figure.step < steps, `${guide.key}: ${figure.name} belongs to step ${figure.step} of section ${index}`);
      }
    }
  }
  // The tutorial that walks through a whole test shows a screen in every step.
  const first = guideByKey("firstTest");
  const steps = numbered(items.firstTest.sections[first.howToSection].steps);
  for (const step of steps) {
    assert.ok(first.figures[first.howToSection].some((figure) => figure.step === Number(step)), `firstTest: step ${step} has a screen`);
  }
});

test("every screen has its English picture in both widths, of the size the page states", () => {
  assert.ok(screenSizes.en, "the English screens were made");
  for (const [language, screens] of Object.entries(screenSizes)) {
    assert.ok(LOCALES.includes(language), `${language} is a language of the site`);
    // A language has all the screens or none: a guide never mixes two languages of the portal.
    assert.deepEqual(Object.keys(screens).sort(), screenNames, `the screens of "${language}" are the screens the guides show`);
    for (const name of screenNames) {
      for (const [kind, narrow] of [["desktop", false], ["mobile", true]]) {
        const stated = screens[name][kind];
        assert.ok(stated, `${language}/${name}: the ${kind} size is recorded`);
        const file = path.join(publicDir, screenPath(language, name, narrow));
        assert.ok(fs.existsSync(file), `${screenPath(language, name, narrow)} exists`);
        assert.deepEqual(webpSize(file), stated, `${screenPath(language, name, narrow)} has the recorded size`);
        assert.ok(fs.statSync(file).size < 260 * 1024, `${screenPath(language, name, narrow)} stays light`);
      }
      // Wide enough to stay sharp in the text column, and the narrow one is a phone screen.
      assert.ok(screens[name].desktop.width >= 1100, `${language}/${name} is wide enough`);
      assert.ok(screens[name].mobile.width <= 800, `${language}/${name}-mobile is a narrow screen`);
    }
  }
  // No picture is left behind that no guide shows.
  for (const language of fs.readdirSync(path.join(publicDir, "guide-screens"))) {
    assert.ok(screenSizes[language], `public/guide-screens/${language} has its sizes recorded`);
    for (const file of fs.readdirSync(path.join(publicDir, "guide-screens", language))) {
      assert.ok(screenNames.includes(file.replace(/(-mobile)?\.webp$/, "")), `public/guide-screens/${language}/${file} is shown by a guide`);
    }
  }
});

test("every screen is described in words, and its caption follows the rules of a guide", () => {
  const figures = english.guides.figures;
  assert.deepEqual(Object.keys(figures).sort(), screenNames, "guides.figures names the screens the guides show");
  const known = new Set([...GUIDE_LINK_TARGETS, ...GUIDES.map((guide) => guidePath(guide))]);
  for (const name of screenNames) {
    const { alt, caption } = figures[name];
    assert.ok(alt.length >= 60 && alt.length <= 260, `${name}.alt says what the screen shows (${alt.length} characters)`);
    assert.equal(plainText(alt), alt, `${name}.alt carries no marks`);
    assert.ok(caption.length >= 30 && caption.length <= 170, `${name}.caption is one or two sentences (${caption.length} characters)`);
    for (const message of [alt, caption]) {
      assert.deepEqual(placeholders(message), [], `${name}: no placeholder`);
      assert.doesNotMatch(message, /[€$]\s?\d/, `${name}: an amount is written out`);
      assert.doesNotMatch(message, /\b\d+ (minutes|hours|days|working days)\b/, `${name}: a period is written out`);
      assert.ok(!message.includes("—"), `${name}: em dash`);
    }
    for (const href of linksIn(caption)) assert.ok(known.has(href), `${name}.caption: ${href} is not a known page`);
  }
});

// --------------------------------------------------------------- translations
//
// A language gets its own address for a guide when its file has a title for it that differs from
// English (src/lib/page-languages.ts). So a file translates a guide whole or not at all: a half
// translation would be offered to search engines as a page in that language.

const translations = fs
  .readdirSync(dir)
  .filter((name) => name.endsWith(".json") && name !== "en.json")
  .map((file) => ({ file, locale: file.replace(".json", ""), guides: read(file).guides }))
  .filter((entry) => entry.guides);

const codeIn = (message) => parseInline(message).flatMap((part) => (part.type === "code" ? [part.text] : []));

test("Dutch has every guide and every label of the guides page", () => {
  const dutch = translations.find((entry) => entry.locale === "nl");
  assert.ok(dutch, "nl.json has guides");
  assert.deepEqual(Object.keys(dutch.guides.items).sort(), GUIDES.map((guide) => guide.key).sort());
});

test("a translation of a guide keeps the links and the code of the English text", () => {
  const source = new Map(strings(items));
  for (const { file, guides } of translations) {
    for (const [key, message] of strings(guides.items ?? {})) {
      assert.deepEqual(linksIn(message).sort(), linksIn(source.get(key) ?? "").sort(), `${file}: links of guides.items.${key}`);
      assert.deepEqual(codeIn(message).sort(), codeIn(source.get(key) ?? "").sort(), `${file}: code of guides.items.${key}`);
    }
  }
});

test("a translation of a guide is whole, and counts as a translation", () => {
  const labels = strings({ ...english.guides, items: {} }).map(([key]) => key);
  for (const { file, guides } of translations) {
    // The guides page: all of its labels, and a title of its own for the search result.
    const own = new Map(strings({ ...guides, items: {} }));
    for (const key of labels) assert.ok(own.has(key), `${file}: guides.${key} is missing`);
    assert.notEqual(guides.metaTitle, english.guides.metaTitle, `${file}: guides.metaTitle is still English`);
    assert.ok(guides.metaTitle.length <= 55, `${file}: guides.metaTitle is ${guides.metaTitle.length} characters`);
    assert.ok(
      guides.metaDescription.length >= 110 && guides.metaDescription.length <= 160,
      `${file}: guides.metaDescription is ${guides.metaDescription.length} characters`,
    );

    const seenTitles = new Set();
    const seenDescriptions = new Set();
    for (const [key, item] of Object.entries(guides.items ?? {})) {
      const source = new Map(strings(items[key] ?? {}));
      const translated = new Map(strings(item));
      assert.ok(source.size > 0, `${file}: guides.items.${key} is not a guide`);
      for (const part of source.keys()) assert.ok(translated.has(part), `${file}: guides.items.${key}.${part} is missing`);
      for (const [part, message] of translated) {
        // An empty cell (the corner of a table) stays empty; everything else has words.
        assert.equal(message.trim() === "", source.get(part).trim() === "", `${file}: guides.items.${key}.${part} is empty`);
      }
      assert.notEqual(item.title, items[key].title, `${file}: the title of ${key} is still English, so the guide would not count as translated`);
      assert.ok(item.metaTitle.length >= 25 && item.metaTitle.length <= 55, `${file}: ${key}.metaTitle is ${item.metaTitle.length} characters`);
      assert.ok(
        item.metaDescription.length >= 110 && item.metaDescription.length <= 160,
        `${file}: ${key}.metaDescription is ${item.metaDescription.length} characters`,
      );
      assert.ok(item.summary.length <= 140, `${file}: ${key}.summary is one line`);
      for (const field of ["title", "metaTitle", "metaDescription", "summary"]) {
        assert.equal(plainText(item[field]), item[field], `${file}: ${key}.${field} carries no marks`);
        assert.deepEqual(placeholders(item[field]), [], `${file}: ${key}.${field} carries no placeholder`);
      }
      assert.ok(!seenTitles.has(item.metaTitle), `${file}: ${key}.metaTitle is used once`);
      assert.ok(!seenDescriptions.has(item.metaDescription), `${file}: ${key}.metaDescription is used once`);
      seenTitles.add(item.metaTitle);
      seenDescriptions.add(item.metaDescription);
    }
  }
});

test("a language with its own screens describes them in its own words", () => {
  const source = english.guides.figures;
  for (const language of Object.keys(screenSizes).filter((entry) => entry !== DEFAULT_LOCALE)) {
    const entry = translations.find((candidate) => candidate.locale === language);
    assert.ok(entry?.guides.figures, `${language}.json describes its screens`);
    for (const name of screenNames) {
      for (const field of ["alt", "caption"]) {
        const message = entry.guides.figures[name]?.[field];
        assert.equal(typeof message, "string", `${language}.json: guides.figures.${name}.${field}`);
        assert.notEqual(message, source[name][field], `${language}.json: guides.figures.${name}.${field} is still English`);
        assert.deepEqual(linksIn(message).sort(), linksIn(source[name][field]).sort(), `${language}.json: links of guides.figures.${name}.${field}`);
        assert.ok(!message.includes("—"), `${language}.json: guides.figures.${name}.${field}: em dash`);
      }
    }
  }
});

test("the Dutch guides write no price and no period into the text either", () => {
  const dutch = translations.find((entry) => entry.locale === "nl");
  // The one period that is not ours: the 72 hours the GDPR gives to report a data leak.
  const notOurs = /binnen 72 uur/g;
  for (const [key, message] of strings(dutch.guides.items)) {
    assert.doesNotMatch(message, /[€$]\s?\d/, `nl.json: guides.items.${key}: an amount is written out`);
    assert.doesNotMatch(
      message.replace(notOurs, ""),
      /\b\d+ (minuut|minuten|uur|uren|dag|dagen|werkdagen|week|weken)\b/,
      `nl.json: guides.items.${key}: a period is written out`,
    );
    assert.ok(!message.includes("—"), `nl.json: guides.items.${key}: em dash`);
  }
});

// ------------------------------------------------------------ language addresses

const localized = ["/", "/sample-report", "/guides", ...GUIDES.map((guide) => guidePath(guide))];

test("the homepage, the sample report, the guides page and every guide have language addresses, and nothing else has", () => {
  for (const page of localized) assert.ok(isLocalizedPath(page), page);
  for (const page of ["/start", "/login", "/abuse", "/pricing", "/dashboard", "/admin", "/delivery/abc", "/api/health", "/guides/", "/guides/a/b", "/guides/Upper", "/sample-report/x", ""]) {
    assert.ok(!isLocalizedPath(page), `${page} has no language address`);
  }
});

test("a language address is the language code in front of the page, and English has none", () => {
  assert.equal(localePath("nl", "/"), "/nl");
  assert.equal(localePath("nl", "/sample-report"), "/nl/sample-report");
  assert.equal(localePath("nl", "/guides"), "/nl/guides");
  assert.equal(localePath("nl", guidePath(GUIDES[0])), `/nl/guides/${GUIDES[0].slug}`);
  assert.equal(localePath("nl", "/start"), "/start", "a page without language addresses keeps its address");
  for (const page of localized) {
    assert.equal(localePath(DEFAULT_LOCALE, page), page, `English keeps ${page}`);
    for (const locale of LOCALES.filter((entry) => entry !== DEFAULT_LOCALE)) {
      assert.deepEqual(splitLocalePath(localePath(locale, page)), { locale, path: page }, `${locale} ${page}`);
    }
    assert.deepEqual(splitLocalePath(page), { locale: null, path: page }, `${page} names no language`);
  }
});

test("only a language we offer, in front of a page that has language addresses, is read as one", () => {
  assert.deepEqual(splitLocalePath("/nl"), { locale: "nl", path: "/" });
  assert.deepEqual(splitLocalePath("/nl/"), { locale: "nl", path: "/" });
  // English is read too, so the proxy can send "/en/guides" on to "/guides".
  assert.deepEqual(splitLocalePath("/en/guides"), { locale: "en", path: "/guides" });
  for (const address of ["/nl/login", "/nl/dashboard", "/nl/start", "/nl/abuse", "/nl/admin", "/nl/api/health", "/xx/guides", "/NL/guides", "/nld/guides", "/nl/nl/guides", "/nlguides", "/guides/nl"]) {
    assert.deepEqual(splitLocalePath(address), { locale: null, path: address }, address);
  }
});

test("an address that is not found is answered in the language in front of it", () => {
  // The proxy passes this language to the page that says "not found" (src/proxy.ts).
  for (const address of ["/nl/nothing-here", "/nl/login", "/nl/guides/no-such-guide/x", "/nl"]) assert.equal(prefixLocale(address), "nl", address);
  assert.equal(prefixLocale("/ar/x"), "ar");
  for (const address of ["/", "/login", "/nothing-here", "/xx/guides", "/NL/guides", "/nld/guides", "/nlguides", "/guides/nl", "nl/guides", ""]) {
    assert.equal(prefixLocale(address), null, address);
  }
  // That only works while no page of ours has a language code as its first part: such a page would be shown in that language.
  const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "app");
  const firstParts = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (!entry.isDirectory()) return [];
      // A route group ("(portal)") adds nothing to the address: its folders are first parts themselves.
      return /^\(.*\)$/.test(entry.name) ? firstParts(path.join(dir, entry.name)) : [entry.name];
    });
  const parts = firstParts(app);
  assert.ok(parts.includes("login") && parts.includes("dashboard"), "the folders of the app are read");
  for (const part of parts) assert.ok(!LOCALES.includes(part), `src/app/${part} is the code of a language`);
});

test("a link is split into its page and what follows it", () => {
  assert.deepEqual(splitHref("/guides/x#part"), { path: "/guides/x", rest: "#part" });
  assert.deepEqual(splitHref("/#pricing"), { path: "/", rest: "#pricing" });
  assert.deepEqual(splitHref("/start?premium=1"), { path: "/start", rest: "?premium=1" });
  assert.deepEqual(splitHref("/guides"), { path: "/guides", rest: "" });
});

test("no page of the app is named like a language", () => {
  // "/nl" must always mean Dutch. Route groups such as (portal) add no part to the address.
  const app = path.join(here, "../../src/app");
  const top = (folder) =>
    fs
      .readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => (entry.name.startsWith("(") ? top(path.join(folder, entry.name)) : [entry.name]));
  for (const name of top(app)) assert.ok(!LOCALES.includes(name), `src/app/${name} would hide the language address /${name}`);
});

// --------------------------------------------------------------------- markup

test("inline marks: code, links to our own pages, and nothing else", () => {
  assert.deepEqual(parseInline("Plain text."), [{ type: "text", text: "Plain text." }]);
  assert.deepEqual(parseInline("Add `TXT` here"), [
    { type: "text", text: "Add " },
    { type: "code", text: "TXT" },
    { type: "text", text: " here" },
  ]);
  assert.deepEqual(parseInline("See [the sample](/sample-report)."), [
    { type: "text", text: "See " },
    { type: "link", text: "the sample", href: "/sample-report" },
    { type: "text", text: "." },
  ]);
  assert.equal(plainText("Add `TXT` and read [this](/guides/verify-domain-ownership#method-1)."), "Add TXT and read this.");
  assert.deepEqual(linksIn("[a](/start) and [b](/guides)"), ["/start", "/guides"]);
});

test("a link that leaves the site is never drawn as a link", () => {
  for (const href of ["https://example.com", "//example.com/x", "javascript:alert(1)", "mailto:a@example.com", "/Path?next=x", "/a b"]) {
    const parts = parseInline(`[words](${href})`);
    assert.ok(parts.every((part) => part.type !== "link"), href);
  }
});

test("section anchors come from the title", () => {
  assert.equal(anchorOf("Method 1: DNS record", 0), "method-1-dns-record");
  assert.equal(anchorOf("What it costs, and what if nothing is found", 2), "what-it-costs-and-what-if-nothing-is-found");
  assert.equal(anchorOf("", 3), "section-4");
  const ids = new Set();
  for (const guide of GUIDES) {
    ids.clear();
    for (const index of numbered(items[guide.key].sections)) {
      const id = anchorOf(items[guide.key].sections[index].title, Number(index));
      assert.ok(!ids.has(id), `${guide.key}: the anchor ${id} is used once`);
      assert.notEqual(id, "questions", `${guide.key}: "questions" is the anchor of the questions`);
      ids.add(id);
    }
  }
});
