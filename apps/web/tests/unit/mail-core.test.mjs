// Pure mail logic: escaping, the template, address rules, retry policy, provider errors
// and webhook signatures. No app, no database.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  MAX_ATTEMPTS,
  SIGN_IN_LIMITS,
  SIGN_IN_LINK_MINUTES,
  absoluteUrl,
  backoffMinutes,
  backoffMs,
  clampSubject,
  classifySendError,
  effectiveExpiry,
  escapeHtml,
  isListedAddress,
  mailtoLink,
  maskAddress,
  normalizeAddress,
  renderEmail,
  resolveEmailMode,
  secretsMatch,
  signInMail,
  testHarnessEnabled,
  usableSecret,
  verifyWebhookSignature,
} from "../../src/lib/email-core.ts";
import { isLocalDeployment } from "../../src/lib/dev-flags.ts";

const BRAND = { supportEmail: "hello@hackmywebsite.ai", abuseEmail: "abuse@hackmywebsite.ai", abuseUrl: "https://app.example.com/abuse" };
const EM_DASH = String.fromCharCode(0x2014);

test("escapeHtml neutralises markup and quotes", () => {
  assert.equal(escapeHtml(`<a href="x" onclick='y'>&</a>`), "&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeHtml(42), "42");
});

test("normalizeAddress accepts one plain mailbox and lower-cases it", () => {
  assert.equal(normalizeAddress("  Jane.Doe+tag@Example.COM "), "jane.doe+tag@example.com");
  assert.equal(normalizeAddress("o'brien@sub.example.co.uk"), "o'brien@sub.example.co.uk");
  assert.equal(normalizeAddress("security@xn--bcher-kva.example"), "security@xn--bcher-kva.example");
  assert.equal(normalizeAddress("admin@hackmywebsite.test"), "admin@hackmywebsite.test");
});

test("normalizeAddress refuses anything a mail parser could read as more than one recipient", () => {
  const refused = [
    "a@example.com, b@example.com",
    "a@example.com;b@example.com",
    "Jane <jane@example.com>",
    '"jane"@example.com',
    '"a@evil.example"@example.com',
    "jane@example.com\nbcc: x@example.com",
    "jane doe@example.com",
    "jane@@example.com",
    "jane@example",
    "jane@example.123",
    "jane@-example.com",
    "jane@example..com",
    ".jane@example.com",
    "jane.@example.com",
    "ja..ne@example.com",
    "jane@",
    "@example.com",
    "",
    // U+FF20 FULLWIDTH COMMERCIAL AT becomes a second "@" after normalisation.
    `a${String.fromCharCode(0xff20)}evil.example@example.com`,
    `${"a".repeat(65)}@example.com`,
    `${"a".repeat(40)}@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(40)}.example`,
  ];
  for (const value of refused) assert.equal(normalizeAddress(value), null, `refused: ${JSON.stringify(value)}`);
  for (const value of [null, undefined, 12, {}, ["a@example.com"]]) assert.equal(normalizeAddress(value), null);
});

test("maskAddress keeps the domain and one letter", () => {
  assert.equal(maskAddress("security@example.com"), "s***@example.com");
  assert.equal(maskAddress("nonsense"), "***");
});

test("isListedAddress reads a comma separated allowlist", () => {
  const list = " Admin@Example.com , second@example.com,, ";
  assert.equal(isListedAddress(list, "admin@example.com"), true);
  assert.equal(isListedAddress(list, "SECOND@example.com "), true);
  assert.equal(isListedAddress(list, "third@example.com"), false);
  assert.equal(isListedAddress(list, "admin@example.co"), false, "no partial match");
  assert.equal(isListedAddress("", "admin@example.com"), false);
  assert.equal(isListedAddress(undefined, "admin@example.com"), false);
  assert.equal(isListedAddress(list, ""), false);
  assert.equal(isListedAddress(list, null), false);
});

test("a provider key always wins over the dev log", () => {
  assert.equal(resolveEmailMode({ hasKey: true, devEmail: true }), "resend");
  assert.equal(resolveEmailMode({ hasKey: true, devEmail: false }), "resend");
  assert.equal(resolveEmailMode({ hasKey: false, devEmail: true }), "dev-log");
  assert.equal(resolveEmailMode({ hasKey: false, devEmail: false }), "off");
});

test("retries back off: 1, 5, 15 and 60 minutes, five attempts in all", () => {
  assert.equal(MAX_ATTEMPTS, 5);
  assert.deepEqual(backoffMinutes(), [1, 5, 15, 60]);
  assert.equal(backoffMs(1), 60_000);
  assert.equal(backoffMs(2), 5 * 60_000);
  assert.equal(backoffMs(3), 15 * 60_000);
  assert.equal(backoffMs(4), 60 * 60_000);
  assert.equal(backoffMs(9), 60 * 60_000);
  assert.equal(backoffMs(0), 60_000);
});

test("provider errors: a refused message is final, an outage or a limit is retried", () => {
  assert.deepEqual(classifySendError({ name: "validation_error", statusCode: 422 }), { permanent: true, throttled: false, retryAfterMs: null });
  assert.equal(classifySendError({ name: "missing_required_field", statusCode: 422 }).permanent, true);
  assert.equal(classifySendError({ name: "application_error", statusCode: 500 }).permanent, false);
  assert.equal(classifySendError({ name: "application_error", statusCode: null }).permanent, false, "network failure or timeout");
  assert.equal(classifySendError({ name: "invalid_api_key", statusCode: 403 }).permanent, false, "a setup problem is fixed by the operator, the mail must survive it");
  assert.deepEqual(classifySendError({ name: "rate_limit_exceeded", statusCode: 429 }, "7"), { permanent: false, throttled: true, retryAfterMs: 7000 });
  assert.deepEqual(classifySendError({ name: "rate_limit_exceeded", statusCode: 429 }), { permanent: false, throttled: true, retryAfterMs: null });
  assert.equal(classifySendError({ name: "daily_quota_exceeded", statusCode: 429 }).retryAfterMs, 60 * 60_000);
  assert.equal(classifySendError({ statusCode: 422 }).permanent, true);
  assert.equal(classifySendError({ statusCode: 503 }).permanent, false);
});

test("a mail without its own expiry gets one when its kind carries a short-lived code", () => {
  const createdAt = new Date("2026-12-02T10:00:00Z");
  const explicit = new Date("2026-12-02T10:05:00Z");
  assert.equal(effectiveExpiry({ kind: "anything", createdAt, expiresAt: explicit }), explicit);
  assert.equal(effectiveExpiry({ kind: "domain_verification", createdAt, expiresAt: null }).toISOString(), "2026-12-02T10:15:00.000Z");
  assert.equal(effectiveExpiry({ kind: "report_ready", createdAt, expiresAt: null }).toISOString(), "2026-12-04T10:00:00.000Z");
  assert.equal(effectiveExpiry({ kind: "started", createdAt, expiresAt: null }), null);
});

test("clampSubject keeps one short line", () => {
  assert.equal(clampSubject("Hello\r\nBcc: someone@example.com"), "Hello Bcc: someone@example.com");
  assert.equal(clampSubject("  spaced   out \t subject "), "spaced out subject");
  const long = clampSubject(`Verification code for ${"a".repeat(300)}.example`);
  assert.ok(long.length <= 190);
  assert.ok(long.endsWith("..."));
});

test("absoluteUrl only ever produces an http(s) link", () => {
  assert.equal(absoluteUrl("https://app.example.com", "/delivery/abc?x=1"), "https://app.example.com/delivery/abc?x=1");
  assert.equal(absoluteUrl("https://app.example.com/api/auth", "/wallet"), "https://app.example.com/wallet", "only the origin of the base counts");
  assert.equal(absoluteUrl("", "https://docs.example.org/a"), "https://docs.example.org/a");
  assert.equal(absoluteUrl("https://app.example.com", "javascript:alert(1)"), null);
  assert.equal(absoluteUrl("https://app.example.com", "//evil.example/x"), null);
  assert.equal(absoluteUrl("https://app.example.com", "wallet"), null);
  assert.equal(absoluteUrl("", "/wallet"), null, "no base, no link");
  assert.equal(absoluteUrl("ftp://app.example.com", "/wallet"), null);
  assert.equal(absoluteUrl("https://app.example.com", ""), null);
});

test("mailtoLink allows a mail link to one address with a subject, and nothing else", () => {
  assert.equal(
    mailtoLink("mailto:hello@example.com?subject=Call%20about%20the%20report%20for%20example.com"),
    "mailto:hello@example.com?subject=Call%20about%20the%20report%20for%20example.com",
  );
  assert.equal(mailtoLink("mailto:hello@example.com"), "mailto:hello@example.com");
  assert.equal(mailtoLink("mailto:a@example.com,b@example.com"), null, "one address only");
  assert.equal(mailtoLink("mailto:a@example.com?subject=x&bcc=b@example.com"), null, "no other fields");
  assert.equal(mailtoLink("mailto:a@example.com?subject=x%0D%0ABcc:%20b@example.com"), null, "no line breaks in the subject");
  assert.equal(mailtoLink("mailto:a@example.com?subject=%E0%A4%A"), null, "a subject that does not decode");
  assert.equal(mailtoLink("javascript:alert(1)"), null);
  assert.equal(mailtoLink("https://app.example.com/x"), null, "web links stay with absoluteUrl");

  // A mail link is a button and a line in the text part, without the "copy this link into your browser" fallback.
  const href = "mailto:hello@example.com?subject=Call%20about%20the%20report%20for%20example.com";
  const mail = renderEmail({ title: "Your report is released", paragraphs: ["Mail us."], cta: { label: "Plan a call about this report", href } }, BRAND);
  assert.ok(mail.html.includes(`href="${href}"`));
  assert.ok(!mail.html.includes("Copy this link into your browser"));
  assert.ok(mail.text.includes(`Plan a call about this report: ${href}`));
  const web = renderEmail({ title: "Open", paragraphs: [], cta: { label: "Open", href: "https://app.example.com/x" } }, BRAND);
  assert.ok(web.html.includes("Copy this link into your browser"), "a web link keeps its fallback");
});

test("the template escapes every value and puts the code first in the text part", () => {
  const { html, text } = renderEmail(
    {
      title: `Code for <script>alert(1)</script>`,
      paragraphs: [`Requested by "mallory" <m@evil.example> & co.`, "Line one\nline two", "   "],
      code: { label: "Verification <code>", value: "482913" },
      cta: { label: `Open "it"`, href: "https://app.example.com/x?a=1&b=<2>" },
    },
    BRAND,
  );
  assert.ok(text.startsWith("Verification <code>: 482913\n"), "text part starts with the code");
  assert.match(text, /Open "it": https:\/\/app\.example\.com\/x\?a=1&b=<2>/);
  assert.equal(text.match(/https?:\/\/\S+/)[0], "https://app.example.com/x?a=1&b=<2>", "the first link is the call to action, not the footer");

  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("Code for &lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("Requested by &quot;mallory&quot; &lt;m@evil.example&gt; &amp; co."));
  assert.ok(html.includes("Line one<br>line two"));
  assert.ok(html.includes("Verification &lt;code&gt;"));
  assert.ok(html.includes(`href="https://app.example.com/x?a=1&amp;b=&lt;2&gt;"`));
  assert.ok(html.includes("Open &quot;it&quot;"));
  assert.ok(html.indexOf("Requested by") < html.indexOf("482913"), "the first paragraph explains before the code is shown");

  for (const part of [html, text]) {
    assert.ok(part.includes("hello@hackmywebsite.ai"));
    assert.ok(part.includes("abuse@hackmywebsite.ai"));
    assert.ok(part.includes("https://app.example.com/abuse"));
    assert.ok(part.includes("Evidence and report content are never sent by mail"));
    assert.ok(!part.includes(EM_DASH));
  }
});

test("a mail without a code has nothing in it that looks like one", () => {
  const { html, text } = renderEmail({ title: "Your assessment started", paragraphs: ["The swarm is working on shop.example."], cta: { label: "Open the assessment", href: "https://app.example.com/assessments/1" } }, BRAND);
  assert.equal(html.match(/\b\d{6}\b/), null, "no six-digit run in the markup, colours included");
  assert.equal(text.match(/\b\d{6}\b/), null);
  assert.ok(text.startsWith("Your assessment started\n"));
});

test("a mail without a link or without a known public address still renders", () => {
  const { html, text } = renderEmail({ title: "Notice", paragraphs: [] }, { ...BRAND, abuseUrl: null });
  assert.ok(html.includes("Notice"));
  assert.ok(!html.includes("href=\"\""));
  assert.ok(text.includes("abuse@hackmywebsite.ai"));
  assert.ok(!text.includes("null"));
});

test("the header shows the logo and the name, the footer the company and its KvK number", () => {
  const brand = { ...BRAND, logoUrl: "https://app.example.com/email/mark.png", company: { name: "Nerd B.V.", kvk: "97323284" } };
  const { html, text } = renderEmail({ title: "Notice", paragraphs: ["Hello."] }, brand);
  assert.ok(html.includes('<img src="https://app.example.com/email/mark.png" width="28" height="28" alt=""'), "the mark is an image");
  assert.ok(html.includes("hackmywebsite<span"), "the name is text, so it shows when images are held back");
  assert.ok(html.includes("Nerd B.V. · Almere, the Netherlands · KvK 97323284"));
  assert.ok(text.endsWith("\nNerd B.V. · Almere, the Netherlands · KvK 97323284"), "the text part ends with the company line");
  assert.equal(html.match(/\b\d{6}\b/), null, "the KvK number does not read as a code");

  // Without a known public address there is no image, only the name, and no company line without a company.
  const plain = renderEmail({ title: "Notice", paragraphs: [] }, BRAND);
  assert.ok(!plain.html.includes("<img"));
  assert.ok(plain.html.includes("hackmywebsite<span"));
  assert.ok(!plain.text.includes("KvK"));
});

test("the sign-in mail has a link and a code, works once, and says how long", () => {
  const { subject, content } = signInMail({ url: "https://app.example.com/login/confirm?token=abc", code: "012345" });
  assert.equal(subject, "Your sign-in link for hackmywebsite.ai");
  assert.equal(SIGN_IN_LINK_MINUTES, 30);
  assert.match(content.paragraphs[0], /Press the button, or type the code/);
  assert.match(content.paragraphs[0], /Works once, valid for 30 minutes\./);
  assert.match(content.paragraphs[1], /Never share the code\./);
  assert.equal(content.cta.href, "https://app.example.com/login/confirm?token=abc");
  assert.deepEqual(content.code, { label: "Sign-in code", value: "012345" });
  assert.ok(!subject.includes("token"));
  // The subject is kept in the outbox and shown on a locked phone: no code in it.
  assert.ok(!/\d{6}/.test(subject));

  // A phone offers the one six-digit number of the mail as the code, and a preview starts with it.
  const { html, text } = renderEmail(content, { ...BRAND, company: { name: "Nerd B.V.", kvk: "97323284" } });
  assert.deepEqual(html.match(/\b\d{6}\b/g), ["012345"]);
  assert.deepEqual(text.match(/\b\d{6}\b/g), ["012345"]);
  assert.ok(text.startsWith("Sign-in code: 012345\n"));
  assert.deepEqual(SIGN_IN_LIMITS.perAddress, { limit: 3, windowMs: 15 * 60_000 });
  assert.deepEqual(SIGN_IN_LIMITS.perIp, { limit: 10, windowMs: 10 * 60_000 });
});

// ---------------------------------------------------------------- webhook signatures

const SECRET = "whsec_dGVzdC1yZXNlbmQtd2ViaG9vay1zZWNyZXQtMDEyMzQ1Njc4OQ==";

function sign(payload, { secret = SECRET, id = "msg_1", timestamp = Math.floor(Date.now() / 1000) } = {}) {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${payload}`).digest("base64");
  return { id, timestamp: String(timestamp), signature: `v1,${signature}` };
}

test("a correctly signed webhook is accepted", () => {
  const payload = JSON.stringify({ type: "email.bounced", data: { email_id: "x" } });
  assert.deepEqual(verifyWebhookSignature({ secret: SECRET, payload, ...sign(payload) }), { ok: true });
  // A rotated secret sends two signatures: one match is enough.
  const signed = sign(payload);
  assert.deepEqual(verifyWebhookSignature({ secret: SECRET, payload, ...signed, signature: `v1,AAAA ${signed.signature}` }), { ok: true });
});

test("a forged, altered, stale or unsigned webhook is refused", () => {
  const payload = JSON.stringify({ type: "email.bounced", data: { email_id: "x" } });
  const signed = sign(payload);
  assert.equal(verifyWebhookSignature({ secret: SECRET, payload: `${payload} `, ...signed }).ok, false, "altered body");
  assert.equal(verifyWebhookSignature({ secret: SECRET, payload, ...signed, id: "msg_2" }).ok, false, "another message id");
  assert.equal(verifyWebhookSignature({ secret: SECRET, payload, ...sign(payload, { secret: "whsec_b3RoZXItc2VjcmV0LW90aGVyLXNlY3JldA==" }) }).ok, false, "another secret");
  const old = Math.floor(Date.now() / 1000) - 6 * 60;
  assert.deepEqual(verifyWebhookSignature({ secret: SECRET, payload, ...sign(payload, { timestamp: old }) }), { ok: false, reason: "timestamp" });
  const future = Math.floor(Date.now() / 1000) + 6 * 60;
  assert.equal(verifyWebhookSignature({ secret: SECRET, payload, ...sign(payload, { timestamp: future }) }).ok, false);
  assert.deepEqual(verifyWebhookSignature({ secret: SECRET, payload, id: null, timestamp: null, signature: null }), { ok: false, reason: "headers" });
  assert.deepEqual(verifyWebhookSignature({ secret: "", payload, ...signed }), { ok: false, reason: "secret" });
  assert.equal(verifyWebhookSignature({ secret: SECRET, payload, ...signed, signature: "v2,abc" }).ok, false);
  assert.equal(verifyWebhookSignature({ secret: SECRET, payload, ...signed, timestamp: "soon" }).ok, false);
});

test("our check agrees with the library Resend's own SDK uses", async (t) => {
  let Webhook;
  try {
    ({ Webhook } = (await import("standardwebhooks")).default ?? (await import("standardwebhooks")));
  } catch {
    t.skip("standardwebhooks is not installed next to resend");
    return;
  }
  const payload = JSON.stringify({ type: "email.complained", data: { email_id: "abc", to: ["a@example.com"] } });
  const library = new Webhook(SECRET);
  const when = new Date();
  const fromLibrary = library.sign("msg_lib", when, payload);
  assert.deepEqual(
    verifyWebhookSignature({ secret: SECRET, payload, id: "msg_lib", timestamp: String(Math.floor(when.getTime() / 1000)), signature: fromLibrary }),
    { ok: true },
    "a signature made by the library passes our check",
  );
  const ours = sign(payload, { id: "msg_ours" });
  assert.doesNotThrow(() => library.verify(payload, { "webhook-id": ours.id, "webhook-timestamp": ours.timestamp, "webhook-signature": ours.signature }), "a signature our tests make passes the library");
});

test("cron secrets: constant-time match, and template values are never usable", () => {
  assert.equal(secretsMatch("a-long-random-secret-value", "a-long-random-secret-value"), true);
  assert.equal(secretsMatch("a-long-random-secret-valuf", "a-long-random-secret-value"), false);
  assert.equal(secretsMatch("short", "a-long-random-secret-value"), false);
  assert.equal(secretsMatch("", ""), false);
  assert.equal(secretsMatch(null, undefined), false);
  assert.equal(usableSecret("replace-with-long-random"), false);
  assert.equal(usableSecret("short"), false);
  assert.equal(usableSecret(undefined), false);
  assert.equal(usableSecret("0123456789abcdef0123"), true);
});

// ---------------------------------------------------------------- the test harness route

test("the mail test harness route exists only in the local test stack", () => {
  // The route answers 404 unless this is true. It calls testHarnessEnabled(process.env, isLocalDeployment()).
  assert.equal(testHarnessEnabled({ HMW_TEST_STACK: "1" }, true), true);
  assert.equal(testHarnessEnabled({}, true), false, "no flag, no route");
  for (const value of ["0", "", "true", "yes", " 1", "1 ", "01"]) {
    assert.equal(testHarnessEnabled({ HMW_TEST_STACK: value }, true), false, `HMW_TEST_STACK=${JSON.stringify(value)} is not 1`);
  }
  assert.equal(testHarnessEnabled({ HMW_TEST_STACK: "1" }, false), false, "the flag alone is not enough");

  // With the real deployment check: a production host never qualifies, whatever its environment says.
  const decide = (env) => testHarnessEnabled(env, isLocalDeployment(env));
  assert.equal(decide({ NODE_ENV: "production", AUTH_URL: "https://app.hackmywebsite.ai", HMW_TEST_STACK: "1" }), false, "flag left on in production");
  assert.equal(decide({ NODE_ENV: "production", HMW_TEST_STACK: "1" }), false, "production without a public address");
  assert.equal(decide({ NODE_ENV: "production", AUTH_URL: "https://app.hackmywebsite.ai" }), false);
  assert.equal(decide({ NODE_ENV: "production", AUTH_URL: "http://localhost:3123" }), false, "a local production build without the flag (the preview)");
  assert.equal(decide({ NODE_ENV: "development", AUTH_URL: "http://localhost:3000" }), false, "plain local development");
  assert.equal(decide({ NODE_ENV: "development", AUTH_URL: "http://localhost:3124", HMW_TEST_STACK: "1" }), true, "the test stack");
});
