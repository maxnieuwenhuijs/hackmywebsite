// Proves the test stack itself is wired up: app, test database, fake mail,
// sign-in and server-action forms. If this fails, fix the stack before trusting any other test.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { matchFrom, waitForMail } from "../support/mail.mjs";

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

test("health endpoint answers", async () => {
  const response = await fetch(`${TEST.appUrl}/api/health`);
  assert.equal(response.status, 200);
});

test("a signed-out visitor is sent to the login page", async () => {
  const client = new Client();
  const response = await client.fetch("/dashboard");
  assert.ok([302, 303, 307].includes(response.status), `expected a redirect, got ${response.status}`);
  assert.match(response.headers.get("location") || "", /\/login/);
});

test("sign-in creates the customer and the portal renders", async () => {
  const email = uniqueEmail("smoke");
  const client = new Client();
  const session = await client.loginAs(email);
  assert.equal(session.user.email, email);
  const user = await prisma.user.findUnique({ where: { email }, include: { wallet: true } });
  assert.ok(user, "user row exists");
  assert.ok(user.wallet, "wallet row exists");
  const dashboard = await client.get("/dashboard");
  assert.equal(dashboard.status, 200);
  assert.match(await dashboard.text(), /Welcome back/);
});

test("a server-action form works end to end and its mail reaches the fake inbox", async () => {
  const email = uniqueEmail("smoke");
  const host = uniqueHost("smoke");
  const client = new Client();
  await client.loginAs(email);

  const added = await client.submitActionForm("/domains", 'name="hostname"', { hostname: host });
  assert.equal(added.status, 303, "adding a domain redirects");
  const domain = await prisma.domain.findFirst({ where: { hostname: host, user: { email } } });
  assert.ok(domain, "domain row exists");
  assert.equal(domain.status, "PENDING");

  const since = Date.now();
  const mailbox = `security@${host}`;
  const requested = await client.submitActionForm(`/domains?domain=${domain.id}&method=email`, 'name="email"', { email: mailbox });
  assert.equal(requested.status, 303, "requesting a code redirects");

  const message = await waitForMail({ to: mailbox, since });
  const code = matchFrom(message, /\b(\d{8})\b/)?.[1];
  assert.ok(code, "the mail contains an eight-digit code");
});
