import Link from "next/link";
import { HOLD_ATTENTION_DAYS, oldHoldCutoff } from "@/lib/abuse";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { formatEur } from "@/lib/pricing";
import { WORKER_LIVE_MS, isWorkerLive } from "@/lib/queue";
import { Icon } from "@/components/icon";
import { codeLabel } from "@/components/admin/i18n";
import { CARD, LINK, PageHeader, Stat, StatusChip, TABLE_HEAD, type Tone, humanize, runTone, utc } from "@/components/admin/ui";
import { getT } from "@/i18n/server";

export const dynamic = "force-dynamic";

type Attention = { key: string; tone: Tone; text: string; href: string; action: string };

const ATTENTION_ICON: Record<Tone, { name: string; colour: string }> = {
  bad: { name: "error", colour: "text-red-600" },
  wait: { name: "schedule", colour: "text-amber-600" },
  busy: { name: "pending", colour: "text-blue-600" },
  good: { name: "check_circle", colour: "text-emerald-600" },
  neutral: { name: "info", colour: "text-slate-400" },
};

export default async function AdminOverviewPage() {
  await requireAdmin();
  const t = await getT("admin.overview");
  const tc = await getT("admin.common");
  const te = await getT("admin.enums");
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

  const attention: Attention[] = [];
  if (overdueTickets > 0) {
    attention.push({ key: "overdue", tone: "bad", text: t("attention.overdue", { count: overdueTickets }), href: "/admin/abuse", action: t("go.abuse") });
  }
  if (openTickets - overdueTickets > 0) {
    attention.push({ key: "tickets", tone: "wait", text: t("attention.tickets", { count: openTickets - overdueTickets }), href: "/admin/abuse", action: t("go.abuse") });
  }
  if (oldHolds > 0) {
    attention.push({
      key: "old-holds",
      tone: "bad",
      text: t("attention.oldHolds", { count: oldHolds, days: HOLD_ATTENTION_DAYS }),
      href: "/admin/abuse/holds",
      action: t("go.holds"),
    });
  }
  if (openHolds - oldHolds > 0) {
    // With old holds listed above, these are the others: the two lines together count every open hold once.
    attention.push({
      key: "holds",
      tone: "wait",
      text: t(oldHolds > 0 ? "attention.otherHolds" : "attention.holds", { count: openHolds - oldHolds }),
      href: "/admin/abuse/holds",
      action: t("go.holds"),
    });
  }
  if (waitingReviews > 0) {
    attention.push({ key: "reviews", tone: "wait", text: t("attention.reviews", { count: waitingReviews }), href: "/admin/runs?review=waiting", action: t("go.reviews") });
  }
  if (stalledRuns > 0) {
    attention.push({ key: "stalled", tone: "bad", text: t("attention.stalled", { count: stalledRuns }), href: "/admin/runs", action: t("go.runs") });
  }
  if (queued > 0 && liveWorkers === 0) {
    attention.push({ key: "workers", tone: "bad", text: t("attention.workers", { count: queued, minutes: liveMinutes }), href: "/admin/workers", action: t("go.workers") });
  }
  if (failedMail > 0) {
    attention.push({ key: "mail", tone: "wait", text: t("attention.mail", { count: failedMail }), href: "/admin/email", action: t("go.mail") });
  }
  if (quarantinedPools + quarantinedIps > 0) {
    attention.push({
      key: "egress",
      tone: "neutral",
      text: t("attention.egress", { pools: quarantinedPools, ips: quarantinedIps }),
      href: "/admin/egress",
      action: t("go.egress"),
    });
  }

  return (
    <div>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} lead={t("lead")} />

      <section className={`mt-6 ${CARD}`} aria-label={t("attention.heading")}>
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">{t("attention.heading")}</h2>
        </div>
        {attention.length === 0 ? (
          <p className="flex items-center gap-3 px-5 py-6 text-sm text-slate-700">
            <Icon name="check_circle" size={18} className="shrink-0 text-emerald-600" />
            <span>{t("attention.none")}</span>
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {attention.map((item) => (
              <li key={item.key} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-sm" data-attention={item.key}>
                <span className="flex items-start gap-3 text-slate-700">
                  <Icon name={ATTENTION_ICON[item.tone].name} size={18} className={`shrink-0 ${ATTENTION_ICON[item.tone].colour}`} />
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
        <Stat id="Accounts" label={t("stats.accounts")} value={customers.toLocaleString("en-GB")} note={t("stats.accountsNote")} href="/admin/customers" icon="group" />
        <Stat
          id="Payments"
          label={t("stats.payments")}
          value={formatEur(paid._sum.amountCents || 0)}
          note={t("stats.paymentsNote", { count: paid._count })}
          href="/admin/payments"
          icon="payments"
        />
        <Stat
          id="Runs"
          label={t("stats.runs")}
          value={t("stats.running", { count: running })}
          note={t("stats.runsNote", { queued, workers: liveWorkers })}
          href="/admin/runs"
          icon="radar"
        />
        <Stat
          id="Verified domains"
          label={t("stats.domains")}
          value={verifiedDomains.toLocaleString("en-GB")}
          note={t("stats.domainsNote")}
          href="/admin/verifications"
          icon="verified_user"
        />
      </section>

      <section className={`mt-6 overflow-hidden ${CARD}`}>
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">{t("latest.heading")}</h2>
            <p className="mt-1 text-xs text-slate-500">{t("latest.text")}</p>
          </div>
          <Link className={`${LINK} text-sm`} href="/admin/runs">
            {t("latest.all")}
          </Link>
        </div>
        {recent.length === 0 ? (
          <p className="px-5 py-8 text-sm text-slate-500">{t("latest.none")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-5 py-3">{t("latest.customer")}</th>
                  <th className="px-5 py-3">{t("latest.target")}</th>
                  <th className="px-5 py-3">{t("latest.tier")}</th>
                  <th className="px-5 py-3">{t("latest.budget")}</th>
                  <th className="px-5 py-3">{t("latest.created")}</th>
                  <th className="px-5 py-3">{t("latest.status")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recent.map((run) => (
                  <tr key={run.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3">
                      <Link className="text-slate-900 hover:text-blue-700" href={`/admin/customers/${run.user.id}`}>
                        {run.user.email || tc("noAddress")}
                      </Link>
                    </td>
                    <td className="px-5 py-3 font-medium text-slate-900">{run.host}</td>
                    {/* Package names stay names in every language. */}
                    <td className="px-5 py-3 text-slate-700">{humanize(run.tier)}</td>
                    <td className="px-5 py-3 text-slate-700">{formatEur(run.customerBudgetCents)}</td>
                    <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">{utc(run.createdAt, tc("notSet"))}</td>
                    <td className="px-5 py-3">
                      <StatusChip tone={runTone(run.status)}>{codeLabel(te, "runStatus", run.status)}</StatusChip>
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
            ["/admin/abuse/new", "edit_note", "logNotice"],
            ["/admin/customers", "person_search", "findCustomer"],
            ["/admin/audit", "policy", "audit"],
          ] as const
        ).map(([href, icon, key]) => (
          <Link key={href} href={href} className={`${CARD} flex items-start gap-3 p-4 transition hover:border-slate-400`}>
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] border border-slate-200 text-blue-700">
              <Icon name={icon} size={17} />
            </span>
            <span>
              <span className="block text-sm font-medium text-slate-900">{t(`shortcuts.${key}.title`)}</span>
              <span className="mt-0.5 block text-xs leading-5 text-slate-500">{t(`shortcuts.${key}.text`)}</span>
            </span>
          </Link>
        ))}
      </section>
    </div>
  );
}
