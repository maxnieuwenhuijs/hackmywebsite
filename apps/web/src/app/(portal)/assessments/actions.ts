"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { audit, customerActor } from "@/lib/audit";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { availableWalletCents, briefingThresholds, checkBudget, getTier, isOpenStatus } from "@/lib/assessments";
import { AUTHORIZATION_VERSION, authorizationStatement } from "@/lib/authorization";
import { notify } from "@/lib/notifications";
import { internalCapCents } from "@/lib/pricing";
import { holdHost, holdIndex, queueSentence, queueViewForRun } from "@/lib/queue";
import { checkRateLimit } from "@/lib/rate-limit";
import { requestMeta } from "@/lib/request-meta";
import { ownershipSnapshot, reportKeyFor, stopRun } from "@/lib/run-lifecycle";
import { createRunWithHold, isWalletError, walletForDisplay } from "@/lib/wallet";

/** Back to the form with a reason it can explain. Never returns. */
function refuse(code: string): never {
  redirect(`/assessments/new?error=${code}`);
}

/**
 * Queue an assessment (contract D7, D8, D12). Every refusal is a redirect with a
 * reason: nothing in here throws at the customer.
 */
export async function createAssessmentAction(formData: FormData) {
  const user = await requireUser();
  // An account whose deletion is scheduled queues no new run (S3a).
  if (user.status !== "ACTIVE") refuse("deletion");

  const tier = getTier(String(formData.get("tier") || ""));
  if (!tier) refuse("tier");
  const budget = checkBudget(formData.get("budgetUsd"), tier);
  if (!budget.ok) refuse(budget.reason === "below-tier" ? "budget-min" : budget.reason === "above-maximum" ? "budget-max" : "budget");
  const budgetCents = budget.budgetCents;

  // Consent is required for every tier, and Deep has a box of its own.
  if (String(formData.get("consent") || "") !== "on") refuse("consent");
  if (tier.id === "DEEP" && String(formData.get("consentDeep") || "") !== "on") refuse("consent-deep");
  // The customer must have seen the words we are about to store.
  if (String(formData.get("statementVersion") || "") !== AUTHORIZATION_VERSION) refuse("statement");
  const statement = authorizationStatement(tier.id);

  const limit = checkRateLimit({ key: `assessment:${user.id}`, limit: 10, windowMs: 60 * 60 * 1000 });
  if (!limit.allowed) refuse("rate");

  const domainId = String(formData.get("domainId") || "");
  const domain = domainId ? await prisma.domain.findFirst({ where: { id: domainId, userId: user.id } }) : null;
  if (!domain || (domain.status !== "VERIFIED" && domain.status !== "EXPIRED")) refuse("domain");
  if (domain.status === "EXPIRED" || (domain.expiresAt && domain.expiresAt.getTime() <= Date.now())) refuse("expired");

  // Contract D8: no new run while an open hold covers this customer or this host. Nothing
  // is queued and no balance is reserved. Runs that were queued before the hold stay
  // where they are, paused, until staff decide.
  const holds = await holdIndex();
  const accountHold = holds.users.get(user.id) ?? null;
  const hostHold = holds.hosts.get(holdHost(domain.hostname)) ?? null;
  if (accountHold || hostHold) {
    await audit({
      actor: customerActor(user.email),
      action: "run.queue.refused",
      target: `user:${user.id}`,
      userId: user.id,
      meta: { reason: accountHold ? "account-hold" : "host-hold", flagId: accountHold ?? hostHold, host: domain.hostname, tier: tier.id, budgetCents },
    }).catch((error: unknown) => console.error("[assessments] refusal was not audited:", error instanceof Error ? error.message : error));
    refuse(accountHold ? "hold" : "hold-domain");
  }

  if (!(await reportKeyFor(user.id))) refuse("key");
  // The balance as the wallet page shows it: credit that passed its date is not counted.
  const wallet = await walletForDisplay(user.id);
  if (availableWalletCents(wallet) < budgetCents) refuse("balance");

  // A second click on the button must not queue and hold a second run.
  const twin = await prisma.run.findFirst({
    where: {
      userId: user.id,
      domainId: domain.id,
      tier: tier.id,
      customerBudgetCents: budgetCents,
      status: "QUEUED",
      createdAt: { gte: new Date(Date.now() - 30_000) },
    },
    select: { id: true },
  });
  if (twin) redirect(`/assessments/${twin.id}`);

  let capCents: number;
  try {
    capCents = internalCapCents(budgetCents);
  } catch {
    refuse("budget");
  }

  // Everything the authorization record needs is read before the money transaction
  // starts, so nothing slow happens while the wallet row is locked.
  const meta = await requestMeta();
  const proof = await ownershipSnapshot(domain.id);
  const actor = customerActor(user.email);

  let run: { id: string; url: string };
  try {
    run = await createRunWithHold({
      userId: user.id,
      domainId: domain.id,
      url: `https://${domain.hostname}/`,
      host: domain.hostname,
      tier: tier.id,
      mode: tier.mode,
      aggressive: tier.aggressive,
      customerBudgetCents: budgetCents,
      internalCapCents: capCents,
      // In the same transaction as the run and its hold (contract D7, D8): a run never
      // exists without its authorization record. If any of this fails, nothing is
      // queued and nothing is held.
      // The money side may run this again when its transaction lost a race and is retried:
      // every write is inside that transaction and is written so that a repeat changes nothing.
      inTx: async (tx, created) => {
        await tx.run.updateMany({
          where: { id: created.id },
          data: { briefingPlan: { thresholds: briefingThresholds(budgetCents), version: 1 } },
        });
        const record = {
          userId: user.id,
          accountEmail: user.email ?? "",
          hostname: domain.hostname,
          url: created.url,
          tier: tier.id,
          mode: tier.mode,
          aggressive: statement.aggressive,
          statementVersion: statement.version,
          statementHash: statement.hash,
          statement: statement.text,
          ownershipProofId: proof.proofId,
          ownership: proof.snapshot,
          ip: meta.ip,
          userAgent: meta.userAgent,
        };
        await tx.runAuthorization.upsert({ where: { runId: created.id }, create: { runId: created.id, ...record }, update: {} });
        await audit({
          tx,
          actor,
          action: "run.queue",
          target: `run:${created.id}`,
          userId: user.id,
          ip: meta.ip,
          userAgent: meta.userAgent,
          meta: {
            host: domain.hostname,
            tier: tier.id,
            mode: tier.mode,
            aggressive: statement.aggressive,
            budgetCents,
            statementVersion: statement.version,
            statementHash: statement.hash,
            ownershipProofId: proof.proofId,
          },
        });
      },
    });
  } catch (error) {
    const code = isWalletError(error) ? error.code : null;
    console.error("[assessments] queueing failed:", error instanceof Error ? error.message : error);
    refuse(
      code === "INSUFFICIENT_BALANCE"
        ? "balance"
        : code === "DOMAIN_EXPIRED"
          ? "expired"
          : code === "DOMAIN_NOT_VERIFIED" || code === "TARGET_MISMATCH"
            ? "domain"
            : code === "BUDGET_OUT_OF_RANGE"
              ? "budget"
              : code === "ACCOUNT_CLOSING"
                ? "deletion"
                : "failed",
    );
  }

  try {
    const view = await queueViewForRun({ id: run.id, status: "QUEUED" }, { fresh: true });
    await notify({
      userId: user.id,
      kind: "queued",
      title: "Assessment queued",
      body: `${domain.hostname} is in the queue. ${queueSentence(view)} We notify you when the run starts.`,
      href: `/assessments/${run.id}`,
      email: true,
    });
  } catch (error) {
    console.error("[assessments] queued notification failed:", error instanceof Error ? error.message : error);
  }
  revalidatePath("/assessments");
  revalidatePath("/dashboard");
  redirect(`/assessments/${run.id}`);
}

/**
 * The customer stops their own run (contract D17). A run that waits ends at once and
 * costs nothing. A run that is being worked on gets a stop order and is charged for
 * the work done.
 */
export async function cancelAssessmentAction(formData: FormData) {
  const user = await requireUser();
  const runId = String(formData.get("runId") || "");
  const run = runId ? await prisma.run.findFirst({ where: { id: runId, userId: user.id }, select: { id: true } }) : null;
  if (!run) redirect("/assessments");
  if (String(formData.get("confirm") || "") !== "on") redirect(`/assessments/${run.id}?cancel=confirm`);
  const limit = checkRateLimit({ key: `assessment-cancel:${user.id}`, limit: 30, windowMs: 60 * 60 * 1000 });
  if (!limit.allowed) redirect(`/assessments/${run.id}?cancel=rate`);

  const result = await stopRun(run.id, {
    kind: "cancel",
    reason: "Cancelled by the customer",
    actor: customerActor(user.email),
  });
  revalidatePath(`/assessments/${run.id}`);
  revalidatePath("/assessments");
  revalidatePath("/dashboard");
  // A run whose worker was already gone is over at once: say so instead of "on its way".
  const now = await prisma.run.findUnique({ where: { id: run.id }, select: { status: true } });
  const closed = !now || !isOpenStatus(now.status);
  const outcome =
    result.outcome === "cancelled"
      ? "done"
      : result.outcome === "stop-requested" || result.outcome === "already-requested"
        ? closed
          ? "stopped"
          : "requested"
        : "closed";
  redirect(`/assessments/${run.id}?cancel=${outcome}`);
}
