// Every message a customer can receive outside a page (emails.*, notifications.*, report.*) exists in
// every locale file with exactly the placeholders of English. A missing key would fall back to English
// silently; for these namespaces the translators must see every key, so presence is required here.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse, TYPE } from "@formatjs/icu-messageformat-parser";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../messages");
const read = (file) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));

function flatten(node, trail = "", out = new Map()) {
  for (const [key, value] of Object.entries(node || {})) {
    const p = trail ? `${trail}.${key}` : key;
    if (value && typeof value === "object") flatten(value, p, out);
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

const NAMESPACES = ["emails", "notifications", "report"];
const english = flatten(read("en.json"));
const keys = [...english.keys()].filter((key) => NAMESPACES.includes(key.split(".")[0]));

test("the mail, notification and report namespaces exist in English", () => {
  for (const ns of NAMESPACES) assert.ok(keys.some((key) => key.startsWith(`${ns}.`)), ns);
  assert.ok(english.has("emails.signIn.subject"));
  assert.ok(english.has("emails.layout.about"));
});

for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "en.json")) {
  test(`${file} has every emails/notifications/report key with the English placeholders`, () => {
    const messages = flatten(read(file));
    for (const key of keys) {
      assert.equal(typeof messages.get(key), "string", `${file}: ${key} is missing`);
      assert.deepEqual(argumentsOf(messages.get(key)), argumentsOf(english.get(key)), `${file}: placeholders of ${key}`);
    }
  });
}
