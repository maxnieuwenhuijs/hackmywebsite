import { cache } from "react";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { loginPathFor } from "@/app/login/return-path";
import { auth } from "@/auth";
import { adminActor, audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { getDevAdmin } from "@/lib/dev-admin";

// Who is calling, and what may they do.
//
// getSessionUser()  the signed-in account with its wallet, or null
// requireUser()     the same, or a redirect to /login
// requireAdmin()    a staff identity, or /login for a signed-out visitor and a 404 for a customer
// recordStaffView() the trace that staff opened a customer page or a run file
//
// Every admin page, server action and route handler calls requireAdmin() as its first
// statement. A check in a layout is not enough: Next.js renders a page without its
// layout when the client claims to have the layout already, and server actions and
// route handlers never pass through a layout at all.

/** The admin allowlist, read on every call so a change needs no code path of its own. */
function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

export function isAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return adminEmails().includes(email.trim().toLowerCase());
}

const loadSessionUser = cache(async () => {
  const session = await auth();
  const email = session?.user?.email?.trim().toLowerCase();
  if (!email) return null;

  const user = await prisma.user.findUnique({ where: { email }, include: { wallet: true } });
  if (!user) return null;

  // Sign-out revokes every session of the account (User.sessionsValidFrom). When the
  // session carries its sign-in time as user.signedInAt (epoch milliseconds), an older
  // session is treated as signed out here as well.
  const signedInAt = Number((session?.user as { signedInAt?: unknown } | undefined)?.signedInAt);
  if (user.sessionsValidFrom && Number.isFinite(signedInAt) && signedInAt < user.sessionsValidFrom.getTime()) {
    return null;
  }

  // The role follows ADMIN_EMAILS on every request, not only at sign-in: an address
  // that was removed from the list loses access at once, and a listed address is an
  // admin from its first sign-in. The stored role is corrected so every other reader
  // (the portal's Admin link, the customers table) sees the same answer.
  const role = isAdminEmail(email) ? "ADMIN" : "USER";
  if (user.role !== role) {
    await prisma.user.updateMany({ where: { id: user.id, role: { not: role } }, data: { role } });
    return { ...user, role } as typeof user;
  }
  return user;
});

export async function getSessionUser() {
  return loadSessionUser();
}

/**
 * Where a signed-out caller is sent: the login page, remembering the page that was asked
 * for so the visitor lands there after signing in. src/proxy.ts puts that page in the
 * request header x-hmw-path (always overwritten, so a client cannot plant a value), and
 * loginPathFor accepts a path on our own site only and answers plain "/login" otherwise.
 */
async function loginPath(): Promise<string> {
  return loginPathFor((await headers()).get("x-hmw-path"));
}

/** The signed-in account. A signed-out caller is sent to the login page. */
export async function requireUser() {
  const user = await getSessionUser();
  if (!user) redirect(await loginPath());
  return user;
}

export type AdminIdentity = {
  /** Address shown in the console. */
  email: string;
  /** Value for the audit trail: "admin:<email>". */
  actor: string;
  /** The staff account, or null for the local dev admin. */
  userId: string | null;
  /** True for the local dev admin (never on a real host). */
  dev: boolean;
};

/** The staff identity behind this request, or null. Never redirects. */
export async function currentAdmin(): Promise<AdminIdentity | null> {
  const user = await getSessionUser();
  if (user?.email && isAdminEmail(user.email)) {
    return { email: user.email, actor: adminActor(user.email), userId: user.id, dev: false };
  }
  // Only on a local deployment: getDevAdmin() reads its switch through devFlag().
  const dev = await getDevAdmin();
  if (dev) return { email: dev.email, actor: adminActor(dev.email), userId: null, dev: true };
  return null;
}

/**
 * Gate for everything under /admin. Works in pages, server actions and route handlers.
 * Signed-out visitors go to the login page and come back to the page they asked for.
 * A signed-in customer gets a 404, so the console does not confirm that it exists.
 */
export async function requireAdmin(): Promise<AdminIdentity> {
  const admin = await currentAdmin();
  if (admin) return admin;
  const user = await getSessionUser();
  if (!user) redirect(await loginPath());
  notFound();
}

/** Opening the same page again within this time is the same visit, not a new row. */
export const STAFF_VIEW_REPEAT_MS = 15 * 60_000;

export const STAFF_VIEW_ACTIONS = { customer: "customer.view", run: "run.view" } as const;

/**
 * Looking is recorded too: call this from the page of one customer or one run, after
 * requireAdmin() and once the record is known to exist. Not for lists.
 *
 *   await recordStaffView(admin, { kind: "customer", id: user.id });
 *   await recordStaffView(admin, { kind: "run", id: run.id, userId: run.userId });
 *
 * Writes the audit row customer.view (target user:<id>) or run.view (target run:<id>),
 * with the customer as the account the row is about. A reload, and the page coming back
 * after an action of the same staff member, within 15 minutes adds no second row. Like
 * every audit write it throws when the row cannot be written: no trace, no page.
 */
export async function recordStaffView(
  admin: AdminIdentity,
  subject: { kind: "customer"; id: string } | { kind: "run"; id: string; userId?: string | null },
): Promise<void> {
  const action = STAFF_VIEW_ACTIONS[subject.kind];
  const target = subject.kind === "customer" ? `user:${subject.id}` : `run:${subject.id}`;
  const recent = await prisma.auditLog.findFirst({
    where: { actor: admin.actor, action, target, createdAt: { gte: new Date(Date.now() - STAFF_VIEW_REPEAT_MS) } },
    select: { id: true },
  });
  if (recent) return;
  await audit({ actor: admin.actor, action, target, userId: subject.kind === "customer" ? subject.id : (subject.userId ?? null) });
}
