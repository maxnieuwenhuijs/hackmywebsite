import type { EmailChangeRequest } from "@prisma/client";
import { abuseEmail } from "@/lib/abuse-contact";
import { audit, customerActor } from "@/lib/audit";
import { prisma } from "@/lib/db";
import {
  EMAIL_CHANGE_DAILY_LIMIT,
  EMAIL_CHANGE_LIFETIME_DAYS,
  EMAIL_CHANGE_LINK_HOURS,
  OPEN_STATUSES,
  addressChangedSentence,
  cleanConfirmToken,
  hashConfirmToken,
  isoDate,
  newConfirmToken,
  requestIsOpen,
  type EmailChangeSource,
} from "@/lib/email-change-core";
import { SCRUBBED_TEXT, maskAddress, normalizeAddress } from "@/lib/email-core";
import { queueEmail } from "@/lib/email-sender";
import { notify } from "@/lib/notifications";
import { staffRoleFor } from "@/lib/staff-roles";
import { setStripeCustomerEmail, stripeEnabled, type CustomerEmailResult } from "@/lib/stripe-payments";

// A change of the sign-in address of an account (scenario S3b of docs/SIMULATION-OPEN-DECISIONS.md,
// decision D5). Staff-assisted, and every step is an audit row with the target user:<id>:
//
//   request   account.email.request   The customer asks on /account while signed in: the session proves
//                                     the old mailbox. Or staff with the Ops role log the request for the
//                                     customer, and then a link mailed to the old address proves it. A link
//                                     mailed to the new address proves that one. A new request replaces an
//                                     open one. A customer makes three requests in 24 hours at most.
//   confirm   account.email.confirm   The owner of a mailbox opens its link and presses the button on
//                                     /confirm-address. Opening the link alone changes nothing.
//   change    account.email.change    Staff with the Ops role apply a request whose two mailboxes are
//                                     proven, in one go: the Stripe Customer gets the new address first,
//                                     then one transaction changes User.email, ends every session of the
//                                     account, kills every sign-in link of either address and sends the
//                                     account's waiting mail to the new address. When that transaction
//                                     fails, the Stripe Customer gets the old address back.
//   cancel    account.email.cancel    The customer or staff withdraw an open request.
//
// An address that belongs to another account, or that is on a staff list, never becomes the address of
// an account. The form on /account does not say so, because it would tell anybody which addresses have an
// account here, which the sign-in form never does: the owner of that mailbox reads it at the link. Staff
// are told at once. Issued invoices never change: Stripe keeps them, and the next checkout uses the
// customer's current billing details.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** The mails of an address change, as the outbox names them. */
export const EMAIL_CHANGE_MAIL_KINDS = {
  confirm: "account_email_confirm",
  requested: "account_email_requested",
  changed: "account_email_changed",
  welcome: "account_email_now",
} as const;

const OWN_MAIL_KINDS: string[] = Object.values(EMAIL_CHANGE_MAIL_KINDS);
const OPEN: string[] = [...OPEN_STATUSES];

/** Where the link of a confirmation mail leads. The token is the only secret in it. */
function confirmPath(token: string) {
  return `/confirm-address?token=${token}`;
}

/**
 * One key per account and mailbox side: a newer confirmation mail replaces an older one that has not left
 * yet (queueEmail), so a link of a replaced request is never sent.
 */
function linkMailKey(userId: string, side: "new" | "old") {
  return `email-change:${userId}:${side}`;
}

/** Confirmation mails of an account that have not left yet are not sent: their links no longer work. */
async function retireLinkMails(userId: string) {
  await prisma.emailOutbox.updateMany({
    where: { dedupeKey: { in: [linkMailKey(userId, "new"), linkMailKey(userId, "old")] }, status: "pending" },
    data: {
      status: "superseded",
      lockedAt: null,
      nextAttemptAt: null,
      error: "Not sent: its link no longer works, the change of address was replaced, cancelled or completed",
      html: "",
      text: SCRUBBED_TEXT,
    },
  });
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function clean(value: string | null | undefined, max = 500): string | null {
  const text = (value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  return text || null;
}

/** Another account that has this address, or null. */
async function holderOf(address: string, userId: string) {
  return prisma.user.findFirst({ where: { email: address, id: { not: userId } }, select: { id: true } });
}

/** Why the new address of a request can never become its account's address, or null. */
async function addressRefusal(request: Pick<EmailChangeRequest, "newEmail" | "userId">): Promise<"taken" | "staff-address" | null> {
  if (staffRoleFor(request.newEmail)) return "staff-address";
  if (await holderOf(request.newEmail, request.userId)) return "taken";
  return null;
}

// ------------------------------------------------------------------ reading

/** The newest open request of an account (pending or ready), lapsed or not, or null. */
export async function openEmailChange(userId: string): Promise<EmailChangeRequest | null> {
  return prisma.emailChangeRequest.findFirst({ where: { userId, status: { in: OPEN } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
}

/** What the customer page shows: the open request and the last closed ones. */
export async function emailChangesFor(userId: string) {
  const [open, history] = await Promise.all([
    openEmailChange(userId),
    prisma.emailChangeRequest.findMany({ where: { userId, status: { notIn: OPEN } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 5 }),
  ]);
  return { open, history };
}

/** Requests whose two mailboxes are proven and that wait for staff, oldest first. */
export async function readyEmailChanges(take = 20) {
  return prisma.emailChangeRequest.findMany({
    where: { status: "ready", expiresAt: { gt: new Date() } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take,
    include: { user: { select: { email: true } } },
  });
}

// ------------------------------------------------------------------ request

export type RequestRefusal = "invalid" | "same" | "staff-address" | "staff-account" | "taken" | "limit" | "no-address" | "undeliverable" | "closing";

export type RequestResult = { ok: true; request: EmailChangeRequest } | { ok: false; reason: RequestRefusal };

/**
 * Ask for a new sign-in address. `source` "customer": the customer, signed in (the caller checked the
 * session); "staff": staff with the Ops role for the customer, with a note why. Mails a link to the new
 * address, and to the old address either a link (staff) or a notice that a change was asked for (customer).
 */
export async function requestEmailChange(input: {
  userId: string;
  newEmail: unknown;
  source: EmailChangeSource;
  actor: string;
  note?: string | null;
}): Promise<RequestResult> {
  const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { id: true, email: true, status: true } });
  const current = normalizeAddress(user?.email);
  if (!user || !current) return { ok: false, reason: "no-address" };
  // An account whose deletion is scheduled (S3a) keeps its address until the deletion is cancelled.
  if (user.status !== "ACTIVE") return { ok: false, reason: "closing" };
  // A staff account follows the staff lists: its address changes there, not here.
  if (staffRoleFor(current)) return { ok: false, reason: "staff-account" };
  const target = normalizeAddress(input.newEmail);
  if (!target) return { ok: false, reason: "invalid" };
  if (target === current) return { ok: false, reason: "same" };

  const now = new Date();
  if (input.source === "staff") {
    // Staff see every account anyway, so they are told at once.
    if (staffRoleFor(target)) return { ok: false, reason: "staff-address" };
    if (await holderOf(target, user.id)) return { ok: false, reason: "taken" };
  } else {
    const since = new Date(now.getTime() - DAY_MS);
    const [mine, forTarget] = await Promise.all([
      prisma.emailChangeRequest.count({ where: { userId: user.id, source: "customer", createdAt: { gt: since } } }),
      prisma.emailChangeRequest.count({ where: { newEmail: target, source: "customer", createdAt: { gt: since } } }),
    ]);
    if (mine >= EMAIL_CHANGE_DAILY_LIMIT || forTarget >= EMAIL_CHANGE_DAILY_LIMIT) return { ok: false, reason: "limit" };
  }

  const toNew = newConfirmToken();
  const toOld = input.source === "staff" ? newConfirmToken() : null;
  const note = input.source === "staff" ? clean(input.note) : null;
  const { request, replacedAny } = await prisma.$transaction(async (tx) => {
    const replaced = await tx.emailChangeRequest.findMany({ where: { userId: user.id, status: { in: OPEN } }, select: { id: true } });
    if (replaced.length) {
      await tx.emailChangeRequest.updateMany({
        where: { id: { in: replaced.map((row) => row.id) }, status: { in: OPEN } },
        data: { status: "cancelled", decidedBy: input.actor, decidedAt: now, newTokenHash: null, oldTokenHash: null, outcome: { reason: "replaced by a newer request" } },
      });
    }
    const row = await tx.emailChangeRequest.create({
      data: {
        userId: user.id,
        oldEmail: current,
        newEmail: target,
        source: input.source,
        requestedBy: input.actor,
        note,
        newTokenHash: toNew.hash,
        oldTokenHash: toOld?.hash ?? null,
        // Asked from a signed-in session: that session proves the old mailbox.
        oldProof: toOld ? null : "session",
        oldConfirmedAt: toOld ? null : now,
        linksExpireAt: new Date(now.getTime() + EMAIL_CHANGE_LINK_HOURS * HOUR_MS),
        expiresAt: new Date(now.getTime() + EMAIL_CHANGE_LIFETIME_DAYS * DAY_MS),
      },
    });
    await audit({
      actor: input.actor,
      action: "account.email.request",
      target: `user:${user.id}`,
      userId: user.id,
      meta: {
        requestId: row.id,
        source: input.source,
        from: current,
        to: target,
        ...(note ? { note } : {}),
        ...(replaced.length ? { replaced: replaced.map((entry) => entry.id) } : {}),
      },
      tx,
    });
    return { request: row, replacedAny: replaced.length > 0 };
  });
  // The links of a replaced request no longer work: a mail with one that has not left yet is not sent.
  if (replacedAny) await retireLinkMails(user.id).catch((error) => console.error(`[email-change] waiting link mails were not retired: ${message(error)}`));

  const confirmNew = await queueEmail({
    kind: EMAIL_CHANGE_MAIL_KINDS.confirm,
    to: target,
    userId: user.id,
    subject: "Confirm your new sign-in address for hackmywebsite.ai",
    title: "Confirm your new sign-in address",
    paragraphs: [
      `A change of the sign-in address of a hackmywebsite.ai account to this address was requested. Use the button below to confirm that this mailbox is yours. The link works once and expires in ${EMAIL_CHANGE_LINK_HOURS} hours.`,
      "Nothing changes yet: our staff complete the change after the confirmation, and you get a mail here when it is done. If you did not ask for this, ignore this mail.",
    ],
    cta: { label: "Confirm this address", href: confirmPath(toNew.token) },
    expiresAt: request.linksExpireAt,
    dedupeKey: linkMailKey(user.id, "new"),
  });
  if (confirmNew.status === "suppressed") {
    // The new mailbox can never confirm: we do not mail it. The request ends here.
    await cancelEmailChange({ userId: user.id, requestId: request.id, actor: "system", by: "system", reason: "We do not send mail to the new address" });
    return { ok: false, reason: "undeliverable" };
  }

  const masked = maskAddress(target);
  if (toOld) {
    await queueEmail({
      kind: EMAIL_CHANGE_MAIL_KINDS.confirm,
      to: current,
      userId: user.id,
      subject: "Confirm the change of your sign-in address",
      title: "Confirm the change of your sign-in address",
      paragraphs: [
        `Our support team logged a request to change the sign-in address of your hackmywebsite.ai account to ${masked}. Use the button below to confirm that you asked for it. The link works once and expires in ${EMAIL_CHANGE_LINK_HOURS} hours.`,
        `Nothing changes until you confirm here and the new address is confirmed too. If you did not ask for this, ignore this mail and contact ${abuseEmail()}.`,
      ],
      cta: { label: "Confirm the change", href: confirmPath(toOld.token) },
      expiresAt: request.linksExpireAt,
      dedupeKey: linkMailKey(user.id, "old"),
    }).catch((error) => console.error(`[email-change] the link for the old address was not queued: ${message(error)}`));
  } else {
    await queueEmail({
      kind: EMAIL_CHANGE_MAIL_KINDS.requested,
      to: current,
      userId: user.id,
      subject: "A change of your sign-in address was requested",
      title: "A change of your sign-in address was requested",
      paragraphs: [
        `On ${isoDate(now)} a change of the sign-in address of your account to ${masked} was requested from a browser that is signed in to your account. Nothing changes until the new address is confirmed and our staff complete the change.`,
        `If this was not you, sign in, cancel the change on your Account page and sign out, which ends every session, and contact ${abuseEmail()}.`,
      ],
      cta: { label: "Open your account", href: "/account" },
    }).catch((error) => console.error(`[email-change] the notice for the old address was not queued: ${message(error)}`));
  }
  return { ok: true, request };
}

// ------------------------------------------------------------------ confirm

type TokenMatch = { request: EmailChangeRequest; side: "new" | "old"; hash: string };

/** The open request a link belongs to, while its links work, or null. */
async function requestForToken(value: unknown, now: Date): Promise<TokenMatch | null> {
  const token = cleanConfirmToken(value);
  if (!token) return null;
  const hash = hashConfirmToken(token);
  const request = await prisma.emailChangeRequest.findFirst({ where: { OR: [{ newTokenHash: hash }, { oldTokenHash: hash }] } });
  if (!request || request.status !== "pending" || !requestIsOpen(request, now) || request.linksExpireAt.getTime() <= now.getTime()) return null;
  return { request, side: request.newTokenHash === hash ? "new" : "old", hash };
}

export type LinkView =
  | { state: "invalid" }
  | { state: "refused"; reason: "taken" | "staff-address" }
  | { state: "ok"; side: "new" | "old"; oldEmail: string; newEmail: string; source: string };

/** What a confirmation link is about, for the page it opens. Changes nothing. */
export async function inspectConfirmLink(value: unknown): Promise<LinkView> {
  const match = await requestForToken(value, new Date());
  if (!match) return { state: "invalid" };
  if (match.side === "new") {
    const refusal = await addressRefusal(match.request);
    if (refusal) return { state: "refused", reason: refusal };
  }
  return { state: "ok", side: match.side, oldEmail: match.request.oldEmail, newEmail: match.request.newEmail, source: match.request.source };
}

export type ConfirmResult = { ok: true; side: "new" | "old"; ready: boolean } | { ok: false; reason: "invalid" | "taken" | "staff-address" };

/**
 * The button on the page of a confirmation link: that mailbox is proven. Once both are, the request is
 * ready for staff. The link works once. A new address that belongs to another account or to a staff list
 * is refused here, and the request stays as it was.
 */
export async function confirmEmailChange(value: unknown): Promise<ConfirmResult> {
  const now = new Date();
  const match = await requestForToken(value, now);
  if (!match) return { ok: false, reason: "invalid" };
  const { request, side, hash } = match;
  if (side === "new") {
    const refusal = await addressRefusal(request);
    if (refusal) return { ok: false, reason: refusal };
  }
  const outcome = await prisma.$transaction(async (tx) => {
    const open = { id: request.id, status: "pending", linksExpireAt: { gt: now }, expiresAt: { gt: now } };
    const claimed = await tx.emailChangeRequest.updateMany({
      where: side === "new" ? { ...open, newTokenHash: hash } : { ...open, oldTokenHash: hash },
      data: side === "new" ? { newTokenHash: null, newConfirmedAt: now } : { oldTokenHash: null, oldConfirmedAt: now, oldProof: "link" },
    });
    if (claimed.count !== 1) return null;
    const row = await tx.emailChangeRequest.findUniqueOrThrow({ where: { id: request.id } });
    const ready = Boolean(row.newConfirmedAt && row.oldConfirmedAt);
    if (ready) await tx.emailChangeRequest.updateMany({ where: { id: row.id, status: "pending" }, data: { status: "ready" } });
    await audit({
      actor: customerActor(side === "new" ? row.newEmail : row.oldEmail),
      action: "account.email.confirm",
      target: `user:${row.userId}`,
      userId: row.userId,
      meta: { requestId: row.id, side, ready },
      tx,
    });
    return { ready, userId: row.userId };
  });
  if (!outcome) return { ok: false, reason: "invalid" };
  if (outcome.ready) {
    await notify({
      userId: outcome.userId,
      kind: "account",
      title: "New sign-in address confirmed",
      body: "Our staff complete the change of your sign-in address next. You get a mail at both addresses when it is done.",
      href: "/account",
    }).catch((error) => console.error(`[email-change] notice failed: ${message(error)}`));
  }
  return { ok: true, side, ready: outcome.ready };
}

// ------------------------------------------------------------------ apply

export type ApplyRefusal = "not-found" | "not-ready" | "lapsed" | "own-account" | "changed" | "taken" | "staff-address" | "stripe" | "closing";

export type ApplyResult = { ok: true; request: EmailChangeRequest } | { ok: false; reason: ApplyRefusal; detail?: string };

class ApplyStop extends Error {
  reason: ApplyRefusal;
  constructor(reason: ApplyRefusal) {
    super(reason);
    this.name = "ApplyStop";
    this.reason = reason;
  }
}

function uniqueViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "P2002";
}

/**
 * Staff apply a request whose two mailboxes are proven. The Stripe Customer gets the new address first: when
 * Stripe refuses, nothing changed anywhere. Then one transaction claims the request, changes User.email,
 * revokes every session (User.sessionsValidFrom), kills the sign-in links of both addresses, readdresses the
 * account's waiting mail and writes the audit row. When that transaction fails, the Stripe Customer gets the
 * old address back. Afterwards the old address reads that the address was changed, and the new one too.
 */
export async function applyEmailChange(input: { requestId: string; staff: { actor: string; userId: string | null; email: string } }): Promise<ApplyResult> {
  const now = new Date();
  const request = await prisma.emailChangeRequest.findUnique({ where: { id: input.requestId } });
  if (!request) return { ok: false, reason: "not-found" };
  if (request.status !== "ready") return { ok: false, reason: "not-ready" };
  if (!requestIsOpen(request, now)) return { ok: false, reason: "lapsed" };
  const user = await prisma.user.findUnique({ where: { id: request.userId }, select: { id: true, email: true, stripeCustomerId: true, status: true } });
  if (!user) return { ok: false, reason: "not-found" };
  if (user.status !== "ACTIVE") return { ok: false, reason: "closing" };
  const staffEmail = input.staff.email.trim().toLowerCase();
  if ((input.staff.userId && input.staff.userId === user.id) || staffEmail === request.oldEmail || staffEmail === request.newEmail) {
    return { ok: false, reason: "own-account" };
  }
  if (normalizeAddress(user.email) !== request.oldEmail) return { ok: false, reason: "changed" };
  const refusal = await addressRefusal(request);
  if (refusal) return { ok: false, reason: refusal };

  // The billing profile first. When Stripe refuses, nothing has changed anywhere.
  let stripe: CustomerEmailResult | "none" = "none";
  if (user.stripeCustomerId) {
    if (!stripeEnabled()) return { ok: false, reason: "stripe", detail: "Stripe is not configured on this deployment" };
    try {
      stripe = await setStripeCustomerEmail(user.stripeCustomerId, request.newEmail);
    } catch (error) {
      console.error(`[email-change] Stripe refused the new address of customer ${user.stripeCustomerId}: ${message(error)}`);
      return { ok: false, reason: "stripe", detail: message(error).slice(0, 300) };
    }
  }

  let applied: EmailChangeRequest;
  try {
    applied = await prisma.$transaction(async (tx) => {
      const claimed = await tx.emailChangeRequest.updateMany({
        where: { id: request.id, status: "ready", expiresAt: { gt: now } },
        data: {
          status: "applied",
          decidedBy: input.staff.actor,
          decidedAt: now,
          newTokenHash: null,
          oldTokenHash: null,
          outcome: { stripe, stripeCustomerId: user.stripeCustomerId ?? null },
        },
      });
      if (claimed.count !== 1) throw new ApplyStop("not-ready");
      const moved = await tx.user.updateMany({
        where: { id: user.id, email: request.oldEmail },
        data: { email: request.newEmail, emailVerified: now, sessionsValidFrom: now },
      });
      if (moved.count !== 1) throw new ApplyStop("changed");
      // A sign-in link that is still out stops working. One for the old address would open a new, empty account.
      const links = await tx.verificationToken.deleteMany({ where: { identifier: { in: [request.oldEmail, request.newEmail] } } });
      // Mail that waits for the account, a delivery code among it, goes to the new address. The mails of the change stay as they are.
      const readdressed = await tx.emailOutbox.updateMany({
        where: { userId: user.id, status: "pending", toAddress: request.oldEmail, kind: { notIn: OWN_MAIL_KINDS } },
        data: { toAddress: request.newEmail },
      });
      await audit({
        actor: input.staff.actor,
        action: "account.email.change",
        target: `user:${user.id}`,
        userId: user.id,
        meta: {
          requestId: request.id,
          source: request.source,
          requestedBy: request.requestedBy,
          from: request.oldEmail,
          to: request.newEmail,
          oldProof: request.oldProof,
          stripe,
          stripeCustomerId: user.stripeCustomerId ?? null,
          sessionsRevoked: true,
          signInLinksRemoved: links.count,
          readdressedMails: readdressed.count,
        },
        tx,
      });
      return tx.emailChangeRequest.findUniqueOrThrow({ where: { id: request.id } });
    });
  } catch (error) {
    if (stripe === "updated" && user.stripeCustomerId) {
      // Another press of the same button may have applied it meanwhile: then the new address is right.
      const after = await prisma.emailChangeRequest.findUnique({ where: { id: request.id }, select: { status: true } }).catch(() => null);
      if (after?.status !== "applied") {
        await setStripeCustomerEmail(user.stripeCustomerId, request.oldEmail).catch((undo) =>
          console.error(`[email-change] Stripe customer ${user.stripeCustomerId} keeps the new address after a change that failed: ${message(undo)}`),
        );
      }
    }
    if (error instanceof ApplyStop) return { ok: false, reason: error.reason };
    if (uniqueViolation(error)) return { ok: false, reason: "taken" };
    throw error;
  }

  await retireLinkMails(user.id).catch((error) => console.error(`[email-change] waiting link mails were not retired: ${message(error)}`));
  await queueEmail({
    kind: EMAIL_CHANGE_MAIL_KINDS.changed,
    to: request.oldEmail,
    userId: user.id,
    subject: "The sign-in address of your account was changed",
    title: "Your sign-in address was changed",
    paragraphs: [addressChangedSentence({ maskedNewAddress: maskAddress(request.newEmail), at: now, abuseAddress: abuseEmail() })],
  }).catch((error) => console.error(`[email-change] the notice for the old address was not queued: ${message(error)}`));
  await queueEmail({
    kind: EMAIL_CHANGE_MAIL_KINDS.welcome,
    to: request.newEmail,
    userId: user.id,
    subject: "This is now the sign-in address of your account",
    title: "Your sign-in address was changed",
    paragraphs: [
      `Since ${isoDate(now)} this is the sign-in address of your hackmywebsite.ai account. Sign-in links, notices and report codes come here from now on.`,
      "Every session of the account has ended: sign in again with this address. Your balance, domains, runs, reports and invoices stay with the account. Invoices that were issued do not change, and your next top-up uses the billing details you enter at checkout.",
    ],
    cta: { label: "Sign in", href: "/login" },
  }).catch((error) => console.error(`[email-change] the notice for the new address was not queued: ${message(error)}`));
  await notify({
    userId: user.id,
    kind: "account",
    title: "Sign-in address changed",
    body: `The sign-in address of your account is now ${request.newEmail}.`,
    href: "/account",
  }).catch((error) => console.error(`[email-change] notice failed: ${message(error)}`));
  return { ok: true, request: applied };
}

// ------------------------------------------------------------------ cancel

/** Withdraw the open request of an account (or the one named). Its links stop working. */
export async function cancelEmailChange(input: {
  userId: string;
  requestId?: string | null;
  actor: string;
  by: "customer" | "staff" | "system";
  reason?: string | null;
}): Promise<{ ok: true; request: EmailChangeRequest } | { ok: false }> {
  const open = await prisma.emailChangeRequest.findFirst({
    where: { userId: input.userId, status: { in: OPEN }, ...(input.requestId ? { id: input.requestId } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  if (!open) return { ok: false };
  const now = new Date();
  const reason = clean(input.reason) ?? (input.by === "customer" ? "Cancelled by the customer" : "Cancelled");
  const result = await prisma.$transaction(async (tx) => {
    const done = await tx.emailChangeRequest.updateMany({
      where: { id: open.id, status: { in: OPEN } },
      data: { status: "cancelled", decidedBy: input.actor, decidedAt: now, newTokenHash: null, oldTokenHash: null, outcome: { reason } },
    });
    if (done.count !== 1) return { ok: false as const };
    await audit({
      actor: input.actor,
      action: "account.email.cancel",
      target: `user:${open.userId}`,
      userId: open.userId,
      meta: { requestId: open.id, by: input.by, reason },
      tx,
    });
    return { ok: true as const, request: await tx.emailChangeRequest.findUniqueOrThrow({ where: { id: open.id } }) };
  });
  if (result.ok) await retireLinkMails(open.userId).catch((error) => console.error(`[email-change] waiting link mails were not retired: ${message(error)}`));
  return result;
}
