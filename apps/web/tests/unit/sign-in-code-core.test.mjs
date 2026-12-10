// The 6-digit code in the sign-in mail (owner decision of 10 December 2026): how it is made, read,
// hashed and compared. No app, no database.

import { test } from "node:test";
import assert from "node:assert/strict";
import { SIGN_IN_LIMITS, SIGN_IN_LINK_MINUTES } from "../../src/lib/email-core.ts";
import {
  SIGN_IN_CODES_PER_IP,
  SIGN_IN_CODE_DIGITS,
  SIGN_IN_CODE_LOCK_MINUTES,
  SIGN_IN_CODE_TRIES,
  hashBrowserId,
  hashSignInCode,
  isBrowserId,
  newBrowserId,
  newSignInCode,
  normalizeSignInCode,
  sameHash,
  signInCodeKey,
} from "../../src/lib/sign-in-code-core.ts";

const SECRET = "unit-test-auth-secret-0123456789abcdef";
const CODE_KEY = signInCodeKey(SECRET, "code");
const BROWSER_KEY = signInCodeKey(SECRET, "browser");

test("the decided numbers: six digits, as long as the link, five wrong codes wait for 15 minutes", () => {
  assert.equal(SIGN_IN_CODE_DIGITS, 6);
  assert.equal(SIGN_IN_LINK_MINUTES, 30);
  assert.equal(SIGN_IN_CODE_TRIES, 5);
  assert.equal(SIGN_IN_CODE_LOCK_MINUTES, 15);
  assert.deepEqual(SIGN_IN_CODES_PER_IP, { limit: 20, windowMs: 10 * 60_000 });
  // Every guess needs a mail: ten mails a day, five guesses each, against a million codes.
  const guessesPerDay = SIGN_IN_LIMITS.perAddressDaily.limit * SIGN_IN_CODE_TRIES;
  assert.ok(guessesPerDay / 10 ** SIGN_IN_CODE_DIGITS <= 0.0001, `${guessesPerDay} guesses a day at most`);
});

test("a code is always six digits, and no two in a row are predictable", () => {
  const codes = Array.from({ length: 3000 }, newSignInCode);
  for (const code of codes) assert.match(code, /^\d{6}$/);
  assert.ok(new Set(codes).size > 2900, "hardly any repeats");
  // One in ten codes starts with a zero: they are not dropped.
  const leadingZero = codes.filter((code) => code.startsWith("0")).length;
  assert.ok(leadingZero > 150 && leadingZero < 500, `${leadingZero} of 3000 start with a zero`);
});

test("what people type or paste is read, anything else is refused", () => {
  for (const good of ["012345", " 012345 ", "012 345", "012-345", "01 23 45", "012 345"]) assert.equal(normalizeSignInCode(good), "012345", JSON.stringify(good));
  for (const bad of ["", "12345", "1234567", "12345a", "one234", "１２３４５６", "0".repeat(41), null, undefined, 123456, ["123456"], {}]) {
    assert.equal(normalizeSignInCode(bad), null, String(bad));
  }
});

test("the browser gets a long random id, and only such an id counts as one", () => {
  const ids = Array.from({ length: 50 }, newBrowserId);
  assert.equal(new Set(ids).size, 50);
  for (const id of ids) {
    assert.ok(isBrowserId(id), id);
    assert.equal(Buffer.from(id, "base64url").length, 32, "256 bits");
  }
  for (const bad of ["", "x", "a".repeat(42), "a".repeat(44), `${"a".repeat(42)}=`, `${"a".repeat(42)}\n`, null, undefined, 1]) assert.equal(isBrowserId(bad), false, String(bad));
});

test("what is stored of a code holds the address and the browser, and is worth nothing without the secret", () => {
  const browserHash = hashBrowserId(newBrowserId(), BROWSER_KEY);
  const input = { email: "dana@example.com", browserHash, code: "012345" };
  const stored = hashSignInCode(input, CODE_KEY);
  assert.match(stored, /^[a-f0-9]{64}$/, "fits the column");
  assert.match(browserHash, /^[a-f0-9]{64}$/, "fits the column");
  assert.ok(!stored.includes("012345"));
  assert.equal(hashSignInCode({ ...input }, CODE_KEY), stored, "the same code gives the same hash");

  const others = {
    "another code": hashSignInCode({ ...input, code: "012346" }, CODE_KEY),
    "another address": hashSignInCode({ ...input, email: "eve@example.com" }, CODE_KEY),
    "another browser": hashSignInCode({ ...input, browserHash: hashBrowserId(newBrowserId(), BROWSER_KEY) }, CODE_KEY),
    "another secret": hashSignInCode(input, signInCodeKey(`${SECRET}x`, "code")),
    "the key of another purpose": hashSignInCode(input, BROWSER_KEY),
  };
  for (const [what, hash] of Object.entries(others)) assert.notEqual(hash, stored, what);
});

test("hashes are compared whole, and nothing matches a missing one", () => {
  const hash = hashSignInCode({ email: "a@example.com", browserHash: "b".repeat(64), code: "123456" }, CODE_KEY);
  assert.equal(sameHash(hash, hash), true);
  assert.equal(sameHash(hash, hash.replace(/.$/, (last) => (last === "0" ? "1" : "0"))), false);
  assert.equal(sameHash(hash, hash.slice(0, -1)), false);
  assert.equal(sameHash("", hash), false, "a row without a code");
  assert.equal(sameHash("", ""), false, "and not even an empty one matches an empty one");
});
