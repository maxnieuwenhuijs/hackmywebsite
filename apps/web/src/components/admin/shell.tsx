"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/components/icon";
import { logoutAction } from "@/app/actions/auth";
import { STAFF_ROLE_LABELS, type StaffRole } from "@/lib/staff-roles";

const nav = [
  ["/admin", "Overview", "space_dashboard"],
  ["/admin/abuse", "Abuse desk", "gpp_maybe"],
  ["/admin/runs", "Runs", "radar"],
  ["/admin/customers", "Customers", "group"],
  ["/admin/verifications", "Verifications", "verified_user"],
  ["/admin/payments", "Payments", "payments"],
  ["/admin/costs", "Costs & margin", "savings"],
  ["/admin/email", "Email", "mail"],
  ["/admin/workers", "Workers", "precision_manufacturing"],
  ["/admin/egress", "Egress", "dns"],
  ["/admin/audit", "Audit", "policy"],
] as const;

function SignOut({ dev, compact }: { dev: boolean; compact: boolean }) {
  const button = compact ? (
    <button
      type="submit"
      aria-label="Sign out"
      className="inline-flex h-9 w-9 items-center justify-center rounded-[2px] border border-slate-200 bg-white text-slate-600 hover:border-slate-400"
    >
      <Icon name="logout" size={18} />
    </button>
  ) : (
    <button className="text-xs text-slate-500 hover:text-slate-900" type="submit">
      Sign out
    </button>
  );
  // The dev admin has no account session: its cookie is cleared by its own route.
  if (dev) {
    return (
      <form action="/api/dev/logout" method="post" className={compact ? "" : "mt-3"}>
        {button}
      </form>
    );
  }
  return (
    <form action={logoutAction} className={compact ? "" : "mt-3"}>
      {button}
    </form>
  );
}

export function AdminShell({
  email,
  role,
  dev,
  devFlags,
  ignoredFlags,
  children,
}: {
  email: string;
  /** The staff role of this session (S3d). Every role reads every page; the forms follow the role. */
  role: StaffRole;
  dev: boolean;
  /** Development switches that are on and honoured here. */
  devFlags: string[];
  /** Switches that are set but ignored because this is a real host. */
  ignoredFlags: string[];
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  return (
    <div className="mx-auto flex min-h-[calc(100vh-80px)] max-w-7xl flex-col gap-8 px-4 py-6 sm:px-6 lg:flex-row lg:py-10 print:block print:p-0">
      <aside className="lg:w-56 lg:shrink-0 print:hidden">
        <div className="flex items-center justify-between gap-3">
          <Link className="inline-flex items-center gap-2 font-mono text-[11px] tracking-[0.2em] text-slate-900" href="/admin">
            <span className="flex h-7 w-7 items-center justify-center rounded-[2px] bg-linear-to-br from-blue-600 to-blue-500 text-white">
              <Icon name="admin_panel_settings" size={16} />
            </span>
            OPERATIONS
          </Link>
          {/* Phone and tablet: who is signed in, and the way out, next to the logo. */}
          <div className="flex min-w-0 items-center gap-2 lg:hidden">
            <span className="truncate text-xs text-slate-500">{email}</span>
            <SignOut dev={dev} compact />
          </div>
        </div>
        <nav className="mt-6 flex gap-1 overflow-x-auto pb-2 lg:flex-col lg:overflow-visible lg:pb-0" aria-label="Operations">
          {nav.map(([href, label, icon]) => {
            const active = pathname === href || (href !== "/admin" && pathname.startsWith(`${href}/`));
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={`inline-flex shrink-0 items-center gap-2 rounded-[2px] px-3 py-2.5 text-sm transition ${
                  active
                    ? "bg-linear-to-r from-blue-600 to-blue-500 text-white shadow-[0_10px_24px_-16px_rgba(37,99,235,0.55)]"
                    : "text-slate-600 hover:bg-white hover:text-slate-900"
                }`}
              >
                <Icon name={icon} size={18} />
                {label}
              </Link>
            );
          })}
        </nav>
        <div className="mt-8 hidden border-t border-slate-200 pt-5 lg:block">
          <p className="text-xs text-slate-500">Signed in as</p>
          <p className="mt-1 truncate text-sm font-medium text-slate-900">{email}</p>
          <p className="mt-1 text-xs text-slate-500" data-staff-role={role}>
            {STAFF_ROLE_LABELS[role]} role
          </p>
          {dev ? <p className="mt-1 text-xs text-slate-500">Local dev session</p> : null}
          <SignOut dev={dev} compact={false} />
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 print:hidden">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Icon name="lock" size={15} />
            Staff only. Every action here is written to the audit log.
          </div>
          {/* The dev admin has no account, so it has no customer portal to open. */}
          {dev ? null : (
            <Link className="inline-flex items-center gap-2 text-sm text-slate-500 hover:text-slate-900" href="/dashboard">
              <Icon name="open_in_new" size={15} />
              Customer view
            </Link>
          )}
        </div>

        {devFlags.length > 0 ? (
          <div
            data-dev-banner
            className="mt-4 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white px-4 py-3 text-xs leading-5 text-slate-600 print:hidden"
          >
            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
            <p>
              <span className="font-semibold text-slate-900">Development switches are on: </span>
              <span className="font-mono">{devFlags.join(", ")}</span>. They work on a local address only. Sign-in, payments or
              verification may be simulated here.
            </p>
          </div>
        ) : null}
        {ignoredFlags.length > 0 ? (
          <div
            data-dev-banner-ignored
            className="mt-4 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white px-4 py-3 text-xs leading-5 text-slate-600 print:hidden"
          >
            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-slate-300" aria-hidden="true" />
            <p>
              <span className="font-semibold text-slate-900">Development switches are set but ignored on this host: </span>
              <span className="font-mono">{ignoredFlags.join(", ")}</span>. Remove them from the environment.
            </p>
          </div>
        ) : null}

        <div className="pt-6 print:pt-0">{children}</div>
      </div>
    </div>
  );
}
