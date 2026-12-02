// A local stand-in for the Resend HTTP API. The app is pointed at it with
// RESEND_BASE_URL, so every mail the app "sends" lands here instead of going out.
//
// Resend surface that is implemented:
//   POST /emails            -> 200 { id }            (what resend.emails.send() calls)
//
// Test-only surface:
//   GET    /__inbox?to=a@b&subject=part&since=<epoch ms>   -> { messages: [...] }
//   DELETE /__inbox                                        -> { cleared: n }
//   GET    /__health                                       -> { ok: true }
//
// Failure simulation, driven by the recipient so tests need no extra wiring:
//   fail-422@...     -> 422 validation_error on every attempt
//   fail-500@...     -> 500 application_error on every attempt
//   flaky-2@...      -> the first 2 attempts get a 500, the third is accepted

import http from "node:http";
import { randomUUID } from "node:crypto";

export function startFakeResend({ port, quiet = false } = {}) {
  const messages = [];
  const attemptsByRecipient = new Map();

  function json(res, status, body) {
    const payload = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
    res.end(payload);
  }

  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 5 * 1024 * 1024) throw new Error("body too large");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    try {
      if (req.method === "GET" && url.pathname === "/__health") return json(res, 200, { ok: true, messages: messages.length });

      if (req.method === "GET" && url.pathname === "/__inbox") {
        const to = (url.searchParams.get("to") || "").toLowerCase();
        const subject = (url.searchParams.get("subject") || "").toLowerCase();
        const since = Number(url.searchParams.get("since") || 0);
        const found = messages.filter(
          (message) =>
            (!to || message.to.includes(to)) &&
            (!subject || message.subject.toLowerCase().includes(subject)) &&
            (!since || message.at >= since),
        );
        return json(res, 200, { messages: found });
      }

      if (req.method === "DELETE" && url.pathname === "/__inbox") {
        const cleared = messages.length;
        messages.length = 0;
        attemptsByRecipient.clear();
        return json(res, 200, { cleared });
      }

      if (req.method === "POST" && url.pathname === "/emails") {
        const auth = req.headers.authorization || "";
        if (!/^Bearer\s+\S+/.test(auth)) {
          return json(res, 401, { statusCode: 401, name: "missing_api_key", message: "Missing API key" });
        }
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          return json(res, 400, { statusCode: 400, name: "invalid_request", message: "Body is not JSON" });
        }
        const recipients = (Array.isArray(body.to) ? body.to : [body.to]).filter(Boolean).map((value) => String(value).toLowerCase());
        if (!body.from || recipients.length === 0 || !body.subject) {
          return json(res, 422, { statusCode: 422, name: "missing_required_field", message: "from, to and subject are required" });
        }
        for (const recipient of recipients) {
          const local = recipient.split("@")[0] || "";
          const attempt = (attemptsByRecipient.get(recipient) || 0) + 1;
          attemptsByRecipient.set(recipient, attempt);
          if (local.startsWith("fail-422")) {
            return json(res, 422, { statusCode: 422, name: "validation_error", message: "Simulated validation error" });
          }
          if (local.startsWith("fail-500")) {
            return json(res, 500, { statusCode: 500, name: "application_error", message: "Simulated provider outage" });
          }
          const flaky = local.match(/^flaky-(\d+)/);
          if (flaky && attempt <= Number(flaky[1])) {
            return json(res, 500, { statusCode: 500, name: "application_error", message: `Simulated outage, attempt ${attempt}` });
          }
        }
        const message = {
          id: randomUUID(),
          at: Date.now(),
          from: String(body.from),
          to: recipients,
          subject: String(body.subject),
          html: typeof body.html === "string" ? body.html : "",
          text: typeof body.text === "string" ? body.text : "",
          replyTo: body.reply_to ?? body.replyTo ?? null,
          headers: body.headers ?? null,
          tags: body.tags ?? null,
          idempotencyKey: req.headers["idempotency-key"] || null,
        };
        messages.push(message);
        if (!quiet) console.log(`[fake-resend] ${message.subject} -> ${recipients.join(", ")}`);
        return json(res, 200, { id: message.id });
      }

      return json(res, 404, { statusCode: 404, name: "not_found", message: `No route for ${req.method} ${url.pathname}` });
    } catch (error) {
      return json(res, 500, { statusCode: 500, name: "application_error", message: error instanceof Error ? error.message : "error" });
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      if (!quiet) console.log(`[fake-resend] listening on http://127.0.0.1:${port}`);
      resolve({ server, messages, close: () => new Promise((done) => server.close(() => done())) });
    });
  });
}
