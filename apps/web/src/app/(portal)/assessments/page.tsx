import Link from "next/link";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { getI18n, getT } from "@/i18n/server";
import { isWorkingStatus, planThresholds } from "@/lib/assessments";
import { etaTextIn, queueSnapshot, queueViewFrom } from "@/lib/queue";
import { Icon } from "@/components/icon";
import { IconLines, MoreInfo } from "@/components/portal/more-info";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { packageLabel } from "../run-status";
import { StatusChip } from "./status-chip";

export const dynamic = "force-dynamic";

export default async function AssessmentsPage() {
  const user = await requireUser();
  const { t, f } = await getI18n("portal.assessments");
  const tq = await getT("queue");
  const tAll = await getT();
  // A run that was queued as a free retest before that offer ended (src/lib/retests.ts) cost nothing: "Free".
  const free = (await getT("portal.run.stats"))("free");
  const runs = await prisma.run.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" } });
  const anyWaiting = runs.some((run) => run.status === "QUEUED" || run.status === "PENDING_VERIFICATION");
  const snapshot = anyWaiting ? await queueSnapshot() : null;

  function queueNote(run: { id: string; status: string; stopRequestedAt: Date | null }): string | null {
    if (isWorkingStatus(run.status) && run.stopRequestedAt) return t("queue.stopRequested");
    if (!snapshot) return null;
    const view = queueViewFrom(snapshot, run);
    if (view.state === "held") return t("queue.held");
    if (view.state === "parked") return t("queue.parked");
    if (view.state === "blocked") return view.blocker === "report-key" ? t("queue.blockedKey") : t("queue.blockedProof");
    if (view.state !== "in-line" || view.position === null) return null;
    const place = t("queue.position", { position: view.position, total: view.total });
    if (view.workers === 0) return t("queue.offline", { place });
    const eta = etaTextIn(view.eta, tq) ?? view.etaText;
    return eta ? t("queue.eta", { place, eta }) : t("queue.next", { place });
  }

  return (
    <div>
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">{t("title")}</h1>
        {/* The main action of the page, right under the title. */}
        <Link className={`${BTN_PRIMARY} mt-4 px-4 py-2.5 text-sm`} href="/assessments/new">
          {t("new")} <Icon name="add" size={16} />
        </Link>
      </div>

      <div className="mt-6 overflow-hidden rounded-[2px] border border-slate-200 bg-white">
        {runs.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-[2px] border border-slate-200 text-slate-400"><Icon name="radar" size={22} /></span>
            <p className="mt-4 text-sm font-medium text-slate-900">{t("empty")}</p>
            <div className="mt-5 flex flex-wrap justify-center gap-3">
              <Link className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`} href="/assessments/new">
                {t("start")} <Icon name="arrow_forward" size={16} />
              </Link>
              <Link className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} href="/sample-report">
                {t("sampleReport")}
              </Link>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                <tr><th className="px-5 py-3">{t("col.target")}</th><th className="px-5 py-3">{t("col.depth")}</th><th className="px-5 py-3">{t("col.budget")}</th><th className="px-5 py-3">{t("col.updates")}</th><th className="px-5 py-3">{t("col.status")}</th><th className="px-5 py-3">{t("col.started")}</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {runs.map((run) => {
                  const note = queueNote(run);
                  return (
                    <tr key={run.id} className="hover:bg-slate-50">
                      <td className="px-5 py-4"><Link className="font-medium text-slate-900 hover:text-blue-700" href={`/assessments/${run.id}`}>{run.host}</Link><p className="mt-1 font-mono text-[10px] text-slate-400">{run.id}</p></td>
                      <td className="px-5 py-4 text-slate-600">{packageLabel(tAll, run.tier)}</td>
                      <td className="px-5 py-4 font-mono text-slate-700">{run.retestOfRunId ? free : f.eur(run.customerBudgetCents)}</td>
                      <td className="px-5 py-4 text-slate-600">{run.briefingsSent} / {planThresholds(run.briefingPlan, run.customerBudgetCents).length}</td>
                      <td className="px-5 py-4">
                        <StatusChip status={run.status} />
                        {note ? <p className="mt-1.5 text-xs text-slate-500">{note}</p> : null}
                      </td>
                      <td className="px-5 py-4 text-xs text-slate-500">{run.startedAt ? f.dateTime(run.startedAt) : t("notStarted")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* What happens to a run, one line per state. Closed: the run page says where a run stands. */}
      <MoreInfo className="mt-6" label={t("explainer.title")}>
        <IconLines
          lines={[
            ["schedule", <><span className="font-medium text-slate-900">{t("explainer.queued.title")}</span>: {t("explainer.queued.text")}</>],
            ["radar", <><span className="font-medium text-slate-900">{t("explainer.running.title")}</span>: {t("explainer.running.text")}</>],
            ["fact_check", <><span className="font-medium text-slate-900">{t("explainer.reporting.title")}</span>: {t("explainer.reporting.text")}</>],
            ["mark_email_read", <><span className="font-medium text-slate-900">{t("explainer.complete.title")}</span>: {t("explainer.complete.text")}</>],
          ]}
        />
      </MoreInfo>
    </div>
  );
}
