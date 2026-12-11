// Scenario S3f of docs/SIMULATION-OPEN-DECISIONS.md, as the owner decided it on 3 December 2026:
// VAT, invoices and credit notes through Stripe. Stripe Tax computes the VAT, Stripe issues and numbers
// the invoices and the credit notes, and the portal records what was issued. Against the fake Stripe
// server, which behaves like Stripe for these calls: customers, Checkout with invoice creation and tax ID
// collection, automatic tax (21% for a Dutch buyer, the reverse charge for an EU business with a VAT
// number), invoices with numbers and PDFs, credit notes with refunds.
//
// Buyers are chosen when the fake session is paid (POST /__sessions/:id/complete { buyer }).

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { disconnect, prisma } from "../support/db.mjs";
import { TEST } from "../support/env.mjs";
import { createCustomer, createVerifiedDomain, uniqueEmail } from "../support/factories.mjs";
import { Client, waitForApp } from "../support/http.mjs";
import {
  SKIP_NO_CHECKOUT,
  STRIPE,
  assertBooks,
  cleanCreditAwaitingReview,
  fakeSessionFor,
  fakeStripe,
  postForm,
  postStripeWebhook,
  readPage,
  stripeEvent,
} from "../support/money.mjs";

const skip = SKIP_NO_CHECKOUT;
const DUTCH_CONSUMER = { country: "NL", name: "Jan Jansen", line1: "Damrak 1", postalCode: "1012 LG", city: "Amsterdam" };
const GERMAN_BUSINESS = {
  country: "DE",
  name: "Erika Mustermann",
  businessName: "Beispiel GmbH",
  line1: "Unter den Linden 1",
  postalCode: "10117",
  city: "Berlin",
  taxId: "DE123456789",
};

let admin;
let secondAdmin;

before(async () => {
  await waitForApp();
  admin = new Client();
  await admin.loginAs(TEST.adminEmail);
});

after(async () => {
  await disconnect();
});

const pageFor = (email) => `/admin/payments?q=${encodeURIComponent(email)}`;
const settle = (ms = 900) => new Promise((resolve) => setTimeout(resolve, ms));
const re = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function secondAdminClient() {
  if (!secondAdmin) {
    secondAdmin = new Client();
    await secondAdmin.loginAs(TEST.secondAdminEmail);
  }
  return secondAdmin;
}

async function signedIn(prefix) {
  const email = uniqueEmail(prefix);
  const client = new Client();
  await client.loginAs(email);
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  return { client, user, email };
}

/** Press "top up" for an amount and return our payment and the session the fake Stripe server has for it. */
async function startCheckout(client, user, cents) {
  const before = await prisma.payment.findMany({ where: { userId: user.id }, select: { id: true } });
  const result = await postForm(client, "/wallet", 'name="amountCents"', { amountCents: cents });
  assert.equal(result.status, 303, "the top-up form answers with a redirect");
  const payment = await prisma.payment.findFirstOrThrow({
    where: { userId: user.id, amountCents: cents, id: { notIn: before.map((row) => row.id) } },
    orderBy: { createdAt: "desc" },
  });
  const session = await fakeSessionFor(payment.id);
  assert.ok(session, "the fake Stripe server has a session for our payment");
  assert.equal(result.location, session.url, "the customer is sent to the Checkout page of that session");
  return { payment, session };
}

/** Pay a session at the fake Stripe server as this buyer. Returns { session, charge, invoice, results }. */
function pay(session, buyer = {}, options = {}) {
  return fakeStripe(`/__sessions/${session.id}/complete`, { method: "POST", body: { buyer, ...options } });
}

/** A paid top-up with its invoice recorded: { client, user, email, payment, invoice (Stripe's), row (ours) }. */
async function paidTopup(prefix, cents, buyer) {
  const { client, user, email } = await signedIn(prefix);
  const { payment } = await startCheckout(client, user, cents);
  const done = await pay(await fakeSessionFor(payment.id), buyer);
  assert.equal(done.results.find((result) => result.type === "checkout.session.completed")?.body?.result, "credited");
  const row = await prisma.invoice.findUniqueOrThrow({ where: { paymentId: payment.id } });
  return { client, user, email, payment: await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } }), invoice: done.invoice, row, done };
}

async function sha256Of(url) {
  const response = await fetch(url);
  assert.equal(response.status, 200, `the document at ${url} can be fetched`);
  return createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex");
}

const fakeState = () => fakeStripe("/__state");

/** The invoice row as it is now, the fields that must never change. */
async function invoiceSnapshot(paymentId) {
  const row = await prisma.invoice.findUniqueOrThrow({ where: { paymentId } });
  const { stripeInvoiceId, number, status, currency, subtotalCents, taxCents, totalCents, taxTreatment, customerName, customerCountry, customerTaxId, pdfUrl, hostedUrl, pdfSha256, pdfBytes, issuedAt } = row;
  return { stripeInvoiceId, number, status, currency, subtotalCents, taxCents, totalCents, taxTreatment, customerName, customerCountry, customerTaxId, pdfUrl, hostedUrl, pdfSha256, pdfBytes, issuedAt: issuedAt.toISOString() };
}

// ------------------------------------------------------------------ invoices

test("a Dutch consumer's top-up of €100 gives a paid invoice with 21% VAT, €100 in the wallet, and the invoice number on the wallet page and the payments page", { skip }, async () => {
  const { client, user, email } = await signedIn("invoice-nl");
  const { payment, session } = await startCheckout(client, user, 10_000);
  const done = await pay(session, DUTCH_CONSUMER);

  assert.deepEqual(done.results.map((result) => [result.type, result.status]), [
    ["charge.succeeded", 200],
    ["checkout.session.completed", 200],
    ["invoice.finalized", 200],
    ["invoice.paid", 200],
  ]);
  assert.equal(done.results[1].body.result, "credited");
  for (const result of done.results.slice(2)) assert.ok(["recorded", "known"].includes(result.body.result), `${result.type}: ${result.body.result}`);

  // What Stripe did: 21% VAT on top, a paid invoice with a number and a PDF.
  const invoice = done.invoice;
  assert.equal(done.charge.amount, 12_100, "the card pays the top-up plus 21% VAT");
  assert.deepEqual(
    [invoice.status, invoice.subtotal, invoice.total, invoice.total_taxes[0].amount, invoice.total_taxes[0].taxability_reason],
    ["paid", 10_000, 12_100, 2_100, "standard_rated"],
  );
  assert.match(invoice.number, /^[0-9A-F]{8}-\d{4}$/, "Stripe's number: the account prefix and a sequence");

  // What the wallet did: the top-up without VAT.
  const state = await assertBooks(user.id);
  assert.equal(state.balanceCents, 10_000, "the wallet is credited €100, not €121");
  assert.deepEqual(state.ledger.map((row) => [row.kind, row.amountCents]), [["TOPUP", 10_000]]);
  assert.equal(state.lots[0].cents, 10_000);

  // What the portal recorded: the invoice as Stripe issued it, once, with the hash of its PDF.
  const row = await prisma.invoice.findUniqueOrThrow({ where: { paymentId: payment.id } });
  assert.deepEqual(
    {
      stripeInvoiceId: row.stripeInvoiceId,
      number: row.number,
      status: row.status,
      subtotalCents: row.subtotalCents,
      taxCents: row.taxCents,
      totalCents: row.totalCents,
      taxTreatment: row.taxTreatment,
      customerCountry: row.customerCountry,
      customerTaxId: row.customerTaxId,
      userId: row.userId,
      hostedUrl: row.hostedUrl,
      pdfUrl: row.pdfUrl,
    },
    {
      stripeInvoiceId: invoice.id,
      number: invoice.number,
      status: "paid",
      subtotalCents: 10_000,
      taxCents: 2_100,
      totalCents: 12_100,
      taxTreatment: "vat",
      customerCountry: "NL",
      customerTaxId: null,
      userId: user.id,
      hostedUrl: invoice.hosted_invoice_url,
      pdfUrl: invoice.invoice_pdf,
    },
  );
  assert.equal(row.pdfSha256, await sha256Of(invoice.invoice_pdf), "the SHA-256 of the PDF as it was first fetched");
  assert.equal(await prisma.invoice.count({ where: { paymentId: payment.id } }), 1);
  assert.equal(await prisma.auditLog.count({ where: { action: "invoice.recorded", target: `payment:${payment.id}` } }), 1, "recorded once for three reports");

  // The customer sees it on the wallet page, with the PDF, and every amount before paying says it excludes VAT.
  const wallet = await readPage(client, "/wallet");
  assert.match(wallet.text, new RegExp(`Invoices .*${re(invoice.number)} \€121\\.00 \\d{2}/\\d{2}/\\d{4} · \€100\\.00 plus \€21\\.00 VAT`));
  assert.ok(wallet.html.includes(`href="${invoice.invoice_pdf}"`), "the customer can open the PDF");
  assert.ok(wallet.html.includes(`href="${invoice.hosted_invoice_url}"`), "and Stripe's invoice page");
  assert.match(wallet.text, /Amounts exclude VAT\. Where VAT applies, Stripe adds it at checkout, and your balance gets the amount you choose\./);
  assert.match(wallet.text, /Custom amount \(EUR\), excluding VAT/);
  assert.match(wallet.text, /A top-up is optional: add credit from €50, excluding VAT, and tests start from it\./);

  // Staff see it on the payments page and on the customer page, with the stored hash and the PDF.
  const staff = await readPage(admin, pageFor(email));
  assert.match(staff.text, new RegExp(`Invoice ${re(invoice.number)}\\s?: \€100\\.00 plus \€21\\.00 VAT, \€121\\.00 charged to the card, NL\\.`));
  assert.ok(staff.html.includes(row.pdfSha256), "the stored hash is shown to staff");
  assert.ok(staff.html.includes(`href="${invoice.invoice_pdf}"`), "staff can reach the PDF");
  const account = await readPage(admin, `/admin/customers/${user.id}`);
  assert.match(account.text, new RegExp(`Invoice ${re(invoice.number)}\\s?: \€100\\.00 plus \€21\\.00 VAT, \€121\\.00 charged\\.`));
  assert.ok(account.html.includes(`href="${invoice.invoice_pdf}"`));
});

test("an EU business with a VAT number gets the reverse charge and no VAT", { skip }, async () => {
  const { client, user, email } = await signedIn("invoice-eu-business");
  const { payment, session } = await startCheckout(client, user, 10_000);
  const done = await pay(session, GERMAN_BUSINESS);

  assert.equal(done.charge.amount, 10_000, "no VAT on the card");
  assert.deepEqual(
    [done.invoice.total, done.invoice.total_taxes[0].amount, done.invoice.total_taxes[0].taxability_reason, done.invoice.customer_name],
    [10_000, 0, "reverse_charge", "Beispiel GmbH"],
  );
  assert.deepEqual(done.invoice.customer_tax_ids, [{ type: "eu_vat", value: "DE123456789" }]);
  assert.equal(done.session.customer_details.tax_exempt, "reverse");

  const row = await prisma.invoice.findUniqueOrThrow({ where: { paymentId: payment.id } });
  assert.deepEqual(
    [row.taxTreatment, row.subtotalCents, row.taxCents, row.totalCents, row.customerTaxId, row.customerCountry, row.customerName],
    ["reverse_charge", 10_000, 0, 10_000, "DE123456789", "DE", "Beispiel GmbH"],
  );
  assert.equal((await assertBooks(user.id)).balanceCents, 10_000);

  // Checkout saved the business on the account's Stripe Customer, for the next invoice.
  const { customers } = await fakeState();
  const customer = customers.find((entry) => entry.id === row.stripeCustomerId);
  assert.deepEqual([customer.name, customer.address.country, customer.tax_ids.map((entry) => entry.value)], ["Beispiel GmbH", "DE", ["DE123456789"]]);

  assert.match((await readPage(client, "/wallet")).text, new RegExp(`${re(row.number)} \€100\\.00 \\d{2}/\\d{2}/\\d{4} · \€100\\.00, VAT reverse charged`));
  assert.match((await readPage(admin, pageFor(email))).text, /€100\.00, VAT reverse charged, €100\.00 charged to the card, VAT number DE123456789, DE\./);
});

test("a VAT number that Stripe refuses never reaches the portal: the checkout stays open and nothing is credited or invoiced", { skip }, async () => {
  const { client, user } = await signedIn("invoice-bad-vat");
  const { payment, session } = await startCheckout(client, user, 10_000);
  const deliveriesBefore = (await fakeState()).deliveries.length;

  const refused = await fetch(`${STRIPE.apiBase}/__sessions/${session.id}/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ buyer: { ...GERMAN_BUSINESS, taxId: "DE12345" } }),
  });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).error.code, "tax_id_invalid");
  assert.equal((await fakeSessionFor(payment.id)).status, "open", "the customer can correct it on Stripe's page");
  assert.equal((await fakeState()).deliveries.length, deliveriesBefore, "Stripe told the portal nothing");
  assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, "PENDING");
  assert.equal(await prisma.invoice.count({ where: { paymentId: payment.id } }), 0);
  assert.equal((await assertBooks(user.id)).balanceCents, 0);

  // With a valid number the same checkout goes through, with the reverse charge.
  const done = await pay(session, GERMAN_BUSINESS);
  assert.equal(done.results.find((result) => result.type === "checkout.session.completed").body.result, "credited");
  assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { paymentId: payment.id } })).taxTreatment, "reverse_charge");
});

test("what the portal sends Checkout: invoice creation, tax ID collection, automatic tax, a tax-exclusive price and the account's own customer, reused", { skip }, async () => {
  const { client, user, email } = await signedIn("invoice-params");
  const first = await startCheckout(client, user, 10_000);
  const sent = first.session.params;
  const stored = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { stripeCustomerId: true } });
  assert.match(stored.stripeCustomerId, /^cus_test_/, "the account has its Stripe Customer");
  assert.equal(sent.customer, stored.stripeCustomerId);
  assert.equal(sent.customer_email, undefined, "Stripe refuses customer_email next to customer");
  assert.deepEqual(sent.customer_update, { address: "auto", name: "auto" }, "the address reaches Stripe Tax, and the name and VAT number the customer");
  assert.deepEqual(sent.automatic_tax, { enabled: "true" });
  assert.deepEqual(sent.tax_id_collection, { enabled: "true" });
  assert.equal(sent.line_items[0].price_data.tax_behavior, "exclusive", "VAT comes on top of the amount");
  assert.equal(sent.line_items[0].price_data.unit_amount, "10000");
  const reference = { kind: "hmw_topup", paymentId: first.payment.id, userId: user.id, topupCents: "10000" };
  assert.equal(sent.invoice_creation.enabled, "true");
  assert.deepEqual(sent.invoice_creation.invoice_data.metadata, reference);
  assert.deepEqual(sent.invoice_creation.invoice_data.custom_fields, [{ name: "Payment reference", value: first.payment.id }]);
  assert.deepEqual(sent.invoice_creation.invoice_data.rendering_options, { amount_tax_display: "exclude_tax" });
  assert.deepEqual(sent.metadata, reference);

  const { customers } = await fakeState();
  const customer = customers.find((entry) => entry.id === stored.stripeCustomerId);
  assert.deepEqual([customer.email, customer.metadata.userId, customer.preferred_locales], [email, user.id, ["en"]]);

  // The next top-up, and two at the same moment, use the same customer: one per account.
  const second = await startCheckout(client, user, 7_500);
  assert.equal(second.session.params.customer, stored.stripeCustomerId);
  const other = await signedIn("invoice-params-twice");
  await Promise.all([
    postForm(other.client, "/wallet", 'name="amountCents"', { amountCents: 6_000 }),
    postForm(other.client, "/wallet", 'name="amountCents"', { amountCents: 7_000 }),
  ]);
  const otherCustomer = (await prisma.user.findUniqueOrThrow({ where: { id: other.user.id } })).stripeCustomerId;
  const sessions = (await fakeState()).sessions.filter((entry) => entry.metadata?.userId === other.user.id);
  assert.equal(sessions.length, 2);
  assert.deepEqual(sessions.map((entry) => entry.customer), [otherCustomer, otherCustomer], "both checkouts name the one customer");
  assert.equal((await fakeState()).customers.filter((entry) => entry.metadata?.userId === other.user.id).length, 1, "Stripe has one customer for the account");
  assert.equal(await prisma.auditLog.count({ where: { action: "stripe.customer.created", target: `user:${other.user.id}` } }), 1);
});

// ------------------------------------------------------------------- refunds

test("a refund of part of the unused credit is one credit note on the invoice: the card gets the share with VAT, the wallet moves the share without, and the invoice does not change", { skip }, async () => {
  const { client, user, email, payment, invoice } = await paidTopup("invoice-refund", 10_000, DUTCH_CONSUMER);
  const before = await invoiceSnapshot(payment.id);

  const refunded = await postForm(admin, pageFor(email), `value="${payment.id}"`, { amountEur: "40", reason: "Customer asked for part of it back" });
  assert.equal(refunded.location, "/admin/payments?ok=refunded");
  await settle(); // Stripe reports the refund and the credit note back through webhooks.

  // At Stripe: one credit note on the invoice, €40.00 plus €8.40 VAT, refunded to the card.
  const state = await fakeState();
  const notes = state.creditNotes.filter((note) => note.invoice === invoice.id);
  assert.equal(notes.length, 1, "one credit note");
  const [note] = notes;
  assert.deepEqual([note.subtotal, note.total_taxes[0].amount, note.total, note.status], [4_000, 840, 4_840, "issued"]);
  assert.equal(note.number, `${invoice.number}-CN-01`);
  assert.deepEqual(note.refunds.map((entry) => entry.amount_refunded), [4_840]);
  const ours = (await assertBooks(user.id)).refunds;
  assert.deepEqual(note.metadata, { kind: "hmw_topup", paymentId: payment.id, refundId: ours[0].id });
  const cardRefunds = state.refunds.filter((entry) => entry.payment_intent === payment.paymentIntentId);
  assert.deepEqual(cardRefunds.map((entry) => [entry.id, entry.amount]), [[note.refunds[0].refund, 4_840]], "the card gets the share with VAT");
  assert.equal(cardRefunds[0].metadata.refundId, ours[0].id, "the card refund carries our reference too");
  assert.equal(state.charges.find((charge) => charge.payment_intent === payment.paymentIntentId).amount_refunded, 4_840);

  // In the wallet: the share without VAT, once, also after Stripe's own report of the refund.
  const books = await assertBooks(user.id);
  assert.equal(books.balanceCents, 6_000);
  assert.deepEqual(books.ledger.map((row) => [row.kind, row.amountCents]), [
    ["TOPUP", 10_000],
    ["REFUND", -4_000],
  ]);
  assert.deepEqual(books.refunds.map((row) => [row.amountCents, row.cardCents, row.status]), [[4_000, 4_840, "succeeded"]]);
  assert.equal(books.payments[0].status, "PAID");

  // The portal recorded the credit note next to its invoice, with the hash of its PDF.
  const row = await prisma.creditNote.findUniqueOrThrow({ where: { stripeCreditNoteId: note.id } });
  const invoiceRow = await prisma.invoice.findUniqueOrThrow({ where: { paymentId: payment.id } });
  assert.deepEqual(
    [row.invoiceId, row.number, row.subtotalCents, row.taxCents, row.totalCents, row.refundCents, row.refundId, row.stripeRefundId, row.pdfUrl],
    [invoiceRow.id, note.number, 4_000, 840, 4_840, 4_840, ours[0].id, note.refunds[0].refund, note.pdf],
  );
  assert.equal(row.pdfSha256, await sha256Of(note.pdf));
  assert.equal(await prisma.auditLog.count({ where: { action: "credit_note.recorded", target: `payment:${payment.id}` } }), 1);
  const again = await fakeStripe("/__events", { method: "POST", body: { type: "credit_note.created", object: note } });
  assert.equal(again.results[0].body.result, "duplicate", "the credit note event again records nothing");
  assert.equal(await prisma.creditNote.count({ where: { invoiceId: invoiceRow.id } }), 1);

  // The invoice did not change: not our record, not Stripe's totals, not its PDF.
  assert.deepEqual(await invoiceSnapshot(payment.id), before);
  const stripeInvoice = state.invoices.find((entry) => entry.id === invoice.id);
  assert.deepEqual([stripeInvoice.number, stripeInvoice.total, stripeInvoice.subtotal], [invoice.number, 12_100, 10_000]);
  assert.equal(await sha256Of(invoice.invoice_pdf), before.pdfSha256);

  // What the customer and staff are shown.
  const notices = await prisma.notification.findMany({ where: { userId: user.id, title: "Refund sent" } });
  assert.deepEqual(notices.map((notice) => notice.body), [
    "€40.00 of unused credit is on its way back to your card, €48.40 with the VAT you paid on it. Your bank decides how fast it shows up.",
  ]);
  const wallet = await readPage(client, "/wallet");
  assert.match(wallet.text, new RegExp(`${re(note.number)} \€48\\.40 Credit note, \\d{2}/\\d{2}/\\d{4} · \€40\\.00 plus \€8\\.40 VAT, back to your card`));
  assert.ok(wallet.html.includes(`href="${note.pdf}"`));
  assert.match(wallet.text, /Paid, partly refunded/);
  const staff = await readPage(admin, pageFor(email));
  assert.match(staff.text, new RegExp(`Credit note ${re(note.number)}\\s?: \€40\\.00 plus \€8\\.40 VAT, \€48\\.40 back to the card\\.`));
  assert.ok(staff.html.includes(`href="${note.pdf}"`), "staff can reach the credit note PDF");
});

test("above €100 the refund waits for a second admin, and the credit note is only made when the money moves on approval", { skip }, async () => {
  const { user, email, payment, invoice } = await paidTopup("invoice-refund-approval", 50_000, DUTCH_CONSUMER);
  assert.equal(invoice.total, 60_500);

  const asked = await postForm(admin, pageFor(email), `value="${payment.id}"`, { amountEur: "200", reason: "Customer cancelled the project" });
  assert.equal(asked.location, "/admin/payments?ok=approval-requested");
  await settle(300);
  let state = await fakeState();
  assert.equal(state.creditNotes.filter((note) => note.invoice === invoice.id).length, 0, "no credit note while it waits");
  assert.equal(state.refunds.filter((entry) => entry.payment_intent === payment.paymentIntentId).length, 0, "and nothing back on the card");
  assert.equal((await assertBooks(user.id)).balanceCents, 50_000);

  const approval = await prisma.moneyApproval.findFirstOrThrow({ where: { userId: user.id, status: "pending" } });
  const approved = await postForm(await secondAdminClient(), pageFor(email), `data-approval-approve="${approval.id}"`, {});
  assert.equal(approved.location, "/admin/payments?ok=refunded");
  await settle();

  state = await fakeState();
  const notes = state.creditNotes.filter((note) => note.invoice === invoice.id);
  assert.deepEqual(notes.map((note) => [note.subtotal, note.total_taxes[0].amount, note.total, note.refunds[0].amount_refunded]), [[20_000, 4_200, 24_200, 24_200]]);
  const books = await assertBooks(user.id);
  assert.equal(books.balanceCents, 30_000);
  assert.deepEqual(books.refunds.map((row) => [row.amountCents, row.cardCents, row.status]), [[20_000, 24_200, "succeeded"]]);
  const row = await prisma.creditNote.findUniqueOrThrow({ where: { stripeCreditNoteId: notes[0].id } });
  assert.equal(row.refundId, books.refunds[0].id);
  const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "payment.refund", target: `payment:${payment.id}` } });
  assert.deepEqual([audit.meta.requestedBy, audit.meta.approvedBy], [`admin:${TEST.adminEmail}`, `admin:${TEST.secondAdminEmail}`]);
});

test("a card refund of a credit note that fails at the bank later returns the credit without VAT to the wallet", { skip }, async () => {
  const { user, email, payment, invoice } = await paidTopup("invoice-refund-fails", 10_000, DUTCH_CONSUMER);
  assert.equal((await postForm(admin, pageFor(email), `value="${payment.id}"`, { amountEur: "40", reason: "Customer asked for it" })).location, "/admin/payments?ok=refunded");
  await settle();
  const note = (await fakeState()).creditNotes.find((entry) => entry.invoice === invoice.id);
  const refund = (await fakeState()).refunds.find((entry) => entry.id === note.refunds[0].refund);

  // Stripe's report without our reference on it: the credit note still names our refund.
  const failure = stripeEvent("refund.failed", { ...refund, metadata: {}, status: "failed", failure_reason: "expired_or_canceled_card" });
  const answer = await postStripeWebhook({ event: failure });
  assert.deepEqual([answer.status, answer.body.result, answer.body.restoredCents], [200, "refund-failed", 4_000]);
  const books = await assertBooks(user.id);
  assert.equal(books.balanceCents, 10_000, "the €40.00 of credit is back; the VAT was never in the wallet");
  assert.deepEqual(books.refunds.map((row) => row.status), ["failed"]);
  const told = await prisma.notification.findFirstOrThrow({ where: { userId: user.id, title: "Refund could not be sent" } });
  assert.match(told.body, /^€48\.40 could not be returned to your card\. €40\.00 is back in your balance\./);
});

test("a refund made in the Stripe Dashboard on a top-up with VAT takes only its share without VAT out of the wallet", { skip }, async () => {
  const { user, payment, done } = await paidTopup("invoice-dashboard-refund", 10_000, DUTCH_CONSUMER);
  assert.equal(done.charge.amount, 12_100);

  // Stripe reports €48.40 back on the card that the portal did not send: €40.00 of credit and €8.40 of VAT.
  const report = stripeEvent("charge.refunded", { ...done.charge, amount_refunded: 4_840 });
  const first = await postStripeWebhook({ event: report });
  assert.deepEqual([first.status, first.body.result, first.body.appliedCents, first.body.clawedBackCents], [200, "refund", 4_000, 4_000]);
  assert.equal((await postStripeWebhook({ event: report })).body.appliedCents, 0, "the same report again takes nothing more");
  let books = await assertBooks(user.id);
  assert.equal(books.balanceCents, 6_000);
  assert.deepEqual(books.refunds.map((row) => [row.amountCents, row.cardCents, row.status]), [[4_000, 4_840, "succeeded"]]);
  assert.equal(books.payments[0].status, "PAID", "€48.40 of €121.00 is not all of it");
  const told = await prisma.notification.findFirstOrThrow({ where: { userId: user.id, title: "Payment refunded" } });
  assert.equal(told.body, "€48.40 of a top-up was refunded to your card. €40.00 of unused credit was removed from your balance.");

  // The rest, later: all of the charge is back, so the payment is refunded and the rest of the credit leaves.
  const rest = await postStripeWebhook({ event: stripeEvent("charge.refunded", { ...done.charge, amount_refunded: 12_100, refunded: true }) });
  assert.deepEqual([rest.body.appliedCents, rest.body.clawedBackCents], [6_000, 6_000]);
  books = await assertBooks(user.id);
  assert.deepEqual([books.balanceCents, books.payments[0].status], [0, "REFUNDED"]);
  assert.equal(await prisma.creditNote.count({ where: { paymentId: payment.id } }), 0, "a refund made in the Dashboard is not a credit note of ours");
});

test("the stored PDF hash does not change on later reads, so a later change of the PDF shows", { skip }, async () => {
  const { user, email, payment, invoice, done } = await paidTopup("invoice-hash", 10_000, DUTCH_CONSUMER);
  const before = await invoiceSnapshot(payment.id);
  assert.equal(before.pdfSha256, await sha256Of(invoice.invoice_pdf));

  // The PDF that Stripe serves changes after it was issued.
  await fakeStripe(`/__pdf/invoices/${invoice.id}`, { method: "POST", body: { text: "Edited after it was issued" } });
  const now = await sha256Of(invoice.invoice_pdf);
  assert.notEqual(now, before.pdfSha256, "compared with the stored hash, the change shows");

  // Every way the portal reads the invoice again leaves the record as it was.
  const repeats = await fakeStripe("/__events", { method: "POST", body: { type: "invoice.paid", object: invoice, copies: 3, parallel: true } });
  assert.deepEqual(repeats.results.map((result) => [result.status, result.body.result]), [
    [200, "known"],
    [200, "known"],
    [200, "known"],
  ]);
  const replay = await fakeStripe("/__events", { method: "POST", body: { type: "checkout.session.completed", object: done.session } });
  assert.equal(replay.results[0].body.result, "duplicate");
  assert.deepEqual(await invoiceSnapshot(payment.id), before);
  const staff = await readPage(admin, pageFor(email));
  assert.ok(staff.html.includes(before.pdfSha256), "staff still see the hash as it was first recorded");
  assert.equal(staff.html.includes(now), false, "and not the hash of the changed PDF");
  assert.equal(await prisma.invoice.count({ where: { paymentId: payment.id } }), 1);
  assert.equal(await prisma.auditLog.count({ where: { action: "invoice.recorded", target: `payment:${payment.id}` } }), 1);
  assert.equal((await assertBooks(user.id)).balanceCents, 10_000);
});

test("invoice events are recorded once, in any order and however often they come, also before the payment is credited", { skip }, async () => {
  const { client, user } = await signedIn("invoice-order");
  const { payment, session } = await startCheckout(client, user, 5_000);
  const done = await pay(session, DUTCH_CONSUMER, { deliver: false });

  const early = await fakeStripe("/__events", { method: "POST", body: { type: "invoice.paid", object: done.invoice } });
  assert.deepEqual([early.results[0].status, early.results[0].body.result], [200, "recorded"]);
  assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, "PENDING", "recorded before the credit");
  const credited = await fakeStripe("/__events", { method: "POST", body: { type: "checkout.session.completed", object: done.session } });
  assert.equal(credited.results[0].body.result, "credited");
  const late = await fakeStripe("/__events", { method: "POST", body: { type: "invoice.finalized", object: done.invoice, copies: 3, parallel: true } });
  assert.deepEqual([...new Set(late.results.map((result) => result.body.result))], ["known"]);

  // An invoice that is not one of our top-ups is left alone.
  const foreign = await fakeStripe("/__events", { method: "POST", body: { type: "invoice.paid", object: { ...done.invoice, id: "in_test_foreign", metadata: { order: "42" } } } });
  assert.deepEqual([foreign.results[0].status, foreign.results[0].body.result], [200, "ignored"]);

  assert.equal(await prisma.invoice.count({ where: { paymentId: payment.id } }), 1);
  assert.equal(await prisma.auditLog.count({ where: { action: "invoice.recorded", target: `payment:${payment.id}` } }), 1);
  const books = await assertBooks(user.id);
  assert.equal(books.balanceCents, 5_000);
});

test("a top-up without an invoice is still refunded the old way: a plain card refund, no credit note", { skip }, async () => {
  // A card top-up paid before invoices: its checkout asked Stripe for no invoice.
  const { user, email } = await signedIn("invoice-legacy");
  const pending = await prisma.payment.create({
    data: { userId: user.id, provider: "stripe", providerId: `pending_${randomUUID()}`, amountCents: 5_000, status: "PENDING", raw: { stage: "creating" } },
  });
  const reference = { kind: "hmw_topup", paymentId: pending.id, userId: user.id, topupCents: "5000" };
  const form = new URLSearchParams({
    mode: "payment",
    customer_email: email,
    client_reference_id: pending.id,
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "eur",
    "line_items[0][price_data][unit_amount]": "5000",
    "line_items[0][price_data][product_data][name]": "hackmywebsite.ai account balance",
    success_url: `${TEST.appUrl}/wallet?topup=success&payment=${pending.id}`,
    cancel_url: `${TEST.appUrl}/wallet?topup=cancelled&payment=${pending.id}`,
    ...Object.fromEntries(Object.entries(reference).flatMap(([key, value]) => [[`metadata[${key}]`, value], [`payment_intent_data[metadata][${key}]`, value]])),
  });
  const created = await fetch(`${STRIPE.apiBase}/v1/checkout/sessions`, {
    method: "POST",
    headers: { authorization: `Bearer ${STRIPE.secretKey}`, "content-type": "application/x-www-form-urlencoded" },
    body: form,
  });
  const session = await created.json();
  await prisma.payment.update({ where: { id: pending.id }, data: { providerId: session.id, raw: { checkoutUrl: session.url } } });
  const done = await pay(session);
  assert.deepEqual(done.results.map((result) => result.type), ["charge.succeeded", "checkout.session.completed"], "no invoice events");
  assert.equal(done.invoice, null);
  const payment = await prisma.payment.findUniqueOrThrow({ where: { id: pending.id } });
  assert.equal(payment.status, "PAID");

  const refunded = await postForm(admin, pageFor(email), `value="${payment.id}"`, { amountEur: "20", reason: "Customer asked for it" });
  assert.equal(refunded.location, "/admin/payments?ok=refunded");
  await settle();
  const state = await fakeState();
  const cardRefunds = state.refunds.filter((entry) => entry.metadata?.paymentId === payment.id);
  assert.deepEqual(cardRefunds.map((entry) => [entry.amount, entry.reason, entry.payment_intent]), [[2_000, "requested_by_customer", payment.paymentIntentId]]);
  assert.equal(state.requests.filter((request) => request.path === "/v1/credit_notes" && request.params?.metadata?.paymentId === payment.id).length, 0, "no credit note");
  const books = await assertBooks(user.id);
  assert.equal(books.balanceCents, 3_000);
  assert.deepEqual(books.refunds.map((row) => [row.amountCents, row.cardCents, row.status]), [[2_000, null, "succeeded"]]);
  assert.equal(await prisma.invoice.count({ where: { paymentId: payment.id } }), 0);
  assert.equal(await prisma.creditNote.count({ where: { paymentId: payment.id } }), 0);

  // A top-up that did not go through Stripe (the local provider, a seed) has nothing to credit at Stripe either.
  const local = await createCustomer({ email: uniqueEmail("invoice-local"), balanceCents: 5_000 });
  const localPayment = await prisma.payment.findFirstOrThrow({ where: { userId: local.user.id } });
  const requestsBefore = (await fakeState()).requests.length;
  assert.equal((await postForm(admin, pageFor(local.user.email), `value="${localPayment.id}"`, { amountEur: "10", reason: "Customer asked for it" })).location, "/admin/payments?ok=refunded");
  assert.equal((await fakeState()).requests.length, requestsBefore, "nothing went to Stripe");
  assert.equal((await assertBooks(local.user.id)).balanceCents, 4_000);
});

test("clean-result credits and manual adjustments move only the wallet: no credit note, and the invoice stays as it is", { skip }, async () => {
  const { user, email, payment, invoice } = await paidTopup("invoice-wallet-only", 10_000, DUTCH_CONSUMER);
  const before = await invoiceSnapshot(payment.id);
  const requestsBefore = (await fakeState()).requests.length;

  // A clean-result credit of €50.00 for a Quick scan paid from this top-up, approved by staff.
  const domain = await createVerifiedDomain(user.id);
  const { refund, creditCents } = await cleanCreditAwaitingReview({ userId: user.id, domain, budgetCents: 10_000, tier: "RECON", payment });
  assert.equal(creditCents, 5_000);
  const decided = await postForm(admin, "/admin/payments", `value="${refund.id}"`, { decision: "approve", note: "Checked the run" });
  assert.equal(decided.location, "/admin/payments?ok=credit-approved");

  // Two manual adjustments, one each way.
  for (const amountEur of ["-20", "30"]) {
    const adjusted = await postForm(admin, "/admin/payments", 'name="email"', { email, amountEur, reason: "Correction by support" });
    assert.equal(adjusted.location, "/admin/payments?ok=adjusted");
  }

  const books = await assertBooks(user.id);
  assert.equal(books.balanceCents, 10_000 - 10_000 + 5_000 - 2_000 + 3_000);
  const state = await fakeState();
  assert.equal(state.requests.length, requestsBefore, "nothing went to Stripe");
  assert.equal(state.creditNotes.filter((note) => note.invoice === invoice.id).length, 0);
  assert.equal(await prisma.creditNote.count({ where: { paymentId: payment.id } }), 0);
  assert.deepEqual(await invoiceSnapshot(payment.id), before);
});
