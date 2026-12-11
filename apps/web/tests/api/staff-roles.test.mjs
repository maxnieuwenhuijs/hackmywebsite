// S3d in docs/SIMULATION-OPEN-DECISIONS.md: staff levels and a second approver for money.
//
// Three staff roles, each read from its own list on every request (src/lib/staff-roles.ts):
//   SUPPORT  (SUPPORT_EMAILS) reads the console and works abuse tickets: log, link, answer, close
//   OPS      (OPS_EMAILS)     also stops runs, places holds, quarantines, handles mail and
//                             verifications, and moves money up to €100 at once
//   ADMIN    (ADMIN_EMAILS)   also the settings (workers, address ranges), approving money
//                             actions above €100 and resetting another staff member's second factor
// Every role passes the second factor first (S3c). Above €100 a refund, an adjustment (either
// way) or a clean-result credit is a request: "Waiting for a second approver." A different
// person with the Admin role approves it, only then does money move, and the audit row names
// both. Nobody approves their own request. A refused action changes nothing and says plainly
// that the role does not allow it.
//
// The staff of this file: TEST.supportEmail, TEST.opsEmail, and the seeded admin and the second
// admin. A form that a role is not given is taken from the page of a role that has it and
// posted with the other one's cookies, the way a forged request would be.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { captureForms, createFixturePool, freeFixtureCidr, listAdminActions, pickForm, replayForm } from "../support/admin.mjs";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST, WEB_ROOT } from "../support/env.mjs";
import { createCustomer, unique, uniqueEmail, uniqueHost } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { SKIP_NO_CHECKOUT, assertBooks, cleanCreditAwaitingReview, fakeSessionFor, fakeStripe, postForm, readPage } from "../support/money.mjs";
import { ensureStaffFactor, passSecondFactor } from "../support/staff-2fa.mjs";

const SUPPORT = TEST.supportEmail;
const OPS = TEST.opsEmail;
const ADMIN = TEST.adminEmail;
const SECOND_ADMIN = TEST.secondAdminEmail;
const LABEL = { SUPPORT: "Support", OPS: "Ops", ADMIN: "Admin" };
const WAITING = "Waiting for a second approver.";
const REDIRECT = [302, 303, 307, 308];

const tag = unique("roles");
const actor = (email) => `admin:${email}`;
const pageFor = (email) => `/admin/payments?q=${encodeURIComponent(email)}`;
const settle = (ms = 700) => new Promise((resolve) => setTimeout(resolve, ms));

/** Accounts, tickets, ranges and holds this file created, removed at the end. */
const made = { users: [], tickets: [], pools: [], ips: [], hosts: [], workers: [] };

/** One signed-in client per staff address, past its second factor, made when first needed. */
const signedIn = new Map();
async function as(email) {
  if (!signedIn.has(email)) {
    const client = new Client();
    await client.loginAs(email);
    signedIn.set(email, client);
  }
  return signedIn.get(email);
}

async function customer(prefix, options = {}) {
  const created = await createCustomer({ email: uniqueEmail(prefix), ...options });
  made.users.push(created.user.id);
  return created;
}

/** A customer who paid through Checkout on the fake Stripe server. Returns { client, user, payment }. */
async function paidByCard(cents) {
  const email = uniqueEmail("roles-card");
  const client = new Client();
  await client.loginAs(email);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  made.users.push(user.id);
  await postForm(client, "/wallet", 'name="amountCents"', { amountCents: cents });
  const pending = await prisma.payment.findFirstOrThrow({ where: { userId: user.id } });
  const session = await fakeSessionFor(pending.id);
  await fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: {} });
  return { client, user, payment: await prisma.payment.findUniqueOrThrow({ where: { id: pending.id } }) };
}

const refundsAtStripe = async (paymentId) => (await fakeStripe("/__state")).refunds.filter((refund) => refund.metadata?.paymentId === paymentId);

/** The HTML of one waiting money action on the payments page. */
function approvalItem(html, approvalId) {
  const start = html.indexOf(`data-approval="${approvalId}"`);
  if (start < 0) return "";
  return html.slice(start, html.indexOf("</li>", start));
}

const textOf = (html) =>
  html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");

/**
 * A refused action: back to the page that says the role does not allow it, which names the
 * role of the caller and the role the action needs, and says that nothing changed.
 */
async function expectRefused(client, result, { action, role, needs }) {
  assert.equal(result.status, 303, `${action}: refused with a redirect, not ${result.status}`);
  const url = new URL(result.location || "", TEST.appUrl);
  assert.equal(url.pathname, "/admin/not-allowed", `${action}: to the refusal page (${result.location})`);
  assert.equal(url.searchParams.get("action"), action);
  const page = await readPage(client, result.location);
  assert.equal(page.status, 200, `${action}: the refusal page opens`);
  assert.match(page.text, /Your role does not allow this\./);
  assert.match(page.text, new RegExp(`You are signed in with the ${LABEL[role]} role\\.`));
  assert.match(page.text, new RegExp(`needs the ${LABEL[needs]} role`));
  assert.match(page.text, /Nothing was changed\./);
}

before(async () => {
  await waitForApp();
});

after(async () => {
  if (made.users.length) {
    await prisma.moneyApproval?.deleteMany({ where: { userId: { in: made.users } } }).catch(() => undefined);
    await prisma.run.deleteMany({ where: { userId: { in: made.users } } });
    await prisma.runAuthorization.deleteMany({ where: { userId: { in: made.users } } });
    await prisma.ownershipProof.deleteMany({ where: { userId: { in: made.users } } });
    await prisma.user.deleteMany({ where: { id: { in: made.users } } });
  }
  if (made.tickets.length) await prisma.abuseTicket.deleteMany({ where: { id: { in: made.tickets } } });
  if (made.ips.length) await prisma.egressIpState.deleteMany({ where: { ip: { in: made.ips } } });
  if (made.pools.length) await prisma.egressPool.deleteMany({ where: { id: { in: made.pools } } });
  if (made.hosts.length) {
    await prisma.abuseFlag.updateMany({ where: { host: { in: made.hosts }, status: "open" }, data: { status: "released", clearedAt: new Date(), clearedBy: "test cleanup" } });
  }
  if (made.workers.length) await prisma.worker.deleteMany({ where: { name: { in: made.workers } } });
  await disconnect();
});

// ------------------------------------------------------------------ the roles

test("every staff role passes the second factor before the console opens, and the console names the role", async () => {
  for (const [email, role] of [
    [SUPPORT, "SUPPORT"],
    [OPS, "OPS"],
  ]) {
    const fresh = new Client();
    await fresh.loginAs(email, { secondFactor: false });
    await ensureStaffFactor(email);
    const first = await fresh.fetch("/admin");
    await first.arrayBuffer().catch(() => undefined);
    assert.ok(REDIRECT.includes(first.status), `${email}: GET /admin answered ${first.status}, expected the second factor first`);
    assert.equal(first.headers.get("location"), "/login/two-factor?next=%2Fadmin", `${email}: to the code page`);

    await passSecondFactor(fresh, email);
    const home = await readPage(fresh, "/admin");
    assert.equal(home.status, 200, `${email}: the console opens after the code`);
    assert.ok(home.html.includes(`data-staff-role="${role}"`), `${email}: the console names the role ${role}`);
    assert.match(home.text, new RegExp(`${LABEL[role]} role`));
    const stored = await prisma.user.findUniqueOrThrow({ where: { email } });
    assert.equal(stored.role, role, `${email}: the stored role follows the list`);
    signedIn.set(email, fresh);
  }

  const admin = await as(ADMIN);
  assert.ok((await readPage(admin, "/admin")).html.includes('data-staff-role="ADMIN"'));

  // A customer is not staff: the console does not exist for them.
  const outsider = new Client();
  await outsider.loginAs(uniqueEmail("roles-outsider"));
  const refused = await outsider.fetch("/admin");
  await refused.arrayBuffer().catch(() => undefined);
  assert.equal(refused.status, 404);
});

// ------------------------------------------------------------------ SUPPORT

test("SUPPORT sees the abuse queue, logs a notice, records the answer and closes the ticket, but is given no containment", async () => {
  const support = await as(SUPPORT);
  const admin = await as(ADMIN);

  const queue = await readPage(support, "/admin/abuse");
  assert.equal(queue.status, 200);
  assert.match(queue.text, /Notices, by deadline\./, "the abuse queue");

  // Log a notice through the form.
  const sender = `soc-${tag}@reporter.e2e.test`;
  const created = await postForm(support, "/admin/abuse/new", 'name="sender"', { sender, channel: "email", nature: "scan", sourceIp: "198.51.100.231", target: uniqueHost("roles-target") });
  assert.equal(created.status, 303);
  const ticketId = (created.location || "").match(/\/admin\/abuse\/([^?]+)\?ok=created/)?.[1];
  assert.ok(ticketId, `redirects to the ticket (${created.location})`);
  made.tickets.push(ticketId);
  const ticket = await prisma.abuseTicket.findUniqueOrThrow({ where: { id: ticketId } });
  assert.equal(ticket.createdBy, actor(SUPPORT));
  assert.ok((await readPage(support, `/admin/abuse?q=${encodeURIComponent(ticket.reference)}`)).html.includes(ticket.reference), "the ticket is in the queue");

  // The ticket page: the answer and the close are there, containment is not.
  const pagePath = `/admin/abuse/${ticketId}`;
  const page = await readPage(support, pagePath);
  assert.equal(page.status, 200);
  assert.match(page.text, /I sent the acknowledgement/);
  assert.match(page.text, /Close the ticket/);
  for (const absent of ["Quarantine this address", "Place a hold", "Stop every run on this address"]) {
    assert.ok(!page.text.includes(absent), `SUPPORT is not given "${absent}"`);
  }
  assert.ok(page.html.includes("data-role-note"), "the step says that containment needs another role");
  const forAdmin = await readPage(admin, pagePath);
  assert.match(forAdmin.text, /Quarantine this address/, "an admin is given the quarantine form on the same ticket");

  // Acknowledge and close: abuse replies are SUPPORT's work.
  const acknowledged = await postForm(support, pagePath, "I sent the acknowledgement");
  assert.match(acknowledged.location || "", /ok=acknowledged/);
  const closed = await postForm(support, pagePath, 'name="resolution"', { resolution: "false-positive", note: "No run of ours matched the notice", confirm: "on" });
  assert.match(closed.location || "", /ok=closed/);
  const after = await prisma.abuseTicket.findUniqueOrThrow({ where: { id: ticketId } });
  assert.equal(after.status, "closed");
  assert.equal(after.closedBy, SUPPORT);
  const rows = await prisma.auditLog.findMany({ where: { target: `abuse:${ticket.reference}`, action: { in: ["abuse.ticket.acknowledge", "abuse.ticket.close"] } } });
  assert.deepEqual(rows.map((row) => row.actor), [actor(SUPPORT), actor(SUPPORT)]);

  // Quarantine from another open ticket, with the admin's form: refused, the address stays in service.
  // An address of a documentation block that no range, run or worker uses now.
  const ip = (await freeFixtureCidr(30)).split("/")[0].replace(/\d+$/, (last) => String(Number(last) + 1));
  const stateBefore = await prisma.egressIpState.findUnique({ where: { ip } });
  const open = await prisma.abuseTicket.create({
    data: { reference: `AB-R-${unique("q")}`.toUpperCase(), receivedAt: new Date(), channel: "email", sender, deadlineAt: new Date(Date.now() + 86_400_000), sourceIp: ip, nature: "scan", createdBy: "admin:fixture" },
  });
  made.tickets.push(open.id);
  const quarantine = pickForm(await captureForms(admin, `/admin/abuse/${open.id}`), `Take ${ip} out of service`);
  const forged = await replayForm(support, quarantine, { reason: "Forged by the support role", confirm: true });
  await expectRefused(support, forged, { action: "egress.ip.quarantine", role: "SUPPORT", needs: "OPS" });
  assert.deepEqual(await prisma.egressIpState.findUnique({ where: { ip } }), stateBefore, "nothing was quarantined");
  assert.equal(await prisma.auditLog.count({ where: { action: "egress.ip.quarantine", target: `ip:${ip}`, actor: actor(SUPPORT) } }), 0);
});

test("SUPPORT sees no refund button on the payments page, and a forged refund or adjustment is refused with nothing changed", async () => {
  const support = await as(SUPPORT);
  const admin = await as(ADMIN);
  const { user } = await customer("roles-support", { balanceCents: 20_000 });
  const payment = await prisma.payment.findFirstOrThrow({ where: { userId: user.id } });

  const page = await readPage(support, pageFor(user.email));
  assert.equal(page.status, 200, "SUPPORT reads the payments page");
  assert.match(page.text, /Money in and out\./);
  assert.ok(page.html.includes(user.email), "with the customer's payments");
  assert.ok(!/name="amountEur"/.test(page.html), "no refund and no adjustment form");
  assert.ok(!/>Refund unused credit<\/summary>/.test(page.html), 'no "Refund unused credit" to open');
  for (const button of ["Send back to card", "Remove credit", "Apply adjustment", "Approve credit", "Mark handled"]) {
    assert.ok(!page.text.includes(button), `no "${button}"`);
  }
  const forAdmin = await readPage(admin, pageFor(user.email));
  assert.ok(/>Refund unused credit<\/summary>/.test(forAdmin.html) && forAdmin.text.includes("Remove credit"), "an admin is given the refund on the same page");
  assert.ok(page.html.includes("data-role-note"), "the page says which role the money actions need");

  // No slack: the test before this one ends with a refusal of its own, which can be less than a second old.
  const since = new Date();
  const refund = pickForm(await captureForms(admin, pageFor(user.email)), `value="${payment.id}"`);
  await expectRefused(support, await replayForm(support, refund, { amountEur: "10", reason: "Forged by the support role" }), { action: "payment.refund", role: "SUPPORT", needs: "OPS" });
  const adjust = pickForm(await captureForms(admin, "/admin/payments"), 'name="email"');
  await expectRefused(support, await replayForm(support, adjust, { email: user.email, amountEur: "25", reason: "Forged by the support role" }), {
    action: "wallet.adjust",
    role: "SUPPORT",
    needs: "OPS",
  });

  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 20_000, "nothing moved");
  assert.deepEqual(state.kinds, ["TOPUP"]);
  assert.equal(state.refunds.length, 0);
  assert.equal(await prisma.moneyApproval.count({ where: { userId: user.id } }), 0, "nothing waits for approval either");
  assert.equal(await prisma.auditLog.count({ where: { userId: user.id, action: { in: ["payment.refund", "wallet.adjust"] } } }), 0);
  const refusals = await prisma.auditLog.findMany({ where: { action: "staff.refused", actor: actor(SUPPORT), createdAt: { gte: since } } });
  assert.deepEqual(refusals.map((row) => row.meta.action).sort(), ["payment.refund", "wallet.adjust"], "each refusal is in the audit log");
  for (const row of refusals) assert.deepEqual([row.meta.role, row.meta.needs], ["SUPPORT", "OPS"]);
});

// ------------------------------------------------------------------ OPS and the threshold

test("OPS refunds €50 at once with a ledger entry, and up to €100 an adjustment acts at once as well", async () => {
  const ops = await as(OPS);
  const { user } = await customer("roles-ops", { balanceCents: 20_000 });
  const payment = await prisma.payment.findFirstOrThrow({ where: { userId: user.id } });

  const refunded = await postForm(ops, pageFor(user.email), `value="${payment.id}"`, { amountEur: "50", reason: "Customer asked for part of it back" });
  assert.deepEqual([refunded.status, refunded.location], [303, "/admin/payments?ok=refunded"]);
  let state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 15_000);
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents]), [
    ["TOPUP", 20_000],
    ["REFUND", -5_000],
  ]);
  assert.deepEqual(state.refunds.map((row) => [row.amountCents, row.status]), [[5_000, "succeeded"]]);
  const rows = await prisma.auditLog.findMany({ where: { action: "payment.refund", target: `payment:${payment.id}` } });
  assert.deepEqual(rows.map((row) => [row.actor, row.meta.cents]), [[actor(OPS), 5_000]]);
  assert.equal(rows[0].meta.approvedBy, undefined, "no second person was needed");

  // Exactly €100 is not above the threshold.
  const adjusted = await postForm(ops, "/admin/payments", 'name="email"', { email: user.email, amountEur: "100", reason: "Goodwill, exactly the limit" });
  assert.equal(adjusted.location, "/admin/payments?ok=adjusted");
  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 25_000);
  assert.equal(await prisma.moneyApproval.count({ where: { userId: user.id } }), 0, "nothing had to wait");
});

test("OPS asks for a €500 card refund: Waiting for a second approver; an ADMIN approves, only then the ledger and Stripe move, and the audit row names both", { skip: SKIP_NO_CHECKOUT }, async () => {
  const ops = await as(OPS);
  const admin = await as(ADMIN);
  const secondAdmin = await as(SECOND_ADMIN);
  const { user, payment } = await paidByCard(100_000);

  const asked = await postForm(ops, pageFor(user.email), `value="${payment.id}"`, { amountEur: "500", reason: "Customer cancelled the project" });
  assert.deepEqual([asked.status, asked.location], [303, "/admin/payments?ok=approval-requested"]);
  const told = await readPage(ops, asked.location);
  assert.ok(told.text.includes(WAITING), `OPS reads "${WAITING}"`);

  // Nothing moved: no ledger row, no refund, nothing sent to Stripe.
  let state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 100_000);
  assert.deepEqual(state.kinds, ["TOPUP"]);
  assert.equal(state.refunds.length, 0);
  assert.equal((await refundsAtStripe(payment.id)).length, 0);
  const approval = await prisma.moneyApproval.findFirstOrThrow({ where: { userId: user.id } });
  assert.deepEqual(
    [approval.kind, approval.status, approval.amountCents, approval.paymentId, approval.requestedBy, approval.reason],
    ["refund", "pending", 50_000, payment.id, actor(OPS), "Customer cancelled the project"],
  );
  const request = await prisma.auditLog.findFirstOrThrow({ where: { action: "money.approval.request", target: `approval:${approval.id}` } });
  assert.deepEqual([request.actor, request.meta.kind, request.meta.cents, request.userId], [actor(OPS), "refund", 50_000, user.id]);

  // On the page the request waits, and OPS has no button to approve it.
  const opsPage = await readPage(ops, pageFor(user.email));
  assert.ok(approvalItem(opsPage.html, approval.id).includes(WAITING), "the request is listed as waiting");
  assert.ok(!opsPage.html.includes(`data-approval-approve="${approval.id}"`), "OPS is given no approve button");

  // OPS approves its own request with an admin's form: refused, nothing moves.
  const approveForm = pickForm(await captureForms(admin, pageFor(user.email)), `data-approval-approve="${approval.id}"`);
  await expectRefused(ops, await replayForm(ops, approveForm), { action: "money.approval.approve", role: "OPS", needs: "ADMIN" });
  assert.equal((await prisma.moneyApproval.findUniqueOrThrow({ where: { id: approval.id } })).status, "pending");
  assert.equal((await assertBooks(user.id)).balanceCents, 100_000, "still nothing moved");
  assert.equal((await refundsAtStripe(payment.id)).length, 0);

  // An admin approves: now the credit leaves the wallet and Stripe sends the money back.
  const approved = await replayForm(admin, approveForm);
  assert.deepEqual([approved.status, approved.location], [303, "/admin/payments?ok=refunded"]);
  await settle();
  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 50_000);
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents]), [
    ["TOPUP", 100_000],
    ["REFUND", -50_000],
  ]);
  assert.deepEqual(state.refunds.map((row) => [row.amountCents, row.status, row.reason]), [[50_000, "succeeded", "Customer cancelled the project"]]);
  assert.deepEqual((await refundsAtStripe(payment.id)).map((refund) => refund.amount), [50_000]);
  const decided = await prisma.moneyApproval.findUniqueOrThrow({ where: { id: approval.id } });
  assert.deepEqual([decided.status, decided.decidedBy], ["approved", actor(ADMIN)]);

  // Both names in the audit row of the refund, and in the row of the approval.
  const refundRow = await prisma.auditLog.findFirstOrThrow({ where: { action: "payment.refund", target: `payment:${payment.id}` } });
  assert.deepEqual(
    [refundRow.actor, refundRow.meta.cents, refundRow.meta.requestedBy, refundRow.meta.approvedBy, refundRow.meta.approvalId],
    [actor(ADMIN), 50_000, actor(OPS), actor(ADMIN), approval.id],
  );
  const approveRow = await prisma.auditLog.findFirstOrThrow({ where: { action: "money.approval.approve", target: `approval:${approval.id}` } });
  assert.deepEqual([approveRow.actor, approveRow.meta.requestedBy, approveRow.meta.approvedBy], [actor(ADMIN), actor(OPS), actor(ADMIN)]);

  // The same request approved a second time moves nothing more.
  const again = await replayForm(secondAdmin, approveForm);
  assert.equal(again.location, "/admin/payments?error=approval-gone");
  assert.equal((await assertBooks(user.id)).balanceCents, 50_000);
  assert.equal((await refundsAtStripe(payment.id)).length, 1);
});

test("nobody approves their own request: the admin who asked is refused, a different admin approves, and both names are in the audit row", async () => {
  const admin = await as(ADMIN);
  const secondAdmin = await as(SECOND_ADMIN);
  const { user } = await customer("roles-self", { balanceCents: 5_000 });

  const asked = await postForm(admin, "/admin/payments", 'name="email"', { email: user.email, amountEur: "150", reason: "Goodwill for a lost weekend" });
  assert.equal(asked.location, "/admin/payments?ok=approval-requested", "an admin asks like everyone else above €100");
  assert.ok((await readPage(admin, asked.location)).text.includes(WAITING));
  const approval = await prisma.moneyApproval.findFirstOrThrow({ where: { userId: user.id, status: "pending" } });
  assert.deepEqual([approval.kind, approval.amountCents, approval.requestedBy], ["adjustment", 15_000, actor(ADMIN)]);
  assert.equal((await assertBooks(user.id)).balanceCents, 5_000, "nothing moved");

  // The admin who asked is given no approve button, and another admin's form does not work for them either.
  const own = await readPage(admin, pageFor(user.email));
  assert.ok(!own.html.includes(`data-approval-approve="${approval.id}"`));
  assert.match(textOf(approvalItem(own.html, approval.id)), /You asked for this\. A different person with the Admin role approves it\./);
  const approveForm = pickForm(await captureForms(secondAdmin, pageFor(user.email)), `data-approval-approve="${approval.id}"`);
  const self = await replayForm(admin, approveForm);
  assert.deepEqual([self.status, self.location], [303, "/admin/payments?error=own-request"]);
  assert.match((await readPage(admin, self.location)).text, /You asked for this yourself\. A different person with the Admin role approves it\. Nothing changed\./);
  assert.equal((await prisma.moneyApproval.findUniqueOrThrow({ where: { id: approval.id } })).status, "pending");
  assert.equal((await assertBooks(user.id)).balanceCents, 5_000);

  // The second admin approves.
  const approved = await replayForm(secondAdmin, approveForm);
  assert.equal(approved.location, "/admin/payments?ok=adjusted");
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 20_000);
  assert.deepEqual([state.ledger.at(-1).kind, state.ledger.at(-1).amountCents], ["ADJUSTMENT", 15_000]);
  const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "wallet.adjust", target: `user:${user.id}` } });
  assert.deepEqual(
    [row.actor, row.meta.cents, row.meta.reason, row.meta.requestedBy, row.meta.approvedBy],
    [actor(SECOND_ADMIN), 15_000, "Goodwill for a lost weekend", actor(ADMIN), actor(SECOND_ADMIN)],
  );
  const notices = await prisma.notification.findMany({ where: { userId: user.id, kind: "adjustment" } });
  assert.deepEqual(notices.map((notice) => notice.title), ["Support added €150.00 to your balance"], "the customer is told once, when the money moved");

  // A removal above €100 is a money action too.
  const removal = await postForm(secondAdmin, "/admin/payments", 'name="email"', { email: user.email, amountEur: "-120", reason: "Correction of a double credit" });
  assert.equal(removal.location, "/admin/payments?ok=approval-requested");
  assert.equal((await assertBooks(user.id)).balanceCents, 20_000);
  const removalApproval = await prisma.moneyApproval.findFirstOrThrow({ where: { userId: user.id, status: "pending" } });
  assert.equal(removalApproval.amountCents, -12_000);
});

test("a request that is rejected moves nothing, and approving a clean-result credit waits for a second approver too", async () => {
  const ops = await as(OPS);
  const secondAdmin = await as(SECOND_ADMIN);
  const { user, domain } = await customer("roles-credit", { verifiedDomain: true });
  const { refund, creditCents } = await cleanCreditAwaitingReview({ userId: user.id, domain });

  const asked = await postForm(ops, pageFor(user.email), `value="${refund.id}"`, { decision: "approve", note: "Coverage report checked" });
  assert.equal(asked.location, "/admin/payments?ok=approval-requested");
  const page = await readPage(ops, pageFor(user.email));
  const reviewSection = page.html.slice(page.html.indexOf('id="review-heading"'));
  assert.ok(textOf(reviewSection.slice(0, reviewSection.indexOf("</section>"))).includes(WAITING), "the credit says it waits for a second approver");
  assert.equal((await assertBooks(user.id)).balanceCents, 0, "nothing was credited");
  assert.equal((await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status, "pending_review");
  const approval = await prisma.moneyApproval.findFirstOrThrow({ where: { userId: user.id } });
  assert.deepEqual([approval.kind, approval.amountCents, approval.refundId, approval.requestedBy], ["clean_credit", creditCents, refund.id, actor(OPS)]);

  // Rejected with a note: nothing moves and the credit is back for a decision.
  const rejectForm = pickForm(await captureForms(secondAdmin, pageFor(user.email)), `data-approval-reject="${approval.id}"`);
  assert.equal((await replayForm(secondAdmin, rejectForm, { note: "" })).location, "/admin/payments?error=reject-note");
  const rejected = await replayForm(secondAdmin, rejectForm, { note: "The coverage report does not match the run" });
  assert.equal(rejected.location, "/admin/payments?ok=approval-rejected");
  const decided = await prisma.moneyApproval.findUniqueOrThrow({ where: { id: approval.id } });
  assert.deepEqual([decided.status, decided.decidedBy, decided.note], ["rejected", actor(SECOND_ADMIN), "The coverage report does not match the run"]);
  assert.equal((await assertBooks(user.id)).balanceCents, 0, "nothing moved");
  assert.equal((await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status, "pending_review", "the credit waits for a decision again");
  const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "money.approval.reject", target: `approval:${approval.id}` } });
  assert.deepEqual([row.actor, row.meta.requestedBy, row.meta.note], [actor(SECOND_ADMIN), actor(OPS), "The coverage report does not match the run"]);
  assert.ok((await readPage(ops, pageFor(user.email))).html.includes(`value="${refund.id}"`), "the decision form is back");
});

// ------------------------------------------------------------------ the matrix

test("the role matrix: SUPPORT is refused what OPS may do, OPS is refused what only ADMIN may do, and nothing changes", async () => {
  const support = await as(SUPPORT);
  const ops = await as(OPS);
  const admin = await as(ADMIN);
  const since = new Date(Date.now() - 1000);

  // SUPPORT and the mail console: no buttons, and a forged one is refused.
  const mail = await readPage(support, "/admin/email");
  assert.equal(mail.status, 200, "SUPPORT reads the mail console");
  assert.ok(!mail.text.includes("Run the mail job now"), "without its buttons");
  const flush = pickForm(await captureForms(admin, "/admin/email"), "Run the mail job now");
  await expectRefused(support, await replayForm(support, flush), { action: "email.flush", role: "SUPPORT", needs: "OPS" });
  assert.equal(await prisma.auditLog.count({ where: { action: "email.flush", actor: actor(SUPPORT) } }), 0);

  // SUPPORT cannot place a hold, OPS can.
  const host = uniqueHost("roles-hold");
  made.hosts.push(host);
  const holdForm = pickForm(await captureForms(admin, "/admin/abuse/holds"), 'name="value"');
  const holdValues = { scope: "host", value: host, reason: `Roles test ${tag}: waiting for the owner`, confirm: true };
  await expectRefused(support, await replayForm(support, holdForm, holdValues), { action: "hold.place", role: "SUPPORT", needs: "OPS" });
  assert.equal(await prisma.abuseFlag.count({ where: { host } }), 0, "no hold from SUPPORT");
  const placed = await replayForm(ops, holdForm, holdValues);
  assert.match(placed.location || "", /ok=hold-placed/, "OPS places the hold");
  const flag = await prisma.abuseFlag.findFirstOrThrow({ where: { host } });
  assert.equal(flag.createdBy, actor(OPS));

  // OPS quarantines and releases an address on the egress page.
  const pool = await createFixturePool({ prefix: 30, status: "ACTIVE" });
  made.pools.push(pool.id);
  const ip = pool.cidr.split("/")[0].replace(/\d+$/, (last) => String(Number(last) + 1));
  made.ips.push(ip);
  const quarantineForm = pickForm(await captureForms(ops, "/admin/egress"), (form) => form.isAction && form.html.includes('placeholder="203.0.113.10"'));
  const quarantined = await replayForm(ops, quarantineForm, { ip, reason: `Roles test ${tag}: blocklist entry`, confirm: true });
  assert.match(quarantined.location || "", /ok=ip-quarantined/);
  assert.equal((await prisma.egressIpState.findUniqueOrThrow({ where: { ip } })).updatedBy, actor(OPS));

  // OPS is not given the settings: no "Add a range", no worker registration, no new token.
  const egress = await readPage(ops, "/admin/egress");
  assert.ok(!egress.html.includes('href="/admin/egress/pools/new"'), "no Add a range for OPS");
  const workers = await readPage(ops, "/admin/workers");
  assert.equal(workers.status, 200);
  assert.ok(!workers.text.includes("Register worker"), "no worker registration for OPS");
  assert.ok(!workers.text.includes("New token"), "no new token for OPS");
  const adminWorkers = await readPage(admin, "/admin/workers");
  assert.ok(adminWorkers.text.includes("Register worker"), "an admin registers workers");

  // OPS registers a worker or adds a range with an admin's form: refused, nothing created.
  const name = `roles-${Date.now().toString(36)}`;
  made.workers.push(name);
  const register = pickForm(await captureForms(admin, "/admin/workers"), (form) => form.isAction && form.html.includes('name="name"'));
  await expectRefused(ops, await replayForm(ops, register, { name, egressIp: "", egressRange: "" }), { action: "worker.register", role: "OPS", needs: "ADMIN" });
  assert.equal(await prisma.worker.count({ where: { name } }), 0, "no worker was registered");
  const newRange = pickForm(await captureForms(admin, "/admin/egress/pools/new"), 'name="cidr"');
  const opsRangePage = await readPage(ops, "/admin/egress/pools/new");
  assert.ok(!/name="cidr"/.test(opsRangePage.html), "OPS is shown no range form");
  await expectRefused(ops, await replayForm(ops, newRange, { cidr: "192.0.2.248/30", provider: `Roles ${tag}`, region: "TEST" }), {
    action: "egress.pool.create",
    role: "OPS",
    needs: "ADMIN",
  });
  assert.equal(await prisma.egressPool.count({ where: { provider: `Roles ${tag}` } }), 0, "no range was added");

  // OPS resets the second factor of another staff member: refused, the factor stays.
  const staffUser = await prisma.user.findUniqueOrThrow({ where: { email: SECOND_ADMIN } });
  await ensureStaffFactor(SECOND_ADMIN);
  const staffPage = `/admin/customers/${staffUser.id}`;
  assert.ok(!(await readPage(ops, staffPage)).html.includes("data-reset-second-factor"), "OPS is shown no reset");
  const reset = pickForm(await captureForms(admin, staffPage), 'name="userId"');
  await expectRefused(ops, await replayForm(ops, reset, { reason: "Forged by the ops role", confirm: true }), { action: "staff.2fa.reset", role: "OPS", needs: "ADMIN" });
  assert.ok(await prisma.staffTwoFactor.findUnique({ where: { userId: staffUser.id } }), "the second factor is still on");
  assert.equal(await prisma.auditLog.count({ where: { action: "staff.2fa.reset", target: `user:${staffUser.id}`, createdAt: { gte: since } } }), 0);

  // Every refusal of this test is in the audit log with who, which action and which role it needs.
  const refusals = await prisma.auditLog.findMany({ where: { action: "staff.refused", createdAt: { gte: since } }, orderBy: { createdAt: "asc" } });
  const mine = refusals.filter((row) => [actor(SUPPORT), actor(OPS)].includes(row.actor)).map((row) => [row.actor, row.meta.action, row.meta.needs]);
  for (const expected of [
    [actor(SUPPORT), "email.flush", "OPS"],
    [actor(SUPPORT), "hold.place", "OPS"],
    [actor(OPS), "worker.register", "ADMIN"],
    [actor(OPS), "egress.pool.create", "ADMIN"],
    [actor(OPS), "staff.2fa.reset", "ADMIN"],
  ]) {
    assert.ok(mine.some((row) => JSON.stringify(row) === JSON.stringify(expected)), `refusal ${expected.join(" ")} is audited`);
  }
});

test("every staff action checks its lowest role right after requireAdmin(), and the matrix is the decided one", () => {
  // The role matrix of S3d, written out here: every server action of the console and the key it checks.
  const ACTIONS = {
    "src/app/admin/abuse/actions.ts": {
      createTicketAction: "abuse.ticket.create",
      updateTicketAction: "abuse.ticket.update",
      linkRunAction: "abuse.ticket.link_run",
      unlinkRunAction: "abuse.ticket.unlink_run",
      acknowledgeTicketAction: "abuse.ticket.acknowledge",
      quarantineSourceIpAction: "egress.ip.quarantine",
      closeTicketAction: "abuse.ticket.close",
      reopenTicketAction: "abuse.ticket.reopen",
    },
    "src/app/admin/abuse/contain-actions.ts": {
      stopRunAction: "run.kill",
      stopAddressAction: "run.kill_address",
      withdrawReportAction: "report.withdraw",
      placeHoldAction: "hold.place",
      resolveHoldAction: "hold.resolve",
    },
    "src/app/admin/runs/actions.ts": {
      stopRunAction: "run.cancel",
      killRunAction: "run.kill",
      killByIpAction: "run.kill_address",
      placeHoldAction: "hold.place",
      resolveHoldAction: "hold.resolve",
      releaseReviewAction: "run.review",
    },
    "src/app/admin/customers/actions.ts": {
      reissueDeliveryAction: "delivery.reissue",
      resetSecondFactorAction: "staff.2fa.reset",
      logEmailChangeAction: "account.email.request",
      applyEmailChangeAction: "account.email.apply",
      cancelEmailChangeAction: "account.email.cancel",
      logDeletionAction: "account.delete.request",
      verifyDeletionAction: "account.delete.verify",
      decideDeletionAction: "account.delete.decide",
      cancelDeletionAction: "account.delete.cancel",
    },
    "src/app/admin/egress/actions.ts": {
      createPoolAction: "egress.pool.create",
      updatePoolAction: "egress.pool.update",
      quarantinePoolAction: "egress.pool.quarantine",
      releasePoolAction: "egress.pool.release",
      quarantineIpAction: "egress.ip.quarantine",
      releaseIpAction: "egress.ip.release",
    },
    "src/app/admin/email/actions.ts": {
      flushEmailAction: "email.flush",
      retryEmailAction: "email.retry",
      removeSuppressionAction: "email.suppression.remove",
      resetSignInLimitAction: "email.sign_in_limit.reset",
      sendTestMailAction: "email.test",
    },
    "src/app/admin/payments/actions.ts": {
      refundPaymentAction: "payment.refund",
      resyncPaymentAction: "payment.resync",
      adjustWalletAction: "wallet.adjust",
      handleFailedRefundAction: "payment.refund.handled",
      decideCleanCreditAction: "clean_credit.decide",
      approveMoneyAction: "money.approval.approve",
      rejectMoneyAction: "money.approval.reject",
    },
    "src/app/admin/verifications/actions.ts": {
      approveRequestAction: "domain.approve",
      rejectRequestAction: "domain.reject",
      revokeDomainAction: "domain.revoke",
      mailboxSwitchAction: "domain.mailbox.switch",
      mailboxLiftAction: "domain.mailbox.lift",
      recheckDomainAction: "domain.recheck",
    },
    "src/app/admin/workers/actions.ts": {
      registerWorkerAction: "worker.register",
      rotateWorkerTokenAction: "worker.rotate_token",
      setWorkerStatusAction: "worker.status",
      updateWorkerEgressAction: "worker.egress.update",
    },
  };
  // The lowest role per key: SUPPORT reads and works abuse tickets, OPS runs the service and
  // moves money up to €100, ADMIN has the settings, the second approval and staff accounts.
  const ROLES = {
    "abuse.ticket.create": "SUPPORT",
    "abuse.ticket.update": "SUPPORT",
    "abuse.ticket.link_run": "SUPPORT",
    "abuse.ticket.unlink_run": "SUPPORT",
    "abuse.ticket.acknowledge": "SUPPORT",
    "abuse.ticket.close": "SUPPORT",
    "abuse.ticket.reopen": "SUPPORT",
    "run.cancel": "OPS",
    "run.kill": "OPS",
    "run.kill_address": "OPS",
    "hold.place": "OPS",
    "hold.resolve": "OPS",
    "report.withdraw": "OPS",
    "delivery.reissue": "OPS",
    // Phase 3 of the fixed packages: releasing the report of a Deep test after its expert review.
    "run.review": "OPS",
    "egress.ip.quarantine": "OPS",
    "egress.ip.release": "OPS",
    "egress.pool.quarantine": "OPS",
    "egress.pool.release": "OPS",
    "egress.pool.create": "ADMIN",
    "egress.pool.update": "ADMIN",
    "domain.approve": "OPS",
    "domain.reject": "OPS",
    "domain.revoke": "OPS",
    "domain.recheck": "OPS",
    "domain.mailbox.switch": "OPS",
    "domain.mailbox.lift": "OPS",
    "email.flush": "OPS",
    "email.retry": "OPS",
    "email.suppression.remove": "OPS",
    "email.sign_in_limit.reset": "OPS",
    "email.test": "OPS",
    "worker.status": "OPS",
    "worker.register": "ADMIN",
    "worker.rotate_token": "ADMIN",
    "worker.egress.update": "ADMIN",
    "payment.refund": "OPS",
    "wallet.adjust": "OPS",
    "clean_credit.decide": "OPS",
    "payment.resync": "OPS",
    "payment.refund.handled": "OPS",
    "money.approval.approve": "ADMIN",
    "money.approval.reject": "ADMIN",
    // S3b: a customer's change of sign-in address. Support stays read-only.
    "account.email.request": "OPS",
    "account.email.apply": "OPS",
    "account.email.cancel": "OPS",
    // S3a: the steps of a deletion, and the export route of the customer page. Only the owner (Admin) overrides the refund rule.
    "account.delete.request": "OPS",
    "account.export": "OPS",
    "account.delete.verify": "OPS",
    "account.delete.decide": "OPS",
    "account.delete.override": "ADMIN",
    "account.delete.cancel": "OPS",
    "staff.2fa.reset": "ADMIN",
  };

  const source = fs.readFileSync(path.join(WEB_ROOT, "src", "lib", "staff-roles.ts"), "utf8");
  const start = source.indexOf("export const STAFF_ACTIONS");
  assert.ok(start >= 0, "src/lib/staff-roles.ts declares STAFF_ACTIONS");
  const block = source.slice(start, source.indexOf("} as const satisfies", start));
  const declared = Object.fromEntries([...block.matchAll(/"([a-z0-9_.]+)":\s*"(SUPPORT|OPS|ADMIN)"/g)].map((match) => [match[1], match[2]]));
  assert.deepEqual(declared, ROLES, "the app's matrix is the decided one");

  const actions = listAdminActions();
  const problems = [];
  for (const action of actions) {
    const expected = ACTIONS[action.file]?.[action.name];
    if (!expected) {
      problems.push(`${action.file}: ${action.name} is not in the role matrix`);
      continue;
    }
    const open = action.body.indexOf("{", action.body.indexOf(")"));
    const body = action.body.slice(open + 1).replace(/^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, "");
    const match = body.match(/^const\s+admin\s*=\s*await\s+requireAdmin\(\);\s*await\s+requireStaffAction\(admin,\s*"([^"]+)"\);/);
    if (!match) problems.push(`${action.file}: ${action.name} does not check its role right after requireAdmin()`);
    else if (match[1] !== expected) problems.push(`${action.file}: ${action.name} checks "${match[1]}", the matrix says "${expected}"`);
  }
  for (const [file, names] of Object.entries(ACTIONS)) {
    for (const name of Object.keys(names)) if (!actions.some((action) => action.file === file && action.name === name)) problems.push(`${file}: ${name} is in the matrix but not in the code`);
  }
  assert.deepEqual(problems, [], problems.join("\n  "));
});
