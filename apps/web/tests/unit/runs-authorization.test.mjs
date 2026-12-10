// The authorization statement a customer accepts when a run is queued (contract D7).

import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as authorization from "../../src/lib/authorization.ts";
import {
  AUTHORIZATION_VERSION,
  DEEP_AUTHORIZATION,
  STANDARD_AUTHORIZATION,
  authorizationStatement,
  statementHash,
} from "../../src/lib/authorization.ts";
import { acceptableUseEn } from "../../src/lib/legal/acceptable-use.en.ts";
import { dataProcessingEn } from "../../src/lib/legal/data-processing.en.ts";
import { termsEn } from "../../src/lib/legal/terms.en.ts";
import { testingAuthorisationEn } from "../../src/lib/legal/testing-authorisation.en.ts";
import { AGREEMENT_VERSION } from "../../src/lib/legal/version.ts";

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
  // The retest ended on 9 December 2026 and its words with it: retest records from before keep them in
  // RunAuthorization.statement, under this hash. The version stays, because the other two did not change.
  "2026-12-03.2": {
    standard: "0948f55675ac294620c3218b0417d3c0346e6cb2891cef7de019e580225fb72c",
    deep: "675235d8c6ce4a7aa27db9fa00c7ccaf8483c2e2c1c0f04a05d45c80ad9d0d6d",
    retest: "0451ce23ae895507a3fc839ba9c8f093152b4aea995fd68c87f0a3d05822eb4d",
  },
  // The standard words also accept version 1.0 of the agreement of /legal and say the order is a business one.
  "2026-12-10.1": {
    standard: "0c3ca2449053ae392c1c0cc538571186879b062b6359936cca49c76545931038",
    deep: "675235d8c6ce4a7aa27db9fa00c7ccaf8483c2e2c1c0f04a05d45c80ad9d0d6d",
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
  for (const text of [STANDARD_AUTHORIZATION, DEEP_AUTHORIZATION]) {
    assert.ok(!text.includes(String.fromCharCode(0x2014)), "no em dash");
    assert.doesNotMatch(text, /\p{Extended_Pictographic}/u, "no emoji");
  }
});

test("the statement accepts the agreement of /legal, by the version and the titles those documents carry", () => {
  assert.ok(
    STANDARD_AUTHORIZATION.includes(`I have read and I accept version ${AGREEMENT_VERSION} of the `),
    "the version in the words is AGREEMENT_VERSION of src/lib/legal/version.ts: change one and change the other",
  );
  for (const document of [termsEn, testingAuthorisationEn, acceptableUseEn, dataProcessingEn]) {
    assert.ok(STANDARD_AUTHORIZATION.includes(document.title), `the statement names "${document.title}" by its title`);
  }
  assert.match(STANDARD_AUTHORIZATION, /for a business or a profession, not as a consumer/);
  assert.match(STANDARD_AUTHORIZATION, /of Nerd B\.V\., the company behind hackmywebsite\.ai/);
  assert.match(STANDARD_AUTHORIZATION, /a security test can disrupt a website/);
  assert.match(STANDARD_AUTHORIZATION, /limit the liability of Nerd B\.V\./);
  assert.match(STANDARD_AUTHORIZATION, /I indemnify Nerd B\.V\. against claims of third parties/);
  // Every tier accepts it: Deep adds its own clause and takes nothing away.
  for (const tier of ["RECON", "PENTEST", "DEEP"]) {
    assert.ok(authorizationStatement(tier).text.includes(`version ${AGREEMENT_VERSION} of the General terms and conditions`), tier);
  }
});

test("no statement offers a free retest any more: the retest words ended with the retest", () => {
  assert.equal(authorization.RETEST_AUTHORIZATION, undefined);
  assert.equal(authorization.retestAuthorizationStatement, undefined);
  for (const tier of ["RECON", "PENTEST", "DEEP"]) {
    assert.doesNotMatch(authorizationStatement(tier).text, /retest/i, `${tier}: the statement names no retest`);
  }
});

test("the words of a version never change without a new version", () => {
  const pinned = PINNED[AUTHORIZATION_VERSION];
  assert.ok(pinned, `add the hashes of version ${AUTHORIZATION_VERSION} to PINNED in this test`);
  assert.equal(statementHash(STANDARD_AUTHORIZATION), pinned.standard, "STANDARD_AUTHORIZATION changed: bump AUTHORIZATION_VERSION and pin the new hash");
  assert.equal(statementHash(DEEP_AUTHORIZATION), pinned.deep, "DEEP_AUTHORIZATION changed: bump AUTHORIZATION_VERSION and pin the new hash");
});
