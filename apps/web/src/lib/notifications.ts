import type { Notification } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { kickOutboxRow, queueEmail } from "@/lib/email-sender";
import { i18nFor, withWritten, type I18n, type Values } from "@/i18n/mail";
import { englishMessages } from "@/i18n/messages";
import { userLocale } from "@/lib/user-locale";

// In-app notifications, and the same message by mail when the caller asks for it.
//
// A notification never carries a secret: no code and no delivery token in title, body or href.
// Codes travel by mail only, through queueEmail({ code }).

const COLUMN = 190;

/** A sentence a notice can be made of: notifications.lines.<name>. */
export type NoticeLine = keyof (typeof import("../../messages/en.json"))["notifications"]["lines"];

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

/** The sentences a notice is made of, after each other. Null when one of them cannot be written. */
function sentences(names: unknown, values: Values, i18n: I18n): string | null {
  if (!Array.isArray(names) || names.length === 0) return null;
  const out: string[] = [];
  for (const name of names) {
    const path = `notifications.lines.${name}`;
    const text = hasEnglish(path) ? i18n.t(path, values) : path;
    if (text === path) return null;
    out.push(text);
  }
  // Japanese and Chinese put no space between sentences.
  return out.join(i18n.locale === "ja" || i18n.locale === "zh" ? "" : " ");
}

/**
 * Title and body of a notification in one language. A row with a message key is rendered from
 * notifications.<key>.title / .body with its stored values, or its body from the sentences stored as
 * "lines"; an older row shows its stored text.
 */
export function renderNotification(
  row: { title: string; body: string | null; messageKey?: string | null; messageParams?: unknown },
  i18n: I18n,
): { title: string; body: string | null } {
  const key = row.messageKey;
  if (!key || !hasEnglish(`notifications.${key}.title`)) return { title: row.title, body: row.body };
  const stored = row.messageParams && typeof row.messageParams === "object" ? (row.messageParams as Record<string, unknown>) : {};
  const { lines, ...params } = stored;
  const values = withWritten(params as Values, i18n.f);
  const title = clip(i18n.t(`notifications.${key}.title`, values));
  if (hasEnglish(`notifications.${key}.body`)) return { title, body: i18n.t(`notifications.${key}.body`, values) };
  return { title, body: sentences(lines, values, i18n) ?? row.body };
}

export type NotifyInput = {
  userId: string;
  kind: string;
  /** Required: a notice without a key in the messages can only be read in English. */
  key: string;
  params?: Values;
  lines?: Array<NoticeLine | null>;
  title?: string;
  body?: string;
  href?: string;
  email?: boolean;
};

/**
 * Tell a customer something in the portal. With `email: true` the same message is also
 * mailed to the account address (house template, queued, retried in the background).
 * The mail never blocks or fails the caller.
 *
 * Pass `key` (under notifications.*) with `params` to have the title and body rendered in the reader's
 * language, in the portal and in the mail. The stored title and body are then the English text.
 * A key without a body of its own gets `lines`: the sentences of notifications.lines that make up the
 * body, in order (a null among them is left out). Values named "...Cents", "...Day" and "...Pcts" are
 * written the reader's way (withWritten in src/i18n/mail.ts).
 */
export async function notify(input: NotifyInput): Promise<Notification> {
  const key = input.key && hasEnglish(`notifications.${input.key}.title`) ? input.key : null;
  const lines = input.lines?.filter((line) => line !== null);
  const params = key ? { ...cleanParams(input.params), ...(lines?.length ? { lines } : {}) } : null;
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
