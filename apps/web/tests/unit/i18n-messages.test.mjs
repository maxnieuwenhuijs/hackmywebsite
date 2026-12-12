// Every locale file of messages/ may only hold keys that exist in en.json, with the same ICU
// placeholders, and every message must parse. A key that is missing falls back to English, which is
// fine for the staff console and the guides. The texts a customer reads are translated in every language.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse, TYPE } from "@formatjs/icu-messageformat-parser";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../messages");
const read = (file) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));

function flatten(node, trail = "", out = new Map()) {
  for (const [key, value] of Object.entries(node)) {
    const p = trail ? `${trail}.${key}` : key;
    if (typeof value === "string") out.set(p, value);
    else if (value && typeof value === "object") flatten(value, p, out);
    else out.set(p, value);
  }
  return out;
}

function argumentsOf(message) {
  const names = new Set();
  const walk = (elements) => {
    for (const el of elements) {
      if (el.type === TYPE.literal || el.type === TYPE.pound) continue;
      if ("value" in el && typeof el.value === "string") names.add(el.value);
      if (el.options) for (const option of Object.values(el.options)) walk(option.value);
      if (el.children) walk(el.children);
    }
  };
  walk(parse(message, { ignoreTag: true }));
  return [...names].sort();
}

/** How many plain words a message holds. Placeholders, addresses, paths and marks are not words. */
function wordsIn(message) {
  let text = "";
  const walk = (elements) => {
    for (const el of elements) {
      text += el.type === TYPE.literal ? el.value : " ";
      if (el.options) for (const option of Object.values(el.options)) walk(option.value);
      if (el.children) walk(el.children);
    }
  };
  walk(parse(message, { ignoreTag: true }));
  return text.split(/\s+/).filter((word) => /^[(“"]?\p{L}[\p{L}'’-]*[)”".,:;!?]*$/u.test(word)).length;
}

/** The staff console is English, and a guide is until it is translated. */
const staysEnglish = (key) => /^(admin|guides)\./.test(key);

const english = flatten(read("en.json"));
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));

test("there are 31 locale files, English among them", () => {
  assert.equal(files.length, 31);
  assert.ok(files.includes("en.json"));
});

test("English messages are strings that parse, without em dash or emoji", () => {
  for (const [key, message] of english) {
    assert.equal(typeof message, "string", key);
    assert.doesNotThrow(() => argumentsOf(message), key);
    assert.ok(!message.includes("—"), `em dash in ${key}`);
    assert.ok(!/\p{Extended_Pictographic}/u.test(message), `emoji in ${key}`);
  }
});

test("a text that names our address names the one a customer is given", () => {
  // src/lib/company.ts: one address for contact. A text that writes another one out sends mail to a box nobody reads.
  for (const file of files) {
    for (const [key, message] of flatten(read(file))) {
      for (const address of String(message).match(/[\w.-]+@hackmywebsite\.ai/g) ?? []) assert.equal(address, "info@hackmywebsite.ai", `${file}: ${key}`);
    }
  }
});

for (const file of files.filter((f) => f !== "en.json")) {
  test(`${file} has only English keys, with the same placeholders`, () => {
    for (const [key, message] of flatten(read(file))) {
      assert.ok(english.has(key), `${file}: ${key} is not in en.json`);
      assert.equal(typeof message, "string", `${file}: ${key}`);
      assert.deepEqual(argumentsOf(message), argumentsOf(english.get(key)), `${file}: placeholders of ${key}`);
    }
  });

  // One or two words can be the same in both languages ("Pentest", "Meta tag"), a sentence cannot.
  test(`${file} leaves no customer text in English`, () => {
    const texts = flatten(read(file));
    const left = [...english]
      .filter(([key, message]) => !staysEnglish(key) && wordsIn(message) >= 3 && (texts.get(key) ?? message) === message)
      .map(([key]) => key);
    assert.deepEqual(left, []);
  });
}
