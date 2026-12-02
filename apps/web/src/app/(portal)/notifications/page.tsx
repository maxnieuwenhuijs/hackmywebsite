import Link from "next/link";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { Icon } from "@/components/icon";
import { Explainer } from "@/components/portal/explainer";
import { BTN_SECONDARY } from "@/lib/ui";
import { markNotificationsRead } from "./actions";

export const dynamic = "force-dynamic";

export default async function NotificationsPage() {
  const user = await requireUser();
  const notifications = await prisma.notification.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 50 });
  const unread = notifications.filter((notification) => !notification.readAt).length;
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Notifications</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">What changed.</h1>
          <p className="mt-2 max-w-xl text-sm leading-6 text-slate-500">
            Queue updates, briefings and report notices. The messages that matter most also go to your account email. A
            delivery code is never shown here: it comes by email only.
          </p>
        </div>
        {unread > 0 ? (
          <form action={markNotificationsRead}>
            <button className={`${BTN_SECONDARY} px-3 py-2 text-sm`} type="submit">Mark all read</button>
          </form>
        ) : null}
      </div>

      <Explainer
        title="What we notify you about"
        open={notifications.length === 0}
        items={[
          { icon: "schedule", title: "Queued", text: "Your place in the queue and an estimated start, the moment you queue a run." },
          { icon: "play_circle", title: "Run started", text: "A worker picked up your assessment. You can follow the swarm live from that moment." },
          { icon: "summarize", title: "Briefing ready", text: "A short, preliminary update each time the budget passes a threshold." },
          { icon: "mark_email_read", title: "Report ready", text: "Your sealed report is waiting. The 48-hour code to open it arrives by email." },
        ]}
        note="You also hear from us when a run fails, ends without a usable result or is cancelled, and when it cannot start because a domain needs to be verified again or a report passphrase is missing."
      />

      <div className="mt-6 overflow-hidden rounded-[2px] border border-slate-200 bg-white">
        {notifications.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-[2px] border border-slate-200 text-slate-400"><Icon name="notifications_none" size={22} /></span>
            <p className="mt-4 text-sm font-medium text-slate-900">Nothing yet</p>
            <p className="mt-1 text-sm text-slate-500">We will notify you when a run starts or a briefing is ready.</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {notifications.map((notification) => (
              <Link key={notification.id} href={notification.href || "/dashboard"} className="block px-5 py-4 hover:bg-slate-50">
                <div className="flex items-start gap-3">
                  <Icon name={notification.readAt ? "notifications_none" : "notifications_active"} size={18} className={notification.readAt ? "mt-0.5 text-slate-400" : "mt-0.5 text-blue-700"} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className={`text-sm text-slate-900 ${notification.readAt ? "" : "font-semibold"}`}>{notification.title}</p>
                      <p className="font-mono text-[10px] text-slate-400">{notification.createdAt.toLocaleString("en-GB")}</p>
                    </div>
                    {notification.body ? <p className="mt-1 text-sm leading-6 text-slate-500">{notification.body}</p> : null}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
