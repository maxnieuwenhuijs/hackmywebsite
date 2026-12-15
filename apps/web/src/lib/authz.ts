import { cache } from "react";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { loginPathFor, safeReturnPath } from "@/app/login/return-path";
import { auth } from "@/auth";
import { adminActor, audit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { DEMO_READ_ONLY_PATH, isDemoEmail } from "@/lib/demo-account-core";
import { getDevAdmin } from "@/lib/dev-admin";
import { DEFAULT_STAFF_PATH, challengePath, secondFactorState, setupPath, type SecondFactorState } from "@/lib/staff-2fa";
import { STAFF_ACTIONS, actionAllowed, staffRoleFor, type StaffAction, type StaffRole } from "@/lib/staff-roles";

// Who is calling, and what may they do.
//
// getSessionUser()       the signed-in account with its wallet, or null
// requireUser()          the same, or a redirect to /login
// requireWriter()        the same, for every server action that changes something: the shared demo
//                        account may look at everything and change nothing, and goes back to the
//                        dashboard, which says why (src/lib/demo-account-core.ts)
// requireAdmin()         a staff identity past its second factor, with its role, or /login for a
//                        signed-out visitor and a 404 for a customer. Staff that have not entered
//                        their second factor yet are sent to /login/two-factor (src/lib/staff-2fa.ts).
// requireStaffAction()   the role check that follows requireAdmin() in every server action (S3d)
// staffCan()             the same check for a page that decides which forms to show
// requireStaffSession()  for the second-factor pages themselves: the staff member, in any state
// recordStaffView()      the trace that staff opened a customer page or a run file
//
// Every admin page, server action and route handler calls requireAdmin() as its first
// statement. A check in a layout is not enough: Next.js renders a page without its
// layout when the client claims to have the layout already, and server actions and
// route handlers never pass through a layout at all. Every role may read every page; what a
// role may change is the matrix in src/lib/staff-roles.ts.

/** The staff role of an address (ADMIN_EMAILS, OPS_EMAILS, SUPPORT_EMAILS), read on every call, or null. */
export function staffRoleOf(email: string | null | undefined): StaffRole | null {
  return staffRoleFor(email, process.env);
}

/** True for an address on any staff list, whatever its role. */
export function isStaffEmail(email: string | null | undefined): boolean {
  return staffRoleOf(email) !== null;
}

/** True for an address on ADMIN_EMAILS, the highest role. */
export function isAdminEmail(email: string | null | undefined): boolean {
  return staffRoleOf(email) === "ADMIN";
}

// One session read per request: auth() checks the session against the account every time.
const loadSession = cache(async () => auth());

const loadSessionUser = cache(async () => {
  const session = await loadSession();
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

  // The role follows the staff lists on every request, not only at sign-in: an address
  // that was removed from its list loses that role at once, and a listed address has it
  // from its first sign-in. The stored role is corrected so every other reader (the
  // portal's Admin link, the customers table) sees the same answer.
  const role = staffRoleOf(email) ?? "USER";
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

/** The signed-in account, for anything that changes something. The shared demo account is refused. */
export async function requireWriter() {
  const user = await requireUser();
  if (isDemoEmail(user.email)) redirect(DEMO_READ_ONLY_PATH);
  return user;
}

export type AdminIdentity = {
  /** Address shown in the console. */
  email: string;
  /** Value for the audit trail: "admin:<email>", for every staff role. */
  actor: string;
  /** The staff account, or null for the local dev admin. */
  userId: string | null;
  /** True for the local dev admin (never on a real host). */
  dev: boolean;
  /** SUPPORT, OPS or ADMIN, from the staff lists of this request (S3d). The local dev admin is ADMIN. */
  role: StaffRole;
};

export type StaffSession = {
  userId: string;
  email: string;
  /** The role from the staff lists, read for this request. */
  role: StaffRole;
  /** Epoch milliseconds of the sign-in behind this session. A passed second factor is bound to it. */
  signedInAt: number;
  secondFactor: SecondFactorState;
};

/** The sign-in time the session carries (src/auth.ts sets it on every session), or null. */
async function sessionSignedInAt(): Promise<number | null> {
  const session = await loadSession();
  const value = Number((session?.user as { signedInAt?: unknown } | undefined)?.signedInAt);
  return Number.isFinite(value) && value > 0 ? value : null;
}

const loadStaffSession = cache(async (): Promise<StaffSession | null> => {
  const user = await getSessionUser();
  // Every staff role, not only ADMIN, passes the second factor before the console opens.
  const role = staffRoleOf(user?.email);
  if (!user?.email || !role) return null;
  // Every session carries its sign-in time. Without one there is nothing to bind a second factor to.
  const signedInAt = await sessionSignedInAt();
  if (signedInAt === null) return null;
  return { userId: user.id, email: user.email, role, signedInAt, secondFactor: await secondFactorState(user.id, signedInAt) };
});

/** The signed-in staff member and the state of their second factor, or null for anyone else. Never redirects. */
export async function staffSession(): Promise<StaffSession | null> {
  return loadStaffSession();
}

/**
 * For the second-factor pages and their actions (src/app/login/two-factor): the signed-in staff
 * member, whatever the state of the second factor. A signed-out visitor goes to the login page
 * and comes back to `next`; anyone else, a customer included, gets a 404: for them these pages
 * do not exist.
 */
export async function requireStaffSession(next: string): Promise<StaffSession> {
  const staff = await loadStaffSession();
  if (staff) return staff;
  if (!(await getSessionUser())) redirect(loginPathFor(next));
  notFound();
}

function staffIdentity(staff: StaffSession): AdminIdentity {
  return { email: staff.email, actor: adminActor(staff.email), userId: staff.userId, dev: false, role: staff.role };
}

/** The staff identity behind this request, past its second factor, or null. Never redirects. */
export async function currentAdmin(): Promise<AdminIdentity | null> {
  const staff = await loadStaffSession();
  if (staff) return staff.secondFactor === "passed" ? staffIdentity(staff) : null;
  // Only on a local deployment: getDevAdmin() reads its switch through devFlag().
  const dev = await getDevAdmin();
  if (dev) return { email: dev.email, actor: adminActor(dev.email), userId: null, dev: true, role: "ADMIN" };
  return null;
}

/**
 * Gate for everything under /admin. Works in pages, server actions and route handlers.
 * Signed-out visitors go to the login page and come back to the page they asked for.
 * A signed-in customer gets a 404, so the console does not confirm that it exists.
 *
 * Staff must have passed their second factor in this session (S3c). A page or a server action
 * sends a staff member who has not to the challenge, or to the set-up when there is no second
 * factor yet, and remembers the page. Route handlers pass { api: true }: they refuse such a
 * session with the same 404 a customer gets.
 */
export async function requireAdmin(options: { api?: boolean } = {}): Promise<AdminIdentity> {
  const staff = await loadStaffSession();
  if (staff) {
    if (staff.secondFactor === "passed") return staffIdentity(staff);
    if (options.api) notFound();
    const next = safeReturnPath((await headers()).get("x-hmw-path")) ?? DEFAULT_STAFF_PATH;
    redirect(staff.secondFactor === "enroll" ? setupPath(next) : challengePath(next));
  }
  const dev = await getDevAdmin();
  if (dev) return { email: dev.email, actor: adminActor(dev.email), userId: null, dev: true, role: "ADMIN" };
  const user = await getSessionUser();
  if (!user) redirect(await loginPath());
  notFound();
}

/** The page that says plainly that a role does not allow an action. */
export const NOT_ALLOWED_PATH = "/admin/not-allowed";

/**
 * The role check of a server action (S3d). Every server action under src/app/admin calls it as
 * its second statement, right after requireAdmin(), before it reads or changes anything:
 *
 *   const admin = await requireAdmin();
 *   await requireStaffAction(admin, "payment.refund");
 *
 * A role below the one the action needs (STAFF_ACTIONS in src/lib/staff-roles.ts) changes
 * nothing: the refusal is written to the audit log (staff.refused) and the staff member lands
 * on a page that says which role the action needs, with a way back to where they were.
 */
export async function requireStaffAction(admin: AdminIdentity, action: StaffAction): Promise<void> {
  if (actionAllowed(admin.role, action)) return;
  const from = safeReturnPath((await headers()).get("x-hmw-path"));
  await audit({
    actor: admin.actor,
    action: "staff.refused",
    target: null,
    userId: admin.userId,
    meta: { action, role: admin.role, needs: STAFF_ACTIONS[action], page: from },
  });
  const back = from && (from === "/admin" || from.startsWith("/admin/")) ? `&from=${encodeURIComponent(from)}` : "";
  redirect(`${NOT_ALLOWED_PATH}?action=${encodeURIComponent(action)}${back}`);
}

/** For a page: which actions this role may use, so a form is only shown to a role that may send it. */
export function staffCan(role: StaffRole): (action: StaffAction) => boolean {
  return (action) => actionAllowed(role, action);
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
