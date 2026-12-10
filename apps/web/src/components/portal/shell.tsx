"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { forgetChat } from "@/components/chat/chat-events";
import { ChatLink } from "@/components/chat/chat-link";
import { Icon } from "@/components/icon";
import { logoutAction } from "@/app/actions/auth";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { useT } from "@/i18n/client";
import { LanguagePicker } from "@/components/language-picker";
import { Logo } from "@/components/logo";

const nav = [
  ["dashboard", "/dashboard", "space_dashboard"],
  ["assessments", "/assessments", "radar"],
  ["domains", "/domains", "verified_user"],
  ["wallet", "/wallet", "account_balance_wallet"],
  ["reportKey", "/report-key", "key"],
  ["notifications", "/notifications", "notifications"],
  ["account", "/account", "manage_accounts"],
] as const;

export function PortalShell({
  email,
  name,
  role,
  balance,
  unread,
  children,
}: {
  email: string;
  name: string | null;
  role: string;
  balance: string;
  unread: number;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const t = useT("portal.shell");
  const chat = useT("chat");
  return (
    <div className="mx-auto flex min-h-[calc(100vh-80px)] max-w-7xl flex-col gap-8 px-4 py-6 sm:px-6 lg:flex-row lg:py-10">
      <aside className="lg:w-56 lg:shrink-0">
        <div className="flex items-center justify-between gap-3">
          <Link className="flex w-fit" href="/" aria-label="hackmywebsite.ai">
            <Logo />
          </Link>
          {/* From lg up it is in the card below. */}
          <ChatLink customer className={`${BTN_SECONDARY} px-3 py-2 text-xs lg:hidden`}>
            <Icon name="forum" size={16} className="text-blue-700" />
            {chat("title")}
          </ChatLink>
        </div>
        <nav className="mt-6 flex gap-1 overflow-x-auto pb-2 lg:flex-col lg:overflow-visible lg:pb-0">
          {nav.map(([key, href, icon]) => {
            const active = pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={key}
                href={href}
                className={`inline-flex shrink-0 items-center gap-2 rounded-[2px] px-3 py-2.5 text-sm transition ${
                  active
                    ? "bg-linear-to-r from-blue-600 to-blue-500 text-white shadow-[0_10px_24px_-16px_rgba(37,99,235,0.55)]"
                    : "text-slate-600 hover:bg-white hover:text-slate-900"
                }`}
              >
                <Icon name={icon} size={18} />
                <span className="capitalize">{t(`nav.${key}`)}</span>
                {key === "notifications" && unread > 0 ? (
                  <span data-unread-count className="ml-auto rounded-full bg-blue-700 px-1.5 py-0.5 font-mono text-[10px] text-white">{unread}</span>
                ) : null}
              </Link>
            );
          })}
        </nav>
        {role === "ADMIN" || role === "OPS" || role === "SUPPORT" ? (
          <Link className="mt-2 inline-flex items-center gap-2 rounded-[2px] px-3 py-2.5 text-sm text-blue-700 hover:bg-white" href="/admin">
            <Icon name="admin_panel_settings" size={18} />
            {t("admin")}
          </Link>
        ) : null}
        <div className="mt-8 hidden rounded-[2px] border border-slate-200 bg-white p-4 lg:block">
          <p className="flex items-center gap-2 text-xs font-semibold text-slate-900">
            <Icon name="shield_person" size={16} className="text-blue-700" />
            {t("onYourSide")}
          </p>
          <p className="mt-2 text-xs leading-5 text-slate-500">
            {t("onYourSideBody")}
          </p>
          <div className="mt-3 flex flex-col gap-3 text-xs">
            <Link className="text-blue-700 hover:underline" href="/sample-report">
              {t("sampleReport")}
            </Link>
            <ChatLink customer className={`${BTN_SECONDARY} px-3 py-2`}>
              <Icon name="forum" size={16} className="text-blue-700" />
              {chat("title")}
            </ChatLink>
          </div>
        </div>
        <div className="mt-6 hidden border-t border-slate-200 pt-5 lg:block">
          <p className="truncate text-sm font-medium text-slate-900">{name || email}</p>
          <p className="truncate text-xs text-slate-500">{email}</p>
          <form action={logoutAction} onSubmit={forgetChat} className="mt-3">
            <button className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-900" type="submit">
              <Icon name="logout" size={15} />
              {t("signOut")}
            </button>
          </form>
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Icon name="lock" size={15} />
            {t("authorizedOnly")}
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <LanguagePicker />
            <Link href="/wallet" className="inline-flex items-center gap-2 rounded-[2px] border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 hover:border-slate-400">
              <Icon name="account_balance_wallet" size={16} />
              {balance}
            </Link>
            <Link href="/notifications" className="relative inline-flex h-9 w-9 items-center justify-center rounded-[2px] border border-slate-200 bg-white text-slate-600 hover:border-slate-400" aria-label={t("notifications")}>
              <Icon name="notifications" size={18} />
              {unread > 0 ? <span data-unread-dot className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-blue-700" /> : null}
            </Link>
            <form action={logoutAction} onSubmit={forgetChat} className="lg:hidden">
              <button
                type="submit"
                aria-label={t("signOut")}
                className="inline-flex h-9 w-9 items-center justify-center rounded-[2px] border border-slate-200 bg-white text-slate-600 hover:border-slate-400"
              >
                <Icon name="logout" size={18} />
              </button>
            </form>
            <Link href="/assessments/new" className={`${BTN_PRIMARY} min-h-9 px-2.5 py-2 text-sm sm:px-3`}>
              <Icon name="add" size={16} />
              <span className="sr-only sm:not-sr-only">{t("new")}</span>
            </Link>
          </div>
        </div>
        <div className="pt-6">{children}</div>
      </div>
    </div>
  );
}
