// /admin/payments over HTTP: who gets in, and what staff can do with money there.
// Refunds of unused credit (to the card through the fake Stripe server, or off the
// balance for other providers), re-sync of a payment whose webhook never came,
// manual adjustments, the clean-credit review queue and the books check.
// Every action must leave an audit row with the admin as actor.
//
// Above €100 a refund, an adjustment or approving a clean-result credit waits for a second
// approver (S3d): the seeded admin asks, the second admin approves. The roles and the
// threshold themselves are tested in tests/api/staff-roles.test.mjs.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { addBalance, createCustomer, createVerifiedDomain, unique, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import {
  SKIP_NO_CHECKOUT,
  SKIP_NO_WEBHOOK,
  assertBooks,
  cleanCreditAwaitingReview,
  fakeSessionFor,
  fakeStripe,
  heldRun,
  paidSessionFor,
  pendingStripePayment,
  postForm,
  postStripeWebhook,
  readPage,
  stripeEvent,
} from "../support/money.mjs";

const ADMIN_ACTOR = `admin:${TEST.adminEmail}`;
const SECOND_ADMIN_ACTOR = `admin:${TEST.secondAdminEmail}`;
let admin;
let secondAdminClient = null;

before(async () => {
  await waitForApp();
  admin = new Client();
  await admin.loginAs(TEST.adminEmail);
});

/** The second admin, who approves what the seeded admin asked for above €100 (S3d). */
async function secondAdmin() {
  if (!secondAdminClient) {
    secondAdminClient = new Client();
    await secondAdminClient.loginAs(TEST.secondAdminEmail);
  }
  return secondAdminClient;
}

/** The money action of this customer that waits for a second approver, approved by the second admin. Returns the redirect. */
async function approveWaiting(userId, email) {
  const approval = await prisma.moneyApproval.findFirstOrThrow({ where: { userId, status: "pending" }, orderBy: { createdAt: "desc" } });
  const result = await postForm(await secondAdmin(), pageFor(email), `data-approval-approve="${approval.id}"`, {});
  return { ...result, approval };
}

after(async () => {
  await disconnect();
});

const pageFor = (email) => `/admin/payments?q=${encodeURIComponent(email)}`;

async function customer({ balanceCents = 0, verifiedDomain = false } = {}) {
  return createCustomer({ email: uniqueEmail("money-admin"), balanceCents, verifiedDomain });
}

/** A customer who paid through Checkout on the fake Stripe server. Returns { client, user, payment }. */
async function paidByCard(cents = 5000) {
  const email = uniqueEmail("money-card");
  const client = new Client();
  await client.loginAs(email);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  await postForm(client, "/wallet", 'name="amountCents"', { amountCents: cents });
  const pending = await prisma.payment.findFirstOrThrow({ where: { userId: user.id } });
  const session = await fakeSessionFor(pending.id);
  await fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: {} });
  return { client, user, payment: await prisma.payment.findUniqueOrThrow({ where: { id: pending.id } }) };
}

const refundsAtStripe = async (paymentId) => (await fakeStripe("/__state")).refunds.filter((refund) => refund.metadata?.paymentId === paymentId);
const audits = (target, action) => prisma.auditLog.findMany({ where: { target, action }, orderBy: { createdAt: "asc" } });
const settle = (ms = 700) => new Promise((resolve) => setTimeout(resolve, ms));

// -------------------------------------------------------------------- access

test("the payments console is for staff only: no page, no data and no actions for anyone else", async () => {
  const { user } = await customer({ balanceCents: 5000 });
  const payment = await prisma.payment.findFirstOrThrow({ where: { userId: user.id } });

  const anonymous = new Client();
  const signedOut = await anonymous.fetch("/admin/payments");
  assert.ok([302, 303, 307].includes(signedOut.status), `signed out: ${signedOut.status}`);
  assert.match(signedOut.headers.get("location") || "", /\/login/);

  // The request a browser sends when it claims to have the admin layout already.
  const tree = ["", { children: ["admin", { children: ["__PAGE__", {}] }] }, null, null, 16];
  // (The filtered address would echo the email from its own query string, so the plain page is asked for:
  // the customer's payment is the newest one and would be on it.)
  for (const path of ["/admin/payments", pageFor(user.email)]) {
    const forged = await fetch(`${TEST.appUrl}${path}`, {
      headers: { RSC: "1", "Next-Router-State-Tree": encodeURIComponent(JSON.stringify(tree)), "Next-Url": "/admin" },
      redirect: "manual",
    });
    const forgedBody = await forged.text();
    if (path === "/admin/payments") assert.equal(forgedBody.includes(user.email), false, "no customer data in a forged partial render");
    for (const marker of ["Money in and out.", "Paid with", "Manual adjustment", payment.id, "€50.00"]) {
      assert.equal(forgedBody.includes(marker), false, `a forged partial render of ${path} does not contain "${marker}"`);
    }
  }

  const visitor = new Client();
  await visitor.loginAs(uniqueEmail("money-visitor"));
  const asCustomer = await visitor.fetch("/admin/payments");
  const customerBody = await asCustomer.text();
  assert.equal(asCustomer.status, 404, "a customer gets a 404");
  for (const marker of [user.email, "Money in and out.", "Paid with", "Manual adjustment", payment.id]) {
    assert.equal(customerBody.includes(marker), false, `the 404 for a customer does not contain "${marker}"`);
  }

  // A customer who somehow has the form (here: copied from the admin's page) still cannot use it.
  const adminPage = await admin.get(pageFor(user.email));
  const html = await adminPage.text();
  const form = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map((match) => match[0]).find((candidate) => candidate.includes(`value="${payment.id}"`));
  assert.ok(form, "the admin sees the refund form of this payment");
  const body = new FormData();
  for (const input of form.matchAll(/<input\b[^>]*type="hidden"[^>]*>/gi)) {
    body.append(input[0].match(/name="([^"]*)"/)[1], input[0].match(/value="([^"]*)"/)?.[1] ?? "");
  }
  body.append("reason", "Trying my luck");
  for (const client of [visitor, anonymous]) {
    const response = await client.fetch("/admin/payments", { method: "POST", headers: { origin: TEST.appUrl }, body });
    await response.arrayBuffer().catch(() => undefined);
    assert.notEqual(response.headers.get("location"), "/admin/payments?ok=refunded");
  }
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000, "nothing was refunded");
  assert.equal(state.refunds.length, 0);
});

test("staff see a payment with its state and what is still unused", async () => {
  const { user, domain } = await customer({ balanceCents: 20_000, verifiedDomain: true });
  await heldRun({ userId: user.id, domain, budgetCents: 15_000 });
  const page = await readPage(admin, pageFor(user.email));
  assert.equal(page.status, 200);
  assert.match(page.text, /Money in and out\./);
  assert.match(page.text, new RegExp(`${user.email.replaceAll(".", "\\.")} test \€200\\.00 Paid`));
  assert.match(page.text, /UTC €50\.00 Refund/, "only what is not held for the run is refundable");
  assert.match(page.text, /This payment did not go through Stripe: the credit is removed, no money is sent\./);
});

test("payments of a customer who has no wallet row yet are listed, and every action on them answers", async () => {
  // An account exists from the first sign-in; its wallet row is written with the first
  // credit. A payment can therefore be on record before there is a wallet.
  const email = uniqueEmail("money-nowallet");
  const user = await prisma.user.create({ data: { email, name: "No wallet yet", emailVerified: new Date() } });
  const pending = await pendingStripePayment(user.id, 5000);
  const paid = await prisma.payment.create({
    data: { userId: user.id, provider: "test", providerId: `test-${randomUUID()}`, amountCents: 7000, status: "PAID", raw: { mode: "test" } },
  });
  const noWallet = async () => (await prisma.wallet.count({ where: { userId: user.id } })) === 0;
  assert.ok(await noWallet());

  for (const path of [pageFor(email), `${pageFor(email)}&status=PAID`, `${pageFor(email)}&status=PENDING`, "/admin/payments"]) {
    const page = await readPage(admin, path);
    assert.equal(page.status, 200, `${path} renders`);
    assert.match(page.text, /Money in and out\./);
  }
  const page = await readPage(admin, pageFor(email));
  const escaped = email.replaceAll(".", "\\.");
  assert.match(page.text, new RegExp(`${escaped} test \€70\\.00 Paid \\d{2} \\w{3} \\d{4}, \\d{2}:\\d{2} UTC \€0\\.00`), "paid, and nothing of it is in a wallet to refund");
  assert.match(page.text, new RegExp(`${escaped} stripe \€50\\.00 Not paid yet`));
  assert.equal(page.html.includes(`value="${paid.id}"`), false, "no refund is offered where nothing can be refunded");
  assert.ok(await noWallet(), "looking at the page writes nothing");

  // A refund posted anyway (the form of another payment, pointed at this one) is refused with a reason.
  const other = await customer({ balanceCents: 5000 });
  const otherPayment = await prisma.payment.findFirstOrThrow({ where: { userId: other.user.id } });
  const forced = await postForm(admin, pageFor(other.user.email), `value="${otherPayment.id}"`, { paymentId: paid.id, amountEur: "10", reason: "Trying it anyway" });
  assert.deepEqual([forced.status, forced.location], [303, "/admin/payments?error=refund-exceeds"]);

  // Re-sync of the pending one: Stripe does not know that session, nothing changes.
  const resync = await postForm(admin, pageFor(email), `value="${pending.id}"`, {});
  assert.deepEqual([resync.status, resync.location], [303, "/admin/payments?error=resync-failed"]);
  assert.equal((await prisma.payment.findUnique({ where: { id: pending.id } })).status, "PENDING");
  assert.equal((await audits(`payment:${pending.id}`, "payment.resync")).length, 1);

  // A manual adjustment gives the customer their wallet, with books that add up.
  const adjusted = await postForm(admin, "/admin/payments", 'name="email"', { email, amountEur: "25", reason: "Goodwill" });
  assert.equal(adjusted.location, "/admin/payments?ok=adjusted");
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 2500);
  assert.deepEqual(state.kinds, ["ADJUSTMENT"]);
  assert.equal((await readPage(admin, pageFor(email))).status, 200);

  // The customer's own wallet page works from the first visit as well.
  const fresh = new Client();
  await fresh.loginAs(uniqueEmail("money-nowallet"));
  const wallet = await readPage(fresh, "/wallet");
  assert.equal(wallet.status, 200);
  assert.match(wallet.text, /Available now €0\.00/);
});

// ------------------------------------------------------------------- refunds

test("refunding a top-up that did not go through Stripe removes the unused credit and is audited", async () => {
  // €150: both refunds stay at or under €100, so they act at once (above that a second approver decides, S3d).
  const { user } = await customer({ balanceCents: 15_000 });
  const payment = await prisma.payment.findFirstOrThrow({ where: { userId: user.id } });

  const partly = await postForm(admin, pageFor(user.email), `value="${payment.id}"`, { amountEur: "80", reason: "Customer asked for it" });
  assert.deepEqual([partly.status, partly.location], [303, "/admin/payments?ok=refunded"]);
  let state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 7_000);
  assert.deepEqual(state.refunds.map((refund) => [refund.amountCents, refund.status, refund.reason]), [[8000, "succeeded", "Customer asked for it"]]);
  assert.equal(state.payments[0].status, "PAID");

  const rest = await postForm(admin, pageFor(user.email), `value="${payment.id}"`, { amountEur: "", reason: "And the rest" });
  assert.equal(rest.location, "/admin/payments?ok=refunded");
  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.equal(state.payments[0].status, "REFUNDED");
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents]), [
    ["TOPUP", 15_000],
    ["REFUND", -8000],
    ["REFUND", -7_000],
  ]);

  const rows = await audits(`payment:${payment.id}`, "payment.refund");
  assert.deepEqual(rows.map((row) => [row.actor, row.meta.cents, row.meta.reason]), [
    [ADMIN_ACTOR, 8000, "Customer asked for it"],
    [ADMIN_ACTOR, 7_000, "And the rest"],
  ]);
  assert.ok(rows[0].ip, "the audit row carries the caller's address");

  const page = await readPage(admin, `${pageFor(user.email)}&ok=refunded`);
  assert.match(page.text, /€150\.00 Refunded/);
  assert.match(page.text, /Refund done\. The credit left the wallet/, "the result of the last action is shown");
});

test("a refund that is too large, has no reason or no real amount changes nothing", async () => {
  const { user, domain } = await customer({ balanceCents: 20_000, verifiedDomain: true });
  await heldRun({ userId: user.id, domain, budgetCents: 15_000 });
  const payment = await prisma.payment.findFirstOrThrow({ where: { userId: user.id } });
  const attempt = (values) => postForm(admin, pageFor(user.email), `value="${payment.id}"`, values);

  assert.equal((await attempt({ amountEur: "50.01", reason: "More than is unused" })).location, "/admin/payments?error=refund-exceeds");
  assert.equal((await attempt({ amountEur: "200", reason: "Including held money" })).location, "/admin/payments?error=refund-exceeds");
  assert.equal((await attempt({ amountEur: "10", reason: "" })).location, "/admin/payments?error=reason");
  assert.equal((await attempt({ amountEur: "abc", reason: "Not a number" })).location, "/admin/payments?error=amount");
  assert.equal((await attempt({ amountEur: "-5", reason: "Negative" })).location, "/admin/payments?error=amount");
  assert.equal((await attempt({ amountEur: "0", reason: "Zero" })).location, "/admin/payments?error=amount");
  assert.equal((await postForm(admin, pageFor(user.email), `value="${payment.id}"`, { paymentId: "no-such-payment", reason: "Unknown payment" })).location, "/admin/payments?error=not-found");

  const state = await assertBooks(user.id);
  assert.deepEqual([state.balanceCents, state.heldCents, state.refunds.length], [20_000, 15_000, 0]);
  assert.equal((await audits(`payment:${payment.id}`, "payment.refund")).length, 0, "a refused refund leaves no refund in the audit log");
  assert.match((await readPage(admin, "/admin/payments?error=refund-exceeds")).text, /That is more than is left unused of this top-up\./);
});

test("refunding a card payment sends the money back through Stripe, and Stripe's own report adds nothing", { skip: SKIP_NO_CHECKOUT }, async () => {
  const { user, payment } = await paidByCard(5000);
  const page = await readPage(admin, pageFor(user.email));
  assert.match(page.text, /The credit leaves the wallet first, then Stripe returns the money to the card\./);

  const partly = await postForm(admin, pageFor(user.email), `value="${payment.id}"`, { amountEur: "20", reason: "Customer asked for it" });
  assert.equal(partly.location, "/admin/payments?ok=refunded");
  const sent = await refundsAtStripe(payment.id);
  assert.deepEqual(sent.map((refund) => [refund.amount, refund.payment_intent]), [[2000, payment.paymentIntentId]]);
  // A card top-up has a Stripe invoice since S3f, so the refund is a credit note on it and the card refund is that credit note's.
  const notes = (await fakeStripe("/__state")).creditNotes.filter((note) => note.metadata?.paymentId === payment.id);
  assert.deepEqual(notes.map((note) => note.refunds.map((refund) => refund.refund)), [[sent[0].id]]);

  await settle(); // Stripe reports the refund back through the webhook as well.
  let state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 3000, "taken out once, not again when Stripe reported it");
  assert.deepEqual(state.refunds.map((refund) => [refund.amountCents, refund.status]), [[2000, "succeeded"]]);
  assert.equal(sent[0].metadata.refundId, state.refunds[0].id);
  assert.equal(state.payments[0].status, "PAID");

  const rest = await postForm(admin, pageFor(user.email), `value="${payment.id}"`, { reason: "The rest too" });
  assert.equal(rest.location, "/admin/payments?ok=refunded");
  await settle();
  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.equal(state.payments[0].status, "REFUNDED");
  assert.deepEqual((await refundsAtStripe(payment.id)).map((refund) => refund.amount), [2000, 3000]);
  assert.deepEqual((await audits(`payment:${payment.id}`, "payment.refund.settled")).map((row) => row.actor), [ADMIN_ACTOR, ADMIN_ACTOR]);
  assert.equal(await prisma.notification.count({ where: { userId: user.id, title: "Refund sent" } }), 2, "the customer is told each time");
});

test("when Stripe refuses a refund the credit returns to the wallet and staff are told", { skip: SKIP_NO_CHECKOUT }, async () => {
  const { user, payment } = await paidByCard(5000);
  await fakeStripe("/__fail", { method: "POST", body: { route: "refunds.create", status: 402, type: "card_error", message: "The card account is closed" } });
  const result = await postForm(admin, pageFor(user.email), `value="${payment.id}"`, { amountEur: "50", reason: "Customer asked for it" });
  assert.equal(result.location, "/admin/payments?error=refund-not-sent");

  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000, "the credit is back");
  assert.deepEqual(state.kinds, ["TOPUP", "REFUND", "ADJUSTMENT"]);
  assert.deepEqual(state.refunds.map((refund) => refund.status), ["not_sent"]);
  assert.equal(state.payments[0].status, "PAID");
  assert.equal((await refundsAtStripe(payment.id)).length, 0);
  const failed = await audits(`payment:${payment.id}`, "payment.refund.not_sent");
  assert.equal(failed.length, 1);
  assert.equal(failed[0].actor, ADMIN_ACTOR);
  assert.match(failed[0].meta.detail, /card account is closed/);
  assert.match((await readPage(admin, "/admin/payments?error=refund-not-sent")).text, /Stripe did not accept the refund\. The credit is back in the wallet and no money was sent\./);
  const page = await readPage(admin, pageFor(user.email));
  assert.equal(page.html.includes(`value="${state.refunds[0].id}"`), false, "staff saw it fail, so it does not wait in the queue");
  assert.match(page.text, /Send back to card/, "and the refund can be tried again");

  // The same refund works once Stripe accepts it.
  const retry = await postForm(admin, pageFor(user.email), `value="${payment.id}"`, { amountEur: "50", reason: "Second try" });
  assert.equal(retry.location, "/admin/payments?ok=refunded");
  await settle();
  assert.equal((await assertBooks(user.id)).balanceCents, 0);
});

test("a card refund that fails at the bank later returns to the wallet and waits in the queue until staff mark it handled", { skip: SKIP_NO_CHECKOUT }, async () => {
  const { client, user, payment } = await paidByCard(5000);
  const refunded = await postForm(admin, pageFor(user.email), `value="${payment.id}"`, { amountEur: "20", reason: "Customer asked for it" });
  assert.equal(refunded.location, "/admin/payments?ok=refunded");
  await settle();
  const [sent] = await refundsAtStripe(payment.id);
  const ours = (await assertBooks(user.id)).refunds[0];
  assert.deepEqual([ours.status, ours.amountCents, sent.metadata.refundId], ["succeeded", 2000, ours.id]);

  // Days later the bank returns the money to Stripe, and Stripe says so, twice.
  const event = stripeEvent("refund.failed", { ...sent, status: "failed", failure_reason: "expired_or_canceled_card" });
  const first = await postStripeWebhook({ event });
  assert.deepEqual([first.status, first.body], [200, { received: true, result: "refund-failed", paymentId: payment.id, restoredCents: 2000 }]);
  assert.equal((await postStripeWebhook({ event })).body.result, "duplicate");

  let state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000, "the credit is back");
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents]), [
    ["TOPUP", 5000],
    ["REFUND", -2000],
    ["ADJUSTMENT", 2000],
  ]);
  assert.deepEqual(state.refunds.map((refund) => refund.status), ["failed"]);
  assert.equal(state.payments[0].status, "PAID");
  assert.deepEqual(
    (await audits(`payment:${payment.id}`, "payment.refund.failed")).map((row) => [row.actor, row.meta.refundId, row.meta.restoredCents, row.meta.providerRefundId, row.meta.detail]),
    [["system", ours.id, 2000, sent.id, "expired_or_canceled_card"]],
    "one audit row for the two reports",
  );

  // Staff see what happened and what to do about it.
  const queue = await readPage(admin, pageFor(user.email));
  assert.match(queue.text, /Card refunds that did not arrive/);
  assert.match(queue.text, /Agree with the customer how the money is returned, for example by bank transfer, and remove the credit with a manual adjustment once it is paid\./);
  assert.match(queue.text, new RegExp(`\€20\\.00 refund to ${user.email.replaceAll(".", "\\.")}`));
  assert.match(queue.text, /Stripe accepted this refund and reported later that it failed\. Stripe said: expired or canceled card\. €20\.00 is back in the wallet and the customer was told\./);
  assert.match(queue.text, new RegExp(`Stripe refund ${sent.id}`));
  assert.ok(queue.html.includes(`value="${ours.id}"`), "with a form to mark it handled");

  // No second refund to a card that sent one back: the form is gone and the action refuses.
  assert.match(queue.text, /A refund of this top-up to the card failed before, so it cannot be sent to that card again\./);
  assert.doesNotMatch(queue.text, /Send back to card/);
  const other = await paidByCard(5000);
  const forced = await postForm(admin, pageFor(other.user.email), `value="${other.payment.id}"`, { paymentId: payment.id, amountEur: "10", reason: "Second try" });
  assert.equal(forced.location, "/admin/payments?error=refund-failed-before");
  assert.match((await readPage(admin, "/admin/payments?error=refund-failed-before")).text, /it cannot be sent to that card again\. Return the money another way/);
  assert.equal((await refundsAtStripe(payment.id)).length, 1, "nothing more was sent to Stripe");

  // The form is for staff: the customer cannot close their own failed refund.
  const form = [...queue.html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map((match) => match[0]).find((candidate) => candidate.includes(`value="${ours.id}"`));
  const body = new FormData();
  for (const input of form.matchAll(/<input\b[^>]*type="hidden"[^>]*>/gi)) {
    body.append(input[0].match(/name="([^"]*)"/)[1], input[0].match(/value="([^"]*)"/)?.[1] ?? "");
  }
  body.append("note", "I say it is fine");
  const tried = await client.fetch("/admin/payments", { method: "POST", headers: { origin: TEST.appUrl }, body });
  await tried.arrayBuffer().catch(() => undefined);
  assert.equal((await prisma.refund.findUnique({ where: { id: ours.id } })).status, "failed");

  const handle = (values) => postForm(admin, pageFor(user.email), `value="${ours.id}"`, values);
  assert.equal((await handle({ note: "" })).location, "/admin/payments?error=handled-note", "what was done must be written down");
  assert.equal((await handle({ note: "Paid back by bank transfer" })).location, "/admin/payments?ok=refund-handled");
  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000, "marking it handled moves no money");
  assert.deepEqual(state.refunds.map((refund) => refund.status), ["failed_handled"]);
  assert.deepEqual((await audits(`payment:${payment.id}`, "payment.refund.handled")).map((row) => [row.actor, row.meta.refundId, row.meta.note]), [
    [ADMIN_ACTOR, ours.id, "Paid back by bank transfer"],
  ]);
  const after = await readPage(admin, `${pageFor(user.email)}&ok=refund-handled`);
  assert.equal(after.html.includes(`value="${ours.id}"`), false, "it left the queue");
  assert.match(after.text, /Marked as handled\. Your note is in the audit log\./);

  const wallet = await readPage(client, "/wallet");
  assert.match(wallet.text, /Adjustment Refund could not be sent: credit returned/);
  assert.match(wallet.text, /Available now €50\.00/);
  const notices = await prisma.notification.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" }, select: { title: true } });
  assert.deepEqual(notices.map((notice) => notice.title), ["Balance added", "Refund sent", "Refund could not be sent"]);
});

// ------------------------------------------------------------------ disputes

test("card disputes are listed for staff: the open ones first, then what the bank decided in the last 90 days", { skip: SKIP_NO_WEBHOOK }, async () => {
  // Four customers that one filter finds together, each with a paid card top-up of €50.00.
  const tag = unique("dsp");
  const paid = async (name) => {
    const { user } = await createCustomer({ email: `${tag}-${name}@e2e.test` });
    const pending = await pendingStripePayment(user.id, 5000);
    const answer = await postStripeWebhook({ event: stripeEvent("checkout.session.completed", paidSessionFor(pending)) });
    assert.equal(answer.body.result, "credited");
    return { user, payment: await prisma.payment.findUniqueOrThrow({ where: { id: pending.id } }) };
  };
  const disputeOf = (payment) => ({ id: `dp_test_${randomUUID()}`, object: "dispute", amount: 5000, currency: "eur", charge: "ch_test_1", payment_intent: payment.paymentIntentId, status: "needs_response" });
  const report = async (type, object) => assert.equal((await postStripeWebhook({ event: stripeEvent(type, object) })).body.changed, true, type);

  const open = await paid("open");
  const won = await paid("won");
  const lost = await paid("lost");
  const old = await paid("old");

  const openDispute = disputeOf(open.payment);
  await report("charge.dispute.created", openDispute);

  // €20.00 of this top-up is gone from the wallet before the dispute arrives.
  const removed = await postForm(admin, "/admin/payments", 'name="email"', { email: won.user.email, amountEur: "-20", reason: "Correction before the dispute" });
  assert.equal(removed.location, "/admin/payments?ok=adjusted");
  const wonDispute = disputeOf(won.payment);
  await report("charge.dispute.created", wonDispute);
  await report("charge.dispute.closed", { ...wonDispute, status: "won" });

  const lostDispute = disputeOf(lost.payment);
  await report("charge.dispute.created", lostDispute);
  await report("charge.dispute.closed", { ...lostDispute, status: "lost" });

  // Decided 91 days ago: no longer on the page.
  const oldDispute = disputeOf(old.payment);
  await report("charge.dispute.created", oldDispute);
  await report("charge.dispute.closed", { ...oldDispute, status: "lost" });
  await prisma.auditLog.updateMany({
    where: { action: "payment.dispute.lost", target: `payment:${old.payment.id}` },
    data: { createdAt: new Date(Date.now() - 91 * 24 * 60 * 60 * 1000) },
  });

  const page = await readPage(admin, `/admin/payments?q=${tag}`);
  assert.equal(page.status, 200);
  const sectionHtml = page.html.slice(page.html.indexOf('id="disputes-heading"'));
  const section = sectionHtml.slice(0, sectionHtml.indexOf("</section>"));
  const text = section.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ");

  assert.match(text, /Card disputes/);
  assert.match(text, /An open dispute has to be answered in the Stripe dashboard before the bank's deadline: this page only follows the outcome\./);
  assert.match(text, /\d+ open/, "the number of open disputes, of all customers");
  const when = "\\d{2} \\w{3} \\d{4}, \\d{2}:\\d{2} UTC";
  const row = (email) => text.slice(text.indexOf(`disputed by ${email}`)).split("show the payment")[0];

  assert.match(row(open.user.email), new RegExp(`^disputed by ${open.user.email.replaceAll(".", "\\.")} \€50\\.00 was taken out of the wallet\\. The bank has not decided yet\\. top-up of \€50\\.00 on ${when} · opened ${when} · Stripe dispute ${openDispute.id} ·`));
  assert.match(
    row(won.user.email),
    new RegExp(`\€30\\.00 was taken out of the wallet: the other \€20\\.00 was no longer there\\. The bank decided for us on ${when} and \€30\\.00 went back to the wallet\\. top-up of \€50\\.00 on`),
  );
  assert.match(
    row(lost.user.email),
    new RegExp(`\€50\\.00 was taken out of the wallet\\. The bank decided for the cardholder on ${when}: the payment was reversed and the credit stays out\\. top-up of \€50\\.00 on`),
  );
  assert.equal(text.includes(old.user.email), false, "a dispute decided more than 90 days ago is no longer listed");
  for (const [who, state] of [[open, "Open"], [won, "Won"], [lost, "Lost"]]) {
    assert.match(text.slice(text.indexOf(`disputed by ${who.user.email}`)), new RegExp(`^disputed by \\S+ .*? show the payment ${state}\\b`), `${state}: the state of the dispute`);
    assert.match(text, new RegExp(`\€50\\.00 disputed by ${who.user.email.replaceAll(".", "\\.")}`), "the disputed amount");
    // The link leads to the customer's payments, at this payment.
    const link = `href="/admin/payments?q=${encodeURIComponent(who.user.email)}#payment-${who.payment.id}"`;
    assert.ok(section.includes(link), `${state}: ${link}`);
    const target = await readPage(admin, `/admin/payments?q=${encodeURIComponent(who.user.email)}`);
    assert.ok(target.html.includes(`id="payment-${who.payment.id}"`), `${state}: the payment is in the list the link opens`);
  }
  // Open before decided, and the latest decision first.
  const order = [open, lost, won].map((who) => text.indexOf(`disputed by ${who.user.email}`));
  assert.deepEqual([...order].sort((a, b) => a - b), order, "open first, then the decided ones, newest decision first");

  // The wallets are what the page says.
  assert.equal((await assertBooks(open.user.id)).balanceCents, 0);
  assert.equal((await assertBooks(won.user.id)).balanceCents, 3000);
  assert.equal((await assertBooks(lost.user.id)).balanceCents, 0);
  // Nobody but staff gets to see any of it.
  const visitor = new Client();
  await visitor.loginAs(uniqueEmail("money-visitor"));
  const refused = await visitor.fetch(`/admin/payments?q=${tag}`);
  const body = await refused.text();
  assert.equal(refused.status, 404);
  assert.equal(body.includes("Card disputes") || body.includes(openDispute.id), false);
});

// ------------------------------------------------------------------- re-sync

test("re-sync credits a payment that was paid at Stripe but whose webhook never arrived", { skip: SKIP_NO_CHECKOUT }, async () => {
  const email = uniqueEmail("money-card");
  const client = new Client();
  await client.loginAs(email);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  await postForm(client, "/wallet", 'name="amountCents"', { amountCents: 5000 });
  const payment = await prisma.payment.findFirstOrThrow({ where: { userId: user.id } });
  const session = await fakeSessionFor(payment.id);

  const page = await readPage(admin, pageFor(email));
  assert.match(page.text, /Not paid yet/);
  assert.match(page.text, /Re-sync with Stripe/);

  const unchanged = await postForm(admin, pageFor(email), `value="${payment.id}"`, {});
  assert.equal(unchanged.location, "/admin/payments?ok=resync-unchanged");
  assert.equal((await assertBooks(user.id)).balanceCents, 0);

  await fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: { deliver: false } });
  const credited = await postForm(admin, pageFor(email), `value="${payment.id}"`, {});
  assert.equal(credited.location, "/admin/payments?ok=resync-credited");
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000);
  assert.equal(state.payments[0].status, "PAID");
  assert.deepEqual((await audits(`payment:${payment.id}`, "payment.resync")).map((row) => [row.actor, row.meta.result]), [
    [ADMIN_ACTOR, "waiting"],
    [ADMIN_ACTOR, "credited"],
  ]);
});

test("re-sync closes a payment whose checkout expired at Stripe", { skip: SKIP_NO_CHECKOUT }, async () => {
  const email = uniqueEmail("money-card");
  const client = new Client();
  await client.loginAs(email);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  await postForm(client, "/wallet", 'name="amountCents"', { amountCents: 5000 });
  const payment = await prisma.payment.findFirstOrThrow({ where: { userId: user.id } });
  const session = await fakeSessionFor(payment.id);
  await fakeStripe(`/__sessions/${session.id}/expire`, { method: "POST", body: { deliver: false } });

  const closed = await postForm(admin, pageFor(email), `value="${payment.id}"`, {});
  assert.equal(closed.location, "/admin/payments?ok=resync-closed");
  const row = await prisma.payment.findUnique({ where: { id: payment.id } });
  assert.deepEqual([row.status, row.raw.reason], ["FAILED", "checkout_expired"]);
  assert.equal((await assertBooks(user.id)).balanceCents, 0);
});

// --------------------------------------------------------------- adjustments

test("a manual adjustment adds or removes credit, shows its reason to the customer and is audited", async () => {
  const { user } = await customer({ balanceCents: 5000 });
  const adjust = (values) => postForm(admin, "/admin/payments", 'name="email"', { email: user.email, ...values });

  assert.equal((await adjust({ amountEur: "25.50", reason: "Goodwill for a delayed run" })).location, "/admin/payments?ok=adjusted");
  assert.equal((await adjust({ amountEur: "-10", reason: "Correction of a double credit" })).location, "/admin/payments?ok=adjusted");
  let state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000 + 2550 - 1000);
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents]), [
    ["TOPUP", 5000],
    ["ADJUSTMENT", 2550],
    ["ADJUSTMENT", -1000],
  ]);
  assert.deepEqual((await audits(`user:${user.id}`, "wallet.adjust")).map((row) => [row.actor, row.meta.cents, row.meta.reason]), [
    [ADMIN_ACTOR, 2550, "Goodwill for a delayed run"],
    [ADMIN_ACTOR, -1000, "Correction of a double credit"],
  ]);
  assert.match((await readPage(admin, "/admin/payments?ok=adjusted")).text, /Adjustment applied\. The customer sees it in their ledger with your reason\. They were also told in the portal and by mail\./);

  assert.equal((await adjust({ amountEur: "-9999", reason: "More than there is" })).location, "/admin/payments?error=adjust-exceeds");
  assert.equal((await adjust({ amountEur: "10", reason: "" })).location, "/admin/payments?error=reason");
  assert.equal((await adjust({ amountEur: "ten", reason: "Not a number" })).location, "/admin/payments?error=amount");
  assert.equal((await adjust({ amountEur: "0", reason: "Zero" })).location, "/admin/payments?error=amount");
  assert.equal((await adjust({ email: "nobody-here@e2e.test", amountEur: "10", reason: "Unknown account" })).location, "/admin/payments?error=no-customer");
  state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 6550, "refused adjustments change nothing");

  // The customer is told about each adjustment that happened, with the reason staff gave (the mail: money-mail.test.mjs).
  const notices = await prisma.notification.findMany({ where: { userId: user.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  assert.deepEqual(notices.map((notice) => [notice.kind, notice.title, notice.body, notice.href]), [
    ["adjustment", "Support added €25.50 to your balance", "Our support team added €25.50 to your balance. It can be used for 42 days. The reason given: Goodwill for a delayed run.", "/wallet"],
    ["adjustment", "Support removed €10.00 from your balance", "Our support team removed €10.00 from your balance. The reason given: Correction of a double credit.", "/wallet"],
  ]);

  const owner = new Client();
  await owner.loginAs(user.email);
  const wallet = await readPage(owner, "/wallet");
  assert.match(wallet.text, /Adjustment Adjustment by support: Goodwill for a delayed run/);
  assert.match(wallet.text, /Available now €65\.50/);
});

test("staff cannot adjust the balance of their own account: the console refuses with a plain message and nothing moves", async () => {
  // The seeded admin tries it on their own account. A refusal writes nothing, so the seeded rows stay as they are.
  const self = await prisma.user.findUniqueOrThrow({ where: { email: TEST.adminEmail } });
  const since = new Date(Date.now() - 1000);
  const before = await prisma.wallet.findUnique({ where: { userId: self.id } });
  const rowsBefore = await prisma.ledgerEntry.count({ where: { userId: self.id } });

  const page = await readPage(admin, "/admin/payments");
  assert.match(page.text, /The customer gets a notice and a mail with your reason, and sees it in their ledger\. You cannot adjust your own account\./, "the form says so before anyone tries");
  for (const [email, amountEur] of [
    [TEST.adminEmail, "100"],
    [TEST.adminEmail.toUpperCase(), "100"],
    [TEST.adminEmail, "-1"],
  ]) {
    const result = await postForm(admin, "/admin/payments", 'name="email"', { email, amountEur, reason: "A gift to myself" });
    assert.deepEqual([result.status, result.location], [303, "/admin/payments?error=own-account"], `${email} ${amountEur}`);
  }
  const refused = await readPage(admin, "/admin/payments?error=own-account");
  assert.match(refused.text, /You cannot adjust the balance of your own account, or decide a credit on it\. Ask another staff member to do it\. Nothing changed\./);

  const after = await prisma.wallet.findUnique({ where: { userId: self.id } });
  assert.deepEqual([after?.balanceCents, after?.heldCents], [before?.balanceCents, before?.heldCents], "nothing moved");
  assert.equal(await prisma.ledgerEntry.count({ where: { userId: self.id } }), rowsBefore, "no ledger row");
  assert.equal(await prisma.auditLog.count({ where: { target: `user:${self.id}`, action: "wallet.adjust", createdAt: { gte: since } } }), 0, "no adjustment on record");
  assert.equal(await prisma.notification.count({ where: { userId: self.id, kind: "adjustment", createdAt: { gte: since } } }), 0, "nobody is told about an adjustment that did not happen");
  assert.equal(await prisma.emailOutbox.count({ where: { userId: self.id, kind: "adjustment", createdAt: { gte: since } } }), 0, "and nothing is mailed");
});

// ------------------------------------------------------------- clean credits

test("a clean credit above €250 waits in the review queue; approving it credits the customer once", async () => {
  const { user, domain } = await customer({ verifiedDomain: true });
  const { run, refund, creditCents } = await cleanCreditAwaitingReview({ userId: user.id, domain });
  assert.equal(creditCents, 80_000);

  const owner = new Client();
  await owner.loginAs(user.email);
  assert.match((await readPage(owner, "/wallet")).text, /A clean result credit of €800\.00 is being checked by our team\./);

  const queue = await readPage(admin, "/admin/payments");
  assert.match(queue.text, new RegExp(`\€800\\.00 credit for ${domain.hostname.replaceAll(".", "\\.")}`));
  assert.match(queue.text, new RegExp(`${user.email.replaceAll(".", "\\.")} · charged \€1,000\\.00`));

  const decide = (values) => postForm(admin, "/admin/payments", `value="${refund.id}"`, values);
  assert.equal((await decide({ decision: "decline", note: "" })).location, "/admin/payments?error=note", "a decline needs a note");
  assert.equal((await decide({ decision: "maybe" })).location, "/admin/payments?error=not-found");
  assert.equal((await assertBooks(user.id)).balanceCents, 0);

  // €800 is above €100: approving it asks a second approver first (S3d), and nothing moves yet.
  const asked = await decide({ decision: "approve", note: "Coverage report checked" });
  assert.equal(asked.location, "/admin/payments?ok=approval-requested");
  assert.equal((await assertBooks(user.id)).balanceCents, 0, "nothing is credited before the second approver");
  assert.equal((await prisma.refund.findUnique({ where: { id: refund.id } })).status, "pending_review");
  const approved = await approveWaiting(user.id, user.email);
  assert.equal(approved.location, "/admin/payments?ok=credit-approved");
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 80_000);
  assert.deepEqual([state.ledger.at(-1).kind, state.ledger.at(-1).amountCents, state.ledger.at(-1).runId], ["CLEAN_CREDIT", 80_000, run.id]);
  assert.equal(state.refunds[0].status, "approved");
  assert.equal((await prisma.run.findUnique({ where: { id: run.id } })).chargedCents, 20_000);
  assert.deepEqual(
    (await audits(`refund:${refund.id}`, "clean_credit.approve")).map((row) => [row.actor, row.meta.note, row.meta.requestedBy, row.meta.approvedBy]),
    [[SECOND_ADMIN_ACTOR, "Coverage report checked", ADMIN_ACTOR, SECOND_ADMIN_ACTOR]],
  );

  const again = await prisma.refund.findUnique({ where: { id: refund.id } });
  assert.equal(again.status, "approved");
  const after = await readPage(admin, "/admin/payments");
  assert.equal(after.html.includes(`value="${refund.id}"`), false, "it left the queue");

  const wallet = await readPage(owner, "/wallet");
  assert.match(wallet.text, /Credit for a clean result Clean result: charge credited back/);
  assert.match(wallet.text, /Available now €800\.00/);
  assert.doesNotMatch(wallet.text, /is being checked by our team/);
  assert.ok(await prisma.notification.findFirst({ where: { userId: user.id, title: "Clean result credit added" } }));
});

test("declining a clean credit with a note moves nothing and tells the customer", async () => {
  const { user, domain } = await customer({ verifiedDomain: true });
  const { run, refund } = await cleanCreditAwaitingReview({ userId: user.id, domain });
  const declined = await postForm(admin, "/admin/payments", `value="${refund.id}"`, { decision: "decline", note: "Coverage was not complete" });
  assert.equal(declined.location, "/admin/payments?ok=credit-declined");
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.equal(state.refunds[0].status, "declined");
  assert.equal((await prisma.run.findUnique({ where: { id: run.id } })).chargedCents, 100_000);
  assert.deepEqual((await audits(`refund:${refund.id}`, "clean_credit.decline")).map((row) => [row.actor, row.meta.note]), [[ADMIN_ACTOR, "Coverage was not complete"]]);
  const notice = await prisma.notification.findFirst({ where: { userId: user.id, kind: "clean_credit_declined" } });
  assert.equal(notice?.title, "Clean result credit not applied");
  assert.match(notice.body, /did not apply the credit of €800\.00\. Email \S+@\S+ and we will go through it with you\.$/);
});

test("an approved clean credit is unused credit of the top-up that paid for the run: a normal refund of that top-up sends it back to the card", { skip: SKIP_NO_CHECKOUT }, async () => {
  // A €1,000.00 card top-up, spent in full on a run that came back clean.
  const { client, user, payment } = await paidByCard(100_000);
  const domain = await createVerifiedDomain(user.id);
  const { refund } = await cleanCreditAwaitingReview({ userId: user.id, domain, payment });
  const paymentRow = async () => {
    const { html } = await readPage(admin, pageFor(user.email));
    const start = html.indexOf(`id="payment-${payment.id}"`);
    assert.ok(start > 0, "the top-up is listed");
    const block = html.slice(start, html.indexOf("</tbody>", start));
    return { html: block, text: block.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") };
  };

  // What staff are told to do when a customer wants an approved credit on their card.
  const queue = await readPage(admin, pageFor(user.email));
  assert.match(queue.text, /For a clean result we keep the clean fee of the run's package and credit the rest back\. A credit above €250 is not applied until someone here approves it\./);
  assert.match(
    queue.text,
    /An approved credit becomes unused credit of the top-ups that paid for the run\. When the customer wants it back on their card, make a normal refund of such a top-up in the list below \(Refund unused credit\), up to the amount shown there as unused\./,
  );
  let row = await paymentRow();
  assert.match(row.text, /€1,000\.00 Paid .* UTC €0\.00/, "before the decision nothing of the top-up is unused");
  assert.doesNotMatch(row.text, /Refund unused credit/);

  // Both money actions here are above €100, so each waits for the second admin (S3d).
  assert.equal((await postForm(admin, pageFor(user.email), `value="${refund.id}"`, { decision: "approve", note: "Coverage report checked" })).location, "/admin/payments?ok=approval-requested");
  assert.equal((await approveWaiting(user.id, user.email)).location, "/admin/payments?ok=credit-approved");
  row = await paymentRow();
  assert.match(row.text, /€1,000\.00 Paid .* UTC €800\.00/, "the approved credit is unused credit of this top-up");
  assert.match(row.text, /Refund unused credit Amount in EUR \(empty: all €800\.00\)/);
  assert.match(row.text, /Send back to card/);

  // The customer asks for it on their card: an ordinary refund of the top-up, approved by a second admin.
  const asked = await postForm(admin, pageFor(user.email), `value="${payment.id}"`, { amountEur: "", reason: "Customer wants the clean credit on the card" });
  assert.equal(asked.location, "/admin/payments?ok=approval-requested");
  assert.equal((await refundsAtStripe(payment.id)).length, 0, "nothing goes to Stripe before the approval");
  const sent = await approveWaiting(user.id, user.email);
  assert.deepEqual([sent.approval.kind, sent.approval.amountCents], ["refund", 80_000], "the empty amount was fixed when it was asked for");
  assert.equal(sent.location, "/admin/payments?ok=refunded");
  assert.deepEqual((await refundsAtStripe(payment.id)).map((entry) => [entry.amount, entry.payment_intent]), [[80_000, payment.paymentIntentId]]);
  await settle();
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0);
  assert.deepEqual(state.refunds.map((entry) => [entry.reason, entry.amountCents, entry.status]), [
    ["clean_result", 80_000, "approved"],
    ["Customer wants the clean credit on the card", 80_000, "succeeded"],
  ]);
  assert.equal(state.payments[0].status, "PAID", "partly refunded: €200.00 of it paid for the run");
  assert.ok(await prisma.notification.findFirst({ where: { userId: user.id, title: "Refund sent", body: { startsWith: "€800.00 of unused credit is on its way back to your card." } } }));
  const wallet = await readPage(client, "/wallet");
  assert.match(wallet.text, /Refund Refunded to your card/);
  assert.match(wallet.text, /Available now €0\.00/);
  assert.match(wallet.text, /€1,000\.00 Paid, partly refunded/);
});

// --------------------------------------------------------------------- books

test("the books check on the page names a wallet that does not add up", async () => {
  const { user } = await customer({ balanceCents: 5000 });
  await addBalance(user.id, 5000);
  await prisma.wallet.update({ where: { userId: user.id }, data: { balanceCents: { decrement: 1234 } } });
  try {
    const page = await readPage(admin, "/admin/payments");
    assert.match(page.text, /wallets differ/);
    assert.match(page.text, new RegExp(`${user.email.replaceAll(".", "\\.")} available \\/ ledger \\/ balance \\/ lots \€87\\.66 \\/ \€100\\.00 \\/ \€87\\.66 \\/ \€100\\.00`));
  } finally {
    await prisma.wallet.update({ where: { userId: user.id }, data: { balanceCents: { increment: 1234 } } });
  }
  await assertBooks(user.id);
});
