"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { requireAdmin, requireStaffAction } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { ipv4InCidr } from "@/lib/assessments";
import { requeueRun } from "@/lib/run-lifecycle";
import { createWorkerToken, workerPepperConfigured } from "@/lib/worker-auth";
import type { WorkerActionState } from "./state";

// Staff controls on the scanner fleet: register a worker, give it a new token, switch
// it off and on, set the address its traffic leaves from. Each action starts with
// requireAdmin() and the role check (S3d), and writes an audit row. Switching a worker off
// or on is an incident tool for the Ops role; registering, a new token and the source
// address are settings for the Admin role. A token is returned once and never stored.

function text(formData: FormData, name: string, max = 200): string {
  return String(formData.get(name) || "").trim().slice(0, max);
}

const NAME = /^[a-z0-9][a-z0-9-]{1,39}$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const CIDR = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}\/(3[0-2]|[12]?\d)$/;

type EgressProblem = { code: "egress-ip" | "egress-range" | "egress-outside"; message: string };

function checkEgress(ip: string, range: string): EgressProblem | null {
  if (ip && !IPV4.test(ip)) return { code: "egress-ip", message: "The source IP is not an IPv4 address." };
  if (range && !CIDR.test(range)) return { code: "egress-range", message: "The range is not an IPv4 block like 203.0.113.0/28." };
  if (ip && range && !ipv4InCidr(ip, range)) return { code: "egress-outside", message: "The source IP is not inside the range." };
  return null;
}

/**
 * Another worker that already sends from this address, if any. Two workers on one
 * address would make it impossible to say whose traffic an abuse notice is about.
 */
async function workerOnAddress(ip: string, exceptWorkerId?: string): Promise<string | null> {
  if (!ip) return null;
  const other = await prisma.worker.findFirst({
    where: { egressIp: ip, ...(exceptWorkerId ? { id: { not: exceptWorkerId } } : {}) },
    select: { name: true },
  });
  return other ? other.name : null;
}

/** Back to the fleet page with one line that says what happened. */
function back(code: string, workerName?: string, count?: number): never {
  revalidatePath("/admin/workers");
  const query = new URLSearchParams({ done: code });
  if (workerName) query.set("worker", workerName);
  if (count !== undefined) query.set("n", String(count));
  redirect(`/admin/workers?${query.toString()}`);
}

export async function registerWorkerAction(_previous: WorkerActionState, formData: FormData): Promise<WorkerActionState> {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "worker.register");
  const name = text(formData, "name", 40).toLowerCase();
  const egressIp = text(formData, "egressIp", 64);
  const egressRange = text(formData, "egressRange", 64);
  if (!NAME.test(name)) return { ok: false, message: "Use a name of 2 to 40 lower-case letters, digits and dashes." };
  const problem = checkEgress(egressIp, egressRange);
  if (problem) return { ok: false, message: problem.message };
  if (!workerPepperConfigured()) return { ok: false, message: "WORKER_TOKEN_PEPPER is not set on this server. Set it before registering a worker." };
  if (await prisma.worker.findUnique({ where: { name }, select: { id: true } })) {
    return { ok: false, message: "A worker with this name exists already." };
  }
  const sameAddress = await workerOnAddress(egressIp);
  if (sameAddress) return { ok: false, message: `Worker ${sameAddress} already sends from ${egressIp}. Every worker needs its own source IP.` };

  const { token, tokenHash } = createWorkerToken();
  const worker = await prisma.worker.create({
    data: { name, tokenHash, status: "OFFLINE", egressIp: egressIp || null, egressRange: egressRange || null },
  });
  await audit({
    actor: admin.actor,
    action: "worker.register",
    target: `worker:${worker.name}`,
    meta: { workerId: worker.id, egressIp: worker.egressIp, egressRange: worker.egressRange },
  });
  revalidatePath("/admin/workers");
  return { ok: true, message: `Worker ${worker.name} is registered.`, token, worker: worker.name };
}

export async function rotateWorkerTokenAction(_previous: WorkerActionState, formData: FormData): Promise<WorkerActionState> {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "worker.rotate_token");
  const workerId = text(formData, "workerId", 64);
  const worker = workerId ? await prisma.worker.findUnique({ where: { id: workerId } }) : null;
  if (!worker) return { ok: false, message: "This worker does not exist any more." };
  if (!workerPepperConfigured()) return { ok: false, message: "WORKER_TOKEN_PEPPER is not set on this server." };

  const { token, tokenHash } = createWorkerToken();
  // One statement: the worker itself writes this row every few seconds while it is alive.
  await prisma.worker.updateMany({ where: { id: worker.id }, data: { tokenHash } });
  await audit({ actor: admin.actor, action: "worker.rotate_token", target: `worker:${worker.name}`, meta: { workerId: worker.id } });
  revalidatePath("/admin/workers");
  return { ok: true, message: `The old token of ${worker.name} stopped working. Put the new one on the worker.`, token, worker: worker.name };
}

/** Switch a worker off or on. A worker that is switched off loses its runs at once: they go back to the queue. */
export async function setWorkerStatusAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "worker.status");
  const workerId = text(formData, "workerId", 64);
  const enable = text(formData, "status", 20) === "enable";
  const worker = workerId ? await prisma.worker.findUnique({ where: { id: workerId } }) : null;
  if (!worker) back("missing");

  if (enable) {
    await prisma.worker.updateMany({ where: { id: worker.id, status: "DISABLED" }, data: { status: "OFFLINE" } });
    await audit({ actor: admin.actor, action: "worker.enable", target: `worker:${worker.name}`, meta: { workerId: worker.id } });
    revalidatePath("/admin/runs");
    back("enabled", worker.name);
  }

  await prisma.worker.updateMany({ where: { id: worker.id }, data: { status: "DISABLED" } });
  const held = await prisma.run.findMany({ where: { workerId: worker.id, status: { in: ["RUNNING", "REPORTING"] } }, select: { id: true } });
  const requeued: string[] = [];
  for (const run of held) {
    const after = await requeueRun(run.id, { kind: "lease", reason: `worker ${worker.name} was disabled`, actor: admin.actor, expectWorkerId: worker.id });
    if (after) requeued.push(run.id);
  }
  await audit({ actor: admin.actor, action: "worker.disable", target: `worker:${worker.name}`, meta: { workerId: worker.id, requeued } });
  revalidatePath("/admin/runs");
  back("disabled", worker.name, requeued.length);
}

/** Set the address a worker's scan traffic leaves from. Without one the worker gets no runs. */
export async function updateWorkerEgressAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "worker.egress.update");
  const workerId = text(formData, "workerId", 64);
  const egressIp = text(formData, "egressIp", 64);
  const egressRange = text(formData, "egressRange", 64);
  const worker = workerId ? await prisma.worker.findUnique({ where: { id: workerId } }) : null;
  if (!worker) back("missing");
  const problem = checkEgress(egressIp, egressRange);
  if (problem) back(problem.code, worker.name);
  if (await workerOnAddress(egressIp, worker.id)) back("egress-taken", worker.name);
  await prisma.worker.updateMany({ where: { id: worker.id }, data: { egressIp: egressIp || null, egressRange: egressRange || null } });
  await audit({
    actor: admin.actor,
    action: "worker.egress.update",
    target: `worker:${worker.name}`,
    meta: { workerId: worker.id, from: { ip: worker.egressIp, range: worker.egressRange }, to: { ip: egressIp || null, range: egressRange || null } },
  });
  back("egress-saved", worker.name);
}
