// How long a sign-in lasts (owner decision of 10 December 2026): the two clocks of a session, and
// what counts as activity. No app, no database.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACTIVITY_STEP_MS,
  CUSTOMER_IDLE_MINUTES,
  CUSTOMER_MAX_HOURS,
  SESSION_COOKIE_SECONDS,
  STAFF_IDLE_MINUTES,
  STAFF_MAX_HOURS,
  isActivity,
  sessionEnd,
  sessionLimits,
  sessionState,
} from "../../src/lib/session-core.ts";
import { PASS_MAX_AGE_MS } from "../../src/lib/staff-2fa-core.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SIGN_IN = Date.UTC(2026, 11, 10, 9, 0, 0);

const customer = (idleSince, signedInAt = SIGN_IN) => ({ staff: false, signedInAt, lastSeenAt: idleSince });
const staff = (idleSince, signedInAt = SIGN_IN) => ({ staff: true, signedInAt, lastSeenAt: idleSince });

test("the decided numbers: a customer 60 minutes and 24 hours, staff 30 minutes and 12 hours", () => {
  assert.equal(CUSTOMER_IDLE_MINUTES, 60);
  assert.equal(CUSTOMER_MAX_HOURS, 24);
  assert.equal(STAFF_IDLE_MINUTES, 30);
  assert.equal(STAFF_MAX_HOURS, 12);
  assert.deepEqual(sessionLimits(false), { idleMs: 60 * MINUTE, maxMs: 24 * HOUR });
  assert.deepEqual(sessionLimits(true), { idleMs: 30 * MINUTE, maxMs: 12 * HOUR });
  assert.equal(SESSION_COOKIE_SECONDS, 24 * 60 * 60, "the cookie lasts as long as the longest sign-in");
  assert.equal(PASS_MAX_AGE_MS, sessionLimits(true).maxMs, "a passed second factor lasts no longer than a staff sign-in");
  assert.ok(ACTIVITY_STEP_MS <= MINUTE, "activity is written down often enough to be fair");
});

test("a session ends after its minutes without activity, to the millisecond", () => {
  assert.equal(sessionState(customer(SIGN_IN), SIGN_IN), "active");
  assert.equal(sessionState(customer(SIGN_IN), SIGN_IN + 60 * MINUTE - 1), "active");
  assert.equal(sessionState(customer(SIGN_IN), SIGN_IN + 60 * MINUTE), "idle");
  assert.equal(sessionState(staff(SIGN_IN), SIGN_IN + 30 * MINUTE - 1), "active");
  assert.equal(sessionState(staff(SIGN_IN), SIGN_IN + 30 * MINUTE), "idle");
});

test("activity starts the first clock again, as often as it takes, until the second one runs out", () => {
  // Busy all day: never more than ten minutes between two signs of life.
  for (const [who, hours] of [[customer, 24], [staff, 12]]) {
    const end = SIGN_IN + hours * HOUR;
    for (let now = SIGN_IN; now < end; now += 10 * MINUTE) assert.equal(sessionState(who(now - 5 * MINUTE), now), "active", new Date(now).toISOString());
    assert.equal(sessionState(who(end - 1000), end - 1), "active");
    assert.equal(sessionState(who(end - 1000), end), "max", "however busy");
    assert.equal(sessionState(who(end + HOUR), end + HOUR), "max", "and activity after the end changes nothing");
  }
});

test("when both clocks have run out, the one that ran out first is the reason", () => {
  // Last seen after an hour, looked at days later.
  assert.equal(sessionState(customer(SIGN_IN + HOUR), SIGN_IN + 72 * HOUR), "idle");
  // Busy until five minutes before the 24 hours were over, looked at days later.
  assert.equal(sessionState(customer(SIGN_IN + 24 * HOUR - 5 * MINUTE), SIGN_IN + 72 * HOUR), "max");
});

test("the end is the nearest of the two clocks", () => {
  assert.deepEqual(sessionEnd(customer(SIGN_IN + HOUR)), { at: SIGN_IN + 2 * HOUR, why: "idle" });
  assert.deepEqual(sessionEnd(customer(SIGN_IN + 23.5 * HOUR)), { at: SIGN_IN + 24 * HOUR, why: "max" });
  assert.deepEqual(sessionEnd(staff(SIGN_IN + HOUR)), { at: SIGN_IN + 1.5 * HOUR, why: "idle" });
  assert.deepEqual(sessionEnd(staff(SIGN_IN + 11.75 * HOUR)), { at: SIGN_IN + 12 * HOUR, why: "max" });
});

test("somebody who becomes staff gets the shorter clocks at once", () => {
  const quiet = { signedInAt: SIGN_IN, lastSeenAt: SIGN_IN };
  const now = SIGN_IN + 45 * MINUTE;
  assert.equal(sessionState({ ...quiet, staff: false }, now), "active");
  assert.equal(sessionState({ ...quiet, staff: true }, now), "idle");
});

test("opening a page and sending a form are activity, what a page fetches by itself is not", () => {
  const headers = (values) => new Headers(values);
  assert.equal(isActivity(headers({ "sec-fetch-dest": "document" })), true, "a page is opened");
  assert.equal(isActivity(headers({ "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" })), true);
  assert.equal(isActivity(headers({ "sec-fetch-dest": "empty", "next-action": "40ab" })), true, "a form of the portal is sent");
  assert.equal(isActivity(headers({})), true, "a client that does not say");

  assert.equal(isActivity(headers({ "sec-fetch-dest": "empty" })), false, "the progress of a running test");
  assert.equal(isActivity(headers({ "sec-fetch-dest": "empty", rsc: "1" })), false, "the refresh of an open page");
  assert.equal(isActivity(headers({ "sec-fetch-dest": "empty", "next-action": "" })), false);
});
