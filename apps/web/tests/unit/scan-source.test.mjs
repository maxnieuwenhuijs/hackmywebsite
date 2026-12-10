// How a customer reads where our scans come from (src/lib/scan-source.ts).
// tests/api/runs-pages.test.mjs checks the pages that show it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { addressCount, rangeText, scanSourceText } from "../../src/lib/scan-source.ts";

test("one single address is read without the /32, a range keeps its size", () => {
  assert.equal(rangeText("95.211.87.72/32"), "95.211.87.72");
  assert.equal(rangeText(" 95.211.87.72/32 "), "95.211.87.72");
  assert.equal(rangeText("198.18.7.8/29"), "198.18.7.8/29");
});

test("a range says how many addresses it holds", () => {
  assert.equal(addressCount("95.211.87.72/32"), 1);
  assert.equal(addressCount("95.211.87.72"), 1);
  assert.equal(addressCount("198.18.7.8/29"), 8);
  assert.equal(addressCount("198.18.7.0/24"), 256);
  // Not a range at all: never a wild number in a sentence.
  assert.equal(addressCount("198.18.7.0/x"), 1);
  assert.equal(addressCount("198.18.7.0/99"), 1);
});

test("the name comes first and the number stays, because a firewall needs it", () => {
  assert.equal(scanSourceText({ range: "95.211.87.72/32", name: "scan01.hackmywebsite.ai" }), "scan01.hackmywebsite.ai (95.211.87.72)");
  assert.equal(scanSourceText({ range: "95.211.87.72/32", name: null }), "95.211.87.72");
  assert.equal(scanSourceText({ range: "198.18.7.8/29", name: "" }), "198.18.7.8/29");
});
