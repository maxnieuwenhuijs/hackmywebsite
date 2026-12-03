// Invoices and credit notes without Stripe (S3f): what of a Stripe invoice or credit note the portal
// records, how its VAT is put into words, where a PDF may be fetched from, and how an amount on the card
// relates to the wallet's amount without VAT.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chargedCents,
  creditNoteRecord,
  describeTax,
  documentAddressAllowed,
  documentRedirectAllowed,
  idOf,
  invoiceRecord,
  taxTreatmentOf,
  walletShareOfCard,
} from "../../src/lib/invoice-core.ts";

const dutchInvoice = {
  id: "in_1",
  number: "A1B2C3D4-0001",
  status: "paid",
  currency: "usd",
  subtotal: 10_000,
  subtotal_excluding_tax: 10_000,
  total: 12_100,
  total_excluding_tax: 10_000,
  total_taxes: [{ amount: 2_100, taxability_reason: "standard_rated" }],
  customer: "cus_1",
  customer_name: "Jan Jansen",
  customer_address: { country: "nl" },
  customer_tax_ids: [],
  hosted_invoice_url: "https://invoice.stripe.com/i/acct_1/test",
  invoice_pdf: "https://pay.stripe.com/invoice/acct_1/test/pdf",
  lines: { data: [{ id: "il_1" }] },
  status_transitions: { finalized_at: 1_796_000_000 },
  created: 1_795_999_000,
  metadata: { kind: "hmw_topup", paymentId: "pay_1" },
};

test("an issued invoice is recorded with its number, amounts with and without VAT, buyer and links", () => {
  const record = invoiceRecord(dutchInvoice);
  assert.equal(record.ready, true);
  assert.deepEqual(
    [record.number, record.subtotalCents, record.taxCents, record.totalCents, record.taxTreatment, record.customerCountry, record.lineItemId, record.customerId],
    ["A1B2C3D4-0001", 10_000, 2_100, 12_100, "vat", "NL", "il_1", "cus_1"],
  );
  assert.equal(record.issuedAt.toISOString(), new Date(1_796_000_000 * 1000).toISOString(), "issued when Stripe finalized it");
  assert.equal(record.pdfUrl, dutchInvoice.invoice_pdf);
});

test("a draft, or an invoice without a number, is not recorded yet", () => {
  assert.equal(invoiceRecord({ ...dutchInvoice, status: "draft" }).ready, false);
  assert.equal(invoiceRecord({ ...dutchInvoice, number: null }).ready, false);
  assert.equal(invoiceRecord({ ...dutchInvoice, status: "void" }).ready, false);
});

test("the VAT treatment: VAT charged, reverse charged for an EU business, or none", () => {
  assert.equal(taxTreatmentOf([{ amount: 2100, taxability_reason: "standard_rated" }], 2100), "vat");
  assert.equal(taxTreatmentOf([{ amount: 0, taxability_reason: "reverse_charge" }], 0), "reverse_charge");
  assert.equal(taxTreatmentOf([{ amount: 0, taxability_reason: "not_collecting" }], 0), "none");
  assert.equal(taxTreatmentOf([], 0), "none");
  const reverse = invoiceRecord({
    ...dutchInvoice,
    total: 10_000,
    total_taxes: [{ amount: 0, taxability_reason: "reverse_charge" }],
    customer_tax_ids: [{ type: "eu_vat", value: "DE123456789" }],
    customer_address: { country: "DE" },
  });
  assert.deepEqual([reverse.taxCents, reverse.taxTreatment, reverse.customerTaxId], [0, "reverse_charge", "DE123456789"]);
});

test("the VAT in calm words", () => {
  assert.equal(describeTax({ taxTreatment: "vat", subtotalCents: 10_000, taxCents: 2_100 }), "$100.00 plus $21.00 VAT");
  assert.equal(describeTax({ taxTreatment: "reverse_charge", subtotalCents: 10_000, taxCents: 0 }), "$100.00, VAT reverse charged");
  assert.equal(describeTax({ taxTreatment: "none", subtotalCents: 125_050, taxCents: 0 }), "$1,250.50, no VAT charged");
  for (const text of [describeTax({ taxTreatment: "vat", subtotalCents: 1, taxCents: 1 }), describeTax({ taxTreatment: "none", subtotalCents: 1, taxCents: 0 })]) {
    assert.doesNotMatch(text, /\u2014/, "no em dash");
  }
});

test("a credit note is recorded with the credit, its VAT, the total back on the card and the card refund", () => {
  const record = creditNoteRecord({
    id: "cn_1",
    number: "A1B2C3D4-0001-CN-01",
    status: "issued",
    currency: "usd",
    invoice: { id: "in_1" },
    subtotal: 4_000,
    total: 4_840,
    total_excluding_tax: 4_000,
    total_taxes: [{ amount: 840, taxability_reason: "standard_rated" }],
    refunds: [{ amount_refunded: 4_840, refund: "re_1" }],
    pdf: "https://pay.stripe.com/credit_notes/acct_1/test/pdf",
    created: 1_796_000_100,
  });
  assert.deepEqual(
    [record.number, record.stripeInvoiceId, record.subtotalCents, record.taxCents, record.totalCents, record.refundCents, record.stripeRefundId],
    ["A1B2C3D4-0001-CN-01", "in_1", 4_000, 840, 4_840, 4_840, "re_1"],
  );
});

test("what the card was charged, and the wallet's part of an amount on the card", () => {
  assert.equal(chargedCents(10_000, [12_100]), 12_100);
  assert.equal(chargedCents(10_000, [null, 12_100]), 12_100, "the first known figure");
  assert.equal(chargedCents(10_000, [9_000]), 10_000, "never less than the top-up: VAT only adds");
  assert.equal(chargedCents(10_000, []), 10_000);
  assert.equal(walletShareOfCard(4_840, 10_000, 12_100), 4_000, "$48.40 back on a card charged $121.00 for $100.00 is $40.00 of credit");
  assert.equal(walletShareOfCard(12_100, 10_000, 12_100), 10_000);
  assert.equal(walletShareOfCard(2_000, 5_000, 5_000), 2_000, "without VAT the amounts are the same");
  assert.equal(walletShareOfCard(20_000, 10_000, 12_100), 10_000, "never more than the top-up");
  assert.equal(walletShareOfCard(-5, 10_000, 12_100), 0);
});

test("a PDF is fetched only from Stripe, or from the local stand-in of a test stack", () => {
  assert.equal(documentAddressAllowed("https://pay.stripe.com/invoice/acct_1/x/pdf", null), true);
  assert.equal(documentAddressAllowed("https://files.stripe.com/files/x", null), true);
  assert.equal(documentAddressAllowed("http://pay.stripe.com/invoice/x", null), false, "https only");
  assert.equal(documentAddressAllowed("https://stripe.com.example.net/x", null), false);
  assert.equal(documentAddressAllowed("https://evilstripe.com/x", null), false);
  assert.equal(documentAddressAllowed("https://user:pass@pay.stripe.com/x", null), false);
  assert.equal(documentAddressAllowed("http://127.0.0.1:3198/invoices/in_1/pdf", null), false, "no stand-in: no local address");
  const standIn = { protocol: "http", host: "127.0.0.1", port: "3198" };
  assert.equal(documentAddressAllowed("http://127.0.0.1:3198/invoices/in_1/pdf", standIn), true);
  assert.equal(documentAddressAllowed("http://127.0.0.1:3124/api/health", standIn), false, "another port is not the stand-in");
  assert.equal(documentAddressAllowed("not a url", standIn), false);
});

test("a redirect from Stripe's PDF address is followed over https only, or within the stand-in", () => {
  assert.equal(documentRedirectAllowed("https://files.stripe.com/x", null), true);
  assert.equal(documentRedirectAllowed("https://cdn.example.net/signed/x.pdf", null), true, "Stripe's file storage may sit on another host");
  assert.equal(documentRedirectAllowed("http://169.254.169.254/latest/meta-data", null), false, "never plain http");
  assert.equal(documentRedirectAllowed("https://user:pass@files.stripe.com/x", null), false);
  const standIn = { protocol: "http", host: "127.0.0.1", port: "3198" };
  assert.equal(documentRedirectAllowed("http://127.0.0.1:3198/x", standIn), true);
  assert.equal(documentRedirectAllowed("http://127.0.0.1:3124/x", standIn), false);
});

test("ids of Stripe references", () => {
  assert.equal(idOf("cus_1"), "cus_1");
  assert.equal(idOf({ id: "cus_2" }), "cus_2");
  assert.equal(idOf(null), null);
  assert.equal(idOf(""), null);
});
