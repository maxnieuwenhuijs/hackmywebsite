import Link from "next/link";
import { getSessionUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { availableWalletCents, briefingCount } from "@/lib/assessments";
import { getI18n } from "@/i18n/server";
import { i18nFor } from "@/i18n/mail";
import { NotificationLink } from "@/components/portal/notification-link";
import { renderNotification } from "@/lib/notifications";
import { packageLabel, runStatusLabel } from "@/app/(portal)/run-status";
import { walletForDisplay } from "@/lib/wallet";
import { Icon } from "@/components/icon";
import { BTN_PRIMARY } from "@/lib/ui";

export const dynamic = "force-dynamic";

function statusTone(status: string) {
  if (status === "RUNNING") return "border-blue-200 bg-blue-50 text-blue-700";
  if (status === "QUEUED" || status === "PENDING_VERIFICATION") return "border-amber-200 bg-amber-50 text-amber-700";
  if (status === "COMPLETE") return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (status === "FAILED" || status === "CANCELLED") return "border-red-200 bg-red-50 text-red-700";
  return "border-slate-200 bg-slate-50 text-slate-600";
}

export default async function DashboardPage() {
  const user = await getSessionUser();
  if (!user) return null;
  const { t, f, locale } = await getI18n("portal.dashboard");
  const reader = i18nFor(locale);
  const tAll = (await getI18n()).t;
  // The wallet is read through walletForDisplay, as on the wallet page: credit that passed
  // its date is taken off first, so every page shows the same available balance.
  const [runs, domains, notifications, totalFindings, keys, wallet] = await Promise.all([
    prisma.run.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 5 }),
    prisma.domain.count({ where: { userId: user.id, status: "VERIFIED" } }),
    prisma.notification.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 4 }),
    prisma.run.count({ where: { userId: user.id, status: { in: ["COMPLETE", "PARTIAL"] } } }),
    prisma.userKey.count({ where: { userId: user.id, revokedAt: null } }),
    walletForDisplay(user.id),
  ]);
  const available = availableWalletCents(wallet);
  // No balance is needed to start: a test is paid for when it starts (fixed packages, packages.ts).
  const checklist = [
    {
      href: "/domains",
      icon: "verified_user",
      title: t("steps.domain.title"),
      text: t("steps.domain.text"),
      done: domains > 0,
    },
    {
      href: "/report-key",
      icon: "key",
      title: t("steps.key.title"),
      text: t("steps.key.text"),
      done: keys > 0,
    },
    {
      href: "/assessments/new",
      icon: "tune",
      title: t("steps.start.title"),
      text: t("steps.start.text"),
      done: runs.length > 0,
    },
  ];
  const doneCount = checklist.filter((item) => item.done).length;
  const nextIndex = checklist.findIndex((item) => !item.done);
  const allDone = doneCount === checklist.length;

  // The three steps to a first report. While one is open they stand right under the main action;
  // once all are done they move to the bottom of the page.
  const gettingStarted = (
    <section className={`${allDone ? "mt-8" : "mt-6"} rounded-[2px] border border-slate-200 bg-white`}>
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 px-5 py-4">
        <div>
          <div className="flex items-center gap-2">
            <Icon name="checklist" size={17} className="text-blue-700" />
            <h2 className="text-sm font-semibold text-slate-900">{t("gettingStarted")}</h2>
          </div>
          <p className="mt-1 text-xs leading-5 text-slate-500">{t("gettingStartedBody")}</p>
        </div>
        <div className="flex items-center gap-3">
          <div className="h-1.5 w-28 overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full bg-linear-to-r from-blue-600 to-blue-500"
              style={{ width: `${(doneCount / checklist.length) * 100}%` }}
            />
          </div>
          <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
            {t("doneOf", { done: doneCount, total: checklist.length })}
          </span>
        </div>
      </div>
      <ol className="grid divide-y divide-slate-100 md:grid-cols-3 md:divide-y-0">
        {checklist.map((item, index) => {
          const isNext = index === nextIndex;
          return (
            <li key={item.href} className={`flex flex-col p-5 ${isNext ? "bg-blue-50/40" : ""}`}>
              <div className="flex items-center gap-3">
                <span
                  className={`flex h-9 w-9 items-center justify-center rounded-[2px] ${
                    item.done
                      ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
                      : isNext
                        ? "bg-linear-to-br from-blue-600 to-blue-500 text-white"
                        : "border border-slate-200 text-slate-400"
                  }`}
                >
                  <Icon name={item.done ? "check" : item.icon} size={18} />
                </span>
                <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">
                  {t("step", { n: index + 1 })}
                  {item.done ? t("stepDone") : isNext ? t("stepNext") : ""}
                </span>
              </div>
              <p className={`mt-4 text-sm font-semibold ${item.done ? "text-slate-500" : "text-slate-900"}`}>{item.title}</p>
              <p className="mt-1 flex-1 text-xs leading-5 text-slate-500">{item.text}</p>
              {item.done ? null : (
                <Link
                  href={item.href}
                  className={
                    isNext
                      ? `${BTN_PRIMARY} mt-4 self-start px-3 py-2 text-xs`
                      : "mt-4 inline-flex items-center gap-1 self-start text-xs font-medium text-blue-700 hover:underline"
                  }
                >
                  {isNext ? t("doNow") : t("open")}
                  <Icon name="arrow_forward" size={14} />
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );

  return (
    <div>
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("overview")}</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">{t("welcomeAnon")}</h1>
        <Link className={`${BTN_PRIMARY} mt-4 px-4 py-2.5 text-sm`} href="/assessments/new">
          {t("startAssessment")}
          <Icon name="arrow_forward" size={16} />
        </Link>
      </div>

      {allDone ? null : gettingStarted}

      <section className="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          [t("stats.available"), f.eur(available), wallet?.heldCents ? t("stats.held", { amount: f.eur(wallet.heldCents) }) : t("stats.noHold"), "account_balance_wallet"],
          [t("stats.domains"), f.number(domains), t("stats.domainsNote"), "verified_user"],
          [t("stats.completed"), f.number(totalFindings), t("stats.completedNote"), "task_alt"],
          [t("stats.active"), f.number(runs.filter((run) => ["QUEUED", "RUNNING", "REPORTING"].includes(run.status)).length), t("stats.activeNote"), "radar"],
        ].map(([label, value, note, icon]) => (
          <div key={label} className="rounded-[2px] border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{label}</p>
              <Icon name={icon} size={17} className="text-slate-400" />
            </div>
            <p className="mt-3 text-2xl font-semibold tracking-tight text-slate-900">{value}</p>
            <p className="mt-1 text-xs text-slate-500">{note}</p>
          </div>
        ))}
      </section>

      <div className="mt-8 grid gap-6 xl:grid-cols-[1fr_340px]">
        <section className="rounded-[2px] border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div className="flex items-center gap-2">
              <Icon name="radar" size={17} className="text-blue-700" />
              <h2 className="text-sm font-semibold text-slate-900">{t("recent")}</h2>
            </div>
            <Link className="text-sm text-blue-700 hover:underline" href="/assessments">{t("viewAll")}</Link>
          </div>
          {runs.length === 0 ? (
            <div className="px-5 py-12 text-center">
              <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-[2px] border border-slate-200 text-slate-400">
                <Icon name="radar" size={22} />
              </span>
              <p className="mt-4 text-sm font-medium text-slate-900">{t("empty")}</p>
              <Link className={`${BTN_PRIMARY} mt-5 px-4 py-2.5 text-sm`} href="/assessments/new">
                {t("choosePackage")}
                <Icon name="arrow_forward" size={16} />
              </Link>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {runs.map((run) => (
                <Link key={run.id} href={`/assessments/${run.id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 hover:bg-slate-50">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-900">{run.host}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {packageLabel(tAll, run.tier)} · {run.retestOfRunId ? tAll("portal.run.stats.free") : f.eur(run.customerBudgetCents)} · {t("briefings", { count: briefingCount(run.customerBudgetCents) })}
                    </p>
                  </div>
                  <span className={`rounded-[2px] border px-2 py-1 text-xs font-semibold uppercase tracking-[0.06em] ${statusTone(run.status)}`}>
                    {runStatusLabel(tAll, run.status)}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-[2px] border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div className="flex items-center gap-2">
              <Icon name="notifications" size={17} className="text-blue-700" />
              <h2 className="text-sm font-semibold text-slate-900">{t("notifications")}</h2>
            </div>
            <Link className="text-sm text-blue-700 hover:underline" href="/notifications">{t("all")}</Link>
          </div>
          {notifications.length === 0 ? (
            <p className="flex items-center gap-2 px-5 py-10 text-sm text-slate-500">
              <Icon name="notifications_none" size={17} className="text-slate-400" />
              <span>{t("noNotifications")}</span>
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {notifications.map((notification) => (
                <NotificationLink key={notification.id} id={notification.id} href={notification.href || "/notifications"} unread={!notification.readAt} className="block px-5 py-4 hover:bg-slate-50">
                  <div className="flex items-start gap-3">
                    <Icon name={notification.readAt ? "notifications_none" : "notifications_active"} size={17} className={notification.readAt ? "mt-0.5 text-slate-400" : "mt-0.5 text-blue-700"} />
                    <div>
                      <p className="text-sm font-medium text-slate-900">{renderNotification(notification, reader).title}</p>
                      {renderNotification(notification, reader).body ? <p className="mt-1 line-clamp-2 text-xs leading-5 text-slate-500">{renderNotification(notification, reader).body}</p> : null}
                    </div>
                  </div>
                </NotificationLink>
              ))}
            </div>
          )}
        </section>
      </div>

      {allDone ? gettingStarted : null}
    </div>
  );
}
