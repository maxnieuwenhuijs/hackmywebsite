// A local stand-in for the parts of Stripe the portal uses. The app is pointed at
// it with STRIPE_API_BASE, which the app honours only for an sk_test_ key on a local
// deployment. Nothing here ever talks to Stripe.
//
// Stripe surface that is implemented (what the stripe SDK calls):
//   POST /v1/checkout/sessions              -> a Checkout Session whose `url` is a page on this server
//   GET  /v1/checkout/sessions/:id
//   POST /v1/checkout/sessions/:id/expire
//   POST /v1/refunds                        -> refunds a paid session's charge, then sends charge.refunded
//
// The "hosted checkout" a browser lands on:
//   GET  /pay/:id                           -> a page with the buttons below
//   POST /pay/:id   action=pay              -> paid, webhooks delivered, then back to success_url
//                   action=pay_late         -> paid, back to success_url first, webhooks after LATE_MS
//                   action=pay_no_webhook   -> paid, back to success_url, no webhook at all
//                   action=cancel           -> back to cancel_url, session stays open
//
// Test-only surface:
//   GET    /__health                        -> { ok, sessions }
//   GET    /__state                         -> { sessions, charges, refunds, requests, deliveries }
//   DELETE /__state                         -> forget everything
//   POST   /__sessions/:id/complete         -> { paymentStatus?: "paid" | "unpaid", deliver?: true, copies?: 1, parallel?: false }
//   POST   /__sessions/:id/expire           -> { deliver?: true }
//   POST   /__events                        -> { type, object, copies?, parallel?, secret?, timestamp? }: sign and deliver any event
//   POST   /__fail                          -> { route, status?, type?, code?, message?, times? }: fail the next call(s) to
//                                              "sessions.create" | "sessions.retrieve" | "sessions.expire" | "refunds.create"
//
// Failure simulation without extra wiring: a session for an email that starts with
// "stripe-down" gets a 500 from POST /v1/checkout/sessions.

import http from "node:http";
import { createHmac, randomBytes } from "node:crypto";

export const FAKE_STRIPE_API_VERSION = "2026-10-28.endive";
const LATE_MS = 3000;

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

export function startFakeStripe({ port, appUrl, webhookSecret, quiet = false, lateMs = LATE_MS } = {}) {
  if (!port || !appUrl || !webhookSecret) throw new Error("startFakeStripe needs { port, appUrl, webhookSecret }");
  const publicUrl = `http://127.0.0.1:${port}`;
  const webhookUrl = `${appUrl.replace(/\/+$/, "")}/api/webhooks/stripe`;
  const state = { sessions: new Map(), charges: new Map(), refunds: [], requests: [], deliveries: [], idempotent: new Map(), failures: [] };

  const log = (line) => {
    if (!quiet) console.log(`[fake-stripe] ${line}`);
  };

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

  function apiError(res, status, { type = "invalid_request_error", code, message }) {
    return json(res, status, { error: { type, ...(code ? { code } : {}), message } });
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

  function takeFailure(route) {
    const index = state.failures.findIndex((failure) => failure.route === route);
    if (index < 0) return null;
    const failure = state.failures[index];
    failure.times -= 1;
    if (failure.times <= 0) state.failures.splice(index, 1);
    return failure;
  }

  async function deliver(type, object, { copies = 1, parallel = false, secret = webhookSecret, timestamp, eventId } = {}) {
    const event = stripeEvent(type, object, { eventId });
    const payload = JSON.stringify(event);
    const send = async () => {
      try {
        const response = await fetch(webhookUrl, {
          method: "POST",
          headers: { "content-type": "application/json", "stripe-signature": signStripePayload(payload, secret, timestamp) },
          body: payload,
        });
        const result = { type, eventId: event.id, status: response.status, body: await response.json().catch(() => null) };
        state.deliveries.push({ ...result, at: Date.now() });
        log(`${type} -> ${response.status}`);
        return result;
      } catch (error) {
        const result = { type, eventId: event.id, status: 0, body: null, error: error instanceof Error ? error.message : String(error) };
        state.deliveries.push({ ...result, at: Date.now() });
        log(`${type} -> delivery failed: ${result.error}`);
        return result;
      }
    };
    const results = [];
    if (parallel) results.push(...(await Promise.all(Array.from({ length: copies }, send))));
    else for (let copy = 0; copy < copies; copy++) results.push(await send());
    return results;
  }

  function publicSession(session) {
    const { params: _params, ...rest } = session;
    return rest;
  }

  function createSession(params) {
    const items = Array.isArray(params.line_items) ? params.line_items : [];
    const total = items.reduce(
      (sum, item) => sum + Number(item?.price_data?.unit_amount || 0) * Number(item?.quantity || 1),
      0,
    );
    const sessionId = id("cs");
    const session = {
      id: sessionId,
      object: "checkout.session",
      mode: params.mode || "payment",
      status: "open",
      payment_status: "unpaid",
      amount_subtotal: total,
      amount_total: total,
      currency: items[0]?.price_data?.currency || "usd",
      client_reference_id: params.client_reference_id ?? null,
      customer_email: params.customer_email ?? null,
      metadata: params.metadata || {},
      payment_intent: null,
      success_url: params.success_url || null,
      cancel_url: params.cancel_url || null,
      url: `${publicUrl}/pay/${sessionId}`,
      created: unix(),
      expires_at: unix() + 24 * 60 * 60,
      livemode: false,
      params,
    };
    state.sessions.set(sessionId, session);
    return session;
  }

  /** Mark a session paid (or completed but unpaid, like a delayed payment method) and create its charge. */
  function completeSession(session, paymentStatus = "paid") {
    if (session.status !== "open") return null;
    session.status = "complete";
    session.payment_status = paymentStatus;
    session.payment_intent = id("pi");
    session.url = null;
    if (paymentStatus !== "paid") return null;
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
      receipt_url: `${publicUrl}/receipts/${session.id}`,
      created: unix(),
      livemode: false,
    };
    state.charges.set(session.payment_intent, charge);
    return charge;
  }

  async function sendPaidWebhooks(session, charge, options = {}) {
    const results = [];
    if (charge) results.push(...(await deliver("charge.succeeded", charge)));
    results.push(...(await deliver("checkout.session.completed", publicSession(session), options)));
    return results;
  }

  function checkoutPage(session) {
    const amount = `$${(session.amount_total / 100).toFixed(2)}`;
    const name = session.params?.line_items?.[0]?.price_data?.product_data?.name || "Payment";
    const button = (action, label) =>
      `<button type="submit" name="action" value="${action}" style="display:block;margin:8px 0;padding:10px 16px">${label}</button>`;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fake Stripe Checkout</title></head>
<body style="font-family:Arial,sans-serif;max-width:520px;margin:48px auto;color:#0f172a">
<p style="font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#64748b">Fake Stripe Checkout (test stack)</p>
<h1 data-testid="amount">${amount}</h1>
<p data-testid="product">${name}</p>
<p data-testid="email">${session.customer_email || ""}</p>
<p>Session ${session.id}, status ${session.status}.</p>
${
  session.status === "open"
    ? `<form method="post" action="/pay/${session.id}">
${button("pay", "Pay")}
${button("pay_late", "Pay, webhook late")}
${button("pay_no_webhook", "Pay, no webhook")}
${button("cancel", "Cancel")}
</form>`
    : "<p>This session is no longer open.</p>"
}
</body></html>`;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const segments = url.pathname.split("/").filter(Boolean);
    try {
      // ------------------------------------------------------------ test API
      if (req.method === "GET" && url.pathname === "/__health") return json(res, 200, { ok: true, sessions: state.sessions.size });

      if (req.method === "GET" && url.pathname === "/__state") {
        return json(res, 200, {
          sessions: [...state.sessions.values()],
          charges: [...state.charges.values()],
          refunds: state.refunds,
          requests: state.requests,
          deliveries: state.deliveries,
        });
      }

      if (req.method === "DELETE" && url.pathname === "/__state") {
        state.sessions.clear();
        state.charges.clear();
        state.idempotent.clear();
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
        const results = await deliver(body.type, body.object, {
          copies: Number(body.copies || 1),
          parallel: Boolean(body.parallel),
          secret: body.secret || webhookSecret,
          timestamp: body.timestamp,
          eventId: body.eventId,
        });
        return json(res, 200, { results });
      }

      if (req.method === "POST" && segments[0] === "__sessions" && segments[2] === "complete") {
        const session = state.sessions.get(segments[1]);
        if (!session) return json(res, 404, { error: "No such session" });
        const body = JSON.parse((await readBody(req)) || "{}");
        const charge = completeSession(session, body.paymentStatus || "paid");
        const results =
          body.deliver === false
            ? []
            : await sendPaidWebhooks(session, charge, { copies: Number(body.copies || 1), parallel: Boolean(body.parallel) });
        return json(res, 200, { session: publicSession(session), charge, results });
      }

      if (req.method === "POST" && segments[0] === "__sessions" && segments[2] === "expire") {
        const session = state.sessions.get(segments[1]);
        if (!session) return json(res, 404, { error: "No such session" });
        const body = JSON.parse((await readBody(req)) || "{}");
        if (session.status === "open") {
          session.status = "expired";
          session.url = null;
        }
        const results = body.deliver === false ? [] : await deliver("checkout.session.expired", publicSession(session));
        return json(res, 200, { session: publicSession(session), results });
      }

      // ------------------------------------------------- hosted checkout page
      if (segments[0] === "pay" && segments[1]) {
        const session = state.sessions.get(segments[1]);
        if (!session) return html(res, 404, "<!doctype html><title>Not found</title><p>No such checkout session.</p>");
        if (req.method === "GET") return html(res, 200, checkoutPage(session));
        if (req.method === "POST") {
          const action = new URLSearchParams(await readBody(req)).get("action") || "pay";
          if (action === "cancel") return redirect(res, session.cancel_url || appUrl);
          if (session.status !== "open") return html(res, 409, checkoutPage(session));
          const charge = completeSession(session, "paid");
          const back = (session.success_url || appUrl).replace("{CHECKOUT_SESSION_ID}", session.id);
          if (action === "pay") {
            await sendPaidWebhooks(session, charge);
          } else if (action === "pay_late") {
            setTimeout(() => void sendPaidWebhooks(session, charge), lateMs).unref?.();
          }
          return redirect(res, back);
        }
      }

      if (req.method === "GET" && segments[0] === "receipts") {
        return html(res, 200, `<!doctype html><title>Receipt</title><h1>Receipt</h1><p>Test receipt for session ${segments[1] || ""}.</p>`);
      }

      // ------------------------------------------------------------ Stripe API
      if (segments[0] === "v1") {
        const auth = req.headers.authorization || "";
        const rawBody = req.method === "POST" ? await readBody(req) : "";
        const params = rawBody ? parseStripeForm(rawBody) : {};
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

        if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
          const failure = takeFailure("sessions.create");
          if (failure) return apiError(res, failure.status, failure);
          if (String(params.customer_email || "").toLowerCase().startsWith("stripe-down")) {
            return apiError(res, 500, { type: "api_error", message: "Simulated Stripe outage" });
          }
          if (!Array.isArray(params.line_items) || !params.success_url) {
            return apiError(res, 400, { code: "parameter_missing", message: "line_items and success_url are required" });
          }
          const session = createSession(params);
          log(`session ${session.id} for ${session.customer_email || "nobody"}: ${session.amount_total} ${session.currency}`);
          return answer(200, publicSession(session));
        }

        if (segments[1] === "checkout" && segments[2] === "sessions" && segments[3]) {
          const session = state.sessions.get(segments[3]);
          if (req.method === "GET" && !segments[4]) {
            const failure = takeFailure("sessions.retrieve");
            if (failure) return apiError(res, failure.status, failure);
            if (!session) return apiError(res, 404, { code: "resource_missing", message: `No such checkout.session: '${segments[3]}'` });
            return json(res, 200, publicSession(session));
          }
          if (req.method === "POST" && segments[4] === "expire") {
            const failure = takeFailure("sessions.expire");
            if (failure) return apiError(res, failure.status, failure);
            if (!session) return apiError(res, 404, { code: "resource_missing", message: `No such checkout.session: '${segments[3]}'` });
            if (session.status !== "open") {
              return apiError(res, 400, { message: `Only Checkout Sessions with a status in ["open"] can be expired. This Checkout Session has a status of ${session.status}.` });
            }
            session.status = "expired";
            session.url = null;
            return answer(200, publicSession(session));
          }
        }

        if (req.method === "POST" && url.pathname === "/v1/refunds") {
          const failure = takeFailure("refunds.create");
          if (failure) return apiError(res, failure.status, failure);
          const charge = state.charges.get(String(params.payment_intent || ""));
          if (!charge) return apiError(res, 404, { code: "resource_missing", message: `No such payment_intent: '${params.payment_intent}'` });
          const amount = params.amount === undefined ? charge.amount - charge.amount_refunded : Number(params.amount);
          if (!Number.isInteger(amount) || amount <= 0) return apiError(res, 400, { code: "parameter_invalid_integer", message: "Invalid positive integer" });
          if (amount > charge.amount - charge.amount_refunded) {
            return apiError(res, 400, {
              code: "charge_already_refunded",
              message: `Refund amount ($${(amount / 100).toFixed(2)}) is greater than unrefunded amount on charge ($${((charge.amount - charge.amount_refunded) / 100).toFixed(2)})`,
            });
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
            reason: params.reason || null,
            metadata: params.metadata || {},
            status: "succeeded",
            created: unix(),
          };
          state.refunds.push(refund);
          log(`refund ${refund.id}: ${amount} of charge ${charge.id}`);
          // Stripe reports the refund back through the webhook as well.
          setTimeout(() => void deliver("charge.refunded", { ...charge }), 150).unref?.();
          return answer(200, refund);
        }

        return apiError(res, 404, { message: `Unrecognized request URL (${req.method}: ${url.pathname}). The fake Stripe server does not implement it.` });
      }

      return json(res, 404, { error: `No route for ${req.method} ${url.pathname}` });
    } catch (error) {
      return json(res, 500, { error: { type: "api_error", message: error instanceof Error ? error.message : "error" } });
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      log(`listening on ${publicUrl}, webhooks go to ${webhookUrl}`);
      resolve({
        server,
        url: publicUrl,
        state,
        deliver,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}
