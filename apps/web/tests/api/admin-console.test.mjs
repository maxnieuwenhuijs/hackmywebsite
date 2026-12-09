// The operator console: customers, audit log and egress. Every check goes through
// HTTP as a signed-in admin, the way staff use it. Fixtures are this file's own rows.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { createCustomer, createSealedReport, createUserKey, unique, uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { matchFrom, waitForMail } from "../support/mail.mjs";
import {
  adminClient,
  captureForms,
  createAdminFixtures,
  createFixturePool,
  customerClient,
  found,
  freeFixtureCidr,
  getPage,
  listAdminRoutes,
  pickForm,
  replayForm,
  resolveRoute,
  submitForm,
} from "../support/admin.mjs";

const ADMIN_ACTOR = `admin:${TEST.adminEmail}`;

let fixtures;
let admin;
const cleanup = [];

before(async () => {
  await waitForApp();
  fixtures = await createAdminFixtures();
  admin = await adminClient();
});

after(async () => {
  for (const task of cleanup.reverse()) await task().catch((error) => console.error("cleanup failed", error));
  await fixtures?.cleanup().catch((error) => console.error("fixture cleanup failed", error));
  await disconnect();
});

async function page(path, client = admin) {
  const { status, html } = await getPage(client, path);
  // React separates adjacent text nodes with empty comments. Strip them so text can be matched as a reader sees it.
  return { status, html: html.replaceAll("<!-- -->", "") };
}

const rows = (html) => (html.match(/<tbody[\s\S]*?<\/tbody>/)?.[0].match(/<tr\b/g) || []).length;

// ---------------------------------------------------------------------------
// Staff never see secrets
// ---------------------------------------------------------------------------

test("no admin page shows a delivery code, a token, a hash, key material, a mail body or a finding", async () => {
  // The fixtures hold one of each. An admin opens every page of the console,
  // including the detail pages of the rows that carry those secrets.
  const problems = [];
  for (const route of listAdminRoutes()) {
    const resolved = resolveRoute(route.pattern, fixtures);
    if (!resolved) continue;
    const response = await admin.get(resolved.path);
    const body = await response.text();
    if (response.status !== 200) continue; // reported by the access suite
    const shown = found(body, fixtures.secrets);
    if (shown.length) problems.push(`${route.pattern} (${route.file}) shows: ${shown.join(", ")}`);
  }
  assert.deepEqual(problems, [], problems.join("\n  "));
});

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------

test("a customer is found by email, by domain and by run id", async () => {
  const { email, host } = fixtures.markers;
  for (const [what, q] of [["email", email], ["part of the email", email.split("@")[0].slice(3)], ["domain", host], ["run id", fixtures.run.id]]) {
    const { status, html } = await page(`/admin/customers?q=${encodeURIComponent(q)}`);
    assert.equal(status, 200, what);
    assert.ok(html.includes(email), `search by ${what} finds the account`);
    assert.ok(html.includes(`/admin/customers/${fixtures.customer.user.id}`), `search by ${what} links to the customer page`);
  }
  const none = await page(`/admin/customers?q=${encodeURIComponent(`nobody-${unique("x")}`)}`);
  assert.match(none.html, /No account matches/);
  assert.equal(rows(none.html), 0);
});

test("the customer list is paged: account 51 and later can be reached", async () => {
  const tag = unique("pg");
  await prisma.user.createMany({
    data: Array.from({ length: 55 }, (_, index) => ({ email: `${tag}-${String(index).padStart(2, "0")}@e2e.test`, name: `Paging ${index}`, role: "USER", emailVerified: new Date() })),
  });
  cleanup.push(() => prisma.user.deleteMany({ where: { email: { startsWith: `${tag}-` } } }));

  const first = await page(`/admin/customers?q=${tag}`);
  assert.equal(rows(first.html), 50, "50 accounts on the first page");
  assert.match(first.html, /1 to 50 of 55 accounts, page 1 of 2/);
  assert.ok(first.html.includes(`q=${tag}&amp;page=2`), "a link to page 2 that keeps the search");

  const second = await page(`/admin/customers?q=${tag}&page=2`);
  assert.equal(rows(second.html), 5, "the remaining 5 on the second page");
  assert.match(second.html, /51 to 55 of 55 accounts, page 2 of 2/);
});

test("the customer page shows what support needs, and nothing that opens a report", async () => {
  const { status, html } = await page(`/admin/customers/${fixtures.customer.user.id}`);
  assert.equal(status, 200);
  assert.ok(html.includes(fixtures.markers.email), "the address");
  assert.ok(html.includes(fixtures.markers.host), "the verified domain");
  assert.ok(html.includes(fixtures.markers.pendingHost), "the pending domain");
  assert.ok(html.includes(fixtures.run.id), "the run id");
  const proofLabel = { dns: "DNS TXT record", email: "Code sent to a mailbox at the domain", http: "File on the site", file: "File on the site", meta: "Meta tag on the site" }[fixtures.customer.domain.verifiedMethod];
  assert.ok(proofLabel && html.includes(proofLabel), "how ownership was proven");
  assert.match(html, /€200\.00/, "the top-up");
  assert.match(html, /Sealed /, "that a sealed report exists");
  assert.match(html, /0 of 5 unlocks used/, "the state of the delivery code");
  assert.match(html, /Report key[\s\S]{0,400}Set/, "that a report key is set");
  assert.deepEqual(found(html, fixtures.secrets), [], "no code, token, hash, key material or finding");

  const missing = await admin.fetch(`/admin/customers/${"c".repeat(25)}`);
  assert.equal(missing.status, 404, "an unknown account id is a 404, not an error");
});

/** What a reader sees: tags out, entities back, white space folded. */
const text = (html) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .replace(/ ([.,:;])/g, "$1");
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A customer of this file's own, removed with everything it left in the audit log. */
async function ownCustomer(options = {}) {
  const customer = await createCustomer({ email: uniqueEmail("console"), ...options });
  cleanup.push(async () => {
    await prisma.auditLog.deleteMany({ where: { OR: [{ userId: customer.user.id }, { target: `user:${customer.user.id}` }] } });
    await prisma.run.deleteMany({ where: { userId: customer.user.id } });
    await prisma.ownershipProof.deleteMany({ where: { userId: customer.user.id } });
    await prisma.user.deleteMany({ where: { id: customer.user.id } });
  });
  return customer;
}

test("the customer page shows the last sign-in with its address and browser, and says when none was recorded", async () => {
  const customer = await ownCustomer();
  const path = `/admin/customers/${customer.user.id}`;
  const before = await page(path);
  assert.equal(before.status, 200);
  assert.match(before.html, /data-last-sign-in="none"/);
  assert.match(text(before.html), /Last sign-in: not recorded/);

  // The customer signs in from an address of its own.
  const client = new Client();
  await client.loginAs(customer.user.email);
  const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "auth.sign_in", target: `user:${customer.user.id}` }, orderBy: { createdAt: "desc" } });
  assert.equal(row.ip, client.ip);

  const after = await page(path);
  assert.match(after.html, new RegExp(`data-last-sign-in="${escape(row.createdAt.toISOString())}"`));
  assert.match(text(after.html), new RegExp(`Last sign-in: \\d{2} \\w{3} \\d{4}, \\d{2}:\\d{2} UTC from ${escape(client.ip)}`));
  assert.ok(row.userAgent, "the sign-in row carries the browser");
  assert.ok(text(after.html).includes(`Browser: ${row.userAgent}`), "and the page shows it");
});

test("a domain the customer removed stays on the customer page as removed, and is not counted as one of the account's domains", async () => {
  const customer = await ownCustomer({ verifiedDomain: true });
  const removedAt = new Date(Date.now() - 3 * 60 * 60_000);
  // The row as removeDomain() in src/lib/verification.ts leaves it: pending, unverified, the mark in its evidence.
  const gone = await prisma.domain.create({
    data: {
      userId: customer.user.id,
      hostname: uniqueHost("removed"),
      status: "PENDING",
      evidence: { removedAt: removedAt.toISOString(), removedBy: `customer:${customer.user.email}`, statusBefore: "VERIFIED", methodBefore: "dns", verifiedAtBefore: null, validUntilBefore: null },
    },
  });

  const { html } = await page(`/admin/customers/${customer.user.id}`);
  const row = html.match(new RegExp(`<tr[^>]*data-domain-removed="${gone.id}"[\\s\\S]*?</tr>`))?.[0] || "";
  assert.ok(row, "staff still see the removed domain");
  assert.match(
    text(row),
    new RegExp(`${escape(gone.hostname)} Removed On \\d{2} \\w{3} \\d{4}, \\d{2}:\\d{2} UTC by customer:${escape(customer.user.email)} Before removal: DNS TXT record`),
  );
  assert.ok(!row.includes("Pending"), "as removed, not as a pending domain");
  assert.match(text(html), /1 domain, 1 removed by the customer/, "only the domain in use counts");
  assert.match((await page(`/admin/customers?q=${encodeURIComponent(customer.user.email)}`)).html, /data-domains="1"/, "on the customer list too");
});

test("per report, the customer page lists when codes were issued, opened and replaced, and never a code or a link", async () => {
  const customer = await ownCustomer({ verifiedDomain: true });
  const key = await createUserKey(customer.user.id, `console-pass-${unique("k")}`);
  const code = "ACCS-L0G0-TEST";
  const sealed = await createSealedReport({ user: customer.user, domain: customer.domain, key, code });
  cleanup.push(() => prisma.auditLog.deleteMany({ where: { target: `run:${sealed.run.id}` } }));
  const path = `/admin/customers/${customer.user.id}`;

  // Through the delivery page's own endpoint: a wrong code from one address, the right one from another.
  const guesser = new Client();
  assert.equal((await guesser.postJson(`/api/delivery/${sealed.token}`, { code: "WRNG-C0DE-0000" })).status, 401);
  const reader = new Client();
  assert.equal((await reader.postJson(`/api/delivery/${sealed.token}`, { code })).status, 200);
  // Staff have a new code sent: the first one stops working.
  const since = Date.now();
  const form = pickForm(await captureForms(admin, path), (item) => item.fields.some(([name, value]) => name === "runId" && value === sealed.run.id));
  assert.match((await replayForm(admin, form, { confirm: true })).location || "", /ok=reissue-(sent|pending)/);
  const mail = await waitForMail({ to: customer.user.email, subject: "New delivery code", since });
  const newCode = matchFrom(mail, /[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/)?.[0];
  const newToken = matchFrom(mail, /\/delivery\/([A-Za-z0-9_-]{16,})/)?.[1];
  assert.ok(newCode && newToken);

  const { html } = await page(path);
  const log = html.match(new RegExp(`<details[^>]*data-access-log="${sealed.run.id}"[\\s\\S]*?</details>`))?.[0] || "";
  assert.ok(log, "the run has an access log");
  assert.match(text(log), /Access log: 2 codes issued, opened 1 time, 1 wrong code/);
  const lines = [...log.matchAll(/<li[^>]*data-access="([a-z-]+)"[^>]*>([\s\S]*?)<\/li>/g)].map((match) => [match[1], text(match[2]).trim()]);
  assert.deepEqual(
    lines.map(([kind]) => kind),
    ["issued", "wrong-code", "opened", "replaced", "issued"],
    "in the order it happened",
  );
  assert.match(lines[1][1], new RegExp(`^Wrong code entered on the link of code 1 \\d{2} \\w{3} \\d{4}, \\d{2}:\\d{2} UTC from ${escape(guesser.ip)}$`));
  assert.match(lines[2][1], new RegExp(`^Report opened with code 1 \\d{2} \\w{3} \\d{4}, \\d{2}:\\d{2} UTC from ${escape(reader.ip)}$`));
  assert.match(lines[3][1], /^Code 1 stopped working: a new code was issued/);
  assert.match(lines[4][1], /^Code 2 issued/);
  assert.match(text(log), /A code or a link is never shown here\./);

  const codes = await prisma.deliveryCode.findMany({ where: { bundleId: sealed.bundle.id } });
  for (const [name, secret] of Object.entries({ code, token: sealed.token, newCode, newToken, ...Object.fromEntries(codes.flatMap((row, index) => [[`codeHmac${index}`, row.codeHmac], [`tokenHash${index}`, row.tokenHash]])) })) {
    assert.ok(!html.includes(secret), `the customer page does not show the ${name}`);
  }
  assert.ok(!html.includes("/delivery/"), "nor any delivery link");
});

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

test("the audit page shows actor, action, target and details, and filters on each", async () => {
  const action = fixtures.markers.auditAction;
  const all = await page(`/admin/audit?action=${encodeURIComponent(action)}`);
  assert.equal(all.status, 200);
  assert.equal(rows(all.html), 1, "the action filter leaves exactly the fixture row");
  assert.ok(all.html.includes(`user:${fixtures.customer.user.id}`), "the target is shown");
  assert.ok(all.html.includes(`audit-meta-${fixtures.tag}`), "the details are shown");
  assert.ok(all.html.includes(`/admin/customers/${fixtures.customer.user.id}`), "a user target links to the customer page");

  const byTarget = await page(`/admin/audit?target=${encodeURIComponent(`user:${fixtures.customer.user.id}`)}`);
  assert.ok(byTarget.html.includes(action), "the target filter finds it");
  const byActor = await page(`/admin/audit?actor=system&action=${encodeURIComponent(action)}`);
  assert.equal(rows(byActor.html), 1);
  const wrongActor = await page(`/admin/audit?actor=${encodeURIComponent("admin:nobody")}&action=${encodeURIComponent(action)}`);
  assert.equal(rows(wrongActor.html), 0);
  assert.match(wrongActor.html, /No rows match these filters/);

  const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const future = await page(`/admin/audit?action=${encodeURIComponent(action)}&from=${tomorrow}`);
  assert.equal(rows(future.html), 0, "the date filter applies");
});

test("the audit page filters on the account a row is about, by address or by id, and the customer page links to it", async () => {
  const user = fixtures.customer.user;
  const prefix = `fixture.account.${unique("a")}`;
  await prisma.auditLog.createMany({
    data: [
      // Done by the account.
      { actor: `customer:${user.email}`, action: `${prefix}.own`, target: `run:${fixtures.run.id}`, userId: user.id },
      // Done to the account by the system, without its id on the row.
      { actor: "system", action: `${prefix}.about`, target: `user:${user.id}` },
      // About somebody else.
      { actor: "system", action: `${prefix}.other`, target: "user:somebody-else" },
    ],
  });
  cleanup.push(() => prisma.auditLog.deleteMany({ where: { action: { startsWith: prefix } } }));

  for (const [what, value] of [["address", user.email.toUpperCase()], ["account id", user.id]]) {
    const found = await page(`/admin/audit?customer=${encodeURIComponent(value)}&action=${encodeURIComponent(prefix)}`);
    assert.equal(found.status, 200, what);
    assert.equal(rows(found.html), 2, `by ${what}: the rows by the account and about it`);
    assert.ok(found.html.includes(`${prefix}.own`) && found.html.includes(`${prefix}.about`), what);
    assert.ok(!found.html.includes(`${prefix}.other`), `${what}: not the row about somebody else`);
    assert.match(found.html, new RegExp(`data-audit-account="${user.id}"`));
    assert.ok(found.html.includes(`value="${user.email}"`), `${what}: the field shows the address`);
    assert.ok(found.html.includes(`href="/admin/customers/${user.id}"`), `${what}: with the way to the account`);
  }

  const unknown = await page(`/admin/audit?customer=${encodeURIComponent(`nobody-${unique("x")}@e2e.test`)}`);
  assert.equal(rows(unknown.html), 0);
  assert.match(text(unknown.html), /No account has the address or id "nobody-[^"]+", so no row matches\./);
  assert.match(text(unknown.html), /The address of an account, or its id\. Shows the rows about that account: what it did, and what staff, workers and the system did to it\./);

  // "Audit trail" on the customer page opens exactly this filter.
  const account = await page(`/admin/customers/${user.id}`);
  assert.ok(account.html.includes(`href="/admin/audit?customer=${user.id}"`));
});

test("the audit page filters on a host: targets that are the host or point at what belongs to it, and details that name it", async () => {
  const host = fixtures.markers.host;
  const prefix = `fixture.host.${unique("h")}`;
  const matching = {
    hold: { target: `host:${host}` },
    www: { target: `host:www.${host}` },
    run: { target: `run:${fixtures.run.id}` },
    domain: { target: `domain:${fixtures.customer.domain.id}` },
    ticket: { target: `abuse:${fixtures.ticket.reference}` },
    mailbox: { target: `mailbox:security@${host}` },
    details: { target: "run:somewhere-else", meta: { host, tier: "RECON" } },
    hostname: { meta: { hostname: `www.${host}` } },
  };
  const other = {
    prefixed: { target: `host:other-${host}` },
    subdomain: { meta: { host: `api.${host}` } },
    url: { meta: { url: `https://${host}.example.org/` } },
  };
  await prisma.auditLog.createMany({
    data: [...Object.entries(matching), ...Object.entries(other)].map(([name, row]) => ({ actor: "system", action: `${prefix}.${name}`, ...row })),
  });
  cleanup.push(() => prisma.auditLog.deleteMany({ where: { action: { startsWith: prefix } } }));

  // Pasted as a URL, with www and capitals: the same host.
  const found = await page(`/admin/audit?host=${encodeURIComponent(`https://WWW.${host.toUpperCase()}/login`)}&action=${encodeURIComponent(prefix)}`);
  assert.equal(found.status, 200);
  for (const name of Object.keys(matching)) assert.ok(found.html.includes(`${prefix}.${name}<`), `the host filter finds the row "${name}"`);
  for (const name of Object.keys(other)) assert.ok(!found.html.includes(`${prefix}.${name}<`), `the host filter leaves out the row "${name}"`);
  assert.equal(rows(found.html), Object.keys(matching).length);
  assert.match(text(found.html), /With or without www\. Shows every row about that host\./);
  assert.match(text(found.html), /Rows whose target is the host \(a hold on it\), one of its domains, runs or abuse tickets, or a mailbox at it\. Also rows whose details name it/);

  const invalid = await page(`/admin/audit?host=${encodeURIComponent("not a host")}&action=${encodeURIComponent(prefix)}`);
  assert.equal(rows(invalid.html), 0);
  assert.match(text(invalid.html), /"not a host" is not a host name, so no row matches\./);
});

test("the audit page is paged, and a secret that slipped into the details is not shown", async () => {
  const prefix = `fixture.paging.${unique("a")}`;
  await prisma.auditLog.createMany({
    data: Array.from({ length: 60 }, (_, index) => ({ actor: "system", action: `${prefix}.${index}`, target: `run:${prefix}`, meta: { index } })),
  });
  const leaked = `SHOULD-NOT-SHOW-${unique("s")}`;
  await prisma.auditLog.create({ data: { actor: "system", action: `${prefix}.secret`, target: `run:${prefix}`, meta: { deliveryToken: leaked, note: "kept" } } });
  cleanup.push(() => prisma.auditLog.deleteMany({ where: { action: { startsWith: prefix } } }));

  const first = await page(`/admin/audit?action=${encodeURIComponent(prefix)}`);
  assert.equal(rows(first.html), 50);
  assert.match(first.html, /1 to 50 of 61 rows, page 1 of 2/);
  const second = await page(`/admin/audit?action=${encodeURIComponent(prefix)}&page=2`);
  assert.equal(rows(second.html), 11);

  const secret = await page(`/admin/audit?action=${encodeURIComponent(`${prefix}.secret`)}`);
  assert.ok(!secret.html.includes(leaked), "the token value is withheld");
  assert.match(secret.html, /\[hidden\]/);
  assert.match(secret.html, /kept/, "harmless details stay visible");
});

// ---------------------------------------------------------------------------
// Egress
// ---------------------------------------------------------------------------

test("staff add a range, edit it, and both steps are in the audit log", async () => {
  const cidr = await freeFixtureCidr(30);
  cleanup.push(() => prisma.egressPool.deleteMany({ where: { cidr } }));

  const bad = await submitForm(admin, "/admin/egress/pools/new", 'name="cidr"', { cidr: "203.0.113.5/28", provider: "Test", region: "EU" });
  assert.match(bad.location || "", /error=cidr/, "a range that does not start on its network address is refused");
  const tooWide = await submitForm(admin, "/admin/egress/pools/new", 'name="cidr"', { cidr: "198.51.0.0/16", provider: "Test", region: "EU" });
  assert.match(tooWide.location || "", /error=cidr/);

  const added = await submitForm(admin, "/admin/egress/pools/new", 'name="cidr"', { cidr, provider: `Fixture ${fixtures.tag}`, region: "EU", ptr: "scan-fixture.e2e.test", notes: "Added by a test" });
  assert.equal(added.status, 303);
  assert.match(added.location || "", /ok=pool-created/);
  const pool = await prisma.egressPool.findUniqueOrThrow({ where: { cidr } });
  assert.equal(pool.status, "RESERVED", "a new range is not in service until staff say so");
  assert.equal(pool.ptr, "scan-fixture.e2e.test");
  const created = await prisma.auditLog.findFirstOrThrow({ where: { action: "egress.pool.create", target: `pool:${cidr}` } });
  assert.equal(created.actor, ADMIN_ACTOR);
  cleanup.push(() => prisma.auditLog.deleteMany({ where: { target: `pool:${cidr}` } }));

  const overlap = await submitForm(admin, "/admin/egress/pools/new", 'name="cidr"', { cidr, provider: "Test", region: "EU" });
  assert.match(overlap.location || "", /error=overlap/, "the same range cannot be added twice");

  const edited = await submitForm(admin, `/admin/egress/pools/${pool.id}`, 'name="provider"', { provider: "Renamed provider", region: "EU", ptr: "", notes: "", status: "OFFLINE" });
  assert.match(edited.location || "", /ok=pool-updated/);
  const after = await prisma.egressPool.findUniqueOrThrow({ where: { id: pool.id } });
  assert.equal(after.provider, "Renamed provider");
  assert.equal(after.status, "OFFLINE");
  assert.equal(after.ptr, null);
  assert.equal(after.cidr, cidr, "the range itself cannot be edited");
  const updated = await prisma.auditLog.findFirstOrThrow({ where: { action: "egress.pool.update", target: `pool:${cidr}` } });
  assert.deepEqual([...updated.meta.changed].sort(), ["notes", "provider", "ptr", "status"]);
  assert.equal(updated.meta.after.provider, "Renamed provider");

  const listed = await page("/admin/egress");
  assert.ok(listed.html.includes(cidr), "the range is on the egress page");
  assert.ok(listed.html.includes("Renamed provider"));
});

test("quarantining a range needs a reason and a tick, is audited, and can be released", async () => {
  const pool = await createFixturePool({ status: "ACTIVE" });
  cleanup.push(() => prisma.egressPool.deleteMany({ where: { id: pool.id } }));
  cleanup.push(() => prisma.auditLog.deleteMany({ where: { target: `pool:${pool.cidr}` } }));
  const status = async () => (await prisma.egressPool.findUniqueOrThrow({ where: { id: pool.id } })).status;
  const form = () => captureForms(admin, "/admin/egress").then((forms) => pickForm(forms, (item) => item.isAction && item.fields.some(([name, value]) => name === "id" && value === pool.id)));

  const noReason = await replayForm(admin, await form(), { reason: "", confirm: true });
  assert.match(noReason.location || "", /error=reason/);
  const noTick = await replayForm(admin, await form(), { reason: "Provider notice for the whole range" });
  assert.match(noTick.location || "", /error=confirm/);
  assert.equal(await status(), "ACTIVE", "nothing happened without both");

  const done = await replayForm(admin, await form(), { reason: "Provider notice for the whole range", confirm: true });
  assert.match(done.location || "", /ok=pool-quarantined/);
  assert.equal(await status(), "QUARANTINED");
  const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "egress.pool.quarantine", target: `pool:${pool.cidr}` } });
  assert.equal(row.actor, ADMIN_ACTOR);
  assert.equal(row.meta.reason, "Provider notice for the whole range");
  assert.equal(row.meta.previous, "ACTIVE");

  // The same form is now the release form.
  const released = await replayForm(admin, await form(), { reason: "Provider closed the notice", confirm: true });
  assert.match(released.location || "", /ok=pool-released/);
  assert.equal(await status(), "ACTIVE");
  assert.ok(await prisma.auditLog.findFirst({ where: { action: "egress.pool.release", target: `pool:${pool.cidr}` } }), "the release is audited too");
});

test("one address is quarantined and released through EgressIpState, with a reason, a tick and an audit row", async () => {
  const pool = await createFixturePool({ prefix: 30, status: "ACTIVE" });
  const ip = pool.cidr.split("/")[0].replace(/\d+$/, (last) => String(Number(last) + 1));
  cleanup.push(() => prisma.egressIpState.deleteMany({ where: { ip } }));
  cleanup.push(() => prisma.egressPool.deleteMany({ where: { id: pool.id } }));
  cleanup.push(() => prisma.auditLog.deleteMany({ where: { target: `ip:${ip}`, id: { notIn: [...earlier] } } }));
  const state = () => prisma.egressIpState.findUnique({ where: { ip } });
  const quarantineForm = async () => pickForm(await captureForms(admin, "/admin/egress"), (item) => item.isAction && item.html.includes('placeholder="203.0.113.10"'));
  // The fixture range is a random block of the documentation ranges, which other suites use too, and their
  // audit rows for an address of it can outlive their ranges. Only the rows written by this test count.
  const earlier = new Set((await prisma.auditLog.findMany({ where: { target: `ip:${ip}` }, select: { id: true } })).map((row) => row.id));
  const rowsOf = async (action) =>
    (await prisma.auditLog.findMany({ where: { action, target: `ip:${ip}` }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })).filter((row) => !earlier.has(row.id));

  const prefilled = await page(`/admin/egress?ip=${ip}`);
  assert.ok(prefilled.html.includes(`value="${ip}"`), "the Quarantine link of an address prefills the form");

  const invalid = await replayForm(admin, await quarantineForm(), { ip: "999.1.1.1", reason: "Listed on a blocklist today", confirm: true });
  assert.match(invalid.location || "", /error=ip/);
  const noTick = await replayForm(admin, await quarantineForm(), { ip, reason: "Listed on a blocklist today" });
  assert.match(noTick.location || "", /error=confirm/);
  const shortReason = await replayForm(admin, await quarantineForm(), { ip, reason: "bad", confirm: true });
  assert.match(shortReason.location || "", /error=reason/);
  assert.equal(await state(), null, "no state was written by the refused attempts");

  // A customer and a signed-out visitor replay the admin's form: refused, nothing written.
  const outsider = await customerClient();
  const asCustomer = await replayForm(outsider, await quarantineForm(), { ip, reason: "Listed on a blocklist today", confirm: true });
  assert.equal(asCustomer.status, 404);
  const signedOut = await replayForm(new Client(), await quarantineForm(), { ip, reason: "Listed on a blocklist today", confirm: true });
  assert.match(signedOut.location || "", /\/login/);
  assert.equal(await state(), null, "replays with other cookies changed nothing");

  const done = await replayForm(admin, await quarantineForm(), { ip, reason: "Listed on a blocklist today", confirm: true });
  assert.match(done.location || "", /ok=ip-quarantined/);
  const quarantined = await state();
  assert.equal(quarantined.status, "QUARANTINED");
  assert.equal(quarantined.poolId, pool.id, "the address is tied to its range");
  assert.equal(quarantined.reason, "Listed on a blocklist today");
  assert.equal(quarantined.updatedBy, ADMIN_ACTOR);
  const [row] = await rowsOf("egress.ip.quarantine");
  assert.ok(row, "the quarantine has its audit row");
  assert.equal(row.actor, ADMIN_ACTOR);
  assert.equal(row.meta.pool, pool.cidr);
  assert.ok(row.ip, "the audit row carries the caller's address");

  const again = await replayForm(admin, await quarantineForm(), { ip, reason: "Listed on a blocklist today", confirm: true });
  assert.match(again.location || "", /ok=ip-already-quarantined/, "a repeat changes nothing");
  assert.equal((await rowsOf("egress.ip.quarantine")).length, 1, "and writes no second audit row");

  const listed = await page("/admin/egress");
  assert.match(listed.html, new RegExp(`data-quarantined-ip="${ip.replaceAll(".", "\\.")}"`), "the address is listed as quarantined");
  assert.ok(listed.html.includes("Listed on a blocklist today"), "with its reason");
  // What quarantine does and does not do (the worker claim refuses a quarantined address, src/lib/worker-service.ts).
  assert.ok(listed.html.includes("A worker on a quarantined address is given no new run."), "the page says that no new run starts from it");
  assert.ok(listed.html.includes("A run that is already using the address goes on"), "and that a run in progress is not stopped by it");
  assert.match(listed.html, /Stop every run on this\s+address/, "with the button that does stop it");

  const releaseForm = pickForm(await captureForms(admin, "/admin/egress"), (item) => item.isAction && item.fields.some(([name, value]) => name === "ip" && value === ip));
  const released = await replayForm(admin, releaseForm, { reason: "Delisted, checked this morning", confirm: true });
  assert.match(released.location || "", /ok=ip-released/);
  assert.equal((await state()).status, "ACTIVE");
  assert.equal((await rowsOf("egress.ip.release")).length, 1, "the release has its audit row");
});

test("the egress page counts every run on a range and draws 24 hourly bars", async () => {
  const pool = await createFixturePool({ prefix: 30, status: "ACTIVE" });
  const ip = pool.cidr.split("/")[0];
  cleanup.push(() => prisma.egressPool.deleteMany({ where: { id: pool.id } }));
  // Seven runs on the range at once: more than the five the old page could count.
  await prisma.egressAssignment.createMany({
    data: Array.from({ length: 7 }, () => ({ poolId: pool.id, runId: fixtures.run.id, ip, status: "ACTIVE" })),
  });
  // Traffic in three different hours of the last day.
  const hour = 60 * 60 * 1000;
  const now = Date.now();
  await prisma.egressMetric.createMany({
    data: [2, 9, 20].map((hoursAgo, index) => ({
      poolId: pool.id,
      ip,
      bucketStart: new Date(Math.floor((now - hoursAgo * hour) / (5 * 60 * 1000)) * 5 * 60 * 1000),
      requests: 1000 + index,
      bytesIn: 5000n,
      bytesOut: 2000n,
      errors: index,
      blocklistHits: 0,
    })),
  });

  const { html } = await page("/admin/egress");
  const block = html.match(new RegExp(`data-pool="${pool.cidr.replaceAll(".", "\\.").replace("/", "\\/")}"[\\s\\S]*?<details`))?.[0] || "";
  assert.match(block.replace(/<!-- -->/g, ""), /7 runs on it now/, "all seven assignments are counted");
  assert.match(block.replace(/<!-- -->/g, ""), /3,003 requests/, "the range's requests of the last 24 hours");
  assert.match(html, /data-chart-bars="24"/, "one bar per hour");
  assert.equal((html.match(/UTC: [\d,]+ requests"/g) || []).length, 24, "24 bars, each labelled with its hour");
  assert.match(html, /Last 24 hours, UTC/);
});

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

test("the overview puts open abuse notices first and links to the console pages that exist", async () => {
  const { status, html } = await page("/admin");
  assert.equal(status, 200);
  assert.match(html, /data-attention="(overdue|tickets)"/, "the fixture ticket is open, so the abuse desk asks for attention");
  for (const href of ["/admin/abuse", "/admin/customers", "/admin/audit", "/admin/egress", "/admin/runs"]) {
    assert.ok(html.includes(`href="${href}"`), `links to ${href}`);
  }
  assert.ok(!/href="\/assessments\//.test(html), "no link into a customer's own pages");
});
