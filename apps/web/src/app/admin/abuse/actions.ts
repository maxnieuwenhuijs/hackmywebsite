"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { Prisma } from "@prisma/client";
import {
  ABUSE_CHANNELS,
  ABUSE_NATURES,
  ABUSE_RESOLUTIONS,
  authorizationSummary,
  defaultDeadline,
  normalizeIp,
  normalizeTarget,
  parseUtcInput,
  readSnapshot,
  senderDomain,
} from "@/lib/abuse";
import { alertTicketCreated } from "@/lib/abuse-alerts";
import { audit } from "@/lib/audit";
import { requireAdmin, requireStaffAction } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { setIpQuarantine } from "../egress/quarantine";
import { createTicket, loadAuthorizationSnapshot } from "./data";
import { LIST, appendLine, back, field, landing, lines, oneOf, stamp, ticketOrBack, ticketPath, ticketTransaction } from "./form";

// The abuse desk's actions on the ticket itself (docs/ABUSE-RESPONSE.md). Each one:
// requireAdmin() first, then the role check (S3d), validate, change, and write an audit row
// with target abuse:<reference> in the same transaction. Those rows are the ticket's timeline.
// Working the ticket (log, correct, link, acknowledge, close, reopen) is open to the Support
// role; quarantining the source address needs Ops. Stopping runs and holds are in contain-actions.ts.

export async function createTicketAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "abuse.ticket.create");
  const form = `${LIST}/new`;
  const sender = field(formData, "sender").slice(0, 320);
  const channel = oneOf(field(formData, "channel"), ABUSE_CHANNELS);
  const nature = oneOf(field(formData, "nature"), ABUSE_NATURES);
  if (!sender || !channel || !nature) back(form, "error", "required");

  const now = new Date();
  const receivedRaw = field(formData, "receivedAt");
  const receivedAt = receivedRaw ? parseUtcInput(receivedRaw) : now;
  if (!receivedAt || receivedAt.getTime() > now.getTime() + 5 * 60_000) back(form, "error", "received");
  const deadlineRaw = field(formData, "deadlineAt");
  const stated = deadlineRaw ? parseUtcInput(deadlineRaw) : null;
  if (deadlineRaw && !stated) back(form, "error", "deadline");
  const occurredRaw = field(formData, "occurredAt");
  const occurredAt = occurredRaw ? parseUtcInput(occurredRaw) : null;
  if (occurredRaw && !occurredAt) back(form, "error", "occurred");

  const ipRaw = field(formData, "sourceIp");
  const sourceIp = ipRaw ? normalizeIp(ipRaw) : null;
  if (ipRaw && !sourceIp) back(form, "error", "ip");
  const targetRaw = field(formData, "target");
  const target = targetRaw ? normalizeTarget(targetRaw) : null;
  if (targetRaw && !target) back(form, "error", "target");

  const rawMessage = lines(formData.get("rawMessage")).slice(0, 200_000);
  let notes = field(formData, "notes").slice(0, 10_000) || null;
  // No deadline in the notice: the provider's usual Remedy Period is assumed, and the log says so.
  const deadlineAt = stated ?? defaultDeadline(receivedAt);
  if (!stated) notes = appendLine(notes, "Deadline assumed: the notice named none, so 24 hours from receipt. Ask the sender for the exact deadline.");

  const ticket = await ticketTransaction(async (tx) => {
    const created = await createTicket(
      {
        receivedAt,
        channel,
        sender,
        senderDomain: senderDomain(sender),
        providerNoticeId: field(formData, "providerNoticeId").slice(0, 190) || null,
        deadlineAt,
        sourceIp,
        target,
        occurredAt,
        nature,
        rawMessage: rawMessage.trim() ? rawMessage : null,
        notes,
        createdBy: admin.actor,
      },
      tx,
    );
    await audit({
      actor: admin.actor,
      action: "abuse.ticket.create",
      target: `abuse:${created.reference}`,
      meta: { channel, nature, sender, sourceIp, target, deadlineAt: deadlineAt.toISOString(), deadlineAssumed: !stated },
      userId: admin.userId,
      tx,
    });
    return created;
  });
  // The desk is told by mail that a ticket exists, so the notice does not wait for somebody
  // to look at the console. Never throws: what cannot be sent now is sent by the abuse job.
  await alertTicketCreated(ticket.id);
  revalidatePath(LIST);
  redirect(`${ticketPath(ticket.id)}?ok=created`);
}

export async function updateTicketAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "abuse.ticket.update");
  const ticket = await ticketOrBack(field(formData, "id"));
  const path = ticketPath(ticket.id);
  if (ticket.status === "closed") back(path, "error", "closed");

  // The form shows times to the minute. A time that was not touched keeps its stored seconds.
  const dateField = (name: "deadlineAt" | "occurredAt" | "runStoppedAt"): Date | null | undefined => {
    const raw = field(formData, name);
    if (!raw) return null;
    const parsed = parseUtcInput(raw);
    if (!parsed) return undefined;
    const stored = ticket[name];
    return stored && Math.floor(stored.getTime() / 60_000) === Math.floor(parsed.getTime() / 60_000) ? stored : parsed;
  };
  const deadlineAt = dateField("deadlineAt");
  const occurredAt = dateField("occurredAt");
  const runStoppedAt = dateField("runStoppedAt");
  if (deadlineAt === undefined || occurredAt === undefined || runStoppedAt === undefined) back(path, "error", "date");
  const ipRaw = field(formData, "sourceIp");
  const sourceIp = ipRaw ? normalizeIp(ipRaw) : null;
  if (ipRaw && !sourceIp) back(path, "error", "ip");
  const targetRaw = field(formData, "target");
  const target = targetRaw ? normalizeTarget(targetRaw) : null;
  if (targetRaw && !target) back(path, "error", "target");

  const next = {
    providerNoticeId: field(formData, "providerNoticeId").slice(0, 190) || null,
    deadlineAt,
    occurredAt,
    runStoppedAt,
    sourceIp,
    target,
    evidenceRef: field(formData, "evidenceRef").slice(0, 2000) || null,
    actionTaken: field(formData, "actionTaken").slice(0, 5000) || null,
    notes: field(formData, "notes").slice(0, 10_000) || null,
  };
  const same = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);
  const changed = (Object.keys(next) as Array<keyof typeof next>).filter((key) => !same(next[key], ticket[key]));
  if (changed.length === 0) back(path, "ok", "unchanged");

  const short = (value: unknown) => (value instanceof Date ? value.toISOString() : typeof value === "string" ? value.slice(0, 200) : value);
  const facts = changed.filter((key) => !["notes", "actionTaken", "evidenceRef"].includes(key));
  await ticketTransaction(async (tx) => {
    await tx.abuseTicket.update({ where: { id: ticket.id }, data: next });
    await audit({
      actor: admin.actor,
      action: "abuse.ticket.update",
      target: `abuse:${ticket.reference}`,
      meta: {
        changed,
        before: Object.fromEntries(facts.map((key) => [key, short(ticket[key])])),
        after: Object.fromEntries(facts.map((key) => [key, short(next[key])])),
      } as Record<string, unknown>,
      userId: admin.userId,
      tx,
    });
  });
  revalidatePath(path);
  redirect(`${path}?ok=updated`);
}

export async function linkRunAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "abuse.ticket.link_run");
  const ticket = await ticketOrBack(field(formData, "id"));
  const path = ticketPath(ticket.id);
  if (ticket.status === "closed") back(path, "error", "closed");
  const runId = field(formData, "runId");
  const snapshot = runId ? await loadAuthorizationSnapshot(runId) : null;
  if (!snapshot) back(path, "error", "run");

  const summary = authorizationSummary(snapshot);
  await ticketTransaction(async (tx) => {
    await tx.abuseTicket.update({
      where: { id: ticket.id },
      data: {
        runId: snapshot.run.id,
        userId: snapshot.account.userId,
        // The record is frozen here. Later changes to the domain or the run do not touch it.
        authorization: snapshot as unknown as Prisma.InputJsonValue,
        authorizationType: summary.type,
        authorizationAt: summary.at,
        target: ticket.target ?? snapshot.run.host,
        sourceIp: ticket.sourceIp ?? normalizeIp(snapshot.run.egressIp),
      },
    });
    await audit({
      actor: admin.actor,
      action: "abuse.ticket.link_run",
      target: `abuse:${ticket.reference}`,
      meta: { runId: snapshot.run.id, previousRunId: ticket.runId, recordComplete: snapshot.complete, gaps: snapshot.gaps },
      userId: snapshot.account.userId,
      tx,
    });
  });
  revalidatePath(path);
  redirect(`${path}?ok=${snapshot.complete ? "linked" : "linked-gaps"}${landing("#record")}`);
}

export async function unlinkRunAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "abuse.ticket.unlink_run");
  const ticket = await ticketOrBack(field(formData, "id"));
  const path = ticketPath(ticket.id);
  if (ticket.status === "closed") back(path, "error", "closed");
  if (!ticket.runId) back(path, "ok", "unchanged");
  await ticketTransaction(async (tx) => {
    await tx.abuseTicket.update({
      where: { id: ticket.id },
      // Prisma.DbNull is how a JSON column is cleared.
      data: { runId: null, userId: null, authorization: Prisma.DbNull, authorizationType: null, authorizationAt: null },
    });
    await audit({
      actor: admin.actor,
      action: "abuse.ticket.unlink_run",
      target: `abuse:${ticket.reference}`,
      meta: { runId: ticket.runId },
      tx,
    });
  });
  revalidatePath(path);
  redirect(`${path}?ok=unlinked${landing("#find")}`);
}

export async function acknowledgeTicketAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "abuse.ticket.acknowledge");
  const ticket = await ticketOrBack(field(formData, "id"));
  const path = ticketPath(ticket.id);
  if (ticket.status === "closed") back(path, "error", "closed");
  if (ticket.firstResponseAt) back(path, "ok", "already-acknowledged");
  const now = new Date();
  await ticketTransaction(async (tx) => {
    const updated = await tx.abuseTicket.updateMany({
      where: { id: ticket.id, firstResponseAt: null },
      data: { firstResponseAt: now, status: "acknowledged" },
    });
    if (updated.count !== 1) return;
    await audit({
      actor: admin.actor,
      action: "abuse.ticket.acknowledge",
      target: `abuse:${ticket.reference}`,
      meta: { minutesAfterReceipt: Math.round((now.getTime() - ticket.receivedAt.getTime()) / 60_000) },
      tx,
    });
  });
  revalidatePath(path);
  redirect(`${path}?ok=acknowledged${landing("#respond")}`);
}

export async function quarantineSourceIpAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "egress.ip.quarantine");
  const ticket = await ticketOrBack(field(formData, "id"));
  const path = ticketPath(ticket.id);
  if (ticket.status === "closed") back(path, "error", "closed");
  if (formData.get("confirm") !== "on") back(path, "error", "confirm", "#contain");
  if (!ticket.sourceIp) back(path, "error", "no-ip", "#contain");

  const result = await setIpQuarantine({
    ip: ticket.sourceIp,
    quarantined: true,
    reason: field(formData, "reason"),
    actor: admin.actor,
    ticket: { id: ticket.id, reference: ticket.reference },
  });
  if (!result.ok) back(path, "error", result.error === "reason" ? "reason" : "ip", "#contain");
  if (result.changed) {
    await prisma.abuseTicket.update({
      where: { id: ticket.id },
      data: { actionTaken: appendLine(ticket.actionTaken, `${stamp(new Date())}: quarantined ${result.ip}.`) },
    });
  }
  revalidatePath(path);
  revalidatePath("/admin/egress");
  redirect(`${path}?ok=${result.changed ? "ip-quarantined" : "ip-already-quarantined"}${landing("#contain")}`);
}

export async function closeTicketAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "abuse.ticket.close");
  const ticket = await ticketOrBack(field(formData, "id"));
  const path = ticketPath(ticket.id);
  if (ticket.status === "closed") back(path, "ok", "already-closed");
  const resolution = oneOf(field(formData, "resolution"), ABUSE_RESOLUTIONS);
  if (!resolution) back(path, "error", "resolution", "#close");
  const note = field(formData, "note").slice(0, 2000);
  if (note.length < 10) back(path, "error", "note", "#close");
  if (formData.get("confirm") !== "on") back(path, "error", "confirm", "#close");
  // "Authorized" is a claim towards the provider. It needs the record to back it.
  const snapshot = readSnapshot(ticket.authorization);
  if (resolution === "authorized" && !snapshot?.complete) back(path, "error", "no-record", "#close");

  const now = new Date();
  const providerConfirmed = formData.get("providerConfirmed") === "on";
  await ticketTransaction(async (tx) => {
    const updated = await tx.abuseTicket.updateMany({
      where: { id: ticket.id, status: { not: "closed" } },
      data: {
        status: "closed",
        resolution,
        resolvedAt: now,
        closedBy: admin.email,
        providerConfirmed,
        notes: appendLine(ticket.notes, `${stamp(now)}, closed by ${admin.email}: ${note}`),
      },
    });
    if (updated.count !== 1) return;
    await audit({
      actor: admin.actor,
      action: "abuse.ticket.close",
      target: `abuse:${ticket.reference}`,
      meta: { resolution, providerConfirmed, hoursOpen: Math.round((now.getTime() - ticket.receivedAt.getTime()) / 3_600_000) },
      tx,
    });
  });
  revalidatePath(path);
  revalidatePath(LIST);
  redirect(`${path}?ok=closed`);
}

export async function reopenTicketAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "abuse.ticket.reopen");
  const ticket = await ticketOrBack(field(formData, "id"));
  const path = ticketPath(ticket.id);
  if (ticket.status !== "closed") back(path, "ok", "unchanged");
  const reason = field(formData, "reason").slice(0, 1000);
  if (reason.length < 10) back(path, "error", "reason", "#close");
  const now = new Date();
  await ticketTransaction(async (tx) => {
    await tx.abuseTicket.update({
      where: { id: ticket.id },
      data: {
        status: ticket.firstResponseAt ? "acknowledged" : "open",
        resolution: null,
        resolvedAt: null,
        closedBy: null,
        providerConfirmed: false,
        notes: appendLine(ticket.notes, `${stamp(now)}, reopened by ${admin.email}: ${reason}`),
      },
    });
    await audit({
      actor: admin.actor,
      action: "abuse.ticket.reopen",
      target: `abuse:${ticket.reference}`,
      meta: { reason, previousResolution: ticket.resolution, previouslyResolvedAt: ticket.resolvedAt?.toISOString() ?? null },
      tx,
    });
  });
  revalidatePath(path);
  revalidatePath(LIST);
  redirect(`${path}?ok=reopened`);
}
