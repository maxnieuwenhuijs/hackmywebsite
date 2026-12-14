"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { forgetChat } from "@/components/chat/chat-events";
import { Icon } from "@/components/icon";
import { Logo } from "@/components/logo";
import { logoutAction } from "@/app/actions/auth";
import { STAFF_ROLE_LABELS, type StaffRole } from "@/lib/staff-roles";
import { LanguagePicker } from "@/components/language-picker";
import { useT } from "@/i18n/client";

// The labels are in messages/*.json under admin.shell.nav.
const nav = [
  ["/admin", "overview", "space_dashboard"],
  ["/admin/abuse", "abuse", "gpp_maybe"],
  ["/admin/runs", "runs", "radar"],
  ["/admin/customers", "customers", "group"],
  ["/admin/verifications", "verifications", "verified_user"],
  ["/admin/payments", "payments", "payments"],
  ["/admin/costs", "costs", "savings"],
  ["/admin/origins", "origins", "travel_explore"],
  ["/admin/analytics", "analytics", "ads_click"],
  ["/admin/email", "email", "mail"],
  ["/admin/workers", "workers", "precision_manufacturing"],
  ["/admin/egress", "egress", "dns"],
  ["/admin/referrals", "referrals", "link"],
  ["/admin/audit", "audit", "policy"],
] as const;

function SignOut({ dev, compact }: { dev: boolean; compact: boolean }) {
  const t = useT("admin.shell");
  const button = compact ? (
    <button
      type="submit"
      aria-label={t("signOut")}
      className="inline-flex h-9 w-9 items-center justify-center rounded-[2px] border border-slate-200 bg-white text-slate-600 hover:border-slate-400"
    >
      <Icon name="logout" size={18} />
    </button>
  ) : (
    <button className="text-xs text-slate-500 hover:text-slate-900" type="submit">
      {t("signOut")}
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
    <form action={logoutAction} onSubmit={forgetChat} className={compact ? "" : "mt-3"}>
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
  const t = useT("admin.shell");
  return (
    <div className="mx-auto flex min-h-[calc(100vh-80px)] max-w-7xl flex-col gap-8 px-4 py-6 sm:px-6 lg:flex-row lg:py-10 print:block print:p-0">
      <aside className="lg:w-56 lg:shrink-0 print:hidden">
        <div className="flex items-center justify-between gap-3">
          {/* From lg the column is 224px: the label goes under the logo there. */}
          <Link className="inline-flex items-center gap-3 lg:flex-col lg:items-start lg:gap-1" href="/admin">
            <Logo />
            <span className="hidden font-mono text-[11px] tracking-[0.2em] text-slate-500 sm:inline">OPERATIONS</span>
          </Link>
          {/* Phone and tablet: who is signed in, and the way out, next to the logo. */}
          <div className="flex min-w-0 items-center gap-2 lg:hidden">
            <span className="truncate text-xs text-slate-500">{email}</span>
            <SignOut dev={dev} compact />
          </div>
        </div>
        <nav className="mt-6 flex gap-1 overflow-x-auto pb-2 lg:flex-col lg:overflow-visible lg:pb-0" aria-label={t("navLabel")}>
          {nav.map(([href, key, icon]) => {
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
                {t(`nav.${key}`)}
              </Link>
            );
          })}
        </nav>
        <div className="mt-8 hidden border-t border-slate-200 pt-5 lg:block">
          <p className="text-xs text-slate-500">{t("signedInAs")}</p>
          <p className="mt-1 truncate text-sm font-medium text-slate-900">{email}</p>
          <p className="mt-1 text-xs text-slate-500" data-staff-role={role}>
            {t("role", { role: STAFF_ROLE_LABELS[role] })}
          </p>
          {dev ? <p className="mt-1 text-xs text-slate-500">{t("devSession")}</p> : null}
          <SignOut dev={dev} compact={false} />
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 print:hidden">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Icon name="lock" size={15} />
            {t("staffOnly")}
          </div>
          <div className="flex items-center gap-4">
            {/* The dev admin has no account, so it has no customer portal to open. */}
            {dev ? null : (
              <Link className="inline-flex items-center gap-2 text-sm text-slate-500 hover:text-slate-900" href="/dashboard">
                <Icon name="open_in_new" size={15} />
                {t("customerView")}
              </Link>
            )}
            <LanguagePicker />
          </div>
        </div>

        {devFlags.length > 0 ? (
          <div
            data-dev-banner
            className="mt-4 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white px-4 py-3 text-xs leading-5 text-slate-600 print:hidden"
          >
            <Icon name="construction" size={16} className="mt-0.5 shrink-0 text-amber-600" />
            <div>
              <p>
                <span className="font-semibold text-slate-900">{t("devOn")} </span>
                <span className="font-mono">{devFlags.join(", ")}</span>
              </p>
              <p>{t("devOnText")}</p>
            </div>
          </div>
        ) : null}
        {ignoredFlags.length > 0 ? (
          <div
            data-dev-banner-ignored
            className="mt-4 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white px-4 py-3 text-xs leading-5 text-slate-600 print:hidden"
          >
            <Icon name="block" size={16} className="mt-0.5 shrink-0 text-slate-400" />
            <div>
              <p>
                <span className="font-semibold text-slate-900">{t("devIgnored")} </span>
                <span className="font-mono">{ignoredFlags.join(", ")}</span>
              </p>
              <p>{t("devIgnoredText")}</p>
            </div>
          </div>
        ) : null}

        <div className="pt-6 print:pt-0">{children}</div>
      </div>
    </div>
  );
}
