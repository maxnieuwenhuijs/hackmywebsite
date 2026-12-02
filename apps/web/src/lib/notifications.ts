import type { Notification } from "@prisma/client";
import { prisma } from "@/lib/db";
import { kickOutboxRow, queueEmail } from "@/lib/email-sender";

// In-app notifications, and the same message by mail when the caller asks for it.
//
// A notification never carries a secret: no code and no delivery token in title, body or href.
// Codes travel by mail only, through queueEmail({ code }).

const COLUMN = 190;

function clip(value: string, max = COLUMN) {
  const text = String(value ?? "").trim();
  return text.length > max ? `${text.slice(0, max - 3).trimEnd()}...` : text;
}

/** What the button in the mail says, from where it leads. */
function ctaLabel(href: string) {
  if (href.startsWith("/assessments")) return "Open the assessment";
  if (href.startsWith("/wallet")) return "Open your balance";
  if (href.startsWith("/domains")) return "Open your domains";
  if (href.startsWith("/report-key")) return "Open your report key";
  if (href.startsWith("/delivery")) return "Open the delivery page";
  if (href.startsWith("/notifications")) return "Open your notifications";
  return "Open the portal";
}

/**
 * Tell a customer something in the portal. With `email: true` the same message is also
 * mailed to the account address (house template, queued, retried in the background).
 * The mail never blocks or fails the caller.
 */
export async function notify(input: {
  userId: string;
  kind: string;
  title: string;
  body?: string;
  href?: string;
  email?: boolean;
}): Promise<Notification> {
  const title = clip(input.title);
  // A link that does not fit the column would be cut in half: better none than a broken one.
  const href = input.href && input.href.length <= COLUMN ? input.href : null;
  const notification = await prisma.notification.create({
    data: {
      userId: input.userId,
      kind: clip(input.kind, 60),
      title,
      body: input.body ?? null,
      href,
    },
  });

  if (input.email) {
    try {
      const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { email: true } });
      if (user?.email) {
        const queued = await queueEmail({
          kind: input.kind,
          to: user.email,
          userId: input.userId,
          subject: title,
          title,
          paragraphs: input.body ? [input.body] : [],
          cta: href ? { label: ctaLabel(href), href } : undefined,
          // The caller is often a worker call or a webhook: do not make it wait for the mail provider.
          sendNow: false,
        });
        if (queued.status === "pending") kickOutboxRow(queued.id);
      }
    } catch (error) {
      console.error(`[notify] mail for ${input.kind} was not queued:`, error instanceof Error ? error.message : error);
    }
  }
  return notification;
}

export async function unreadNotificationCount(userId: string) {
  return prisma.notification.count({ where: { userId, readAt: null } });
}
