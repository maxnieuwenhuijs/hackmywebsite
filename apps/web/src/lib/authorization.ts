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
// The free retest ended on 9 December 2026 (src/lib/retests.ts), and its statement with it: no new record carries
// it. The standard and the Deep statements did not change, so the version stays. The retest records from before
// keep their own words in RunAuthorization.statement.
// 2026-12-10.1: the standard statement also accepts the agreement of /legal (src/lib/legal): the general terms and
//               conditions, the testing authorisation, the acceptable use policy and the data processing agreement,
//               by their version (AGREEMENT_VERSION in src/lib/legal/version.ts), and says the order is a business
//               one. The Deep statement is unchanged.
// 2026-12-11.1: the words are the same, and from this version on the customer reads and accepts them in the language of
//               the site: messages/<locale>.json, portal.newTest.statement. The English below is the source of those
//               translations. A record keeps the words the customer read, in that language.
// 2026-12-15.1: the data processing agreement is version 1.1 and says the report and its findings are erased 90 days
//               after the test. The standard statement names version 1.1 of the agreement; the Deep statement is unchanged.
//               The 1.0 words stay readable for records accepted under version 2026-12-11.1.
export const AUTHORIZATION_VERSION = "2026-12-15.1";

/**
 * Accepted for every tier. Its last three sentences tie the order to the agreement of /legal: the four documents
 * are named by the titles of their English text and by AGREEMENT_VERSION (src/lib/legal/version.ts), which the
 * unit test compares with these words. The order form links each of them next to the box.
 */
export const STANDARD_AUTHORIZATION =
  "I own the selected domain or I am authorized to act for its owner. I authorize hackmywebsite.ai to run this security assessment against that domain and its www host, in the package I selected. I understand that the test traffic comes from the scanner addresses hackmywebsite.ai publishes, and that the price of the package is held when the assessment is queued: a completed assessment costs that price, and one that ends early with a partial result or that I cancel while it is running costs the work done, up to that price. I order this assessment for a business or a profession, not as a consumer. I have read and I accept version 1.1 of the General terms and conditions, the Testing authorisation and rules of engagement, the Acceptable use policy and the Data processing agreement of Nerd B.V., the company behind hackmywebsite.ai. I understand that a security test can disrupt a website, that these documents limit the liability of Nerd B.V., and that I indemnify Nerd B.V. against claims of third parties about this assessment.";

/** Accepted on top of the standard statement, in its own box, for a Deep run only. */
export const DEEP_AUTHORIZATION =
  "For this Deep assessment I explicitly consent to tests that change data. The agents may create their own test objects on the target, may change only those objects, and must revert them when they are done.";

/** The statement in one language: one entry per box. */
export type StatementWords = { standard: string; deep: string };

const ENGLISH: StatementWords = { standard: STANDARD_AUTHORIZATION, deep: DEEP_AUTHORIZATION };

/**
 * The English words of every version that customers also accepted in another language. A new version gets a new line,
 * and the words of the version before it stay here, spelled out: staff must be able to read an older record.
 */
// The 1.0 words stay readable for records accepted under version 2026-12-11.1.
const STANDARD_AUTHORIZATION_1_0 = STANDARD_AUTHORIZATION.replace("version 1.1 of the", "version 1.0 of the");
const ENGLISH_BY_VERSION: Record<string, StatementWords> = {
  "2026-12-11.1": { standard: STANDARD_AUTHORIZATION_1_0, deep: DEEP_AUTHORIZATION },
  "2026-12-15.1": ENGLISH,
};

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

function clausesOf(words: StatementWords, aggressive: boolean): string[] {
  return aggressive ? [words.standard, words.deep] : [words.standard];
}

/** What the customer accepts for a test of this tier, in the words the customer read: English unless told otherwise. */
export function authorizationStatement(tier: "RECON" | "PENTEST" | "DEEP", words: StatementWords = ENGLISH): AuthorizationStatement {
  const aggressive = tier === "DEEP";
  const clauses = clausesOf(words, aggressive);
  const text = clauses.join("\n\n");
  return { version: AUTHORIZATION_VERSION, clauses, text, hash: statementHash(text), aggressive };
}

/** The English words of a record that was accepted in another language, for staff. Null when the record is in English itself. */
export function statementInEnglish(record: { statementVersion: string; statement: string; aggressive: boolean }): string | null {
  const words = ENGLISH_BY_VERSION[record.statementVersion];
  const english = words ? clausesOf(words, record.aggressive).join("\n\n") : null;
  return english === record.statement ? null : english;
}
