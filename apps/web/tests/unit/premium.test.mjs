// The premium-agent option: only the Quick scan has a measured price, and the normal
// package price is unchanged. No database.

import { test } from "node:test";
import assert from "node:assert/strict";
import { PACKAGES, PREMIUM_MODEL, packageForTier, premiumForTier, priceForTier } from "../../src/lib/packages.ts";

test("the Quick scan has the measured premium option and the others do not", () => {
  const quick = premiumForTier("RECON");
  assert.ok(quick);
  assert.equal(quick.priceCents, 34_900);
  assert.equal(quick.model, PREMIUM_MODEL);
  assert.match(quick.label, /349/);
  assert.equal(premiumForTier("PENTEST"), null);
  assert.equal(premiumForTier("DEEP"), null);
  assert.equal(premiumForTier("nope"), null);
});

test("the normal Quick scan price is unchanged", () => {
  assert.equal(priceForTier("RECON", false), 24_900);
  assert.equal(priceForTier("RECON", true), 34_900);
  assert.equal(priceForTier("PENTEST", false), 99_000);
  assert.equal(priceForTier("DEEP", false), 249_000);
});

test("a premium price on an unbenchmarked tier is refused, not silently sold", () => {
  assert.throws(() => priceForTier("PENTEST", true), /no premium option/);
  assert.throws(() => priceForTier("DEEP", true), /no premium option/);
});

test("every package declares its premium slot", () => {
  assert.equal(PACKAGES.length, 3);
  for (const entry of PACKAGES) {
    assert.ok("premium" in entry, entry.tier);
    assert.ok(packageForTier(entry.tier));
  }
});
