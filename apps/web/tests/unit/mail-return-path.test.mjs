// The page a visitor lands on after sign-in comes from the address bar, so it is hostile
// input. It may only ever name a page on our own site.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_RETURN_PATH, loginPathFor, returnPathFromUrl, safeReturnPath } from "../../src/app/login/return-path.ts";

const BACKSLASH = String.fromCharCode(92);
const TAB = String.fromCharCode(9);
const NEWLINE = String.fromCharCode(10);
const RETURN = String.fromCharCode(13);
const NUL = String.fromCharCode(0);
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const NO_BREAK_CONTROL = String.fromCharCode(0x85);

test("a plain path on our own site is kept, with its query", () => {
  assert.equal(safeReturnPath("/assessments/cmx123abc"), "/assessments/cmx123abc");
  assert.equal(safeReturnPath("/assessments/new"), "/assessments/new");
  assert.equal(safeReturnPath("/wallet?topup=success&payment=abc"), "/wallet?topup=success&payment=abc");
  assert.equal(safeReturnPath("/domains?domain=abc&method=dns"), "/domains?domain=abc&method=dns");
  assert.equal(safeReturnPath("/admin/email?status=failed"), "/admin/email?status=failed");
  assert.equal(safeReturnPath("/notifications"), "/notifications");
  assert.equal(safeReturnPath("/"), "/");
  assert.equal(safeReturnPath("/a/b/../c"), "/a/c", "dot segments are resolved, and the resolved path is what is used");
  assert.equal(safeReturnPath("/wallet#ledger"), "/wallet", "a fragment is dropped");
  assert.equal(safeReturnPath("/delivery/abc?u=https://example.org/x"), "/delivery/abc?u=https://example.org/x", "a query may hold an address");
});

test("another host is refused in every spelling", () => {
  const hostile = [
    "//evil.example",
    "//evil.example/path",
    "///evil.example",
    `/${BACKSLASH}evil.example`,
    `/${BACKSLASH}${BACKSLASH}evil.example`,
    `${BACKSLASH}${BACKSLASH}evil.example`,
    `/${BACKSLASH}/evil.example`,
    "https://evil.example",
    "https://evil.example/dashboard",
    "http://evil.example",
    "HTTPS://evil.example",
    "https:/evil.example",
    "https:evil.example",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "mailto:someone@evil.example",
    "evil.example",
    "evil.example/dashboard",
    "dashboard",
    "./dashboard",
    "../dashboard",
    "?next=/dashboard",
    "#fragment",
    "@evil.example",
    "",
    " /dashboard",
  ];
  for (const value of hostile) assert.equal(safeReturnPath(value), null, `refused: ${JSON.stringify(value)}`);
});

test("characters a browser drops or reinterprets are refused", () => {
  const hostile = [
    `/${TAB}/evil.example`,
    `/${NEWLINE}/evil.example`,
    `/${RETURN}/evil.example`,
    `/${RETURN}${NEWLINE}Location: https://evil.example`,
    `/dashboard${NUL}`,
    `/dashboard${NUL}.evil.example`,
    `/dash board`,
    `/dashboard${LINE_SEPARATOR}`,
    `/dashboard${NO_BREAK_CONTROL}`,
    `/dashboard${BACKSLASH}..${BACKSLASH}evil`,
    `/dashboard?x=${BACKSLASH}`,
    `/dashboard?x=a b`,
  ];
  for (const value of hostile) assert.equal(safeReturnPath(value), null, `refused: ${JSON.stringify(value)}`);
});

test("dot segments cannot smuggle a second slash to the front", () => {
  for (const value of ["/.//evil.example", "/..//evil.example", "/a/..//evil.example", "/%2e//evil.example", "/%2e%2e//evil.example", "/a/%2E%2E//evil.example", "/././/evil.example"]) {
    assert.equal(safeReturnPath(value), null, `refused: ${value}`);
  }
  // Encoded slashes and backslashes stay inside the path of our own site: harmless, and kept as written.
  assert.equal(safeReturnPath("/%2F%2Fevil.example"), "/%2F%2Fevil.example");
  assert.equal(safeReturnPath("/%5Cevil.example"), "/%5Cevil.example");
});

test("pages that are no destination are refused", () => {
  for (const value of ["/api", "/api/auth/signout", "/api/internal/jobs/email", "/_next/static/x.js", "/login", "/login?next=/login", "/login/confirm?token=abc", "/a/../api/auth/signout", "/x/../login"]) {
    assert.equal(safeReturnPath(value), null, `refused: ${value}`);
  }
  assert.equal(safeReturnPath("/apiary"), "/apiary", "only the /api tree, not every path that starts with those letters");
  assert.equal(safeReturnPath("/logins"), "/logins");
});

test("anything that is not a short string is refused", () => {
  for (const value of [null, undefined, 7, true, {}, [], ["/dashboard"], { toString: () => "/dashboard" }]) {
    assert.equal(safeReturnPath(value), null);
  }
  assert.equal(safeReturnPath(`/${"a".repeat(511)}`), `/${"a".repeat(511)}`);
  assert.equal(safeReturnPath(`/${"a".repeat(512)}`), null, "too long");
});

test("a full address is accepted only on our own origin", () => {
  const origin = "https://app.hackmywebsite.ai";
  assert.equal(returnPathFromUrl("https://app.hackmywebsite.ai/assessments/abc?x=1", origin), "/assessments/abc?x=1");
  assert.equal(returnPathFromUrl("/wallet", origin), "/wallet");
  assert.equal(returnPathFromUrl("https://app.hackmywebsite.ai", origin), "/");
  assert.equal(returnPathFromUrl("https://app.hackmywebsite.ai/api/auth/signout", origin), null, "our own origin, but not a destination");

  const hostile = [
    "https://evil.example/assessments/abc",
    "https://app.hackmywebsite.ai.evil.example/wallet",
    "https://app.hackmywebsite.ai@evil.example/wallet",
    "https://evil.example@app.hackmywebsite.ai/wallet",
    "http://app.hackmywebsite.ai/wallet",
    "https://app.hackmywebsite.ai:8443/wallet",
    "https://APP.hackmywebsite.ai.evil.example",
    "//app.hackmywebsite.ai/wallet",
    "javascript:alert(1)",
    "",
    null,
    undefined,
    42,
  ];
  for (const value of hostile) assert.equal(returnPathFromUrl(value, origin), null, `refused: ${JSON.stringify(value)}`);
  assert.equal(returnPathFromUrl("https://app.hackmywebsite.ai/wallet", ""), null, "without knowing our own origin, a full address is never trusted");
  assert.equal(returnPathFromUrl("https://app.hackmywebsite.ai/wallet", "not an origin"), null);
});

test("the login address remembers a safe page and nothing else", () => {
  assert.equal(loginPathFor("/assessments/abc?tab=1"), "/login?next=%2Fassessments%2Fabc%3Ftab%3D1");
  assert.equal(loginPathFor("/wallet"), "/login?next=%2Fwallet");
  assert.equal(DEFAULT_RETURN_PATH, "/dashboard");
  assert.equal(loginPathFor("/dashboard"), "/login", "the default needs no parameter");
  for (const value of ["//evil.example", "https://evil.example", `/${BACKSLASH}evil.example`, "/api/auth/signout", "/login", null, undefined, ""]) {
    assert.equal(loginPathFor(value), "/login", `nothing to remember for ${JSON.stringify(value)}`);
  }
  // Round trip: what the login page reads back from the address is the same safe path.
  const address = new URL(loginPathFor("/domains?domain=abc&method=dns"), "http://localhost");
  assert.equal(safeReturnPath(address.searchParams.get("next")), "/domains?domain=abc&method=dns");
});
