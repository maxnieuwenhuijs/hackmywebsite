import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requestMeta } from "@/lib/request-meta";

// One way to write the audit trail, so every row has the same shape.
//
// actor   who did it:   "admin:<email>", "customer:<email>", "worker:<name>", "system"
// action  what, dotted: "run.cancel", "domain.approve", "abuse.ticket.close"
// target  on what:      "run:<id>", "domain:<id>", "user:<id>", "abuse:<reference>", "ip:<address>"
// meta    small facts needed to understand the row later. Never secrets, codes, tokens or report content.
//
// The caller's IP and user agent are added automatically. A failed audit write throws:
// an action that must be audited does not happen silently without its row.

export type AuditInput = {
  actor: string;
  action: string;
  target?: string | null;
  meta?: Record<string, unknown>;
  /** The account the row is about or performed by, when there is one. */
  userId?: string | null;
  /** Pass explicitly when there is no request (jobs), or to reuse values already read. */
  ip?: string | null;
  userAgent?: string | null;
  /** Write inside the caller's transaction. */
  tx?: Prisma.TransactionClient;
};

export async function audit(input: AuditInput) {
  const explicit = input.ip !== undefined || input.userAgent !== undefined;
  const meta = explicit ? { ip: input.ip ?? null, userAgent: input.userAgent ?? null } : await requestMeta();
  const client = input.tx ?? prisma;
  return client.auditLog.create({
    data: {
      actor: input.actor.slice(0, 190),
      action: input.action.slice(0, 190),
      target: input.target ? input.target.slice(0, 190) : null,
      meta: (input.meta ?? undefined) as Prisma.InputJsonValue | undefined,
      userId: input.userId ?? null,
      ip: meta.ip,
      userAgent: meta.userAgent ? meta.userAgent.slice(0, 190) : null,
    },
  });
}

export function adminActor(email: string | null | undefined) {
  return `admin:${(email || "unknown").toLowerCase()}`;
}

export function customerActor(email: string | null | undefined) {
  return `customer:${(email || "unknown").toLowerCase()}`;
}
