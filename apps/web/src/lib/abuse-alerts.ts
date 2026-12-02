import { ALERT_ACTIONS, ALERT_WINDOW_MS, DEADLINE_REMINDER_MS, type AlertKind, alertMail, dueAlerts } from "@/lib/abuse";
import { abuseEmail } from "@/lib/abuse-contact";
import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { queueEmail } from "@/lib/email-sender";

// Mail to the abuse desk, so that handling a notice does not depend on somebody looking
// at the console (docs/ABUSE-RESPONSE.md). Two mails per ticket at most:
//
//   created   when a ticket is logged
//   deadline  when an open ticket is an hour from its deadline and nobody acknowledged it
//
// Both go to abuseEmail(). They carry the ticket reference, the times and a link, never
// the complainant's text and nothing about a customer (see alertMail in abuse.ts).
//
// Once per ticket: an alert is claimed under a lock on the ticket row, so two job runs
// at the same moment cannot both send it. The claim is an audit row with the ticket as
// its target, which also puts "the desk was alerted" on the ticket's timeline. The mail
// goes out after the lock is gone. A claim without a mail (the process died in between)
// is taken over after a few minutes, so an alert is not lost that way either.

const TICKET = { id: true, reference: true, status: true, createdAt: true, receivedAt: true, deadlineAt: true, firstResponseAt: true } as const;
const TX_OPTIONS = { isolationLevel: "ReadCommitted" as const, maxWait: 15_000, timeout: 30_000 };
/** A claim this young belongs to a sender that is still busy. */
const CLAIM_GRACE_MS = 5 * 60_000;
/** The job leaves a new ticket alone this long: its own alert is sent right when it is logged. */
const INLINE_GRACE_MS = 2 * 60_000;
const BATCH = 50;

/**
 * queued      the mail is in the outbox (it left, or the mail job retries it)
 * suppressed  the desk address is on the suppression list: nothing was sent
 * already     this alert was sent or claimed before
 * not-due     the ticket does not need this alert (any more)
 */
export type AlertOutcome = "queued" | "suppressed" | "already" | "not-due";

/** Send one alert for one ticket, unless it went out before or is not due. Safe to call twice at once. */
export async function sendAbuseAlert(ticketId: string, kind: AlertKind, now: Date = new Date()): Promise<AlertOutcome> {
  const claim = await prisma.$transaction(async (tx) => {
    // The row lock makes two callers wait for each other. Whatever is read after it is current.
    const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM \`AbuseTicket\` WHERE id = ${ticketId} FOR UPDATE`;
    if (!locked.length) return "not-due" as const;
    const ticket = await tx.abuseTicket.findUnique({ where: { id: ticketId }, select: TICKET });
    if (!ticket || !dueAlerts(ticket, now).includes(kind)) return "not-due" as const;

    const mail = alertMail(kind, ticket);
    const target = `abuse:${ticket.reference}`;
    const marker = await tx.auditLog.findFirst({ where: { target, action: ALERT_ACTIONS[kind] }, select: { id: true, createdAt: true } });
    const mailed = await tx.emailOutbox.findFirst({ where: { dedupeKey: mail.dedupeKey }, select: { id: true } });
    const record = () =>
      audit({
        actor: "system",
        action: ALERT_ACTIONS[kind],
        target,
        meta: { to: abuseEmail(), deadlineAt: ticket.deadlineAt ? ticket.deadlineAt.toISOString() : null },
        tx,
        ip: null,
        userAgent: null,
      });
    if (mailed) {
      // The mail exists. A missing row on the timeline is added, nothing is sent again.
      if (!marker) await record();
      return "already" as const;
    }
    if (marker && now.getTime() - marker.createdAt.getTime() < CLAIM_GRACE_MS) return "already" as const;
    if (!marker) await record();
    return mail;
  }, TX_OPTIONS);
  if (typeof claim === "string") return claim;

  const { subject, title, paragraphs, cta, dedupeKey, expiresAt } = claim;
  const queued = await queueEmail({ kind: "abuse_alert", to: abuseEmail(), subject, title, paragraphs, cta, dedupeKey, expiresAt });
  if (queued.status === "suppressed") {
    console.error(`[abuse] alert "${kind}" for a ticket was not sent: the abuse desk address ${abuseEmail()} is on the mail suppression list.`);
    return "suppressed";
  }
  return "queued";
}

/**
 * The alert for a ticket that was just logged. Never throws: a mail problem must not
 * stand in the way of logging a notice. What fails here is picked up by the job.
 */
export async function alertTicketCreated(ticketId: string): Promise<void> {
  try {
    await sendAbuseAlert(ticketId, "created");
  } catch (error) {
    console.error("[abuse] the alert for a new ticket could not be sent now:", error instanceof Error ? error.message : error);
  }
}

/**
 * The `abuse` job. Reminds the desk of open tickets that are an hour from their deadline
 * without an acknowledgement, and sends the "new ticket" alert that could not be sent
 * when a ticket was logged. Safe to run twice at once and on two instances: every alert
 * is claimed under a lock on its ticket.
 *
 * reminded   deadline reminders that went into the outbox in this run
 * announced  "new ticket" alerts that went into the outbox in this run
 */
export async function runAbuseJobs(): Promise<{ reminded: number; announced: number }> {
  const now = new Date();
  const open = { status: { not: "closed" } };
  const [nearDeadline, fresh] = await Promise.all([
    prisma.abuseTicket.findMany({
      where: {
        ...open,
        firstResponseAt: null,
        deadlineAt: { lte: new Date(now.getTime() + DEADLINE_REMINDER_MS), gte: new Date(now.getTime() - ALERT_WINDOW_MS) },
      },
      orderBy: { deadlineAt: "asc" },
      take: BATCH,
      select: { id: true, reference: true },
    }),
    prisma.abuseTicket.findMany({
      where: { ...open, createdAt: { lte: new Date(now.getTime() - INLINE_GRACE_MS), gte: new Date(now.getTime() - ALERT_WINDOW_MS) } },
      orderBy: { createdAt: "asc" },
      take: BATCH,
      select: { id: true, reference: true },
    }),
  ]);

  // Most of these were alerted before. One query finds out which, so the lock is only taken for the rest.
  const candidates = [...nearDeadline, ...fresh];
  const done = candidates.length
    ? await prisma.auditLog.findMany({
        where: { target: { in: [...new Set(candidates.map((ticket) => `abuse:${ticket.reference}`))] }, action: { in: Object.values(ALERT_ACTIONS) } },
        select: { target: true, action: true, createdAt: true },
      })
    : [];
  const settled = new Set(done.filter((row) => now.getTime() - row.createdAt.getTime() >= CLAIM_GRACE_MS).map((row) => `${row.target} ${row.action}`));
  const mailedKeys = candidates.length
    ? new Set(
        (
          await prisma.emailOutbox.findMany({
            where: { dedupeKey: { in: candidates.flatMap((ticket) => [`abuse-alert:${ticket.id}:created`, `abuse-alert:${ticket.id}:deadline`]) } },
            select: { dedupeKey: true },
          })
        ).map((row) => row.dedupeKey),
      )
    : new Set<string | null>();

  let reminded = 0;
  let announced = 0;
  const work: Array<[kind: AlertKind, tickets: typeof candidates]> = [
    ["deadline", nearDeadline],
    ["created", fresh],
  ];
  for (const [kind, tickets] of work) {
    for (const ticket of tickets) {
      // Recorded and mailed: nothing to do. (Recorded but never mailed is taken over by sendAbuseAlert.)
      if (settled.has(`abuse:${ticket.reference} ${ALERT_ACTIONS[kind]}`) && mailedKeys.has(`abuse-alert:${ticket.id}:${kind}`)) continue;
      try {
        const outcome = await sendAbuseAlert(ticket.id, kind, now);
        if (outcome === "queued") {
          if (kind === "deadline") reminded++;
          else announced++;
        }
      } catch (error) {
        // One ticket must not stop the others. The next run tries this one again.
        console.error(`[abuse] alert "${kind}" for ticket ${ticket.reference} failed:`, error instanceof Error ? error.message : error);
      }
    }
  }
  return { reminded, announced };
}
