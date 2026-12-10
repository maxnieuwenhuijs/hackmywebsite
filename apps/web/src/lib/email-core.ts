// Pure mail logic: escaping, the house template, address rules, retry policy,
// provider error classification and webhook signature checks.
//
// No database, no network and no app imports on purpose: unit tests load this
// file directly (tests/unit/mail-*.test.mjs). Keep it that way.

import { createHmac, timingSafeEqual } from "node:crypto";

// ---------------------------------------------------------------- policy

/** Attempts per queued mail before it is marked failed. */
export const MAX_ATTEMPTS = 5;

/** One provider call may take this long. Callers wait for an inline attempt, so keep it short. */
export const SEND_TIMEOUT_MS = 10_000;

/** A row that has been "sending" for longer than this was orphaned by a crash. */
export const CLAIM_STALE_MS = 2 * 60_000;

/** What the stored body is replaced with once a mail has left (or can never leave). */
export const SCRUBBED_TEXT = "[removed after sending]";

/** Outbox kind of the sign-in mail. Its body is never stored: the link is a secret. */
export const SIGN_IN_KIND = "sign_in";

export const SIGN_IN_LINK_MINUTES = 30;

export const SIGN_IN_LIMITS = {
  /** Mails that really left for one address. Above this the request is accepted but nothing is sent. */
  perAddress: { limit: 3, windowMs: 15 * 60_000 },
  perAddressDaily: { limit: 10, windowMs: 24 * 60 * 60_000 },
  /** Requests from one network address, whatever the mailbox. */
  perIp: { limit: 10, windowMs: 10 * 60_000 },
} as const;

const BACKOFF_STEPS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];

/** The waits between attempts, in minutes, for copy that has to stay true. */
export function backoffMinutes(): number[] {
  return BACKOFF_STEPS_MS.map((ms) => Math.round(ms / 60_000));
}

/** Wait before the next attempt, given how many attempts have failed so far (1 or more). */
export function backoffMs(failedAttempts: number): number {
  const index = Math.max(1, Math.floor(failedAttempts)) - 1;
  return BACKOFF_STEPS_MS[Math.min(index, BACKOFF_STEPS_MS.length - 1)];
}

/**
 * Mails queued by older code carry no expiry. These kinds hold a code with a known
 * lifetime, so a late retry would deliver a dead code.
 */
const LEGACY_LIFETIME_MS: Record<string, number> = {
  domain_verification: 15 * 60_000,
  report_ready: 48 * 60 * 60_000,
};

export function effectiveExpiry(row: { kind: string; createdAt: Date; expiresAt: Date | null }): Date | null {
  if (row.expiresAt) return row.expiresAt;
  const lifetime = LEGACY_LIFETIME_MS[row.kind];
  return lifetime ? new Date(row.createdAt.getTime() + lifetime) : null;
}

export function legacyLifetimes(): Array<{ kind: string; lifetimeMs: number }> {
  return Object.entries(LEGACY_LIFETIME_MS).map(([kind, lifetimeMs]) => ({ kind, lifetimeMs }));
}

export type EmailMode = "resend" | "dev-log" | "off";

/** A provider key always wins. The dev log is only for a local deployment without a key. */
export function resolveEmailMode(input: { hasKey: boolean; devEmail: boolean }): EmailMode {
  if (input.hasKey) return "resend";
  if (input.devEmail) return "dev-log";
  return "off";
}

// ---------------------------------------------------------------- provider errors

export type SendFailure = {
  /** Retrying cannot help: the message itself was refused. */
  permanent: boolean;
  /** The provider asked us to slow down. Stop the batch. */
  throttled: boolean;
  /** Wait at least this long, when the provider said so or the cause needs a human. */
  retryAfterMs: number | null;
};

const PERMANENT_ERRORS = new Set([
  "validation_error",
  "missing_required_field",
  "invalid_parameter",
  "invalid_attachment",
  "security_error",
]);

const QUOTA_ERRORS = new Set(["daily_quota_exceeded", "monthly_quota_exceeded"]);

export function classifySendError(
  error: { name?: string | null; statusCode?: number | null },
  retryAfterHeader?: string | null,
): SendFailure {
  const name = String(error.name || "");
  const status = typeof error.statusCode === "number" ? error.statusCode : null;
  if (PERMANENT_ERRORS.has(name)) return { permanent: true, throttled: false, retryAfterMs: null };
  if (QUOTA_ERRORS.has(name)) return { permanent: false, throttled: true, retryAfterMs: 60 * 60_000 };
  if (name === "rate_limit_exceeded" || status === 429) {
    const seconds = Number(retryAfterHeader);
    const wait = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) * 1000 : null;
    return { permanent: false, throttled: true, retryAfterMs: wait };
  }
  // Unknown 4xx without a name we recognise: 400 and 422 are about the message, the rest about our setup.
  if (!name && (status === 400 || status === 422)) return { permanent: true, throttled: false, retryAfterMs: null };
  return { permanent: false, throttled: false, retryAfterMs: null };
}

// ---------------------------------------------------------------- addresses

const LOCAL_PART = /^[a-z0-9!#$%&'*+/=?^_{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_{|}~-]+)*$/;
const DOMAIN_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * One plain mailbox, lower case, or null. No display names, no comma lists, no quotes,
 * no angle brackets: anything a mail parser could read as a second recipient is refused.
 */
export function normalizeAddress(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const value = input.normalize("NFKC").trim().toLowerCase();
  // 190: the address must fit the outbox column.
  if (value.length < 3 || value.length > 190) return null;
  const parts = value.split("@");
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  if (!local || local.length > 64 || !LOCAL_PART.test(local)) return null;
  if (!domain || domain.length > 253) return null;
  const labels = domain.split(".");
  if (labels.length < 2 || !labels.every((label) => DOMAIN_LABEL.test(label))) return null;
  if (/^\d+$/.test(labels[labels.length - 1])) return null;
  return `${local}@${domain}`;
}

/** For logs: enough to recognise the mailbox, not enough to mail it. */
export function maskAddress(value: string): string {
  const [name, domain] = String(value).split("@");
  if (!domain) return "***";
  return `${name.slice(0, 1)}***@${domain}`;
}

/** Is this address in a comma separated allowlist such as ADMIN_EMAILS? */
export function isListedAddress(list: string | null | undefined, email: string | null | undefined): boolean {
  if (!list || !email) return false;
  const wanted = email.trim().toLowerCase();
  if (!wanted) return false;
  return list
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .includes(wanted);
}

// ---------------------------------------------------------------- text helpers

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** One line, no control characters, short enough for the outbox column. */
export function clampSubject(subject: unknown, max = 190): string {
  const line = String(subject ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > max ? `${line.slice(0, max - 3).trimEnd()}...` : line;
}

/**
 * Turn an app-relative path into a full link, or check an absolute one.
 * Returns null when no usable http(s) link can be made: a mail never carries a broken or scripted link.
 */
export function absoluteUrl(base: string, href: string): string | null {
  const target = String(href ?? "").trim();
  if (!target) return null;
  if (/^https?:\/\//i.test(target)) {
    try {
      return new URL(target).toString();
    } catch {
      return null;
    }
  }
  if (!target.startsWith("/") || target.startsWith("//")) return null;
  let origin: string;
  try {
    const parsed = new URL(base);
    if (!/^https?:$/.test(parsed.protocol)) return null;
    origin = parsed.origin;
  } catch {
    return null;
  }
  return `${origin}${target}`;
}

/**
 * A mail link to one address, with at most a subject: "mailto:support@example.com?subject=Call%20about%20x".
 * Returns the link as it may go into a mail, or null for anything else (more addresses, other fields,
 * line breaks). absoluteUrl() stays http(s) only; this is the one other kind of link a mail may carry.
 */
export function mailtoLink(href: string): string | null {
  const match = String(href ?? "").trim().match(/^mailto:([^\s@?&,;<>"]+@[^\s@?&,;<>"]+)(?:\?subject=([^\s&#]*))?$/i);
  if (!match) return null;
  let subject = "";
  try {
    subject = match[2] === undefined ? "" : decodeURIComponent(match[2]);
  } catch {
    return null;
  }
  if (/[\r\n]/.test(subject) || subject.length > 200) return null;
  return `mailto:${match[1]}${subject ? `?subject=${encodeURIComponent(subject)}` : ""}`;
}

// ---------------------------------------------------------------- template

export type MailContent = {
  title: string;
  /** Plain text. Everything is escaped here. */
  paragraphs: string[];
  /** Shown prominently and placed first in the text part. */
  code?: { label: string; value: string } | null;
  /** href must already be absolute. */
  cta?: { label: string; href: string } | null;
};

export type MailBrand = {
  supportEmail: string;
  abuseEmail: string;
  /** Public page for third parties, or null when the app does not know its own address. */
  abuseUrl: string | null;
  /** The logo mark as an absolute image address, or null: the header then shows the name alone. */
  logoUrl?: string | null;
  /** The company behind the site, for the last line of every mail. Dutch law asks for the KvK number in mail. */
  company?: { name: string; kvk: string } | null;
};

// Colours avoid six-digit runs on purpose: a hex value such as 334155 would look like a code to a careless reader or test.
const INK = "#0f172a";
const BODY = "#3a4658";
const MUTED = "#64748b";
const LINE = "#e2e8f0";
const SURFACE = "#f8fafc";
const SOFT = "#f1f5f9";
/** The button, and ".ai" in the logo. */
const BUTTON = "#2563eb";
const FONT = "Arial,Helvetica,sans-serif";

// A mail may say how many findings a run produced, or that it found none. What a finding is, the
// evidence for it and the report itself stay in the portal: the last sentence says exactly that.
const ABOUT = "hackmywebsite.ai runs security assessments only for owners who have proven control of their site. Evidence and report content are never sent by mail.";

function cleanParagraphs(paragraphs: string[]): string[] {
  return (Array.isArray(paragraphs) ? paragraphs : [])
    .map((paragraph) => String(paragraph ?? "").trim())
    .filter(Boolean);
}

/**
 * The fixed words of the house template, in the recipient's language. English is the default, so the
 * unit tests and staff mail need nothing. email-sender.ts fills these from messages (emails.layout.*).
 */
export type MailChrome = {
  /** The html lang attribute. */
  lang: string;
  about: string;
  /** The contact line, already filled in. */
  contact: (brand: MailBrand) => string;
  buttonHelp: string;
  /** Where the company is, in the reader's language: the place name of the site footer. */
  place?: string;
};

function contactLine(brand: MailBrand): string {
  const where = brand.abuseUrl ? `${brand.abuseEmail} or ${brand.abuseUrl}` : brand.abuseEmail;
  return `Questions: ${brand.supportEmail}. Did not expect this mail, or seeing traffic you did not ask for? ${where}`;
}

export const ENGLISH_CHROME: MailChrome = {
  lang: "en",
  about: ABOUT,
  contact: contactLine,
  buttonHelp: "Button not working? Copy this link into your browser:",
  place: "Almere, the Netherlands",
};

/** The house template. Returns both parts; every dynamic value is escaped. */
export function renderEmail(content: MailContent, brand: MailBrand, chrome: MailChrome = ENGLISH_CHROME): { html: string; text: string } {
  const about = chrome.about;
  const contact = chrome.contact(brand);
  const title = String(content.title ?? "").trim();
  const paragraphs = cleanParagraphs(content.paragraphs);
  const code = content.code && String(content.code.value ?? "").trim() ? content.code : null;
  const cta = content.cta && String(content.cta.href ?? "").trim() ? content.cta : null;

  const paragraphHtml = (text: string) =>
    `<p style="margin:16px 0 0;font-size:15px;line-height:1.65;color:${BODY}">${escapeHtml(text).replaceAll("\n", "<br>")}</p>`;

  const [lead, ...rest] = paragraphs;
  const codeHtml = code
    ? `<div style="margin:20px 0 0;padding:16px 18px;background:${SOFT};border:1px solid ${LINE};border-radius:2px">` +
      `<p style="margin:0;font-size:11px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:${MUTED}">${escapeHtml(code.label)}</p>` +
      `<p style="margin:8px 0 0;font-family:'Courier New',Courier,monospace;font-size:26px;line-height:1.2;font-weight:700;letter-spacing:0.12em;color:${INK}">${escapeHtml(code.value)}</p>` +
      `</div>`
    : "";
  const ctaHtml = cta
    ? `<p style="margin:24px 0 0"><a href="${escapeHtml(cta.href)}" style="display:inline-block;background:${BUTTON};color:#ffffff;padding:12px 18px;font-size:14px;font-weight:600;text-decoration:none;border-radius:2px">${escapeHtml(cta.label)}</a></p>` +
      // A mail link is not pasted into a browser: the mail that carries one names its address in the text.
      (/^mailto:/i.test(cta.href)
        ? ""
        : `<p style="margin:14px 0 0;font-size:12px;line-height:1.6;color:${MUTED}">${escapeHtml(chrome.buttonHelp)}<br><span style="word-break:break-all;color:${BODY}">${escapeHtml(cta.href)}</span></p>`)
    : "";

  // The logo of the site: the mark of src/components/logo.tsx next to the name. The name is text, so it
  // still shows when a mail client holds back images. Georgia stands in for the title font, which mail
  // cannot load; ".ai" is blue and italic, as on the site.
  // public/email/mark.png (112 px, shown at 28) is the same drawing at the size the site gives it next to
  // a 20 px name, on the background colour of this header, so no box shows around it. The space to its
  // right is inside the image, which is why the cell has only 2px of padding. Made with sharp from:
  //   <svg width="112" height="112" viewBox="0 -3.87 31.73 31.73"><rect x="0" y="-3.87" width="31.73"
  //   height="31.73" fill="#f8fafc"/><g fill="none" stroke-width="1.75" stroke-linecap="round"
  //   stroke-linejoin="round"><path d="M4 7l6.5 5L4 17" stroke="#0f172a"/><path d="M13 17h7"
  //   stroke="#2563eb"/></g></svg>
  const markHtml = brand.logoUrl
    ? `<td style="padding:0 2px 0 0;vertical-align:middle"><img src="${escapeHtml(brand.logoUrl)}" width="28" height="28" alt="" style="display:block;width:28px;height:28px;border:0;outline:none;text-decoration:none"></td>`
    : "";
  const logoHtml =
    `<table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>` +
    markHtml +
    `<td style="vertical-align:middle;font-family:Georgia,'Times New Roman',serif;font-size:20px;line-height:28px;letter-spacing:-0.02em;color:${INK}">` +
    `hackmywebsite<span style="font-family:${FONT};font-style:italic;letter-spacing:0;color:${BUTTON}">.ai</span></td>` +
    `</tr></table>`;
  const company = brand.company ? `${brand.company.name} · ${chrome.place || ENGLISH_CHROME.place} · KvK ${brand.company.kvk}` : "";

  const html =
    `<!doctype html><html lang="${escapeHtml(chrome.lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title></head>` +
    `<body style="margin:0;padding:0;background:${SURFACE};font-family:${FONT};color:${INK}">` +
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:${SURFACE}"><tr><td align="center" style="padding:32px 16px">` +
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px"><tr><td style="text-align:left">` +
    logoHtml +
    `<div style="margin:16px 0 0;padding:28px 24px;background:#ffffff;border:1px solid ${LINE};border-radius:2px">` +
    `<h1 style="margin:0;font-size:22px;line-height:1.25;font-weight:600;color:${INK}">${escapeHtml(title)}</h1>` +
    (lead ? paragraphHtml(lead) : "") +
    codeHtml +
    rest.map(paragraphHtml).join("") +
    ctaHtml +
    `</div>` +
    `<p style="margin:20px 0 0;font-size:12px;line-height:1.6;color:${MUTED}">${escapeHtml(about)}</p>` +
    `<p style="margin:8px 0 0;font-size:12px;line-height:1.6;color:${MUTED}">${escapeHtml(contact)}</p>` +
    (company ? `<p style="margin:8px 0 0;font-size:12px;line-height:1.6;color:${MUTED}">${escapeHtml(company)}</p>` : "") +
    `</td></tr></table></td></tr></table></body></html>`;

  const lines: string[] = [];
  // The code goes first: it is what the reader came for, and what a plain-text client shows in its preview.
  if (code) lines.push(`${code.label}: ${code.value}`, "");
  lines.push(title, "");
  for (const paragraph of paragraphs) lines.push(paragraph, "");
  if (cta) lines.push(`${cta.label}: ${cta.href}`, "");
  lines.push("--", about, contact);
  if (company) lines.push(company);
  const text = lines.join("\n");

  return { html, text };
}

/** The sign-in mail: a link and a code, either one is enough. Both are secrets, and neither is stored as it is. */
export function signInMail(input: {
  url: string;
  /** The six digits to type on the login page instead of opening the link. */
  code: string;
  minutes?: number;
  /** Translator scoped to emails.signIn for another language. Left out: the English text below. */
  t?: (key: string, values?: Record<string, string | number>) => string;
}): { subject: string; content: MailContent } {
  const minutes = input.minutes ?? SIGN_IN_LINK_MINUTES;
  const t = input.t;
  if (t) {
    return {
      subject: t("subject"),
      content: {
        title: t("title"),
        paragraphs: [t("body", { minutes }), t("ignore")],
        code: { label: t("code"), value: input.code },
        cta: { label: t("cta"), href: input.url },
      },
    };
  }
  return {
    subject: "Your sign-in link for hackmywebsite.ai",
    content: {
      title: "Sign in to hackmywebsite.ai",
      paragraphs: [
        `Press the button, or type the code on the sign-in page. Works once, valid for ${minutes} minutes.`,
        // The link opens a confirmation page. The sign-in, and the account for a new address, only happen at its button.
        "Did not ask for this? Ignore this mail: nobody gets in without it. Never share the code.",
      ],
      code: { label: "Sign-in code", value: input.code },
      cta: { label: "Sign in", href: input.url },
    },
  };
}

// ---------------------------------------------------------------- webhook signatures

export type WebhookCheck = { ok: true } | { ok: false; reason: "secret" | "headers" | "timestamp" | "signature" };

/**
 * Check a Resend (Svix) webhook signature.
 * Signed content is "<id>.<timestamp seconds>.<raw body>", HMAC-SHA256 with the base64 secret
 * after "whsec_". The header may carry several "v1,<base64>" entries separated by spaces.
 */
export function verifyWebhookSignature(input: {
  secret: string | null | undefined;
  id: string | null | undefined;
  timestamp: string | null | undefined;
  signature: string | null | undefined;
  payload: string;
  nowMs?: number;
  toleranceSeconds?: number;
}): WebhookCheck {
  const rawSecret = String(input.secret || "");
  const encoded = rawSecret.startsWith("whsec_") ? rawSecret.slice(6) : rawSecret;
  const key = Buffer.from(encoded, "base64");
  if (!encoded || key.length === 0) return { ok: false, reason: "secret" };
  if (!input.id || !input.timestamp || !input.signature) return { ok: false, reason: "headers" };

  const seconds = Number.parseInt(input.timestamp, 10);
  if (!Number.isFinite(seconds) || String(seconds) !== input.timestamp.trim()) return { ok: false, reason: "timestamp" };
  const tolerance = input.toleranceSeconds ?? 5 * 60;
  const now = Math.floor((input.nowMs ?? Date.now()) / 1000);
  if (Math.abs(now - seconds) > tolerance) return { ok: false, reason: "timestamp" };

  const expected = createHmac("sha256", key).update(`${input.id}.${seconds}.${input.payload}`).digest();
  for (const entry of input.signature.split(" ")) {
    const [version, value] = entry.split(",");
    if (version !== "v1" || !value) continue;
    const given = Buffer.from(value, "base64");
    if (given.length === expected.length && timingSafeEqual(given, expected)) return { ok: true };
  }
  return { ok: false, reason: "signature" };
}

/** Constant-time comparison of two secrets of any length. */
export function secretsMatch(supplied: string | null | undefined, expected: string | null | undefined): boolean {
  const a = Buffer.from(String(supplied ?? ""));
  const b = Buffer.from(String(expected ?? ""));
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

const PLACEHOLDER_SECRETS = new Set(["replace-with-long-random", "changeme", "secret"]);

/** A cron secret we are willing to accept at all: long enough and not the template value. */
export function usableSecret(value: string | null | undefined): boolean {
  const secret = String(value ?? "");
  return secret.length >= 16 && !PLACEHOLDER_SECRETS.has(secret);
}

/**
 * May the mail test harness route (/api/internal/email/contract) exist here?
 * Only in the local test stack: HMW_TEST_STACK=1 AND a local deployment. `local` is
 * isLocalDeployment() from dev-flags, so a real host never qualifies, whatever its environment says.
 */
export function testHarnessEnabled(env: Record<string, string | undefined>, local: boolean): boolean {
  return env.HMW_TEST_STACK === "1" && local === true;
}
