// The authorization statement a customer accepts when a run is queued (contract D7).

import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AUTHORIZATION_VERSION,
  DEEP_AUTHORIZATION,
  RETEST_AUTHORIZATION,
  STANDARD_AUTHORIZATION,
  authorizationStatement,
  retestAuthorizationStatement,
  statementHash,
} from "../../src/lib/authorization.ts";

// The words of each version, by their hash. When the words change, the version must
// change with them and a new line is added here: a stored record is only worth
// something if "version 2026-12-02.1" always means the same text.
const PINNED = {
  "2026-12-02.1": {
    standard: "b9466055221237eb12a8a45b855ae0a704d9a5e7047f435236392d11c3c8a868",
    deep: "675235d8c6ce4a7aa27db9fa00c7ccaf8483c2e2c1c0f04a05d45c80ad9d0d6d",
  },
  // Fixed packages in euros: the package and its price replace the budget cap the customer chose.
  "2026-12-03.1": {
    standard: "0948f55675ac294620c3218b0417d3c0346e6cb2891cef7de019e580225fb72c",
    deep: "675235d8c6ce4a7aa27db9fa00c7ccaf8483c2e2c1c0f04a05d45c80ad9d0d6d",
  },
  // The free retest of a Pentest or a Deep test gets its own words; the other two are unchanged.
  "2026-12-03.2": {
    standard: "0948f55675ac294620c3218b0417d3c0346e6cb2891cef7de019e580225fb72c",
    deep: "675235d8c6ce4a7aa27db9fa00c7ccaf8483c2e2c1c0f04a05d45c80ad9d0d6d",
    retest: "0451ce23ae895507a3fc839ba9c8f093152b4aea995fd68c87f0a3d05822eb4d",
  },
};

test("the statement for Recon and Pentest is the standard clause alone", () => {
  for (const tier of ["RECON", "PENTEST"]) {
    const statement = authorizationStatement(tier);
    assert.equal(statement.version, AUTHORIZATION_VERSION);
    assert.deepEqual(statement.clauses, [STANDARD_AUTHORIZATION]);
    assert.equal(statement.text, STANDARD_AUTHORIZATION);
    assert.equal(statement.aggressive, false);
    assert.equal(statement.hash, createHash("sha256").update(STANDARD_AUTHORIZATION, "utf8").digest("hex"));
  }
});

test("Deep adds the explicit consent for tests that change data, as its own clause", () => {
  const statement = authorizationStatement("DEEP");
  assert.deepEqual(statement.clauses, [STANDARD_AUTHORIZATION, DEEP_AUTHORIZATION]);
  assert.equal(statement.text, `${STANDARD_AUTHORIZATION}\n\n${DEEP_AUTHORIZATION}`);
  assert.equal(statement.aggressive, true);
  assert.equal(statement.hash, statementHash(statement.text));
  assert.notEqual(statement.hash, authorizationStatement("RECON").hash);
});

test("the statement says what it must say", () => {
  assert.match(STANDARD_AUTHORIZATION, /own the selected domain or I am authorized to act for its owner/);
  assert.match(STANDARD_AUTHORIZATION, /I authorize hackmywebsite\.ai/);
  assert.match(STANDARD_AUTHORIZATION, /in the package I selected/);
  assert.match(STANDARD_AUTHORIZATION, /a completed assessment costs that price/);
  assert.match(STANDARD_AUTHORIZATION, /that I cancel while it is running costs the work done, up to that price/);
  assert.doesNotMatch(STANDARD_AUTHORIZATION, /budget cap/, "no budget is chosen any more");
  assert.match(DEEP_AUTHORIZATION, /explicitly consent to tests that change data/);
  for (const text of [STANDARD_AUTHORIZATION, DEEP_AUTHORIZATION, RETEST_AUTHORIZATION]) {
    assert.ok(!text.includes(String.fromCharCode(0x2014)), "no em dash");
    assert.doesNotMatch(text, /\p{Extended_Pictographic}/u, "no emoji");
  }
});

test("a free retest has words of its own: free, nothing held, the one retest of its test, and Deep consent for a Deep retest", () => {
  assert.match(RETEST_AUTHORIZATION, /own the domain of this test or I am authorized to act for its owner/);
  assert.match(RETEST_AUTHORIZATION, /run this free retest against that domain and its www host, in the same package as the test it belongs to/);
  assert.match(RETEST_AUTHORIZATION, /the retest costs nothing and nothing is held for it/);
  assert.match(RETEST_AUTHORIZATION, /it is the one retest included with that test, also when I cancel it or it ends early/);
  const pentest = retestAuthorizationStatement("PENTEST");
  assert.deepEqual(pentest.clauses, [RETEST_AUTHORIZATION]);
  assert.equal(pentest.aggressive, false);
  assert.equal(pentest.version, AUTHORIZATION_VERSION);
  assert.equal(pentest.hash, statementHash(RETEST_AUTHORIZATION));
  const deep = retestAuthorizationStatement("DEEP");
  assert.deepEqual(deep.clauses, [RETEST_AUTHORIZATION, DEEP_AUTHORIZATION]);
  assert.equal(deep.text, `${RETEST_AUTHORIZATION}\n\n${DEEP_AUTHORIZATION}`);
  assert.equal(deep.aggressive, true);
  assert.notEqual(deep.hash, authorizationStatement("DEEP").hash, "a retest is never recorded with the words of a paid test");
});

test("the words of a version never change without a new version", () => {
  const pinned = PINNED[AUTHORIZATION_VERSION];
  assert.ok(pinned, `add the hashes of version ${AUTHORIZATION_VERSION} to PINNED in this test`);
  assert.equal(statementHash(STANDARD_AUTHORIZATION), pinned.standard, "STANDARD_AUTHORIZATION changed: bump AUTHORIZATION_VERSION and pin the new hash");
  assert.equal(statementHash(DEEP_AUTHORIZATION), pinned.deep, "DEEP_AUTHORIZATION changed: bump AUTHORIZATION_VERSION and pin the new hash");
  assert.equal(statementHash(RETEST_AUTHORIZATION), pinned.retest, "RETEST_AUTHORIZATION changed: bump AUTHORIZATION_VERSION and pin the new hash");
});
