import { createCipheriv, createHash, createPublicKey, randomBytes, randomUUID, publicEncrypt, constants } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { audit, customerActor } from "@/lib/audit";
import { DEMO_EMAIL } from "@/lib/demo-account-core";
import { devFlag, isLocalDeployment } from "@/lib/dev-flags";
import { SCRUBBED_TEXT } from "@/lib/email-core";
import { queueEmail } from "@/lib/email-sender";
import { notify } from "@/lib/notifications";
import { i18nFor, type I18n } from "@/i18n/mail";
import { intlLocale } from "@/i18n/config";
import { userLocale } from "@/lib/user-locale";
import {
  DELIVERY_CODE_TTL_MS,
  MAX_REISSUES_PER_HOUR,
  MAX_WRONG_CODES,
  NEW_KEY_MODULUS_BITS,
  REPORT_RETENTION_DAYS,
  bundleStorageKey,
  createDeliveryCode,
  normalizeDeliveryCode,
  createDeliveryId,
  deliveryCodeMatches,
  deriveDeliveryToken,
  hashDeliveryCode,
  hashDeliveryToken,
  reportStorageRoot,
  resolveDeliveryPepper,
  resolveStorageKey,
  validateReportKeyFields,
} from "@/lib/report-delivery";

// Sealed reports: the customer's report key, the encrypted bundle on disk and the
// 48-hour delivery code. The rules without a database live in report-delivery.ts.
//
// What this module never does: read a report. In production the worker uploads
// ciphertext and the portal stores it. The one place that builds a readable report on
// the web server is the demo path at the bottom, and it runs only under DEMO_MODE on a
// local deployment.

export { validateBundleUpload } from "@/lib/report-delivery";
export type { BundleEnvelope, BundleUploadResult } from "@/lib/report-delivery";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * Limits for the short transactions in this module. Each one is a handful of quick
 * statements, but on a busy server the default five seconds can pass while they wait
 * their turn, and a customer would see an error for a request that was fine.
 */
const TRANSACTION = { maxWait: 10_000, timeout: 20_000 } as const;

/**
 * A report is released only for a run that ended COMPLETE or PARTIAL. A run that
 * failed, was cancelled, was stopped by staff or ended inconclusive has no report,
 * whatever the scanner uploaded before it ended. Every way to a report checks this:
 * the run page card, a new code, and the unlock itself.
 */
export function runHasReport(status: string): boolean {
  return status === "COMPLETE" || status === "PARTIAL";
}

const OPEN_RUN: readonly string[] = ["PENDING_VERIFICATION", "QUEUED", "RUNNING", "REPORTING"];

// ------------------------------------------------------------- configuration

/** The pepper for code hashes and link tokens. Throws on a real host without one. */
export function deliveryPepper(): string {
  return resolveDeliveryPepper(process.env.DELIVERY_CODE_PEPPER, isLocalDeployment());
}

/** The fixed code of a local preview (ALLOW_DEV_EMAIL). Always null on a real host. */
export function localDeliveryCode(): string | null {
  if (!devFlag("ALLOW_DEV_EMAIL")) return null;
  return (process.env.DEV_DELIVERY_CODE || "").trim().toUpperCase() || null;
}

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function maskEmail(value: string | null | undefined) {
  const [name, domain] = String(value || "").split("@");
  if (!name || !domain) return "your account address";
  return `${name.slice(0, 1)}***@${domain}`;
}

/** "4 December 2026, 10:42 UTC": unambiguous for a customer in any time zone. */
export function formatUtc(date: Date) {
  const day = date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
  return `${day}, ${time} UTC`;
}

/** formatUtc in the reader's locale. English gives exactly formatUtc. */
export function formatUtcIn(date: Date, i18n: I18n) {
  if (i18n.locale === "en") return formatUtc(date);
  const intl = intlLocale(i18n.locale);
  const day = date.toLocaleDateString(intl, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const time = date.toLocaleTimeString(intl, { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
  return `${day}, ${time} UTC`;
}

// --------------------------------------------------------------- report keys

/** The key new reports are sealed to. Null when the customer has not set a passphrase. */
export async function activeReportKey(userId: string): Promise<{ keyId: string; publicKeySpki: string } | null> {
  return prisma.userKey.findFirst({
    where: { userId, revokedAt: null, encryptedPrivateKey: { not: null }, kdfSalt: { not: null }, kdfIters: { not: null } },
    orderBy: { createdAt: "desc" },
    select: { keyId: true, publicKeySpki: true },
  });
}

export type SaveReportKeyResult =
  | { ok: true; keyId: string; replaced: string | null; sealedRuns: number }
  | { ok: false; status: 400 | 409; error: string; keyId?: string };

/**
 * Register the key a browser made. The first key is simply stored. With `replace: true`
 * the current key is retired and the new one takes over (D21): reports sealed before
 * stay sealed to the old key, new runs are sealed to the new one.
 */
export async function saveReportKey(input: { user: { id: string; email: string | null }; body: unknown }): Promise<SaveReportKeyResult> {
  const fields = validateReportKeyFields(input.body);
  if (!fields.ok) return { ok: false, status: 400, error: fields.error };
  const replace = (input.body as { replace?: unknown }).replace === true;

  // The server cannot open the private half, but it can insist that the public half is
  // a real RSA key of the size we promise. A broken key would only show when sealing.
  try {
    const publicKey = createPublicKey({ key: fields.spki, format: "der", type: "spki" });
    const details = publicKey.asymmetricKeyDetails;
    if (publicKey.asymmetricKeyType !== "rsa" || !details?.modulusLength) throw new Error("not rsa");
    if (details.modulusLength < NEW_KEY_MODULUS_BITS || details.modulusLength > 4096) {
      return { ok: false, status: 400, error: "The report key must be RSA with at least 3072 bits. Reload the page and try again." };
    }
    if (details.publicExponent !== BigInt(65537)) throw new Error("exponent");
  } catch {
    return { ok: false, status: 400, error: "Invalid public key" };
  }

  const keyId = `rk_${randomBytes(12).toString("hex")}`;
  const saved = await prisma.$transaction(async (tx) => {
    // One key change per account at a time: two tabs cannot both become "the" key.
    await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${input.user.id} FOR UPDATE`;
    const active = await tx.userKey.findMany({
      where: { userId: input.user.id, revokedAt: null },
      orderBy: { createdAt: "desc" },
    });
    // A row without its locked private half (a leftover from before keys were made in
    // the browser) cannot open anything. It is retired, it does not block a real key.
    const current = active.find((key) => key.encryptedPrivateKey && key.kdfSalt && key.kdfIters) ?? null;
    if (current && !replace) return { conflict: current.keyId };
    if (active.length) {
      await tx.userKey.updateMany({ where: { userId: input.user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    await tx.userKey.create({
      data: {
        userId: input.user.id,
        keyId,
        publicKeySpki: fields.key.publicKeySpki,
        encryptedPrivateKey: fields.key.encryptedPrivateKey,
        kdfSalt: fields.key.kdfSalt,
        kdfIters: fields.key.kdfIters,
        rotatedFrom: current?.keyId ?? null,
      },
    });
    return { replaced: current?.keyId ?? null };
  }, TRANSACTION);
  if ("conflict" in saved) return { ok: false, status: 409, error: "already_configured", keyId: saved.conflict };

  await audit({
    actor: customerActor(input.user.email),
    action: saved.replaced ? "report_key.replace" : "report_key.create",
    target: `user:${input.user.id}`,
    userId: input.user.id,
    meta: saved.replaced ? { from: saved.replaced, to: keyId } : { keyId },
  });
  if (saved.replaced) {
    await notify({
      userId: input.user.id,
      kind: "report_key_replaced",
      key: "reportKeyReplaced",
      href: "/report-key",
      email: true,
    }).catch((error) => console.error("[report-key] notify", error));
  }

  let sealedRuns = 0;
  if (devFlag("DEMO_MODE")) {
    sealedRuns = await sealPendingRunsForUser(input.user.id).catch((error) => {
      console.error("[report-key] seal pending demo runs", error);
      return 0;
    });
  }
  return { ok: true, keyId, replaced: saved.replaced, sealedRuns };
}

// ------------------------------------------------------------ bundle storage

/** Write ciphertext for a new bundle. Returns what belongs in ReportBundle.storageKey: a file name, not a path. */
export async function writeBundleFile(bundleId: string, ciphertext: Buffer): Promise<{ storageKey: string }> {
  const root = reportStorageRoot();
  await fs.mkdir(root, { recursive: true });
  const storageKey = bundleStorageKey(bundleId);
  await fs.writeFile(resolveStorageKey(storageKey, root), ciphertext, { mode: 0o600, flag: "wx" });
  return { storageKey };
}

export async function removeBundleFile(storageKey: string) {
  try {
    await fs.unlink(resolveStorageKey(storageKey));
  } catch {
    // Already gone, or never written.
  }
}

/**
 * Read a bundle back and prove it is the one that was stored: same length, same SHA-256.
 * A damaged or truncated file is never handed to a customer as if it were their report.
 */
export async function readBundleCiphertext(bundle: { storageKey: string; sha256: string; bytes: number }): Promise<
  { ok: true; ciphertext: Buffer } | { ok: false; reason: "missing" | "damaged" }
> {
  let ciphertext: Buffer;
  try {
    ciphertext = await fs.readFile(resolveStorageKey(bundle.storageKey));
  } catch {
    return { ok: false, reason: "missing" };
  }
  if (ciphertext.length !== bundle.bytes) return { ok: false, reason: "damaged" };
  if (createHash("sha256").update(ciphertext).digest("hex") !== bundle.sha256) return { ok: false, reason: "damaged" };
  return { ok: true, ciphertext };
}

// ------------------------------------------------------- context from a report

export type ReportContextSourceResult =
  | {
    ok: true;
    body: {
      envelope: unknown;
      ciphertext: string;
      sha256: string;
      bytes: number;
      keyId: string;
      key: { keyId: string; publicKeySpki: string; encryptedPrivateKey: string; kdfSalt: string; kdfIters: number; retired: boolean } | null;
      run: { id: string; host: string; finishedAt: string | null };
    };
  }
  | { ok: false; status: 400 | 403 | 404 | 410; reason: "invalid" | "not_owner" | "no_report" | "wrong_code" | "damaged"; error: string };

/**
 * The sealed report of one of the customer's earlier tests on a domain, for the context block on
 * the new-test form.
 *
 * The customer types the pickup code from the email about that report and their passphrase. The
 * code is checked here against the delivery codes of the reports of that domain that are still
 * there (90 days after the run): the same code as on the delivery page, but it stays usable for
 * this as long as the report exists and it does not count as a download. The report is handed out
 * as ciphertext with the wrapped key of the key it was sealed to; the browser opens it locally with
 * the passphrase. The passphrase is never sent and nothing is decrypted here. Audit-logged.
 */
export async function reportContextSource(input: {
  user: { id: string; email: string | null };
  domainId: string;
  code: string;
  ip: string | null;
  userAgent: string | null;
}): Promise<ReportContextSourceResult> {
  const domainId = String(input.domainId || "").trim();
  const code = String(input.code || "").trim();
  const invalid = (error: string): ReportContextSourceResult => ({ ok: false, status: 400, reason: "invalid", error });
  if (!/^[a-z0-9]{8,64}$/i.test(domainId)) return invalid("Domain not found");
  if (!normalizeDeliveryCode(code)) return { ok: false, status: 400, reason: "wrong_code", error: "Enter the pickup code from the email about the report" };

  const domain = await prisma.domain.findFirst({ where: { id: domainId, userId: input.user.id }, select: { id: true, hostname: true } });
  if (!domain) return { ok: false, status: 404, reason: "not_owner", error: "This domain is not in your account" };

  // The reports of this domain that are still there: 90 days after the run, like retention.
  const cutoff = new Date(Date.now() - REPORT_RETENTION_DAYS * DAY);
  const runs = await prisma.run.findMany({
    where: {
      userId: input.user.id,
      domainId: domain.id,
      status: { in: ["COMPLETE", "PARTIAL"] },
      OR: [{ finishedAt: { gte: cutoff } }, { finishedAt: null, createdAt: { gte: cutoff } }],
    },
    orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
    select: { id: true, host: true, finishedAt: true, createdAt: true },
    take: 25,
  });
  type ReportRow = {
    run: (typeof runs)[number];
    bundle: { id: string; keyId: string; storageKey: string; sha256: string; bytes: number; envelope: unknown; createdAt: Date };
  };
  const reports: ReportRow[] = [];
  for (const run of runs) {
    const bundle = await prisma.reportBundle.findUnique({ where: { runId: run.id } });
    if (bundle && bundle.createdAt >= cutoff) reports.push({ run, bundle });
  }
  if (!reports.length) return { ok: false, status: 410, reason: "no_report", error: "There is no report of this domain within 90 days" };

  const pepper = deliveryPepper();
  let matched: ReportRow | null = null;
  for (const report of reports) {
    const codes = await prisma.deliveryCode.findMany({ where: { bundleId: report.bundle.id, userId: input.user.id }, select: { codeHmac: true } });
    if (codes.some((row) => deliveryCodeMatches(code, row.codeHmac, pepper))) {
      matched = report;
      break;
    }
  }
  if (!matched) return { ok: false, status: 403, reason: "wrong_code", error: "That pickup code is not correct" };

  const stored = await readBundleCiphertext(matched.bundle);
  if (!stored.ok) return { ok: false, status: 410, reason: "damaged", error: "The stored report could not be read" };

  let key: { keyId: string; publicKeySpki: string; encryptedPrivateKey: string; kdfSalt: string; kdfIters: number; retired: boolean } | null = null;
  const owned = await prisma.userKey.findFirst({ where: { keyId: matched.bundle.keyId, userId: input.user.id } });
  if (owned?.encryptedPrivateKey && owned.kdfSalt && owned.kdfIters) {
    key = {
      keyId: owned.keyId,
      publicKeySpki: owned.publicKeySpki,
      encryptedPrivateKey: owned.encryptedPrivateKey,
      kdfSalt: owned.kdfSalt,
      kdfIters: owned.kdfIters,
      retired: Boolean(owned.revokedAt),
    };
  }

  await audit({
    actor: customerActor(input.user.email),
    action: "report.context",
    target: `run:${matched.run.id}`,
    userId: input.user.id,
    meta: { keyId: matched.bundle.keyId, host: matched.run.host, via: "code", hasKey: Boolean(key) },
    ip: input.ip,
    userAgent: input.userAgent,
  }).catch((error) => console.error("[report-context] audit", error));

  return {
    ok: true,
    body: {
      envelope: matched.bundle.envelope,
      ciphertext: stored.ciphertext.toString("base64"),
      sha256: matched.bundle.sha256,
      bytes: matched.bundle.bytes,
      keyId: matched.bundle.keyId,
      key,
      run: { id: matched.run.id, host: matched.run.host, finishedAt: matched.run.finishedAt ? matched.run.finishedAt.toISOString() : null },
    },
  };
}

// ------------------------------------------------------------- delivery mail

/** What became of the mail with the code. "failed" means it could not even be queued. */
export type MailOutcome = "sent" | "pending" | "suppressed" | "failed" | "no-address";

/**
 * The one place a delivery code leaves the portal: by mail, through the mail module.
 * The mail carries the domain, the code, the link and the expiry. It never carries
 * findings or report content. queueEmail() removes the body from the outbox as soon as
 * the mail has left, and a newer code for the same report replaces an older unsent mail
 * (dedupeKey), so no code or link token stays at rest (D22).
 */
async function sendDeliveryMail(input: {
  userId: string;
  to: string | null;
  host: string;
  bundleId: string;
  code: string;
  token: string;
  expiresAt: Date;
  maxDownloads: number;
  reissue: boolean;
}): Promise<MailOutcome> {
  if (!input.to) return "no-address";
  const i18n = i18nFor(await userLocale(input.userId), "emails.reportReady");
  const { t } = i18n;
  const queued = await queueEmail({
    kind: "report_ready",
    to: input.to,
    userId: input.userId,
    locale: i18n.locale,
    subject: t(input.reissue ? "subjectReissue" : "subject", { host: input.host }),
    title: t(input.reissue ? "titleReissue" : "title"),
    paragraphs: [
      t("sealed", { host: input.host }),
      t("codeValid", { until: formatUtcIn(input.expiresAt, i18n), downloads: String(input.maxDownloads) }),
      t("needKey"),
      t("neverShare"),
    ],
    code: { label: t("codeLabel"), value: input.code },
    cta: { label: t("cta"), href: `/delivery/${input.token}` },
    expiresAt: input.expiresAt,
    dedupeKey: deliveryMailKey(input.bundleId),
    sendNow: true,
  });
  return queued.status;
}

/** One key per report: a newer delivery mail replaces an older one that has not left yet. */
function deliveryMailKey(bundleId: string) {
  return `delivery:${bundleId}`;
}

// ------------------------------------------------------------ delivery codes

type IssueOptions = {
  /** false: only when the bundle has no code yet. true: replace the current code. */
  force: boolean;
  /** Apply the customer's hourly limit. */
  limited: boolean;
};

export type IssueResult =
  | { status: "ok"; deliveryId: string; expiresAt: Date; mail: MailOutcome; runId: string; userId: string }
  | { status: "exists" }
  | { status: "missing" }
  | { status: "limited"; retryAt: Date }
  | { status: "review" };

/** New codes a customer asked for in the last hour. The first code of a report, issued when it was sealed, does not count. */
async function reissuesInLastHour(client: Pick<typeof prisma, "deliveryCode">, bundleId: string, now: Date) {
  const first = await client.deliveryCode.findFirst({ where: { bundleId }, orderBy: { createdAt: "asc" }, select: { id: true } });
  const recent = await client.deliveryCode.findMany({
    where: { bundleId, createdAt: { gt: new Date(now.getTime() - HOUR) } },
    orderBy: { createdAt: "asc" },
    select: { id: true, createdAt: true },
  });
  const reissues = recent.filter((row) => row.id !== first?.id);
  const retryAt = reissues.length >= MAX_REISSUES_PER_HOUR
    ? new Date(reissues[reissues.length - MAX_REISSUES_PER_HOUR].createdAt.getTime() + HOUR)
    : null;
  return { count: reissues.length, retryAt };
}

/**
 * Issue a 48-hour code for a bundle. One transaction holds a lock on the bundle, kills
 * every earlier code and creates the new one, so two requests at the same moment can
 * never leave two working codes or none. Only hashes are stored. The notification and
 * the mail go out after the commit: a mail problem does not undo the code, it is
 * reported in the result.
 */
async function issueDeliveryCode(bundleId: string, options: IssueOptions): Promise<IssueResult> {
  const pepper = deliveryPepper();
  // What never changes is read before the lock is taken, so the lock is held briefly.
  const bundle = await prisma.reportBundle.findUnique({
    where: { id: bundleId },
    select: { run: { select: { id: true, host: true, status: true, userId: true, user: { select: { email: true } } } } },
  });
  if (!bundle) return { status: "missing" };
  const { run } = bundle;
  // No code, for the owner or through staff, for a run that did not end with a report.
  if (!runHasReport(run.status)) return { status: "missing" };
  // Nor for a Deep report whose expert review has not released it yet (src/lib/deep-review.ts).
  const review = await prisma.runReview.findUnique({ where: { runId: run.id }, select: { status: true } });
  if (review && review.status !== "released") return { status: "review" };

  const issued = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM \`ReportBundle\` WHERE id = ${bundleId} FOR UPDATE`;
    if (locked.length === 0) return { status: "missing" as const };
    const now = new Date();
    const first = await tx.deliveryCode.findFirst({ where: { bundleId }, select: { id: true } });
    if (first && !options.force) return { status: "exists" as const };
    if (first && options.limited) {
      const used = await reissuesInLastHour(tx, bundleId, now);
      if (used.retryAt) return { status: "limited" as const, retryAt: used.retryAt };
    }
    await tx.deliveryCode.updateMany({ where: { bundleId, lockedAt: null }, data: { lockedAt: now } });

    const id = createDeliveryId();
    const code = createDeliveryCode({ devCode: localDeliveryCode() });
    const token = deriveDeliveryToken(id, pepper);
    const expiresAt = new Date(now.getTime() + DELIVERY_CODE_TTL_MS);
    const row = await tx.deliveryCode.create({
      data: {
        id,
        bundleId,
        userId: run.userId,
        codeHmac: hashDeliveryCode(code, pepper),
        tokenHash: hashDeliveryToken(token),
        expiresAt,
      },
    });
    return { status: "ok" as const, id, code, token, expiresAt, maxDownloads: row.maxDownloads, reissue: Boolean(first) };
  }, TRANSACTION);
  if (issued.status !== "ok") return issued;

  // The notification points at the run page. The link with the token is never stored (D22):
  // the run page derives it again for the signed-in owner.
  await notify({
    userId: run.userId,
    kind: "report_ready",
    key: issued.reissue ? "reportReissued" : "reportReady",
    params: { host: run.host, runId: run.id },
    href: `/assessments/${run.id}`,
  }).catch((error) => console.error("[delivery] notify", error));

  const mail = await sendDeliveryMail({
    userId: run.userId,
    to: run.user.email,
    host: run.host,
    bundleId,
    code: issued.code,
    token: issued.token,
    expiresAt: issued.expiresAt,
    maxDownloads: issued.maxDownloads,
    reissue: issued.reissue,
  }).catch((error): MailOutcome => {
    console.error("[delivery] mail", error instanceof Error ? error.message : error);
    return "failed";
  });
  return { status: "ok", deliveryId: issued.id, expiresAt: issued.expiresAt, mail, runId: run.id, userId: run.userId };
}

/** The first code of a sealed bundle. Does nothing when the bundle already has one. */
export async function createDeliveryForBundle(bundleId: string) {
  const result = await issueDeliveryCode(bundleId, { force: false, limited: false });
  return { ...result, token: null };
}

export type ReissueResult = { status: "ok"; mail: MailOutcome } | { status: "missing" } | { status: "limited"; retryAt: Date };

/** "Email me a new code" by the signed-in owner. Rate limited, kills the old code, audited. */
export async function reissueDeliveryForOwner(input: { runId: string; userId: string; email: string | null }): Promise<ReissueResult> {
  const bundle = await prisma.reportBundle.findFirst({
    where: { runId: input.runId, run: { userId: input.userId } },
    select: { id: true },
  });
  if (!bundle) return { status: "missing" };
  const result = await issueDeliveryCode(bundle.id, { force: true, limited: true });
  if (result.status === "limited") return result;
  if (result.status !== "ok") return { status: "missing" };
  await audit({
    actor: customerActor(input.email),
    action: "delivery.reissue",
    target: `run:${input.runId}`,
    userId: input.userId,
    meta: { bundleId: bundle.id, mail: result.mail },
  });
  return { status: "ok", mail: result.mail };
}

/**
 * Support path (D27): staff can send the owner a new code, nothing more. The code is
 * mailed to the account address only; staff never see it. Always audited.
 */
export async function reissueDeliveryAsStaff(input: { runId: string; actor: string }): Promise<{ status: "ok" | "missing" }> {
  const bundle = await prisma.reportBundle.findUnique({
    where: { runId: input.runId },
    select: { id: true, run: { select: { userId: true } } },
  });
  if (!bundle) return { status: "missing" };
  const result = await issueDeliveryCode(bundle.id, { force: true, limited: false });
  if (result.status !== "ok") return { status: "missing" };
  await audit({
    actor: input.actor,
    action: "delivery.reissue.staff",
    target: `run:${input.runId}`,
    userId: bundle.run.userId,
    meta: { bundleId: bundle.id, mail: result.mail },
  });
  return { status: "ok" };
}

// ------------------------------------------------------------------ withdrawal

/**
 * Take the report of a run away for good: its delivery codes, the bundle row and the
 * stored ciphertext. For a run that did not end with a report after the scanner had
 * already uploaded one (failed, cancelled, inconclusive, stopped by staff), and for a
 * finished run whose authorization proves invalid.
 *
 * The audit row report.withdraw, with the reason, is written in the same transaction
 * as the removal: a report never disappears without its row. Safe to call twice and for
 * a run that has no bundle: both answer { withdrawn: false } and change nothing.
 * It does not tell the customer. The caller knows why the run ended and says so.
 */
export async function withdrawReportForRun(input: { runId: string; reason: string; actor: string }): Promise<{ withdrawn: boolean }> {
  const bundle = await prisma.reportBundle.findUnique({
    where: { runId: input.runId },
    select: { id: true, storageKey: true, sha256: true, bytes: true, run: { select: { userId: true, status: true } } },
  });
  if (!bundle) return { withdrawn: false };

  const removed = await prisma.$transaction(async (tx) => {
    // Two callers at once: the second finds the row gone and reports that it did nothing.
    const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM \`ReportBundle\` WHERE id = ${bundle.id} FOR UPDATE`;
    if (locked.length === 0) return false;
    const codes = await tx.deliveryCode.deleteMany({ where: { bundleId: bundle.id } });
    await tx.reportBundle.delete({ where: { id: bundle.id } });
    // An expert review that waits for this report has nothing left to release (src/lib/deep-review.ts).
    await tx.runReview.updateMany({ where: { runId: input.runId, status: "waiting" }, data: { status: "withdrawn" } });
    await audit({
      tx,
      actor: input.actor,
      action: "report.withdraw",
      target: `run:${input.runId}`,
      userId: bundle.run.userId,
      meta: {
        reason: String(input.reason || "").slice(0, 500),
        runStatus: bundle.run.status,
        bundleId: bundle.id,
        sha256: bundle.sha256,
        bytes: bundle.bytes,
        deliveryCodes: codes.count,
      },
    });
    return true;
  }, TRANSACTION);
  if (!removed) return { withdrawn: false };

  // After the commit: a file without a row can be opened by nobody (and the retention
  // job reports it should the removal fail). A row without a file would be a broken report.
  await removeBundleFile(bundle.storageKey);
  // A delivery mail that has not left yet would carry a code that no longer exists.
  await prisma.emailOutbox
    .updateMany({
      where: { dedupeKey: deliveryMailKey(bundle.id), status: "pending" },
      data: { status: "superseded", lockedAt: null, nextAttemptAt: null, error: "The report was withdrawn", html: "", text: SCRUBBED_TEXT },
    })
    .catch((error) => console.error("[withdraw] unsent delivery mail", error instanceof Error ? error.message : error));
  return { withdrawn: true };
}

// --------------------------------------------------------------------- unlock

export type UnlockBody = {
  report: { host: string; createdAt: string };
  envelope: unknown;
  /** Base64 of the stored ciphertext. */
  ciphertext: string;
  /** SHA-256 of the ciphertext, verified against the stored bundle on this read. */
  sha256: string;
  bytes: number;
  /** The report key this bundle was sealed to. */
  keyId: string;
  /** The passphrase-wrapped private key. Only for the signed-in owner of the run, otherwise null (D20). */
  key: { keyId: string; publicKeySpki: string; encryptedPrivateKey: string; kdfSalt: string; kdfIters: number; retired: boolean } | null;
  delivery: { expiresAt: string; downloads: number; maxDownloads: number };
};

/**
 * Why a delivery was refused. The delivery page shows the reason in the visitor's language (the texts of
 * delivery.problem for a link or a code that does not work, src/components/delivery-unlock.tsx); `error` is English.
 */
export type UnlockRefusal = "empty" | "unknown" | "replaced" | "locked" | "expired" | "used" | "wrong" | "damaged";

export type UnlockResult = { ok: true; body: UnlockBody } | { ok: false; status: 400 | 401 | 404 | 410 | 423; reason: UnlockRefusal; error: string };

const UNLOCK_ERRORS = {
  replaced: { status: 423, error: "This delivery code is locked" },
  locked: { status: 423, error: "This delivery code is locked" },
  expired: { status: 410, error: "This delivery code has expired" },
  used: { status: 410, error: "This delivery code has reached its download limit" },
} as const;

/**
 * Exchange link and code for the ciphertext.
 *
 * One correct code is one unlock, whatever happens with the passphrase afterwards:
 * the browser keeps the ciphertext and retries locally. Both counters move with a
 * single conditional UPDATE each, so requests that arrive together cannot lose a
 * wrong attempt or squeeze in a sixth unlock. Nothing is counted when the stored
 * bundle is missing or fails its hash.
 */
export async function unlockDelivery(input: {
  token: string;
  code: string;
  viewerUserId: string | null;
  ip: string | null;
  userAgent: string | null;
}): Promise<UnlockResult> {
  const refuse = (reason: keyof typeof UNLOCK_ERRORS): UnlockResult => ({ ok: false, reason, ...UNLOCK_ERRORS[reason] });
  const code = String(input.code || "").trim();
  if (!code) return { ok: false, status: 400, reason: "empty", error: "Enter the delivery code" };

  const delivery = await prisma.deliveryCode.findUnique({
    where: { tokenHash: hashDeliveryToken(input.token) },
    include: { bundle: { include: { run: { select: { id: true, host: true, status: true, userId: true } } } } },
  });
  if (!delivery) return { ok: false, status: 404, reason: "unknown", error: "This delivery link is not valid" };
  // Before anything about the code: a run that did not end with a report has none to hand out.
  if (!runHasReport(delivery.bundle.run.status)) return { ok: false, status: 410, reason: "unknown", error: "This report is not available" };
  // A newer code locks the ones before it.
  if (delivery.lockedAt) return refuse(delivery.attempts >= MAX_WRONG_CODES ? "locked" : "replaced");
  if (delivery.expiresAt <= new Date()) return refuse("expired");
  if (delivery.downloads >= delivery.maxDownloads) return refuse("used");

  const meta = { ip: input.ip, userAgent: input.userAgent ? input.userAgent.slice(0, 190) : null };
  const { bundle } = delivery;

  if (!deliveryCodeMatches(code, delivery.codeHmac, deliveryPepper())) {
    const counted = await prisma.deliveryCode.updateMany({
      where: { id: delivery.id, lockedAt: null, attempts: { lt: MAX_WRONG_CODES } },
      data: { attempts: { increment: 1 } },
    });
    if (counted.count === 0) return refuse("locked");
    const locked = await prisma.deliveryCode.updateMany({
      where: { id: delivery.id, lockedAt: null, attempts: { gte: MAX_WRONG_CODES } },
      data: { lockedAt: new Date() },
    });
    await prisma.deliveryEvent.create({ data: { deliveryId: delivery.id, kind: "wrong_code", ...meta } });
    if (locked.count === 1) {
      await prisma.deliveryEvent.create({ data: { deliveryId: delivery.id, kind: "locked", ...meta } });
      // Once per lock (the conditional update above succeeds for one request only), in the
      // portal and by mail: the owner may not be looking at the portal when somebody else
      // is trying codes on their link.
      await notify({
        userId: bundle.run.userId,
        kind: "delivery_locked",
        key: "deliveryLocked",
        params: { host: bundle.run.host, attempts: String(MAX_WRONG_CODES) },
        href: `/assessments/${bundle.run.id}`,
        email: true,
      }).catch((error) => console.error("[delivery] notify lock", error));
    }
    return { ok: false, status: 401, reason: "wrong", error: "That delivery code is not correct" };
  }

  const stored = await readBundleCiphertext(bundle);
  if (!stored.ok) {
    await prisma.deliveryEvent.create({ data: { deliveryId: delivery.id, kind: `bundle_${stored.reason}`, ...meta } });
    await audit({
      actor: "system",
      action: "bundle.integrity_failed",
      target: `run:${bundle.run.id}`,
      userId: bundle.run.userId,
      meta: { bundleId: bundle.id, reason: stored.reason },
      ...meta,
    }).catch((error) => console.error("[delivery] audit", error));
    console.error(`[delivery] bundle ${bundle.id} is ${stored.reason}`);
    return {
      ok: false,
      status: 410,
      reason: "damaged",
      // The delivery page shows the tested site, not a run id: that is what support can be told.
      error:
        stored.reason === "missing"
          ? `The encrypted bundle is not available. Nothing was used up. Contact support and name the tested site, ${bundle.run.host}.`
          : `The stored bundle failed its integrity check and was not sent. Nothing was used up. Contact support and name the tested site, ${bundle.run.host}.`,
    };
  }

  // Everything that can fail is done before the unlock is counted.
  let key: UnlockBody["key"] = null;
  if (input.viewerUserId && input.viewerUserId === bundle.run.userId) {
    const owned = await prisma.userKey.findFirst({ where: { keyId: bundle.keyId, userId: input.viewerUserId } });
    if (owned?.encryptedPrivateKey && owned.kdfSalt && owned.kdfIters) {
      key = {
        keyId: owned.keyId,
        publicKeySpki: owned.publicKeySpki,
        encryptedPrivateKey: owned.encryptedPrivateKey,
        kdfSalt: owned.kdfSalt,
        kdfIters: owned.kdfIters,
        retired: Boolean(owned.revokedAt),
      };
    }
  }

  const now = new Date();
  const counted = await prisma.$transaction(async (tx) => {
    const updated = await tx.deliveryCode.updateMany({
      where: { id: delivery.id, lockedAt: null, expiresAt: { gt: now }, downloads: { lt: delivery.maxDownloads } },
      data: { downloads: { increment: 1 }, lastUsedAt: now, ...meta },
    });
    if (updated.count !== 1) return null;
    await tx.deliveryEvent.create({ data: { deliveryId: delivery.id, kind: "unlock", ...meta } });
    return tx.deliveryCode.findUniqueOrThrow({ where: { id: delivery.id }, select: { downloads: true, maxDownloads: true, expiresAt: true } });
  }, TRANSACTION);
  if (!counted) {
    // Lost a race with another request: say why, from the row as it is now.
    const current = await prisma.deliveryCode.findUnique({ where: { id: delivery.id } });
    if (!current || current.lockedAt) return refuse("locked");
    if (current.expiresAt <= new Date()) return refuse("expired");
    return refuse("used");
  }

  return {
    ok: true,
    body: {
      report: { host: bundle.run.host, createdAt: bundle.createdAt.toISOString() },
      envelope: bundle.envelope,
      ciphertext: stored.ciphertext.toString("base64"),
      sha256: bundle.sha256,
      bytes: bundle.bytes,
      keyId: bundle.keyId,
      key,
      delivery: {
        expiresAt: counted.expiresAt.toISOString(),
        downloads: counted.downloads,
        maxDownloads: counted.maxDownloads,
      },
    },
  };
}

// ------------------------------------------------- state for the run page card

export type DeliveryState = "active" | "expired" | "used" | "locked";

/** What the outbox says about the mail that carried the current code. */
export type MailStatus = "sent" | "pending" | "failed" | "bounced" | "suppressed" | "unknown";

function mailStatus(outbox: string | null | undefined): MailStatus {
  if (outbox === "sent") return "sent";
  if (outbox === "pending" || outbox === "sending") return "pending";
  if (outbox === "bounced" || outbox === "complained") return "bounced";
  if (outbox === "suppressed") return "suppressed";
  if (outbox === "failed" || outbox === "expired") return "failed";
  return "unknown";
}

export type FinalReportState = {
  run: { id: string; host: string; status: string };
  /**
   * Where the run stands for its report: "open" while it is queued or being worked on,
   * "report" once it ended COMPLETE or PARTIAL, "none" after any other ending.
   * `bundle` and `delivery` are only ever set under "report".
   */
  ending: "open" | "report" | "none";
  /** When staff withdrew the report of a finished run. Null when that never happened. */
  withdrawnAt: Date | null;
  /** The customer has a key that new reports can be sealed to. */
  hasActiveKey: boolean;
  /** DEMO_MODE on a local deployment: the web server itself can seal a finished run. */
  demo: boolean;
  /** The fixed code of a local preview. Null on a real host. */
  localCode: string | null;
  bundle: null | {
    id: string;
    keyId: string;
    sha256: string;
    bytes: number;
    createdAt: Date;
    /** The bundle is sealed to a key that has since been replaced. */
    keyRetired: boolean;
  };
  delivery: null | {
    state: DeliveryState;
    createdAt: Date;
    expiresAt: Date;
    lockedAt: Date | null;
    downloads: number;
    maxDownloads: number;
    attempts: number;
    /** /delivery/<token> for the signed-in owner, derived, never stored. Null for a code whose link cannot be derived. */
    link: string | null;
    mail: { status: MailStatus; to: string };
  };
  reissue: { allowed: boolean; retryAt: Date | null; limit: number };
};

/** Everything the "Final report" card shows, for the owner of the run. Null when the run is not theirs. */
export async function finalReportState(runId: string, userId: string): Promise<FinalReportState | null> {
  const run = await prisma.run.findFirst({
    where: { id: runId, userId },
    select: { id: true, host: true, status: true, user: { select: { email: true } }, bundle: true },
  });
  if (!run) return null;
  const active = await activeReportKey(userId);
  const ending: FinalReportState["ending"] = runHasReport(run.status) ? "report" : OPEN_RUN.includes(run.status) ? "open" : "none";
  const base = {
    run: { id: run.id, host: run.host, status: run.status as string },
    ending,
    withdrawnAt: null as Date | null,
    hasActiveKey: Boolean(active),
    demo: devFlag("DEMO_MODE"),
    localCode: localDeliveryCode(),
  };
  // A bundle row under a run that did not end with a report is never shown or offered,
  // even if it lingers: the card says the run has no report.
  if (!run.bundle || ending !== "report") {
    let withdrawnAt: Date | null = null;
    if (ending === "report") {
      const withdrawal = await prisma.auditLog.findFirst({
        where: { action: "report.withdraw", target: `run:${run.id}` },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });
      withdrawnAt = withdrawal?.createdAt ?? null;
    }
    return { ...base, withdrawnAt, bundle: null, delivery: null, reissue: { allowed: false, retryAt: null, limit: MAX_REISSUES_PER_HOUR } };
  }

  const bundle = run.bundle;
  const now = new Date();
  const [key, latest, used] = await Promise.all([
    prisma.userKey.findUnique({ where: { keyId: bundle.keyId }, select: { revokedAt: true } }),
    prisma.deliveryCode.findFirst({ where: { bundleId: bundle.id }, orderBy: { createdAt: "desc" } }),
    reissuesInLastHour(prisma, bundle.id, now),
  ]);

  let delivery: FinalReportState["delivery"] = null;
  if (latest) {
    const state: DeliveryState = latest.lockedAt
      ? "locked"
      : latest.expiresAt <= now
        ? "expired"
        : latest.downloads >= latest.maxDownloads
          ? "used"
          : "active";
    let link: string | null = null;
    if (state === "active") {
      try {
        const token = deriveDeliveryToken(latest.id, deliveryPepper());
        if (hashDeliveryToken(token) === latest.tokenHash) link = `/delivery/${token}`;
      } catch (error) {
        // No pepper on this host: the page still renders, without a link it cannot derive.
        console.error("[delivery] link", error instanceof Error ? error.message : error);
      }
    }
    // The newest mail for this report that was queued for this code.
    const mailRow = await prisma.emailOutbox.findFirst({
      where: {
        kind: "report_ready",
        dedupeKey: deliveryMailKey(bundle.id),
        createdAt: { gte: new Date(latest.createdAt.getTime() - 5_000) },
      },
      orderBy: { createdAt: "desc" },
      select: { status: true, toAddress: true },
    });
    const status = mailStatus(mailRow?.status);
    delivery = {
      state,
      createdAt: latest.createdAt,
      expiresAt: latest.expiresAt,
      lockedAt: latest.lockedAt,
      downloads: latest.downloads,
      maxDownloads: latest.maxDownloads,
      attempts: latest.attempts,
      link,
      mail: { status, to: maskEmail(mailRow?.toAddress ?? run.user.email) },
    };
  }

  return {
    ...base,
    bundle: {
      id: bundle.id,
      keyId: bundle.keyId,
      sha256: bundle.sha256,
      bytes: bundle.bytes,
      createdAt: bundle.createdAt,
      keyRetired: Boolean(key?.revokedAt),
    },
    delivery,
    reissue: { allowed: !used.retryAt, retryAt: used.retryAt, limit: MAX_REISSUES_PER_HOUR },
  };
}

// ------------------------------------------------------------------ retention

export type RetentionResult = {
  purgedCodes: number;
  /** Sealed reports removed because their run ended more than 90 days ago. */
  purgedReports: number;
  /** Ciphertext files that went with those reports. */
  purgedReportFiles: number;
  /** Runs, and briefing rows, whose stored findings were cleared after 90 days. */
  clearedFindings: number;
  /** Runs whose stored coverage was cleared. */
  clearedCoverage: number;
  /** Runs and orders whose stored report context (taken from a previous report) was cleared. */
  clearedContext: number;
  fixedNotifications: number;
  /** Files in the storage directory that no bundle row points at. Reported, never deleted. */
  orphanFiles: { count: number; sample: string[] };
  /** Bundle rows whose ciphertext file is gone. Reported, never deleted. */
  missingFiles: { count: number; sample: string[] };
};

const CODE_RETENTION_DAYS = 90;
// The portal and the data processing agreement say the sealed report and its findings stay 90 days
// after the test (REPORT_RETENTION_DAYS). This is the job that keeps that promise: report, ciphertext
// and findings go.

/**
 * The retention job (scheduler name "retention"). Safe to run twice at once: every
 * step is a plain idempotent delete or update.
 *
 * It removes what has no use any more: delivery codes that expired or were locked more
 * than 90 days ago, with their access events, notification links from before tokens
 * stopped being stored, and the sealed report with its ciphertext and stored findings
 * 90 days after the run ended (as the portal and the data processing agreement say).
 * A deletion request removes a report sooner. Mail bodies are scrubbed by the mail
 * module's own job. The test of the shared demo account (src/lib/demo-account.ts) is nobody's
 * data and keeps its findings.
 *
 * Files without a row, and rows without a file, are reported so a person can look.
 */
export async function runRetention(): Promise<RetentionResult> {
  const now = Date.now();

  let purgedCodes = 0;
  const cutoff = new Date(now - CODE_RETENTION_DAYS * DAY);
  for (let round = 0; round < 20; round++) {
    const stale = await prisma.deliveryCode.findMany({
      where: { OR: [{ expiresAt: { lt: cutoff } }, { lockedAt: { lt: cutoff } }] },
      select: { id: true },
      take: 500,
    });
    if (stale.length === 0) break;
    const removed = await prisma.deliveryCode.deleteMany({ where: { id: { in: stale.map((row) => row.id) } } });
    purgedCodes += removed.count;
    if (stale.length < 500) break;
  }

  // The sealed report, its ciphertext and the stored findings go 90 days after the run ended.
  let purgedReports = 0;
  let purgedReportFiles = 0;
  let clearedFindings = 0;
  let clearedCoverage = 0;
  let clearedContext = 0;
  const reportCutoff = new Date(now - REPORT_RETENTION_DAYS * DAY);
  const bundleRoot = reportStorageRoot();
  for (let round = 0; round < 20; round++) {
    const stale = await prisma.reportBundle.findMany({
      where: { createdAt: { lt: reportCutoff } },
      select: { id: true, storageKey: true },
      take: 200,
    });
    if (stale.length === 0) break;
    for (const bundle of stale) {
      try {
        await fs.rm(resolveStorageKey(bundle.storageKey, bundleRoot), { force: true });
        purgedReportFiles += 1;
      } catch (error) {
        console.warn(`[retention] could not remove the sealed report file of ${bundle.id}:`, error instanceof Error ? error.message : error);
      }
    }
    const removed = await prisma.reportBundle.deleteMany({ where: { id: { in: stale.map((row) => row.id) } } });
    purgedReports += removed.count;
    if (stale.length < 200) break;
  }
  const demo = await prisma.user.findUnique({ where: { email: DEMO_EMAIL }, select: { id: true } });
  const endedRun = { finishedAt: { lt: reportCutoff }, ...(demo ? { userId: { not: demo.id } } : {}) };
  const cleared = await prisma.run.updateMany({
    where: { ...endedRun, findings: { not: Prisma.DbNull } },
    data: { findings: Prisma.DbNull },
  });
  clearedFindings += cleared.count;
  // The context the customer could preview on the new-test form (tested areas and tested notes,
  // stored inside coverage) is the same data as the findings list: it goes with them at 90 days.
  const clearedCov = await prisma.run.updateMany({
    where: { ...endedRun, coverage: { not: Prisma.DbNull } },
    data: { coverage: Prisma.DbNull },
  });
  clearedCoverage += clearedCov.count;
  // The context the customer took from a previous report is handed to the worker on the claim and
  // dropped then; this is the belt for anything that never got claimed, and for old orders.
  const clearedCtx = await prisma.run.updateMany({
    where: { ...endedRun, reportContext: { not: Prisma.DbNull } },
    data: { reportContext: Prisma.DbNull },
  });
  const clearedOrderCtx = await prisma.testOrder.updateMany({
    where: { createdAt: { lt: reportCutoff }, reportContext: { not: Prisma.DbNull } },
    data: { reportContext: Prisma.DbNull },
  });
  clearedContext += clearedCtx.count + clearedOrderCtx.count;
  const oldRuns = await prisma.run.findMany({ where: endedRun, select: { id: true } });
  if (oldRuns.length) {
    await prisma.runBriefing.updateMany({
      where: { runId: { in: oldRuns.map((run) => run.id) }, findings: { not: Prisma.DbNull } },
      data: { findings: Prisma.DbNull },
    });
  }

  // Notifications written before D22 hold the delivery link itself. Point them at the run page.
  let fixedNotifications = 0;
  const legacy = await prisma.notification.findMany({
    where: { kind: "report_ready", href: { startsWith: "/delivery/" } },
    select: { id: true, body: true },
    take: 1000,
  });
  for (const row of legacy) {
    const runId = row.body?.match(/\bRun ([a-z0-9]{10,40}) is sealed\b/)?.[1];
    await prisma.notification.updateMany({
      where: { id: row.id, href: { startsWith: "/delivery/" } },
      data: { href: runId ? `/assessments/${runId}` : "/assessments" },
    });
    fixedNotifications += 1;
  }

  const root = reportStorageRoot();
  let files: string[] = [];
  try {
    files = (await fs.readdir(root)).filter((name) => name.endsWith(".bin"));
  } catch {
    files = [];
  }
  const onDisk = new Set(files);
  const bundles = await prisma.reportBundle.findMany({ select: { id: true, storageKey: true } });
  const known = new Set<string>();
  const missing: string[] = [];
  for (const bundle of bundles) {
    let resolved: string;
    try {
      resolved = resolveStorageKey(bundle.storageKey, root);
    } catch {
      missing.push(bundle.id);
      continue;
    }
    known.add(path.basename(resolved));
    if (!onDisk.has(path.basename(resolved))) {
      // Not in this directory listing: an older absolute path may still be valid elsewhere under the root.
      const exists = await fs.stat(resolved).then(() => true, () => false);
      if (!exists) missing.push(bundle.id);
    }
  }
  const orphans: string[] = [];
  for (const name of files) {
    if (known.has(name)) continue;
    // A bundle that is being uploaded right now has a file before it has a row.
    const stat = await fs.stat(path.join(root, name)).catch(() => null);
    if (stat && now - stat.mtimeMs > HOUR) orphans.push(name);
  }

  orphans.sort();
  missing.sort();

  if (orphans.length || missing.length) {
    console.warn(`[retention] ${orphans.length} bundle file(s) without a row, ${missing.length} bundle row(s) without a file. Nothing was deleted.`);
    await audit({
      actor: "system",
      action: "retention.report",
      target: null,
      meta: {
        orphanFiles: orphans.length, missingFiles: missing.length,
        orphanSample: orphans.slice(0, 5), missingSample: missing.slice(0, 5),
        purgedReports, purgedReportFiles, clearedFindings, clearedCoverage, clearedContext,
      },
      ip: null,
      userAgent: null,
    }).catch((error) => console.error("[retention] audit", error));
  }

  return {
    purgedCodes,
    purgedReports,
    purgedReportFiles,
    clearedFindings,
    clearedCoverage,
    clearedContext,
    fixedNotifications,
    orphanFiles: { count: orphans.length, sample: orphans.slice(0, 20) },
    missingFiles: { count: missing.length, sample: missing.slice(0, 20) },
  };
}

// ------------------------------------------------------------------ demo path
//
// DEMO_MODE on a local deployment only. The mock worker has no report of its own, so
// the web server writes a small HTML report from the run's findings and seals it. A
// real deployment never reaches this code: devFlag() is false there, and reports come
// from the worker as ciphertext.

function eur(cents: number) {
  return `€${(cents / 100).toFixed(2)}`;
}

function severityClass(severity: string | undefined) {
  if (severity === "critical") return "critical";
  if (severity === "high") return "high";
  if (severity === "medium") return "medium";
  return "low";
}

function buildReportHtml(run: {
  id: string;
  host: string;
  url: string;
  tier: string;
  status: string;
  customerBudgetCents: number;
  chargedCents: number;
  startedAt: Date | null;
  finishedAt: Date | null;
  findings: unknown;
  briefings: Array<{ thresholdPct: number; title: string; summary: string | null; createdAt: Date }>;
}, i18n: I18n = i18nFor("en", "report")) {
  const { t } = i18n;
  const findings = Array.isArray(run.findings)
    ? (run.findings as Array<{ title?: string; severity?: string; endpoint?: string; status?: string }>)
    : [];
  const findingRows = findings.length
    ? findings.map((finding) => `
      <article class="finding ${severityClass(finding.severity)}">
        <div class="finding-head">
          <span class="badge ${severityClass(finding.severity)}">${escapeHtml((finding.severity || "info").toUpperCase())}</span>
          <h2>${escapeHtml(finding.title || t("untitledFinding"))}</h2>
        </div>
        <p class="endpoint">${escapeHtml(finding.endpoint || t("endpointMissing"))}</p>
        <p class="status">${escapeHtml(finding.status || t("statusMissing"))}</p>
      </article>`).join("")
    : `<p class="empty">${escapeHtml(t("noFindings"))}</p>`;
  const briefingRows = run.briefings.length
    ? run.briefings.map((briefing) => `
      <section class="briefing">
        <div class="briefing-head"><h2>${escapeHtml(briefing.title)}</h2><span>${escapeHtml(t("threshold", { pct: String(briefing.thresholdPct) }))}</span></div>
        <p>${escapeHtml(briefing.summary || "")}</p>
        <p class="time">${escapeHtml(formatUtcIn(briefing.createdAt, i18n))}</p>
      </section>`).join("")
    : `<p class="empty">${escapeHtml(t("noBriefings"))}</p>`;

  return `<!doctype html>
<html lang="${escapeHtml(i18n.locale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(t("htmlTitle", { host: run.host }))}</title>
<style>
  :root { color-scheme: light; --ink: #0f172a; --muted: #64748b; --line: #e2e8f0; --blue: #1d4ed8; --soft: #f8fafc; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #f1f5f9; color: var(--ink); font: 15px/1.65 Arial, Helvetica, sans-serif; }
  main { max-width: 880px; margin: 0 auto; padding: 40px 24px 64px; }
  .sheet { background: #fff; border: 1px solid var(--line); padding: 38px; }
  .brand { font: 700 11px/1.2 monospace; letter-spacing: .14em; text-transform: uppercase; color: var(--blue); }
  h1 { font-size: 34px; line-height: 1.15; letter-spacing: -.03em; margin: 18px 0 8px; }
  .meta { color: var(--muted); font-size: 13px; }
  .summary { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 28px 0; }
  .summary div { border: 1px solid var(--line); padding: 12px; background: var(--soft); }
  .summary b { display: block; font: 600 10px/1.2 monospace; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); margin-bottom: 6px; }
  .summary span { font-weight: 700; }
  h2 { font-size: 16px; margin: 0; }
  .section-title { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid var(--line); padding-bottom: 10px; margin: 32px 0 14px; }
  .section-title p { margin: 0; color: var(--muted); font-size: 12px; }
  .finding { border: 1px solid var(--line); padding: 14px 16px; margin: 0 0 10px; background: #fff; }
  .finding.critical { background: #fef2f2; }
  .finding.high { background: #fff7ed; }
  .finding-head { display: flex; gap: 10px; align-items: flex-start; }
  .badge { flex: 0 0 auto; border: 1px solid var(--line); background: var(--soft); padding: 2px 6px; font: 700 10px/1.5 monospace; letter-spacing: .06em; }
  .badge.critical { color: #991b1b; border-color: #fca5a5; background: #fee2e2; }
  .badge.high { color: #9a3412; border-color: #fdba74; background: #ffedd5; }
  .endpoint { font: 11px/1.5 monospace; color: var(--blue); margin: 8px 0 0; word-break: break-all; }
  .status { margin: 4px 0 0; color: var(--muted); font-size: 11px; }
  .briefing { border: 1px solid var(--line); padding: 14px 16px; margin: 0 0 10px; }
  .briefing-head { display: flex; justify-content: space-between; gap: 12px; }
  .briefing-head span { color: var(--muted); font: 10px/1.5 monospace; text-transform: uppercase; }
  .briefing p { margin: 8px 0 0; }
  .time { color: var(--muted); font-size: 11px; }
  .empty { color: var(--muted); }
  .foot { border-top: 1px solid var(--line); margin-top: 34px; padding-top: 14px; color: var(--muted); font-size: 12px; }
  .note { border: 1px solid var(--line); background: var(--soft); padding: 12px 14px; margin-top: 26px; color: var(--muted); font-size: 13px; }
  @media (max-width: 640px) { .sheet { padding: 24px 18px; } .summary { grid-template-columns: 1fr 1fr; } h1 { font-size: 27px; } }
</style>
</head>
<body>
<main>
  <div class="sheet">
    <p class="brand">${escapeHtml(t("brand"))}</p>
    <h1>${escapeHtml(run.host)}</h1>
    <p class="meta">${escapeHtml(run.url)} · ${escapeHtml(run.tier)} · ${escapeHtml(run.status)}<br>${escapeHtml(t("runLine", { runId: run.id }))} · ${escapeHtml(formatUtcIn(run.finishedAt || run.startedAt || new Date(), i18n))}</p>
    <div class="summary">
      <div><b>${escapeHtml(t("price"))}</b><span>${i18n.locale === "en" ? eur(run.customerBudgetCents) : i18n.f.eur(run.customerBudgetCents)}</span></div>
      <div><b>${escapeHtml(t("charged"))}</b><span>${i18n.locale === "en" ? eur(run.chargedCents) : i18n.f.eur(run.chargedCents)}</span></div>
      <div><b>${escapeHtml(t("findings"))}</b><span>${findings.length}</span></div>
      <div><b>${escapeHtml(t("progressUpdates"))}</b><span>${run.briefings.length}</span></div>
    </div>
    <div class="note">${escapeHtml(t("demoNote"))}</div>
    <div class="section-title"><h2>${escapeHtml(t("findings"))}</h2><p>${escapeHtml(t("findingsHint"))}</p></div>
    ${findingRows}
    <div class="section-title"><h2>${escapeHtml(t("progressUpdates"))}</h2><p>${escapeHtml(t("progressHint"))}</p></div>
    ${briefingRows}
    <p class="foot">${escapeHtml(t("foot"))}</p>
  </div>
</main>
</body>
</html>`;
}

function encryptReport(html: string, publicKeySpki: string) {
  const fileKey = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", fileKey, iv);
  const ciphertext = Buffer.concat([cipher.update(html, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const publicKey = createPublicKey({ key: Buffer.from(publicKeySpki, "base64"), format: "der", type: "spki" });
  const wrappedKey = publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, fileKey);
  return {
    ciphertext,
    envelope: {
      version: 1,
      alg: "AES-256-GCM",
      keyAlg: "RSA-OAEP-256",
      wrappedKey: wrappedKey.toString("base64"),
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      filename: "hackmywebsite-report.html",
      contentType: "text/html",
      plaintextSha256: createHash("sha256").update(html, "utf8").digest("hex"),
    },
    sha256: createHash("sha256").update(ciphertext).digest("hex"),
  };
}

/**
 * Demo only: write and seal a report for a finished mock run.
 * Outside DEMO_MODE on a local deployment this refuses, so the web server of a real
 * deployment cannot be made to build a readable report.
 */
export async function createReportBundleForRun(runId: string) {
  if (!devFlag("DEMO_MODE")) return { status: "disabled" as const };
  const existing = await prisma.reportBundle.findUnique({ where: { runId } });
  if (existing) return { status: "exists" as const, bundleId: existing.id };

  const run = await prisma.run.findUnique({
    where: { id: runId },
    include: { briefings: { orderBy: { seq: "asc" } } },
  });
  if (!run || !["COMPLETE", "PARTIAL"].includes(run.status)) return { status: "not-ready" as const };

  const key = await activeReportKey(run.userId);
  if (!key) {
    const reminded = await prisma.notification.findFirst({ where: { userId: run.userId, kind: "report_key", readAt: null } });
    if (!reminded) {
      await notify({
        userId: run.userId,
        kind: "report_key",
        key: "reportKeyNeeded",
        params: { host: run.host },
        href: "/report-key",
        email: true,
      });
    }
    return { status: "no-key" as const };
  }

  const encrypted = encryptReport(buildReportHtml(run, i18nFor(run.language, "report")), key.publicKeySpki);
  const bundleId = `report_${randomUUID()}`;
  const { storageKey } = await writeBundleFile(bundleId, encrypted.ciphertext);
  try {
    await prisma.reportBundle.create({
      data: {
        id: bundleId,
        runId: run.id,
        keyId: key.keyId,
        storageKey,
        envelope: encrypted.envelope,
        sha256: encrypted.sha256,
        bytes: encrypted.ciphertext.length,
        plaintextDeletedAt: new Date(),
      },
    });
  } catch (error) {
    // No row points at the file, so it is safe to remove. Once the row exists the file stays.
    await removeBundleFile(storageKey);
    throw error;
  }
  // The bundle is stored. A problem with the code or the mail must not touch it:
  // the owner can always ask for a new code from the run page.
  await createDeliveryForBundle(bundleId).catch((error) => console.error("[demo] delivery", error));
  return { status: "ok" as const, bundleId };
}

/** Demo only: seal finished mock runs that were waiting for the customer to set a passphrase. */
export async function sealPendingRunsForUser(userId: string): Promise<number> {
  if (!devFlag("DEMO_MODE")) return 0;
  const waiting = await prisma.run.findMany({
    where: { userId, status: { in: ["COMPLETE", "PARTIAL"] }, bundle: { is: null } },
    orderBy: { finishedAt: "asc" },
    select: { id: true },
    take: 20,
  });
  let sealed = 0;
  for (const run of waiting) {
    const result = await createReportBundleForRun(run.id).catch((error) => {
      console.error("[demo] seal pending run", error);
      return null;
    });
    if (result?.status === "ok") sealed += 1;
  }
  return sealed;
}
