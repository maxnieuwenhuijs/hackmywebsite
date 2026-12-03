// The rules of scenario S2 (docs/SIMULATION-OPEN-DECISIONS.md, D2 and D3) without the app: how a
// heartbeat's addresses are compared, and what of a request log row may be stored.
// tests/api/worker-egress.test.mjs and tests/api/request-log.test.mjs check the same through HTTP.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REQUEST_LOG_FIELDS,
  canonicalIp,
  cleanRow,
  combineSummary,
  countRows,
  egressVerdict,
  fileState,
  parseRequestLog,
  rowsToJsonl,
} from "../../src/lib/request-log-core.ts";

const RUN = "run_unit_1";
const row = (extra = {}) => ({
  ts: "2026-12-03T10:00:00.000Z",
  method: "GET",
  scheme: "https",
  host: "example.test",
  path: "/",
  status: 200,
  bytes: 10,
  ms: 5,
  ua: "hmw-scanner/1.0",
  runId: RUN,
  ...extra,
});

test("an address has one spelling: IPv4 without leading zeros, IPv6 in lower case, a mapped IPv4 as IPv4", () => {
  assert.equal(canonicalIp("203.0.113.10"), "203.0.113.10");
  assert.equal(canonicalIp(" 203.000.113.010 "), "203.0.113.10");
  assert.equal(canonicalIp("::ffff:203.0.113.10"), "203.0.113.10");
  assert.equal(canonicalIp("2001:DB8::1"), "2001:db8::1");
  for (const value of ["unknown", "", "203.0.113.256", "203.0.113.10, 198.51.100.7", "example.test", null, 12]) {
    assert.equal(canonicalIp(value), null, String(value));
  }
});

test("the portal's measurement decides: a match, a mismatch from either address, or no measurement at all", () => {
  const assigned = "203.0.113.10";
  assert.equal(egressVerdict({ assigned, measured: "203.0.113.10", reported: null }), "match");
  assert.equal(egressVerdict({ assigned, measured: "::ffff:203.0.113.10", reported: "203.0.113.10" }), "match");
  assert.equal(egressVerdict({ assigned, measured: "198.51.100.7", reported: "203.0.113.10" }), "mismatch");
  assert.equal(egressVerdict({ assigned, measured: "203.0.113.10", reported: "198.51.100.7" }), "mismatch", "the worker's own observation counts too");
  assert.equal(egressVerdict({ assigned, measured: null, reported: "198.51.100.7" }), "mismatch");
  assert.equal(egressVerdict({ assigned, measured: null, reported: "203.0.113.10" }), "unmeasured", "the worker's word does not replace the measurement");
  assert.equal(egressVerdict({ assigned, measured: "unknown", reported: null }), "unmeasured");
  assert.equal(egressVerdict({ assigned: null, measured: "127.0.0.1", reported: null }), "unassigned", "the demo worker has no address to compare with");
});

test("a row is cut down to the ten fields: no body, header, cookie or query string survives", () => {
  const cleaned = cleanRow(row({ path: "/login?token=secret#frag", body: "password=secret", headers: { cookie: "secret" }, cookie: "secret", authorization: "Bearer secret", method: "post" }), RUN);
  assert.equal(typeof cleaned, "object");
  assert.deepEqual(Object.keys(cleaned), [...REQUEST_LOG_FIELDS]);
  assert.equal(cleaned.path, "/login");
  assert.equal(cleaned.method, "POST");
  assert.ok(!JSON.stringify(cleaned).includes("secret"));
  assert.ok(!rowsToJsonl([cleaned]).includes("secret"));
});

test("a row that cannot be read is refused with its reason, and so is the whole log", () => {
  for (const [extra, what] of [
    [{ runId: "another" }, "another run"],
    [{ status: "200" }, "a status that is text"],
    [{ status: -1 }, "a negative status"],
    [{ bytes: 1.5 }, "fractional bytes"],
    [{ ts: "yesterday" }, "a time that is not ISO 8601"],
    [{ scheme: "ftp" }, "another scheme"],
    [{ path: "relative" }, "a path without /"],
    [{ host: "two words" }, "a host with a space"],
    [{ ua: "  " }, "no user agent"],
  ]) {
    assert.equal(typeof cleanRow(row(extra), RUN), "string", what);
  }
  const text = `${JSON.stringify(row())}\n${JSON.stringify(row({ status: "x" }))}\n`;
  const parsed = parseRequestLog(text, RUN);
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /^Line 2:/);
  assert.equal(parseRequestLog(`${JSON.stringify(row())}\n{not json\n`, RUN).error, "Line 2 is not JSON.");
  assert.equal(parseRequestLog(undefined, RUN).ok, false);
  assert.equal(parseRequestLog(`${JSON.stringify(row())}\n`.repeat(3), RUN, 2).ok, false, "at most maxRows rows");
  assert.deepEqual(parseRequestLog("", RUN), { ok: true, rows: [] }, "a run that sent nothing has an empty log");
});

test("the summary counts requests, distinct hosts, status classes, bytes and the first and last request, over every attempt", () => {
  const first = countRows([
    cleanRow(row({ ts: "2026-12-03T10:00:02.000Z" }), RUN),
    cleanRow(row({ ts: "2026-12-03T10:00:01.000Z", status: 404, bytes: 9 }), RUN),
    cleanRow(row({ ts: "2026-12-03T10:00:03.000Z", host: "www.example.test", status: 301, bytes: 0 }), RUN),
    cleanRow(row({ ts: "2026-12-03T10:00:04.000Z", status: 0, bytes: 0 }), RUN),
  ]);
  assert.equal(first.requests, 4);
  assert.deepEqual(first.hostNames, ["example.test", "www.example.test"]);
  assert.deepEqual([first.status2xx, first.status3xx, first.status4xx, first.status5xx, first.statusOther], [1, 1, 1, 0, 1]);
  assert.equal(first.bytes, 19);
  assert.equal(first.firstAt, "2026-12-03T10:00:01.000Z");
  assert.equal(first.lastAt, "2026-12-03T10:00:04.000Z");
  const second = countRows([cleanRow(row({ ts: "2026-12-04T09:00:00.000Z", status: 503 }), RUN)]);
  const entry = (attempt, counts, sourceIp) => ({ ...counts, attempt, file: `${RUN}-${attempt}.jsonl`, sha256: "0".repeat(64), fileBytes: 1, sourceIp, uploadedAt: "2026-12-04T09:00:00.000Z", removedAt: null });
  const summary = combineSummary([entry(1, first, "203.0.113.10"), entry(2, second, "203.0.113.11")]);
  assert.equal(summary.requests, 5);
  assert.equal(summary.hosts, 2);
  assert.equal(summary.status5xx, 1);
  assert.equal(summary.lastAt, "2026-12-04T09:00:00.000Z");
  assert.equal(summary.sourceIp, "203.0.113.11", "the newest attempt's measured address");
  assert.deepEqual(summary.sourceIps, ["203.0.113.10", "203.0.113.11"]);
  assert.equal(combineSummary([entry(1, first, null), entry(1, second, null)]).requests, 1, "an attempt that uploads again replaces its entry");
  assert.equal(fileState(summary), "stored");
  assert.equal(fileState({ ...summary, attempts: summary.attempts.map((item) => ({ ...item, file: null })) }), "removed");
  assert.equal(fileState(null), "none");
});
