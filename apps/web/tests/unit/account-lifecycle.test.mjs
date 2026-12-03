// The account lifecycle of docs/SIMULATION-OPEN-DECISIONS.md without the app: what a change of the
// sign-in address (S3b) decides in pure code. src/lib/email-change-core.ts is loaded directly;
// tests/api/account-lifecycle.test.mjs checks the whole flow against the test stack.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  EMAIL_CHANGE_DAILY_LIMIT,
  EMAIL_CHANGE_LIFETIME_DAYS,
  EMAIL_CHANGE_LINK_HOURS,
  addressChangedSentence,
  cleanConfirmToken,
  hashConfirmToken,
  isoDate,
  newConfirmToken,
  requestIsOpen,
  requestStage,
} from "../../src/lib/email-change-core.ts";
import { maskAddress } from "../../src/lib/email-core.ts";

test("S3b: the old address reads the scenario's sentence, with the new address masked and the day in UTC", () => {
  const sentence = addressChangedSentence({
    maskedNewAddress: maskAddress("max@new.test"),
    at: new Date("2026-12-02T23:30:00Z"),
    abuseAddress: "abuse@hackmywebsite.ai",
  });
  assert.equal(sentence, "The sign-in address of your account was changed to m***@new.test on 2026-12-02. If this was not you, contact abuse@hackmywebsite.ai.");
  assert.equal(isoDate(new Date("2026-12-03T00:00:00Z")), "2026-12-03");
});

test("S3b: a confirmation token is 256 random bits in base64url, only its SHA-256 is stored, and only a well-formed token is looked up", () => {
  const { token, hash } = newConfirmToken();
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(hash, createHash("sha256").update(token).digest("hex"));
  assert.equal(hashConfirmToken(token), hash);
  assert.notEqual(newConfirmToken().token, token, "every token is new");
  assert.equal(cleanConfirmToken(token), token);
  for (const bad of [undefined, null, 42, "", "short", `${token}x`, `${token.slice(0, 42)}!`, [token]]) {
    assert.equal(cleanConfirmToken(bad), null, `refused: ${String(bad)}`);
  }
});

test("S3b: where a request stands: which mailbox it waits for, ready for staff, lapsed, closed", () => {
  const now = new Date("2026-12-03T12:00:00Z");
  const open = { status: "pending", newConfirmedAt: null, oldConfirmedAt: null, expiresAt: new Date(now.getTime() + 60_000) };
  assert.equal(requestStage(open, now), "waiting-both", "logged by staff, nothing confirmed yet");
  assert.equal(requestStage({ ...open, oldConfirmedAt: now }, now), "waiting-new", "asked while signed in: the session proved the old mailbox");
  assert.equal(requestStage({ ...open, newConfirmedAt: now }, now), "waiting-old");
  assert.equal(requestStage({ ...open, status: "ready", newConfirmedAt: now, oldConfirmedAt: now }, now), "ready");
  assert.equal(requestStage({ ...open, status: "ready", expiresAt: now }, now), "lapsed", "a request lapses at its moment, ready or not");
  assert.equal(requestStage({ ...open, status: "applied" }, now), "applied");
  assert.equal(requestStage({ ...open, status: "cancelled" }, now), "cancelled");
  assert.equal(requestIsOpen(open, now), true);
  assert.equal(requestIsOpen({ ...open, status: "applied" }, now), false);
  assert.equal(requestIsOpen({ ...open, expiresAt: now }, now), false);
  assert.deepEqual([EMAIL_CHANGE_LINK_HOURS, EMAIL_CHANGE_LIFETIME_DAYS, EMAIL_CHANGE_DAILY_LIMIT], [24, 7, 3]);
});
