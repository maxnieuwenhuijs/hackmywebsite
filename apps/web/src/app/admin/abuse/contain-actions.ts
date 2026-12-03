"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { normalizeTarget } from "@/lib/abuse";
import { audit } from "@/lib/audit";
import { requireAdmin, requireStaffAction, type AdminIdentity } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { supportEmail } from "@/lib/email-sender";
import { notify } from "@/lib/notifications";
import { formatUtc, runHasReport, withdrawReportForRun } from "@/lib/report-bundle";
import { placeHold, resolveHold } from "@/lib/run-lifecycle";
import { bareHost, stopAddressNow, stopRunNow, type StoppedRun } from "./containment";
import { HOLDS, appendLine, back, field, landing, oneOf, stamp, ticketOrBack, ticketPath, ticketTransaction } from "./form";

// Containment from the abuse desk (docs/ABUSE-RESPONSE.md step 5): stop a run, stop
// every run on an address, place a hold, lift or reject one, withdraw the report of a
// finished run. Each action: requireAdmin() first and the Ops role (S3d), a written reason and an explicit tick,
// the change through the module that owns it (which writes its own audit rows), and in
// the same request the stop time, a line of "action taken" and an audit row on the ticket.

type Ticket = { id: string; reference: string; actionTaken: string | null; runStoppedAt: Date | null };

const reasonOf = (formData: FormData) => field(formData, "reason").replace(/\s+/g, " ").slice(0, 1000);

/**
 * Write what a stop did onto the ticket: the time, one line per run, and a timeline row.
 * Returns false when that failed. The stop itself has happened by then and is in the
 * audit log of the run, so the caller says so instead of losing the answer in an error page.
 */
async function recordStops(ticket: Ticket, admin: AdminIdentity, stops: StoppedRun[], action: string, meta: Record<string, unknown>): Promise<boolean> {
  // "Stopped at" is the moment the last run was under a stop: a waiting run ended then,
  // a working run got its order then. An order that was already there keeps its own time.
  const times = stops.map((stop) => stop.at?.getTime()).filter((time): time is number => typeof time === "number");
  const stoppedAt = times.length ? new Date(Math.max(...times)) : null;
  try {
    await ticketTransaction(async (tx) => {
      const fresh = await tx.abuseTicket.findUniqueOrThrow({ where: { id: ticket.id }, select: { actionTaken: true, runStoppedAt: true } });
      let actionTaken = fresh.actionTaken;
      for (const stop of stops) actionTaken = appendLine(actionTaken, stop.line);
      await tx.abuseTicket.update({
        where: { id: ticket.id },
        data: { actionTaken: (actionTaken || "").slice(-5000) || null, ...(stoppedAt && !fresh.runStoppedAt ? { runStoppedAt: stoppedAt } : {}) },
      });
      await audit({
        actor: admin.actor,
        action,
        target: `abuse:${ticket.reference}`,
        meta: { ...meta, runs: stops.map((stop) => ({ runId: stop.runId, result: stop.result, charge: stop.charge })) },
        userId: admin.userId,
        tx,
      });
    });
    return true;
  } catch (error) {
    console.error(`[abuse] the stop for ticket ${ticket.reference} went through, but could not be written on the ticket:`, error instanceof Error ? error.message : error);
    return false;
  }
}

export async function stopRunAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "run.kill");
  const ticket = await ticketOrBack(field(formData, "id"));
  const path = ticketPath(ticket.id);
  if (ticket.status === "closed") back(path, "error", "closed");
  if (formData.get("confirm") !== "on") back(path, "error", "confirm", "#contain");
  const reason = reasonOf(formData);
  if (reason.length < 10) back(path, "error", "reason", "#contain");
  if (!ticket.runId) back(path, "error", "no-run", "#contain");

  const stop = await stopRunNow({ runId: ticket.runId, reason: `Abuse ticket ${ticket.reference}: ${reason}`, actor: admin.actor, ticketId: ticket.id });
  const recorded = await recordStops(ticket, admin, [stop], "abuse.ticket.stop_run", { runId: ticket.runId, reason });
  revalidatePath(path);
  // An order that did not take hold is a problem to act on, not a result.
  if (stop.result === "not-stopped") back(path, "error", "stop-not-stopped", "#contain");
  if (!recorded) back(path, "error", "stop-unrecorded", "#contain");
  redirect(`${path}?ok=stop-${stop.result}${stop.charge ? `&charge=${stop.charge}` : ""}${landing("#contain")}`);
}

export async function stopAddressAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "run.kill_address");
  const ticket = await ticketOrBack(field(formData, "id"));
  const path = ticketPath(ticket.id);
  if (ticket.status === "closed") back(path, "error", "closed");
  if (formData.get("confirm") !== "on") back(path, "error", "confirm", "#contain");
  const reason = reasonOf(formData);
  if (reason.length < 10) back(path, "error", "reason", "#contain");
  if (!ticket.sourceIp) back(path, "error", "no-ip", "#contain");

  const stops = await stopAddressNow({ ip: ticket.sourceIp, reason: `Abuse ticket ${ticket.reference}: ${reason}`, actor: admin.actor, ticketId: ticket.id });
  if (stops.length === 0) back(path, "ok", "stop-address-none", "#contain");
  const recorded = await recordStops(ticket, admin, stops, "abuse.ticket.stop_address", { ip: ticket.sourceIp, reason });
  revalidatePath(path);
  if (stops.some((stop) => stop.result === "not-stopped")) back(path, "error", "stop-address-partial", "#contain");
  if (!recorded) back(path, "error", "stop-unrecorded", "#contain");
  redirect(`${path}?ok=stop-address&n=${stops.length}${landing("#contain")}`);
}

/**
 * Q&A S26 and R28: the run of a ticket finished with a report, and its authorization
 * proves invalid. The report is taken away for good (report-bundle.withdrawReportForRun:
 * codes, record and file, with the audit row report.withdraw), the customer is told why
 * by notice and mail, and the ticket gets its line and its timeline row.
 */
export async function withdrawReportAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "report.withdraw");
  const ticket = await ticketOrBack(field(formData, "id"));
  const path = ticketPath(ticket.id);
  if (ticket.status === "closed") back(path, "error", "closed");
  if (formData.get("confirm") !== "on") back(path, "error", "confirm", "#contain");
  // The customer reads this reason, so it is kept to a few plain sentences.
  const reason = reasonOf(formData).slice(0, 500);
  if (reason.length < 10) back(path, "error", "reason", "#contain");
  if (!ticket.runId) back(path, "error", "no-run", "#contain");
  const run = await prisma.run.findUnique({
    where: { id: ticket.runId },
    select: { id: true, host: true, status: true, userId: true, finishedAt: true, bundle: { select: { id: true } } },
  });
  if (!run) back(path, "error", "run", "#contain");
  // Only a run that ended with a report has one to withdraw. A stale page finds nothing to do.
  if (!runHasReport(run.status) || !run.bundle) back(path, "ok", "withdraw-none", "#contain");

  const { withdrawn } = await withdrawReportForRun({ runId: run.id, reason: `Abuse ticket ${ticket.reference}: ${reason}`, actor: admin.actor });
  if (!withdrawn) back(path, "ok", "withdraw-none", "#contain");

  // The customer hears it once, in plain words, with the reason staff wrote.
  const why = /[.!?]$/.test(reason) ? reason : `${reason}.`;
  let told = true;
  try {
    await notify({
      userId: run.userId,
      kind: "report_withdrawn",
      title: `Report withdrawn for ${run.host}`,
      body:
        `Our abuse desk withdrew the sealed report of your assessment of ${run.host}${run.finishedAt ? `, finished on ${formatUtc(run.finishedAt)}` : ""}. ` +
        `The sealed file and its delivery codes are deleted, so the report can no longer be opened. The reason: ${why} ` +
        `Questions about this: ${supportEmail()}.`,
      href: `/assessments/${run.id}`,
      email: true,
    });
  } catch (error) {
    told = false;
    console.error(`[abuse] the report of run ${run.id} was withdrawn, but the customer was not told:`, error instanceof Error ? error.message : error);
  }

  const line = `${stamp(new Date())}: withdrew the report of run ${run.id} (${run.host}). Its delivery codes and the sealed file are deleted. ${
    told ? "The customer was told why by notice and mail." : "The customer could not be told automatically."
  }`;
  let recorded = true;
  try {
    await ticketTransaction(async (tx) => {
      const fresh = await tx.abuseTicket.findUniqueOrThrow({ where: { id: ticket.id }, select: { actionTaken: true } });
      await tx.abuseTicket.update({ where: { id: ticket.id }, data: { actionTaken: appendLine(fresh.actionTaken, line).slice(-5000) } });
      await audit({
        actor: admin.actor,
        action: "abuse.ticket.withdraw_report",
        target: `abuse:${ticket.reference}`,
        meta: { runId: run.id, reason, customerTold: told },
        userId: admin.userId,
        tx,
      });
    });
  } catch (error) {
    recorded = false;
    console.error(`[abuse] the report of run ${run.id} was withdrawn, but it could not be written on ticket ${ticket.reference}:`, error instanceof Error ? error.message : error);
  }
  revalidatePath(path);
  if (!told) back(path, "error", "withdraw-unnotified", "#contain");
  if (!recorded) back(path, "error", "withdraw-unrecorded", "#contain");
  redirect(`${path}?ok=report-withdrawn${landing("#contain")}`);
}

export async function placeHoldAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "hold.place");
  // From a ticket the scope comes from the ticket itself. On the holds page staff name it.
  const ticketId = field(formData, "ticketId");
  const ticket = ticketId ? await ticketOrBack(ticketId) : null;
  const home = ticket ? ticketPath(ticket.id) : HOLDS;
  const anchor = ticket ? "#contain" : "";
  if (ticket?.status === "closed") back(home, "error", "closed");
  if (formData.get("confirm") !== "on") back(home, "error", "confirm", anchor);
  const reason = reasonOf(formData).slice(0, 190);
  if (reason.length < 10) back(home, "error", "reason", anchor);
  const scope = oneOf(field(formData, "scope"), ["run", "customer", "host"] as const);
  if (!scope) back(home, "error", "hold-scope", anchor);

  const value = field(formData, "value");
  let target: { runId: string } | { userId: string } | { host: string } | null = null;
  if (scope === "run") {
    const runId = ticket ? ticket.runId : value;
    const run = runId ? await prisma.run.findUnique({ where: { id: runId }, select: { id: true } }) : null;
    if (run) target = { runId: run.id };
  } else if (scope === "customer") {
    const user = ticket
      ? ticket.userId
        ? await prisma.user.findUnique({ where: { id: ticket.userId }, select: { id: true } })
        : null
      : value
        ? await prisma.user.findUnique({ where: { email: value.toLowerCase() }, select: { id: true } })
        : null;
    if (user) target = { userId: user.id };
  } else {
    const host = normalizeTarget(ticket ? ticket.target : value);
    if (host && host.includes(".")) target = { host: bareHost(host) };
  }
  if (!target) back(home, "error", "hold-target", anchor);

  const existing = await prisma.abuseFlag.findFirst({ where: { status: "open", ...target }, select: { id: true } });
  if (existing) back(home, "ok", "hold-exists", anchor);

  const { flagId } = await placeHold({ ...target, reason, actor: admin.actor, ticketId: ticket?.id });
  if (ticket) {
    const what = "runId" in target ? `run ${target.runId}` : "userId" in target ? "the customer's account" : `host ${target.host}`;
    await ticketTransaction(async (tx) => {
      const fresh = await tx.abuseTicket.findUniqueOrThrow({ where: { id: ticket.id }, select: { actionTaken: true } });
      await tx.abuseTicket.update({
        where: { id: ticket.id },
        data: { actionTaken: appendLine(fresh.actionTaken, `${stamp(new Date())}: placed a hold on ${what}. Runs under it do not start.`).slice(-5000) },
      });
      await audit({ actor: admin.actor, action: "abuse.ticket.place_hold", target: `abuse:${ticket.reference}`, meta: { flagId, scope, reason }, userId: admin.userId, tx });
    });
    revalidatePath(home);
  }
  revalidatePath(HOLDS);
  redirect(`${home}?ok=hold-placed${landing(anchor)}`);
}

export async function resolveHoldAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "hold.resolve");
  // Decided from a ticket or from the holds page: the answer goes back to where it was asked.
  const ticketId = field(formData, "ticketId");
  const from = ticketId ? await prisma.abuseTicket.findUnique({ where: { id: ticketId }, select: { id: true } }) : null;
  const home = from ? ticketPath(from.id) : HOLDS;
  const anchor = from ? "#contain" : "";
  const decision = oneOf(field(formData, "decision"), ["release", "reject"] as const);
  const flag = await prisma.abuseFlag.findUnique({ where: { id: field(formData, "flagId") } });
  if (!flag || !decision) back(home, "error", "hold-missing", anchor);
  if (flag.status !== "open") back(home, "ok", "hold-decided", anchor);
  if (formData.get("confirm") !== "on") back(home, "error", "confirm", anchor);
  const note = reasonOf(formData);
  if (note.length < 10) back(home, "error", "reason", anchor);

  const { affectedRunIds } = await resolveHold({ flagId: flag.id, decision, actor: admin.actor, note });

  // The decision is written on the ticket the hold came from, and on the ticket it was decided from.
  const now = new Date();
  const count = affectedRunIds.length;
  const line =
    decision === "release"
      ? `${stamp(now)}: lifted the hold (${flag.reason}). ${count} run${count === 1 ? "" : "s"} went back in line.`
      : `${stamp(now)}: rejected under the hold (${flag.reason}). ${count} run${count === 1 ? " was" : "s were"} stopped at no charge to the customer.`;
  const ticketIds = [...new Set([flag.ticketId, from?.id].filter((id): id is string => Boolean(id)))];
  const tickets = ticketIds.length ? await prisma.abuseTicket.findMany({ where: { id: { in: ticketIds } }, select: { id: true, reference: true } }) : [];
  for (const ticket of tickets) {
    await ticketTransaction(async (tx) => {
      const fresh = await tx.abuseTicket.findUniqueOrThrow({ where: { id: ticket.id }, select: { actionTaken: true, runStoppedAt: true } });
      await tx.abuseTicket.update({
        where: { id: ticket.id },
        data: {
          actionTaken: appendLine(fresh.actionTaken, line).slice(-5000),
          ...(decision === "reject" && count > 0 && !fresh.runStoppedAt ? { runStoppedAt: now } : {}),
        },
      });
      await audit({
        actor: admin.actor,
        action: decision === "release" ? "abuse.ticket.release_hold" : "abuse.ticket.reject_hold",
        target: `abuse:${ticket.reference}`,
        meta: { flagId: flag.id, note, runs: affectedRunIds },
        userId: admin.userId,
        tx,
      });
    });
    revalidatePath(ticketPath(ticket.id));
  }
  revalidatePath(HOLDS);
  redirect(`${home}?ok=hold-${decision === "release" ? "released" : "rejected"}&n=${count}${landing(anchor)}`);
}
