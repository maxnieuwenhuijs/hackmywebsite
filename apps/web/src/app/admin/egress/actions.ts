"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { requireAdmin, requireStaffAction, type AdminIdentity } from "@/lib/authz";
import { parseCidr } from "@/lib/abuse";
import { prisma } from "@/lib/db";
import { setIpQuarantine } from "./quarantine";

// Every action: requireAdmin() first, then the role check (S3d), validate, change, audit in
// the same transaction, then answer with ?ok= or ?error= so the page can say what happened.
// Containment (quarantine, release) needs the Ops role, a written reason and an explicit tick.
// Adding and editing a range are settings: the Admin role.

const HOME = "/admin/egress";

function back(kind: "ok" | "error", code: string, path: string = HOME): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}${kind}=${code}`);
}

const text = (max: number) => z.string().trim().max(max);
const reasonSchema = z.string().trim().min(10).max(1000);
const hostnameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/);

const poolFields = z.object({
  region: text(60).min(1),
  provider: text(120).min(1),
  ptr: z.union([hostnameSchema, z.literal("")]),
  notes: text(2000),
  status: z.enum(["ACTIVE", "RESERVED", "OFFLINE"]),
});

function confirmed(formData: FormData) {
  return formData.get("confirm") === "on";
}

function field(formData: FormData, name: string) {
  return String(formData.get(name) ?? "");
}

export async function createPoolAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "egress.pool.create");
  const form = "/admin/egress/pools/new";
  const range = parseCidr(field(formData, "cidr"));
  // A /24 at most: the console lists every address of a range.
  if (!range || range.prefix < 24) back("error", "cidr", form);
  const parsed = poolFields.safeParse({
    region: field(formData, "region"),
    provider: field(formData, "provider"),
    ptr: field(formData, "ptr"),
    notes: field(formData, "notes"),
    status: field(formData, "status") || "RESERVED",
  });
  if (!parsed.success) back("error", "fields", form);

  const existing = await prisma.egressPool.findMany({ select: { cidr: true } });
  const overlaps = existing.some((pool) => {
    const other = parseCidr(pool.cidr);
    return other ? range.base < other.base + other.size && other.base < range.base + range.size : false;
  });
  if (overlaps) back("error", "overlap", form);

  const pool = await prisma.$transaction(async (tx) => {
    const created = await tx.egressPool.create({
      data: {
        cidr: range.text,
        region: parsed.data.region,
        provider: parsed.data.provider,
        ptr: parsed.data.ptr || null,
        notes: parsed.data.notes || null,
        status: parsed.data.status,
      },
    });
    await audit({
      actor: admin.actor,
      action: "egress.pool.create",
      target: `pool:${created.cidr}`,
      meta: { region: created.region, provider: created.provider, status: created.status, ptr: created.ptr },
      userId: admin.userId,
      tx,
    });
    return created;
  });
  revalidatePath(HOME);
  redirect(`${HOME}?ok=pool-created#pool-${pool.id}`);
}

export async function updatePoolAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "egress.pool.update");
  const id = field(formData, "id");
  const pool = await prisma.egressPool.findUnique({ where: { id } });
  if (!pool) back("error", "missing");
  const form = `/admin/egress/pools/${pool.id}`;
  // A quarantined range keeps that status here: lifting it takes a reason, on the egress page.
  const parsed = poolFields.safeParse({
    region: field(formData, "region"),
    provider: field(formData, "provider"),
    ptr: field(formData, "ptr"),
    notes: field(formData, "notes"),
    status: pool.status === "QUARANTINED" ? "OFFLINE" : field(formData, "status"),
  });
  if (!parsed.success) back("error", "fields", form);

  const next = {
    region: parsed.data.region,
    provider: parsed.data.provider,
    ptr: parsed.data.ptr || null,
    notes: parsed.data.notes || null,
    status: pool.status === "QUARANTINED" ? pool.status : parsed.data.status,
  };
  const changed = (Object.keys(next) as Array<keyof typeof next>).filter((key) => next[key] !== pool[key]);
  if (changed.length === 0) back("ok", "pool-unchanged");

  await prisma.$transaction(async (tx) => {
    await tx.egressPool.update({ where: { id: pool.id }, data: next });
    await audit({
      actor: admin.actor,
      action: "egress.pool.update",
      target: `pool:${pool.cidr}`,
      meta: {
        changed,
        before: Object.fromEntries(changed.filter((key) => key !== "notes").map((key) => [key, pool[key]])),
        after: Object.fromEntries(changed.filter((key) => key !== "notes").map((key) => [key, next[key]])),
      },
      userId: admin.userId,
      tx,
    });
  });
  revalidatePath(HOME);
  redirect(`${HOME}?ok=pool-updated#pool-${pool.id}`);
}

async function setPoolQuarantine(admin: AdminIdentity, formData: FormData, quarantine: boolean) {
  const id = field(formData, "id");
  const reason = reasonSchema.safeParse(field(formData, "reason"));
  if (!reason.success) back("error", "reason");
  if (!confirmed(formData)) back("error", "confirm");
  const pool = await prisma.egressPool.findUnique({ where: { id } });
  if (!pool) back("error", "missing");
  // Release only undoes a quarantine. Any other status is changed on the edit page.
  if (quarantine ? pool.status === "QUARANTINED" : pool.status !== "QUARANTINED") back("error", "state");

  const status = quarantine ? "QUARANTINED" : "ACTIVE";
  await prisma.$transaction(async (tx) => {
    const updated = await tx.egressPool.updateMany({ where: { id: pool.id, status: pool.status }, data: { status } });
    if (updated.count !== 1) throw new Error("The range changed while this form was open. Reload and try again.");
    await audit({
      actor: admin.actor,
      action: quarantine ? "egress.pool.quarantine" : "egress.pool.release",
      target: `pool:${pool.cidr}`,
      meta: { reason: reason.data, previous: pool.status },
      userId: admin.userId,
      tx,
    });
  });
  revalidatePath(HOME);
  redirect(`${HOME}?ok=${quarantine ? "pool-quarantined" : "pool-released"}#pool-${pool.id}`);
}

export async function quarantinePoolAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "egress.pool.quarantine");
  await setPoolQuarantine(admin, formData, true);
}

export async function releasePoolAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "egress.pool.release");
  await setPoolQuarantine(admin, formData, false);
}

async function setAddressQuarantine(admin: AdminIdentity, formData: FormData, quarantine: boolean) {
  if (!confirmed(formData)) back("error", "confirm");
  const reference = field(formData, "ticket").trim().toUpperCase();
  const ticket = reference
    ? await prisma.abuseTicket.findUnique({ where: { reference }, select: { id: true, reference: true } })
    : null;
  if (reference && !ticket) back("error", "ticket");

  const result = await setIpQuarantine({
    ip: field(formData, "ip"),
    quarantined: quarantine,
    reason: field(formData, "reason"),
    actor: admin.actor,
    ticket,
  });
  if (!result.ok) back("error", result.error);
  revalidatePath(HOME);
  if (!result.changed) back("ok", quarantine ? "ip-already-quarantined" : "ip-already-active");
  redirect(`${HOME}?ok=${quarantine ? "ip-quarantined" : "ip-released"}#addresses`);
}

export async function quarantineIpAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "egress.ip.quarantine");
  await setAddressQuarantine(admin, formData, true);
}

export async function releaseIpAction(formData: FormData) {
  const admin = await requireAdmin();
  await requireStaffAction(admin, "egress.ip.release");
  await setAddressQuarantine(admin, formData, false);
}
