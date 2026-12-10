// Helpers for the mail and sign-in tests (tests/api/mail-*.test.mjs, tests/e2e/mail-*.spec.mjs).
// Reading the inbox lives in mail.mjs; this file adds what only the MAIL area needs.

import { createHmac, randomUUID } from "node:crypto";
import { prisma } from "./db.mjs";
import { TEST } from "./env.mjs";
import { inbox, linkFrom } from "./mail.mjs";

/**
 * Call queueEmail() or notify() inside the app, exactly as another area would.
 * Goes through the test-stack-only route /api/internal/email/contract.
 */
export async function callMail(op, input) {
  const response = await fetch(`${TEST.appUrl}/api/internal/email/contract`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-cron-secret": TEST.cronSecret },
    body: JSON.stringify({ op, input }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`mail contract route answered ${response.status}: ${JSON.stringify(body)}`);
  return body;
}

export const queueEmail = (input) => callMail("queueEmail", input);
export const notify = (input) => callMail("notify", input);

/**
 * Captured mails with a recipient that contains `fragment`. The fake inbox itself only
 * filters on a whole address, so "nothing went to any address of this test" needs this.
 */
export async function inboxMatching(fragment, since) {
  const needle = fragment.toLowerCase();
  return (await inbox({ since })).filter((message) => message.to.some((recipient) => recipient.includes(needle)));
}

/**
 * Keep a queued mail out of reach of every flush for a while. The outbox is shared by all suites
 * that run against the stack, and any of them may flush at any moment.
 */
export async function holdBack(id, ms) {
  return prisma.emailOutbox.updateMany({ where: { id, status: "pending" }, data: { nextAttemptAt: new Date(Date.now() + ms) } });
}

/** Make every waiting retry of these outbox rows due now, so a test does not sit out the backoff. */
export async function makeDue(where) {
  return prisma.emailOutbox.updateMany({ where: { ...where, status: "pending" }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
}

// ---------------------------------------------------------------- sign-in

/**
 * Browser tests: give a Playwright context its own network address, the way a reverse proxy would.
 * Sign-in requests are limited per network address, and without this every browser test shares one.
 * The header is added to requests for the app only: on other origins (fonts) it would break CORS.
 */
export async function ownNetworkAddress(context, ip) {
  const address = ip || `100.65.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
  await context.route(`${TEST.appUrl}/**`, (route) => route.continue({ headers: { ...route.request().headers(), "x-forwarded-for": address } }));
  return address;
}

/** Submit the login form the way a browser without JavaScript does. Returns { status, location }. */
export async function requestSignInLink(client, email) {
  return client.submitActionForm("/login", 'name="email"', { email });
}

/** The six digits in the sign-in mail, to type on the login page instead of opening the link. Null when there are none. */
export function signInCodeFrom(message) {
  return /^Sign-in code: (\d{6})$/m.exec(message.text || "")?.[1] ?? null;
}

/** Six digits that are not `code`. Another `offset` gives another wrong code. */
export function wrongSignInCode(code, offset = 1) {
  return String((Number(code) + offset) % 1_000_000).padStart(6, "0");
}

/** Type a code on the login page, in the browser that asked for the mail. Returns { status, location, response }. */
export async function enterSignInCode(client, code, page = "/login?sent=1") {
  return client.submitActionForm(page, "data-sign-in-code", { code });
}

/** The link in the sign-in mail. It opens a confirmation page, not the session itself. */
export function signInLinkFrom(message) {
  return linkFrom(message, /https?:\/\/[^\s"<]+\/login\/confirm\?[^\s"<]+/);
}

/**
 * Open the link from the mail and press "Sign in" on the confirmation page, as the customer does.
 * Returns the final response after redirects (the dashboard on success, the login page on failure).
 */
export async function openSignInLink(client, link) {
  const page = await client.get(link);
  const html = await page.text();
  if (page.status !== 200) return { confirmed: false, response: page, html };
  const form = html.match(/<form\b[^>]*data-confirm-sign-in[^>]*>/i)?.[0];
  if (!form) return { confirmed: false, response: page, html };
  const action = form.match(/\baction="([^"]*)"/i)?.[1]?.replaceAll("&amp;", "&");
  const posted = await client.fetch(action, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin: client.baseUrl },
    body: "",
  });
  await posted.arrayBuffer().catch(() => undefined);
  const location = posted.headers.get("location");
  if (!location) return { confirmed: true, response: posted, html: "" };
  const final = await client.get(new URL(location, client.baseUrl).toString());
  return { confirmed: true, response: final, html: await final.text() };
}

/** Request a link, read it from the inbox and sign in with it. Returns the link for reuse tests. */
export async function signInWithMagicLink(client, email, { waitForMail, subject = "sign-in link" }) {
  const since = Date.now();
  const requested = await requestSignInLink(client, email);
  const message = await waitForMail({ to: email, ...(subject ? { subject } : {}), since });
  const link = signInLinkFrom(message);
  const opened = await openSignInLink(client, link);
  return { requested, message, link, opened };
}

// ---------------------------------------------------------------- Resend webhooks

/** Sign a webhook body the way Resend (Svix) does. Independent of the app's own check on purpose. */
export function signWebhook(payload, { secret = TEST.resendWebhookSecret, id = `msg_${randomUUID()}`, timestamp = Math.floor(Date.now() / 1000) } = {}) {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${payload}`).digest("base64");
  return { "svix-id": id, "svix-timestamp": String(timestamp), "svix-signature": `v1,${signature}` };
}

/** POST an event to the app's Resend webhook. `sign` false sends it unsigned; pass headers to override. */
export async function postResendWebhook(event, { sign = true, headers = {}, signOptions } = {}) {
  const payload = typeof event === "string" ? event : JSON.stringify(event);
  const response = await fetch(`${TEST.appUrl}/api/webhooks/resend`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(sign ? signWebhook(payload, signOptions) : {}), ...headers },
    body: payload,
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

export function bounceEvent({ emailId, to, type = "email.bounced", bounceType = "Permanent", message = "The mailbox does not exist" }) {
  return {
    type,
    created_at: new Date().toISOString(),
    data: {
      email_id: emailId,
      from: "hackmywebsite.ai <no-reply@hackmywebsite.test>",
      to: Array.isArray(to) ? to : [to],
      subject: "test",
      ...(type === "email.bounced" ? { bounce: { type: bounceType, subType: "General", message } } : {}),
    },
  };
}
