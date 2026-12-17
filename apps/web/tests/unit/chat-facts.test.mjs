// What the chat knows (src/lib/chat-facts.ts), and the fixed texts of its window (the "chat" part of
// messages/*.json). The facts come from the price list, the homepage, the wallet page and the
// guides: here it shows when one of those no longer gives what the chat reads from it.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";

// The app's files import each other as "@/lib/x", without an extension, and its texts are JSON files.
const src = new URL("../../src/", import.meta.url).href;
register(
  `data:text/javascript,${encodeURIComponent(`
    const SRC = ${JSON.stringify(src)};
    export async function resolve(specifier, context, next) {
      const target = specifier.startsWith("@/") ? SRC + specifier.slice(2) : specifier;
      if (target.endsWith(".json")) {
        const importAttributes = { type: "json" };
        return { ...(await next(target, { ...context, importAttributes })), importAttributes };
      }
      try { return await next(target, context); }
      catch (error) {
        if (/^(\\.|file:)/.test(target) && !/\\.[a-z]+$/i.test(target)) return next(target + ".ts", context);
        throw error;
      }
    }
  `)}`,
  import.meta.url,
);
const { chatFacts, packageNames } = await import("../../src/lib/chat-facts.ts");
const { systemPrompt } = await import("../../src/lib/chat-core.ts");
const { CONTACT_EMAIL, CHAT_PAGES, chatPage } = await import("../../src/lib/chat-shared.ts");
const { PACKAGES, formatPrice } = await import("../../src/lib/packages.ts");
const { COMPANY } = await import("../../src/lib/company.ts");
const { REPORT_RETENTION_DAYS } = await import("../../src/lib/report-delivery.ts");
const { CLEAN_FEE_CENTS, ELITE_CLEAN_FEE_CENTS, MARKUP, MIN_TOPUP_CENTS } = await import("../../src/lib/pricing.ts");

const facts = chatFacts();
const LONG_DASH = String.fromCharCode(0x2014);

// ---------------------------------------------------------------- the facts

test("every price a customer can pay is in the facts", () => {
  const prices = PACKAGES.flatMap(({ tier, priceCents, premium }) => [priceCents, ...(premium ? [premium.priceCents] : []), CLEAN_FEE_CENTS[tier], ELITE_CLEAN_FEE_CENTS[tier]]);
  for (const cents of [...prices, MIN_TOPUP_CENTS]) assert.ok(facts.includes(formatPrice(cents)), formatPrice(cents));
  for (const { name } of PACKAGES) assert.ok(facts.includes(name), name);
});

test("the facts cover what the window says it can answer", () => {
  for (const subject of [/# Packages and prices/, /# Balance, payment and refunds/, /# Permission to test/, /# The account/, /verify domain ownership/i, /passphrase/, /goes back to the card/]) {
    assert.match(facts, subject);
  }
  assert.ok(facts.includes(CONTACT_EMAIL));
});

test("the chat names the one address the site gives a customer", () => {
  // chat-shared.ts is read by the browser, so it writes the address out: this holds it to src/lib/company.ts.
  assert.equal(CONTACT_EMAIL, COMPANY.email);
  for (const other of ["hello@hackmywebsite.ai", "support@hackmywebsite.ai"]) assert.ok(!facts.includes(other), other);
});

test("the facts are whole sentences: no placeholder left open and no text that is missing", () => {
  assert.doesNotMatch(facts, /\{[a-z]\w*\}/i, "an open placeholder");
  assert.doesNotMatch(facts, /\b(?:home|portal|guides|tiers)\.[a-z]\w*\.[a-z]/i, "the name of a text in place of the text");
  assert.doesNotMatch(facts, /\b(?:undefined|null|NaN)\b|\[object /);
  assert.doesNotMatch(facts, /^(?:-|Q:|A:|\d+\.) *$/m, "a point, a question or an answer without words");
});

test("the facts only hold what any visitor may read", () => {
  assert.doesNotMatch(systemPrompt({ facts, locale: "en", customer: null }), /deep\s*seek/i, "whose model it is");
  assert.doesNotMatch(facts, /markup|margin|internal (?:cost|budget)|provider cost/i);
  for (const { priceCents } of PACKAGES) {
    const cap = (priceCents / MARKUP / 100).toFixed(2);
    assert.ok(!facts.includes(cap), `the internal budget ${cap}`);
  }
});

test("every page the facts and the rules name can be linked to", () => {
  const prompt = systemPrompt({ facts, locale: "en", customer: null });
  const links = [...prompt.matchAll(/\]\((\/[^)]*)\)/g)].map(([, path]) => path).filter((path) => path !== "/path");
  assert.ok(links.length > 5);
  for (const path of links) assert.ok(chatPage(path), path);
});

test("every page an answer may link to exists", () => {
  const app = new URL("../../src/app/", import.meta.url);
  // A page, or a route that sends the visitor on (/start hands the chosen package to the order page).
  for (const page of CHAT_PAGES) {
    const found = ["", "(portal)/"].some((group) => ["page.tsx", "route.ts"].some((file) => fs.existsSync(new URL(`${group}${page.slice(1)}/${file}`, app))));
    assert.ok(found, page);
  }
});

test("the facts stay small enough to send along with every question", () => {
  assert.ok(facts.length > 10_000, `${facts.length} characters`);
  assert.ok(facts.length < 60_000, `${facts.length} characters`);
});

test("on risk and on keeping a report the chat says what the legal documents say", () => {
  const legal = (file) => fs.readFileSync(new URL(`../../src/lib/legal/${file}.en.ts`, import.meta.url), "utf8");
  for (const text of [legal("terms"), facts]) assert.match(text, /never without risk/);
  // The report goes after a fixed number of days (the retention job). The statement writes the number out,
  // the chat reads it from the code: here the two are held together.
  assert.match(legal("privacy"), new RegExp(`The report: up to ${REPORT_RETENTION_DAYS} days after the end of the test; after that it is erased automatically\\. You can have it erased earlier`));
  assert.match(facts, new RegExp(`report stays available for ${REPORT_RETENTION_DAYS} days after the end of the test\\. After that it is erased automatically`));
  assert.match(facts, /ask by mail to have it erased earlier/);
  assert.doesNotMatch(facts, /kept until the account is deleted/);
});

test("a package goes by the name that the site gives it in that language", () => {
  assert.deepEqual(packageNames("nl"), [["Quick scan", "Snelle scan"], ["Pentest", "Pentest"], ["Deep", "Deep"]]);
  assert.deepEqual(packageNames("de")[0], ["Quick scan", "Schnellscan"]);
  for (const [english, own] of packageNames("en")) assert.equal(own, english);
});

// ------------------------------------------------------ the texts of the window

const messages = new URL("../../messages/", import.meta.url);
const read = (file) => JSON.parse(fs.readFileSync(new URL(file, messages), "utf8"));
const files = fs.readdirSync(messages).filter((file) => file.endsWith(".json"));

function texts(node, trail = "", out = {}) {
  for (const [key, value] of Object.entries(node)) {
    const at = trail ? `${trail}.${key}` : key;
    if (typeof value === "string") out[at] = value;
    else texts(value, at, out);
  }
  return out;
}

test("the window has all of its texts in every language of the site", () => {
  assert.equal(files.length, 31);
  const keys = Object.keys(texts(read("en.json").chat)).sort();
  for (const file of files) {
    const own = texts(read(file).chat ?? {});
    assert.deepEqual(Object.keys(own).sort(), keys, file);
    for (const [key, text] of Object.entries(own)) {
      assert.ok(text.trim(), `${file}: ${key} is empty`);
      assert.ok(!text.includes(LONG_DASH), `${file}: ${key} has a long dash`);
      assert.doesNotMatch(text, /\p{Extended_Pictographic}/u, `${file}: ${key} has an emoji`);
    }
  }
});

test("the window is translated, not English with another name", () => {
  const english = texts(read("en.json").chat);
  for (const file of files.filter((name) => name !== "en.json")) {
    const own = texts(read(file).chat);
    // A short word can be the same in two languages ("Privacy", "Send"). A sentence cannot.
    for (const [key, text] of Object.entries(english)) {
      if (text.split(" ").length > 2) assert.notEqual(own[key], text, `${file}: ${key}`);
    }
  }
});

test("a question to pick from fits the window's own cap, and every one of them has an icon", () => {
  const source = fs.readFileSync(new URL("../../src/components/chat/chat-window.tsx", import.meta.url), "utf8");
  for (const key of Object.keys(read("en.json").chat.suggest)) assert.match(source, new RegExp(`\\["${key}", "[a-z_]+"\\]`), key);
  for (const file of files) for (const text of Object.values(read(file).chat.suggest)) assert.ok(text.length <= 60, `${file}: ${text}`);
});
