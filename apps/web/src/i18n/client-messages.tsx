import { I18nProvider } from "./client";
import { messagesFor } from "./messages";
import { getLocale } from "./server";
import type { Messages } from "./translator";

/** The namespaces of the root provider: what every page's client components need. */
export const GLOBAL_CLIENT_NAMESPACES = ["languagePicker", "chat", "consent", "portal.shell", "portal.status", "portal.explainer"];

/** Only the given dotted namespaces of a message tree. */
export function pickMessages(messages: Messages, namespaces: string[]): Messages {
  const out: Messages = {};
  for (const namespace of namespaces) {
    const parts = namespace.split(".");
    let source: Messages | string | undefined = messages;
    for (const part of parts) source = typeof source === "object" ? source[part] : undefined;
    if (source === undefined) continue;
    let target = out;
    parts.slice(0, -1).forEach((part) => {
      target[part] = typeof target[part] === "object" ? target[part] : {};
      target = target[part] as Messages;
    });
    target[parts[parts.length - 1]] = source;
  }
  return out;
}

/** Gives the client components inside it the messages of these namespaces, in the request's locale. */
export async function ClientMessages({ namespaces, children }: { namespaces: string[]; children: React.ReactNode }) {
  const locale = await getLocale();
  return (
    <I18nProvider locale={locale} messages={pickMessages(messagesFor(locale), namespaces)}>
      {children}
    </I18nProvider>
  );
}
