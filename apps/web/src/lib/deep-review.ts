import type { Prisma, Run } from "@prisma/client";
import { audit } from "@/lib/audit";
import { cleanFindings } from "@/lib/assessments";
import { prisma } from "@/lib/db";
import { queueEmail, supportEmail } from "@/lib/email-sender";
import { notify } from "@/lib/notifications";
import { mailI18n } from "@/lib/user-locale";
import { needsExpertReview, packageForTier } from "@/lib/packages";
import { createDeliveryForBundle, runHasReport } from "@/lib/report-bundle";
import { listedAddresses } from "@/lib/staff-roles";

// The expert review of a Deep test (fixed packages, phase 3, as the owner decided on 3 December 2026).
//
// The report of a Deep test does not reach the customer until a member of staff with the Ops or Admin role (action
// "run.review", src/lib/staff-roles.ts) has reviewed its findings and released it. So does the report of a free
// retest of a Deep test that was queued before that offer ended (src/lib/retests.ts):
//
//   1. When the run ends with a report (COMPLETE or PARTIAL), run-lifecycle.finishRun opens a RunReview in the
//      transaction that settles the run. From then on report-bundle.issueDeliveryCode refuses to issue a code for
//      it, for the first code, for "Email me a new code" and for staff alike, so the sealed report cannot be opened.
//   2. The customer is told that an expert from our team reviews the findings and that a message follows on release,
//      and the staff on the Ops and Admin lists get a mail. The waiting reviews are on the overview of the console
//      and in the list of runs; the run file shows the findings (title, severity, status, endpoint) to the roles
//      that may release.
//   3. Releasing needs a note on what was checked and a tick that every finding was reviewed. It is a
//      compare-and-set on the review, audited (run.review.release). Then the delivery code is issued and mailed as
//      for every report, and the release mail carries "Plan a call about this report": a mail link to the support
//      address with a subject that names the host. The run page shows the same link.
//
// The review has no deadline in the code, so no page promises one. Nobody releases the review of a test on their
// own account. The money of the run is settled when it ends, as for every test: the review does not change it.
// A report withdrawn while its review waits (report-bundle.withdrawReportForRun) closes the review as "withdrawn".

/** Whether a run's report is held for the expert review: a Deep test that ended with a report. */
export function reviewHoldsReport(run: { tier: string; status: string }): boolean {
  return needsExpertReview(run.tier) && runHasReport(run.status);
}

/** "Call about the report for example.com": the subject of the call link. */
export function callSubject(host: string): string {
  return `Call about the report for ${host}`;
}

/** "Plan a call about this report": a mail link to the support address with a subject that names the host. */
export function callLink(host: string): string {
  return `mailto:${supportEmail()}?subject=${encodeURIComponent(callSubject(host))}`;
}

/** The staff who may release a review get its mail: the Ops and the Admin list, the lists the staff roles use. */
export function reviewerAddresses(env: Record<string, string | undefined> = process.env): string[] {
  const all = [...listedAddresses(env.OPS_EMAILS), ...listedAddresses(env.ADMIN_EMAILS)];
  return [...new Set(all)].filter((address) => /^[^\s@,;<>]+@[^\s@,;<>]+$/.test(address)).slice(0, 20);
}

/** The test in the staff mail: "Deep test", or "free retest of a Deep test" for a retest queued before that offer ended. */
function staffWords(run: { tier: string; retestOfRunId: string | null }): string {
  const name = packageForTier(run.tier)?.testName ?? "test";
  return run.retestOfRunId ? `free retest of a ${name}` : name;
}

/** Values for the customer texts (notifications.deepReview*, emails.deepReviewReleased): the test and its host. */
function testParams(run: { tier: string; host: string }) {
  return { name: packageForTier(run.tier)?.testName ?? "test", host: run.host };
}

/**
 * Inside the transaction that settles a run (run-lifecycle.finishRun): open the review of a Deep run that ended
 * with a report. Returns true when it was opened now. Writes through `tx` only: the settlement can run again.
 */
export async function openReviewInTx(tx: Prisma.TransactionClient, run: { id: string; userId: string; tier: string; status: string }): Promise<boolean> {
  if (!reviewHoldsReport(run)) return false;
  const existing = await tx.runReview.findUnique({ where: { runId: run.id }, select: { id: true } });
  if (existing) return false;
  await tx.runReview.create({ data: { runId: run.id } });
  await audit({
    tx,
    actor: "system",
    action: "run.review.open",
    target: `run:${run.id}`,
    userId: run.userId,
    meta: { status: run.status, tier: run.tier },
    ip: null,
    userAgent: null,
  });
  return true;
}

/** The counts of the findings of a run by severity, for the audit row and the staff mail. Never titles. */
function severityCounts(findings: Array<{ severity: string }>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const finding of findings) counts[finding.severity] = (counts[finding.severity] ?? 0) + 1;
  return counts;
}

/**
 * The review is open: tell the customer (unless `customer` is false) and mail the staff who may release it.
 * Never throws: the run is settled either way, and the console lists the waiting review.
 */
export async function announceReviewWaiting(run: Run, options: { customer?: boolean } = {}): Promise<void> {
  if (options.customer !== false) {
    await notify({
      userId: run.userId,
      kind: "deep_review",
      key: "deepReviewStarted",
      params: testParams(run),
      href: `/assessments/${run.id}`,
      email: true,
    }).catch((error: unknown) => console.error("[deep-review] customer notice failed:", error instanceof Error ? error.message : error));
  }
  const count = cleanFindings(run.findings).length;
  const ended = run.status === "PARTIAL" ? "ended early with a partial result" : "is complete";
  for (const to of reviewerAddresses()) {
    await queueEmail({
      kind: "staff_deep_review",
      to,
      subject: `Deep test waiting for review: ${run.host}`,
      title: "A Deep test is waiting for its expert review",
      paragraphs: [
        `The ${staffWords(run)} of ${run.host} ${ended}, with ${count} finding${count === 1 ? "" : "s"}. Its report is held until a member of staff with the Ops or Admin role has reviewed the findings and released it.`,
        "Open the run file, review every finding, and release the report with a note on what you checked. The customer gets the code to open the report when it is released.",
      ],
      cta: { label: "Open the review", href: `/admin/runs/${run.id}#review` },
      dedupeKey: `deep-review:${run.id}:${to}`,
    }).catch((error: unknown) => console.error("[deep-review] staff mail failed:", error instanceof Error ? error.message : error));
  }
}

export type ReleaseResult =
  | { status: "released"; delivery: string }
  /** Released already, by someone else or by an earlier press. */
  | { status: "already" }
  /** No review for this run. */
  | { status: "missing" }
  /** The review of a test on the reviewer's own account. */
  | { status: "own-account" }
  /** The sealed report is gone (withdrawn), so there is nothing to release. */
  | { status: "no-report" };

/**
 * Release the report of a reviewed Deep test, once. The review row moves from waiting to released in one
 * transaction with its audit row; only the call that moved it issues the delivery code and sends the release mail.
 */
export async function releaseReview(input: { runId: string; actor: string; staffUserId: string | null; note: string }): Promise<ReleaseResult> {
  const run = await prisma.run.findUnique({
    where: { id: input.runId },
    include: { review: true, bundle: { select: { id: true } } },
  });
  if (!run || !run.review) return { status: "missing" };
  // A report withdrawn while it waited (report-bundle.withdrawReportForRun) has nothing to release.
  if (run.review.status === "withdrawn") return { status: "no-report" };
  if (run.review.status !== "waiting") return { status: "already" };
  if (input.staffUserId && input.staffUserId === run.userId) return { status: "own-account" };
  if (!run.bundle || !runHasReport(run.status)) return { status: "no-report" };
  const bundleId = run.bundle.id;
  const findings = cleanFindings(run.findings);
  const now = new Date();
  const waitedMinutes = Math.max(0, Math.round((now.getTime() - run.review.createdAt.getTime()) / 60_000));

  const moved = await prisma.$transaction(async (tx) => {
    const changed = await tx.runReview.updateMany({
      where: { runId: run.id, status: "waiting" },
      data: { status: "released", releasedAt: now, releasedBy: input.actor, note: input.note },
    });
    if (changed.count !== 1) return false;
    await audit({
      tx,
      actor: input.actor,
      action: "run.review.release",
      target: `run:${run.id}`,
      userId: run.userId,
      meta: {
        note: input.note,
        findings: findings.length,
        bySeverity: severityCounts(findings),
        status: run.status,
        bundleId,
        waitedMinutes,
        ...(run.retestOfRunId ? { retestOf: run.retestOfRunId } : {}),
      },
    });
    return true;
  });
  if (!moved) return { status: "already" };

  // The report reaches the customer now: the code and its mail, as for every report.
  let delivery = "failed";
  try {
    delivery = (await createDeliveryForBundle(bundleId)).status;
  } catch (error) {
    console.error("[deep-review] delivery after the release failed:", error instanceof Error ? error.message : error);
  }
  await tellReleased(run);
  return { status: "released", delivery };
}

/** The release notice and the release mail with "Plan a call about this report". Never throws. */
async function tellReleased(run: Run): Promise<void> {
  const support = supportEmail();
  await notify({
    userId: run.userId,
    kind: "deep_review_released",
    key: "deepReviewReleased",
    params: testParams(run),
    href: `/assessments/${run.id}`,
  }).catch((error: unknown) => console.error("[deep-review] release notice failed:", error instanceof Error ? error.message : error));
  const owner = await prisma.user.findUnique({ where: { id: run.userId }, select: { email: true } }).catch(() => null);
  if (!owner?.email) return;
  const { t, locale } = await mailI18n({ userId: run.userId }, "emails.deepReviewReleased");
  await queueEmail({
    kind: "deep_review_released",
    to: owner.email,
    userId: run.userId,
    subject: t("subject", { host: run.host }),
    title: t("title"),
    paragraphs: [
      t("reviewed", testParams(run)),
      t("code", { host: run.host }),
      t("call", { support, subject: callSubject(run.host) }),
    ],
    cta: { label: t("cta"), href: callLink(run.host) },
    locale,
    dedupeKey: `deep-review-released:${run.id}`,
  }).catch((error: unknown) => console.error("[deep-review] release mail failed:", error instanceof Error ? error.message : error));
}
