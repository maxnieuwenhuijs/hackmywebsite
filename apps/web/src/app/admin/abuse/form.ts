import { redirect } from "next/navigation";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

// Small helpers shared by the abuse desk's server actions: reading a posted form,
// answering with ?ok= or ?error=, adding a line to a ticket's text fields, and the
// transaction that writes on a ticket.
// Not a server action file: nothing here is callable from a browser.

/** The database asks for the transaction to be run again: a deadlock, a lock wait or a write conflict. */
function retryable(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : String(error);
  return code === "P2034" || /deadlock|lock wait timeout|write conflict|record has changed since last read/i.test(message);
}

/**
 * A short transaction that writes on a ticket and its audit row. Read committed: under
 * repeatable read MariaDB refuses the audit row with "Record has changed since last read"
 * when another request wrote to the log a moment earlier, which the abuse desk must never
 * answer with an error page. A refusal that asks for a retry is tried again, three times
 * at most. Every attempt starts from scratch, so nothing is written twice.
 */
export async function ticketTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(work, { isolationLevel: "ReadCommitted", maxWait: 10_000, timeout: 20_000 });
    } catch (error) {
      if (attempt >= 3 || !retryable(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}

export const LIST = "/admin/abuse";
export const HOLDS = "/admin/abuse/holds";

/** Browsers post line breaks as CRLF. Stored text uses plain line feeds. */
export function lines(value: FormDataEntryValue | null): string {
  return String(value ?? "").replace(/\r?\n/g, "\n");
}

export function field(formData: FormData, name: string): string {
  return lines(formData.get(name)).trim();
}

export function oneOf<T extends string>(value: string, allowed: readonly T[]): T | null {
  return (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

export function ticketPath(id: string): string {
  return `${LIST}/${id}`;
}

/**
 * Leave the action with a result code the page turns into a sentence. With an anchor
 * ("#contain") the browser lands on that part of the page, and `step` tells the page
 * to show the sentence there instead of at the top.
 */
export function back(path: string, kind: "ok" | "error", code: string, anchor = ""): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}${kind}=${code}${landing(anchor)}`);
}

/** "#contain" becomes "&step=contain#contain". */
export function landing(anchor: string): string {
  return anchor.startsWith("#") ? `&step=${anchor.slice(1)}${anchor}` : "";
}

export async function ticketOrBack(id: string) {
  const ticket = id ? await prisma.abuseTicket.findUnique({ where: { id } }) : null;
  if (!ticket) back(LIST, "error", "missing");
  return ticket;
}

export function appendLine(existing: string | null, line: string): string {
  return existing ? `${existing.trimEnd()}\n${line}` : line;
}

/** "2026-12-02 14:05 UTC", the form every line in a ticket starts with. */
export function stamp(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
