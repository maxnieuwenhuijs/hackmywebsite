// The rules of sealed delivery that need no database: codes, link tokens, storage
// paths, the pepper, and what counts as a valid worker upload or key registration.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import {
  MAX_BUNDLE_BYTES,
  assertStoragePath,
  bundleStorageKey,
  createDeliveryCode,
  createDeliveryId,
  decodeStrictBase64,
  deliveryCodeCandidates,
  deliveryCodeMatches,
  deriveDeliveryToken,
  hashDeliveryCode,
  hashDeliveryToken,
  normalizeDeliveryCode,
  resolveDeliveryPepper,
  resolveStorageKey,
  safeHexEqual,
  validateBundleUpload,
  validateReportKeyFields,
} from "../../src/lib/report-delivery.ts";

const PEPPER = "unit-test-pepper-0123456789";

// ---------------------------------------------------------------------- codes

test("a code is 12 Crockford symbols in three groups, and codes do not repeat", () => {
  const seen = new Set();
  for (let index = 0; index < 3000; index++) {
    const code = createDeliveryCode();
    assert.match(code, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    assert.doesNotMatch(code, /[ILOU]/, "no letter that looks like a digit, and no U");
    seen.add(code);
  }
  assert.equal(seen.size, 3000);
});

test("every symbol of the alphabet is used about equally", () => {
  const counts = new Map();
  for (let index = 0; index < 4000; index++) {
    for (const symbol of createDeliveryCode().replaceAll("-", "")) counts.set(symbol, (counts.get(symbol) || 0) + 1);
  }
  assert.equal(counts.size, 32);
  const expected = (4000 * 12) / 32;
  for (const [symbol, count] of counts) {
    assert.ok(count > expected * 0.8 && count < expected * 1.2, `${symbol} appeared ${count} times, expected about ${expected}`);
  }
});

test("a fixed code is used only when the caller passes one", () => {
  assert.equal(createDeliveryCode({ devCode: " local-code-0001 " }), "LOCAL-CODE-0001");
  assert.notEqual(createDeliveryCode({ devCode: "" }), "");
  assert.match(createDeliveryCode({ devCode: null }), /^.{4}-.{4}-.{4}$/);
});

test("a typed code is forgiven its case, its dashes and its look-alike letters", () => {
  assert.equal(normalizeDeliveryCode("K7QM-3XPD-9RTA"), "K7QM-3XPD-9RTA");
  assert.equal(normalizeDeliveryCode("k7qm3xpd9rta"), "K7QM-3XPD-9RTA");
  assert.equal(normalizeDeliveryCode("  k7qm 3xpd 9rta "), "K7QM-3XPD-9RTA");
  assert.equal(normalizeDeliveryCode("K7QM_3XPD.9RTA"), "K7QM-3XPD-9RTA");
  assert.equal(normalizeDeliveryCode("O0Il-1LoO-0000"), "0011-1100-0000");
});

test("what cannot be one of our codes normalises to null", () => {
  assert.equal(normalizeDeliveryCode(""), null);
  assert.equal(normalizeDeliveryCode("K7QM-3XPD"), null);
  assert.equal(normalizeDeliveryCode("K7QM-3XPD-9RTA-0000"), null);
  assert.equal(normalizeDeliveryCode("K7QM-3XPD-9RTU"), null, "U is not in the alphabet");
});

test("a code matches as typed or as issued, and nothing else", () => {
  const issued = "K7QM-3XPD-90T1";
  const hmac = hashDeliveryCode(issued, PEPPER);
  for (const typed of [issued, "k7qm-3xpd-90t1", "K7QM3XPD90T1", " k7qm 3xpd 9ot1 ", "K7QM-3XPD-9OTI", "k7qm-3xpd-90tl", "K7QM-3XPD-90T1-"]) {
    assert.equal(deliveryCodeMatches(typed, hmac, PEPPER), true, typed);
  }
  for (const typed of ["K7QM-3XPD-90T2", "K7QM-3XPD-90T", "", "7QM-3XPD-90T1K", "K7QM-3XPD-90T1-0"]) {
    assert.equal(deliveryCodeMatches(typed, hmac, PEPPER), false, JSON.stringify(typed));
  }
  assert.equal(deliveryCodeMatches(issued, hmac, `${PEPPER}x`), false, "another pepper gives another hash");
});

test("a code from outside the alphabet still matches exactly as it was issued", () => {
  // Fixtures and the fixed code of a local preview are not Crockford codes.
  const hmac = hashDeliveryCode("TEST-CODE-0001", PEPPER);
  assert.equal(deliveryCodeMatches("test-code-0001", hmac, PEPPER), true);
  assert.deepEqual(deliveryCodeCandidates("test-code-0001"), ["TEST-CODE-0001", "TEST-C0DE-0001"]);
  assert.equal(deliveryCodeMatches("TEST-C0DE-0001", hmac, PEPPER), false);
});

test("the stored value is an HMAC with the pepper, never the code", () => {
  const hmac = hashDeliveryCode("K7QM-3XPD-9RTA", PEPPER);
  assert.match(hmac, /^[0-9a-f]{64}$/);
  assert.equal(hmac, hashDeliveryCode(" k7qm-3xpd-9rta ", PEPPER));
  assert.notEqual(hmac, createHash("sha256").update("K7QM-3XPD-9RTA").digest("hex"));
  assert.notEqual(hmac, hashDeliveryCode("K7QM-3XPD-9RTA", "another-pepper-0123456789"));
});

test("hex comparison refuses anything that is not two equal-length hex strings", () => {
  assert.equal(safeHexEqual("ab12", "ab12"), true);
  assert.equal(safeHexEqual("ab12", "AB12"), true);
  assert.equal(safeHexEqual("ab12", "ab13"), false);
  assert.equal(safeHexEqual("ab1", "ab1"), false, "odd length");
  assert.equal(safeHexEqual("ab12", "ab1234"), false);
  assert.equal(safeHexEqual("zz12", "zz12"), false, "not hex");
  assert.equal(safeHexEqual("", ""), true);
  assert.equal(safeHexEqual(undefined, "ab"), false);
});

// --------------------------------------------------------------- link tokens

test("the link token is derived from the row id and the pepper", () => {
  const id = createDeliveryId();
  assert.match(id, /^dlv_[0-9a-f]{24}$/);
  const token = deriveDeliveryToken(id, PEPPER);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(token, deriveDeliveryToken(id, PEPPER), "the same link every time, so it never has to be stored");
  assert.notEqual(token, deriveDeliveryToken(createDeliveryId(), PEPPER));
  assert.notEqual(token, deriveDeliveryToken(id, "another-pepper-0123456789"));
  assert.equal(hashDeliveryToken(token), createHash("sha256").update(token).digest("hex"));
  assert.ok(!token.includes(id) && !hashDeliveryToken(token).includes(token));
});

// ----------------------------------------------------------------- the pepper

test("a real host refuses to run without a real pepper", () => {
  for (const value of [undefined, "", "   ", "short", "replace-with-long-random", "local-dev-pepper", "changeme"]) {
    assert.throws(() => resolveDeliveryPepper(value, false), /DELIVERY_CODE_PEPPER/, JSON.stringify(value));
  }
  assert.equal(resolveDeliveryPepper("a-long-random-pepper-value", false), "a-long-random-pepper-value");
});

test("a local deployment falls back to the development pepper", () => {
  assert.equal(resolveDeliveryPepper(undefined, true), "local-dev-pepper");
  assert.equal(resolveDeliveryPepper("", true), "local-dev-pepper");
  assert.equal(resolveDeliveryPepper("short", true), "short", "a local value is used as it is, so fixtures keep matching");
  assert.equal(resolveDeliveryPepper("a-long-random-pepper-value", true), "a-long-random-pepper-value");
});

// -------------------------------------------------------------------- storage

const ROOT = path.resolve("data", "unit-reports");

test("a new bundle is stored under a plain file name", () => {
  assert.equal(bundleStorageKey("report_3f2b8c1e-0000-4000-8000-000000000000"), "report_3f2b8c1e-0000-4000-8000-000000000000.bin");
  assert.throws(() => bundleStorageKey("../escape"));
  assert.throws(() => bundleStorageKey("a/b"));
  assert.throws(() => bundleStorageKey(""));
});

test("a relative key resolves inside the storage root", () => {
  assert.equal(resolveStorageKey("report_abc.bin", ROOT), path.join(ROOT, "report_abc.bin"));
});

test("an absolute key from the same root is used as it is", () => {
  const stored = path.join(ROOT, "report_abc.bin");
  assert.equal(resolveStorageKey(stored, ROOT), stored);
});

test("an absolute key from another machine or another root falls back to its file name in this root", () => {
  assert.equal(resolveStorageKey("C:\\old-server\\app\\data\\reports\\report_abc.bin", ROOT), path.join(ROOT, "report_abc.bin"));
  assert.equal(resolveStorageKey("/srv/old/data/reports/report_abc.bin", ROOT), path.join(ROOT, "report_abc.bin"));
  assert.equal(resolveStorageKey(path.resolve("data", "elsewhere", "report_abc.bin"), ROOT), path.join(ROOT, "report_abc.bin"));
});

test("a key can never point outside the storage root", () => {
  for (const key of ["../report_abc.bin", "..\\report_abc.bin", "sub/report_abc.bin", "sub\\report_abc.bin", "..", ".", "", "report\0.bin", "a..b.bin", ".hidden"]) {
    assert.throws(() => resolveStorageKey(key, ROOT), undefined, JSON.stringify(key));
  }
  // An absolute path whose last part is not a plain file name has nothing to fall back to.
  assert.throws(() => resolveStorageKey("/srv/old/..", ROOT));
});

test("assertStoragePath refuses a sibling directory that only shares the prefix", () => {
  assert.equal(assertStoragePath(path.join(ROOT, "report_abc.bin"), ROOT), path.join(ROOT, "report_abc.bin"));
  assert.throws(() => assertStoragePath(`${ROOT}-evil${path.sep}report_abc.bin`, ROOT), /outside/);
  assert.throws(() => assertStoragePath(path.join(ROOT, "..", "secrets.txt"), ROOT), /outside/);
});

// ------------------------------------------------------------ bundle uploads

function upload(overrides = {}, envelopeOverrides = {}) {
  const ciphertext = overrides.bytes ?? randomBytes(600);
  const body = {
    keyId: "rk_0123456789abcdef01234567",
    sha256: createHash("sha256").update(ciphertext).digest("hex"),
    ciphertext: ciphertext.toString("base64"),
    envelope: {
      version: 1,
      alg: "AES-256-GCM",
      keyAlg: "RSA-OAEP-256",
      wrappedKey: randomBytes(384).toString("base64"),
      iv: randomBytes(12).toString("base64"),
      tag: randomBytes(16).toString("base64"),
      filename: "hackmywebsite-report.html",
      contentType: "text/html",
      plaintextSha256: createHash("sha256").update("the report").digest("hex"),
      ...envelopeOverrides,
    },
    ...overrides,
  };
  delete body.bytes;
  return body;
}

test("a well-formed sealed bundle is accepted and comes back clean", () => {
  const body = upload({}, { extraField: "must not be stored", note: { nested: true } });
  const result = validateBundleUpload(body);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.keyId, body.keyId);
  assert.equal(result.sha256, body.sha256);
  assert.ok(Buffer.isBuffer(result.ciphertext) && result.ciphertext.length === 600);
  assert.deepEqual(Object.keys(result.envelope).sort(), ["alg", "contentType", "filename", "iv", "keyAlg", "plaintextSha256", "tag", "version", "wrappedKey"]);
  for (const bits of [256, 512]) {
    assert.equal(validateBundleUpload(upload({}, { wrappedKey: randomBytes(bits).toString("base64") })).ok, true, `${bits * 8}-bit key wrap`);
  }
});

test("an upload that is not a valid encrypted envelope is refused, with the reason", () => {
  const cases = [
    ["not an object", null, /JSON object/],
    ["an array", [], /JSON object/],
    ["no keyId", upload({ keyId: undefined }), /keyId/],
    ["no envelope", upload({ envelope: undefined }), /envelope/],
    ["version 2", upload({}, { version: 2 }), /version/],
    ["version as text", upload({}, { version: "1" }), /version/],
    ["another cipher", upload({}, { alg: "AES-256-CBC" }), /alg/],
    ["another key wrap", upload({}, { keyAlg: "RSA-OAEP" }), /keyAlg/],
    ["wrappedKey in base64url", upload({}, { wrappedKey: randomBytes(384).toString("base64url") }), /wrappedKey/],
    ["wrappedKey of the wrong length", upload({}, { wrappedKey: randomBytes(100).toString("base64") }), /wrappedKey/],
    ["wrappedKey missing", upload({}, { wrappedKey: undefined }), /wrappedKey/],
    ["iv of 16 bytes", upload({}, { iv: randomBytes(16).toString("base64") }), /iv/],
    ["iv with stray characters", upload({}, { iv: "AAAA AAAA AAAA AAAA" }), /iv/],
    ["tag of 12 bytes", upload({}, { tag: randomBytes(12).toString("base64") }), /tag/],
    ["empty plaintextSha256", upload({}, { plaintextSha256: "" }), /plaintextSha256/],
    ["plaintextSha256 in capitals", upload({}, { plaintextSha256: "A".repeat(64) }), /plaintextSha256/],
    ["a path as file name", upload({}, { filename: "../../etc/passwd" }), /filename/],
    ["a file name with a slash", upload({}, { filename: "a/b.html" }), /filename/],
    ["another content type", upload({}, { contentType: "application/zip" }), /contentType/],
    ["no ciphertext", upload({ ciphertext: "" }), /ciphertext/],
    ["ciphertext in base64url", upload({ ciphertext: randomBytes(600).toString("base64url") }), /ciphertext|hash/],
    ["ciphertext with bad padding", upload({ ciphertext: `${randomBytes(600).toString("base64")}=` }), /ciphertext/],
    ["a wrong hash", upload({ sha256: "0".repeat(64) }), /hash mismatch/],
    ["a missing hash", upload({ sha256: undefined }), /hash mismatch/],
    ["too small", upload({ bytes: randomBytes(16) }), /size/],
  ];
  for (const [name, body, reason] of cases) {
    const result = validateBundleUpload(body);
    assert.equal(result.ok, false, `${name} must be refused`);
    assert.match(result.error, reason, `${name}: ${result.error}`);
  }
});

test("readable content posing as ciphertext is refused", () => {
  const html = Buffer.from(`<!doctype html><html><body><h1>Findings</h1>${"<p>SQL injection in /login</p>".repeat(40)}</body></html>`);
  const text = Buffer.from("Finding: the admin panel is open to anyone. ".repeat(30));
  const json = Buffer.from(JSON.stringify({ findings: Array.from({ length: 40 }, (_, index) => ({ title: `Finding ${index}` })) }));
  const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), randomBytes(600)]);
  const zip = Buffer.concat([Buffer.from("PK\u0003\u0004"), randomBytes(600)]);
  for (const [name, bytes] of [["html", html], ["text", text], ["json", json], ["pdf", pdf], ["zip", zip]]) {
    const result = validateBundleUpload(upload({ bytes }));
    assert.equal(result.ok, false, `${name} must be refused`);
    assert.match(result.error, /not encrypted|readable/, `${name}: ${result.error}`);
  }
});

test("real ciphertext is never mistaken for readable content", () => {
  for (let index = 0; index < 2000; index++) {
    const result = validateBundleUpload(upload({ bytes: randomBytes(32 + (index % 200)) }));
    assert.equal(result.ok, true, result.error);
  }
});

test("a bundle above the size limit is refused before it is decoded", () => {
  const huge = "A".repeat(Math.ceil(MAX_BUNDLE_BYTES / 3) * 4 + 8);
  const result = validateBundleUpload(upload({ ciphertext: huge, sha256: "0".repeat(64) }));
  assert.equal(result.ok, false);
  assert.match(result.error, /size/);
});

test("strict base64 means standard alphabet, correct padding, nothing else", () => {
  assert.deepEqual(decodeStrictBase64("aGVsbG8="), Buffer.from("hello"));
  for (const value of ["aGVsbG8", "aGVsbG8==", "aGVs bG8=", "aGVsbG8-", "aGVsbG8_", "", null, 5, "====", "aGVsbG9="]) {
    assert.equal(decodeStrictBase64(value), null, JSON.stringify(value));
  }
});

// ---------------------------------------------------------- key registration

function keyBody(overrides = {}) {
  return {
    publicKeySpki: randomBytes(422).toString("base64"),
    encryptedPrivateKey: JSON.stringify({ iv: randomBytes(12).toString("base64"), ciphertext: randomBytes(1810).toString("base64") }),
    kdfSalt: randomBytes(16).toString("base64"),
    kdfIters: 600_000,
    ...overrides,
  };
}

test("a key registration with sane fields passes the field checks", () => {
  const result = validateReportKeyFields(keyBody({ replace: true, somethingElse: "ignored" }));
  assert.equal(result.ok, true, result.error);
  assert.equal(result.spki.length, 422);
  assert.deepEqual(Object.keys(result.key).sort(), ["encryptedPrivateKey", "kdfIters", "kdfSalt", "publicKeySpki"]);
});

test("a key registration with weak or malformed fields is refused", () => {
  const cases = [
    ["null", null, /Invalid body/],
    ["fewer than 600,000 rounds", keyBody({ kdfIters: 100_000 }), /iterations/],
    ["rounds as text that is not a number", keyBody({ kdfIters: "many" }), /iterations/],
    ["an absurd number of rounds", keyBody({ kdfIters: 50_000_000 }), /iterations/],
    ["a short salt", keyBody({ kdfSalt: randomBytes(8).toString("base64") }), /salt/],
    ["a salt in base64url", keyBody({ kdfSalt: randomBytes(17).toString("base64url") }), /salt/],
    ["a public key in base64url", keyBody({ publicKeySpki: randomBytes(422).toString("base64url") }), /public key/],
    ["a tiny public key", keyBody({ publicKeySpki: randomBytes(64).toString("base64") }), /public key/],
    ["a private key that is not JSON", keyBody({ encryptedPrivateKey: "not json" }), /private key/],
    ["a private key without iv", keyBody({ encryptedPrivateKey: JSON.stringify({ ciphertext: randomBytes(1810).toString("base64") }) }), /private key/],
    ["a private key blob that is too small", keyBody({ encryptedPrivateKey: JSON.stringify({ iv: randomBytes(12).toString("base64"), ciphertext: randomBytes(64).toString("base64") }) }), /private key/],
    ["an oversized private key", keyBody({ encryptedPrivateKey: JSON.stringify({ iv: randomBytes(12).toString("base64"), ciphertext: randomBytes(30_000).toString("base64") }) }), /private key/],
  ];
  for (const [name, body, reason] of cases) {
    const result = validateReportKeyFields(body);
    assert.equal(result.ok, false, `${name} must be refused`);
    assert.match(result.error, reason, `${name}: ${result.error}`);
  }
});
