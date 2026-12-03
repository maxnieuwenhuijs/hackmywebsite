import Link from "next/link";
import { HOLD_ATTENTION_DAYS, oldHoldCutoff } from "@/lib/abuse";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { formatEur } from "@/lib/pricing";
import { WORKER_LIVE_MS, isWorkerLive } from "@/lib/queue";
import { Icon } from "@/components/icon";
import { CARD, LINK, PageHeader, Stat, StatusChip, TABLE_HEAD, type Tone, humanize, runTone, utc } from "@/components/admin/ui";

export const dynamic = "force-dynamic";

type Attention = { key: string; tone: Tone; text: string; href: string; action: string };

export default async function AdminOverviewPage() {
  await requireAdmin();
  const now = new Date();

  const [
    customers,
    paid,
    queued,
    running,
    verifiedDomains,
    openTickets,
    overdueTickets,
    openHolds,
    oldHolds,
    failedMail,
    stalledRuns,
    workers,
    quarantinedPools,
    quarantinedIps,
    waitingReviews,
    recent,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.payment.aggregate({ where: { status: "PAID" }, _sum: { amountCents: true }, _count: true }),
    prisma.run.count({ where: { status: "QUEUED" } }),
    prisma.run.count({ where: { status: { in: ["RUNNING", "REPORTING"] } } }),
    prisma.domain.count({ where: { status: "VERIFIED" } }),
    prisma.abuseTicket.count({ where: { status: { not: "closed" } } }),
    prisma.abuseTicket.count({ where: { status: { not: "closed" }, deadlineAt: { lt: now } } }),
    prisma.abuseFlag.count({ where: { status: "open" } }),
    // Q&A S29: a hold never expires, so one that is open for more than a week asks for a decision.
    prisma.abuseFlag.count({ where: { status: "open", createdAt: { lt: oldHoldCutoff(now) } } }),
    prisma.emailOutbox.count({ where: { status: "failed" } }),
    prisma.run.count({ where: { status: { in: ["RUNNING", "REPORTING"] }, leaseExpiresAt: { lt: now } } }),
    prisma.worker.findMany({ where: { status: { not: "DISABLED" } }, select: { status: true, lastSeenAt: true } }),
    prisma.egressPool.count({ where: { status: "QUARANTINED" } }),
    prisma.egressIpState.count({ where: { status: "QUARANTINED" } }),
    // Deep tests whose report is held for its expert review (src/lib/deep-review.ts).
    prisma.runReview.count({ where: { status: "waiting" } }),
    prisma.run.findMany({
      orderBy: { createdAt: "desc" },
      take: 8,
      select: { id: true, host: true, tier: true, status: true, customerBudgetCents: true, createdAt: true, user: { select: { id: true, email: true } } },
    }),
  ]);

  // The same rule as the Workers page and the customer's queue text (src/lib/queue.ts).
  const liveWorkers = workers.filter((worker) => isWorkerLive(worker, now)).length;
  const liveMinutes = Math.round(WORKER_LIVE_MS / 60_000);
  const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

  const attention: Attention[] = [];
  if (overdueTickets > 0) {
    attention.push({ key: "overdue", tone: "bad", text: `${plural(overdueTickets, "abuse notice is", "abuse notices are")} past the deadline.`, href: "/admin/abuse", action: "Open the abuse desk" });
  }
  if (openTickets - overdueTickets > 0) {
    attention.push({ key: "tickets", tone: "wait", text: `${plural(openTickets - overdueTickets, "abuse notice is", "abuse notices are")} open.`, href: "/admin/abuse", action: "Open the abuse desk" });
  }
  if (oldHolds > 0) {
    attention.push({
      key: "old-holds",
      tone: "bad",
      text: `${plural(oldHolds, "hold has", "holds have")} been open for more than ${HOLD_ATTENTION_DAYS} days. The runs under ${oldHolds === 1 ? "it" : "them"} wait and keep their budget reserved.`,
      href: "/admin/abuse/holds",
      action: "Open the holds",
    });
  }
  if (openHolds - oldHolds > 0) {
    // With old holds listed above, these are the others: the two lines together count every open hold once.
    const others = oldHolds > 0 ? "other " : "";
    attention.push({
      key: "holds",
      tone: "wait",
      text: `${plural(openHolds - oldHolds, `${others}hold is`, `${others}holds are`)} waiting for a decision. Held runs do not start.`,
      href: "/admin/abuse/holds",
      action: "Open the holds",
    });
  }
  if (waitingReviews > 0) {
    attention.push({
      key: "reviews",
      tone: "wait",
      text: `${plural(waitingReviews, "Deep test waits", "Deep tests wait")} for an expert review. ${waitingReviews === 1 ? "Its report goes" : "Their reports go"} to the customer only when someone with the Ops or Admin role releases ${waitingReviews === 1 ? "it" : "them"}.`,
      href: "/admin/runs?review=waiting",
      action: "Open the reviews",
    });
  }
  if (stalledRuns > 0) {
    attention.push({ key: "stalled", tone: "bad", text: `${plural(stalledRuns, "active run has", "active runs have")} not heard from the worker since the lease ran out.`, href: "/admin/runs", action: "See the runs" });
  }
  if (queued > 0 && liveWorkers === 0) {
    attention.push({ key: "workers", tone: "bad", text: `${plural(queued, "run is", "runs are")} queued and no worker has reported in the last ${liveMinutes} minutes.`, href: "/admin/workers", action: "See the workers" });
  }
  if (failedMail > 0) {
    attention.push({ key: "mail", tone: "wait", text: `${plural(failedMail, "email", "emails")} could not be delivered.`, href: "/admin/email", action: "Open the outbox" });
  }
  if (quarantinedPools + quarantinedIps > 0) {
    attention.push({
      key: "egress",
      tone: "neutral",
      text: `${plural(quarantinedPools, "range", "ranges")} and ${plural(quarantinedIps, "address", "addresses")} are quarantined.`,
      href: "/admin/egress",
      action: "Open egress",
    });
  }

  return (
    <div>
      <PageHeader eyebrow="Operations" title="What needs you now." lead="Open notices, stuck runs and failed mail come first. The numbers below are the whole service at a glance." />

      <section className={`mt-6 ${CARD}`} aria-label="Needs attention">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">Needs attention</h2>
        </div>
        {attention.length === 0 ? (
          <p className="flex items-center gap-3 px-5 py-6 text-sm text-slate-700">
            <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" />
            Nothing is waiting for staff.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {attention.map((item) => (
              <li key={item.key} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-sm" data-attention={item.key}>
                <span className="flex items-start gap-3 text-slate-700">
                  <span
                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${item.tone === "bad" ? "bg-red-500" : item.tone === "wait" ? "bg-amber-500" : "bg-slate-300"}`}
                    aria-hidden="true"
                  />
                  {item.text}
                </span>
                <Link className={`${LINK} shrink-0 text-sm`} href={item.href}>
                  {item.action}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Accounts" value={customers.toLocaleString("en-GB")} note="Customers and staff" href="/admin/customers" icon="group" />
        <Stat label="Payments" value={formatEur(paid._sum.amountCents || 0)} note={`${paid._count} payment${paid._count === 1 ? "" : "s"}, before refunds`} href="/admin/payments" icon="payments" />
        <Stat label="Runs" value={`${running} running`} note={`${queued} queued, ${liveWorkers} worker${liveWorkers === 1 ? "" : "s"} reporting`} href="/admin/runs" icon="radar" />
        <Stat label="Verified domains" value={verifiedDomains.toLocaleString("en-GB")} note="With a valid ownership proof" href="/admin/verifications" icon="verified_user" />
      </section>

      <section className={`mt-6 overflow-hidden ${CARD}`}>
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Latest runs</h2>
            <p className="mt-1 text-xs text-slate-500">The eight most recent, across all customers.</p>
          </div>
          <Link className={`${LINK} text-sm`} href="/admin/runs">
            All runs
          </Link>
        </div>
        {recent.length === 0 ? (
          <p className="px-5 py-8 text-sm text-slate-500">No run yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-5 py-3">Customer</th>
                  <th className="px-5 py-3">Target</th>
                  <th className="px-5 py-3">Tier</th>
                  <th className="px-5 py-3">Budget</th>
                  <th className="px-5 py-3">Created</th>
                  <th className="px-5 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recent.map((run) => (
                  <tr key={run.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3">
                      <Link className="text-slate-900 hover:text-blue-700" href={`/admin/customers/${run.user.id}`}>
                        {run.user.email || "no address"}
                      </Link>
                    </td>
                    <td className="px-5 py-3 font-medium text-slate-900">{run.host}</td>
                    <td className="px-5 py-3 text-slate-700">{humanize(run.tier)}</td>
                    <td className="px-5 py-3 text-slate-700">{formatEur(run.customerBudgetCents)}</td>
                    <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">{utc(run.createdAt)}</td>
                    <td className="px-5 py-3">
                      <StatusChip tone={runTone(run.status)}>{humanize(run.status)}</StatusChip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="mt-6 grid gap-3 sm:grid-cols-3">
        {(
          [
            ["/admin/abuse/new", "edit_note", "Log an abuse notice", "The clock starts when the notice arrives."],
            ["/admin/customers", "person_search", "Find a customer", "By email, domain or run id."],
            ["/admin/audit", "policy", "Audit log", "Who did what, and when."],
          ] as const
        ).map(([href, icon, title, text]) => (
          <Link key={href} href={href} className={`${CARD} flex items-start gap-3 p-4 transition hover:border-slate-400`}>
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] border border-slate-200 text-blue-700">
              <Icon name={icon} size={17} />
            </span>
            <span>
              <span className="block text-sm font-medium text-slate-900">{title}</span>
              <span className="mt-0.5 block text-xs leading-5 text-slate-500">{text}</span>
            </span>
          </Link>
        ))}
      </section>
    </div>
  );
}
