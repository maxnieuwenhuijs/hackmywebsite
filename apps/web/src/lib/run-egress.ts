import type { Prisma, Run, Worker } from "@prisma/client";
import { createTicket, loadAuthorizationSnapshot } from "@/app/admin/abuse/data";
import { authorizationSummary, defaultDeadline } from "@/lib/abuse";
import { alertTicketCreated } from "@/lib/abuse-alerts";
import { audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { UNMEASURED_BEATS_LIMIT, canonicalIp, egressVerdict } from "@/lib/request-log-core";
import { finishRun } from "@/lib/run-lifecycle";
import { workerActor } from "@/lib/worker-auth";

// The measured source address of a run (scenario S2 of docs/SIMULATION-OPEN-DECISIONS.md, D2).
//
// Every request of a worker leaves through the egress tunnel (docs/EGRESS-PLAN.md), so the address
// the portal sees a heartbeat come from, behind our own proxy (clientIpFromHeaders, TRUSTED_PROXY_HOPS),
// is the address the run's traffic leaves from. It is stored on the run (Run.sourceIpMeasured) and
// compared, with the address the worker says it observes, against the address the run was given:
//
//   match       stored, the run goes on
//   unmeasured  tolerated once; on the second heartbeat in a row the run ends INCONCLUSIVE,
//               reason "egress address not measured"
//   mismatch    the run ends INCONCLUSIVE at once, reason "egress address mismatch", and the abuse
//               desk gets an alert: a ticket of its own, or a line on the open one about the run or
//               the address
//
// INCONCLUSIVE means no charge and the whole hold released (wallet.settleRun), and no report: what the
// scanner uploaded is withdrawn (run-lifecycle.finishRun). The worker is answered 409 and stops.

export const EGRESS_MISMATCH_REASON = "egress address mismatch";
export const EGRESS_UNMEASURED_REASON = "egress address not measured";
/** The sender of the tickets the portal opens itself (as for a third pause of mailbox codes, S4). */
const PORTAL_SENDER = "hackmywebsite.ai portal (automatic)";
const WORKING = ["RUNNING", "REPORTING"] as const;

export type EgressCheck =
  | { ok: true; measured: string | null }
  | { ok: false; code: "egress_mismatch" | "egress_not_measured"; reason: string; message: string; status: string };

type Addresses = { assigned: string | null; measured: string | null; reported: string | null };

function utcMinute(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function appendLine(text: string | null, line: string): string {
  return text ? `${text}\n${line}` : line;
}

async function quietly(label: string, work: () => Promise<unknown>) {
  try {
    await work();
  } catch (error) {
    console.error(`[egress] ${label} failed`, error instanceof Error ? error.message : error);
  }
}

/**
 * The check of one heartbeat. `measuredIp` is the address the request came from as the route measured
 * it, `reportedIp` the egressIp the worker sent. Returns ok, or the refusal after the run was ended.
 */
export async function checkHeartbeatEgress(input: { run: Run; worker: Worker; measuredIp: string | null; reportedIp: string | null; now: Date }): Promise<EgressCheck> {
  const { run, worker, now } = input;
  const addresses: Addresses = { assigned: run.egressIp, measured: canonicalIp(input.measuredIp), reported: canonicalIp(input.reportedIp) };
  const verdict = egressVerdict(addresses);
  const mine: Prisma.RunWhereInput = { id: run.id, workerId: worker.id, status: { in: [...WORKING] } };

  // The in-process demo worker sends no traffic and is given no address: nothing to compare with.
  if (verdict === "unassigned") return { ok: true, measured: null };

  if (verdict === "match") {
    await prisma.run.updateMany({ where: mine, data: { sourceIpMeasured: addresses.measured, sourceIpMeasuredAt: now, sourceIpUnmeasuredBeats: 0 } });
    // The audit log keeps every address measured for an attempt, also after a requeue clears the column.
    // Not the run's event timeline: a heartbeat is no sign of progress, and the stall check reads that timeline.
    if (run.sourceIpMeasured !== addresses.measured) {
      await quietly("audit", () =>
        audit({
          actor: workerActor(worker),
          action: "run.egress_measured",
          target: `run:${run.id}`,
          userId: run.userId,
          meta: { attempt: run.attempts, measured: addresses.measured, assigned: run.egressIp },
        }),
      );
    }
    return { ok: true, measured: addresses.measured };
  }

  if (verdict === "unmeasured") {
    const beats = run.sourceIpUnmeasuredBeats + 1;
    await prisma.run.updateMany({ where: mine, data: { sourceIpUnmeasuredBeats: beats } });
    if (beats < UNMEASURED_BEATS_LIMIT) return { ok: true, measured: null };
    const status = await stopForEgress(run, worker, "unmeasured", addresses);
    return {
      ok: false,
      code: "egress_not_measured",
      reason: EGRESS_UNMEASURED_REASON,
      message: "The portal could not measure the source address of this run's traffic. Stop all traffic for this run.",
      status,
    };
  }

  // A mismatch. What was measured is kept for the abuse desk, also when it is the wrong address.
  if (addresses.measured) {
    await prisma.run.updateMany({ where: mine, data: { sourceIpMeasured: addresses.measured, sourceIpMeasuredAt: now, sourceIpUnmeasuredBeats: 0 } });
  }
  const status = await stopForEgress(run, worker, "mismatch", addresses);
  await quietly("abuse desk alert", () => raiseEgressAlert(run, worker, addresses, now));
  return {
    ok: false,
    code: "egress_mismatch",
    reason: EGRESS_MISMATCH_REASON,
    message: "The observed source address is not the assigned one. Stop all traffic for this run.",
    status,
  };
}

/** End the run INCONCLUSIVE: no charge, the hold released, no report. Returns the status it has now. */
async function stopForEgress(run: Run, worker: Worker, kind: "mismatch" | "unmeasured", addresses: Addresses): Promise<string> {
  const { assigned, measured, reported } = addresses;
  const error =
    kind === "mismatch"
      ? `${EGRESS_MISMATCH_REASON}: assigned ${assigned}, measured ${measured ?? "nothing"}, reported ${reported ?? "nothing"}.`
      : `${EGRESS_UNMEASURED_REASON}: assigned ${assigned}, no source address measured on ${UNMEASURED_BEATS_LIMIT} heartbeats in a row${reported ? `, the worker reported ${reported}` : ""}.`;
  await quietly("audit", () =>
    audit({
      actor: workerActor(worker),
      action: kind === "mismatch" ? "run.egress_mismatch" : "run.egress_unmeasured",
      target: `run:${run.id}`,
      userId: run.userId,
      meta: { assigned, measured, reported },
    }),
  );
  const done = await finishRun({
    runId: run.id,
    status: "INCONCLUSIVE",
    source: "system",
    actor: "system",
    error,
    customerNote:
      kind === "mismatch"
        ? "Our scanner's traffic did not leave from the address assigned to this run, so a safety check stopped it."
        : "We could not confirm the address our scanner's traffic left from, so a safety check stopped it.",
    expectWorkerId: worker.id,
  });
  return done.run?.status ?? "INCONCLUSIVE";
}

/**
 * The abuse desk hears of a mismatch (D2). An open ticket about this run, or one the portal opened about
 * the same wrong address, gets a line in its notes and on its timeline. Otherwise the portal opens a ticket
 * with the run linked and its authorization record frozen, and the desk gets the "new ticket" mail.
 */
async function raiseEgressAlert(run: Run, worker: Worker, addresses: Addresses, now: Date) {
  const { assigned, measured, reported } = addresses;
  const address = measured && measured !== assigned ? measured : (reported ?? measured);
  const line = `${utcMinute(now)}: the portal stopped run ${run.id} (${run.host}) on worker ${worker.name}: ${EGRESS_MISMATCH_REASON}. Assigned ${assigned}, measured by the portal ${measured ?? "nothing"}, reported by the worker ${reported ?? "nothing"}. No report, no charge, the customer's hold released.`;
  const meta = { source: "egress-mismatch", runId: run.id, worker: worker.name, assigned, measured, reported };

  const open = await prisma.abuseTicket.findFirst({
    where: {
      status: { not: "closed" },
      OR: [{ runId: run.id }, ...(address ? [{ createdBy: "system", sender: PORTAL_SENDER, sourceIp: address }] : [])],
    },
    orderBy: { createdAt: "desc" },
  });
  if (open) {
    await prisma.$transaction(async (tx) => {
      await tx.abuseTicket.update({
        where: { id: open.id },
        data: { notes: appendLine(open.notes, line), actionTaken: appendLine(open.actionTaken, line), ...(open.runId === run.id && !open.runStoppedAt ? { runStoppedAt: now } : {}) },
      });
      await audit({ tx, actor: "system", action: "abuse.ticket.update", target: `abuse:${open.reference}`, meta, ip: null, userAgent: null });
    });
    return;
  }

  const snapshot = await loadAuthorizationSnapshot(run.id);
  const record = snapshot ? authorizationSummary(snapshot) : { type: null, at: null };
  const notes = [
    `Opened by the portal: the traffic of run ${run.id} (${run.host}) did not leave from the address assigned to it. Assigned ${assigned}, measured by the portal ${measured ?? "nothing"}, reported by worker ${worker.name} ${reported ?? "nothing"}.`,
    "The run was stopped at once as inconclusive: no report, no charge, the customer's hold released. Find out where the traffic of that worker left from (its tunnel, the egress gateway) before it takes another run, and whether a target received traffic from an address that is not ours to use.",
  ].join(" ");
  const ticket = await prisma.$transaction(async (tx) => {
    const created = await createTicket(
      {
        receivedAt: now,
        channel: "other",
        sender: PORTAL_SENDER,
        senderDomain: null,
        deadlineAt: defaultDeadline(now),
        sourceIp: address,
        target: run.host,
        occurredAt: now,
        runId: run.id,
        userId: run.userId,
        nature: "other",
        notes,
        actionTaken: line,
        runStoppedAt: now,
        ...(snapshot ? { authorization: snapshot as unknown as Prisma.InputJsonValue } : {}),
        authorizationType: record.type,
        authorizationAt: record.at,
        createdBy: "system",
      },
      tx,
    );
    await audit({
      tx,
      actor: "system",
      action: "abuse.ticket.create",
      target: `abuse:${created.reference}`,
      meta: { channel: "other", nature: "other", sender: PORTAL_SENDER, target: run.host, deadlineAt: created.deadlineAt?.toISOString() ?? null, ...meta },
      ip: null,
      userAgent: null,
    });
    return created;
  });
  // Never throws: what cannot be sent now is sent by the abuse job.
  await alertTicketCreated(ticket.id);
}
