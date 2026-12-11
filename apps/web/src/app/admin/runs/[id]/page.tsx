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
import { ConfirmFields, FlashFromParams, HelpLine, Notice } from "@/components/admin/ui";
import { codeLabel, codeMessages, rich } from "@/components/admin/i18n";
import { getT } from "@/i18n/server";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { killByIpAction, killRunAction, placeHoldAction, releaseReviewAction, resolveHoldAction, stopRunAction } from "../actions";
import { loadRunDossier } from "../dossier";

export const dynamic = "force-dynamic";

// The ?done= codes the actions send back. A refusal shows as an error notice, the rest as a plain one.
// "killed-<n>" (the kill switch for an address) has its own message with the number of runs.
const OK_CODES = ["cancelled", "stop-requested", "already-requested", "killed", "held", "released", "rejected", "review-released"] as const;
const ERROR_CODES = [
  "reason",
  "not-active",
  "missing",
  "confirm",
  "hold-reason",
  "hold-decided",
  "hold-missing",
  "review-confirm",
  "review-note",
  "review-already",
  "review-missing",
  "review-own-account",
  "review-no-report",
] as const;

/** "2026-12-02 14:05:09 UTC": the run file shows its times to the second. */
function utc(value: string | null, fallback: string): string {
  return value ? `${value.slice(0, 19).replace("T", " ")} UTC` : fallback;
}

function Section({ title, hint, children }: { title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-[2px] border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-5 py-4">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        {hint ? <HelpLine className="mt-1">{hint}</HelpLine> : null}
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}

function Facts({ rows, empty }: { rows: Array<[string, React.ReactNode]>; empty: string }) {
  return (
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{label}</dt>
          <dd className="mt-1 break-words text-sm text-slate-800">{value === null || value === undefined || value === "" ? empty : value}</dd>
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
  const t = await getT("admin.run");
  const tc = await getT("admin.common");
  const te = await getT("admin.enums");
  const { id } = await params;
  const query = await searchParams;
  const dossier = await loadRunDossier(id);
  if (!dossier) notFound();
  // Looking at a run file leaves a trace (run.view), as the customer page does.
  await recordStaffView(admin, { kind: "run", id: dossier.run.id, userId: dossier.customer.userId });

  const { run, customer, authorization, ownership, worker, scanner, egress, stop, holds, report, timeline } = dossier;
  const statementEnglish = authorization?.statementEnglish ?? null;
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
  const killedOnAddress = /^killed-\d+$/.test(query.done ?? "") ? Number((query.done ?? "").slice(7)) : null;

  const notRecorded = tc("notRecorded");
  const when = (value: string | null) => utc(value, notRecorded);
  const band = { min: String(TARGET_FACTOR_MIN), max: String(TARGET_FACTOR_MAX) };
  const stopKind = stop ? codeLabel(te, "runStopKind", stop.kind) : "";
  const linkClass = "text-blue-700 hover:underline";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900" href="/admin/runs">
            <Icon name="arrow_back" size={15} /> {t("back")}
          </Link>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-slate-900">{run.host}</h1>
          <p className="mt-1 font-mono text-[11px] text-slate-500">{run.id}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <StatusChip status={run.status} large />
          <a className={`${BTN_SECONDARY} px-3 py-2 text-xs`} href={`/admin/runs/${run.id}/export`}>
            <Icon name="download" size={15} />
            {t("export")}
          </a>
        </div>
      </div>

      {killedOnAddress !== null ? (
        <Notice kind="ok">{t("killedAddress", { count: killedOnAddress })}</Notice>
      ) : (
        <FlashFromParams
          params={{ ok: query.done, error: query.done }}
          ok={codeMessages(t, "done", OK_CODES)}
          error={codeMessages(t, "done", ERROR_CODES)}
        />
      )}

      {/* The actions on an open run come first; the record they rest on follows. */}
      {open && !can("run.kill") ? (
        <Section title={t("controls.heading")} hint={t("controls.roleHint")}>
          <div className="space-y-1 text-sm leading-6 text-slate-600" data-role-note>
            <p>{t("controls.roleNote", { role: STAFF_ROLE_LABELS[admin.role] })}</p>
            <p>{t("controls.roleAsk")}</p>
          </div>
        </Section>
      ) : open ? (
        <Section title={t("controls.heading")} hint={t("controls.hint")}>
          <div className="grid gap-6 lg:grid-cols-2">
            <form action={stopRunAction} className="space-y-3">
              <input type="hidden" name="runId" value={run.id} />
              <p className="text-sm font-semibold text-slate-900">{t("controls.cancel.title")}</p>
              <HelpLine>{working ? t("controls.cancel.working") : t("controls.cancel.waiting")}</HelpLine>
              <label className={LABEL}>{tc("reason")}<input name="reason" required maxLength={500} className={INPUT} /></label>
              <button className={`${BTN_SECONDARY} px-3 py-2 text-xs`} type="submit">{t("controls.cancel.button")}</button>
            </form>

            <form action={killRunAction} className="space-y-3">
              <input type="hidden" name="runId" value={run.id} />
              <p className="text-sm font-semibold text-slate-900">{t("controls.kill.title")}</p>
              <HelpLine icon="front_hand">
                {t("controls.kill.text")} {t("controls.kill.never")}
              </HelpLine>
              <label className={LABEL}>{tc("reason")}<input name="reason" required maxLength={500} className={INPUT} /></label>
              <label className={LABEL}>{t("controls.ticket")}<input name="ticketId" maxLength={100} className={INPUT} /></label>
              <label className="flex items-start gap-2 text-xs leading-5 text-slate-600">
                <input type="checkbox" name="waiveCharge" />
                <span>{t("controls.kill.waive")}</span>
              </label>
              <button className={`${BTN_PRIMARY} px-3 py-2 text-xs`} type="submit">{t("controls.kill.button")}</button>
            </form>

            {egress.ip ? (
              <form action={killByIpAction} className="space-y-3">
                <input type="hidden" name="runId" value={run.id} />
                <input type="hidden" name="egressIp" value={egress.ip} />
                <p className="text-sm font-semibold text-slate-900">{t("controls.killIp.title", { ip: egress.ip })}</p>
                <HelpLine icon="front_hand">{t("controls.killIp.text")}</HelpLine>
                <HelpLine icon="dns">
                  {rich(t, "controls.killIp.quarantine", {
                    link: (
                      <Link className={linkClass} href="/admin/egress">
                        {t("controls.killIp.egressLink")}
                      </Link>
                    ),
                  })}
                </HelpLine>
                <label className={LABEL}>{tc("reason")}<input name="reason" required maxLength={500} className={INPUT} /></label>
                <label className={LABEL}>{t("controls.ticket")}<input name="ticketId" maxLength={100} className={INPUT} /></label>
                <label className="flex items-start gap-2 text-xs leading-5 text-slate-600">
                  <input type="checkbox" name="waiveCharge" />
                  <span>{t("controls.killIp.waive")}</span>
                </label>
                <button className={`${BTN_PRIMARY} px-3 py-2 text-xs`} type="submit">{t("controls.killIp.button")}</button>
              </form>
            ) : null}

            <form action={placeHoldAction} className="space-y-3">
              <input type="hidden" name="runId" value={run.id} />
              <p className="text-sm font-semibold text-slate-900">{t("controls.hold.title")}</p>
              <HelpLine icon="pause_circle">
                {t("controls.hold.text")}
                {openHolds.length > 0 ? ` ${t("controls.hold.open", { count: openHolds.length })}` : ""}
              </HelpLine>
              <label className={LABEL}>
                {t("controls.hold.covers")}
                <select name="scope" defaultValue="run" className={`${INPUT} bg-white`}>
                  <option value="run">{t("controls.hold.run")}</option>
                  <option value="customer">{t("controls.hold.customer")}</option>
                  <option value="host">{t("controls.hold.host", { host: run.host })}</option>
                </select>
              </label>
              <label className={LABEL}>{tc("reason")}<input name="reason" required maxLength={190} className={INPUT} /></label>
              <label className={LABEL}>{t("controls.ticket")}<input name="ticketId" maxLength={100} className={INPUT} /></label>
              <button className={`${BTN_SECONDARY} px-3 py-2 text-xs`} type="submit">{t("controls.hold.button")}</button>
            </form>
          </div>
        </Section>
      ) : null}

      {needsExpertReview(run.tier) ? (
        <div id="review">
          <Section title={t("review.heading")} hint={t("review.hint")}>
            {!review ? (
              <p className="text-sm text-slate-600" data-review="none">
                {open ? t("review.none") : t("review.noReport")}
              </p>
            ) : review.status === "waiting" ? (
              <div className="space-y-4" data-review="waiting">
                <div className="space-y-1">
                  <p className="flex items-start gap-2 text-sm leading-6 text-slate-700">
                    <Icon name="hourglass_top" size={18} className="mt-0.5 shrink-0 text-amber-600" />
                    <span>{t("review.waiting", { since: when(review.waitingSince) })}</span>
                  </p>
                  <HelpLine>{t("review.told")}</HelpLine>
                </div>
                {can("run.review") ? (
                  <>
                    <HelpLine icon="fact_check">{t("review.compare")}</HelpLine>
                    <div className="overflow-x-auto rounded-[2px] border border-slate-200">
                      <table className="w-full min-w-[640px] text-left text-sm">
                        <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                          <tr>
                            <th className="px-4 py-2.5">{t("review.severity")}</th>
                            <th className="px-4 py-2.5">{t("review.status")}</th>
                            <th className="px-4 py-2.5">{t("review.finding")}</th>
                            <th className="px-4 py-2.5">{t("review.endpoint")}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {reviewFindings.length === 0 ? (
                            <tr><td className="px-4 py-4 text-sm text-slate-500" colSpan={4}>{t("review.noFindings")}</td></tr>
                          ) : (
                            reviewFindings.map((finding, index) => (
                              <tr key={`${finding.title}-${index}`} data-review-finding>
                                <td className="px-4 py-2.5 text-xs capitalize text-slate-700">{codeLabel(te, "runSeverity", finding.severity)}</td>
                                <td className="px-4 py-2.5 text-xs capitalize text-slate-600">{finding.status}</td>
                                <td className="px-4 py-2.5 text-slate-800">
                                  <span className="flex items-center gap-2.5">
                                    <FindingIcon title={finding.title} endpoint={finding.endpoint} size="sm" />
                                    {finding.title}
                                  </span>
                                </td>
                                <td className="break-all px-4 py-2.5 font-mono text-[11px] text-slate-500">{finding.endpoint || notRecorded}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                    <HelpLine icon="lock">{t("review.evidence")}</HelpLine>
                    <form action={releaseReviewAction} className="space-y-3" data-review-release>
                      <input type="hidden" name="runId" value={run.id} />
                      <label className={LABEL}>
                        {t("review.checked")}
                        <textarea name="note" required minLength={10} maxLength={2000} rows={4} className={INPUT} />
                      </label>
                      <label className="flex items-start gap-2 text-xs leading-5 text-slate-600">
                        <input type="checkbox" name="confirm" required />
                        <span>{t("review.confirm")}</span>
                      </label>
                      <button className={`${BTN_PRIMARY} px-3 py-2 text-xs`} type="submit">{t("review.release")}</button>
                      <div className="space-y-1">
                        <HelpLine icon="mail">{t("review.after")}</HelpLine>
                        <HelpLine>{t("review.note")}</HelpLine>
                      </div>
                    </form>
                  </>
                ) : (
                  <HelpLine icon="lock">{t("review.needsRole")}</HelpLine>
                )}
              </div>
            ) : review.status === "withdrawn" ? (
              <p className="text-sm text-slate-600" data-review="withdrawn">
                {t("review.withdrawn", { since: when(review.waitingSince) })}
              </p>
            ) : (
              <div data-review="released">
                <Facts
                  empty={notRecorded}
                  rows={[
                    [t("review.released"), when(review.releasedAt)],
                    [t("by"), review.releasedBy],
                    [t("review.waitedSince"), when(review.waitingSince)],
                    [t("review.whatChecked"), reviewNote],
                  ]}
                />
              </div>
            )}
          </Section>
        </div>
      ) : null}

      <Section title={t("facts.heading")} hint={t("facts.hint")}>
        <Facts
          empty={notRecorded}
          rows={[
            [
              t("facts.customer"),
              <span key="customer">
                <Link className={linkClass} href={`/admin/customers/${customer.userId}`}>
                  {customer.email ?? t("facts.noEmail")}
                </Link>{" "}
                ({customer.userId})
              </span>,
            ],
            [t("facts.target"), run.url],
            [t("facts.depth"), `${run.tier} (${run.mode.toLowerCase()})`],
            [t("facts.agents"), run.premium ? t("facts.agentsElite", { model: run.requestedModel ?? "OrcaCyber Ultra" }) : t("facts.agentsStandard")],
            [t("facts.budgetCap"), run.retestOf ? t("facts.budgetRetest", { cap: formatEur(run.budgetCents) }) : formatEur(run.budgetCents)],
            [open ? t("facts.usedSoFar") : t("facts.charged"), formatEur(run.chargedCents)],
            // The free retest ended on 9 December 2026 (src/lib/retests.ts). The row stays for the runs it links.
            ...(run.retestOf || run.retest
              ? [
                  [
                    t("facts.retest"),
                    run.retestOf ? (
                      <span key="retest-of" data-retest-of={run.retestOf.runId}>
                        {rich(t, "facts.retestOf", {
                          link: (
                            <Link className={linkClass} href={`/admin/runs/${run.retestOf.runId}`}>
                              {t("facts.runLink", { id: run.retestOf.runId })}
                            </Link>
                          ),
                          status: codeLabel(te, "runStatus", run.retestOf.status).toLowerCase(),
                          finished: when(run.retestOf.finishedAt),
                        })}
                      </span>
                    ) : run.retest ? (
                      <span key="retest" data-retest-link={run.retest.runId}>
                        {rich(t, "facts.retestLink", {
                          link: (
                            <Link className={linkClass} href={`/admin/runs/${run.retest.runId}`}>
                              {t("facts.runLink", { id: run.retest.runId })}
                            </Link>
                          ),
                          status: codeLabel(te, "runStatus", run.retest.status).toLowerCase(),
                          queued: when(run.retest.queuedAt),
                        })}
                      </span>
                    ) : null,
                  ] as [string, React.ReactNode],
                ]
              : []),
            [t("facts.internalCost"), t("facts.internalCostValue", { used: formatEur(run.internalCostCents), cap: formatEur(run.internalCapCents) })],
            [t("facts.queued"), when(run.queuedAt)],
            [t("facts.started"), when(run.startedAt)],
            [t("facts.finished"), when(run.finishedAt)],
            [t("facts.attempts"), String(run.attempts)],
            [t("facts.lastHeartbeat"), when(run.lastHeartbeatAt)],
            [t("facts.leaseUntil"), when(run.leaseExpiresAt)],
            [t("facts.briefings"), t("facts.briefingsValue", { sent: String(run.briefings.length), total: String(run.briefingThresholds.length) })],
            [
              t("facts.findings"),
              run.findings.total === 0
                ? tc("none")
                : Object.entries(run.findings.bySeverity)
                    .map(([severity, count]) => t("facts.findingCount", { count: String(count), severity: codeLabel(te, "runSeverity", severity) }))
                    .join(", "),
            ],
            [t("facts.failure"), run.error],
          ]}
        />
      </Section>

      <Section
        title={t("cost.heading")}
        hint={
          <>
            {t("cost.hint")} {t("cost.band", band)}
          </>
        }
      >
        <Facts
          empty={notRecorded}
          rows={[
            [t("cost.model"), aiModel ? `${aiModel.label} (${aiModel.provider})` : run.aiModel || t("cost.notReported")],
            [
              t("cost.tokens"),
              aiTokenTotal > 0
                ? t("cost.tokensValue", {
                    input: run.inputTokens.toLocaleString("en-GB"),
                    output: run.outputTokens.toLocaleString("en-GB"),
                    cache: run.cacheReadTokens.toLocaleString("en-GB"),
                  })
                : t("cost.notReported"),
            ],
            [t("cost.usd"), aiUsdCents === null ? t("cost.notReported") : formatUsdCents(aiUsdCents)],
            [t("cost.eur"), aiEurCents === null ? t("cost.notReported") : t("cost.eurValue", { amount: formatEur(aiEurCents), rate: aiRate.toFixed(2) })],
            [t("cost.metered"), formatEur(run.internalCostCents)],
            [t("cost.charged"), formatEur(run.chargedCents)],
            [t("cost.factor"), costFactor === null ? tc("notAvailable") : formatFactor(costFactor)],
            [t("cost.margin"), `${formatEur(costMarginCents)}${costMarginPct === null ? "" : ` (${costMarginPct.toFixed(1)}%)`}`],
            [
              t("cost.priceAt", band),
              aiEurCents === null
                ? t("cost.noApiCost")
                : `${formatEur(recommendedPriceCents(aiEurCents, TARGET_FACTOR_MIN))} / ${formatEur(recommendedPriceCents(aiEurCents, TARGET_FACTOR_MAX))}`,
            ],
          ]}
        />
        <HelpLine icon="calculate" className="mt-4">
          {rich(t, "cost.tool", {
            link: (
              <Link className={linkClass} href="/admin/costs">
                {t("cost.toolLink")}
              </Link>
            ),
          })}
        </HelpLine>
      </Section>

      <Section title={t("authorization.heading")} hint={t("authorization.hint")}>
        {authorization ? (
          <>
            <Facts
              empty={notRecorded}
              rows={[
                [t("authorization.accepted"), when(authorization.acceptedAt)],
                [t("by"), authorization.accountEmail],
                [t("authorization.fromIp"), authorization.ip],
                [t("authorization.userAgent"), authorization.userAgent],
                [
                  t("authorization.scope"),
                  t("authorization.scopeValue", { hostname: authorization.hostname, bare: authorization.hostname.replace(/^www\./, ""), url: authorization.url }),
                ],
                [
                  t("authorization.depth"),
                  authorization.aggressive
                    ? t("authorization.depthAggressive", { depth: `${authorization.tier} (${authorization.mode.toLowerCase()})` })
                    : `${authorization.tier} (${authorization.mode.toLowerCase()})`,
                ],
                [t("authorization.statementVersion"), authorization.statementVersion],
                [t("authorization.statementHash"), <span key="hash" className="font-mono text-xs">{authorization.statementHash}</span>],
              ]}
            />
            <p className={`${LABEL} mt-5`}>{t("authorization.statement")}</p>
            {/* The words the customer accepted, as stored: never translated. */}
            <p className="mt-1.5 whitespace-pre-line rounded-[2px] border border-slate-200 bg-slate-50 p-3 text-sm leading-6 text-slate-700">{authorization.statement}</p>
            {statementEnglish ? (
              <>
                <p className={`${LABEL} mt-4`}>{t("authorization.statementEnglish")}</p>
                <p className="mt-1.5 whitespace-pre-line rounded-[2px] border border-slate-200 bg-slate-50 p-3 text-sm leading-6 text-slate-700" data-statement-english>
                  {statementEnglish}
                </p>
              </>
            ) : null}
          </>
        ) : (
          <p className="text-sm leading-6 text-slate-600">{t("authorization.none")}</p>
        )}
      </Section>

      <Section title={t("proof.heading")} hint={t("proof.hint")}>
        {/* Methods and states are shown as the stored codes ("manual", "VERIFIED"), as in the export. */}
        <Facts
          empty={notRecorded}
          rows={[
            [t("proof.method"), authorization ? String((authorization.ownershipAtQueue as { method?: unknown } | null)?.method ?? "") : ""],
            [t("proof.verified"), authorization ? when(String((authorization.ownershipAtQueue as { verifiedAt?: unknown } | null)?.verifiedAt ?? "") || null) : ""],
            [t("proof.validUntil"), authorization ? when(String((authorization.ownershipAtQueue as { validUntil?: unknown } | null)?.validUntil ?? "") || null) : ""],
            [t("proof.recheckedAt"), authorization?.recheckedAt ? when(authorization.recheckedAt) : t("proof.notYet")],
            [t("proof.recheck"), authorization?.recheck ? <span key="recheck" className="font-mono text-xs">{JSON.stringify(authorization.recheck)}</span> : t("proof.notYet")],
            [
              t("proof.domainNow"),
              ownership.domainNow.method
                ? t("proof.domainNowBy", { status: ownership.domainNow.status, method: ownership.domainNow.method, until: when(ownership.domainNow.validUntil) })
                : t("proof.domainNowValue", { status: ownership.domainNow.status, until: when(ownership.domainNow.validUntil) }),
            ],
            [
              t("proof.record"),
              ownership.proof
                ? t("proof.recordValue", { id: ownership.proof.id, method: ownership.proof.method, hash: ownership.proof.evidenceHash })
                : t("proof.noRecord"),
            ],
            [
              t("proof.revoked"),
              ownership.proof?.revokedAt
                ? t("proof.revokedValue", { when: when(ownership.proof.revokedAt), who: ownership.proof.revokedBy ?? tc("unknown") })
                : t("proof.notRevoked"),
            ],
          ]}
        />
      </Section>

      <Section title={t("worker.heading")} hint={t("worker.hint")}>
        <Facts
          empty={notRecorded}
          rows={[
            [
              t("worker.worker"),
              worker ? `${worker.name} (${codeLabel(te, "workerStatus", worker.status).toLowerCase()}${worker.version ? `, ${worker.version}` : ""})` : tc("none"),
            ],
            [t("worker.sourceIp"), egress.ip ? <span key="ip" className="font-mono">{egress.ip}</span> : t("worker.noneAssigned")],
            [t("worker.range"), egress.range ? <span key="range" className="font-mono">{egress.range}</span> : ""],
            [t("worker.assigned"), when(egress.assignedAt)],
            [t("worker.userAgent"), scanner.userAgent ? <span key="ua" className="font-mono text-xs">{scanner.userAgent}</span> : t("worker.userAgentMissing")],
          ]}
        />
        {egress.assignments.length > 0 ? (
          <div className="mt-5 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                <tr>
                  <th className="py-2 pr-4">{t("worker.sourceIp")}</th>
                  <th className="py-2 pr-4">{t("worker.range")}</th>
                  <th className="py-2 pr-4">{t("worker.worker")}</th>
                  <th className="py-2 pr-4">{t("worker.from")}</th>
                  <th className="py-2">{t("worker.until")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {egress.assignments.map((assignment, index) => (
                  <tr key={`${assignment.from}-${index}`}>
                    <td className="py-2 pr-4 font-mono text-xs">{assignment.ip}</td>
                    <td className="py-2 pr-4 font-mono text-xs">{assignment.range}</td>
                    <td className="py-2 pr-4 text-xs">{assignment.worker ?? tc("unknown")}</td>
                    <td className="py-2 pr-4 font-mono text-xs">{when(assignment.from)}</td>
                    <td className="py-2 font-mono text-xs">{assignment.until ? when(assignment.until) : t("worker.stillAssigned")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Section>

      <Section
        title={t("stops.heading")}
        hint={
          <>
            {t("stops.hint")} {t("stops.hintDecide")}
          </>
        }
      >
        {stop ? (
          <Facts
            empty={notRecorded}
            rows={[
              [t("stops.ordered"), when(stop.requestedAt)],
              [t("stops.kind"), stop.chargeWaived ? t("stops.kindWaived", { kind: stopKind }) : stopKind],
              [t("by"), stop.orderedBy],
              [tc("reason"), stop.reason],
              [t("stops.ended"), stop.endedAt ? when(stop.endedAt) : t("stops.notEnded", { deadline: when(stop.deadlineAt) })],
            ]}
          />
        ) : (
          <p className="text-sm text-slate-600">{t("stops.noStop")}</p>
        )}

        <div className="mt-5 border-t border-slate-100 pt-5">
          <p className={LABEL}>{t("stops.holds")}</p>
          {holds.length === 0 ? (
            <p className="mt-2 text-sm text-slate-600">{t("stops.noHolds")}</p>
          ) : (
            <div className="mt-2 divide-y divide-slate-100">
              {holds.map((hold) => (
                <div key={hold.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="text-sm text-slate-800">
                      <span className="mr-2 inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2 py-0.5 text-xs font-semibold uppercase tracking-[0.06em] text-slate-700">
                        <span className={`h-1.5 w-1.5 rounded-full ${hold.status === "open" ? "bg-amber-400" : hold.status === "rejected" ? "bg-red-500" : "bg-emerald-500"}`} />
                        {codeLabel(te, "runHoldStatus", hold.status)}
                      </span>
                      {t("stops.holdOn", { scope: hold.scope, reason: hold.reason })}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {[
                        t("stops.placed", { when: when(hold.placedAt), who: hold.placedBy ?? tc("unknown") }),
                        hold.ticketId ? t("stops.ticket", { ticket: hold.ticketId }) : null,
                        hold.clearedAt ? t("stops.closed", { when: when(hold.clearedAt), who: hold.clearedBy ?? tc("unknown") }) : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    {hold.note ? <p className="mt-1 whitespace-pre-line text-xs text-slate-500">{hold.note}</p> : null}
                  </div>
                  {hold.status === "open" && can("hold.resolve") ? (
                    <div className="flex w-full flex-wrap items-start gap-3">
                      <details className="open:w-full">
                        <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-2 text-xs [&::-webkit-details-marker]:hidden`}>{t("stops.release")}</summary>
                        <form action={resolveHoldAction} className="mt-3 max-w-sm rounded-[2px] border border-slate-200 p-4">
                          <input type="hidden" name="runId" value={run.id} />
                          <input type="hidden" name="flagId" value={hold.id} />
                          <input type="hidden" name="decision" value="release" />
                          <ConfirmFields
                            reasonLabel={t("stops.releaseReason")}
                            reasonHint={t("stops.releaseHint")}
                            confirmLabel={t("stops.releaseConfirm")}
                          />
                          <button className={`${BTN_PRIMARY} mt-4 px-3 py-2 text-xs`} type="submit">{t("stops.releaseButton")}</button>
                        </form>
                      </details>
                      <details className="open:w-full">
                        <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-2 text-xs [&::-webkit-details-marker]:hidden`}>{t("stops.reject")}</summary>
                        <form action={resolveHoldAction} className="mt-3 max-w-sm rounded-[2px] border border-slate-200 p-4">
                          <input type="hidden" name="runId" value={run.id} />
                          <input type="hidden" name="flagId" value={hold.id} />
                          <input type="hidden" name="decision" value="reject" />
                          <ConfirmFields
                            reasonLabel={t("stops.rejectReason")}
                            reasonHint={t("stops.rejectHint")}
                            confirmLabel={t("stops.rejectConfirm")}
                          />
                          <button className={`${BTN_PRIMARY} mt-4 px-3 py-2 text-xs`} type="submit">{t("stops.rejectButton")}</button>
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

      <Section title={t("report.heading")} hint={t("report.hint")}>
        {report ? (
          <Facts
            empty={notRecorded}
            rows={[
              [t("report.bundle"), <span key="bundle" className="font-mono text-xs">{report.bundleId}</span>],
              [t("report.key"), <span key="key" className="font-mono text-xs">{report.keyId}</span>],
              [t("report.sha"), <span key="sha" className="font-mono text-xs">{report.sha256}</span>],
              [t("report.size"), t("report.sizeValue", { bytes: report.bytes.toLocaleString("en-US") })],
              [t("report.uploaded"), when(report.uploadedAt)],
              [t("report.codes"), String(report.deliveryCodesIssued)],
            ]}
          />
        ) : (
          <p className="text-sm text-slate-600">{t("report.none")}</p>
        )}
      </Section>

      <Section title={t("timeline.heading")} hint={t("timeline.hint")}>
        {timeline.length === 0 ? (
          <p className="text-sm text-slate-600">{t("timeline.none")}</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {/* Events and audit actions are shown as their codes (run.claim, finished), as in the export. */}
            {timeline.map((entry, index) => (
              <div key={`${entry.at}-${index}`} className="grid gap-1 py-2.5 sm:grid-cols-[200px_1fr]">
                <p className="font-mono text-xs text-slate-500">{when(entry.at)}</p>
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
