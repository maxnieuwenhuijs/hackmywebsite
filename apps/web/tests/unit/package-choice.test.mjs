// The package a visitor picks on a price card travels to the order page: in the address of "Start",
// and in a cookie for a new customer who first has to prove a domain. No database.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PACKAGES, PACKAGE_SLUGS, orderPath, packageChoiceFrom, packageChoiceValue, startPath, tierFromAddress } from "../../src/lib/packages.ts";

test("every package has a name for the address, and the address gives the package back", () => {
  assert.deepEqual(PACKAGE_SLUGS, { RECON: "quick-scan", PENTEST: "pentest", DEEP: "deep" });
  for (const { tier } of PACKAGES) {
    assert.equal(tierFromAddress(PACKAGE_SLUGS[tier]), tier);
    assert.equal(tierFromAddress(tier), tier, "the tier itself is read too");
    assert.equal(tierFromAddress(` ${PACKAGE_SLUGS[tier].toUpperCase()} `), tier, "in any case, with spaces");
  }
  for (const nothing of [undefined, null, "", "elite", "pentest2", "../admin", 7, ["pentest"], "x".repeat(21)]) assert.equal(tierFromAddress(nothing), null, String(nothing));
});

test("a Start button names its package, and the order page gets the same choice", () => {
  assert.equal(startPath(), "/start");
  assert.equal(startPath("PENTEST"), "/start?package=pentest");
  assert.equal(startPath("RECON", true), "/start?package=quick-scan&premium=1");
  assert.equal(startPath(null, true), "/start?premium=1");
  assert.equal(orderPath(), "/assessments/new");
  assert.equal(orderPath("DEEP"), "/assessments/new?tier=DEEP");
  assert.equal(orderPath("PENTEST", true), "/assessments/new?tier=PENTEST&premium=1");
  assert.equal(orderPath(null, true), "/assessments/new?premium=1");
});

test("a link with a package is a plain link: the site never fetches it before a click", () => {
  // /start sets a cookie for such a link (src/app/start/route.ts). The router fetches every <Link> it shows
  // in a build, which would set that cookie for a visitor who chose nothing. So no <Link> may lead there.
  const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
  const files = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(path.join(dir, entry.name)) : /\.tsx$/.test(entry.name) ? [path.join(dir, entry.name)] : []));
  let links = 0;
  for (const file of files(source)) {
    const text = fs.readFileSync(file, "utf8");
    for (const [tag] of text.matchAll(/<(?:Link|a)\b[^>]*>/g)) {
      if (!/startPath\(|\/start\?/.test(tag)) continue;
      links += 1;
      assert.ok(tag.startsWith("<a"), `${path.relative(source, file)}: ${tag.slice(0, 90)}`);
    }
  }
  assert.ok(links >= 2, `${links} links with a package were found`);
});

test("the cookie keeps the choice, and anything else in it means no choice", () => {
  for (const { tier } of PACKAGES) {
    for (const premium of [false, true]) assert.deepEqual(packageChoiceFrom(packageChoiceValue({ tier, premium })), { tier, premium });
  }
  assert.equal(packageChoiceValue({ tier: "PENTEST", premium: true }), "PENTEST.elite");
  assert.deepEqual(packageChoiceFrom(".elite"), { tier: null, premium: true });
  for (const nothing of [undefined, null, "", ".", "PENTEST.", "PENTEST.gold", "PENTEST.elite.x", "pentest", "ADMIN", "ADMIN.elite", 3, "P".repeat(30)]) {
    assert.equal(packageChoiceFrom(nothing), null, String(nothing));
  }
});
