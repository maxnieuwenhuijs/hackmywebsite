import Link from "next/link";
import { getSessionUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { formatUsd } from "@/lib/pricing";
import { availableWalletCents, briefingCount } from "@/lib/assessments";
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
  // The wallet is read through walletForDisplay, as on the wallet page: credit that passed
  // its date is taken off first, so every page shows the same available balance.
  const [runs, domains, notifications, totalFindings, keys, paidTopUps, wallet] = await Promise.all([
    prisma.run.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 5 }),
    prisma.domain.count({ where: { userId: user.id, status: "VERIFIED" } }),
    prisma.notification.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 4 }),
    prisma.run.count({ where: { userId: user.id, status: { in: ["COMPLETE", "PARTIAL"] } } }),
    prisma.userKey.count({ where: { userId: user.id, revokedAt: null } }),
    prisma.payment.count({ where: { userId: user.id, status: "PAID" } }),
    walletForDisplay(user.id),
  ]);
  const available = availableWalletCents(wallet);
  const firstName = (user.name || user.email || "there").split(" ")[0].split("@")[0];
  const checklist = [
    {
      href: "/wallet",
      icon: "add_card",
      title: "Add balance",
      text: "Prepaid credit from $50. A run only holds its cap and releases what it does not use.",
      done: paidTopUps > 0 || (wallet?.balanceCents ?? 0) >= 5_000 || runs.length > 0,
    },
    {
      href: "/domains",
      icon: "verified_user",
      title: "Verify a domain",
      text: "Prove you control the site with a DNS record, a file, a meta tag, a role mailbox or a signed authorization. One proof is enough.",
      done: domains > 0,
    },
    {
      href: "/report-key",
      icon: "key",
      title: "Set your report passphrase",
      text: "Your final report is sealed to this key. Without it nobody can open the report, not even us.",
      done: keys > 0,
    },
    {
      href: "/assessments/new",
      icon: "tune",
      title: "Start an assessment",
      text: "Pick a depth and a budget cap. You get live briefings while the swarm works.",
      done: runs.length > 0,
    },
  ];
  const doneCount = checklist.filter((item) => item.done).length;
  const nextIndex = checklist.findIndex((item) => !item.done);

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Overview</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">Welcome back, {firstName}.</h1>
          <p className="mt-2 max-w-xl text-sm leading-6 text-slate-500">
            Your balance, verified domains and assessments in one place.
            {doneCount < checklist.length ? " New here? The steps below get your first run going." : ""}
          </p>
        </div>
        <Link className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`} href="/assessments/new">
          Start an assessment
          <Icon name="arrow_forward" size={16} />
        </Link>
      </div>

      <section className="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          ["Available balance", formatUsd(available), wallet?.heldCents ? `${formatUsd(wallet.heldCents)} held` : "No active hold", "account_balance_wallet"],
          ["Verified domains", String(domains), "ownership proof on file", "verified_user"],
          ["Completed runs", String(totalFindings), "final reports available", "task_alt"],
          ["Active assessments", String(runs.filter((run) => ["QUEUED", "RUNNING", "REPORTING"].includes(run.status)).length), "queued or running", "radar"],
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
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Recent assessments</h2>
              <p className="mt-1 text-xs text-slate-500">Live briefings and sealed reports.</p>
            </div>
            <Link className="text-sm text-blue-700 hover:underline" href="/assessments">View all</Link>
          </div>
          {runs.length === 0 ? (
            <div className="px-5 py-12 text-center">
              <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-[2px] border border-slate-200 text-slate-400">
                <Icon name="radar" size={22} />
              </span>
              <p className="mt-4 text-sm font-medium text-slate-900">No assessments yet</p>
              <p className="mx-auto mt-1 max-w-sm text-sm leading-6 text-slate-500">
                Top up your balance, verify a domain, then choose Recon, Pentest or Deep.
              </p>
              <Link className={`${BTN_PRIMARY} mt-5 px-4 py-2.5 text-sm`} href="/wallet">
                Add balance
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
                      {run.tier} · {formatUsd(run.customerBudgetCents)} cap · {briefingCount(run.customerBudgetCents)} briefing{briefingCount(run.customerBudgetCents) === 1 ? "" : "s"}
                    </p>
                  </div>
                  <span className={`rounded-[2px] border px-2 py-1 text-xs font-semibold uppercase tracking-[0.06em] ${statusTone(run.status)}`}>
                    {run.status.replaceAll("_", " ")}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-[2px] border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <h2 className="text-sm font-semibold text-slate-900">Notifications</h2>
            <Link className="text-sm text-blue-700 hover:underline" href="/notifications">All</Link>
          </div>
          {notifications.length === 0 ? (
            <p className="px-5 py-10 text-sm text-slate-500">Nothing yet. We notify you when a run starts and when a briefing is ready.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {notifications.map((notification) => (
                <Link key={notification.id} href={notification.href || "/notifications"} className="block px-5 py-4 hover:bg-slate-50">
                  <div className="flex items-start gap-3">
                    <Icon name={notification.readAt ? "notifications_none" : "notifications_active"} size={17} className={notification.readAt ? "mt-0.5 text-slate-400" : "mt-0.5 text-blue-700"} />
                    <div>
                      <p className="text-sm font-medium text-slate-900">{notification.title}</p>
                      {notification.body ? <p className="mt-1 line-clamp-2 text-xs leading-5 text-slate-500">{notification.body}</p> : null}
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="mt-8 rounded-[2px] border border-slate-200 bg-white">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Getting started</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              Four steps from sign-up to a sealed report. We only test what you prove is yours, and only you can
              open the final report.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="h-1.5 w-28 overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full bg-linear-to-r from-blue-600 to-blue-500"
                style={{ width: `${(doneCount / checklist.length) * 100}%` }}
              />
            </div>
            <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
              {doneCount} of {checklist.length} done
            </span>
          </div>
        </div>
        <ol className="grid divide-y divide-slate-100 md:grid-cols-2 md:divide-y-0 xl:grid-cols-4">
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
                    Step {index + 1}
                    {item.done ? " · done" : isNext ? " · next" : ""}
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
                    {isNext ? "Do this now" : "Open"}
                    <Icon name="arrow_forward" size={14} />
                  </Link>
                )}
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
