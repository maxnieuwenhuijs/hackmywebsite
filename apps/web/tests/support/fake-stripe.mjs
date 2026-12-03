// A local stand-in for the parts of Stripe the portal uses. The app is pointed at
// it with STRIPE_API_BASE, which the app honours only for an sk_test_ key on a local
// deployment. Nothing here ever talks to Stripe.
//
// Stripe surface that is implemented (what the stripe SDK calls):
//   POST /v1/customers                      -> a Customer (idempotency keys honoured)
//   GET  /v1/customers/:id
//   POST /v1/customers/:id                  -> updates email, name, phone, address, preferred_locales, metadata (S3b)
//   POST /v1/checkout/sessions              -> a Checkout Session whose `url` is a page on this server.
//                                              Checked like Stripe: customer and customer_email exclude each
//                                              other, tax ID collection for an existing customer needs
//                                              customer_update[name]=auto, automatic tax for a customer without
//                                              an address needs customer_update[address]=auto.
//   GET  /v1/checkout/sessions/:id
//   POST /v1/checkout/sessions/:id/expire
//   POST /v1/refunds                        -> refunds a paid session's charge, then sends charge.refunded
//   POST /v1/refunds/:id                    -> updates the metadata of a refund
//   GET  /v1/invoices/:id                   -> the invoice of a session created with invoice_creation
//   GET  /v1/credit_notes/preview           -> what a credit note would be, VAT included
//   POST /v1/credit_notes                   -> a credit note on a paid invoice; refund_amount refunds the card,
//                                              then charge.refunded and credit_note.created are sent
//   GET  /v1/credit_notes/:id
//
// Tax, as Stripe Tax would apply it for an account with a Dutch VAT registration only (automatic_tax on):
//   buyer in NL                             -> 21% VAT, also for a business with a VAT number
//   buyer elsewhere in the EU, VAT number   -> reverse charge, no VAT (taxability_reason "reverse_charge")
//   buyer elsewhere in the EU, no number    -> 21% Dutch VAT
//   buyer outside the EU                    -> no VAT (taxability_reason "not_collecting")
// Prices are exclusive of tax unless price_data[tax_behavior]=inclusive. The buyer is chosen when the
// session is paid (below); without a choice it is the address the customer already has, or a buyer in
// the United States. A VAT number that is not a valid EU VAT number is refused, like Checkout refuses
// it, and the session stays open.
//
// The "hosted checkout" a browser lands on:
//   GET  /pay/:id                           -> a page with the buttons below and optional buyer fields
//                                              (country, name, postal_code, business_name, tax_id)
//   POST /pay/:id   action=pay              -> paid, webhooks delivered, then back to success_url
//                   action=pay_late         -> paid, back to success_url first, webhooks after LATE_MS
//                   action=pay_no_webhook   -> paid, back to success_url, no webhook at all
//                   action=cancel           -> back to cancel_url, session stays open
// Documents Stripe would host:
//   GET  /receipts/:session                 -> a receipt page
//   GET  /i/:invoice                        -> the hosted invoice page
//   GET  /invoices/:id/pdf, /credit_notes/:id/pdf -> the PDF (bytes fixed when the document is issued)
//
// A paid session sends charge.succeeded and checkout.session.completed, and when it made an invoice
// invoice.finalized and invoice.paid after that.
//
// Test-only surface:
//   GET    /__health                        -> { ok, sessions, behaviour }
//   GET    /__state                         -> { sessions, charges, refunds, requests, deliveries, customers, invoices, creditNotes }
//   DELETE /__state                         -> forget everything
//   POST   /__sessions/:id/complete         -> { paymentStatus?: "paid" | "unpaid", deliver?: true, copies?: 1, parallel?: false,
//                                                buyer?: { country, name, line1, city, postalCode, businessName, taxId } }
//   POST   /__sessions/:id/expire           -> { deliver?: true }
//   POST   /__events                        -> { type, object, copies?, parallel?, secret?, timestamp? }: sign and deliver any event
//   POST   /__fail                          -> { route, status?, type?, code?, message?, times? }: fail the next call(s) to
//                                              "customers.create" | "customers.update" | "sessions.create" | "sessions.retrieve" | "sessions.expire" |
//                                              "refunds.create" | "refunds.update" | "invoices.retrieve" | "credit_notes.preview" |
//                                              "credit_notes.create" | "credit_notes.retrieve". A queued "refunds.create" failure
//                                              also refuses the card refund of a credit note, and with it the credit note.
//   POST   /__pdf/:kind/:id                 -> { text }: replace the PDF bytes of "invoices" or "credit_notes" (a document
//                                              that changed at Stripe after it was issued)
//
// Failure simulation without extra wiring: a session for an email that starts with
// "stripe-down" (given as customer_email or as the customer's email) gets a 500 from
// POST /v1/checkout/sessions.
//
// Reloading: the server started by startFakeStripe() keeps its state but takes its behaviour from
// this file as it is now. A request after the file changed loads it again, so a change here needs no
// restart of the test stack. A version that does not load (a save half way) is skipped and the last
// one keeps working.

import fs from "node:fs";
import http from "node:http";
import { createHmac, randomBytes } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

export const FAKE_STRIPE_API_VERSION = "2026-10-28.endive";
/** Which behaviour of this file answers: /__health reports it. */
export const FAKE_STRIPE_BEHAVIOUR = "packages-eur-1";
const LATE_MS = 3000;
const SELF = fileURLToPath(import.meta.url);

const EU = new Set([
  "AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GR", "HR", "HU", "IE", "IT",
  "LT", "LU", "LV", "MT", "NL", "PL", "PT", "RO", "SE", "SI", "SK",
]);
/** The format check Checkout applies to an EU VAT number (eu_vat): country prefix, then 8 to 12 letters or digits. */
const EU_VAT = /^(AT|BE|BG|CY|CZ|DE|DK|EE|EL|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK|XI)[0-9A-Z]{8,12}$/;
const HOME_COUNTRY = "NL";
const HOME_RATE = 21;
const US_BUYER = { country: "US", postalCode: "10001", city: "New York", line1: "1 Test Street", name: "Test Buyer" };

function id(prefix) {
  return `${prefix}_test_${randomBytes(12).toString("hex")}`;
}

function unix(ms = Date.now()) {
  return Math.floor(ms / 1000);
}

/** The Stripe-Signature header for a payload, exactly as Stripe computes it. */
export function signStripePayload(payload, secret, timestamp = unix()) {
  const signature = createHmac("sha256", secret).update(`${timestamp}.${payload}`, "utf8").digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

/** An event envelope around an object, as Stripe sends it to a webhook. */
export function stripeEvent(type, object, { eventId = id("evt"), created = unix() } = {}) {
  return {
    id: eventId,
    object: "event",
    api_version: FAKE_STRIPE_API_VERSION,
    created,
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
    data: { object },
  };
}

/** "a[b][0][c]=1" style form bodies, as the stripe SDK sends them, into nested objects and arrays. */
export function parseStripeForm(body) {
  const root = {};
  for (const [rawKey, value] of new URLSearchParams(body)) {
    const path = [...rawKey.matchAll(/([^[\]]+)/g)].map((match) => match[1]);
    let node = root;
    path.forEach((part, index) => {
      const last = index === path.length - 1;
      if (last) {
        node[part] = value;
        return;
      }
      if (node[part] === undefined) node[part] = /^\d+$/.test(path[index + 1]) ? [] : {};
      node = node[part];
    });
  }
  return root;
}

// ---------------------------------------------------------------- the server

function fileVersion() {
  try {
    return fs.statSync(SELF).mtimeMs;
  } catch {
    return 0;
  }
}

/** The state the server keeps across reloads of its behaviour. New parts are added when a newer behaviour needs them. */
function ensureState(state) {
  state.sessions ??= new Map();
  state.charges ??= new Map();
  state.refunds ??= [];
  state.requests ??= [];
  state.deliveries ??= [];
  state.idempotent ??= new Map();
  state.failures ??= [];
  state.customers ??= new Map();
  state.invoices ??= new Map();
  state.creditNotes ??= new Map();
  state.pdfs ??= new Map();
  state.invoiceSeq ??= 0;
  // Stripe numbers invoices with a prefix of the account and a sequence: a new prefix per start
  // keeps numbers unique in a test database that outlives this server.
  state.invoicePrefix ??= randomBytes(4).toString("hex").toUpperCase();
  return state;
}

export function startFakeStripe({ port, appUrl, webhookSecret, quiet = false, lateMs = LATE_MS } = {}) {
  if (!port || !appUrl || !webhookSecret) throw new Error("startFakeStripe needs { port, appUrl, webhookSecret }");
  const publicUrl = `http://127.0.0.1:${port}`;
  const ctx = {
    state: ensureState({}),
    publicUrl,
    appUrl,
    webhookUrl: `${appUrl.replace(/\/+$/, "")}/api/webhooks/stripe`,
    webhookSecret,
    lateMs,
    log: (line) => {
      if (!quiet) console.log(`[fake-stripe] ${line}`);
    },
  };

  let loaded = { version: fileVersion(), handle: handleFakeStripeRequest, behaviour: FAKE_STRIPE_BEHAVIOUR };
  let loading = null;
  async function current() {
    const version = fileVersion();
    if (version === loaded.version) return loaded;
    if (!loading) {
      loading = import(`${pathToFileURL(SELF).href}?v=${version}`)
        .then((module) => {
          if (typeof module.handleFakeStripeRequest !== "function") throw new Error("handleFakeStripeRequest is missing");
          loaded = { version, handle: module.handleFakeStripeRequest, behaviour: module.FAKE_STRIPE_BEHAVIOUR };
          ctx.log(`behaviour reloaded from ${SELF} (${loaded.behaviour})`);
        })
        .catch((error) => {
          loaded = { ...loaded, version };
          ctx.log(`reload failed, the previous behaviour stays: ${error instanceof Error ? error.message : error}`);
        })
        .finally(() => {
          loading = null;
        });
    }
    await loading;
    return loaded;
  }

  const server = http.createServer(async (req, res) => {
    const { handle, behaviour } = await current();
    ctx.behaviour = behaviour;
    return handle(ctx, req, res);
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      ctx.log(`listening on ${publicUrl}, webhooks go to ${ctx.webhookUrl}`);
      resolve({
        server,
        url: publicUrl,
        state: ctx.state,
        deliver: (type, object, options) => deliver(ctx, type, object, options),
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

// ----------------------------------------------------------------- plumbing

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
    "request-id": id("req"),
  });
  res.end(payload);
}

function html(res, status, body) {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

function redirect(res, location) {
  res.writeHead(303, { location, "content-length": 0 });
  res.end();
}

function apiError(res, status, { type = "invalid_request_error", code, param, message }) {
  return json(res, status, { error: { type, ...(code ? { code } : {}), ...(param ? { param } : {}), message } });
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error("body too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function takeFailure(state, route) {
  const index = state.failures.findIndex((failure) => failure.route === route);
  if (index < 0) return null;
  const failure = state.failures[index];
  failure.times -= 1;
  if (failure.times <= 0) state.failures.splice(index, 1);
  return failure;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function money(cents, currency = "eur") {
  const symbol = { usd: "$", eur: "€" }[String(currency).toLowerCase()];
  return `${symbol ?? `${String(currency).toUpperCase()} `}${(Number(cents || 0) / 100).toFixed(2)}`;
}

const truthy = (value) => value === true || value === "true";

function list(data, url) {
  return { object: "list", data, has_more: false, total_count: data.length, url };
}

async function deliver(ctx, type, object, { copies = 1, parallel = false, secret = ctx.webhookSecret, timestamp, eventId } = {}) {
  const event = stripeEvent(type, object, { eventId });
  const payload = JSON.stringify(event);
  const send = async () => {
    try {
      const response = await fetch(ctx.webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json", "stripe-signature": signStripePayload(payload, secret, timestamp) },
        body: payload,
      });
      const result = { type, eventId: event.id, status: response.status, body: await response.json().catch(() => null) };
      ctx.state.deliveries.push({ ...result, at: Date.now() });
      ctx.log(`${type} -> ${response.status}`);
      return result;
    } catch (error) {
      const result = { type, eventId: event.id, status: 0, body: null, error: error instanceof Error ? error.message : String(error) };
      ctx.state.deliveries.push({ ...result, at: Date.now() });
      ctx.log(`${type} -> delivery failed: ${result.error}`);
      return result;
    }
  };
  const results = [];
  if (parallel) results.push(...(await Promise.all(Array.from({ length: copies }, send))));
  else for (let copy = 0; copy < copies; copy++) results.push(await send());
  return results;
}

function later(ctx, ms, work) {
  setTimeout(() => void work().catch((error) => ctx.log(`late work failed: ${error instanceof Error ? error.message : error}`)), ms).unref?.();
}

// ------------------------------------------------------------------ objects

function publicSession(session) {
  const { params: _params, ...rest } = session;
  return rest;
}

function customerEmail(ctx, session) {
  const customer = session.customer ? ctx.state.customers.get(session.customer) : null;
  return session.customer_details?.email || session.customer_email || customer?.email || null;
}

function createCustomer(ctx, params) {
  const customer = {
    id: id("cus"),
    object: "customer",
    email: params.email || null,
    name: params.name || null,
    phone: null,
    address: null,
    shipping: null,
    tax_exempt: "none",
    preferred_locales: Array.isArray(params.preferred_locales) ? params.preferred_locales : [],
    metadata: params.metadata || {},
    invoice_prefix: ctx.state.invoicePrefix,
    created: unix(),
    livemode: false,
    // Not part of Stripe's customer object (a separate list there): the tax IDs saved on it.
    tax_ids: [],
  };
  ctx.state.customers.set(customer.id, customer);
  return customer;
}

/** The problem Stripe would answer for these session parameters, or null. */
function sessionProblem(ctx, params) {
  if (params.customer && params.customer_email) {
    return { status: 400, message: "You may only specify one of these parameters: customer, customer_email." };
  }
  const customer = params.customer ? ctx.state.customers.get(params.customer) : null;
  if (params.customer && !customer) {
    return { status: 400, code: "resource_missing", param: "customer", message: `No such customer: '${params.customer}'` };
  }
  const update = params.customer_update || {};
  if (params.customer_update && !params.customer) {
    return { status: 400, param: "customer_update", message: "customer_update can only be used with customer." };
  }
  if (customer && truthy(params.tax_id_collection?.enabled) && update.name !== "auto") {
    return {
      status: 400,
      param: "tax_id_collection",
      message: "tax_id_collection requires updating business name on the customer. To enable tax ID collection for an existing customer, please set `customer_update[name]` to `auto`.",
    };
  }
  if (customer && truthy(params.automatic_tax?.enabled) && !customer.address && update.address !== "auto" && update.shipping !== "auto") {
    return {
      status: 400,
      param: "automatic_tax",
      message:
        "Automatic tax calculation in Checkout requires a valid address on the Customer. Add a valid address to the Customer or set either `customer_update[address]` to 'auto' or `customer_update[shipping]` to 'auto' to save the address entered in Checkout to the Customer.",
    };
  }
  if (truthy(params.invoice_creation?.enabled) && (params.mode || "payment") !== "payment") {
    return { status: 400, param: "invoice_creation", message: "invoice_creation can only be used in payment mode." };
  }
  return null;
}

/** The tax Stripe Tax would add for this buyer, as rate in percent and the reason Stripe gives. */
function taxRuleFor({ automaticTax, country, taxId }) {
  if (!automaticTax) return null;
  if (country === HOME_COUNTRY) return { rate: HOME_RATE, reason: "standard_rated", rateId: "txr_test_nl_vat_21" };
  if (EU.has(country)) {
    return taxId ? { rate: 0, reason: "reverse_charge", rateId: "txr_test_eu_reverse_charge" } : { rate: HOME_RATE, reason: "standard_rated", rateId: "txr_test_nl_vat_21" };
  }
  return { rate: 0, reason: "not_collecting", rateId: null };
}

function lineTax(amount, rule, behavior) {
  if (!rule || !rule.rate) return { net: amount, tax: 0 };
  if (behavior === "inclusive") {
    const net = Math.round((amount * 100) / (100 + rule.rate));
    return { net, tax: amount - net };
  }
  return { net: amount, tax: Math.round((amount * rule.rate) / 100) };
}

function taxEntry(rule, tax, taxable, behavior) {
  return {
    amount: tax,
    tax_behavior: behavior === "inclusive" ? "inclusive" : "exclusive",
    tax_rate_details: rule.rateId ? { tax_rate: rule.rateId } : null,
    taxability_reason: rule.reason,
    taxable_amount: taxable,
    type: "tax_rate_details",
  };
}

/** Line items of a session with their amounts before and after tax. */
function priceLines(session, rule) {
  const items = Array.isArray(session.params?.line_items) ? session.params.line_items : [];
  return items.map((item) => {
    const quantity = Number(item?.quantity || 1);
    const gross = Number(item?.price_data?.unit_amount || 0) * quantity;
    const behavior = item?.price_data?.tax_behavior === "inclusive" ? "inclusive" : "exclusive";
    const { net, tax } = lineTax(gross, rule, behavior);
    return {
      description: item?.price_data?.product_data?.name || "Item",
      quantity,
      unitAmount: Number(item?.price_data?.unit_amount || 0),
      behavior,
      net,
      tax,
      total: behavior === "inclusive" ? gross : net + tax,
    };
  });
}

function sumOf(values) {
  return values.reduce((sum, value) => sum + value, 0);
}

function createSession(ctx, params) {
  const items = Array.isArray(params.line_items) ? params.line_items : [];
  const subtotal = items.reduce((sum, item) => sum + Number(item?.price_data?.unit_amount || 0) * Number(item?.quantity || 1), 0);
  const customer = params.customer ? ctx.state.customers.get(params.customer) : null;
  const automaticTax = truthy(params.automatic_tax?.enabled);
  const sessionId = id("cs");
  const session = {
    id: sessionId,
    object: "checkout.session",
    mode: params.mode || "payment",
    status: "open",
    payment_status: "unpaid",
    amount_subtotal: subtotal,
    amount_total: subtotal,
    currency: items[0]?.price_data?.currency || "usd",
    client_reference_id: params.client_reference_id ?? null,
    customer: customer ? customer.id : null,
    customer_email: params.customer_email ?? null,
    customer_details: null,
    metadata: params.metadata || {},
    payment_intent: null,
    invoice: null,
    automatic_tax: { enabled: automaticTax, liability: automaticTax ? { type: "self" } : null, status: automaticTax ? "requires_location_inputs" : null },
    invoice_creation: params.invoice_creation ? { enabled: truthy(params.invoice_creation.enabled), invoice_data: params.invoice_creation.invoice_data || {} } : null,
    tax_id_collection: { enabled: truthy(params.tax_id_collection?.enabled), required: params.tax_id_collection?.required || "never" },
    total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 },
    success_url: params.success_url || null,
    cancel_url: params.cancel_url || null,
    url: `${ctx.publicUrl}/pay/${sessionId}`,
    created: unix(),
    expires_at: unix() + 24 * 60 * 60,
    livemode: false,
    params,
  };
  // A customer whose address Stripe already has gets the tax on the session at once, as on Stripe's page.
  if (automaticTax && customer?.address?.country) {
    const rule = taxRuleFor({ automaticTax, country: customer.address.country, taxId: customer.tax_ids.find((entry) => entry.type === "eu_vat")?.value });
    const lines = priceLines(session, rule);
    session.total_details.amount_tax = sumOf(lines.map((line) => line.tax));
    session.amount_total = sumOf(lines.map((line) => line.total));
    session.automatic_tax.status = "complete";
  }
  ctx.state.sessions.set(sessionId, session);
  return session;
}

/** The buyer of a payment: what the test or the page chose, else the customer's saved address, else a buyer in the US. */
function buyerFor(ctx, session, input = {}) {
  const customer = session.customer ? ctx.state.customers.get(session.customer) : null;
  const pick = (...values) => values.find((value) => typeof value === "string" && value.trim() !== "")?.trim() ?? "";
  // What Checkout fills in for a returning customer: the address and the VAT number saved on it.
  const saved = customer?.address?.country
    ? {
        country: customer.address.country,
        postalCode: customer.address.postal_code,
        city: customer.address.city,
        line1: customer.address.line1,
        name: customer.name,
        taxId: customer.tax_ids.find((entry) => entry.type === "eu_vat")?.value,
      }
    : null;
  const chosen = pick(input.country).toUpperCase();
  // A buyer in another country than the saved one is somebody else: nothing saved carries over.
  const base = chosen ? (saved && saved.country === chosen ? saved : { country: chosen }) : saved || US_BUYER;
  return {
    country: base.country,
    postalCode: pick(input.postalCode, input.postal_code, base.postalCode) || "1011 AB",
    city: pick(input.city, base.city) || "Amsterdam",
    line1: pick(input.line1, base.line1) || "Teststraat 1",
    name: pick(input.name, base.name) || "Test Buyer",
    businessName: pick(input.businessName, input.business_name),
    taxId: pick(input.taxId, input.tax_id, base.taxId)
      .toUpperCase()
      .replace(/[\s.-]/g, ""),
  };
}

/** Why Checkout would not accept this buyer, or null. */
function buyerProblem(session, buyer) {
  if (!buyer.taxId) return null;
  if (!session.tax_id_collection?.enabled) return { code: "tax_id_collection_disabled", message: "This Checkout Session does not collect tax IDs." };
  if (!EU_VAT.test(buyer.taxId)) return { code: "tax_id_invalid", message: `Invalid value for eu_vat: ${buyer.taxId}.` };
  return null;
}

function nextInvoiceNumber(ctx) {
  ctx.state.invoiceSeq += 1;
  return `${ctx.state.invoicePrefix}-${String(ctx.state.invoiceSeq).padStart(4, "0")}`;
}

function pdfBytes(lines) {
  return Buffer.from(`%PDF-1.4\n%Fake Stripe document (test stack)\n${lines.map((line) => `% ${line}`).join("\n")}\n%%EOF\n`, "utf8");
}

/** The invoice Stripe makes after a payment of a session with invoice_creation. Finalized and paid at once. */
function createInvoice(ctx, session, { buyer, rule, lines, customer }) {
  const invoiceId = id("in");
  const data = session.invoice_creation?.invoice_data || {};
  const now = unix();
  const subtotal = sumOf(lines.map((line) => line.net));
  const tax = sumOf(lines.map((line) => line.tax));
  const total = sumOf(lines.map((line) => line.total));
  const invoiceLines = lines.map((line) => ({
    id: id("il"),
    object: "line_item",
    amount: line.net,
    currency: session.currency,
    description: line.description,
    quantity: line.quantity,
    metadata: {},
    pricing: { type: "price_details", unit_amount_decimal: String(line.unitAmount) },
    taxes: rule ? [taxEntry(rule, line.tax, line.net, line.behavior)] : [],
  }));
  const invoice = {
    id: invoiceId,
    object: "invoice",
    account_country: "NL",
    account_name: "hackmywebsite.ai (test stack)",
    account_tax_ids: null,
    amount_due: total,
    amount_paid: total,
    amount_remaining: 0,
    automatic_tax: { enabled: Boolean(rule), status: rule ? "complete" : null },
    billing_reason: "manual",
    collection_method: "charge_automatically",
    created: now,
    currency: session.currency,
    custom_fields: Array.isArray(data.custom_fields) ? data.custom_fields : null,
    customer: customer ? customer.id : null,
    customer_address: { city: buyer.city, country: buyer.country, line1: buyer.line1, line2: null, postal_code: buyer.postalCode, state: null },
    customer_email: customerEmail(ctx, session),
    customer_name: buyer.businessName || buyer.name,
    customer_tax_exempt: "none",
    customer_tax_ids: buyer.taxId ? [{ type: "eu_vat", value: buyer.taxId }] : [],
    description: data.description || null,
    effective_at: now,
    footer: data.footer || null,
    hosted_invoice_url: `${ctx.publicUrl}/i/${invoiceId}`,
    invoice_pdf: `${ctx.publicUrl}/invoices/${invoiceId}/pdf`,
    lines: list(invoiceLines, `/v1/invoices/${invoiceId}/lines`),
    livemode: false,
    metadata: data.metadata || {},
    number: nextInvoiceNumber(ctx),
    parent: null,
    post_payment_credit_notes_amount: 0,
    pre_payment_credit_notes_amount: 0,
    rendering: data.rendering_options ? { amount_tax_display: data.rendering_options.amount_tax_display || null } : null,
    status: "paid",
    status_transitions: { finalized_at: now, paid_at: now, marked_uncollectible_at: null, voided_at: null },
    subtotal,
    subtotal_excluding_tax: subtotal,
    total,
    total_excluding_tax: subtotal,
    total_taxes: rule ? [taxEntry(rule, tax, subtotal, lines[0]?.behavior)] : [],
    // Not part of Stripe's invoice object: the payment it belongs to, for the credit notes of this server.
    _paymentIntent: session.payment_intent,
  };
  ctx.state.invoices.set(invoiceId, invoice);
  ctx.state.pdfs.set(`invoices:${invoiceId}`, pdfBytes([`Invoice ${invoice.number}`, `Customer ${invoice.customer_name}`, `Subtotal ${money(subtotal, invoice.currency)}`, `VAT ${money(tax, invoice.currency)}`, `Total ${money(total, invoice.currency)}`]));
  return invoice;
}

function publicInvoice(invoice) {
  const { _paymentIntent: _hidden, ...rest } = invoice;
  return rest;
}

/** Mark a session paid (or completed but unpaid, like a delayed payment method) and create its charge and invoice. */
function completeSession(ctx, session, paymentStatus = "paid", buyerInput = {}) {
  if (session.status !== "open") return { charge: null, invoice: null };
  const buyer = buyerFor(ctx, session, buyerInput);
  const customer = session.customer ? ctx.state.customers.get(session.customer) : null;
  const rule = taxRuleFor({ automaticTax: session.automatic_tax?.enabled, country: buyer.country, taxId: buyer.taxId });
  const lines = priceLines(session, rule);
  session.status = "complete";
  session.payment_status = paymentStatus;
  session.payment_intent = id("pi");
  session.url = null;
  session.amount_subtotal = sumOf(lines.map((line) => (line.behavior === "inclusive" ? line.total : line.net)));
  session.total_details = { amount_discount: 0, amount_shipping: 0, amount_tax: sumOf(lines.map((line) => line.tax)) };
  session.amount_total = sumOf(lines.map((line) => line.total));
  if (session.automatic_tax?.enabled) session.automatic_tax.status = "complete";
  session.customer_details = {
    email: customerEmail(ctx, session),
    name: buyer.businessName || buyer.name,
    address: { city: buyer.city, country: buyer.country, line1: buyer.line1, line2: null, postal_code: buyer.postalCode, state: null },
    phone: null,
    tax_exempt: rule?.reason === "reverse_charge" ? "reverse" : "none",
    tax_ids: buyer.taxId ? [{ type: "eu_vat", value: buyer.taxId }] : [],
  };
  // What Checkout saves on the customer (customer_update), and the VAT number it collected.
  const update = session.params?.customer_update || {};
  if (customer) {
    if (update.address === "auto") customer.address = { ...session.customer_details.address };
    if (update.name === "auto" && (buyer.businessName || buyer.name)) customer.name = buyer.businessName || buyer.name;
    if (buyer.taxId && !customer.tax_ids.some((entry) => entry.value === buyer.taxId)) {
      customer.tax_ids.push({
        id: id("txi"),
        object: "tax_id",
        type: "eu_vat",
        value: buyer.taxId,
        country: buyer.taxId.slice(0, 2),
        verification: { status: "pending", verified_address: null, verified_name: null },
      });
    }
  }
  if (paymentStatus !== "paid") return { charge: null, invoice: null };
  const charge = {
    id: id("ch"),
    object: "charge",
    amount: session.amount_total,
    amount_refunded: 0,
    currency: session.currency,
    paid: true,
    refunded: false,
    status: "succeeded",
    payment_intent: session.payment_intent,
    metadata: session.params?.payment_intent_data?.metadata || {},
    receipt_url: `${ctx.publicUrl}/receipts/${session.id}`,
    created: unix(),
    livemode: false,
  };
  ctx.state.charges.set(session.payment_intent, charge);
  let invoice = null;
  if (session.invoice_creation?.enabled) {
    invoice = createInvoice(ctx, session, { buyer, rule, lines, customer });
    session.invoice = invoice.id;
  }
  return { charge, invoice };
}

async function sendPaidWebhooks(ctx, session, charge, invoice, options = {}) {
  const results = [];
  if (charge) results.push(...(await deliver(ctx, "charge.succeeded", charge)));
  results.push(...(await deliver(ctx, "checkout.session.completed", publicSession(session), options)));
  if (invoice) {
    results.push(...(await deliver(ctx, "invoice.finalized", publicInvoice(invoice))));
    results.push(...(await deliver(ctx, "invoice.paid", publicInvoice(invoice))));
  }
  return results;
}

/** Refund part of a charge. Returns the refund, or a Stripe error answer. */
function refundCharge(ctx, charge, amount, { reason = null, metadata = {} } = {}) {
  if (!Number.isInteger(amount) || amount <= 0) return { error: { status: 400, code: "parameter_invalid_integer", message: "Invalid positive integer" } };
  if (amount > charge.amount - charge.amount_refunded) {
    return {
      error: {
        status: 400,
        code: "charge_already_refunded",
        message: `Refund amount (${money(amount)}) is greater than unrefunded amount on charge (${money(charge.amount - charge.amount_refunded)})`,
      },
    };
  }
  charge.amount_refunded += amount;
  charge.refunded = charge.amount_refunded >= charge.amount;
  const refund = {
    id: id("re"),
    object: "refund",
    amount,
    currency: charge.currency,
    charge: charge.id,
    payment_intent: charge.payment_intent,
    reason,
    metadata,
    status: "succeeded",
    created: unix(),
  };
  ctx.state.refunds.push(refund);
  ctx.log(`refund ${refund.id}: ${amount} of charge ${charge.id}`);
  // Stripe reports the refund back through the webhook as well.
  later(ctx, 150, () => deliver(ctx, "charge.refunded", { ...charge }));
  return { refund };
}

/** What a credit note with these parameters would be: amounts per line, VAT included, or a Stripe error. */
function creditNoteFigures(ctx, params) {
  const invoice = ctx.state.invoices.get(String(params.invoice || ""));
  if (!invoice) return { error: { status: 404, code: "resource_missing", param: "invoice", message: `No such invoice: '${params.invoice}'` } };
  if (invoice.status !== "paid") return { error: { status: 400, message: "The fake Stripe server only makes credit notes for paid invoices." } };
  const issued = [...ctx.state.creditNotes.values()].filter((note) => note.invoice === invoice.id && note.status === "issued");
  const creditedOn = (lineId) => sumOf(issued.flatMap((note) => note.lines.data).filter((line) => line.invoice_line_item === lineId).map((line) => line.amount));
  const lines = [];
  const asked = Array.isArray(params.lines) ? params.lines : [];
  if (asked.length) {
    for (const entry of asked) {
      if (entry?.type !== "invoice_line_item") {
        return { error: { status: 400, param: "lines", message: "custom_line_item is not valid when the invoice is set up with automatic_tax[enabled]=true." } };
      }
      const line = invoice.lines.data.find((candidate) => candidate.id === entry.invoice_line_item);
      if (!line) return { error: { status: 400, code: "resource_missing", param: "lines", message: `No such invoice line item: '${entry.invoice_line_item}'` } };
      const amount = entry.amount !== undefined ? Number(entry.amount) : Math.round((line.amount * Number(entry.quantity || line.quantity)) / line.quantity);
      if (!Number.isInteger(amount) || amount <= 0) return { error: { status: 400, code: "parameter_invalid_integer", param: "lines", message: "Invalid positive integer" } };
      if (amount > line.amount - creditedOn(line.id)) {
        return { error: { status: 400, param: "lines", message: `The amount to credit (${money(amount)}) exceeds the amount left on the invoice line (${money(line.amount - creditedOn(line.id))}).` } };
      }
      // With automatic tax the line amount is tax exclusive; the VAT follows the share of the line.
      const lineTaxTotal = sumOf(line.taxes.map((entryTax) => entryTax.amount));
      const tax = line.amount ? Math.round((lineTaxTotal * amount) / line.amount) : 0;
      lines.push({ line, amount, tax });
    }
  } else if (params.amount !== undefined) {
    const total = Number(params.amount);
    const line = invoice.lines.data[0];
    const net = invoice.total ? Math.round((total * invoice.subtotal) / invoice.total) : total;
    lines.push({ line, amount: net, tax: total - net });
  } else {
    return { error: { status: 400, message: "One of amount, lines, or shipping_cost must be provided." } };
  }
  const subtotal = sumOf(lines.map((entry) => entry.amount));
  const tax = sumOf(lines.map((entry) => entry.tax));
  const total = subtotal + tax;
  if (total > invoice.total - invoice.post_payment_credit_notes_amount) {
    return { error: { status: 400, message: `The credit note total (${money(total)}) exceeds the amount left to credit on the invoice.` } };
  }
  const refundAmount = Number(params.refund_amount || 0);
  const creditAmount = Number(params.credit_amount || 0);
  const outOfBand = Number(params.out_of_band_amount || 0);
  const given = params.refund_amount !== undefined || params.credit_amount !== undefined || params.out_of_band_amount !== undefined;
  if (given && refundAmount + creditAmount + outOfBand !== total) {
    return {
      error: {
        status: 400,
        message: `The sum of credit amount, refund amount and out of band amount (${money(refundAmount + creditAmount + outOfBand)}) must equal the credit note amount (${money(total)}).`,
      },
    };
  }
  const rule = invoice.total_taxes?.[0] || null;
  return {
    invoice,
    lines,
    subtotal,
    tax,
    total,
    refundAmount,
    creditAmount: given ? creditAmount : total,
    outOfBand,
    totalTaxes: rule ? [{ ...rule, amount: tax, taxable_amount: subtotal }] : [],
  };
}

function creditNoteObject(ctx, figures, params, { noteId, number, refund }) {
  return {
    id: noteId,
    object: "credit_note",
    amount: figures.total,
    amount_shipping: 0,
    created: unix(),
    currency: figures.invoice.currency,
    customer: figures.invoice.customer,
    customer_balance_transaction: null,
    discount_amount: 0,
    discount_amounts: [],
    effective_at: unix(),
    invoice: figures.invoice.id,
    lines: list(
      figures.lines.map((entry) => ({
        id: id("cnli"),
        object: "credit_note_line_item",
        amount: entry.amount,
        description: entry.line.description,
        invoice_line_item: entry.line.id,
        quantity: entry.line.quantity,
        type: "invoice_line_item",
        taxes: entry.tax || entry.line.taxes.length ? entry.line.taxes.map((tax) => ({ ...tax, amount: entry.tax, taxable_amount: entry.amount })) : [],
      })),
      `/v1/credit_notes/${noteId}/lines`,
    ),
    livemode: false,
    memo: params.memo || null,
    metadata: params.metadata || {},
    number,
    out_of_band_amount: figures.outOfBand || null,
    pdf: `${ctx.publicUrl}/credit_notes/${noteId}/pdf`,
    post_payment_amount: figures.total,
    pre_payment_amount: 0,
    pretax_credit_amounts: [],
    reason: params.reason || null,
    refunds: refund ? [{ amount_refunded: refund.amount, payment_record_refund: null, refund: refund.id, type: "refund" }] : [],
    shipping_cost: null,
    status: "issued",
    subtotal: figures.subtotal,
    subtotal_excluding_tax: figures.subtotal,
    total: figures.total,
    total_excluding_tax: figures.subtotal,
    total_taxes: figures.totalTaxes,
    type: "post_payment",
    voided_at: null,
  };
}

// ------------------------------------------------------------------- pages

function checkoutPage(ctx, session, problem = "") {
  const amount = money(session.amount_total, session.currency);
  const name = session.params?.line_items?.[0]?.price_data?.product_data?.name || "Payment";
  const button = (action, label) =>
    `<button type="submit" name="action" value="${action}" style="display:block;margin:8px 0;padding:10px 16px">${label}</button>`;
  const field = (fieldName, label, value = "") =>
    `<label style="display:block;margin:6px 0">${label} <input name="${fieldName}" value="${escapeHtml(value)}"></label>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fake Stripe Checkout</title></head>
<body style="font-family:Arial,sans-serif;max-width:520px;margin:48px auto;color:#0f172a">
<p style="font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#64748b">Fake Stripe Checkout (test stack)</p>
<h1 data-testid="amount">${amount}</h1>
<p data-testid="product">${escapeHtml(name)}</p>
<p data-testid="email">${escapeHtml(customerEmail(ctx, session) || "")}</p>
${session.automatic_tax?.enabled ? `<p data-testid="tax">Tax is calculated from the billing address. VAT so far: ${money(session.total_details?.amount_tax || 0, session.currency)}.</p>` : ""}
${problem ? `<p role="alert" data-testid="problem">${escapeHtml(problem)}</p>` : ""}
<p>Session ${session.id}, status ${session.status}.</p>
${
  session.status === "open"
    ? `<form method="post" action="/pay/${session.id}">
${field("country", "Country (two letters)")}
${field("name", "Name")}
${field("postal_code", "Postal code")}
${session.tax_id_collection?.enabled ? `${field("business_name", "Business name")}${field("tax_id", "VAT number")}` : ""}
${button("pay", "Pay")}
${button("pay_late", "Pay, webhook late")}
${button("pay_no_webhook", "Pay, no webhook")}
${button("cancel", "Cancel")}
</form>`
    : "<p>This session is no longer open.</p>"
}
</body></html>`;
}

function invoicePage(invoice) {
  const tax = sumOf((invoice.total_taxes || []).map((entry) => entry.amount));
  const reverse = (invoice.total_taxes || []).some((entry) => entry.taxability_reason === "reverse_charge");
  return `<!doctype html><title>Invoice ${escapeHtml(invoice.number)}</title><h1>Invoice ${escapeHtml(invoice.number)}</h1>
<p>${escapeHtml(invoice.customer_name || "")} ${escapeHtml(invoice.customer_address?.country || "")}</p>
<p>Subtotal ${money(invoice.subtotal, invoice.currency)}. VAT ${money(tax, invoice.currency)}${reverse ? " (reverse charge)" : ""}. Total ${money(invoice.total, invoice.currency)}. ${escapeHtml(invoice.status)}.</p>`;
}

// ----------------------------------------------------------------- the handler

/** Answers one request. The server of startFakeStripe() calls the newest version of this function. */
export async function handleFakeStripeRequest(ctx, req, res) {
  const state = ensureState(ctx.state);
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const segments = url.pathname.split("/").filter(Boolean);
  try {
    // ------------------------------------------------------------ test API
    if (req.method === "GET" && url.pathname === "/__health") {
      return json(res, 200, { ok: true, sessions: state.sessions.size, behaviour: FAKE_STRIPE_BEHAVIOUR });
    }

    if (req.method === "GET" && url.pathname === "/__state") {
      return json(res, 200, {
        sessions: [...state.sessions.values()],
        charges: [...state.charges.values()],
        refunds: state.refunds,
        requests: state.requests,
        deliveries: state.deliveries,
        customers: [...state.customers.values()],
        invoices: [...state.invoices.values()].map(publicInvoice),
        creditNotes: [...state.creditNotes.values()],
      });
    }

    if (req.method === "DELETE" && url.pathname === "/__state") {
      state.sessions.clear();
      state.charges.clear();
      state.idempotent.clear();
      state.customers.clear();
      state.invoices.clear();
      state.creditNotes.clear();
      state.pdfs.clear();
      state.refunds.length = 0;
      state.requests.length = 0;
      state.deliveries.length = 0;
      state.failures.length = 0;
      return json(res, 200, { cleared: true });
    }

    if (req.method === "POST" && url.pathname === "/__fail") {
      const body = JSON.parse((await readBody(req)) || "{}");
      state.failures.push({
        route: String(body.route || ""),
        status: Number(body.status || 500),
        type: body.type || (Number(body.status || 500) >= 500 ? "api_error" : "invalid_request_error"),
        code: body.code,
        message: body.message || "Simulated Stripe failure",
        times: Number(body.times || 1),
      });
      return json(res, 200, { queued: state.failures.length });
    }

    if (req.method === "POST" && url.pathname === "/__events") {
      const body = JSON.parse((await readBody(req)) || "{}");
      if (!body.type || !body.object) return json(res, 400, { error: "type and object are required" });
      const results = await deliver(ctx, body.type, body.object, {
        copies: Number(body.copies || 1),
        parallel: Boolean(body.parallel),
        secret: body.secret || ctx.webhookSecret,
        timestamp: body.timestamp,
        eventId: body.eventId,
      });
      return json(res, 200, { results });
    }

    if (req.method === "POST" && segments[0] === "__pdf" && segments[1] && segments[2]) {
      const key = `${segments[1]}:${segments[2]}`;
      if (!state.pdfs.has(key)) return json(res, 404, { error: "No such document" });
      const body = JSON.parse((await readBody(req)) || "{}");
      state.pdfs.set(key, pdfBytes([String(body.text || "changed after it was issued")]));
      return json(res, 200, { replaced: key });
    }

    if (req.method === "POST" && segments[0] === "__sessions" && segments[2] === "complete") {
      const session = state.sessions.get(segments[1]);
      if (!session) return json(res, 404, { error: "No such session" });
      const body = JSON.parse((await readBody(req)) || "{}");
      if (session.status === "open") {
        const problem = buyerProblem(session, buyerFor(ctx, session, body.buyer || {}));
        if (problem) return apiError(res, 400, problem);
      }
      const { charge, invoice } = completeSession(ctx, session, body.paymentStatus || "paid", body.buyer || {});
      const results =
        body.deliver === false
          ? []
          : await sendPaidWebhooks(ctx, session, charge, invoice, { copies: Number(body.copies || 1), parallel: Boolean(body.parallel) });
      return json(res, 200, { session: publicSession(session), charge, invoice: invoice ? publicInvoice(invoice) : null, results });
    }

    if (req.method === "POST" && segments[0] === "__sessions" && segments[2] === "expire") {
      const session = state.sessions.get(segments[1]);
      if (!session) return json(res, 404, { error: "No such session" });
      const body = JSON.parse((await readBody(req)) || "{}");
      if (session.status === "open") {
        session.status = "expired";
        session.url = null;
      }
      const results = body.deliver === false ? [] : await deliver(ctx, "checkout.session.expired", publicSession(session));
      return json(res, 200, { session: publicSession(session), results });
    }

    // ------------------------------------------------- hosted checkout page
    if (segments[0] === "pay" && segments[1]) {
      const session = state.sessions.get(segments[1]);
      if (!session) return html(res, 404, "<!doctype html><title>Not found</title><p>No such checkout session.</p>");
      if (req.method === "GET") return html(res, 200, checkoutPage(ctx, session));
      if (req.method === "POST") {
        const form = new URLSearchParams(await readBody(req));
        const action = form.get("action") || "pay";
        if (action === "cancel") return redirect(res, session.cancel_url || ctx.appUrl);
        if (session.status !== "open") return html(res, 409, checkoutPage(ctx, session));
        const buyerInput = {
          country: form.get("country") || "",
          name: form.get("name") || "",
          postalCode: form.get("postal_code") || "",
          businessName: form.get("business_name") || "",
          taxId: form.get("tax_id") || "",
        };
        const problem = buyerProblem(session, buyerFor(ctx, session, buyerInput));
        if (problem) return html(res, 400, checkoutPage(ctx, session, "The VAT number is not valid. Check it and try again."));
        const { charge, invoice } = completeSession(ctx, session, "paid", buyerInput);
        const back = (session.success_url || ctx.appUrl).replace("{CHECKOUT_SESSION_ID}", session.id);
        if (action === "pay") {
          await sendPaidWebhooks(ctx, session, charge, invoice);
        } else if (action === "pay_late") {
          later(ctx, ctx.lateMs, () => sendPaidWebhooks(ctx, session, charge, invoice));
        }
        return redirect(res, back);
      }
    }

    // ----------------------------------------------- documents Stripe hosts
    if (req.method === "GET" && segments[0] === "receipts") {
      return html(res, 200, `<!doctype html><title>Receipt</title><h1>Receipt</h1><p>Test receipt for session ${escapeHtml(segments[1] || "")}.</p>`);
    }

    if (req.method === "GET" && segments[0] === "i" && segments[1]) {
      const invoice = state.invoices.get(segments[1]);
      if (!invoice) return html(res, 404, "<!doctype html><title>Not found</title><p>No such invoice.</p>");
      return html(res, 200, invoicePage(invoice));
    }

    if (req.method === "GET" && (segments[0] === "invoices" || segments[0] === "credit_notes") && segments[1] && segments[2] === "pdf") {
      const bytes = state.pdfs.get(`${segments[0]}:${segments[1]}`);
      if (!bytes) return json(res, 404, { error: "No such document" });
      res.writeHead(200, { "content-type": "application/pdf", "content-length": bytes.length });
      return res.end(bytes);
    }

    // ------------------------------------------------------------ Stripe API
    if (segments[0] === "v1") {
      const auth = req.headers.authorization || "";
      const rawBody = req.method === "POST" ? await readBody(req) : "";
      const params = req.method === "POST" ? (rawBody ? parseStripeForm(rawBody) : {}) : parseStripeForm(url.search.slice(1));
      state.requests.push({
        at: Date.now(),
        method: req.method,
        path: url.pathname,
        params,
        apiVersion: req.headers["stripe-version"] || null,
        idempotencyKey: req.headers["idempotency-key"] || null,
      });
      if (!/^Bearer sk_test_\S+$/.test(auth)) {
        return apiError(res, 401, { message: "Invalid API Key provided. The fake Stripe server only accepts sk_test_ keys." });
      }

      const idempotencyKey = req.method === "POST" ? req.headers["idempotency-key"] : null;
      if (idempotencyKey && state.idempotent.has(idempotencyKey)) {
        const saved = state.idempotent.get(idempotencyKey);
        return json(res, saved.status, saved.body);
      }
      const answer = (status, body) => {
        if (idempotencyKey && status < 500) state.idempotent.set(idempotencyKey, { status, body });
        return json(res, status, body);
      };
      const fail = (route) => {
        const failure = takeFailure(state, route);
        if (failure) apiError(res, failure.status, failure);
        return Boolean(failure);
      };

      // ------------------------------------------------------ customers
      if (req.method === "POST" && url.pathname === "/v1/customers") {
        if (fail("customers.create")) return;
        const customer = createCustomer(ctx, params);
        ctx.log(`customer ${customer.id} for ${customer.email || "nobody"}`);
        return answer(200, customer);
      }
      if (req.method === "GET" && segments[1] === "customers" && segments[2] && !segments[3]) {
        const customer = state.customers.get(segments[2]);
        if (!customer) return apiError(res, 404, { code: "resource_missing", param: "id", message: `No such customer: '${segments[2]}'` });
        return json(res, 200, customer);
      }
      if (req.method === "POST" && segments[1] === "customers" && segments[2] && !segments[3]) {
        if (fail("customers.update")) return;
        const customer = state.customers.get(segments[2]);
        if (!customer) return apiError(res, 404, { code: "resource_missing", param: "id", message: `No such customer: '${segments[2]}'` });
        // Like Stripe: an empty string unsets a field, a field that is not sent stays as it is.
        for (const field of ["email", "name", "phone"]) {
          if (params[field] !== undefined) customer[field] = params[field] === "" ? null : String(params[field]);
        }
        if (params.address !== undefined) customer.address = params.address === "" ? null : { ...(customer.address || {}), ...params.address };
        if (Array.isArray(params.preferred_locales)) customer.preferred_locales = params.preferred_locales;
        if (params.metadata && typeof params.metadata === "object") customer.metadata = { ...customer.metadata, ...params.metadata };
        ctx.log(`customer ${customer.id} updated: ${Object.keys(params).join(", ") || "nothing"}`);
        return answer(200, customer);
      }

      // ------------------------------------------------ checkout sessions
      if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
        if (fail("sessions.create")) return;
        const named = params.customer ? state.customers.get(params.customer)?.email : params.customer_email;
        if (String(named || "").toLowerCase().startsWith("stripe-down")) {
          return apiError(res, 500, { type: "api_error", message: "Simulated Stripe outage" });
        }
        if (!Array.isArray(params.line_items) || !params.success_url) {
          return apiError(res, 400, { code: "parameter_missing", message: "line_items and success_url are required" });
        }
        const problem = sessionProblem(ctx, params);
        if (problem) return apiError(res, problem.status, problem);
        const session = createSession(ctx, params);
        ctx.log(`session ${session.id} for ${customerEmail(ctx, session) || "nobody"}: ${session.amount_total} ${session.currency}`);
        return answer(200, publicSession(session));
      }

      if (segments[1] === "checkout" && segments[2] === "sessions" && segments[3]) {
        const session = state.sessions.get(segments[3]);
        if (req.method === "GET" && !segments[4]) {
          if (fail("sessions.retrieve")) return;
          if (!session) return apiError(res, 404, { code: "resource_missing", message: `No such checkout.session: '${segments[3]}'` });
          return json(res, 200, publicSession(session));
        }
        if (req.method === "POST" && segments[4] === "expire") {
          if (fail("sessions.expire")) return;
          if (!session) return apiError(res, 404, { code: "resource_missing", message: `No such checkout.session: '${segments[3]}'` });
          if (session.status !== "open") {
            return apiError(res, 400, { message: `Only Checkout Sessions with a status in ["open"] can be expired. This Checkout Session has a status of ${session.status}.` });
          }
          session.status = "expired";
          session.url = null;
          return answer(200, publicSession(session));
        }
      }

      // ---------------------------------------------------------- refunds
      if (req.method === "POST" && url.pathname === "/v1/refunds") {
        if (fail("refunds.create")) return;
        const charge = state.charges.get(String(params.payment_intent || ""));
        if (!charge) return apiError(res, 404, { code: "resource_missing", message: `No such payment_intent: '${params.payment_intent}'` });
        const amount = params.amount === undefined ? charge.amount - charge.amount_refunded : Number(params.amount);
        const made = refundCharge(ctx, charge, amount, { reason: params.reason || null, metadata: params.metadata || {} });
        if (made.error) return apiError(res, made.error.status, made.error);
        return answer(200, made.refund);
      }
      if (req.method === "POST" && segments[1] === "refunds" && segments[2] && !segments[3]) {
        if (fail("refunds.update")) return;
        const refund = state.refunds.find((entry) => entry.id === segments[2]);
        if (!refund) return apiError(res, 404, { code: "resource_missing", message: `No such refund: '${segments[2]}'` });
        if (params.metadata && typeof params.metadata === "object") refund.metadata = { ...refund.metadata, ...params.metadata };
        return answer(200, refund);
      }

      // --------------------------------------------------------- invoices
      if (req.method === "GET" && segments[1] === "invoices" && segments[2] && !segments[3]) {
        if (fail("invoices.retrieve")) return;
        const invoice = state.invoices.get(segments[2]);
        if (!invoice) return apiError(res, 404, { code: "resource_missing", param: "id", message: `No such invoice: '${segments[2]}'` });
        return json(res, 200, publicInvoice(invoice));
      }

      // ----------------------------------------------------- credit notes
      if (req.method === "GET" && url.pathname === "/v1/credit_notes/preview") {
        if (fail("credit_notes.preview")) return;
        const figures = creditNoteFigures(ctx, params);
        if (figures.error) return apiError(res, figures.error.status, figures.error);
        return json(res, 200, creditNoteObject(ctx, figures, params, { noteId: id("cn_preview"), number: `${figures.invoice.number}-CN-PREVIEW`, refund: null }));
      }
      if (req.method === "POST" && url.pathname === "/v1/credit_notes") {
        if (fail("credit_notes.create")) return;
        const figures = creditNoteFigures(ctx, params);
        if (figures.error) return apiError(res, figures.error.status, figures.error);
        let refund = null;
        if (figures.refundAmount > 0) {
          // The card refund of the credit note: when Stripe refuses it, there is no credit note either.
          if (fail("refunds.create")) return;
          const charge = state.charges.get(figures.invoice._paymentIntent);
          if (!charge) return apiError(res, 400, { message: "The invoice has no charge to refund." });
          const made = refundCharge(ctx, charge, figures.refundAmount);
          if (made.error) return apiError(res, made.error.status, made.error);
          refund = made.refund;
        }
        const issuedBefore = [...state.creditNotes.values()].filter((note) => note.invoice === figures.invoice.id).length;
        const noteId = id("cn");
        const note = creditNoteObject(ctx, figures, params, {
          noteId,
          number: `${figures.invoice.number}-CN-${String(issuedBefore + 1).padStart(2, "0")}`,
          refund,
        });
        state.creditNotes.set(noteId, note);
        figures.invoice.post_payment_credit_notes_amount += figures.total;
        state.pdfs.set(
          `credit_notes:${noteId}`,
          pdfBytes([`Credit note ${note.number}`, `For invoice ${figures.invoice.number}`, `Subtotal ${money(note.subtotal, figures.invoice.currency)}`, `VAT ${money(figures.tax, figures.invoice.currency)}`, `Total ${money(note.total, figures.invoice.currency)}`]),
        );
        ctx.log(`credit note ${note.number}: ${note.total} on invoice ${figures.invoice.number}`);
        later(ctx, 100, () => deliver(ctx, "credit_note.created", note));
        return answer(200, note);
      }
      if (req.method === "GET" && segments[1] === "credit_notes" && segments[2] && !segments[3]) {
        if (fail("credit_notes.retrieve")) return;
        const note = state.creditNotes.get(segments[2]);
        if (!note) return apiError(res, 404, { code: "resource_missing", param: "id", message: `No such credit note: '${segments[2]}'` });
        return json(res, 200, note);
      }

      return apiError(res, 404, { message: `Unrecognized request URL (${req.method}: ${url.pathname}). The fake Stripe server does not implement it.` });
    }

    return json(res, 404, { error: `No route for ${req.method} ${url.pathname}` });
  } catch (error) {
    return json(res, 500, { error: { type: "api_error", message: error instanceof Error ? error.message : "error" } });
  }
}
