// Which icon a finding gets: its kind is read from the title, then the endpoint (src/lib/finding-kinds.ts).
// The kinds and icons are the ones the owner approved on 4 December 2026.

import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { FINDING_KINDS, findingKind } from "../../src/lib/finding-kinds.ts";
import { SAMPLE_FINDINGS } from "../../src/lib/sample-report.ts";

const kindOf = (title, endpoint) => findingKind({ title, endpoint }).id;

test("every kind has a short label and an icon of its own", () => {
  const entries = Object.entries(FINDING_KINDS);
  assert.equal(entries.length, 48);
  const icons = entries.map(([, kind]) => kind.icon);
  assert.equal(new Set(icons).size, icons.length, "no two kinds share an icon");
  for (const [id, kind] of entries) {
    assert.match(kind.icon, /^[a-z0-9_]+$/, `${id}: a Material Symbols name`);
    assert.ok(kind.label.length > 0 && kind.label.length <= 30, `${id}: a short label`);
    assert.ok(!kind.label.includes(String.fromCharCode(0x2014)), `${id}: no em dash`);
  }
  assert.deepEqual([FINDING_KINDS.authBypass.icon, FINDING_KINDS.exposedFiles.icon], ["person_off", "folder_zip"], "the two icons the owner picked instead of the proposal");
});

test("the site shows the labels from its messages: the English there is the label here", () => {
  const english = JSON.parse(readFileSync(new URL("../../messages/en.json", import.meta.url), "utf8")).findingKinds;
  assert.deepEqual(english, Object.fromEntries(Object.entries(FINDING_KINDS).map(([id, kind]) => [id, kind.label])));
});

test("each finding in the sample report gets its own kind, none the neutral one", () => {
  const expected = {
    "Any account can read every private drop": "idor",
    "An anonymous visitor can read any file on the server": "traversal",
    "From anonymous visitor to full admin in three steps": "privilege",
    "The restricted folder opens with a different spelling": "bypass",
    "Staff passwords are stored in the source code": "passwords",
    "An intruder leaves no trace and cannot be removed": "audit",
    "Working sign-in details are published": "passwords",
    "The restricted drop is named to strangers": "disclosure",
    "Forms have no protection against cross-site requests": "csrf",
    "The session token appears in the sign-in response": "session",
    "Password guessing is unlimited": "rateLimit",
    "Any account can add records, nobody can remove them": "integrity",
    "robots.txt reveals the hidden folders": "hiddenPaths",
    "Error messages reveal which files exist": "enumFiles",
    "The health page shares technical details": "health",
  };
  for (const finding of SAMPLE_FINDINGS) assert.equal(kindOf(finding.title, finding.where), expected[finding.title], finding.title);
  assert.equal(SAMPLE_FINDINGS.length, Object.keys(expected).length, "every sample finding is in the table");
});

test("titles like the scanner writes them map to their kind", () => {
  const cases = [
    ["Maybe SQL injection", "", "sqli"],
    ["Stored XSS in the profile", "/profile", "xss"],
    ["The image tool runs commands from the file name", "", "command"],
    ["The link preview fetches internal addresses", "", "ssrf"],
    ["The XML import reads local files", "", "xxe"],
    ["The greeting field evaluates template code", "", "ssti"],
    ["The session cookie holds a serialized object", "", "deserialization"],
    ["The support bot reveals its instructions", "", "prompt"],
    ["The export works without signing in", "", "authBypass"],
    ["Admin page reachable without login", "/admin", "privilege"],
    ["Password reset reveals which accounts exist", "/api/reset", "enumAccounts"],
    ["The reset link stays valid after use", "", "resetFlaw"],
    ["The second sign-in step can be skipped", "", "mfa"],
    ["Possible open redirect", "", "redirect"],
    ["The account page can be framed by any site", "", "clickjacking"],
    ["Any website can read the account API", "", "cors"],
    ["A database backup can be downloaded", "", "exposedFiles"],
    ["A payment API key is in the page source", "", "secrets"],
    ["Customer addresses are visible to every account", "", "personalData"],
    ["Errors show the full stack trace", "", "debug"],
    ["Server banner shows a version", "", "fingerprint"],
    ["An old version of jQuery is loaded", "", "outdated"],
    ["Missing security headers", "/", "headers"],
    ["The sign-in form also works over plain HTTP", "", "tls"],
    ["The default admin account is still active", "", "config"],
    ["GraphQL introspection is open to everyone", "", "api"],
    ["The uploads bucket can be listed by anyone", "", "cloud"],
    ["shop.example.com points to a deleted service", "", "subdomain"],
    ["No DMARC policy for the domain", "", "email"],
    ["Account pages are stored in a shared cache", "", "cache"],
    ["The avatar upload accepts any file type", "", "upload"],
    ["The basket accepts a negative quantity", "", "logic"],
    ["A voucher can be used twice at the same time", "", "race"],
    ["One search request keeps the server busy for a minute", "", "dos"],
    ["The sitemap.xml lists hidden pages", "", "hiddenPaths"],
    ["Account takeover through the profile form", "", "idor"],
  ];
  for (const [title, endpoint, id] of cases) assert.equal(kindOf(title, endpoint), id, title);
});

test("without known words in the title the endpoint decides, and else the neutral icon", () => {
  assert.equal(kindOf("Possible weak spot", "/robots.txt"), "hiddenPaths");
  assert.equal(kindOf("Something odd here", "/graphql"), "api");
  assert.equal(kindOf("Possible weak spot in the contact form", "/contact"), "other");
  assert.equal(kindOf("Untitled finding", ""), "other");
  assert.equal(kindOf(undefined, undefined), "other");
  assert.deepEqual(findingKind({}), { id: "other", label: "Security finding", icon: "policy" });
});
