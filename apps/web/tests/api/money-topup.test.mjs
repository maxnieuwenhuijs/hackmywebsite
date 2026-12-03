// Topping up through Checkout, over HTTP against the stack with the fake Stripe
// server: what the app asks Stripe for, that nothing is credited before Stripe says
// paid, what the customer is told on the way back, and what a tampering client gets.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import {
  SKIP_NO_CHECKOUT,
  STRIPE,
  assertBooks,
  fakeSessionFor,
  fakeStripe,
  paidSessionFor,
  postForm,
  postStripeWebhook,
  readPage,
  stripeEvent,
} from "../support/money.mjs";

const skip = SKIP_NO_CHECKOUT;
const ADDED = "Balance added. You can start an assessment now.";
const CONFIRMING = "Confirming your payment with the payment provider.";
const CANCELLED = "Checkout cancelled. Nothing was charged.";

before(async () => {
  await waitForApp();
});

after(async () => {
  await disconnect();
});

async function signedIn(prefix = "money") {
  const email = uniqueEmail(prefix);
  const client = new Client();
  await client.loginAs(email);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  return { client, user, email };
}

const paymentsOf = (userId) => prisma.payment.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });

/** Press a top-up button with chosen values and return what happened. */
async function startCheckout(client, user, values = { amountCents: 5000 }) {
  const form = "amountUsd" in values && !("amountCents" in values) ? 'name="amountUsd"' : 'name="amountCents"';
  const result = await postForm(client, "/wallet", form, values);
  const payment = (await paymentsOf(user.id)).at(-1) ?? null;
  const session = payment ? await fakeSessionFor(payment.id) : null;
  return { ...result, payment, session };
}

const walletPath = (location) => {
  const url = new URL(location, TEST.appUrl);
  return `${url.pathname}${url.search}`;
};

test("the wallet offers Checkout and says so", { skip }, async () => {
  const { client } = await signedIn();
  const page = await readPage(client, "/wallet");
  assert.equal(page.status, 200);
  assert.match(page.text, /Minimum \$50\. Secure checkout by Stripe\./);
  assert.doesNotMatch(page.text, /Dev payment is enabled/);
  assert.match(page.text, /No transactions yet\./);
});

test("a signed-out visitor cannot start a checkout", { skip }, async () => {
  const { client } = await signedIn();
  const page = await client.get("/wallet");
  const html = await page.text();
  const form = html.match(/<form\b[^>]*>[\s\S]*?name="amountCents"[\s\S]*?<\/form>/i)?.[0];
  assert.ok(form, "the top-up form is on the page");
  const body = new FormData();
  for (const input of form.matchAll(/<input\b[^>]*type="hidden"[^>]*>/gi)) {
    body.append(input[0].match(/name="([^"]*)"/)[1], input[0].match(/value="([^"]*)"/)?.[1] ?? "");
  }
  const before = await fakeStripe("/__state");
  const anonymous = new Client();
  const response = await anonymous.fetch("/wallet", { method: "POST", headers: { origin: TEST.appUrl }, body });
  await response.arrayBuffer().catch(() => undefined);
  assert.ok([303, 307].includes(response.status), `expected a redirect, got ${response.status}`);
  assert.match(response.headers.get("location") || "", /\/login/);
  const afterState = await fakeStripe("/__state");
  assert.equal(afterState.sessions.length, before.sessions.length, "no session was created at Stripe");
});

test("starting a top-up creates our payment and a session for exactly that payment, and credits nothing", { skip }, async () => {
  const { client, user, email } = await signedIn();
  const { status, location, payment, session } = await startCheckout(client, user);

  assert.equal(status, 303);
  assert.ok(session, "the fake Stripe server has a session for our payment");
  assert.equal(location, session.url, "the customer is sent to the Checkout page of that session");
  assert.deepEqual(
    { status: payment.status, provider: payment.provider, cents: payment.amountCents, session: payment.providerId },
    { status: "PENDING", provider: "stripe", cents: 5000, session: session.id },
  );

  const sent = session.params;
  assert.equal(sent.mode, "payment");
  assert.deepEqual(sent.allowed_payment_method_types, ["card"]);
  assert.deepEqual(sent.adaptive_pricing, { enabled: "false" });
  // Since S3f the session belongs to the account's own Stripe Customer, which carries the email: Stripe refuses customer_email next to it.
  const account = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  assert.equal(sent.customer, account.stripeCustomerId);
  assert.equal(sent.customer_email, undefined);
  assert.equal((await fakeStripe("/__state")).customers.find((customer) => customer.id === account.stripeCustomerId)?.email, email);
  assert.equal(sent.client_reference_id, payment.id);
  assert.deepEqual(sent.line_items.map((item) => [item.quantity, item.price_data.currency, item.price_data.unit_amount]), [["1", "usd", "5000"]]);
  const reference = { kind: "hmw_topup", paymentId: payment.id, userId: user.id, topupCents: "5000" };
  assert.deepEqual(sent.metadata, reference);
  assert.deepEqual(sent.payment_intent_data.metadata, reference);
  assert.equal(sent.success_url, `${TEST.appUrl}/wallet?topup=success&payment=${payment.id}`);
  assert.equal(sent.cancel_url, `${TEST.appUrl}/wallet?topup=cancelled&payment=${payment.id}`);
  assert.doesNotMatch(JSON.stringify(sent), /12\.5|markup|internalCost/i, "nothing internal goes to Stripe");

  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 0, "starting a checkout credits nothing");
  assert.deepEqual(state.kinds, []);
  assert.equal(state.lots.length, 0);
});

test("paying credits the wallet once: balance, a 42-day lot, a TOPUP row, a notification and a receipt", { skip }, async () => {
  const { client, user } = await signedIn();
  const { payment, session } = await startCheckout(client, user, { amountCents: 20_000 });
  const done = await fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: {} });
  assert.deepEqual(done.results.map((result) => [result.type, result.status]), [
    ["charge.succeeded", 200],
    ["checkout.session.completed", 200],
    // Since S3f Stripe issues the invoice of the payment and reports it too (tests/api/invoice.test.mjs).
    ["invoice.finalized", 200],
    ["invoice.paid", 200],
  ]);
  assert.equal(done.results[1].body.result, "credited");

  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 20_000);
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents]), [["TOPUP", 20_000]]);
  assert.deepEqual(state.lots.map((lot) => [lot.cents, lot.remainingCents, lot.source, lot.paymentId]), [[20_000, 20_000, "stripe", payment.id]]);
  const paid = state.payments[0];
  assert.equal(paid.status, "PAID");
  assert.equal(paid.paymentIntentId, done.session.payment_intent);
  assert.equal(paid.raw.receiptUrl, done.charge.receipt_url);
  assert.equal(paid.raw.checkoutUrl, null, "the checkout address is dropped once it is paid");
  const notices = await prisma.notification.findMany({ where: { userId: user.id, kind: "topup" } });
  assert.deepEqual(notices.map((notice) => [notice.title, notice.body]), [["Balance added", "$200.00 was added to your balance. Unused credit expires after 42 days."]]);

  const page = await readPage(client, "/wallet");
  assert.match(page.text, /Available now \$200\.00/);
  assert.match(page.text, /\$200\.00 left from \$200\.00 · stripe expires \d{2}\/\d{2}\/\d{4}/);
  assert.match(page.text, /Paid/);
  assert.match(page.html, new RegExp(`href="${done.charge.receipt_url.replaceAll("/", "\\/")}"`), "the payment history links the receipt");
});

test("the same webhook again, and ten more at once, credit nothing more", { skip }, async () => {
  const { client, user } = await signedIn();
  const { session } = await startCheckout(client, user);
  const done = await fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: {} });
  const again = await fakeStripe("/__events", {
    method: "POST",
    body: { type: "checkout.session.completed", object: done.session, copies: 10, parallel: true },
  });
  assert.deepEqual([...new Set(again.results.map((result) => result.status))], [200]);
  assert.deepEqual([...new Set(again.results.map((result) => result.body.result))], ["duplicate"]);
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000);
  assert.deepEqual(state.kinds, ["TOPUP"]);
  assert.equal(await prisma.notification.count({ where: { userId: user.id, kind: "topup" } }), 1);
});

test("ten simultaneous deliveries of the first webhook credit the payment exactly once", { skip }, async () => {
  const { client, user } = await signedIn();
  const { session } = await startCheckout(client, user);
  const done = await fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: { copies: 10, parallel: true } });
  const outcomes = done.results.filter((result) => result.type === "checkout.session.completed").map((result) => result.body.result);
  assert.equal(outcomes.length, 10);
  assert.equal(outcomes.filter((outcome) => outcome === "credited").length, 1, `one delivery credited it: ${outcomes.join(", ")}`);
  assert.equal(outcomes.filter((outcome) => outcome === "duplicate").length, 9);
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000);
  assert.equal(state.lots.length, 1);
  assert.equal(await prisma.notification.count({ where: { userId: user.id, kind: "topup" } }), 1);
});

test("a second press for the same amount within ten minutes goes back to the checkout that is still open; later, or for another amount, a new one starts", { skip }, async () => {
  const { client, user } = await signedIn();
  const sessionsOf = async () => (await fakeStripe("/__state")).sessions.filter((session) => session.metadata?.userId === user.id);

  const first = await startCheckout(client, user);
  assert.deepEqual([first.status, first.location], [303, first.session.url]);
  const again = await startCheckout(client, user);
  assert.deepEqual([again.status, again.location], [303, first.session.url], "the second press lands on the checkout that is already open");
  assert.equal(again.payment.id, first.payment.id);
  assert.equal((await paymentsOf(user.id)).length, 1, "one payment, so one line in the payment history");
  assert.equal((await sessionsOf()).length, 1, "and no second session at Stripe");

  // Another amount is another checkout.
  const other = await startCheckout(client, user, { amountCents: 20_000 });
  assert.notEqual(other.payment.id, first.payment.id);
  assert.notEqual(other.session.id, first.session.id);
  assert.deepEqual([other.location, other.session.amount_total], [other.session.url, 20_000]);

  // Ten minutes later the open one is not offered again: a new checkout starts, the old one is left to expire at Stripe.
  await prisma.payment.update({ where: { id: first.payment.id }, data: { createdAt: new Date(Date.now() - 11 * 60 * 1000) } });
  const later = await startCheckout(client, user);
  assert.notEqual(later.payment.id, first.payment.id);
  assert.notEqual(later.session.id, first.session.id);
  assert.equal(later.location, later.session.url);
  assert.equal((await prisma.payment.findUnique({ where: { id: first.payment.id } })).status, "PENDING");

  // A checkout that Stripe no longer offers is never offered again, also before its webhook has reached us:
  // one that expired, and one that was paid.
  await fakeStripe(`/__sessions/${later.session.id}/expire`, { method: "POST", body: { deliver: false } });
  const afterExpiry = await startCheckout(client, user);
  assert.notEqual(afterExpiry.payment.id, later.payment.id);
  assert.equal(afterExpiry.location, afterExpiry.session.url);
  await fakeStripe(`/__sessions/${afterExpiry.session.id}/complete`, { method: "POST", body: { deliver: false } });
  const afterPaying = await startCheckout(client, user);
  assert.notEqual(afterPaying.payment.id, afterExpiry.payment.id);
  assert.equal(afterPaying.location, afterPaying.session.url);

  assert.equal((await sessionsOf()).length, 5, "one session per checkout, none for the press that went back to an open one");
  assert.equal((await paymentsOf(user.id)).length, 5);
  const page = await readPage(client, "/wallet");
  assert.equal(page.text.match(/\$50\.00 Not paid yet/g)?.length, 4, "the payment history has one line per checkout");
  assert.equal(page.text.match(/\$200\.00 Not paid yet/g)?.length, 1);
  assert.equal((await assertBooks(user.id)).balanceCents, 0, "opening checkouts credits nothing");
});

test("amounts a client can post: only $50 to $100,000 starts a checkout", { skip }, async () => {
  const { client, user } = await signedIn();
  const refused = [
    [{ amountCents: 1 }, "amount"],
    [{ amountCents: 4999 }, "amount"],
    [{ amountCents: -5000 }, "amount"],
    [{ amountCents: "5000.5" }, "amount"],
    [{ amountCents: "abc" }, "amount"],
    [{ amountCents: 10_000_001 }, "max"],
    [{ amountUsd: "49.99" }, "amount"],
    [{ amountUsd: "1e5" }, "amount"],
    [{ amountUsd: "100000.01" }, "max"],
  ];
  for (const [values, code] of refused) {
    const result = await startCheckout(client, user, values);
    assert.deepEqual([result.status, result.location], [303, `/wallet?error=${code}`], JSON.stringify(values));
  }
  assert.equal((await paymentsOf(user.id)).length, 0, "no payment was written for a refused amount");

  const page = await readPage(client, "/wallet?error=amount");
  assert.match(page.text, /Enter an amount of at least \$50\./);
  assert.match((await readPage(client, "/wallet?error=max")).text, /A single top-up can be at most \$100,000\./);
});

test("the eleventh attempt in ten minutes is refused before anything reaches Stripe", { skip }, async () => {
  const { client, user } = await signedIn();
  // A refused amount never reaches Stripe, but it counts as an attempt.
  for (let attempt = 1; attempt <= 10; attempt++) {
    const result = await startCheckout(client, user, { amountCents: 1 });
    assert.equal(result.location, "/wallet?error=amount", `attempt ${attempt}`);
  }
  const limited = await startCheckout(client, user, { amountCents: 5000 });
  assert.deepEqual([limited.status, limited.location], [303, "/wallet?error=rate"]);
  assert.equal((await paymentsOf(user.id)).length, 0);
  assert.match((await readPage(client, "/wallet?error=rate")).text, /Too many top-up attempts\. Try again in a few minutes\./);
});

test("a custom amount with cents is charged and credited to the cent", { skip }, async () => {
  const { client, user } = await signedIn();
  const { payment, session } = await startCheckout(client, user, { amountUsd: "250.50" });
  assert.equal(payment.amountCents, 25_050);
  assert.equal(session.amount_total, 25_050);
  await fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: {} });
  assert.equal((await assertBooks(user.id)).balanceCents, 25_050);
});

test("when Stripe is down the customer is told, nothing is charged and the payment is closed for good", { skip }, async () => {
  const { client, user } = await signedIn("stripe-down");
  const { status, location, payment, session } = await startCheckout(client, user);
  assert.deepEqual([status, location], [303, "/wallet?error=checkout"]);
  assert.equal(session, null, "Stripe created no session");
  assert.deepEqual({ status: payment.status, reason: payment.raw.reason }, { status: "FAILED", reason: "checkout_not_created" });
  assert.match((await readPage(client, "/wallet?error=checkout")).text, /We could not start the checkout\. Nothing was charged\./);

  // Even a correctly signed "paid" event for it cannot credit a closed payment.
  const forged = await postStripeWebhook({ event: stripeEvent("checkout.session.completed", paidSessionFor(payment, { id: "cs_test_made_up" })) });
  assert.equal(forged.status, 200);
  assert.notEqual(forged.body.result, "credited");
  assert.equal((await assertBooks(user.id)).balanceCents, 0);
});

test("back before the webhook: the return page asks Stripe itself and the late webhook adds nothing", { skip }, async () => {
  const { client, user } = await signedIn();
  const { payment, session } = await startCheckout(client, user);
  // Paid at Stripe, but no webhook has reached us yet.
  const paid = await fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: { deliver: false } });
  assert.equal((await assertBooks(user.id)).balanceCents, 0);

  const page = await readPage(client, `/wallet?topup=success&payment=${payment.id}`);
  assert.match(page.text, new RegExp(ADDED.replaceAll(".", "\\.")));
  assert.doesNotMatch(page.html, /http-equiv="refresh"/i);
  assert.match(page.text, /Available now \$50\.00/);
  let state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 5000);

  const late = await fakeStripe("/__events", { method: "POST", body: { type: "checkout.session.completed", object: paid.session } });
  assert.equal(late.results[0].body.result, "duplicate");
  state = await assertBooks(user.id);
  assert.deepEqual([state.balanceCents, state.kinds], [5000, ["TOPUP"]]);
});

test("back without having paid: the page says it is confirming, credits nothing and stops asking after ten tries", { skip }, async () => {
  const { client, user } = await signedIn();
  const { payment } = await startCheckout(client, user);
  const first = await readPage(client, `/wallet?topup=success&payment=${payment.id}`);
  assert.match(first.text, new RegExp(CONFIRMING.replaceAll(".", "\\.")));
  assert.doesNotMatch(first.text, /Balance added/);
  const refresh = first.html.match(/<meta[^>]*http-equiv="refresh"[^>]*>/i)?.[0] ?? "";
  assert.match(refresh, new RegExp(`content="4;url=/wallet\\?topup=success&(amp;)?payment=${payment.id}&(amp;)?attempt=2"`), refresh);

  const last = await readPage(client, `/wallet?topup=success&payment=${payment.id}&attempt=10`);
  assert.match(last.text, /We are still waiting for the payment provider to confirm this payment\./);
  assert.doesNotMatch(last.html, /http-equiv="refresh"/i, "the page stops refreshing itself");
  assert.equal((await assertBooks(user.id)).balanceCents, 0);
  assert.match(last.text, /Not paid yet/);
  assert.match(last.html, /Finish payment/);
});

test("the success address alone proves nothing: no banner without a paid payment of this customer", { skip }, async () => {
  const { client, user } = await signedIn();
  const other = await signedIn();
  const theirs = await startCheckout(other.client, other.user);
  await fakeStripe(`/__sessions/${theirs.session.id}/complete`, { method: "POST", body: {} });

  for (const path of ["/wallet?topup=success", `/wallet?topup=success&payment=${theirs.payment.id}`, "/wallet?topup=success&payment=does-not-exist"]) {
    const page = await readPage(client, path);
    assert.equal(page.status, 200, path);
    assert.doesNotMatch(page.text, /Balance added/, path);
    assert.doesNotMatch(page.text, /Confirming your payment/, path);
    assert.match(page.text, /Available now \$0\.00/, path);
  }
  assert.equal((await assertBooks(user.id)).balanceCents, 0);
  assert.equal((await assertBooks(other.user.id)).balanceCents, 5000, "the other customer's payment is untouched");
});

test("cancelling closes the session at Stripe and our payment: it can never be paid or credited later", { skip }, async () => {
  const { client, user } = await signedIn();
  const { payment, session } = await startCheckout(client, user);
  const back = await client.fetch(session.url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "action=cancel" });
  assert.equal(back.status, 303);
  assert.equal(back.headers.get("location"), `${TEST.appUrl}/wallet?topup=cancelled&payment=${payment.id}`);

  const page = await readPage(client, walletPath(back.headers.get("location")));
  assert.match(page.text, new RegExp(CANCELLED.replaceAll(".", "\\.")));
  assert.match(page.text, /Cancelled/);
  const closed = await prisma.payment.findUnique({ where: { id: payment.id } });
  assert.deepEqual({ status: closed.status, reason: closed.raw.reason }, { status: "FAILED", reason: "cancelled_by_customer" });
  assert.equal((await fakeSessionFor(payment.id)).status, "expired", "the session is expired at Stripe");

  const retry = await fetch(session.url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "action=pay", redirect: "manual" });
  assert.equal(retry.status, 409, "the hosted page no longer accepts a payment");
  const forged = await postStripeWebhook({ event: stripeEvent("checkout.session.completed", paidSessionFor(closed)) });
  assert.equal(forged.status, 200);
  assert.equal(forged.body.result, "duplicate");
  assert.equal((await assertBooks(user.id)).balanceCents, 0);
});

test("cancelling a session that was paid after all credits it instead", { skip }, async () => {
  const { client, user } = await signedIn();
  const { payment, session } = await startCheckout(client, user);
  await fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: { deliver: false } });
  const page = await readPage(client, `/wallet?topup=cancelled&payment=${payment.id}`);
  assert.match(page.text, /Balance added/);
  assert.doesNotMatch(page.text, /Checkout cancelled/);
  assert.equal((await assertBooks(user.id)).balanceCents, 5000);
});

test("nobody can cancel or confirm another customer's payment through the wallet address", { skip }, async () => {
  const owner = await signedIn();
  const stranger = await signedIn();
  const { payment } = await startCheckout(owner.client, owner.user);
  for (const path of [`/wallet?topup=cancelled&payment=${payment.id}`, `/wallet?topup=success&payment=${payment.id}`]) {
    const page = await readPage(stranger.client, path);
    assert.doesNotMatch(page.text, /Checkout cancelled|Balance added|Confirming your payment/, path);
  }
  assert.equal((await prisma.payment.findUnique({ where: { id: payment.id } })).status, "PENDING");
  assert.equal((await fakeSessionFor(payment.id)).status, "open");
});

test("the webhook endpoint is the only way in: the fake Stripe API key never reaches the browser", { skip }, async () => {
  const { client } = await signedIn();
  const page = await client.get("/wallet");
  const html = await page.text();
  assert.equal(html.includes(STRIPE.secretKey), false);
  assert.equal(html.includes(STRIPE.webhookSecret), false);
});
