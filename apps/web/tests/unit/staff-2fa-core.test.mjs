// The building blocks of the staff second factor (S3c): time-based codes as RFC 6238 defines
// them, the encrypted key, the signed pass that binds a passed challenge to one session, and the
// recovery codes that are stored as keyed hashes only.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LOCK_MINUTES,
  MAX_WRONG_CODES,
  PASS_MAX_AGE_MS,
  RECOVERY_CODE_COUNT,
  TOTP_ISSUER,
  base32Decode,
  base32Encode,
  deriveKey,
  groupKey,
  hashRecoveryCode,
  matchTotp,
  newRecoveryCodes,
  newTotpSecret,
  normalizeRecoveryCode,
  normalizeTotpCode,
  openText,
  otpauthUri,
  sealText,
  signPass,
  totpCodeForStep,
  totpStep,
  verifyPass,
} from "../../src/lib/staff-2fa-core.ts";

const RFC_SECRET = Buffer.from("12345678901234567890", "ascii");
const AUTH_SECRET = "unit-test-auth-secret-0123456789abcdef";

test("the decided numbers: 6 digits from the app, 5 wrong codes lock for 15 minutes, 10 recovery codes, a pass lasts 12 hours at most", () => {
  assert.equal(MAX_WRONG_CODES, 5);
  assert.equal(LOCK_MINUTES, 15);
  assert.equal(RECOVERY_CODE_COUNT, 10);
  assert.equal(PASS_MAX_AGE_MS, 12 * 60 * 60 * 1000);
  assert.equal(TOTP_ISSUER, "hackmywebsite.ai");
});

test("HOTP matches the RFC 4226 test values", () => {
  const expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
  expected.forEach((code, counter) => assert.equal(totpCodeForStep(RFC_SECRET, counter), code, `counter ${counter}`));
});

test("TOTP matches the RFC 6238 test values (SHA-1, the last six of the eight digits)", () => {
  const vectors = [
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ];
  for (const [seconds, code] of vectors) assert.equal(totpCodeForStep(RFC_SECRET, totpStep(seconds * 1000)), code, `T=${seconds}`);
});

test("a code is accepted one step either side and no further, and the step it belongs to is returned", () => {
  const now = 1_111_111_111_000;
  const step = totpStep(now);
  assert.equal(matchTotp(RFC_SECRET, totpCodeForStep(RFC_SECRET, step), now), step);
  assert.equal(matchTotp(RFC_SECRET, totpCodeForStep(RFC_SECRET, step - 1), now), step - 1);
  assert.equal(matchTotp(RFC_SECRET, totpCodeForStep(RFC_SECRET, step + 1), now), step + 1);
  assert.equal(matchTotp(RFC_SECRET, totpCodeForStep(RFC_SECRET, step - 2), now), null);
  assert.equal(matchTotp(RFC_SECRET, totpCodeForStep(RFC_SECRET, step + 2), now), null);
  assert.equal(matchTotp(RFC_SECRET, "12345", now), null, "five digits");
  assert.equal(matchTotp(RFC_SECRET, "abcdef", now), null);
});

test("typed codes are cleaned up: spaces are fine, anything but six digits is refused", () => {
  assert.equal(normalizeTotpCode("123456"), "123456");
  assert.equal(normalizeTotpCode(" 123 456 "), "123456");
  assert.equal(normalizeTotpCode("123-456"), "123456");
  for (const bad of ["12345", "1234567", "12a456", "", null, undefined, 123456]) assert.equal(normalizeTotpCode(bad), null, String(bad));
});

test("base32 follows RFC 4648 and reads what people type", () => {
  const vectors = [["", ""], ["f", "MY"], ["fo", "MZXQ"], ["foo", "MZXW6"], ["foob", "MZXW6YQ"], ["fooba", "MZXW6YTB"], ["foobar", "MZXW6YTBOI"]];
  for (const [plain, encoded] of vectors) {
    assert.equal(base32Encode(Buffer.from(plain)), encoded);
    assert.equal(base32Decode(encoded).toString(), plain);
  }
  assert.equal(base32Decode("mzxw 6ytb oi").toString(), "foobar", "lower case and spaces");
  assert.equal(base32Decode("MZXW1"), null, "1 is not in the alphabet");
});

test("a new key is 160 random bits, shown in groups of four, with a setup link for the app", () => {
  const secret = newTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.equal(base32Decode(secret).length, 20);
  assert.notEqual(newTotpSecret(), secret);
  assert.equal(groupKey("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"), "ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567");

  const uri = new URL(otpauthUri(secret, "staff@example.test"));
  assert.equal(uri.protocol, "otpauth:");
  assert.equal(uri.host, "totp");
  assert.equal(decodeURIComponent(uri.pathname), "/hackmywebsite.ai:staff@example.test");
  assert.equal(uri.searchParams.get("secret"), secret);
  assert.equal(uri.searchParams.get("issuer"), "hackmywebsite.ai");
  assert.equal(uri.searchParams.get("algorithm"), "SHA1");
  assert.equal(uri.searchParams.get("digits"), "6");
  assert.equal(uri.searchParams.get("period"), "30");
});

test("the stored key is encrypted and bound to its account: another account, another secret or a changed byte opens nothing", () => {
  const key = deriveKey(AUTH_SECRET, "totp-secret");
  assert.equal(key.length, 32);
  assert.notDeepEqual(key, deriveKey(AUTH_SECRET, "pass"), "every purpose has its own key");
  const sealed = sealText("JBSWY3DPEHPK3PXP", key, "totp:user-a");
  assert.match(sealed, /^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
  assert.ok(!sealed.includes("JBSWY3DPEHPK3PXP"));
  assert.notEqual(sealText("JBSWY3DPEHPK3PXP", key, "totp:user-a"), sealed, "a fresh nonce every time");
  assert.equal(openText(sealed, key, "totp:user-a"), "JBSWY3DPEHPK3PXP");
  assert.equal(openText(sealed, key, "totp:user-b"), null, "moved to another account");
  assert.equal(openText(sealed, deriveKey("another-auth-secret-0123456789", "totp-secret"), "totp:user-a"), null, "another server secret");
  const parts = sealed.split(".");
  const body = Buffer.from(parts[3], "base64url");
  body[0] ^= 1;
  assert.equal(openText([parts[0], parts[1], parts[2], body.toString("base64url")].join("."), key, "totp:user-a"), null, "a changed byte");
  for (const bad of ["", "v2.a.b.c", "nonsense", null, undefined]) assert.equal(openText(bad, key, "totp:user-a"), null, String(bad));
});

test("a passed challenge is good for one session only, until it expires", () => {
  const key = deriveKey(AUTH_SECRET, "pass");
  const now = Date.UTC(2026, 11, 3, 9, 0, 0);
  const signedInAt = now - 60_000;
  const token = signPass({ userId: "user-a", signedInAt, expiresAt: now + 60 * 60_000 }, key);
  assert.equal(verifyPass(token, { userId: "user-a", signedInAt, now }, key), true);
  assert.equal(verifyPass(token, { userId: "user-b", signedInAt, now }, key), false, "another account");
  assert.equal(verifyPass(token, { userId: "user-a", signedInAt: signedInAt + 1, now }, key), false, "another sign-in of the same account");
  assert.equal(verifyPass(token, { userId: "user-a", signedInAt, now: now + 61 * 60_000 }, key), false, "expired");
  assert.equal(verifyPass(token, { userId: "user-a", signedInAt, now }, deriveKey("another-auth-secret-0123456789", "pass")), false, "another server secret");
  assert.equal(verifyPass(`${token.slice(0, -2)}xx`, { userId: "user-a", signedInAt, now }, key), false, "a changed signature");
  const tooLong = signPass({ userId: "user-a", signedInAt, expiresAt: now + PASS_MAX_AGE_MS + 5 * 60_000 }, key);
  assert.equal(verifyPass(tooLong, { userId: "user-a", signedInAt, now }, key), false, "longer than this server ever issues");
  for (const bad of ["", "v1.a.b", null, undefined]) assert.equal(verifyPass(bad, { userId: "user-a", signedInAt, now }, key), false, String(bad));
});

test("recovery codes: ten different ones, typed in any case and spacing, stored as keyed hashes", () => {
  const codes = newRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const code of codes) assert.match(code, /^[a-z2-9]{5}-[a-z2-9]{5}$/);
  assert.ok(codes.every((code) => !/[ilo01]/.test(code)), "no letters that look like digits");

  const normalized = normalizeRecoveryCode(codes[0]);
  assert.equal(normalized, codes[0].replace("-", ""));
  assert.equal(normalizeRecoveryCode(` ${codes[0].toUpperCase().replace("-", " ")} `), normalized);
  for (const bad of ["", "abcd", "abcde-fghj1", "abcde-fghjkl", null]) assert.equal(normalizeRecoveryCode(bad), null, String(bad));

  const key = deriveKey(AUTH_SECRET, "recovery-code");
  const hash = hashRecoveryCode(normalized, key);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hashRecoveryCode(normalized, key), hash, "the same code gives the same hash");
  assert.notEqual(hashRecoveryCode(normalized, deriveKey("another-auth-secret-0123456789", "recovery-code")), hash, "keyed with the server secret");
  assert.ok(!hash.includes(normalized));
});
