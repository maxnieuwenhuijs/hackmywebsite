import Link from "next/link";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { Icon } from "@/components/icon";
import { Explainer } from "@/components/portal/explainer";
import { BTN_SECONDARY } from "@/lib/ui";
import { markNotificationsRead } from "./actions";
import { getI18n } from "@/i18n/server";
import { i18nFor } from "@/i18n/mail";
import { renderNotification } from "@/lib/notifications";

export const dynamic = "force-dynamic";

export default async function NotificationsPage() {
  const user = await requireUser();
  const { t, f, locale } = await getI18n("portal.notifications");
  const reader = i18nFor(locale);
  const notifications = await prisma.notification.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 50 });
  const unread = notifications.filter((notification) => !notification.readAt).length;
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">{t("title")}</h1>
          <p className="mt-2 max-w-xl text-sm leading-6 text-slate-500">
            {t("intro")}
          </p>
        </div>
        {unread > 0 ? (
          <form action={markNotificationsRead}>
            <button className={`${BTN_SECONDARY} px-3 py-2 text-sm`} type="submit">{t("markAllRead")}</button>
          </form>
        ) : null}
      </div>

      <Explainer
        title={t("explainer.title")}
        open={notifications.length === 0}
        items={[
          { icon: "schedule", title: t("explainer.queuedTitle"), text: t("explainer.queuedText") },
          { icon: "play_circle", title: t("explainer.startedTitle"), text: t("explainer.startedText") },
          { icon: "summarize", title: t("explainer.progressTitle"), text: t("explainer.progressText") },
          { icon: "mark_email_read", title: t("explainer.reportTitle"), text: t("explainer.reportText") },
        ]}
        note={t("explainer.note")}
      />

      <div className="mt-6 overflow-hidden rounded-[2px] border border-slate-200 bg-white">
        {notifications.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-[2px] border border-slate-200 text-slate-400"><Icon name="notifications_none" size={22} /></span>
            <p className="mt-4 text-sm font-medium text-slate-900">{t("emptyTitle")}</p>
            <p className="mt-1 text-sm text-slate-500">{t("emptyText")}</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {notifications.map((notification) => {
              const shown = renderNotification(notification, reader);
              return (
              <Link key={notification.id} href={notification.href || "/dashboard"} className="block px-5 py-4 hover:bg-slate-50">
                <div className="flex items-start gap-3">
                  <Icon name={notification.readAt ? "notifications_none" : "notifications_active"} size={18} className={notification.readAt ? "mt-0.5 text-slate-400" : "mt-0.5 text-blue-700"} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className={`text-sm text-slate-900 ${notification.readAt ? "" : "font-semibold"}`}>{shown.title}</p>
                      <p className="font-mono text-[10px] text-slate-400">{notification.createdAt.toLocaleString(f.intl)}</p>
                    </div>
                    {shown.body ? <p className="mt-1 text-sm leading-6 text-slate-500">{shown.body}</p> : null}
                  </div>
                </div>
              </Link>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
