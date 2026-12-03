import Link from "next/link";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { formatEur } from "@/lib/pricing";
import { isWorkingStatus, planThresholds } from "@/lib/assessments";
import { queueSnapshot, queueViewFrom } from "@/lib/queue";
import { Icon } from "@/components/icon";
import { Explainer } from "@/components/portal/explainer";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { StatusChip } from "./status-chip";

export const dynamic = "force-dynamic";

export default async function AssessmentsPage() {
  const user = await requireUser();
  const runs = await prisma.run.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" } });
  const anyWaiting = runs.some((run) => run.status === "QUEUED" || run.status === "PENDING_VERIFICATION");
  const snapshot = anyWaiting ? await queueSnapshot() : null;

  function queueNote(run: { id: string; status: string; stopRequestedAt: Date | null }): string | null {
    if (isWorkingStatus(run.status) && run.stopRequestedAt) return "stop requested";
    if (!snapshot) return null;
    const view = queueViewFrom(snapshot, run);
    if (view.state === "held") return "paused for review";
    if (view.state === "parked") return "verify the domain again";
    if (view.state === "blocked") return view.blocker === "report-key" ? "set a report passphrase to start" : "checking the domain proof";
    if (view.state !== "in-line" || view.position === null) return null;
    const place = `position ${view.position} of ${view.total}`;
    if (view.workers === 0) return `${place} · scanner offline`;
    return view.etaText ? `${place} · starts in about ${view.etaText}` : `${place} · next to start`;
  }

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Assessments</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">Every run, one place.</h1>
          <p className="mt-2 max-w-xl text-sm leading-6 text-slate-500">
            Queue position, live findings and sealed reports. Open a run to follow the swarm while it works.
          </p>
        </div>
        <Link className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`} href="/assessments/new">
          New assessment <Icon name="add" size={16} />
        </Link>
      </div>

      <Explainer
        title="What happens to a run"
        open={runs.length === 0}
        items={[
          { icon: "schedule", title: "Queued", text: "Waiting for a worker, first in, first out. You see your position and an estimated start, and we notify you when it starts for the first time." },
          { icon: "radar", title: "Running", text: "The agents map, probe and prove. A briefing arrives each time the budget passes a threshold." },
          { icon: "fact_check", title: "Reporting", text: "The findings are checked against the evidence, then the report is written and sealed to your key." },
          { icon: "mark_email_read", title: "Complete", text: "We email a 48-hour delivery code. The report of a Deep test is released first, after a person on our team has reviewed its findings." },
        ]}
      />

      <div className="mt-8 overflow-hidden rounded-[2px] border border-slate-200 bg-white">
        {runs.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-[2px] border border-slate-200 text-slate-400"><Icon name="radar" size={22} /></span>
            <p className="mt-4 text-sm font-medium text-slate-900">No assessments yet</p>
            <p className="mx-auto mt-1 max-w-sm text-sm leading-6 text-slate-500">
              Add balance, verify a domain and set a report passphrase to start. Curious what you get back? Read the sample report first.
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-3">
              <Link className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`} href="/assessments/new">
                Start an assessment <Icon name="arrow_forward" size={16} />
              </Link>
              <Link className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} href="/sample-report">
                Sample report
              </Link>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                <tr><th className="px-5 py-3">Target</th><th className="px-5 py-3">Depth</th><th className="px-5 py-3">Budget</th><th className="px-5 py-3">Briefings</th><th className="px-5 py-3">Status</th><th className="px-5 py-3">Started</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {runs.map((run) => {
                  const note = queueNote(run);
                  return (
                    <tr key={run.id} className="hover:bg-slate-50">
                      <td className="px-5 py-4"><Link className="font-medium text-slate-900 hover:text-blue-700" href={`/assessments/${run.id}`}>{run.host}</Link><p className="mt-1 font-mono text-[10px] text-slate-400">{run.id}</p></td>
                      <td className="px-5 py-4 text-slate-600">{run.tier}</td>
                      <td className="px-5 py-4 font-mono text-slate-700">{run.retestOfRunId ? "free retest" : formatEur(run.customerBudgetCents)}</td>
                      <td className="px-5 py-4 text-slate-600">{run.briefingsSent} / {planThresholds(run.briefingPlan, run.customerBudgetCents).length}</td>
                      <td className="px-5 py-4">
                        <StatusChip status={run.status} />
                        {note ? <p className="mt-1.5 text-xs text-slate-500">{note}</p> : null}
                      </td>
                      <td className="px-5 py-4 text-xs text-slate-500">{run.startedAt ? run.startedAt.toLocaleString("en-GB") : "not started"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
