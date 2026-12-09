// The Elite-agent option: every package has a priced variant, and the normal package
// prices are unchanged. No database.

import { test } from "node:test";
import assert from "node:assert/strict";
import { PACKAGES, PREMIUM_MODEL, packageForTier, premiumForTier, priceForTier } from "../../src/lib/packages.ts";

test("every package has an Elite option priced above the normal package", () => {
  const quick = premiumForTier("RECON");
  assert.ok(quick);
  assert.equal(quick.priceCents, 34_900);
  assert.equal(quick.model, PREMIUM_MODEL);
  assert.equal(premiumForTier("PENTEST")?.priceCents, 139_000);
  assert.equal(premiumForTier("DEEP")?.priceCents, 349_000);
  assert.equal(premiumForTier("nope"), null);
});

test("the normal package prices are unchanged and Elite adds the uplift", () => {
  assert.equal(priceForTier("RECON", false), 24_900);
  assert.equal(priceForTier("RECON", true), 34_900);
  assert.equal(priceForTier("PENTEST", false), 99_000);
  assert.equal(priceForTier("PENTEST", true), 139_000);
  assert.equal(priceForTier("DEEP", false), 249_000);
  assert.equal(priceForTier("DEEP", true), 349_000);
});

test("a premium price on an unknown tier is refused", () => {
  assert.throws(() => priceForTier("NOPE", true), /no package/);
});

test("every package declares its Elite slot", () => {
  assert.equal(PACKAGES.length, 3);
  for (const entry of PACKAGES) {
    assert.ok(entry.premium, entry.tier);
    assert.ok(packageForTier(entry.tier));
  }
});
