// The money notices as mail. Every event in the life of a wallet that the customer is
// told about must reach them twice and no more: one notice in the portal, one mail (the
// fake Resend server), however often a webhook is delivered or a job runs.
//
// Covered here, through the running app: top-up received, credit expiring (12 and 4
// days left), credit expired, refund sent, refund refused at once, refund failed later,
// refund made at the provider, credit removed, dispute opened and closed, the decision
// on a clean-result credit that waited for review, and a manual adjustment by staff.
//
// Not here: the two notices settleRun() sends itself (clean credit added at once, clean
// credit waiting for review). The app reaches settleRun() through the worker API only;
// those mails are checked with the settlement tests. Their text and their once-only
// rule are in tests/unit/money-wallet-db.test.mjs.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { createCustomer, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import { runJob } from "../support/jobs.mjs";
import { flushOutbox, inbox } from "../support/mail.mjs";
import {
  DEV_PAYMENTS,
  SKIP_NO_CHECKOUT,
  SKIP_NO_WEBHOOK,
  addLot,
  assertBooks,
  chargeFor,
  cleanCreditAwaitingReview,
  fakeSessionFor,
  fakeStripe,
  paidSessionFor,
  pendingStripePayment,
  postForm,
  postStripeWebhook,
  readPage,
  refundFor,
  stripeEvent,
} from "../support/money.mjs";

const DAY = 24 * 60 * 60 * 1000;
const DASH = new RegExp(`[${String.fromCharCode(8211, 8212)}]`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let admin;

before(async () => {
  await waitForApp();
  admin = new Client();
  await admin.loginAs(TEST.adminEmail);
});

after(async () => {
  await disconnect();
});

const pageFor = (email) => `/admin/payments?q=${encodeURIComponent(email)}`;

/** Wait until every mail queued for this customer has left the outbox, then return what arrived, oldest first. */
async function delivered(user) {
  const started = Date.now();
  let nudged = false;
  for (;;) {
    // "sending" is the moment between the app picking a row up and the provider's answer.
    const waiting = await prisma.emailOutbox.count({ where: { userId: user.id, status: { in: ["pending", "sending"] } } });
    if (waiting === 0) break;
    if (Date.now() - started > 20_000) throw new Error(`${waiting} mail(s) for ${user.email} did not leave the outbox`);
    if (!nudged && Date.now() - started > 4000) {
      nudged = true;
      await flushOutbox();
    }
    await sleep(250);
  }
  return (await inbox({ to: user.email })).sort((a, b) => a.at - b.at);
}

/**
 * The customer was told exactly this, in the portal and by mail: `expected` is the list
 * of [kind, title] in order. Each notice has one mail with the same subject and the same
 * text, addressed to the customer only, with a link back to the portal.
 */
async function assertTold(user, expected, label = "told") {
  const mails = await delivered(user);
  const notices = await prisma.notification.findMany({ where: { userId: user.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  assert.deepEqual(notices.map((notice) => [notice.kind, notice.title]), expected, `${label}: notices in the portal`);
  assert.deepEqual(mails.map((mail) => mail.subject).sort(), expected.map(([, title]) => title).sort(), `${label}: mails`);
  const outbox = await prisma.emailOutbox.findMany({ where: { userId: user.id }, select: { kind: true, status: true } });
  assert.deepEqual(outbox.map((row) => row.kind).sort(), expected.map(([kind]) => kind).sort(), `${label}: one outbox row per notice`);
  assert.deepEqual([...new Set(outbox.map((row) => row.status))], expected.length ? ["sent"] : [], `${label}: all of them sent`);

  const unmatched = [...mails];
  for (const notice of notices) {
    const index = unmatched.findIndex((mail) => mail.subject === notice.title && mail.text.includes(notice.body));
    assert.ok(index >= 0, `${label}: a mail "${notice.title}" carries the text of the notice: ${notice.body}`);
    const [mail] = unmatched.splice(index, 1);
    assert.deepEqual(mail.to, [user.email.toLowerCase()], `${label}: sent to the customer only`);
    assert.ok(mail.text.includes(`${TEST.appUrl}${notice.href}`), `${label}: "${notice.title}" links to ${notice.href}`);
    assert.doesNotMatch(`${mail.subject} ${mail.text}`, DASH, `${label}: no long dashes in "${notice.title}"`);
  }
  return { mails, notices };
}

const bodyOf = (told, title) => told.notices.find((notice) => notice.title === title)?.body;

/** A customer who paid through Checkout on the fake Stripe server; the paid webhook arrives `copies` times at once. */
async function paidByCard(cents = 5000, { copies = 1 } = {}) {
  const email = uniqueEmail("money-mail");
  const client = new Client();
  await client.loginAs(email);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  await postForm(client, "/wallet", 'name="amountCents"', { amountCents: cents });
  const pending = await prisma.payment.findFirstOrThrow({ where: { userId: user.id } });
  const session = await fakeSessionFor(pending.id);
  await fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: { copies, parallel: copies > 1 } });
  return { client, user, payment: await prisma.payment.findUniqueOrThrow({ where: { id: pending.id } }) };
}

/** A customer with one paid card top-up, credited by a webhook this test signs (no fake Stripe involved). */
async function paidByWebhook(cents = 5000) {
  const { user } = await createCustomer({ email: uniqueEmail("money-mail") });
  const pending = await pendingStripePayment(user.id, cents);
  const answer = await postStripeWebhook({ event: stripeEvent("checkout.session.completed", paidSessionFor(pending)) });
  assert.equal(answer.body.result, "credited");
  return { user, payment: await prisma.payment.findUniqueOrThrow({ where: { id: pending.id } }) };
}

/** The credits job refuses to run twice at once inside one app process: wait for our turn. */
async function runCredits() {
  for (let attempt = 0; attempt < 40; attempt++) {
    const answer = await runJob("credits");
    if (answer.status !== 409) return answer;
    await sleep(500);
  }
  throw new Error("the credits job stayed busy");
}

const TOPUP = ["topup", "Balance added"];

// ------------------------------------------------------------------- top-ups

test("a card top-up is announced once, also when Stripe delivers the paid event three times and the customer returns", { skip: SKIP_NO_CHECKOUT }, async () => {
  const { client, user, payment } = await paidByCard(5000, { copies: 3 });
  // Coming back from Checkout re-syncs the payment as well.
  const back = await readPage(client, `/wallet?topup=success&payment=${payment.id}`);
  assert.match(back.text, /Balance added\. You can start an assessment now\./);
  await postStripeWebhook({ event: stripeEvent("checkout.session.completed", { ...(await fakeSessionFor(payment.id)), params: undefined }) });

  const told = await assertTold(user, [TOPUP]);
  assert.equal(bodyOf(told, "Balance added"), "$50.00 was added to your balance. Unused credit expires after 42 days.");
  assert.equal((await assertBooks(user.id)).balanceCents, 5000);
});

test("a top-up with the local dev provider is announced once", { skip: DEV_PAYMENTS ? false : "the stack takes payments through Checkout" }, async () => {
  const email = uniqueEmail("money-mail");
  const client = new Client();
  await client.loginAs(email);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  await postForm(client, "/wallet", 'name="amountCents"', { amountCents: 5000 });
  await assertTold(user, [TOPUP]);
});

// -------------------------------------------------------------------- expiry

test("credit that is about to expire: one mail 12 days before, one 4 days before, one when it is gone", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("money-mail") });
  const { lot } = await addLot(user.id, 5000, { expiresInDays: 11.5 });

  await runCredits();
  await runCredits();
  let told = await assertTold(user, [["credit_expiring", "Credit expires in 12 days"]], "day 30");
  assert.match(bodyOf(told, "Credit expires in 12 days"), /^\$50\.00 of your prepaid credit expires on \d{2}\/\d{2}\/\d{4}\. Queue an assessment before then to use it\.$/);

  await prisma.creditLot.update({ where: { id: lot.id }, data: { expiresAt: new Date(Date.now() + 3.5 * DAY) } });
  await runCredits();
  await runCredits();
  await assertTold(user, [["credit_expiring", "Credit expires in 12 days"], ["credit_expiring", "Credit expires in 4 days"]], "day 38");

  await prisma.creditLot.update({ where: { id: lot.id }, data: { expiresAt: new Date(Date.now() - DAY) } });
  // The job and the customer's own wallet page both notice it.
  const owner = new Client();
  await owner.loginAs(user.email);
  await Promise.all([runCredits(), readPage(owner, "/wallet"), readPage(owner, "/wallet")]);
  await runCredits();
  told = await assertTold(
    user,
    [["credit_expiring", "Credit expires in 12 days"], ["credit_expiring", "Credit expires in 4 days"], ["credit_expired", "Credit expired"]],
    "expired",
  );
  assert.equal(bodyOf(told, "Credit expired"), "$50.00 of unused credit passed its 42 days and was removed from your balance.");
  assert.equal((await assertBooks(user.id)).balanceCents, 0);
});

// ------------------------------------------------------------------- refunds

test("a card refund is announced once; when the bank sends it back later, that is announced once too", { skip: SKIP_NO_CHECKOUT }, async () => {
  const { user, payment } = await paidByCard(5000);
  const refunded = await postForm(admin, pageFor(user.email), `value="${payment.id}"`, { amountUsd: "20", reason: "Customer asked for it" });
  assert.equal(refunded.location, "/admin/payments?ok=refunded");
  await sleep(700); // Stripe reports the refund back through the webhook as well.
  const sent = (await fakeStripe("/__state")).refunds.find((refund) => refund.metadata?.paymentId === payment.id);
  // And once more, the way a retried delivery would.
  await postStripeWebhook({ event: stripeEvent("charge.refunded", chargeFor(payment, { amountRefunded: 2000 })) });

  let told = await assertTold(user, [TOPUP, ["refund", "Refund sent"]], "sent");
  assert.equal(bodyOf(told, "Refund sent"), "$20.00 of unused credit is on its way back to your card. Your bank decides how fast it shows up.");

  const failure = stripeEvent("refund.failed", { ...sent, status: "failed", failure_reason: "expired_or_canceled_card" });
  await postStripeWebhook({ event: failure });
  await Promise.all([postStripeWebhook({ event: failure }), postStripeWebhook({ event: failure }), postStripeWebhook({ event: stripeEvent("refund.updated", failure.data.object) })]);

  told = await assertTold(user, [TOPUP, ["refund", "Refund sent"], ["refund_failed", "Refund could not be sent"]], "failed later");
  assert.match(bodyOf(told, "Refund could not be sent"), /^\$20\.00 could not be returned to your card\. \$20\.00 is back in your balance\. Email \S+@\S+ and we will arrange another way\.$/);
  assert.equal((await assertBooks(user.id)).balanceCents, 5000);
});

test("a refund that Stripe refuses at once is announced as not sent, once", { skip: SKIP_NO_CHECKOUT }, async () => {
  const { user, payment } = await paidByCard(5000);
  await fakeStripe("/__fail", { method: "POST", body: { route: "refunds.create", status: 402, type: "card_error", message: "The card account is closed" } });
  const result = await postForm(admin, pageFor(user.email), `value="${payment.id}"`, { amountUsd: "50", reason: "Customer asked for it" });
  assert.equal(result.location, "/admin/payments?error=refund-not-sent");

  const told = await assertTold(user, [TOPUP, ["refund_failed", "Refund could not be sent"]]);
  assert.match(bodyOf(told, "Refund could not be sent"), /^\$50\.00 could not be returned to your card\. \$50\.00 is back in your balance\./);
  assert.equal((await assertBooks(user.id)).balanceCents, 5000);
});

test("a refund made at Stripe is announced once per refund, not once per report", { skip: SKIP_NO_WEBHOOK }, async () => {
  const { user, payment } = await paidByWebhook(10_000);
  const report = stripeEvent("charge.refunded", chargeFor(payment, { amountRefunded: 4000 }));
  await postStripeWebhook({ event: report });
  await Promise.all([postStripeWebhook({ event: report }), postStripeWebhook({ event: report })]);

  const told = await assertTold(user, [TOPUP, ["refund", "Payment refunded"]]);
  assert.equal(bodyOf(told, "Payment refunded"), "$40.00 of a top-up was refunded to your card. $40.00 of unused credit was removed from your balance.");
});

test("removing unused credit of a top-up that did not go through Stripe is announced once", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("money-mail"), balanceCents: 20_000 });
  const payment = await prisma.payment.findFirstOrThrow({ where: { userId: user.id } });
  const refunded = await postForm(admin, pageFor(user.email), `value="${payment.id}"`, { amountUsd: "80", reason: "Customer asked for it" });
  assert.equal(refunded.location, "/admin/payments?ok=refunded");

  const told = await assertTold(user, [["refund", "Credit removed"]]);
  assert.equal(bodyOf(told, "Credit removed"), "$80.00 of unused credit was removed from your balance.");
});

// ------------------------------------------------------------------ disputes

test("a card dispute is announced when it opens and when the bank decides, each once", { skip: SKIP_NO_WEBHOOK }, async () => {
  const { user, payment } = await paidByWebhook(5000);
  const dispute = { id: `dp_test_${randomUUID()}`, object: "dispute", amount: 5000, currency: "usd", charge: "ch_test_1", payment_intent: payment.paymentIntentId, status: "needs_response" };
  const opened = stripeEvent("charge.dispute.created", dispute);
  await postStripeWebhook({ event: opened });
  await Promise.all([postStripeWebhook({ event: opened }), postStripeWebhook({ event: opened })]);

  let told = await assertTold(user, [TOPUP, ["dispute", "Card dispute opened"]], "opened");
  assert.match(
    bodyOf(told, "Card dispute opened"),
    /^Your bank opened a dispute for your top-up of \$50\.00\. \$50\.00 of unused credit was taken off your balance until the bank decides\. If you did not mean to dispute this payment, email \S+@\S+\.$/,
  );

  const won = stripeEvent("charge.dispute.closed", { ...dispute, status: "won" });
  await postStripeWebhook({ event: won });
  await Promise.all([postStripeWebhook({ event: won }), postStripeWebhook({ event: won })]);
  told = await assertTold(user, [TOPUP, ["dispute", "Card dispute opened"], ["dispute", "Card dispute closed"]], "closed");
  assert.equal(bodyOf(told, "Card dispute closed"), "The dispute for your top-up of $50.00 was closed and the payment stands. $50.00 is back in your balance.");
  assert.equal((await assertBooks(user.id)).balanceCents, 5000);
});

// ------------------------------------------------------------- clean credits

test("the decision on a clean-result credit that waited for review is announced once: added, or not applied", async () => {
  const approved = await createCustomer({ email: uniqueEmail("money-mail"), verifiedDomain: true });
  const declined = await createCustomer({ email: uniqueEmail("money-mail"), verifiedDomain: true });
  const first = await cleanCreditAwaitingReview({ userId: approved.user.id, domain: approved.domain });
  const second = await cleanCreditAwaitingReview({ userId: declined.user.id, domain: declined.domain });

  // $985 is above $100: the seeded admin asks, the second admin approves (S3d). Nothing is announced before that.
  const asked = await postForm(admin, "/admin/payments", `value="${first.refund.id}"`, { decision: "approve", note: "Coverage report checked" });
  assert.equal(asked.location, "/admin/payments?ok=approval-requested");
  assert.equal(await prisma.notification.count({ where: { userId: approved.user.id, kind: "clean_credit" } }), 0, "not announced before the approval");
  const approval = await prisma.moneyApproval.findFirstOrThrow({ where: { refundId: first.refund.id, status: "pending" } });
  const approver = new Client();
  await approver.loginAs(TEST.secondAdminEmail);
  const yes = await postForm(approver, pageFor(approved.user.email), `data-approval-approve="${approval.id}"`, {});
  assert.equal(yes.location, "/admin/payments?ok=credit-approved");
  const no = await postForm(admin, "/admin/payments", `value="${second.refund.id}"`, { decision: "decline", note: "Coverage was not complete" });
  assert.equal(no.location, "/admin/payments?ok=credit-declined");

  const added = await assertTold(approved.user, [["clean_credit", "Clean result credit added"]], "approved");
  assert.equal(bodyOf(added, "Clean result credit added"), "We checked the clean result of your assessment. $985.00 was credited back to your balance.");
  assert.ok(added.mails[0].text.includes(`${TEST.appUrl}/assessments/${first.run.id}`), "the mail links to the assessment");

  const refused = await assertTold(declined.user, [["clean_credit_declined", "Clean result credit not applied"]], "declined");
  assert.match(bodyOf(refused, "Clean result credit not applied"), /^We checked the clean result of your assessment and did not apply the credit of \$985\.00\. Email \S+@\S+ and we will go through it with you\.$/);
});

// --------------------------------------------------------------- adjustments

test("a manual adjustment by staff is announced once, in the portal and by mail, with the reason they gave; a refused one is not", async () => {
  const { user } = await createCustomer({ email: uniqueEmail("money-mail"), balanceCents: 5000 });
  const adjust = (values) => postForm(admin, "/admin/payments", 'name="email"', { email: user.email, ...values });
  assert.equal((await adjust({ amountUsd: "25.50", reason: "Goodwill for a delayed run" })).location, "/admin/payments?ok=adjusted");
  assert.equal((await adjust({ amountUsd: "-10", reason: "Correction of a double credit." })).location, "/admin/payments?ok=adjusted");
  assert.equal((await adjust({ amountUsd: "-9999", reason: "More than there is" })).location, "/admin/payments?error=adjust-exceeds");

  const told = await assertTold(user, [
    ["adjustment", "Support added $25.50 to your balance"],
    ["adjustment", "Support removed $10.00 from your balance"],
  ]);
  assert.equal(bodyOf(told, "Support added $25.50 to your balance"), "Our support team added $25.50 to your balance. It can be used for 42 days. The reason given: Goodwill for a delayed run.");
  assert.equal(bodyOf(told, "Support removed $10.00 from your balance"), "Our support team removed $10.00 from your balance. The reason given: Correction of a double credit.");
  assert.equal((await assertBooks(user.id)).balanceCents, 6550);
});
