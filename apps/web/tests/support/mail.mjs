// Reading the fake Resend inbox, and driving the outbox flush.

import { TEST } from "./env.mjs";

export async function inbox({ to, subject, since } = {}) {
  const url = new URL(`${TEST.mailUrl}/__inbox`);
  if (to) url.searchParams.set("to", to.toLowerCase());
  if (subject) url.searchParams.set("subject", subject);
  if (since) url.searchParams.set("since", String(since));
  const response = await fetch(url);
  if (!response.ok) throw new Error(`fake Resend inbox answered ${response.status}. Is the test stack running?`);
  return (await response.json()).messages;
}

/** Poll until a matching mail arrives. Returns the newest match. */
export async function waitForMail({ to, subject, since, timeoutMs = 20_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const messages = await inbox({ to, subject, since });
    if (messages.length) return messages[messages.length - 1];
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`No mail for ${to || "anyone"}${subject ? ` with subject containing "${subject}"` : ""} within ${timeoutMs} ms`);
}

/** Assert that nothing arrives for a while. Returns the (empty) list. */
export async function expectNoMail({ to, subject, since, waitMs = 2500 } = {}) {
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  const messages = await inbox({ to, subject, since });
  if (messages.length) throw new Error(`Expected no mail for ${to}, but found ${messages.length}: ${messages.map((m) => m.subject).join(" | ")}`);
  return messages;
}

/** First URL in the mail (text part first, then html) that matches the pattern. */
export function linkFrom(message, pattern = /https?:\/\/\S+/) {
  const source = `${message.text || ""}\n${(message.html || "").replaceAll("&amp;", "&")}`;
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  for (const match of source.matchAll(new RegExp(pattern.source, flags))) {
    return match[0].replace(/["'<>)\].,]+$/, "");
  }
  return null;
}

export function matchFrom(message, pattern) {
  const source = `${message.text || ""}\n${message.html || ""}`;
  return source.match(pattern);
}

/** Run the outbox flush the way the production cron does. */
export async function flushOutbox() {
  const response = await fetch(`${TEST.appUrl}/api/internal/email/flush`, {
    method: "POST",
    headers: { "x-cron-secret": TEST.cronSecret },
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}
