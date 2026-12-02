// The public abuse contact that third parties and the hosting provider rely on
// (docs/ABUSE-RESPONSE.md): security.txt and the /abuse page.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { waitForApp } from "../support/http.mjs";

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

test("security.txt is served as plain text with a contact, a policy link and a future expiry", async () => {
  const response = await fetch(`${TEST.appUrl}/.well-known/security.txt`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /text\/plain/);
  const body = await response.text();
  assert.match(body, /^Contact: mailto:abuse@/m);
  assert.match(body, /^Policy: .+\/abuse$/m);
  assert.match(body, /^Canonical: .+\/\.well-known\/security\.txt$/m);
  const expires = body.match(/^Expires: (.+)$/m)?.[1];
  assert.ok(expires, "has an Expires line");
  const days = (new Date(expires).getTime() - Date.now()) / 86_400_000;
  assert.ok(days > 30 && days < 366, `expiry is between a month and a year away (got ${Math.round(days)} days)`);
});

test("the abuse page is public and names the contact", async () => {
  const response = await fetch(`${TEST.appUrl}/abuse`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Seeing traffic from hackmywebsite\.ai\?/);
  assert.match(html, /mailto:abuse@/);
});

test("the demo egress range is never published as a scanner address", async () => {
  const demo = await prisma.egressPool.findFirst({ where: { cidr: { startsWith: "203.0.113." }, status: "ACTIVE" } });
  assert.ok(demo, "the seeded demo pool exists, so this test means something");
  const html = await (await fetch(`${TEST.appUrl}/abuse`)).text();
  assert.ok(!html.includes(demo.cidr), "the documentation range must not appear on the public page");
  assert.match(html, /published on this page before the first production assessment/);
});

test("a real active range is published with its reverse DNS, a quarantined one is not", async () => {
  const active = await prisma.egressPool.create({
    data: { cidr: "45.83.10.16/28", region: "EU", provider: "Test provider", status: "ACTIVE", ptr: "scan-test.hackmywebsite.ai" },
  });
  const quarantined = await prisma.egressPool.create({
    data: { cidr: "45.83.10.32/28", region: "EU", provider: "Test provider", status: "QUARANTINED" },
  });
  try {
    const html = await (await fetch(`${TEST.appUrl}/abuse`)).text();
    assert.ok(html.includes(active.cidr), "active range is listed");
    assert.ok(html.includes("scan-test.hackmywebsite.ai"), "its PTR is listed");
    assert.ok(!html.includes(quarantined.cidr), "quarantined range is not listed");
  } finally {
    await prisma.egressPool.deleteMany({ where: { id: { in: [active.id, quarantined.id] } } });
  }
});
