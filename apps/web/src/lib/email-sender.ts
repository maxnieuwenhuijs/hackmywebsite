import type { EmailOutbox, Prisma } from "@prisma/client";
import { abuseEmail } from "@/lib/abuse-contact";
import { COMPANY } from "@/lib/company";
import { prisma } from "@/lib/db";
import { isDemoEmail } from "@/lib/demo-account-core";
import { devFlag, isLocalDeployment } from "@/lib/dev-flags";
import {
  CLAIM_STALE_MS,
  MAX_ATTEMPTS,
  SCRUBBED_TEXT,
  SEND_TIMEOUT_MS,
  SIGN_IN_KIND,
  SIGN_IN_LIMITS,
  SIGN_IN_LINK_MINUTES,
  absoluteUrl,
  backoffMs,
  clampSubject,
  classifySendError,
  effectiveExpiry,
  legacyLifetimes,
  mailtoLink,
  maskAddress,
  normalizeAddress,
  renderEmail,
  resolveEmailMode,
  signInMail,
  ENGLISH_CHROME,
  type EmailMode,
  type MailBrand,
  type MailChrome,
} from "@/lib/email-core";
import { DEFAULT_LOCALE, isLocale as isLocaleValue, type Locale } from "@/i18n/config";
import { i18nFor } from "@/i18n/mail";
import { SIGN_IN_CODE_LOCK_MINUTES } from "@/lib/sign-in-code-core";
import { requestLocaleOrNull } from "@/lib/user-locale";

// Every mail the app sends goes through this module.
//
//   queueEmail()        the one way to send a mail: house template, outbox row, one inline attempt
//   sendSignInEmail()   the magic link and its code: sent at once, logged in the outbox, body never stored
//   processEmailOutbox  send what is due (inline flush, admin button, cron route)
//   runEmailJobs()      the background job: recover, expire, send, scrub, purge
//
// Outbox states: pending -> sending -> sent | failed, plus the ends that never send:
// expired, superseded, suppressed. A webhook can later turn sent into bounced or complained.
// A row is claimed with a conditional update before it is sent, so two flushers never send
// the same mail. The body is removed as soon as the mail has left (it may hold a code).

const globalForMail = globalThis as unknown as { __hmwMailWarned?: Set<string> };

function warnOnce(key: string, message: string) {
  const seen = (globalForMail.__hmwMailWarned ??= new Set<string>());
  if (seen.has(key)) return;
  seen.add(key);
  console.error(message);
}

// ---------------------------------------------------------------- configuration

/** resend: real provider. dev-log: local deployment without a key, nothing leaves. off: not configured. */
export function emailMode(): EmailMode {
  return resolveEmailMode({ hasKey: Boolean(process.env.RESEND_API_KEY), devEmail: devFlag("ALLOW_DEV_EMAIL") });
}

/** Public origin of the app for links in mail. AUTH_URL is read at run time, so a build never bakes in a wrong host. */
export function appBaseUrl(): string {
  const raw = process.env.AUTH_URL || process.env.NEXT_PUBLIC_APP_URL || "";
  try {
    const url = new URL(raw);
    return /^https?:$/.test(url.protocol) ? url.origin : "";
  } catch {
    return "";
  }
}

export function supportEmail(): string {
  return (process.env.SUPPORT_EMAIL || COMPANY.email).trim();
}

function mailFrom(): string {
  return process.env.EMAIL_FROM || "hackmywebsite.ai <no-reply@hackmywebsite.ai>";
}

function mailReplyTo(): string {
  return (process.env.EMAIL_REPLY_TO || supportEmail()).trim();
}

/** The fixed words of the house template in one locale (emails.layout.*). English is the template's own text. */
export function mailChrome(locale: Locale | null | undefined): MailChrome {
  if (!locale || locale === DEFAULT_LOCALE) return ENGLISH_CHROME;
  const { t } = i18nFor(locale, "emails.layout");
  return {
    lang: locale,
    about: t("about"),
    buttonHelp: t("buttonHelp"),
    // The company line names the place the way the site footer does in this language.
    place: i18nFor(locale, "footer.company").t("place"),
    contact: (brand) =>
      t("contact", {
        support: brand.supportEmail,
        where: brand.abuseUrl ? t("contactWhere", { email: brand.abuseEmail, url: brand.abuseUrl }) : brand.abuseEmail,
      }),
  };
}

function mailBrand(): MailBrand {
  const base = appBaseUrl();
  return {
    supportEmail: supportEmail(),
    abuseEmail: abuseEmail(),
    abuseUrl: base ? `${base}/abuse` : null,
    // public/email/mark.png, the favicon as an image a mail client can show. Without a known public
    // address the header shows the name alone.
    logoUrl: base ? `${base}/email/mark.png` : null,
    company: { name: COMPANY.name, kvk: COMPANY.kvk },
  };
}

// ---------------------------------------------------------------- transport

type Delivery =
  | { ok: true; providerId: string }
  | { ok: false; error: string; permanent: boolean; throttled: boolean; retryAfterMs: number | null; unconfigured: boolean };

type Envelope = { kind: string; to: string; subject: string; html: string; text: string; idempotencyKey: string };

async function deliver(message: Envelope): Promise<Delivery> {
  const mode = emailMode();
  if (mode === "off") {
    warnOnce("mail-off", "[email] No mail provider is configured (RESEND_API_KEY is empty). Mail stays queued.");
    return { ok: false, error: "Email provider is not configured", permanent: false, throttled: false, retryAfterMs: 5 * 60_000, unconfigured: true };
  }
  if (mode === "dev-log") {
    // Local deployment without a key: nothing leaves, and the body (it may hold a code) is not logged.
    console.log(`[email] dev delivery ${message.kind} -> ${maskAddress(message.to)}`);
    return { ok: true, providerId: "dev-log" };
  }

  const { Resend } = await import("resend");
  // The SDK reads RESEND_BASE_URL, which is how the test stack points it at a local stand-in.
  // That is honoured on a local deployment only: on a real host mail goes to Resend itself,
  // so a stray variable can never send sign-in links and codes to another server.
  const resend = new Resend(process.env.RESEND_API_KEY, isLocalDeployment() ? undefined : { baseUrl: "https://api.resend.com" });
  const payload = {
    from: mailFrom(),
    to: message.to,
    replyTo: mailReplyTo(),
    subject: message.subject,
    html: message.html,
    text: message.text,
    tags: [{ name: "kind", value: message.kind.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60) || "mail" }],
  };
  const send = (idempotencyKey: string) =>
    resend.emails.send(payload, { idempotencyKey, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });

  let result = await send(message.idempotencyKey);
  if (result.error?.name === "invalid_idempotent_request") {
    // The key was used with another payload (sender settings changed between attempts). Send it as a new request.
    result = await send(`${message.idempotencyKey}-${Date.now().toString(36)}`);
  }
  if (result.error) {
    const failure = classifySendError(result.error, result.headers?.["retry-after"] ?? null);
    const label = [result.error.name, result.error.statusCode].filter(Boolean).join(" ");
    return {
      ok: false,
      error: `${label ? `${label}: ` : ""}${result.error.message || "Provider error"}`.slice(0, 2000),
      permanent: failure.permanent,
      throttled: failure.throttled,
      retryAfterMs: failure.retryAfterMs,
      unconfigured: false,
    };
  }
  return { ok: true, providerId: result.data?.id || "resend" };
}

// ---------------------------------------------------------------- one row

type RowOutcome = "sent" | "pending" | "failed" | "expired" | "suppressed" | "skipped";
type AttemptResult = { outcome: RowOutcome; throttled: boolean };

const SCRUB = { html: "", text: SCRUBBED_TEXT } as const;

/** An address we do not mail: it bounced or complained before, or it is the shared demo account, which has no mailbox. */
async function isSuppressed(address: string): Promise<{ reason: string } | null> {
  if (isDemoEmail(address)) return { reason: "demo account" };
  return prisma.emailSuppression.findUnique({ where: { email: address.toLowerCase() }, select: { reason: true } });
}

/**
 * Claim one pending row and try to send it. Only the caller that wins the conditional
 * update sends; everyone else gets "skipped".
 */
async function attemptRow(row: EmailOutbox): Promise<AttemptResult> {
  const claimed = await prisma.emailOutbox.updateMany({
    where: { id: row.id, status: "pending", attempts: row.attempts },
    data: { status: "sending", lockedAt: new Date(), attempts: { increment: 1 } },
  });
  if (claimed.count !== 1) return { outcome: "skipped", throttled: false };
  const attempt = row.attempts + 1;
  const finish = (data: Prisma.EmailOutboxUpdateInput) =>
    prisma.emailOutbox.update({ where: { id: row.id }, data: { lockedAt: null, ...data } });

  try {
    const expiry = effectiveExpiry(row);
    if (expiry && expiry.getTime() <= Date.now()) {
      await finish({ status: "expired", attempts: row.attempts, nextAttemptAt: null, error: "Expired before it could be sent", ...SCRUB });
      return { outcome: "expired", throttled: false };
    }
    if (!row.html || row.text === SCRUBBED_TEXT) {
      await finish({ status: "failed", attempts: row.attempts, nextAttemptAt: null, error: "The body is no longer stored, so this mail cannot be sent again" });
      return { outcome: "failed", throttled: false };
    }
    const suppression = await isSuppressed(row.toAddress);
    if (suppression) {
      await finish({ status: "suppressed", attempts: row.attempts, nextAttemptAt: null, error: `Not sent: this address is suppressed (${suppression.reason})`, ...SCRUB });
      return { outcome: "suppressed", throttled: false };
    }

    const delivery = await deliver({
      kind: row.kind,
      to: row.toAddress,
      subject: row.subject,
      html: row.html,
      text: row.text,
      idempotencyKey: `hmw-${row.id}`,
    });

    if (delivery.ok) {
      // The body goes as soon as the mail has left: it may carry a code.
      await finish({ status: "sent", sentAt: new Date(), providerId: delivery.providerId, error: null, nextAttemptAt: null, ...SCRUB });
      return { outcome: "sent", throttled: false };
    }
    if (delivery.unconfigured) {
      // Not the mail's fault: do not spend an attempt on it.
      await finish({ status: "pending", attempts: row.attempts, error: delivery.error, nextAttemptAt: new Date(Date.now() + (delivery.retryAfterMs ?? 5 * 60_000)) });
      return { outcome: "pending", throttled: false };
    }
    if (delivery.permanent || attempt >= MAX_ATTEMPTS) {
      await finish({ status: "failed", error: delivery.error, nextAttemptAt: null });
      return { outcome: "failed", throttled: delivery.throttled };
    }
    const wait = Math.max(delivery.retryAfterMs ?? 0, backoffMs(attempt));
    await finish({ status: "pending", error: delivery.error, nextAttemptAt: new Date(Date.now() + wait) });
    return { outcome: "pending", throttled: delivery.throttled };
  } catch (error) {
    // Unexpected (database, bug). Release the claim so the next run can retry; the attempt stays counted.
    const message = error instanceof Error ? error.message : String(error);
    await prisma.emailOutbox
      .updateMany({
        where: { id: row.id, status: "sending" },
        data: {
          status: attempt >= MAX_ATTEMPTS ? "failed" : "pending",
          lockedAt: null,
          error: `Unexpected: ${message}`.slice(0, 2000),
          nextAttemptAt: attempt >= MAX_ATTEMPTS ? null : new Date(Date.now() + backoffMs(attempt)),
        },
      })
      .catch(() => undefined);
    console.error(`[email] attempt failed for ${row.kind} ${row.id}: ${message}`);
    return { outcome: attempt >= MAX_ATTEMPTS ? "failed" : "pending", throttled: false };
  }
}

/** Try one outbox row now. Returns where it ended up; "skipped" when it was not pending or someone else has it. */
export async function sendOutboxRow(id: string): Promise<RowOutcome> {
  const row = await prisma.emailOutbox.findUnique({ where: { id } });
  if (!row || row.status !== "pending") return "skipped";
  return (await attemptRow(row)).outcome;
}

/** Start an attempt without making the caller wait for the provider. The background job retries what fails. */
export function kickOutboxRow(id: string) {
  void sendOutboxRow(id).catch((error) => console.error("[email] background send", error instanceof Error ? error.message : error));
}

// ---------------------------------------------------------------- queue

export type QueueEmailInput = {
  kind: string;
  to: string;
  userId?: string | null;
  subject: string;
  title: string;
  /** Plain text, the template escapes. */
  paragraphs: string[];
  /** Shown prominently, scrubbed after sending. */
  code?: { label: string; value: string };
  /** App-relative or absolute. */
  cta?: { label: string; href: string };
  /** Never send after this moment. */
  expiresAt?: Date;
  /** A newer mail with this key replaces older unsent ones. */
  dedupeKey?: string;
  /** Default true: one inline attempt. */
  sendNow?: boolean;
  /**
   * Language of the template's fixed words (emails.layout.*). Pass the recipient's locale together with a
   * subject, title and paragraphs written in it. Left out: English, as for staff mail.
   */
  locale?: Locale | null;
};

export type QueueEmailResult = { id: string; status: "sent" | "pending" | "suppressed" };

/**
 * Queue one mail in the house template and, unless sendNow is false, make one attempt before returning.
 *
 * status "sent"        it left (or was written to the dev log on a local deployment)
 * status "pending"     it has not left yet: the background job retries with backoff until it expires
 * status "suppressed"  we do not mail this address: it bounced or complained before, or it is not a valid mailbox
 *
 * Never put a code in the subject or in a paragraph: only `code` is laid out as one, and nothing but the
 * body is scrubbed after sending.
 */
export async function queueEmail(input: QueueEmailInput): Promise<QueueEmailResult> {
  const kind = String(input.kind || "mail").slice(0, 60);
  const subject = clampSubject(input.subject);
  const to = normalizeAddress(input.to);
  const dedupeKey = input.dedupeKey ? String(input.dedupeKey).slice(0, 190) : null;
  const userId = input.userId ?? null;

  if (!to) {
    const refused = await prisma.emailOutbox.create({
      data: {
        userId,
        kind,
        toAddress: String(input.to ?? "").slice(0, 190),
        subject,
        ...SCRUB,
        status: "failed",
        error: "Not sent: the recipient is not a single valid mailbox",
        dedupeKey,
      },
    });
    return { id: refused.id, status: "suppressed" };
  }

  const suppression = await isSuppressed(to);
  if (suppression) {
    // Nothing is rendered or stored for an address we will not mail.
    const blocked = await prisma.emailOutbox.create({
      data: {
        userId,
        kind,
        toAddress: to,
        subject,
        ...SCRUB,
        status: "suppressed",
        error: `Not sent: this address is suppressed (${suppression.reason})`,
        dedupeKey,
      },
    });
    return { id: blocked.id, status: "suppressed" };
  }

  let cta: { label: string; href: string } | null = null;
  if (input.cta?.href) {
    // A web link of the app, or a mail link to one address (the call about a Deep report, deep-review.ts).
    const href = mailtoLink(input.cta.href) ?? absoluteUrl(appBaseUrl(), input.cta.href);
    if (href) cta = { label: String(input.cta.label || "Open").slice(0, 80), href };
    else warnOnce("mail-base", "[email] A mail link was dropped: set AUTH_URL to the public address of the app.");
  }
  const code = input.code?.value
    ? { label: String(input.code.label || "Code").slice(0, 80), value: String(input.code.value).slice(0, 80) }
    : null;
  const { html, text } = renderEmail({ title: input.title, paragraphs: input.paragraphs, code, cta }, mailBrand(), mailChrome(input.locale));

  const row = await prisma.emailOutbox.create({
    data: { userId, kind, toAddress: to, subject, html, text, status: "pending", expiresAt: input.expiresAt ?? null, dedupeKey },
  });

  if (dedupeKey) {
    // Only rows that are older than this one: two callers racing on the same key must not cancel each other.
    await prisma.emailOutbox.updateMany({
      where: {
        dedupeKey,
        status: "pending",
        OR: [{ createdAt: { lt: row.createdAt } }, { createdAt: row.createdAt, id: { lt: row.id } }],
      },
      data: { status: "superseded", lockedAt: null, nextAttemptAt: null, error: "Replaced by a newer mail", ...SCRUB },
    });
  }

  if (input.sendNow === false) return { id: row.id, status: "pending" };
  const outcome = (await attemptRow(row)).outcome;
  return { id: row.id, status: outcome === "sent" ? "sent" : outcome === "suppressed" ? "suppressed" : "pending" };
}

// ---------------------------------------------------------------- flush and background job

/**
 * Send what is due: pending rows whose next attempt time has come, mails that were never tried first.
 * Safe to call from several places at once. Returns counts for this call only.
 */
export async function processEmailOutbox(limit = 20) {
  const started = Date.now();
  const due = await prisma.emailOutbox.findMany({
    where: {
      status: "pending",
      attempts: { lt: MAX_ATTEMPTS },
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
    },
    // MySQL and MariaDB sort NULL first in ascending order: mails that were never tried go before retries.
    orderBy: [{ nextAttemptAt: "asc" }, { createdAt: "asc" }],
    take: Math.max(1, Math.min(100, Math.floor(limit) || 1)),
  });

  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const row of due) {
    // A caller is waiting, and the provider may be slow: leave the rest for the next run.
    if (Date.now() - started > 20_000) break;
    const result = await attemptRow(row);
    if (result.outcome === "sent") sent += 1;
    else if (result.outcome === "skipped") skipped += 1;
    else if (result.outcome === "pending" || result.outcome === "failed") failed += 1;
    if (result.throttled) break;
  }
  return { pending: due.length, sent, failed, skipped };
}

const FINAL_STATES = ["sent", "failed", "expired", "superseded", "suppressed", "bounced", "complained"];
const FAILED_BODY_DAYS = 7;

function retentionDays(): number {
  const value = Number(process.env.EMAIL_LOG_RETENTION_DAYS ?? 180);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 180;
}

/**
 * The mail job (scheduler name "email"). Safe to run twice at once and on two instances:
 * every step is a conditional update or goes through the row claim.
 */
export async function runEmailJobs() {
  const now = new Date();
  const stale = new Date(now.getTime() - CLAIM_STALE_MS);
  const orphaned = { status: "sending", OR: [{ lockedAt: null }, { lockedAt: { lt: stale } }] };

  // 1. Claims left behind by a crash. A sign-in mail has no stored body and is requested again by its user.
  const lost = await prisma.emailOutbox.updateMany({
    where: { ...orphaned, kind: SIGN_IN_KIND },
    data: { status: "failed", lockedAt: null, nextAttemptAt: null, error: "Interrupted while sending" },
  });
  const recovered = await prisma.emailOutbox.updateMany({
    where: orphaned,
    data: { status: "pending", lockedAt: null, nextAttemptAt: null, error: "Interrupted while sending, trying again" },
  });

  // 2. Mails whose moment has passed: a late code is worse than no code.
  let expired = (
    await prisma.emailOutbox.updateMany({
      where: { status: "pending", expiresAt: { lte: now } },
      data: { status: "expired", lockedAt: null, nextAttemptAt: null, error: "Expired before it could be sent", ...SCRUB },
    })
  ).count;
  for (const { kind, lifetimeMs } of legacyLifetimes()) {
    expired += (
      await prisma.emailOutbox.updateMany({
        where: { status: "pending", expiresAt: null, kind, createdAt: { lte: new Date(now.getTime() - lifetimeMs) } },
        data: { status: "expired", lockedAt: null, nextAttemptAt: null, error: "Expired before it could be sent", ...SCRUB },
      })
    ).count;
  }
  const exhausted = await prisma.emailOutbox.updateMany({
    where: { status: "pending", attempts: { gte: MAX_ATTEMPTS } },
    data: { status: "failed", lockedAt: null, nextAttemptAt: null },
  });

  // 3. Send what is due.
  const flush = await processEmailOutbox(50);

  // 4. No secret at rest: bodies of mails that left or can never leave, and what a sign-in leaves behind once it
  // is past its time: the link, the code and the session.
  const scrubbed = await prisma.emailOutbox.updateMany({
    where: {
      NOT: { html: "" },
      OR: [
        { status: { in: ["sent", "expired", "superseded", "suppressed", "bounced", "complained"] } },
        // A failed mail keeps its body for a while so an operator can retry it, but not past the life of what it carries.
        { status: "failed", createdAt: { lt: new Date(now.getTime() - FAILED_BODY_DAYS * 24 * 60 * 60_000) } },
        { status: "failed", expiresAt: { lte: now } },
      ],
    },
    data: SCRUB,
  });
  const tokens = await prisma.verificationToken.deleteMany({ where: { expires: { lt: now } } });
  // A code is dead long before: its row stays a little to count wrong codes and to keep a lock (sign-in-code.ts).
  const codes = await prisma.signInCode.deleteMany({
    where: { expiresAt: { lt: new Date(now.getTime() - (SIGN_IN_LINK_MINUTES + SIGN_IN_CODE_LOCK_MINUTES) * 60_000) } },
  });
  const sessions = await prisma.session.deleteMany({ where: { expires: { lt: now } } });

  // 5. The log itself does not grow forever.
  const days = retentionDays();
  const purged = days
    ? await prisma.emailOutbox.deleteMany({
        where: { status: { in: FINAL_STATES }, createdAt: { lt: new Date(now.getTime() - days * 24 * 60 * 60_000) } },
      })
    : { count: 0 };

  return {
    recovered: recovered.count + lost.count,
    expired,
    exhausted: exhausted.count,
    due: flush.pending,
    sent: flush.sent,
    failed: flush.failed,
    scrubbed: scrubbed.count,
    tokensPurged: tokens.count,
    codesPurged: codes.count,
    sessionsPurged: sessions.count,
    purged: purged.count,
  };
}

// ---------------------------------------------------------------- sign-in mail

function signInKey(address: string) {
  return `sign-in:${address}`.slice(0, 190);
}

export type SignInMailResult =
  | { status: "sent"; id: string }
  /** Accepted, but nothing was sent: this address already got its share of links. The caller answers as if it was sent. */
  | { status: "limited" }
  | { status: "suppressed"; reason: string }
  | { status: "failed"; id: string | null; error: string };

/**
 * Send the magic link and the code next to it. One attempt, no retry: the visitor is told at once and can
 * ask again. The outbox keeps a row for the operator and for the per-address limit, but never the link or the code.
 */
export async function sendSignInEmail(input: { to: string; url: string; code: string; expires: Date; locale?: Locale | null }): Promise<SignInMailResult> {
  const to = normalizeAddress(input.to);
  if (!to) return { status: "failed", id: null, error: "Not a valid mailbox" };

  const suppression = await isSuppressed(to);
  if (suppression) return { status: "suppressed", reason: suppression.reason };

  const dedupeKey = signInKey(to);
  const now = Date.now();
  const [recent, today] = await Promise.all([
    prisma.emailOutbox.count({
      where: { dedupeKey, kind: SIGN_IN_KIND, status: { in: ["sent", "sending"] }, createdAt: { gt: new Date(now - SIGN_IN_LIMITS.perAddress.windowMs) } },
    }),
    prisma.emailOutbox.count({
      where: { dedupeKey, kind: SIGN_IN_KIND, status: { in: ["sent", "sending"] }, createdAt: { gt: new Date(now - SIGN_IN_LIMITS.perAddressDaily.windowMs) } },
    }),
  ]);
  if (recent >= SIGN_IN_LIMITS.perAddress.limit || today >= SIGN_IN_LIMITS.perAddressDaily.limit) return { status: "limited" };

  const minutes = Math.max(1, Math.round((input.expires.getTime() - now) / 60_000)) || SIGN_IN_LINK_MINUTES;
  const user = await prisma.user.findUnique({ where: { email: to }, select: { id: true, locale: true } });
  // The account's language; for an address without an account (or without a choice) the language of the
  // request that asked for the link; else English.
  const locale = (isLocaleValue(user?.locale) ? user.locale : null) ?? input.locale ?? (await requestLocaleOrNull()) ?? DEFAULT_LOCALE;
  const { subject, content } = signInMail({ url: input.url, code: input.code, minutes, t: locale === DEFAULT_LOCALE ? undefined : i18nFor(locale, "emails.signIn").t });
  const row = await prisma.emailOutbox.create({
    data: {
      userId: user?.id ?? null,
      kind: SIGN_IN_KIND,
      toAddress: to,
      subject,
      ...SCRUB,
      status: "sending",
      attempts: 1,
      lockedAt: new Date(),
      expiresAt: input.expires,
      dedupeKey,
    },
  });

  let delivery: Delivery;
  try {
    const { html, text } = renderEmail(content, mailBrand(), mailChrome(locale));
    delivery = await deliver({ kind: SIGN_IN_KIND, to, subject, html, text, idempotencyKey: `hmw-${row.id}` });
  } catch (error) {
    delivery = { ok: false, error: error instanceof Error ? error.message : String(error), permanent: false, throttled: false, retryAfterMs: null, unconfigured: false };
  }

  if (delivery.ok) {
    await prisma.emailOutbox.update({ where: { id: row.id }, data: { status: "sent", sentAt: new Date(), providerId: delivery.providerId, lockedAt: null } });
    return { status: "sent", id: row.id };
  }
  await prisma.emailOutbox.update({ where: { id: row.id }, data: { status: "failed", error: delivery.error.slice(0, 2000), lockedAt: null } });
  return { status: "failed", id: row.id, error: delivery.error };
}

/**
 * Staff reset of the per-address limit (Q&A A9): the sign-in mails that count toward it
 * (left or leaving in the last 24 hours) stop counting, so the owner can ask for a link at
 * once. The rows stay in the outbox as the record of what was sent; only their limit key
 * is cleared. The limit per network address is not touched. Returns how many mails no
 * longer count.
 */
export async function resetSignInLimit(address: string): Promise<{ cleared: number }> {
  const to = normalizeAddress(address);
  if (!to) return { cleared: 0 };
  const result = await prisma.emailOutbox.updateMany({
    where: {
      dedupeKey: signInKey(to),
      kind: SIGN_IN_KIND,
      status: { in: ["sent", "sending"] },
      createdAt: { gt: new Date(Date.now() - SIGN_IN_LIMITS.perAddressDaily.windowMs) },
    },
    data: { dedupeKey: null },
  });
  return { cleared: result.count };
}

// ---------------------------------------------------------------- operator actions

export type RetryResult =
  | { status: "sent" | "pending"; id: string }
  | { status: "refused"; reason: "missing" | "state" | "body" | "expired" | "replaced" | "suppressed" };

/**
 * Retry a mail that did not leave, as a fresh row with its own attempts.
 * Refused when sending it again would be wrong: it already left, its code has expired,
 * a newer mail replaced it, or the address is suppressed.
 */
export async function retryOutboxRow(id: string): Promise<RetryResult> {
  const row = await prisma.emailOutbox.findUnique({ where: { id } });
  if (!row) return { status: "refused", reason: "missing" };
  if (row.status !== "failed" && row.status !== "pending") return { status: "refused", reason: "state" };
  if (!row.html || row.text === SCRUBBED_TEXT) return { status: "refused", reason: "body" };
  const expiry = effectiveExpiry(row);
  if (expiry && expiry.getTime() <= Date.now()) return { status: "refused", reason: "expired" };
  if (row.dedupeKey) {
    const newer = await prisma.emailOutbox.findFirst({
      where: { dedupeKey: row.dedupeKey, id: { not: row.id }, createdAt: { gte: row.createdAt } },
      select: { id: true },
    });
    if (newer) return { status: "refused", reason: "replaced" };
  }
  if (await isSuppressed(row.toAddress)) return { status: "refused", reason: "suppressed" };

  // Close the old row and open the new one together: the mail is never lost between the two,
  // and if two operators click at once only one of them gets to continue.
  const fresh = await prisma.$transaction(async (tx) => {
    const closed = await tx.emailOutbox.updateMany({
      where: { id: row.id, status: row.status, attempts: row.attempts },
      data: { status: "superseded", lockedAt: null, nextAttemptAt: null, error: `Retried by an operator. Earlier error: ${row.error || "none"}`.slice(0, 2000), ...SCRUB },
    });
    if (closed.count !== 1) return null;
    return tx.emailOutbox.create({
      data: {
        userId: row.userId,
        kind: row.kind,
        toAddress: row.toAddress,
        subject: row.subject,
        html: row.html,
        text: row.text,
        status: "pending",
        expiresAt: expiry,
        dedupeKey: row.dedupeKey,
      },
    });
  });
  if (!fresh) return { status: "refused", reason: "state" };
  const outcome = (await attemptRow(fresh)).outcome;
  return { status: outcome === "sent" ? "sent" : "pending", id: fresh.id };
}

// ---------------------------------------------------------------- provider feedback

export type DeliveryEvent = {
  type: "bounced" | "complained" | "failed";
  /** The provider's id for the mail (EmailOutbox.providerId). */
  providerId: string | null;
  /** Short human reason from the provider, if any. */
  detail?: string | null;
  /** False for a temporary bounce (full mailbox): recorded, but the address stays usable. */
  permanent?: boolean;
};

export type DeliveryEventResult = {
  /** The mail the event is about, or null when it is not one of ours. */
  row: Pick<EmailOutbox, "id" | "userId" | "kind" | "toAddress"> | null;
  /** True when this call changed the row. A repeated webhook returns false. */
  changed: boolean;
  /** The address that is now on the suppression list, if any. */
  suppressed: string | null;
};

/**
 * Record what the provider told us about a mail that had left: bounce, complaint or late failure.
 * Only a mail we sent ourselves counts, and only its own recipient can be suppressed.
 */
export async function recordDeliveryEvent(event: DeliveryEvent): Promise<DeliveryEventResult> {
  const row =
    event.providerId && event.providerId !== "dev-log" && event.providerId !== "resend"
      ? await prisma.emailOutbox.findFirst({
          where: { providerId: event.providerId },
          select: { id: true, userId: true, kind: true, toAddress: true },
        })
      : null;
  if (!row) return { row: null, changed: false, suppressed: null };

  const detail = (event.detail || "").replace(/\s+/g, " ").trim().slice(0, 500);
  const label = event.type === "bounced" ? "Bounced" : event.type === "complained" ? "Marked as unwanted by the recipient" : "The provider could not deliver it";
  const updated = await prisma.emailOutbox.updateMany({
    where: { id: row.id, status: { not: event.type } },
    data: { status: event.type, error: detail ? `${label}: ${detail}` : label, lockedAt: null, nextAttemptAt: null, ...SCRUB },
  });
  const changed = updated.count === 1;

  const suppress = event.type === "complained" || (event.type === "bounced" && event.permanent !== false);
  const address = suppress ? normalizeAddress(row.toAddress) : null;
  if (address) {
    const reason = event.type === "complained" ? "complaint" : "bounce";
    const facts = { outboxId: row.id, kind: row.kind, providerId: event.providerId, note: detail || null };
    await prisma.emailSuppression.upsert({
      where: { email: address },
      // A complaint outranks a bounce and is never downgraded.
      update: event.type === "complained" ? { reason, source: "resend", detail: facts } : {},
      create: { email: address, reason, source: "resend", detail: facts },
    });
    // Mail still waiting for this address will not be sent.
    await prisma.emailOutbox.updateMany({
      where: { status: "pending", toAddress: address },
      data: { status: "suppressed", lockedAt: null, nextAttemptAt: null, error: `Not sent: this address is suppressed (${reason})`, ...SCRUB },
    });
  }
  return { row, changed, suppressed: address };
}

export async function removeSuppression(email: string): Promise<boolean> {
  const address = normalizeAddress(email);
  if (!address) return false;
  const removed = await prisma.emailSuppression.deleteMany({ where: { email: address } });
  return removed.count > 0;
}
