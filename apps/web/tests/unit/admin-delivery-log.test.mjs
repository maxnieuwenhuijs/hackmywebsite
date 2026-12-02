// The delivery access log on the customer page (src/components/admin/delivery-log.ts):
// what happened to the codes of one sealed report, as lines with a time and an address.
// It is built from times, counts and addresses only. No app, no database.

import { test } from "node:test";
import assert from "node:assert/strict";
import { deliveryLog, deliveryLogSummary } from "../../src/components/admin/delivery-log.ts";

const at = (iso) => new Date(iso);
const NOW = at("2026-12-04T12:00:00.000Z");

const event = (kind, iso, ip = null) => ({ kind, ip, createdAt: at(iso) });

/** Three codes of one report: replaced by a reissue, locked by wrong codes, and the current one. */
function codes() {
  return [
    {
      // Issued with the report, opened once, then replaced when staff sent a new code.
      createdAt: at("2026-12-02T10:00:00.000Z"),
      expiresAt: at("2026-12-04T10:00:00.000Z"),
      lockedAt: at("2026-12-02T11:00:00.000Z"),
      events: [event("unlock", "2026-12-02T10:05:00.000Z", "198.51.100.7")],
    },
    {
      // Somebody kept guessing on its link until it locked.
      createdAt: at("2026-12-02T11:00:00.000Z"),
      expiresAt: at("2026-12-04T11:00:00.000Z"),
      lockedAt: at("2026-12-02T11:20:00.000Z"),
      events: [event("wrong_code", "2026-12-02T11:10:00.000Z", "203.0.113.9"), event("locked", "2026-12-02T11:20:00.000Z", "203.0.113.9")],
    },
    {
      // The right code, but the stored file was gone.
      createdAt: at("2026-12-03T09:00:00.000Z"),
      expiresAt: at("2026-12-05T09:00:00.000Z"),
      lockedAt: null,
      events: [event("bundle_missing", "2026-12-03T09:30:00.000Z", "198.51.100.7")],
    },
  ];
}

test("one line per thing that happened to the codes of a report, oldest first, with the address it came from", () => {
  const lines = deliveryLog(codes(), NOW);
  assert.deepEqual(
    lines.map((line) => [line.at.toISOString(), line.kind, line.code, line.text, line.ip]),
    [
      ["2026-12-02T10:00:00.000Z", "issued", 1, "Code 1 issued", null],
      ["2026-12-02T10:05:00.000Z", "opened", 1, "Report opened with code 1", "198.51.100.7"],
      // A tie: the old code stops working at the moment the new one is issued, and is listed first.
      ["2026-12-02T11:00:00.000Z", "replaced", 1, "Code 1 stopped working: a new code was issued", null],
      ["2026-12-02T11:00:00.000Z", "issued", 2, "Code 2 issued", null],
      ["2026-12-02T11:10:00.000Z", "wrong-code", 2, "Wrong code entered on the link of code 2", "203.0.113.9"],
      ["2026-12-02T11:20:00.000Z", "locked", 2, "Code 2 locked after too many wrong codes", "203.0.113.9"],
      ["2026-12-03T09:00:00.000Z", "issued", 3, "Code 3 issued", null],
      ["2026-12-03T09:30:00.000Z", "problem", 3, "Code 3 was correct, but the stored report was not found, nothing was handed out", "198.51.100.7"],
    ],
  );
  assert.ok(!lines.some((line) => line.kind === "replaced" && line.code === 2), "a code locked by wrong codes is not also called replaced");
});

test("the codes may come in any order, and the numbering follows the order they were issued in", () => {
  const ordered = deliveryLog(codes(), NOW);
  const shuffled = deliveryLog([codes()[2], codes()[0], codes()[1]], NOW);
  assert.deepEqual(shuffled, ordered);
});

test("a code that ran out without being replaced is listed as expired at its end", () => {
  const lines = deliveryLog([{ createdAt: at("2026-12-01T08:00:00.000Z"), expiresAt: at("2026-12-03T08:00:00.000Z"), lockedAt: null, events: [] }], NOW);
  assert.deepEqual(
    lines.map((line) => [line.kind, line.at.toISOString(), line.text]),
    [
      ["issued", "2026-12-01T08:00:00.000Z", "Code 1 issued"],
      ["expired", "2026-12-03T08:00:00.000Z", "Code 1 expired"],
    ],
  );
  const live = deliveryLog([{ createdAt: at("2026-12-04T08:00:00.000Z"), expiresAt: at("2026-12-06T08:00:00.000Z"), lockedAt: null, events: [] }], NOW);
  assert.deepEqual(live.map((line) => line.kind), ["issued"], "a code that still works has no end yet");
  assert.deepEqual(deliveryLog([], NOW), []);
});

test("the summary puts the log in one phrase", () => {
  assert.equal(deliveryLogSummary(deliveryLog(codes(), NOW)), "3 codes issued, opened 1 time, 1 wrong code, locked once or more");
  assert.equal(
    deliveryLogSummary(deliveryLog([{ createdAt: at("2026-12-04T08:00:00.000Z"), expiresAt: at("2026-12-06T08:00:00.000Z"), lockedAt: null, events: [] }], NOW)),
    "1 code issued, never opened",
  );
  const often = deliveryLog(
    [
      {
        createdAt: at("2026-12-04T08:00:00.000Z"),
        expiresAt: at("2026-12-06T08:00:00.000Z"),
        lockedAt: null,
        events: [event("unlock", "2026-12-04T08:10:00.000Z"), event("unlock", "2026-12-04T08:20:00.000Z"), event("wrong_code", "2026-12-04T08:15:00.000Z"), event("wrong_code", "2026-12-04T08:16:00.000Z")],
      },
    ],
    NOW,
  );
  assert.equal(deliveryLogSummary(often), "1 code issued, opened 2 times, 2 wrong codes");
});

test("every line is a plain sentence without an em dash", () => {
  for (const line of deliveryLog(codes(), NOW)) {
    assert.match(line.text, /^[A-Z]/, line.text);
    assert.ok(!line.text.includes("—"), line.text);
  }
});
