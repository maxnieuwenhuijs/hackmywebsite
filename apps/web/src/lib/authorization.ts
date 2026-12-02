import { createHash } from "node:crypto";

// What a customer agrees to when a run is queued (contract D7). The exact words are
// stored with every run in RunAuthorization, together with this version and a hash of
// the words, so staff can show months later what was accepted, by whom and when.
//
// Change a single character of a statement and you must bump AUTHORIZATION_VERSION.
// tests/unit/runs-authorization.test.mjs pins the hash of the current version and
// fails when the words change without a new version.

export const AUTHORIZATION_VERSION = "2026-12-02.1";

/** Accepted for every tier. */
export const STANDARD_AUTHORIZATION =
  "I own the selected domain or I am authorized to act for its owner. I authorize hackmywebsite.ai to run this security assessment against that domain and its www host, at the depth and within the budget cap I selected. I understand that the test traffic comes from the scanner addresses hackmywebsite.ai publishes, and that I pay for the work done, up to the cap, also when I cancel an assessment that is running.";

/** Accepted on top of the standard statement, in its own box, for a Deep run only. */
export const DEEP_AUTHORIZATION =
  "For this Deep assessment I explicitly consent to tests that change data. The agents may create their own test objects on the target, may change only those objects, and must revert them when they are done.";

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
