// Fixed packages in euros, as the owner decided on 3 December 2026 (src/lib/packages.ts).
//
// The new-assessment page sells three packages at one price each, excluding VAT: Quick scan €249, Pentest
// €990, Deep from €2,490, and a fourth card for larger or recurring work that only links to support. A test
// starts from the balance when it covers the price. Otherwise the customer pays for exactly that test: one
// Checkout for the package price whose line names the test, so each test has an invoice of its own, and the
// run is queued once the payment is in, by the webhook or by the return page, whichever comes first, once.
// A completed test with findings pays its price, a clean one keeps that package's clean fee, a partial one the work done up to
// the price, and inconclusive, failed and cancelled runs pay nothing. Every amount is in euros.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { waitForApp } from "../support/http.mjs";
import { SKIP_NO_CHECKOUT, assertBooks, fakeSessionFor, fakeStripe, paidSessionFor, postStripeWebhook, readPage, stripeEvent } from "../support/money.mjs";
import {
  PRICE,
  adminClient,
  cancelAsCustomer,
  claimRun,
  closeRuns,
  drainQueue,
  mustQueue,
  queueRun,
  runCustomer,
  seededWorker,
  textOf,
  uploadReport,
} from "../support/runs.mjs";

const skip = SKIP_NO_CHECKOUT;
const worker = seededWorker();
const created = [];

before(async () => {
  await waitForApp();
});

after(async () => {
  await closeRuns(created);
  await disconnect();
});

const runsOf = (userId) => prisma.run.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
const ledgerOfRun = (runId) => prisma.ledgerEntry.findMany({ where: { runId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const kinds = (rows) => rows.map((row) => [row.kind, row.amountCents]);
const walletOf = (userId) => prisma.wallet.findUniqueOrThrow({ where: { userId } });
const sessionsOf = async (userId) => (await fakeStripe("/__state")).sessions.filter((session) => session.metadata?.userId === userId);

/** Press "Pay ... and start" for a package the balance does not cover. Returns the checkout and our rows behind it. */
async function startPaying(customer, tier, extra = {}) {
  const result = await queueRun(customer.client, { domainId: customer.domain.id, tier, ...extra });
  assert.equal(result.status, 303, `the form answers with a redirect (got ${result.status} ${result.location})`);
  assert.equal(result.runId, null, "nothing is queued before the payment is in");
  const payment = await prisma.payment.findFirstOrThrow({ where: { userId: customer.user.id }, orderBy: { createdAt: "desc" } });
  const order = await prisma.testOrder.findUniqueOrThrow({ where: { paymentId: payment.id } });
  const session = await fakeSessionFor(payment.id);
  assert.ok(session, "the fake Stripe server has a session for the payment");
  assert.equal(result.location, session.url, "the customer is sent to the checkout of that session");
  return { result, payment, order, session };
}

// ---------------------------------------------------------------- the page

test("the new-assessment page offers the three packages at their euro prices and a fourth card on request, without a budget field", async () => {
  const customer = await runCustomer({ prefix: "pkg-page", balanceCents: 0 });
  const page = await readPage(customer.client, "/assessments/new");
  assert.equal(page.status, 200);
  const text = page.text;
  for (const [name, price] of [["Quick scan", "€249"], ["Pentest", "€990"], ["Deep", "from €2,490"]]) {
    assert.match(text, new RegExp(`${name}\\s+${price}(?![\\d.,])`), `${name} at ${price}`);
  }
  assert.match(text, /Larger or recurring\s+On request/);
  assert.match(text, /Several domains or periodic tests/);

  // The packages are the form's only choices; the fourth card is a mail to support, not a checkout.
  const form = page.html.match(/<form\b[^>]*data-new-test[^>]*>[\s\S]*?<\/form>/i)?.[0] ?? "";
  assert.ok(form, "the new-test form is on the page");
  const tiers = [...form.matchAll(/<input\b[^>]*name="tier"[^>]*>/gi)].map((input) => input[0].match(/value="([^"]*)"/)?.[1]);
  assert.deepEqual(tiers, ["RECON", "PENTEST", "DEEP"]);
  assert.ok(!/name="budgetUsd"|name="budget/.test(page.html), "no budget to type");
  const quote = page.html.match(/<a\b[^>]*data-quote[^>]*>/i)?.[0] ?? "";
  assert.match(quote, /href="mailto:[^"?]+@[^"?]+\?subject=Larger%20or%20recurring%20tests"/, "the card links to the support address");
  // An empty balance: every package is paid at checkout, for exactly its price.
  for (const label of ["Pay €249 and start", "Pay €990 and start", "Pay €2,490 and start"]) assert.ok(text.includes(label), label);
  assert.ok(!text.includes("from your balance"), "nothing starts from an empty balance");
  assert.doesNotMatch(text, /\$\d/, "no dollar amount on the page");

  // A balance that covers the Quick scan starts that one from the balance; the others are still paid at checkout.
  const funded = await runCustomer({ prefix: "pkg-page-funded", balanceCents: PRICE.RECON });
  const fundedText = (await readPage(funded.client, "/assessments/new")).text;
  assert.ok(fundedText.includes("Start with €249 from your balance"));
  assert.ok(fundedText.includes("Pay €990 and start"));
  assert.ok(fundedText.includes("Your balance: €249.00 available"));
});

// ------------------------------------------------------------- from credit

test("a test from enough credit needs no checkout: it is queued at once and holds the price, and the swarm gets the price divided by the markup", { skip }, async () => {
  const customer = await runCustomer({ prefix: "pkg-credit", balanceCents: PRICE.PENTEST });
  const before = await fakeStripe("/__state");
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id, tier: "PENTEST" });
  created.push(runId);
  const after = await fakeStripe("/__state");

  assert.equal(after.sessions.length, before.sessions.length, "no checkout was opened");
  assert.equal(await prisma.testOrder.count({ where: { userId: customer.user.id } }), 0, "no order");
  assert.equal(await prisma.payment.count({ where: { userId: customer.user.id } }), 1, "only the top-up the customer already had");
  const run = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
  assert.deepEqual([run.status, run.tier, run.mode, run.customerBudgetCents, run.internalCapCents], ["QUEUED", "PENTEST", "PENTEST", 99_000, 7_920]);
  assert.deepEqual(kinds(await ledgerOfRun(runId)), [["HOLD", -99_000]]);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [99_000, 99_000]);
  const authorization = await prisma.runAuthorization.findUniqueOrThrow({ where: { runId } });
  assert.match(authorization.statement, /in the package I selected/);
  await assertBooks(customer.user.id);
});

// ------------------------------------------------ the language of the report

test("before a test the customer picks the language of the report: it opens on the language of the site, or on English", async () => {
  const { client } = await runCustomer({ prefix: "pkg-language-page", balanceCents: 0 });
  for (const [locale, expected] of [["nl", "nl"], ["zh", "zh"], ["pl", "en"]]) {
    client.cookies.set("hmw-locale", locale);
    const form = (await readPage(client, "/assessments/new")).html.match(/<form\b[^>]*data-new-test[^>]*>[\s\S]*?<\/form>/i)?.[0] ?? "";
    const options = [...(form.match(/<select\b[^>]*name="language"[^>]*>[\s\S]*?<\/select>/i)?.[0] ?? "").matchAll(/<option\b([^>]*)>([^<]*)</gi)];
    assert.deepEqual(options.map((option) => option[2]), ["English", "Deutsch", "Français", "Nederlands", "Español", "Italiano", "Português", "中文"]);
    assert.deepEqual(options.filter((option) => /\bselected\b/.test(option[1])).map((option) => option[1].match(/value="([^"]*)"/)?.[1]), [expected], `the site in ${locale}`);
  }
});

test("the picked language goes with the test to the worker, also through a checkout", { skip }, async () => {
  await drainQueue();
  const customer = await runCustomer({ prefix: "pkg-language", balanceCents: PRICE.RECON });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id, tier: "RECON", fields: { language: "nl" } });
  created.push(runId);
  assert.match((await readPage(customer.client, `/assessments/${runId}`)).text, /Report language: Nederlands/);
  assert.equal((await claimRun(worker, runId)).run.language, "nl");

  // Paid at checkout: the order keeps the language. The same test again in another one: the last choice counts.
  const payer = await runCustomer({ prefix: "pkg-language-pay", balanceCents: 0 });
  const { order, session } = await startPaying(payer, "RECON", { fields: { language: "de" } });
  assert.equal(order.language, "de");
  const again = await queueRun(payer.client, { domainId: payer.domain.id, tier: "RECON", fields: { language: "fr" } });
  assert.equal(again.location, session.url, "the same checkout");
  await fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: {} });
  const [paid] = await runsOf(payer.user.id);
  created.push(paid.id);
  assert.equal(paid.language, "fr");
});

test("without a pick, or with one that does not exist, the report comes in the language of the site, or in English", async () => {
  for (const [locale, fields, expected] of [["de", {}, "de"], ["de", { language: "xx" }, "de"], ["pl", {}, "en"]]) {
    const customer = await runCustomer({ prefix: "pkg-language-none", balanceCents: PRICE.RECON });
    customer.client.cookies.set("hmw-locale", locale);
    const runId = await mustQueue(customer.client, { domainId: customer.domain.id, tier: "RECON", fields });
    created.push(runId);
    assert.equal((await prisma.run.findUniqueOrThrow({ where: { id: runId } })).language, expected, `the site in ${locale}, ${JSON.stringify(fields)}`);
  }
});

// ------------------------------------------------------------ paying a test

test("the payment page and the invoice are in the language of the site", { skip }, async () => {
  const customer = await runCustomer({ prefix: "pkg-pay-language", balanceCents: 0 });
  customer.client.cookies.set("hmw-locale", "nl");
  const { session } = await startPaying(customer, "RECON", { fields: { premium: "on" } });
  const sent = session.params;
  assert.equal(sent.locale, "nl");
  assert.equal(sent.line_items[0].price_data.product_data.name, `Snelle scan van ${customer.domain.hostname} (Elite)`);
  assert.match(sent.line_items[0].price_data.product_data.description, /^Het pakket Snelle scan Elite van hackmywebsite\.ai voor /);
  assert.equal(sent.invoice_creation.invoice_data.custom_fields[0].name, "Betalingskenmerk");
  const { customers } = await fakeStripe("/__state");
  assert.deepEqual(customers.find((entry) => entry.id === sent.customer).preferred_locales, ["nl"], "Stripe writes the invoice in Dutch");
});

test("paying for one test: one checkout for exactly the euro price whose line names the test, and the webhook queues the run once", { skip }, async () => {
  // €100 on the balance does not cover a Pentest: the test is paid for in full and the €100 stays where it is.
  const customer = await runCustomer({ prefix: "pkg-pay", balanceCents: 10_000 });
  const host = customer.domain.hostname;
  const { payment, order, session } = await startPaying(customer, "PENTEST");

  assert.deepEqual(
    { status: payment.status, provider: payment.provider, cents: payment.amountCents },
    { status: "PENDING", provider: "stripe", cents: 99_000 },
  );
  assert.deepEqual(
    { status: order.status, tier: order.tier, price: order.priceCents, host: order.host, runId: order.runId },
    { status: "pending", tier: "PENTEST", price: 99_000, host, runId: null },
  );
  const sent = session.params;
  assert.deepEqual(
    sent.line_items.map((item) => [item.quantity, item.price_data.currency, item.price_data.unit_amount, item.price_data.tax_behavior, item.price_data.product_data.name]),
    [["1", "eur", "99000", "exclusive", `Pentest of ${host}`]],
    "one line, the package price in euros, named after the test",
  );
  assert.equal(sent.invoice_creation.enabled, "true");
  assert.equal(sent.invoice_creation.invoice_data.description, `Security test on hackmywebsite.ai: Pentest of ${host}.`);
  assert.deepEqual(sent.metadata, { kind: "hmw_topup", paymentId: payment.id, userId: customer.user.id, topupCents: "99000", orderId: order.id });
  assert.equal(sent.success_url, `${TEST.appUrl}/orders/${order.id}?checkout=success`);
  assert.equal(sent.cancel_url, `${TEST.appUrl}/orders/${order.id}?checkout=cancelled`);
  assert.equal((await sessionsOf(customer.user.id)).length, 1, "one checkout");
  assert.equal((await runsOf(customer.user.id)).length, 0, "no run before the payment");
  assert.equal((await walletOf(customer.user.id)).balanceCents, 10_000, "nothing credited before the payment");

  // A second press within ten minutes goes back to the same checkout: no second order, no second session.
  const again = await queueRun(customer.client, { domainId: customer.domain.id, tier: "PENTEST" });
  assert.deepEqual([again.status, again.location], [303, session.url]);
  assert.equal(await prisma.testOrder.count({ where: { userId: customer.user.id } }), 1);

  const done = await fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: {} });
  const completed = done.results.find((result) => result.type === "checkout.session.completed");
  assert.equal(completed.status, 200);
  assert.deepEqual([completed.body.result, completed.body.orderId, completed.body.order], ["credited", order.id, "queued"]);

  const runs = await runsOf(customer.user.id);
  assert.equal(runs.length, 1, "the payment queued one run");
  const [run] = runs;
  created.push(run.id);
  assert.equal(completed.body.runId, run.id);
  assert.deepEqual([run.status, run.tier, run.customerBudgetCents, run.internalCapCents, run.host], ["QUEUED", "PENTEST", 99_000, 7_920, host]);
  const queuedOrder = await prisma.testOrder.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([queuedOrder.status, queuedOrder.runId], ["queued", run.id]);

  // The payment came in as credit and the run holds it: the €100 that was there is still available.
  const topup = await prisma.ledgerEntry.findFirstOrThrow({ where: { userId: customer.user.id, kind: "TOPUP", amountCents: 99_000 } });
  assert.equal(topup.meta.test, `Pentest of ${host}`);
  assert.equal(topup.meta.orderId, order.id);
  assert.deepEqual(kinds(await ledgerOfRun(run.id)), [["HOLD", -99_000]]);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [109_000, 99_000]);
  const authorization = await prisma.runAuthorization.findUniqueOrThrow({ where: { runId: run.id } });
  assert.equal(authorization.acceptedAt.toISOString(), order.authorization.acceptedAt, "accepted when the order was made, not when the payment came in");
  assert.equal(authorization.tier, "PENTEST");

  // Stripe delivers the same event again, five times at once: nothing more is credited or queued.
  const repeats = await fakeStripe("/__events", { method: "POST", body: { type: "checkout.session.completed", object: done.session, copies: 5, parallel: true } });
  assert.deepEqual([...new Set(repeats.results.map((result) => result.status))], [200]);
  assert.deepEqual([...new Set(repeats.results.map((result) => `${result.body.result}:${result.body.order}:${result.body.runId}`))], [`duplicate:queued:${run.id}`]);
  assert.equal((await runsOf(customer.user.id)).length, 1);
  assert.equal(await prisma.ledgerEntry.count({ where: { userId: customer.user.id, kind: "HOLD" } }), 1);
  assert.equal(await prisma.ledgerEntry.count({ where: { userId: customer.user.id, kind: "TOPUP" } }), 2, "the old top-up and this payment");

  // The return page arrives after the webhook: it sends the customer to the run.
  const back = await customer.client.fetch(`/orders/${order.id}?checkout=success`);
  assert.ok([303, 307, 308].includes(back.status), `the return page redirects (got ${back.status})`);
  assert.equal(new URL(back.headers.get("location"), TEST.appUrl).pathname, `/assessments/${run.id}`);

  // One queued notice that says the payment came in, and no "Balance added" notice for it.
  const notices = await prisma.notification.findMany({ where: { userId: customer.user.id, kind: { in: ["queued", "topup"] } } });
  assert.deepEqual(notices.map((notice) => notice.kind), ["queued"]);
  assert.match(notices[0].body, /^Your payment of €990\.00 is in\. /);

  // The invoice of this payment is the invoice of this test.
  const invoice = await prisma.invoice.findUniqueOrThrow({ where: { paymentId: payment.id } });
  assert.deepEqual([invoice.currency, invoice.subtotalCents], ["eur", 99_000]);
  const issued = (await fakeStripe("/__state")).invoices.find((entry) => entry.id === invoice.stripeInvoiceId);
  assert.deepEqual(issued.lines.data.map((line) => [line.description, line.amount, line.currency]), [[`Pentest of ${host}`, 99_000, "eur"]]);
  await assertBooks(customer.user.id);
});

test("back before the webhook: the return page asks Stripe, queues the run once, and the late webhook queues nothing more", { skip }, async () => {
  const customer = await runCustomer({ prefix: "pkg-return", balanceCents: 0 });
  // A Deep test needs its own consent box, and its checkout is exactly €2,490.
  const { payment, order, session } = await startPaying(customer, "DEEP", { consentDeep: true });
  assert.deepEqual(session.params.line_items.map((item) => [item.price_data.currency, item.price_data.unit_amount, item.price_data.product_data.name]), [
    ["eur", "249000", `Deep test of ${customer.domain.hostname}`],
  ]);
  // Paid at Stripe, but no webhook has reached us.
  const paid = await fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: { deliver: false } });
  assert.equal((await runsOf(customer.user.id)).length, 0);

  const back = await customer.client.fetch(`/orders/${order.id}?checkout=success`);
  assert.ok([303, 307, 308].includes(back.status), `the return page redirects (got ${back.status})`);
  const runs = await runsOf(customer.user.id);
  assert.equal(runs.length, 1, "the return page queued the run");
  created.push(runs[0].id);
  assert.equal(new URL(back.headers.get("location"), TEST.appUrl).pathname, `/assessments/${runs[0].id}`);
  assert.deepEqual([runs[0].tier, runs[0].mode, runs[0].customerBudgetCents], ["DEEP", "PENTEST", 249_000]);
  assert.equal((await prisma.runAuthorization.findUniqueOrThrow({ where: { runId: runs[0].id } })).aggressive, true, "the Deep consent travelled with the order");
  assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, "PAID");

  // The webhook arrives late, twice: the run stays the one run.
  const late = await fakeStripe("/__events", { method: "POST", body: { type: "checkout.session.completed", object: paid.session, copies: 2 } });
  assert.deepEqual(late.results.map((result) => [result.status, result.body.result, result.body.order, result.body.runId]), [
    [200, "duplicate", "queued", runs[0].id],
    [200, "duplicate", "queued", runs[0].id],
  ]);
  const again = await customer.client.fetch(`/orders/${order.id}?checkout=success`);
  assert.equal(new URL(again.headers.get("location"), TEST.appUrl).pathname, `/assessments/${runs[0].id}`);
  assert.equal((await runsOf(customer.user.id)).length, 1);
  assert.deepEqual(kinds(await ledgerOfRun(runs[0].id)), [["HOLD", -249_000]]);
  await assertBooks(customer.user.id);
});

/**
 * What crediting a paid checkout writes (wallet.creditPayment: the payment PAID, its 42-day lot, the TOPUP row,
 * the balance), without the step after it that queues the test: a webhook that died half way.
 */
async function creditWithoutQueueing(payment, order) {
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: payment.userId } });
  await prisma.payment.update({ where: { id: payment.id }, data: { status: "PAID" } });
  await prisma.creditLot.create({
    data: { userId: payment.userId, cents: payment.amountCents, remainingCents: payment.amountCents, source: "stripe", paymentId: payment.id, expiresAt: new Date(Date.now() + 42 * 24 * 60 * 60 * 1000) },
  });
  await prisma.ledgerEntry.create({
    data: {
      userId: payment.userId,
      kind: "TOPUP",
      amountCents: payment.amountCents,
      balanceAfterCents: wallet.balanceCents - wallet.heldCents + payment.amountCents,
      meta: { paymentId: payment.id, provider: "stripe", orderId: order.id },
    },
  });
  await prisma.wallet.update({ where: { userId: payment.userId }, data: { balanceCents: { increment: payment.amountCents } } });
}

test("the order survives a lost return page and a lost webhook: the credits job queues the paid test once", { skip }, async () => {
  const customer = await runCustomer({ prefix: "pkg-job", balanceCents: 0 });
  const { order, payment } = await startPaying(customer, "RECON");
  await creditWithoutQueueing(payment, order);
  // The job leaves an order alone for its first minute, while a webhook may still be busy with it.
  await prisma.testOrder.update({ where: { id: order.id }, data: { createdAt: new Date(Date.now() - 5 * 60 * 1000) } });
  const { runJob } = await import("../support/jobs.mjs");
  const job = await runJob("credits");
  assert.equal(job.status, 200, `the credits job ran (got ${job.status} ${JSON.stringify(job.body)})`);
  assert.ok(job.body.result.orders.queued >= 1, "the job reports the order it queued");
  const runs = await runsOf(customer.user.id);
  assert.equal(runs.length, 1, "the job queued the paid test");
  created.push(runs[0].id);
  assert.deepEqual([runs[0].tier, runs[0].customerBudgetCents], ["RECON", PRICE.RECON]);
  const queued = await prisma.testOrder.findUniqueOrThrow({ where: { id: order.id } });
  assert.deepEqual([queued.status, queued.runId], ["queued", runs[0].id]);
  const second = await runJob("credits");
  assert.equal(second.status, 200);
  assert.equal((await runsOf(customer.user.id)).length, 1, "a second run of the job queues nothing more");
  assert.equal(await prisma.notification.count({ where: { userId: customer.user.id, kind: "queued" } }), 1, "one queued notice");
  await assertBooks(customer.user.id);
});

test("a cancelled checkout queues nothing and charges nothing, and a payment that arrives for it later cannot queue it", { skip }, async () => {
  const customer = await runCustomer({ prefix: "pkg-cancel", balanceCents: 0 });
  const { order, session, payment } = await startPaying(customer, "RECON");
  const back = await customer.client.fetch(session.url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "action=cancel" });
  assert.equal(back.status, 303);
  assert.equal(back.headers.get("location"), `${TEST.appUrl}/orders/${order.id}?checkout=cancelled`);
  const page = await readPage(customer.client, `/orders/${order.id}?checkout=cancelled`);
  assert.match(page.text, /Checkout cancelled\. Nothing was charged\./);
  assert.deepEqual(
    [(await prisma.testOrder.findUniqueOrThrow({ where: { id: order.id } })).status, (await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status],
    ["cancelled", "FAILED"],
  );
  assert.equal((await fakeSessionFor(payment.id)).status, "expired", "the session is closed at Stripe");
  assert.equal((await runsOf(customer.user.id)).length, 0);
  assert.equal((await walletOf(customer.user.id)).balanceCents, 0);

  // Even a correctly signed "paid" report for it credits nothing and queues nothing.
  const closed = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
  const forged = await postStripeWebhook({ event: stripeEvent("checkout.session.completed", paidSessionFor(closed, { metadata: { ...paidSessionFor(closed).metadata, orderId: order.id } })) });
  assert.equal(forged.status, 200);
  assert.deepEqual([forged.body.result, forged.body.order], ["duplicate", "cancelled"]);
  assert.equal((await runsOf(customer.user.id)).length, 0);
  assert.equal((await walletOf(customer.user.id)).balanceCents, 0);
});

// -------------------------------------------------------------- the charges

/** Queue from credit, claim and (for a finished run) seal a run of a package. */
async function claimed(prefix, { tier = "RECON", seal = true } = {}) {
  const customer = await runCustomer({ prefix, balanceCents: PRICE[tier] });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id, tier });
  created.push(runId);
  const claim = await claimRun(worker, runId);
  if (seal) assert.equal((await uploadReport(worker, runId, claim.reportKey)).status, 200);
  return { ...customer, runId };
}

test("a completed test with findings pays its package price, whatever the swarm used", { skip }, async () => {
  await drainQueue();
  const customer = await claimed("pkg-charge-complete");
  // 240 cents of internal cost would have been a metered charge of €30.00. A completed Quick scan costs its price.
  const done = await worker.complete(customer.runId, {
    status: "COMPLETE",
    internalCostCents: 240,
    coverage: { complete: true },
    findings: [{ title: "Invoice of another account is readable", severity: "high", status: "confirmed", endpoint: "/api/invoices/7" }],
  });
  assert.equal(done.status, 200);
  assert.deepEqual([done.body.status, done.body.chargedCents], ["COMPLETE", PRICE.RECON]);
  assert.deepEqual(kinds(await ledgerOfRun(customer.runId)), [["HOLD", -24_900], ["RELEASE", 24_900], ["CHARGE", -24_900]]);
  const wallet = await walletOf(customer.user.id);
  assert.deepEqual([wallet.balanceCents, wallet.heldCents], [0, 0]);
  await assertBooks(customer.user.id);
});

test("a clean Quick scan keeps €50: the rest of the price comes back to the balance", { skip }, async () => {
  await drainQueue();
  const customer = await claimed("pkg-charge-clean");
  const done = await worker.complete(customer.runId, { status: "COMPLETE", internalCostCents: 240, coverage: { complete: true }, findings: [] });
  assert.deepEqual([done.body.status, done.body.chargedCents], ["COMPLETE", 5_000]);
  // The credit of €199.00 is not above €250, so it is added at once.
  assert.deepEqual(kinds(await ledgerOfRun(customer.runId)), [["HOLD", -24_900], ["RELEASE", 24_900], ["CHARGE", -24_900], ["CLEAN_CREDIT", 19_900]]);
  assert.equal((await walletOf(customer.user.id)).balanceCents, 19_900);
  const page = textOf(await (await customer.client.get(`/assessments/${customer.runId}`)).text());
  assert.ok(page.includes("We credited €199.00 back to your balance. This run cost you €50.00."));
  await assertBooks(customer.user.id);
});

test("a partial result pays what it used, cost times the markup, and never more than the package price", { skip }, async () => {
  for (const [cost, charged] of [
    [1_000, 12_500],
    [3_000, 24_900],
  ]) {
    await drainQueue();
    const customer = await claimed(`pkg-charge-partial-${cost}`);
    const done = await worker.complete(customer.runId, { status: "PARTIAL", internalCostCents: cost, coverage: { complete: false }, findings: [] });
    assert.deepEqual([done.body.status, done.body.chargedCents], ["PARTIAL", charged], `cost ${cost}`);
    assert.equal((await walletOf(customer.user.id)).balanceCents, PRICE.RECON - charged, `cost ${cost}`);
    await assertBooks(customer.user.id);
  }
});

test("inconclusive, failed and cancelled runs pay nothing", { skip }, async () => {
  for (const status of ["INCONCLUSIVE", "FAILED"]) {
    await drainQueue();
    const customer = await claimed(`pkg-charge-${status.toLowerCase()}`, { seal: false });
    const done = await worker.complete(customer.runId, { status, internalCostCents: 1_200, error: "The scanner could not finish." });
    assert.deepEqual([done.body.status, done.body.chargedCents], [status, 0], status);
    assert.deepEqual(kinds(await ledgerOfRun(customer.runId)), [["HOLD", -24_900], ["RELEASE", 24_900]], status);
    assert.equal((await walletOf(customer.user.id)).balanceCents, PRICE.RECON, status);
    await assertBooks(customer.user.id);
  }
  // A test the customer cancels before it starts.
  await drainQueue();
  const customer = await runCustomer({ prefix: "pkg-charge-cancelled", balanceCents: PRICE.RECON });
  const runId = await mustQueue(customer.client, { domainId: customer.domain.id, tier: "RECON" });
  created.push(runId);
  const cancelled = await cancelAsCustomer(customer.client, runId);
  assert.equal(cancelled.status, 303);
  const run = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
  assert.deepEqual([run.status, run.chargedCents], ["CANCELLED", 0]);
  assert.equal((await walletOf(customer.user.id)).balanceCents, PRICE.RECON);
  await assertBooks(customer.user.id);
});

test("a test the customer stops while it is being worked on still pays the work done, up to the price, as the authorization says", { skip }, async () => {
  // Unchanged by the packages: the decision lists cancelled runs as paying nothing "as now", and today a stop
  // during the work is metered (contract D9, D17). This pins what the code does until the owner decides otherwise.
  await drainQueue();
  const customer = await claimed("pkg-charge-stopped", { seal: false });
  const stop = await cancelAsCustomer(customer.client, customer.runId);
  assert.equal(stop.status, 303);
  const done = await worker.complete(customer.runId, { status: "CANCELLED", internalCostCents: 400 });
  assert.equal(done.status, 200);
  assert.deepEqual([done.body.status, done.body.chargedCents], ["CANCELLED", 5_000]);
  assert.equal((await walletOf(customer.user.id)).balanceCents, PRICE.RECON - 5_000);
  await assertBooks(customer.user.id);
});

// ------------------------------------------------------------------ euros

test("euros on the wallet page, the staff payments page and the invoice of a paid test", { skip }, async () => {
  const customer = await runCustomer({ prefix: "pkg-euros", balanceCents: 0 });
  const host = customer.domain.hostname;
  const { payment, session } = await startPaying(customer, "RECON");
  await fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: {} });
  const run = (await runsOf(customer.user.id))[0];
  assert.ok(run, "the paid test was queued");
  created.push(run.id);
  const invoice = await prisma.invoice.findUniqueOrThrow({ where: { paymentId: payment.id } });

  const wallet = await readPage(customer.client, "/wallet");
  assert.equal(wallet.status, 200);
  assert.match(wallet.text, /Available now €0\.00/);
  assert.match(wallet.text, /Balance €249\.00/);
  assert.match(wallet.text, /Held €249\.00/);
  assert.match(wallet.text, new RegExp(`Payment for Quick scan of ${host.replaceAll(".", "\\.")}`), "the ledger names the test");
  assert.match(wallet.text, /Hold Price held for a run/);
  assert.match(wallet.text, new RegExp(`Quick scan of ${host.replaceAll(".", "\\.")} · Card payment · \\d{2}/\\d{2}/\\d{4} €249\\.00`), "the payment history names the test");
  assert.match(wallet.text, new RegExp(`${invoice.number.replaceAll("-", "\\-")} €249\\.00`), "the invoice in euros");
  assert.match(wallet.text, /€249\.00, no VAT charged/);
  assert.match(wallet.text, /Custom amount \(EUR\)/);
  assert.doesNotMatch(wallet.text, /\$\d/, "no dollar amount on the wallet page");

  const staff = await adminClient();
  const payments = await readPage(staff, `/admin/payments?q=${encodeURIComponent(customer.user.email)}`);
  assert.equal(payments.status, 200);
  assert.match(payments.text, /€249\.00/);
  assert.match(payments.text, /€249\.00, no VAT charged, €249\.00 charged to the card/);
  assert.doesNotMatch(payments.text, /\$\d/, "no dollar amount on the payments page");

  // The document Stripe issued: in euros, with the test on its line.
  const pdf = await fetch(invoice.pdfUrl);
  const bytes = Buffer.from(await pdf.arrayBuffer()).toString("utf8");
  assert.match(bytes, /Total €249\.00/);
  const issued = (await fakeStripe("/__state")).invoices.find((entry) => entry.id === invoice.stripeInvoiceId);
  assert.deepEqual([issued.currency, issued.lines.data[0].description], ["eur", `Quick scan of ${host}`]);
});
