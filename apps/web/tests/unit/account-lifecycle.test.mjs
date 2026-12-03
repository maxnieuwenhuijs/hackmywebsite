// The account lifecycle of docs/SIMULATION-OPEN-DECISIONS.md without the app: what a change of the
// sign-in address (S3b) and the deletion of an account (S3a) decide in pure code.
// src/lib/email-change-core.ts and src/lib/account-deletion-core.ts are loaded directly;
// tests/api/account-lifecycle.test.mjs checks the whole flows against the test stack.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  COOLING_OFF_DAYS,
  DELETED_TEXT,
  REFUND_MINIMUM_CENTS,
  SECURITY_RETENTION_YEARS,
  TAX_RETENTION_YEARS,
  deletionBlockers,
  deletionDate,
  forfeitReason,
  refundRule,
  retainUntil,
  ruleSentence,
  scheduledSentence,
} from "../../src/lib/account-deletion-core.ts";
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

test("S3a: a deletion is scheduled 7 days ahead, and the page and the mails use the scenario's sentences", () => {
  const asked = new Date("2026-12-02T23:30:00Z");
  assert.equal(COOLING_OFF_DAYS, 7);
  assert.equal(deletionDate(asked).toISOString(), "2026-12-09T23:30:00.000Z");
  assert.equal(scheduledSentence(deletionDate(asked)), "Your account is scheduled for deletion on 2026-12-09. Sign in before then to cancel.");
  assert.equal(DELETED_TEXT, "Your account has been deleted. Invoices are kept for tax law; security logs for two years. Your reports are gone.");
});

test("S3a: the refund rule: purchased credit of at least $50 goes back to the card unless an abuse case is open; otherwise it is forfeited, and the ledger says why", () => {
  assert.equal(REFUND_MINIMUM_CENTS, 5_000);
  assert.deepEqual(refundRule({ refundableCents: 5_000, openAbuseCase: false }), { decision: "refund", why: "refund" }, "exactly $50 goes back");
  assert.deepEqual(refundRule({ refundableCents: 4_999, openAbuseCase: false }), { decision: "forfeit", why: "below-minimum" });
  assert.deepEqual(refundRule({ refundableCents: 25_000, openAbuseCase: true }), { decision: "forfeit", why: "abuse-case" });
  assert.deepEqual(refundRule({ refundableCents: 0, openAbuseCase: false }), { decision: "forfeit", why: "nothing" });
  assert.equal(ruleSentence({ decision: "refund", why: "refund" }, 8_000), "The rule: refund $80.00 to the card. The purchased credit left is at least $50.00 and no abuse case is open.");
  assert.equal(ruleSentence({ decision: "forfeit", why: "below-minimum" }, 3_000), "The rule: forfeit $30.00. The purchased credit left is below $50.00.");
  assert.equal(ruleSentence({ decision: "forfeit", why: "abuse-case" }, 1_250_000), "The rule: forfeit $12,500.00. An abuse case is open for this account.");
  assert.match(forfeitReason({ decision: "forfeit", why: "below-minimum", override: false }), /^Forfeited when the account was deleted: the purchased credit left was below \$50\.00$/);
  assert.match(forfeitReason({ decision: "forfeit", why: "abuse-case", override: false }), /an abuse case was open/);
  assert.match(forfeitReason({ decision: "forfeit", why: null, override: true, staffReason: "The owner decided so" }), /: The owner decided so$/);
  assert.match(forfeitReason({ decision: "refund", why: "refund", override: false }), /credit that was not bought is not refunded/, "after a refund only credit that was not bought is left");
});

test("S3a: what holds a deletion back, and how long the kept records stay", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const ready = { now, scheduledFor: new Date("2026-12-09T12:00:00Z"), openRuns: 0, openAbuseCase: false, verified: true, decision: "forfeit", pendingApprovals: 0, pendingRefunds: 0, purchasedLeftCents: 0 };
  assert.deepEqual(deletionBlockers(ready), [], "due, checked, decided: nothing holds it back");
  assert.deepEqual(deletionBlockers({ ...ready, scheduledFor: new Date("2026-12-11T00:00:00Z") }), ["not-due"]);
  assert.deepEqual(deletionBlockers({ ...ready, openRuns: 1, openAbuseCase: true }), ["open-runs", "abuse-case"], "never during an open run or an abuse case");
  assert.deepEqual(deletionBlockers({ ...ready, verified: false, decision: null }), ["not-verified", "no-decision"]);
  assert.deepEqual(deletionBlockers({ ...ready, decision: "refund", pendingApprovals: 1, purchasedLeftCents: 25_000 }), ["approval"], "a refund above $100 waits for the second admin");
  assert.deepEqual(deletionBlockers({ ...ready, decision: "refund", pendingRefunds: 1, purchasedLeftCents: 0 }), ["refund-pending"]);
  assert.deepEqual(deletionBlockers({ ...ready, decision: "refund", purchasedLeftCents: 8_000 }), ["refund-left"], "a refund that did not go through needs a new decision");
  assert.deepEqual(deletionBlockers({ ...ready, decision: "forfeit", purchasedLeftCents: 3_000 }), [], "forfeited credit leaves at the deletion itself");
  const at = new Date("2026-12-10T12:00:00Z");
  assert.deepEqual([TAX_RETENTION_YEARS, SECURITY_RETENTION_YEARS], [7, 2]);
  assert.equal(retainUntil(at, TAX_RETENTION_YEARS).toISOString(), "2033-12-10T12:00:00.000Z");
  assert.equal(retainUntil(at, SECURITY_RETENTION_YEARS).toISOString(), "2028-12-10T12:00:00.000Z");
});
