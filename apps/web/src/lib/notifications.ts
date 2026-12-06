import type { Notification } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { kickOutboxRow, queueEmail } from "@/lib/email-sender";
import { i18nFor, withAmounts, type I18n, type Values } from "@/i18n/mail";
import { englishMessages } from "@/i18n/messages";
import { userLocale } from "@/lib/user-locale";

// In-app notifications, and the same message by mail when the caller asks for it.
//
// A notification never carries a secret: no code and no delivery token in title, body or href.
// Codes travel by mail only, through queueEmail({ code }).

const COLUMN = 190;

function clip(value: string, max = COLUMN) {
  const text = String(value ?? "").trim();
  return text.length > max ? `${text.slice(0, max - 3).trimEnd()}...` : text;
}

/** What the button in the mail says, from where it leads (notifications.cta.*). */
function ctaKey(href: string) {
  if (href.startsWith("/assessments")) return "assessment";
  if (href.startsWith("/wallet")) return "wallet";
  if (href.startsWith("/domains")) return "domains";
  if (href.startsWith("/report-key")) return "reportKey";
  if (href.startsWith("/delivery")) return "delivery";
  if (href.startsWith("/notifications")) return "notifications";
  return "portal";
}

function hasEnglish(path: string): boolean {
  let node: unknown = englishMessages;
  for (const part of path.split(".")) {
    if (!node || typeof node !== "object") return false;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string";
}

/**
 * Title and body of a notification in one language. A row with a message key is rendered from
 * notifications.<key>.title / .body with its stored values; an older row shows its stored text.
 */
export function renderNotification(
  row: { title: string; body: string | null; messageKey?: string | null; messageParams?: unknown },
  i18n: I18n,
): { title: string; body: string | null } {
  const key = row.messageKey;
  if (!key || !hasEnglish(`notifications.${key}.title`)) return { title: row.title, body: row.body };
  const params = row.messageParams && typeof row.messageParams === "object" ? (row.messageParams as Values) : {};
  const values = withAmounts(params, i18n.f);
  const title = clip(i18n.t(`notifications.${key}.title`, values));
  const body = hasEnglish(`notifications.${key}.body`) ? i18n.t(`notifications.${key}.body`, values) : row.body;
  return { title, body };
}

/**
 * Tell a customer something in the portal. With `email: true` the same message is also
 * mailed to the account address (house template, queued, retried in the background).
 * The mail never blocks or fails the caller.
 *
 * Pass `key` (under notifications.*) with `params` to have the title and body rendered in the reader's
 * language, in the portal and in the mail. The stored title and body are then the English text.
 * Values named "...Cents" are formatted as amounts in the reader's locale.
 */
export async function notify(input: {
  userId: string;
  kind: string;
  title?: string;
  body?: string;
  key?: string;
  params?: Values;
  href?: string;
  email?: boolean;
}): Promise<Notification> {
  const key = input.key && hasEnglish(`notifications.${input.key}.title`) ? input.key : null;
  const params = key ? cleanParams(input.params) : null;
  const english = key ? renderNotification({ title: "", body: input.body ?? null, messageKey: key, messageParams: params }, i18nFor("en")) : null;
  const title = clip(english ? english.title : input.title ?? "");
  const body = english ? english.body : input.body ?? null;
  // A link that does not fit the column would be cut in half: better none than a broken one.
  const href = input.href && input.href.length <= COLUMN ? input.href : null;
  const notification = await prisma.notification.create({
    data: {
      userId: input.userId,
      kind: clip(input.kind, 60),
      title,
      body,
      href,
      messageKey: key,
      messageParams: (params ?? undefined) as Prisma.InputJsonValue | undefined,
    },
  });

  if (input.email) {
    try {
      const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { email: true } });
      if (user?.email) {
        const locale = key ? await userLocale(input.userId) : "en";
        const i18n = i18nFor(locale);
        const shown = key ? renderNotification({ title, body, messageKey: key, messageParams: params }, i18n) : { title, body };
        const queued = await queueEmail({
          kind: input.kind,
          to: user.email,
          userId: input.userId,
          subject: shown.title,
          title: shown.title,
          paragraphs: shown.body ? [shown.body] : [],
          cta: href ? { label: i18n.t(`notifications.cta.${ctaKey(href)}`), href } : undefined,
          locale,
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

function cleanParams(values: Values | undefined): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [name, value] of Object.entries(values || {})) {
    if (value === undefined) continue;
    out[name] = value instanceof Date ? value.toISOString() : (value as string | number | boolean | null);
  }
  return out;
}

export async function unreadNotificationCount(userId: string) {
  return prisma.notification.count({ where: { userId, readAt: null } });
}
