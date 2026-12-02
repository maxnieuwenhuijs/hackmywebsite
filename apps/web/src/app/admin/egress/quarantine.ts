import { audit } from "@/lib/audit";
import { ipInCidr, normalizeIp } from "@/lib/abuse";
import { prisma } from "@/lib/db";

// The one place that changes the state of an egress address. Used by the egress
// console and by the abuse desk, so both write the same row and the same audit trail.
// Not a server action: callers have already passed requireAdmin().

export type IpChange =
  | { ok: true; ip: string; poolId: string | null; cidr: string | null; changed: boolean }
  | { ok: false; error: "ip" | "reason" };

/** The range one of our pools gives this address, if any. */
export async function poolForIp(ip: string): Promise<{ id: string; cidr: string } | null> {
  const pools = await prisma.egressPool.findMany({ select: { id: true, cidr: true } });
  return pools.find((pool) => ipInCidr(ip, pool.cidr)) ?? null;
}

export async function setIpQuarantine(input: {
  ip: string;
  quarantined: boolean;
  reason: string;
  /** Audit actor, "admin:<email>". */
  actor: string;
  /** The abuse ticket this belongs to, when there is one. */
  ticket?: { id: string; reference: string } | null;
}): Promise<IpChange> {
  const ip = normalizeIp(input.ip);
  if (!ip) return { ok: false, error: "ip" };
  const reason = input.reason.trim();
  if (reason.length < 10 || reason.length > 1000) return { ok: false, error: "reason" };

  const pool = await poolForIp(ip);
  const status = input.quarantined ? "QUARANTINED" : "ACTIVE";
  const changed = await prisma.$transaction(async (tx) => {
    const before = await tx.egressIpState.findUnique({ where: { ip } });
    if ((before?.status ?? "ACTIVE") === status) return false;
    await tx.egressIpState.upsert({
      where: { ip },
      create: { ip, poolId: pool?.id ?? null, status, reason, ticketId: input.ticket?.id ?? null, updatedBy: input.actor },
      update: { poolId: pool?.id ?? null, status, reason, ticketId: input.ticket?.id ?? before?.ticketId ?? null, updatedBy: input.actor },
    });
    await audit({
      actor: input.actor,
      action: input.quarantined ? "egress.ip.quarantine" : "egress.ip.release",
      target: `ip:${ip}`,
      meta: { reason, pool: pool?.cidr ?? null, previous: before?.status ?? "ACTIVE", ticket: input.ticket?.reference ?? null },
      tx,
    });
    if (input.ticket) {
      // The same step on the ticket's own timeline.
      await audit({
        actor: input.actor,
        action: input.quarantined ? "abuse.ticket.quarantine_ip" : "abuse.ticket.release_ip",
        target: `abuse:${input.ticket.reference}`,
        meta: { ip, reason },
        tx,
      });
    }
    return true;
  });
  return { ok: true, ip, poolId: pool?.id ?? null, cidr: pool?.cidr ?? null, changed };
}
