import Link from "next/link";
import { notFound } from "next/navigation";
import { recordStaffView, requireAdmin, staffCan } from "@/lib/authz";
import { STAFF_ROLE_LABELS } from "@/lib/staff-roles";
import { formatEur } from "@/lib/pricing";
import {
  TARGET_FACTOR_MAX,
  TARGET_FACTOR_MIN,
  aiUsdEurRate,
  formatFactor,
  formatUsdCents,
  marginCents,
  marginPercent,
  markupFactor,
  modelFor,
  recommendedPriceCents,
  tokenCostUsd,
  usdToEurCents,
} from "@/lib/ai-costs";
import { cleanFindings, isOpenStatus, isWorkingStatus } from "@/lib/assessments";
import { prisma } from "@/lib/db";
import { needsExpertReview } from "@/lib/packages";
import { StatusChip } from "@/app/(portal)/assessments/status-chip";
import { Icon } from "@/components/icon";
import { FindingIcon } from "@/components/finding-icon";
import { ConfirmFields } from "@/components/admin/ui";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { killByIpAction, killRunAction, placeHoldAction, releaseReviewAction, resolveHoldAction, stopRunAction } from "../actions";
import { loadRunDossier } from "../dossier";

export const dynamic = "force-dynamic";

const DONE: Record<string, string> = {
  reason: "Nothing was done: a reason is required.",
  cancelled: "The run was waiting and is cancelled. Nothing was charged.",
  "stop-requested": "The stop order is given. The run ends when the worker confirms, at the latest in ten minutes.",
  "already-requested": "A stop order was already given for this run.",
  "not-active": "Nothing to stop: no open run matched.",
  missing: "This run does not exist any more.",
  killed: "The run is stopped, or told to stop if a worker has it.",
  held: "The hold is in place.",
  released: "The hold is released.",
  rejected: "The hold is rejected and the runs it covered are cancelled at no charge.",
  confirm: "Nothing was done: tick the confirmation box first.",
  "hold-reason": "Nothing was done: write a reason of at least 10 characters. It goes into the audit log.",
  "hold-decided": "That hold was already decided. Nothing changed.",
  "hold-missing": "That hold does not exist any more.",
  "review-released": "The report is released. The customer gets the code to open it and a mail with a link to plan a call about it.",
  "review-confirm": "Nothing was released: tick that you reviewed every finding first.",
  "review-note": "Nothing was released: write what you checked, at least 10 characters. It goes into the audit log.",
  "review-already": "This review was already released. Nothing changed.",
  "review-missing": "This run has no review waiting.",
  "review-own-account": "Nothing was released: this test is on your own account. Ask another member of staff to review it.",
  "review-no-report": "Nothing was released: the sealed report of this run is gone, so there is nothing to release.",
};

function utc(value: string | null): string {
  return value ? `${value.slice(0, 19).replace("T", " ")} UTC` : "not recorded";
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-[2px] border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-5 py-4">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        {hint ? <p className="mt-1 text-xs leading-5 text-slate-500">{hint}</p> : null}
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}

function Facts({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{label}</dt>
          <dd className="mt-1 break-words text-sm text-slate-800">{value === null || value === undefined || value === "" ? "not recorded" : value}</dd>
        </div>
      ))}
    </dl>
  );
}

const INPUT = "mt-1.5 w-full rounded-[2px] border border-slate-300 px-3 py-2 text-sm font-normal normal-case tracking-normal text-slate-900 outline-none focus:border-blue-700";
const LABEL = "block text-xs font-semibold uppercase tracking-[0.06em] text-slate-500";

export default async function AdminRunDossierPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string }>;
}) {
  const admin = await requireAdmin();
  // Every role reads the run file; its controls need the Ops role (S3d).
  const can = staffCan(admin.role);
  const { id } = await params;
  const query = await searchParams;
  const dossier = await loadRunDossier(id);
  if (!dossier) notFound();
  // Looking at a run file leaves a trace (run.view), as the customer page does.
  await recordStaffView(admin, { kind: "run", id: dossier.run.id, userId: dossier.customer.userId });

  const { run, customer, authorization, ownership, worker, scanner, egress, stop, holds, report, timeline } = dossier;
  // Cost & margin: use the token-derived provider cost when the worker reported it,
  // otherwise fall back to the metered internal cost (src/lib/ai-costs.ts).
  const aiRate = run.aiUsdEurRate ?? aiUsdEurRate();
  const aiModel = modelFor(run.aiModel);
  const aiTokens = { input: run.inputTokens, output: run.outputTokens, cacheRead: run.cacheReadTokens };
  const aiTokenTotal = run.inputTokens + run.outputTokens + run.cacheReadTokens;
  const aiUsdCents =
    run.apiCostUsdCents ?? (aiModel && aiTokenTotal > 0 ? Math.round(tokenCostUsd(aiTokens, aiModel) * 100) : null);
  const aiEurCents =
    run.apiCostEurCents ?? (aiUsdCents !== null ? usdToEurCents(aiUsdCents / 100, aiRate) : null);
  const costForMarginCents = aiEurCents ?? run.internalCostCents;
  const costFactor = markupFactor(run.chargedCents, costForMarginCents);
  const costMarginCents = marginCents(run.chargedCents, costForMarginCents);
  const costMarginPct = marginPercent(run.chargedCents, costForMarginCents);
  // The expert review of a Deep test: the findings for the roles that may release it, while it waits, and the
  // reviewer's note once released. Neither is part of the dossier, so neither goes into its export.
  const review = run.review;
  const reviewRow = review ? await prisma.run.findUnique({ where: { id: run.id }, select: { findings: true, review: { select: { note: true } } } }) : null;
  const reviewFindings = review?.status === "waiting" && can("run.review") ? cleanFindings(reviewRow?.findings) : [];
  const reviewNote = reviewRow?.review?.note ?? null;
  const open = isOpenStatus(run.status);
  const working = isWorkingStatus(run.status);
  const openHolds = holds.filter((hold) => hold.status === "open");
  const done = query.done
    ? (DONE[query.done] ?? (query.done.startsWith("killed-") ? `${query.done.slice(7)} run(s) on that address are stopped or told to stop.` : null))
    : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900" href="/admin/runs">
            <Icon name="arrow_back" size={15} /> All runs
          </Link>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-slate-900">{run.host}</h1>
          <p className="mt-1 font-mono text-[11px] text-slate-500">{run.id}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <StatusChip status={run.status} large />
          <a className={`${BTN_SECONDARY} px-3 py-2 text-xs`} href={`/admin/runs/${run.id}/export`}>
            <Icon name="download" size={15} />
            Export JSON
          </a>
        </div>
      </div>

      {done ? (
        <div className="flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-700" role="status">
          <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500" />
          {done}
        </div>
      ) : null}

      <Section title="Run" hint="All times are UTC. Metadata only: no finding titles and no report content.">
        <Facts
          rows={[
            [
              "Customer",
              <span key="customer">
                <Link className="text-blue-700 hover:underline" href={`/admin/customers/${customer.userId}`}>
                  {customer.email ?? "no email"}
                </Link>{" "}
                ({customer.userId})
              </span>,
            ],
            ["Target", run.url],
            ["Depth", `${run.tier} (${run.mode.toLowerCase()})`],
            ["Agents", run.premium ? `Premium · ${run.requestedModel ?? "OrcaCyber Ultra"}` : "Standard (Flash)"],
            ["Budget cap", run.retestOf ? `Free retest: nothing held or charged. The swarm's cap is that of the test it retests, ${formatEur(run.budgetCents)}.` : formatEur(run.budgetCents)],
            [open ? "Used so far" : "Charged", formatEur(run.chargedCents)],
            // The free retest ended on 9 December 2026 (src/lib/retests.ts). The row stays for the runs it links.
            ...(run.retestOf || run.retest
              ? [
                  [
                    "Retest",
                    run.retestOf ? (
                      <span key="retest-of" data-retest-of={run.retestOf.runId}>
                        Free retest of{" "}
                        <Link className="text-blue-700 hover:underline" href={`/admin/runs/${run.retestOf.runId}`}>
                          run {run.retestOf.runId}
                        </Link>{" "}
                        ({run.retestOf.status.toLowerCase()}, finished {utc(run.retestOf.finishedAt)})
                      </span>
                    ) : run.retest ? (
                      <span key="retest" data-retest-link={run.retest.runId}>
                        Its free retest is{" "}
                        <Link className="text-blue-700 hover:underline" href={`/admin/runs/${run.retest.runId}`}>
                          run {run.retest.runId}
                        </Link>{" "}
                        ({run.retest.status.toLowerCase()}, queued {utc(run.retest.queuedAt)})
                      </span>
                    ) : null,
                  ] as [string, React.ReactNode],
                ]
              : []),
            ["Internal cost", `${formatEur(run.internalCostCents)} of ${formatEur(run.internalCapCents)}`],
            ["Queued", utc(run.queuedAt)],
            ["Started", utc(run.startedAt)],
            ["Finished", utc(run.finishedAt)],
            ["Attempts", String(run.attempts)],
            ["Last heartbeat", utc(run.lastHeartbeatAt)],
            ["Lease until", utc(run.leaseExpiresAt)],
            ["Briefings", `${run.briefings.length} of ${run.briefingThresholds.length}`],
            ["Findings", run.findings.total === 0 ? "none" : Object.entries(run.findings.bySeverity).map(([severity, count]) => `${count} ${severity}`).join(", ")],
            ["Failure reason", run.error],
          ]}
        />
      </Section>

      <Section
        title="Cost & margin"
        hint="Provider cost from the token counts the worker reported, next to what the customer paid. The target band is 10x-12.5x; the metered cost is the older internal meter."
      >
        <Facts
          rows={[
            ["AI model", aiModel ? `${aiModel.label} (${aiModel.provider})` : run.aiModel || "not reported"],
            [
              "Tokens",
              aiTokenTotal > 0
                ? `in ${run.inputTokens.toLocaleString("en-GB")} · out ${run.outputTokens.toLocaleString("en-GB")} · cache ${run.cacheReadTokens.toLocaleString("en-GB")}`
                : "not reported",
            ],
            ["Provider cost (USD)", aiUsdCents === null ? "not reported" : formatUsdCents(aiUsdCents)],
            ["Provider cost (EUR)", aiEurCents === null ? "not reported" : `${formatEur(aiEurCents)} at ${aiRate.toFixed(2)} EUR/USD`],
            ["Metered cost (legacy)", formatEur(run.internalCostCents)],
            ["Charged", formatEur(run.chargedCents)],
            ["Factor", costFactor === null ? "n/a" : formatFactor(costFactor)],
            ["Gross margin", `${formatEur(costMarginCents)}${costMarginPct === null ? "" : ` (${costMarginPct.toFixed(1)}%)`}`],
            [
              "Price at 10x / 12.5x",
              aiEurCents === null
                ? "no API cost yet"
                : `${formatEur(recommendedPriceCents(aiEurCents, TARGET_FACTOR_MIN))} / ${formatEur(recommendedPriceCents(aiEurCents, TARGET_FACTOR_MAX))}`,
            ],
          ]}
        />
        <p className="mt-4 text-xs leading-5 text-slate-500">
          The cost tool with all runs, the calculator and the per-package check is on{" "}
          <Link className="text-blue-700 hover:underline" href="/admin/costs">
            Costs &amp; margin
          </Link>
          .
        </p>
      </Section>

      {needsExpertReview(run.tier) ? (
        <div id="review">
          <Section
            title="Expert review"
            hint="The report of a Deep test goes to the customer only after a member of staff with the Ops or Admin role has reviewed its findings and released it here."
          >
            {!review ? (
              <p className="text-sm text-slate-600" data-review="none">
                {open ? "When this run ends with a report, the report waits here for its review." : "Nothing to review: this run did not end with a report."}
              </p>
            ) : review.status === "waiting" ? (
              <div className="space-y-4" data-review="waiting">
                <p className="text-sm leading-6 text-slate-700">
                  Waiting since {utc(review.waitingSince)}. The customer has been told that an expert from our team reviews the findings, and the report is held: no
                  delivery code can be issued for it until it is released here.
                </p>
                {can("run.review") ? (
                  <>
                    <div className="overflow-x-auto rounded-[2px] border border-slate-200">
                      <table className="w-full min-w-[640px] text-left text-sm">
                        <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                          <tr>
                            <th className="px-4 py-2.5">Severity</th>
                            <th className="px-4 py-2.5">Status</th>
                            <th className="px-4 py-2.5">Finding</th>
                            <th className="px-4 py-2.5">Endpoint</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {reviewFindings.length === 0 ? (
                            <tr><td className="px-4 py-4 text-sm text-slate-500" colSpan={4}>The scanner reported no findings for this run.</td></tr>
                          ) : (
                            reviewFindings.map((finding, index) => (
                              <tr key={`${finding.title}-${index}`} data-review-finding>
                                <td className="px-4 py-2.5 text-xs capitalize text-slate-700">{finding.severity}</td>
                                <td className="px-4 py-2.5 text-xs capitalize text-slate-600">{finding.status}</td>
                                <td className="px-4 py-2.5 text-slate-800">
                                  <span className="flex items-center gap-2.5">
                                    <FindingIcon title={finding.title} endpoint={finding.endpoint} size="sm" />
                                    {finding.title}
                                  </span>
                                </td>
                                <td className="break-all px-4 py-2.5 font-mono text-[11px] text-slate-500">{finding.endpoint || "not recorded"}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                    <p className="text-xs leading-5 text-slate-500">
                      Every finding as the scanner reported it, with title, severity, status and endpoint. The evidence is in the sealed report, which only the customer
                      can open. Compare the findings with the request log of the run before you release.
                    </p>
                    <form action={releaseReviewAction} className="space-y-3" data-review-release>
                      <input type="hidden" name="runId" value={run.id} />
                      <label className={LABEL}>
                        What you checked
                        <textarea name="note" required minLength={10} maxLength={2000} rows={4} className={INPUT} />
                      </label>
                      <label className="flex items-start gap-2 text-xs leading-5 text-slate-600">
                        <input type="checkbox" name="confirm" required className="mt-0.5" />
                        <span>I reviewed every finding of this test, and its report may go to the customer.</span>
                      </label>
                      <button className={`${BTN_PRIMARY} px-3 py-2 text-xs`} type="submit">Release the report</button>
                      <p className="text-xs leading-5 text-slate-500">
                        The customer then gets the code to open the report and a mail with a link to plan a call about it. Your note stays with staff and in the
                        audit trail. Nobody releases the review of a test on their own account.
                      </p>
                    </form>
                  </>
                ) : (
                  <p className="text-sm text-slate-600">Reviewing and releasing need the Ops role or higher.</p>
                )}
              </div>
            ) : review.status === "withdrawn" ? (
              <p className="text-sm text-slate-600" data-review="withdrawn">
                The report was withdrawn while it waited for its review, so there is nothing to release. Waited since {utc(review.waitingSince)}.
              </p>
            ) : (
              <div data-review="released">
                <Facts
                  rows={[
                    ["Released", utc(review.releasedAt)],
                    ["By", review.releasedBy],
                    ["Waited since", utc(review.waitingSince)],
                    ["What was checked", reviewNote],
                  ]}
                />
              </div>
            )}
          </Section>
        </div>
      ) : null}

      <Section
        title="Authorization record"
        hint="What the customer agreed to when the run was queued. This is the record to send when a provider or a target asks who authorized the traffic."
      >
        {authorization ? (
          <>
            <Facts
              rows={[
                ["Accepted", utc(authorization.acceptedAt)],
                ["By", authorization.accountEmail],
                ["From IP", authorization.ip],
                ["User agent", authorization.userAgent],
                ["Scope", `${authorization.hostname} and www.${authorization.hostname.replace(/^www\./, "")}, ${authorization.url}`],
                ["Depth", `${authorization.tier} (${authorization.mode.toLowerCase()})${authorization.aggressive ? ", with consent for tests that change data" : ""}`],
                ["Statement version", authorization.statementVersion],
                ["Statement hash (SHA-256)", <span key="hash" className="font-mono text-xs">{authorization.statementHash}</span>],
              ]}
            />
            <p className={`${LABEL} mt-5`}>Statement as accepted</p>
            <p className="mt-1.5 whitespace-pre-line rounded-[2px] border border-slate-200 bg-slate-50 p-3 text-sm leading-6 text-slate-700">{authorization.statement}</p>
          </>
        ) : (
          <p className="text-sm leading-6 text-slate-600">
            There is no authorization record for this run. A run without one is never handed to a worker.
          </p>
        )}
      </Section>

      <Section title="Proof of ownership" hint="The proof the authorization rests on, as it was when the run was queued and as it was checked when the run started.">
        <Facts
          rows={[
            ["Method at queue time", authorization ? String((authorization.ownershipAtQueue as { method?: unknown } | null)?.method ?? "") : ""],
            ["Verified", authorization ? utc(String((authorization.ownershipAtQueue as { verifiedAt?: unknown } | null)?.verifiedAt ?? "") || null) : ""],
            ["Valid until", authorization ? utc(String((authorization.ownershipAtQueue as { validUntil?: unknown } | null)?.validUntil ?? "") || null) : ""],
            ["Checked again at start", authorization?.recheckedAt ? utc(authorization.recheckedAt) : "not yet"],
            ["Result of that check", authorization?.recheck ? <span key="recheck" className="font-mono text-xs">{JSON.stringify(authorization.recheck)}</span> : "not yet"],
            ["Domain now", `${ownership.domainNow.status}${ownership.domainNow.method ? ` by ${ownership.domainNow.method}` : ""}, valid until ${utc(ownership.domainNow.validUntil)}`],
            ["Proof record", ownership.proof ? `${ownership.proof.id} (${ownership.proof.method}, evidence hash ${ownership.proof.evidenceHash})` : "none linked"],
            ["Proof revoked", ownership.proof?.revokedAt ? `${utc(ownership.proof.revokedAt)} by ${ownership.proof.revokedBy ?? "unknown"}` : "no"],
          ]}
        />
      </Section>

      <Section title="Worker and source address" hint="Which worker ran it and which address its traffic left from, per attempt.">
        <Facts
          rows={[
            ["Worker", worker ? `${worker.name} (${worker.status.toLowerCase()}${worker.version ? `, ${worker.version}` : ""})` : "none"],
            ["Source IP", egress.ip ? <span key="ip" className="font-mono">{egress.ip}</span> : "none assigned"],
            ["Range", egress.range ? <span key="range" className="font-mono">{egress.range}</span> : ""],
            ["Assigned", utc(egress.assignedAt)],
            ["Scanner user agent", scanner.userAgent ? <span key="ua" className="font-mono text-xs">{scanner.userAgent}</span> : "not reported by the worker"],
          ]}
        />
        {egress.assignments.length > 0 ? (
          <div className="mt-5 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                <tr><th className="py-2 pr-4">Source IP</th><th className="py-2 pr-4">Range</th><th className="py-2 pr-4">Worker</th><th className="py-2 pr-4">From</th><th className="py-2">Until</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {egress.assignments.map((assignment, index) => (
                  <tr key={`${assignment.from}-${index}`}>
                    <td className="py-2 pr-4 font-mono text-xs">{assignment.ip}</td>
                    <td className="py-2 pr-4 font-mono text-xs">{assignment.range}</td>
                    <td className="py-2 pr-4 text-xs">{assignment.worker ?? "unknown"}</td>
                    <td className="py-2 pr-4 font-mono text-xs">{utc(assignment.from)}</td>
                    <td className="py-2 font-mono text-xs">{assignment.until ? utc(assignment.until) : "still assigned"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Section>

      <Section
        title="Stops and holds"
        hint="A stop ends the run. A hold keeps it out of the hands of a worker until it is released or rejected. Releasing and rejecting need a written reason and a tick, and are written to the audit trail with your name."
      >
        {stop ? (
          <Facts
            rows={[
              ["Stop ordered", utc(stop.requestedAt)],
              ["Kind", `${stop.kind}${stop.chargeWaived ? ", no charge" : ""}`],
              ["By", stop.orderedBy],
              ["Reason", stop.reason],
              ["Run ended", stop.endedAt ? utc(stop.endedAt) : `not yet, at the latest ${utc(stop.deadlineAt)}`],
            ]}
          />
        ) : (
          <p className="text-sm text-slate-600">No stop order was given for this run.</p>
        )}

        <div className="mt-5 border-t border-slate-100 pt-5">
          <p className={LABEL}>Holds on this run, its customer or its host</p>
          {holds.length === 0 ? (
            <p className="mt-2 text-sm text-slate-600">None.</p>
          ) : (
            <div className="mt-2 divide-y divide-slate-100">
              {holds.map((hold) => (
                <div key={hold.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="text-sm text-slate-800">
                      <span className="mr-2 inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2 py-0.5 text-xs font-semibold uppercase tracking-[0.06em] text-slate-700">
                        <span className={`h-1.5 w-1.5 rounded-full ${hold.status === "open" ? "bg-amber-400" : hold.status === "rejected" ? "bg-red-500" : "bg-emerald-500"}`} />
                        {hold.status}
                      </span>
                      Hold on the {hold.scope}: {hold.reason}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Placed {utc(hold.placedAt)} by {hold.placedBy ?? "unknown"}
                      {hold.ticketId ? ` · ticket ${hold.ticketId}` : ""}
                      {hold.clearedAt ? ` · closed ${utc(hold.clearedAt)} by ${hold.clearedBy ?? "unknown"}` : ""}
                    </p>
                    {hold.note ? <p className="mt-1 whitespace-pre-line text-xs text-slate-500">{hold.note}</p> : null}
                  </div>
                  {hold.status === "open" && can("hold.resolve") ? (
                    <div className="flex w-full flex-wrap items-start gap-3">
                      <details className="open:w-full">
                        <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-2 text-xs [&::-webkit-details-marker]:hidden`}>Release hold</summary>
                        <form action={resolveHoldAction} className="mt-3 max-w-sm rounded-[2px] border border-slate-200 p-4">
                          <input type="hidden" name="runId" value={run.id} />
                          <input type="hidden" name="flagId" value={hold.id} />
                          <input type="hidden" name="decision" value="release" />
                          <ConfirmFields
                            reasonLabel="Why can the runs go on?"
                            reasonHint="The owner confirmed the test by phone, authorization checked"
                            confirmLabel="Lift the hold. Runs under it are no longer kept waiting."
                          />
                          <button className={`${BTN_PRIMARY} mt-4 px-3 py-2 text-xs`} type="submit">Release</button>
                        </form>
                      </details>
                      <details className="open:w-full">
                        <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-2 text-xs [&::-webkit-details-marker]:hidden`}>Reject and cancel</summary>
                        <form action={resolveHoldAction} className="mt-3 max-w-sm rounded-[2px] border border-slate-200 p-4">
                          <input type="hidden" name="runId" value={run.id} />
                          <input type="hidden" name="flagId" value={hold.id} />
                          <input type="hidden" name="decision" value="reject" />
                          <ConfirmFields
                            reasonLabel="Why are the runs stopped?"
                            reasonHint="No authorization for this target, the owner did not order the test"
                            confirmLabel="Stop every open run under this hold for good. The customer is not charged. This cannot be undone."
                          />
                          <button className={`${BTN_PRIMARY} mt-4 px-3 py-2 text-xs`} type="submit">Reject</button>
                        </form>
                      </details>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      </Section>

      {open && !can("run.kill") ? (
        <Section title="Controls" hint="Stopping, cancelling and holding a run need the Ops role or higher.">
          <p className="text-sm leading-6 text-slate-600" data-role-note>
            You are signed in with the {STAFF_ROLE_LABELS[admin.role]} role, which reads this run file. Ask a colleague with the Ops role to stop, cancel or hold the run.
          </p>
        </Section>
      ) : open ? (
        <Section title="Controls" hint="Every control needs a reason and is written to the audit trail with your name. So do releasing and rejecting a hold, above.">
          <div className="grid gap-6 lg:grid-cols-2">
            <form action={stopRunAction} className="space-y-3">
              <input type="hidden" name="runId" value={run.id} />
              <p className="text-sm font-semibold text-slate-900">Cancel for the customer</p>
              <p className="text-xs leading-5 text-slate-500">
                {working ? "The worker is told to stop. The work done is charged, the rest of the hold is released." : "The run has not started: it ends now and nothing is charged."}
              </p>
              <label className={LABEL}>Reason<input name="reason" required maxLength={500} className={INPUT} /></label>
              <button className={`${BTN_SECONDARY} px-3 py-2 text-xs`} type="submit">Cancel run</button>
            </form>

            <form action={killRunAction} className="space-y-3">
              <input type="hidden" name="runId" value={run.id} />
              <p className="text-sm font-semibold text-slate-900">Stop for abuse</p>
              <p className="text-xs leading-5 text-slate-500">
                The kill switch for this run. The worker reads the order on its next heartbeat, and after ten minutes the portal ends the run itself. The run is never started again.
              </p>
              <label className={LABEL}>Reason<input name="reason" required maxLength={500} className={INPUT} /></label>
              <label className={LABEL}>Ticket reference (optional)<input name="ticketId" maxLength={100} className={INPUT} /></label>
              <label className="flex items-start gap-2 text-xs leading-5 text-slate-600">
                <input type="checkbox" name="waiveCharge" className="mt-0.5" />
                <span>Do not charge the customer: there was no valid authorization for this traffic.</span>
              </label>
              <button className={`${BTN_PRIMARY} px-3 py-2 text-xs`} type="submit">Stop this run</button>
            </form>

            {egress.ip ? (
              <form action={killByIpAction} className="space-y-3">
                <input type="hidden" name="runId" value={run.id} />
                <input type="hidden" name="egressIp" value={egress.ip} />
                <p className="text-sm font-semibold text-slate-900">Stop everything from {egress.ip}</p>
                <p className="text-xs leading-5 text-slate-500">
                  The kill switch for a source address: every run that leaves from it is stopped. To keep new runs away from the address, quarantine it on the egress page as well.
                </p>
                <label className={LABEL}>Reason<input name="reason" required maxLength={500} className={INPUT} /></label>
                <label className={LABEL}>Ticket reference (optional)<input name="ticketId" maxLength={100} className={INPUT} /></label>
                <label className="flex items-start gap-2 text-xs leading-5 text-slate-600">
                  <input type="checkbox" name="waiveCharge" className="mt-0.5" />
                  <span>Do not charge the customers.</span>
                </label>
                <button className={`${BTN_PRIMARY} px-3 py-2 text-xs`} type="submit">Stop all runs on this address</button>
              </form>
            ) : null}

            <form action={placeHoldAction} className="space-y-3">
              <input type="hidden" name="runId" value={run.id} />
              <p className="text-sm font-semibold text-slate-900">Place a hold</p>
              <p className="text-xs leading-5 text-slate-500">
                A held run is not given to a worker. If a worker has it now, the run is paused and goes back to the queue, where it waits for your decision.
                {openHolds.length > 0 ? ` ${openHolds.length} hold${openHolds.length === 1 ? " is" : "s are"} open already.` : ""}
              </p>
              <label className={LABEL}>
                Covers
                <select name="scope" defaultValue="run" className={`${INPUT} bg-white`}>
                  <option value="run">This run</option>
                  <option value="customer">Every run of this customer</option>
                  <option value="host">Every run against {run.host}</option>
                </select>
              </label>
              <label className={LABEL}>Reason<input name="reason" required maxLength={190} className={INPUT} /></label>
              <label className={LABEL}>Ticket reference (optional)<input name="ticketId" maxLength={100} className={INPUT} /></label>
              <button className={`${BTN_SECONDARY} px-3 py-2 text-xs`} type="submit">Place hold</button>
            </form>
          </div>
        </Section>
      ) : null}

      <Section title="Sealed report" hint="Ciphertext only. Nobody at our end can open it.">
        {report ? (
          <Facts
            rows={[
              ["Bundle", <span key="bundle" className="font-mono text-xs">{report.bundleId}</span>],
              ["Sealed to key", <span key="key" className="font-mono text-xs">{report.keyId}</span>],
              ["SHA-256 of the ciphertext", <span key="sha" className="font-mono text-xs">{report.sha256}</span>],
              ["Size", `${report.bytes.toLocaleString("en-US")} bytes`],
              ["Uploaded", utc(report.uploadedAt)],
              ["Delivery codes issued", String(report.deliveryCodesIssued)],
            ]}
          />
        ) : (
          <p className="text-sm text-slate-600">No bundle was uploaded for this run.</p>
        )}
      </Section>

      <Section title="Timeline" hint="What happened to this run, from its own log and from the audit trail.">
        {timeline.length === 0 ? (
          <p className="text-sm text-slate-600">Nothing recorded yet.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {timeline.map((entry, index) => (
              <div key={`${entry.at}-${index}`} className="grid gap-1 py-2.5 sm:grid-cols-[200px_1fr]">
                <p className="font-mono text-xs text-slate-500">{utc(entry.at)}</p>
                <div className="min-w-0">
                  <p className="text-sm text-slate-800">
                    <span className="font-mono text-xs">{entry.what}</span>
                    {entry.actor ? <span className="text-slate-500"> · {entry.actor}</span> : null}
                    {entry.ip ? <span className="text-slate-500"> · {entry.ip}</span> : null}
                  </p>
                  {Object.keys(entry.detail).length > 0 ? <p className="mt-0.5 break-words font-mono text-[11px] text-slate-500">{JSON.stringify(entry.detail)}</p> : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
