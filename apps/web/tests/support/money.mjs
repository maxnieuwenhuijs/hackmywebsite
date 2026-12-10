// Helpers for the money tests: wallet, top-ups, Stripe, settlement, expiry, refunds.
//
// Three kinds of help:
//   - the fake Stripe server and locally signed webhooks (STRIPE, fakeStripe, postStripeWebhook)
//   - the app's own wallet code loaded into the test process (loadApp), for the
//     database-backed tests in tests/unit/money-*-db.test.mjs
//   - fixtures and the books() invariant check that every money test ends with

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { register } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { prisma } from "./db.mjs";
import { APP_ENV, TEST, WEB_ROOT } from "./env.mjs";
import { signStripePayload, stripeEvent } from "./fake-stripe.mjs";

export { signStripePayload, stripeEvent };

const DAY = 24 * 60 * 60 * 1000;

// ------------------------------------------------------------- stack mode

/** How the stack under test takes payments. Set in tests/support/env.mjs. */
export const STRIPE = {
  secretKey: APP_ENV.STRIPE_SECRET_KEY || "",
  webhookSecret: APP_ENV.STRIPE_WEBHOOK_SECRET || "",
  apiBase: (APP_ENV.STRIPE_API_BASE || "").replace(/\/+$/, ""),
};

/** The wallet goes through Checkout on the fake Stripe server. */
export const STRIPE_CHECKOUT = Boolean(STRIPE.secretKey && STRIPE.webhookSecret && STRIPE.apiBase);
/** The webhook endpoint can verify what a test signs. */
export const STRIPE_WEBHOOK = Boolean(STRIPE.webhookSecret);
/** The wallet uses the local dev provider (no Stripe keys in the stack). */
export const DEV_PAYMENTS = !STRIPE_CHECKOUT && APP_ENV.ALLOW_DEV_PAYMENTS === "1" && !(STRIPE.secretKey && STRIPE.webhookSecret);

export const SKIP_NO_CHECKOUT = STRIPE_CHECKOUT
  ? false
  : "the stack has no fake Stripe: set STRIPE_SECRET_KEY (sk_test_), STRIPE_WEBHOOK_SECRET and STRIPE_API_BASE in tests/support/env.mjs";
export const SKIP_NO_WEBHOOK = STRIPE_WEBHOOK ? false : "the stack has no STRIPE_WEBHOOK_SECRET";

// ------------------------------------------------------------ fake Stripe

/** Call the fake Stripe server's test API. Returns the parsed JSON body. */
export async function fakeStripe(pathname, { method = "GET", body } = {}) {
  if (!STRIPE.apiBase) throw new Error("The stack has no STRIPE_API_BASE");
  const response = await fetch(`${STRIPE.apiBase}${pathname}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`fake Stripe ${method} ${pathname} answered ${response.status}: ${JSON.stringify(data)}`);
  return data;
}

/** The session the fake server created for one of our payments (matched on metadata.paymentId). */
export async function fakeSessionFor(paymentId) {
  const state = await fakeStripe("/__state");
  return state.sessions.find((session) => session.metadata?.paymentId === paymentId) ?? null;
}

/**
 * POST a webhook straight to the app, signed here. Pass `event` (an object) or `raw`
 * (the exact body). Options tamper on purpose: another secret, an old timestamp, a
 * ready-made signature header, or no header at all (signature: null).
 */
export async function postStripeWebhook({ event, raw, secret = STRIPE.webhookSecret, timestamp, signature } = {}) {
  const body = raw ?? JSON.stringify(event);
  const headers = { "content-type": "application/json" };
  const header = signature === undefined ? signStripePayload(body, secret, timestamp) : signature;
  if (header !== null) headers["stripe-signature"] = header;
  const response = await fetch(`${TEST.appUrl}/api/webhooks/stripe`, { method: "POST", headers, body });
  return { status: response.status, body: await response.json().catch(() => null) };
}

/** A PENDING Stripe payment as the app writes it when Checkout starts, without calling anything. */
export async function pendingStripePayment(userId, cents, { sessionId = `cs_test_fixture_${randomUUID().replaceAll("-", "")}` } = {}) {
  return prisma.payment.create({
    data: { userId, provider: "stripe", providerId: sessionId, amountCents: cents, status: "PENDING", raw: { checkoutUrl: "http://127.0.0.1/fixture" } },
  });
}

/** The Checkout Session Stripe would report for that payment once it is paid. Override fields to tamper. */
export function paidSessionFor(payment, overrides = {}) {
  return {
    id: payment.providerId,
    object: "checkout.session",
    mode: "payment",
    status: "complete",
    payment_status: "paid",
    amount_subtotal: payment.amountCents,
    amount_total: payment.amountCents,
    currency: "eur",
    client_reference_id: payment.id,
    customer_email: null,
    payment_intent: `pi_test_fixture_${randomUUID().replaceAll("-", "")}`,
    metadata: { kind: "hmw_topup", paymentId: payment.id, userId: payment.userId, topupCents: String(payment.amountCents) },
    ...overrides,
  };
}

/** A charge as Stripe reports it for a paid top-up. */
export function chargeFor(payment, { paymentIntentId, amountRefunded = 0, chargeId = `ch_test_fixture_${randomUUID().replaceAll("-", "")}` } = {}) {
  return {
    id: chargeId,
    object: "charge",
    amount: payment.amountCents,
    amount_refunded: amountRefunded,
    currency: "eur",
    paid: true,
    refunded: amountRefunded >= payment.amountCents,
    status: "succeeded",
    payment_intent: paymentIntentId ?? payment.paymentIntentId ?? null,
    receipt_url: `http://127.0.0.1/receipts/${chargeId}`,
    metadata: { kind: "hmw_topup", paymentId: payment.id, userId: payment.userId, topupCents: String(payment.amountCents) },
  };
}

/**
 * A refund as Stripe reports it in refund.failed, refund.updated and charge.refund.updated.
 * `metadata` carries our own ids when the refund was sent by the portal; a refund made
 * in Stripe's dashboard has none.
 */
export function refundFor(payment, { amount, status = "failed", failureReason = "expired_or_canceled_card", metadata = {}, refundId = `re_test_fixture_${randomUUID().replaceAll("-", "")}`, paymentIntentId } = {}) {
  const failed = status === "failed" || status === "canceled";
  return {
    id: refundId,
    object: "refund",
    amount,
    currency: "eur",
    charge: "ch_test_fixture",
    payment_intent: paymentIntentId ?? payment.paymentIntentId ?? null,
    reason: "requested_by_customer",
    metadata,
    status,
    ...(failed ? { failure_reason: failureReason } : {}),
  };
}

// ------------------------------------------------------------------ forms

function decodeEntities(value) {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

/**
 * Submit a server-action form with values of your choosing, the way a tampering
 * client would: `values` REPLACE inputs of the same name (hidden ones included) and
 * may add inputs the form does not have. The hidden action fields are kept.
 * `pick` is a string the form's HTML must contain. Returns { status, location }.
 */
export async function postForm(client, pagePath, pick, values = {}) {
  const page = await client.get(pagePath);
  const html = await page.text();
  if (page.status !== 200) throw new Error(`postForm: GET ${pagePath} answered ${page.status}`);
  const forms = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map((match) => match[0]);
  const form = forms.find((candidate) => candidate.includes(pick));
  if (!form) throw new Error(`postForm: no form on ${pagePath} contains ${pick} (found ${forms.length} forms)`);
  const body = new FormData();
  for (const input of form.matchAll(/<input\b[^>]*>/gi)) {
    const tag = input[0];
    const name = tag.match(/\bname="([^"]*)"/i)?.[1];
    const type = (tag.match(/\btype="([^"]*)"/i)?.[1] || "text").toLowerCase();
    if (!name || name in values || type !== "hidden") continue;
    body.append(name, decodeEntities(tag.match(/\bvalue="([^"]*)"/i)?.[1] ?? ""));
  }
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined || value === null) continue;
    body.append(name, String(value));
  }
  const response = await client.fetch(pagePath, {
    method: "POST",
    headers: { origin: client.baseUrl, accept: "text/html,application/xhtml+xml" },
    body,
  });
  const location = response.headers.get("location");
  await response.arrayBuffer().catch(() => undefined);
  return { status: response.status, location };
}

/** GET a page as this client and return { status, html, text } where text has the tags stripped. */
export async function readPage(client, pagePath) {
  const response = await client.get(pagePath);
  const html = await response.text();
  const text = decodeEntities(html.replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<style\b[\s\S]*?<\/style>/gi, " ").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
  return { status: response.status, html, text };
}

// ---------------------------------------------------------------- browser

/** On the fake hosted checkout page: press one of its buttons and wait until the browser is back in the app. */
export async function payFakeCheckout(page, button = "Pay") {
  await page.waitForURL(/\/pay\/cs_test_/);
  await page.getByRole("button", { name: button, exact: true }).click();
  await page.waitForURL((url) => url.href.startsWith(TEST.appUrl));
}

// ------------------------------------------------------- the app's own code

let app = null;

/**
 * Load the app's wallet code into this test process, bound to the test database.
 * Only works under `node --experimental-strip-types` (the unit test runner): the
 * modules are TypeScript, use the "@/" alias and import each other without a file
 * extension, which a small resolve hook sorts out.
 *
 * Two things are replaced, so these tests depend on the wallet and the database only:
 *   - `next/headers` behaves like "no request" (audit rows then carry no IP)
 *   - `@/lib/notifications` writes the Notification row and remembers the call (see
 *     noticesFor): no mail is queued or sent from this process. The real module, with
 *     the mail, is exercised by tests/api/money-mail.test.mjs.
 * Call unloadApp() in a top-level after() hook.
 */
export async function loadApp() {
  if (app) return app;
  const src = pathToFileURL(path.join(WEB_ROOT, "src") + path.sep).href;
  const notifications = `
    import { prisma } from "@/lib/db";
    import { formatEur } from "@/lib/pricing";
    import fs from "node:fs";
    import { createRequire } from "node:module";
    const { IntlMessageFormat } = createRequire(${JSON.stringify(path.join(WEB_ROOT, "package.json"))})("intl-messageformat");
    const calls = (globalThis.__hmwMoneyNotices ??= []);
    // A notice with a message key gets its English title and body from messages/en.json, like the real module.
    const EN = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(WEB_ROOT, "messages", "en.json"))}, "utf8"));
    function english(key, part, params) {
      const message = EN.notifications?.[key]?.[part];
      if (typeof message !== "string") return undefined;
      const values = { ...(params || {}) };
      for (const [name, value] of Object.entries(params || {})) if (name.endsWith("Cents") && typeof value === "number") values[name.slice(0, -5)] ??= formatEur(value);
      return String(new IntlMessageFormat(message, "en-GB", undefined, { ignoreTag: true }).format(values));
    }
    export async function notify(original) {
      const input = { ...original };
      if (input.key) {
        input.title = english(input.key, "title", input.params) ?? input.title;
        input.body = english(input.key, "body", input.params) ?? input.body;
      }
      calls.push({ userId: input.userId, kind: input.kind, title: input.title, body: input.body ?? null, href: input.href ?? null, email: input.email === true });
      return prisma.notification.create({
        data: { userId: input.userId, kind: input.kind, title: input.title, body: input.body ?? null, href: input.href ?? null },
      });
    }
    export async function unreadNotificationCount(userId) {
      return prisma.notification.count({ where: { userId, readAt: null } });
    }`;
  const hook = `
    import fs from "node:fs";
    import { fileURLToPath } from "node:url";
    const SRC = ${JSON.stringify(src)};
    const STUBS = {
      "next/headers": "export async function headers(){throw new Error('no request')};export async function cookies(){throw new Error('no request')}",
      "server-only": "export {}",
      "@/lib/notifications": ${JSON.stringify(notifications)},
    };
    const ENDINGS = [".ts", ".tsx", "/index.ts"];
    function existing(base, parent) {
      for (const ending of ENDINGS) {
        const url = new URL(base + ending, parent);
        if (fs.existsSync(fileURLToPath(url))) return url.href;
      }
      return null;
    }
    export async function resolve(specifier, context, nextResolve) {
      if (STUBS[specifier]) return { url: "data:text/javascript," + encodeURIComponent(STUBS[specifier]), shortCircuit: true };
      if (specifier.startsWith("@/")) {
        const found = existing(specifier.slice(2), SRC);
        if (found) return nextResolve(found, context);
      }
      const relative = specifier.startsWith("./") || specifier.startsWith("../");
      if (relative && context.parentURL && context.parentURL.startsWith(SRC) && !/\\.[a-z0-9]+$/i.test(specifier)) {
        const found = existing(specifier, context.parentURL);
        if (found) return nextResolve(found, context);
      }
      return nextResolve(specifier, context);
    }`;
  register(`data:text/javascript,${encodeURIComponent(hook)}`);
  process.env.DATABASE_URL = TEST.databaseUrl;
  process.env.DATABASE_POOL_SIZE = process.env.DATABASE_POOL_SIZE || "12";
  const load = (file) => import(pathToFileURL(path.join(WEB_ROOT, "src", "lib", file)).href);
  const db = await load("db.ts");
  app = { wallet: await load("wallet.ts"), pricing: await load("pricing.ts"), db };
  return app;
}

export async function unloadApp() {
  if (app) await app.db.prisma.$disconnect();
  app = null;
}

/**
 * For the in-process wallet tests: call `between(args)` right before the app's code
 * updates run rows inside one of its transactions (tx.run.updateMany), that is after it
 * has read the row in the same transaction. A test uses it to change that row from
 * another connection at exactly that moment, or to fail an attempt the way the
 * database would. `appPrisma` is loadApp().db.prisma. Returns a function that takes
 * the hook out again.
 */
export function beforeRunUpdate(appPrisma, between) {
  const original = appPrisma.$transaction;
  const bound = (owner, value) => (typeof value === "function" ? value.bind(owner) : value);
  const wrap = (tx) =>
    new Proxy(tx, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (property !== "run") return bound(target, value);
        return new Proxy(value, {
          get(model, method) {
            const member = Reflect.get(model, method, model);
            if (method !== "updateMany") return bound(model, member);
            return async (args) => {
              await between(args);
              return member.call(model, args);
            };
          },
        });
      },
    });
  appPrisma.$transaction = function (work, options) {
    if (typeof work !== "function") return original.call(appPrisma, work, options);
    return original.call(appPrisma, (tx) => work(wrap(tx)), options);
  };
  return () => {
    appPrisma.$transaction = original;
  };
}

/**
 * What the wallet code loaded by loadApp() asked notify() to tell one customer, oldest
 * first: { kind, title, body, href, email }. `email` is true when the notice also goes
 * out by mail. Optionally only the notices of one kind.
 */
export function noticesFor(userId, kind) {
  return (globalThis.__hmwMoneyNotices ?? []).filter((notice) => notice.userId === userId && (kind === undefined || notice.kind === kind));
}

// ---------------------------------------------------------------- fixtures

/** Options for createRunWithHold in tests: the run is parked at once, so no worker test can ever claim it. */
export const PARKED = {
  inTx: (tx, run) => tx.run.update({ where: { id: run.id }, data: { status: "PENDING_VERIFICATION" } }),
};

/** A credit lot with its payment and TOPUP row, like creditTopup() writes them, with a chosen age. */
export async function addLot(userId, cents, { expiresInDays = 42, provider = "test" } = {}) {
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId } });
  const payment = await prisma.payment.create({
    data: { userId, provider, providerId: `${provider}-${randomUUID()}`, amountCents: cents, status: "PAID", raw: { mode: "test" } },
  });
  const expiresAt = new Date(Date.now() + expiresInDays * DAY);
  const lot = await prisma.creditLot.create({
    data: { userId, cents, remainingCents: cents, source: provider, paymentId: payment.id, expiresAt, createdAt: new Date(expiresAt.getTime() - 42 * DAY) },
  });
  await prisma.ledgerEntry.create({
    data: {
      userId,
      kind: "TOPUP",
      amountCents: cents,
      balanceAfterCents: wallet.balanceCents - wallet.heldCents + cents,
      meta: { paymentId: payment.id, provider },
    },
  });
  await prisma.wallet.update({ where: { userId }, data: { balanceCents: { increment: cents } } });
  return { payment, lot };
}

/**
 * Money held for a run, written straight to the database: the wallet's held amount,
 * the HOLD ledger row and a run for that row to point at. For tests about the wallet
 * while credit is held (what is refundable, what may expire, what the page shows).
 *
 * The run is deliberately NOT in an open status: the runs job resumes, requeues and
 * finishes every open run it finds, also parked ones, and would release this hold
 * in the middle of a test. A test that needs a run it can settle uses the app's own
 * createRunWithHold() with PARKED (tests/unit/money-wallet-db.test.mjs).
 */
export async function heldRun({ userId, domain, budgetCents = 5000, tier = "RECON" }) {
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId } });
  const run = await prisma.run.create({
    data: {
      userId,
      domainId: domain.id,
      url: `https://${domain.hostname}/`,
      host: domain.hostname,
      tier,
      mode: tier === "RECON" ? "RECON" : "PENTEST",
      engine: "SWARM",
      status: "CANCELLED",
      error: "Money test fixture: this run only exists to hold credit",
      customerBudgetCents: budgetCents,
      internalCapCents: Math.floor(budgetCents / 12.5),
      briefingPlan: { thresholds: [50], version: 1 },
    },
  });
  await prisma.ledgerEntry.create({
    data: {
      userId,
      runId: run.id,
      kind: "HOLD",
      amountCents: -budgetCents,
      balanceAfterCents: wallet.balanceCents - wallet.heldCents - budgetCents,
      meta: { tier, budgetCents },
    },
  });
  await prisma.wallet.update({ where: { userId }, data: { heldCents: { increment: budgetCents } } });
  return run;
}

/** The clean fee per package, for the fixture below. Mirrors CLEAN_FEE_CENTS in src/lib/pricing.ts. */
const CLEAN_FEE = { RECON: 5_000, PENTEST: 10_000, DEEP: 20_000 };

/**
 * The state settleRun() leaves behind for a clean COMPLETE run of package `tier` (Deep by
 * default) whose credit is above the review threshold: the full charge taken, a Refund row
 * for the credit (the budget minus the clean fee of that tier) waiting for an admin, and the
 * audit row that remembers which top-up paid the charge (an approved credit goes back to
 * that top-up, see cleanCreditParts in src/lib/wallet.ts).
 * Written straight to the database for tests that cannot call settleRun() themselves
 * (the real path is covered in tests/unit/money-wallet-db.test.mjs).
 * Pass `payment` to charge a paid top-up the customer already has, whose credit lot holds
 * exactly `budgetCents`; without it a new top-up of `budgetCents` is added first.
 * Returns { run, refund, creditCents, payment }.
 */
export async function cleanCreditAwaitingReview({ userId, domain, budgetCents = 100_000, tier = "DEEP", payment = null }) {
  const topup = payment ?? (await addLot(userId, budgetCents)).payment;
  const held = await heldRun({ userId, domain, budgetCents, tier });
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId } });
  const available = wallet.balanceCents - wallet.heldCents;
  const at = Date.now();
  await prisma.ledgerEntry.createMany({
    data: [
      { userId, runId: held.id, kind: "RELEASE", amountCents: budgetCents, balanceAfterCents: available + budgetCents, meta: { source: "worker", status: "COMPLETE" }, createdAt: new Date(at) },
      { userId, runId: held.id, kind: "CHARGE", amountCents: -budgetCents, balanceAfterCents: available, meta: { source: "worker", status: "COMPLETE" }, createdAt: new Date(at + 1) },
    ],
  });
  await prisma.wallet.update({ where: { userId }, data: { heldCents: { decrement: budgetCents }, balanceCents: { decrement: budgetCents } } });
  const lot = await prisma.creditLot.findFirstOrThrow({ where: { userId, paymentId: topup.id, remainingCents: budgetCents }, orderBy: { createdAt: "desc" } });
  await prisma.creditLot.update({ where: { id: lot.id }, data: { remainingCents: 0 } });
  const run = await prisma.run.update({
    where: { id: held.id },
    data: { status: "COMPLETE", chargedCents: budgetCents, internalCostCents: Math.floor(budgetCents / 12.5), cleanCert: true, finishedAt: new Date(), findings: [], coverage: { complete: true } },
  });
  const fee = CLEAN_FEE[tier] ?? CLEAN_FEE.RECON;
  const creditCents = Math.max(0, budgetCents - fee);
  const refund = await prisma.refund.create({
    data: { userId, runId: run.id, amountCents: creditCents, reason: "clean_result", status: "pending_review" },
  });
  await prisma.auditLog.create({
    data: {
      actor: "system",
      action: "clean_credit.review_needed",
      target: `refund:${refund.id}`,
      userId,
      meta: { runId: run.id, creditCents, chargeCents: budgetCents, paidFrom: [{ paymentId: topup.id, cents: budgetCents }] },
    },
  });
  return { run, refund, creditCents, payment: topup };
}

// ------------------------------------------------------------------- books

/** Everything money-related of one customer, oldest ledger row first. */
export async function books(userId) {
  const [wallet, ledger, lots, payments, refunds] = await Promise.all([
    prisma.wallet.findUnique({ where: { userId } }),
    prisma.ledgerEntry.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    prisma.creditLot.findMany({ where: { userId }, orderBy: [{ expiresAt: "asc" }, { createdAt: "asc" }] }),
    prisma.payment.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    prisma.refund.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
  ]);
  return {
    wallet,
    ledger,
    lots,
    payments,
    refunds,
    balanceCents: wallet?.balanceCents ?? 0,
    heldCents: wallet?.heldCents ?? 0,
    availableCents: (wallet?.balanceCents ?? 0) - (wallet?.heldCents ?? 0),
    kinds: ledger.map((row) => row.kind),
    amounts: ledger.map((row) => row.amountCents),
  };
}

/**
 * The invariants every wallet must satisfy at rest:
 *   - nothing negative, never more held than there is
 *   - the ledger rows add up to the available amount, and each row's
 *     balanceAfterCents is the running total
 *   - the credit lots add up to the balance
 * Returns the books for further assertions.
 */
export async function assertBooks(userId, label = "books") {
  const state = await books(userId);
  assert.ok(state.wallet, `${label}: the customer has a wallet`);
  assert.ok(state.balanceCents >= 0, `${label}: balance is not negative (${state.balanceCents})`);
  assert.ok(state.heldCents >= 0, `${label}: held is not negative (${state.heldCents})`);
  assert.ok(state.heldCents <= state.balanceCents, `${label}: held (${state.heldCents}) is covered by the balance (${state.balanceCents})`);
  let running = 0;
  for (const row of state.ledger) {
    running += row.amountCents;
    assert.equal(row.balanceAfterCents, running, `${label}: ${row.kind} ${row.amountCents} leaves ${row.balanceAfterCents}, the rows so far add up to ${running}`);
  }
  assert.equal(running, state.availableCents, `${label}: the ledger adds up to the available amount`);
  for (const lot of state.lots) {
    assert.ok(lot.remainingCents >= 0 && lot.remainingCents <= lot.cents, `${label}: lot ${lot.id} holds 0 to ${lot.cents} (${lot.remainingCents})`);
  }
  const inLots = state.lots.reduce((sum, lot) => sum + lot.remainingCents, 0);
  assert.equal(inLots, state.balanceCents, `${label}: the credit lots add up to the balance`);
  return state;
}
