// The version of the agreement a customer accepts with every order: the general terms and conditions, the testing
// authorisation, the acceptable use policy and the data processing agreement carry it together.
//
// The statement a customer ticks (src/lib/authorization.ts) names this version in words, and
// tests/unit/runs-authorization.test.mjs fails when the two disagree. So a new version of the documents means:
// a new number here, the same number in that statement, a new AUTHORIZATION_VERSION, and a new pinned hash.
//
// This file imports nothing on purpose: the unit tests load it without the app.
export const AGREEMENT_VERSION = "1.0";

/** The day this version took effect, as YYYY-MM-DD. */
export const AGREEMENT_EFFECTIVE = "2026-12-10";
