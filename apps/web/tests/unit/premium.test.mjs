// The Elite-agent option: every package has a priced variant, and the normal package
// prices are unchanged. No database.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { PACKAGES, PREMIUM_MODEL, packageForTier, premiumForTier, priceForTier } from "../../src/lib/packages.ts";

test("every package has an Elite option priced above the normal package", () => {
  const quick = premiumForTier("RECON");
  assert.ok(quick);
  assert.equal(quick.priceCents, 36_100);
  assert.equal(quick.model, PREMIUM_MODEL);
  assert.equal(premiumForTier("PENTEST")?.priceCents, 143_600);
  assert.equal(premiumForTier("DEEP")?.priceCents, 361_100);
  assert.equal(premiumForTier("nope"), null);
});

test("the normal package prices are unchanged and Elite adds the uplift", () => {
  assert.equal(priceForTier("RECON", false), 24_900);
  assert.equal(priceForTier("RECON", true), 36_100);
  assert.equal(priceForTier("PENTEST", false), 99_000);
  assert.equal(priceForTier("PENTEST", true), 143_600);
  assert.equal(priceForTier("DEEP", false), 249_000);
  assert.equal(priceForTier("DEEP", true), 361_100);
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
// The Elite price is not a free number: it is the base price times the swarm's own budget split
// ((1 - OVERSEER_SLICE) + OVERSEER_SLICE * ELITE_GATE_MULTIPLIER, which keeps the lanes on Flash and
// the gate on Ultra), rounded to whole euros. Reading swarm.mjs here keeps the two halves in step.
test("the Elite price follows the swarm's gate multiplier", () => {
  const source = fs.readFileSync(new URL("../../../../swarm.mjs", import.meta.url), "utf8");
  const slice = Number(/const OVERSEER_SLICE = ([0-9.]+)/.exec(source)?.[1]);
  const gate = Number(/const ELITE_GATE_MULTIPLIER = ([0-9.]+)/.exec(source)?.[1]);
  assert.ok(Number.isFinite(slice) && slice > 0 && slice < 1, "OVERSEER_SLICE found in swarm.mjs");
  assert.ok(Number.isFinite(gate) && gate > 1, "ELITE_GATE_MULTIPLIER found in swarm.mjs");
  const uplift = 1 - slice + slice * gate;
  assert.ok(Math.abs(uplift - 1.45) < 1e-9, `the Elite uplift is ${uplift}`);
  for (const entry of PACKAGES) {
    assert.equal(entry.premium.priceCents, Math.round((entry.priceCents * uplift) / 100) * 100, entry.tier);
  }
});
