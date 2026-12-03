import { createHash } from "node:crypto";

// What a customer agrees to when a run is queued (contract D7). The exact words are
// stored with every run in RunAuthorization, together with this version and a hash of
// the words, so staff can show months later what was accepted, by whom and when.
//
// Change a single character of a statement and you must bump AUTHORIZATION_VERSION.
// tests/unit/runs-authorization.test.mjs pins the hash of the current version and
// fails when the words change without a new version.

// 2026-12-03.1: fixed packages in euros (packages.ts) replace the budget cap the customer chose.
// 2026-12-03.2: the free retest of a Pentest or a Deep test has a statement of its own (RETEST_AUTHORIZATION).
//               The standard and the Deep statements are unchanged.
export const AUTHORIZATION_VERSION = "2026-12-03.2";

/** Accepted for every tier. */
export const STANDARD_AUTHORIZATION =
  "I own the selected domain or I am authorized to act for its owner. I authorize hackmywebsite.ai to run this security assessment against that domain and its www host, in the package I selected. I understand that the test traffic comes from the scanner addresses hackmywebsite.ai publishes, and that the price of the package is held when the assessment is queued: a completed assessment costs that price, and one that ends early with a partial result or that I cancel while it is running costs the work done, up to that price.";

/** Accepted on top of the standard statement, in its own box, for a Deep run only. */
export const DEEP_AUTHORIZATION =
  "For this Deep assessment I explicitly consent to tests that change data. The agents may create their own test objects on the target, may change only those objects, and must revert them when they are done.";

/**
 * Accepted instead of the standard statement for the free retest of a completed Pentest or Deep test
 * (src/lib/retests.ts). A Deep retest adds the Deep statement in its own box, as a Deep test does.
 */
export const RETEST_AUTHORIZATION =
  "I own the domain of this test or I am authorized to act for its owner. I authorize hackmywebsite.ai to run this free retest against that domain and its www host, in the same package as the test it belongs to. I understand that the test traffic comes from the scanner addresses hackmywebsite.ai publishes, that the retest costs nothing and nothing is held for it, and that it is the one retest included with that test, also when I cancel it or it ends early.";

export type AuthorizationStatement = {
  version: string;
  /** One entry per box the customer ticked. */
  clauses: string[];
  /** The clauses joined with a blank line: this is what is stored and hashed. */
  text: string;
  /** SHA-256 of `text`, hex. */
  hash: string;
  /** True when the statement includes the consent for state-changing tests. */
  aggressive: boolean;
};

export function statementHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function authorizationStatement(tier: "RECON" | "PENTEST" | "DEEP"): AuthorizationStatement {
  const aggressive = tier === "DEEP";
  const clauses = aggressive ? [STANDARD_AUTHORIZATION, DEEP_AUTHORIZATION] : [STANDARD_AUTHORIZATION];
  const text = clauses.join("\n\n");
  return { version: AUTHORIZATION_VERSION, clauses, text, hash: statementHash(text), aggressive };
}

/** The statement of a free retest: the retest clause, and for a Deep test the Deep clause as well. */
export function retestAuthorizationStatement(tier: "RECON" | "PENTEST" | "DEEP"): AuthorizationStatement {
  const aggressive = tier === "DEEP";
  const clauses = aggressive ? [RETEST_AUTHORIZATION, DEEP_AUTHORIZATION] : [RETEST_AUTHORIZATION];
  const text = clauses.join("\n\n");
  return { version: AUTHORIZATION_VERSION, clauses, text, hash: statementHash(text), aggressive };
}
