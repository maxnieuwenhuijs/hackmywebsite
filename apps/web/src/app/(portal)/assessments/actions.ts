"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { audit, customerActor } from "@/lib/audit";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { availableWalletCents, getTier, isOpenStatus } from "@/lib/assessments";
import { AUTHORIZATION_VERSION } from "@/lib/authorization";
import { packageForTier } from "@/lib/packages";
import { holdHost, holdIndex } from "@/lib/queue";
import { checkRateLimit } from "@/lib/rate-limit";
import { requestMeta } from "@/lib/request-meta";
import { queueRetest, tellRetestQueued } from "@/lib/retests";
import type { RetestResult } from "@/lib/retests";
import { reportKeyFor, stopRun } from "@/lib/run-lifecycle";
import { queueTestRun, startTestOrder, tellQueued, testAuthorization } from "@/lib/test-orders";
import type { StartedOrder } from "@/lib/test-orders";
import { isWalletError, walletForDisplay } from "@/lib/wallet";

/** Back to the form with a reason it can explain. Never returns. */
function refuse(code: string): never {
  redirect(`/assessments/new?error=${code}`);
}

/**
 * Start a test of one package (fixed packages in euros, contract D7, D8, D13). When the available credit
 * covers the price, the test is queued from it at once and holds the price. Otherwise the customer pays
 * for exactly this test: a checkout for the package price, after which the test is queued by itself
 * (src/lib/test-orders.ts). Every refusal is a redirect with a reason: nothing in here throws at the customer.
 */
export async function createAssessmentAction(formData: FormData) {
  const user = await requireUser();
  // An account whose deletion is scheduled queues no new run (S3a).
  if (user.status !== "ACTIVE") refuse("deletion");

  const tier = getTier(String(formData.get("tier") || ""));
  const sold = tier ? packageForTier(tier.id) : null;
  if (!tier || !sold) refuse("tier");
  const priceCents = sold.priceCents;

  // Consent is required for every tier, and Deep has a box of its own.
  if (String(formData.get("consent") || "") !== "on") refuse("consent");
  if (tier.id === "DEEP" && String(formData.get("consentDeep") || "") !== "on") refuse("consent-deep");
  // The customer must have seen the words we are about to store.
  if (String(formData.get("statementVersion") || "") !== AUTHORIZATION_VERSION) refuse("statement");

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
      meta: { reason: accountHold ? "account-hold" : "host-hold", flagId: accountHold ?? hostHold, host: domain.hostname, tier: tier.id, budgetCents: priceCents },
    }).catch((error: unknown) => console.error("[assessments] refusal was not audited:", error instanceof Error ? error.message : error));
    refuse(accountHold ? "hold" : "hold-domain");
  }

  if (!(await reportKeyFor(user.id))) refuse("key");

  // A second click on the button must not queue and hold a second run, nor open a checkout for one.
  const twin = await prisma.run.findFirst({
    where: {
      userId: user.id,
      domainId: domain.id,
      tier: tier.id,
      customerBudgetCents: priceCents,
      status: "QUEUED",
      createdAt: { gte: new Date(Date.now() - 30_000) },
    },
    select: { id: true },
  });
  if (twin) redirect(`/assessments/${twin.id}`);

  // What the customer accepts now is stored with the run: at once from credit, or when the payment is in.
  const meta = await requestMeta();
  const authorization = testAuthorization({ tier: tier.id, accountEmail: user.email, ip: meta.ip, userAgent: meta.userAgent });

  // The balance as the wallet page shows it: credit that passed its date is not counted.
  const wallet = await walletForDisplay(user.id);
  if (availableWalletCents(wallet) < priceCents) {
    // Not enough credit: the customer pays for exactly this test, and it starts once the payment is in.
    let started: StartedOrder;
    try {
      started = await startTestOrder({ userId: user.id, domain: { id: domain.id, hostname: domain.hostname }, tier: tier.id, authorization });
    } catch (error) {
      const code = isWalletError(error) ? error.code : null;
      console.error("[assessments] checkout could not be started:", error instanceof Error ? error.message : error);
      refuse(code === "ACCOUNT_CLOSING" ? "deletion" : "checkout");
    }
    if (started.kind === "unavailable") refuse("payments");
    redirect(started.kind === "checkout" ? started.url : `/orders/${started.orderId}`);
  }

  let run: { id: string; host: string };
  try {
    // The run, the hold of the price, the authorization record and the audit row, in one transaction
    // (contract D7, D8). If any of it fails, nothing is queued and nothing is held.
    run = await queueTestRun({ userId: user.id, accountEmail: user.email, domain: { id: domain.id, hostname: domain.hostname }, tier: tier.id, authorization });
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
            : code === "ACCOUNT_CLOSING"
              ? "deletion"
              : "failed",
    );
  }

  await tellQueued({ userId: user.id, runId: run.id, host: run.host });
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

/**
 * Start the free retest of a completed Pentest or Deep test (src/lib/retests.ts), from the page of that test.
 * It asks for the authorization again, holds nothing and charges nothing. A second press, also one at the same
 * moment, opens the retest the first one queued: one test never gets two.
 */
export async function startRetestAction(formData: FormData) {
  const user = await requireUser();
  const runId = String(formData.get("runId") || "");
  const original = /^[a-z0-9]{8,40}$/i.test(runId)
    ? await prisma.run.findFirst({ where: { id: runId, userId: user.id }, select: { id: true, tier: true } })
    : null;
  if (!original) redirect("/assessments");
  const originalId = original.id;
  // Back to the test, with a reason its retest card can explain. Never returns.
  const back: (code: string) => never = (code: string) => redirect(`/assessments/${originalId}?retest=${code}#retest`);
  if (user.status !== "ACTIVE") back("deletion");

  // A new authorization, as for every test: the retest words, and for a Deep test its own box as well.
  if (String(formData.get("consent") || "") !== "on") back("consent");
  if (original.tier === "DEEP" && String(formData.get("consentDeep") || "") !== "on") back("consent-deep");
  if (String(formData.get("statementVersion") || "") !== AUTHORIZATION_VERSION) back("statement");
  const limit = checkRateLimit({ key: `retest:${user.id}`, limit: 20, windowMs: 60 * 60 * 1000 });
  if (!limit.allowed) back("rate");

  const meta = await requestMeta();
  const authorization = testAuthorization({
    tier: original.tier,
    accountEmail: user.email,
    ip: meta.ip,
    userAgent: meta.userAgent,
    retest: true,
  });
  let result: RetestResult | null = null;
  try {
    result = await queueRetest({ userId: user.id, accountEmail: user.email, originalRunId: original.id, authorization });
  } catch (error) {
    console.error("[assessments] the retest could not be queued:", error instanceof Error ? error.message : error);
  }
  if (!result) back("failed");
  if (result.kind === "refused") back(result.reason);
  if (result.kind === "queued") {
    await tellRetestQueued({ userId: user.id, runId: result.run.id, host: result.run.host, original: result.original });
    revalidatePath(`/assessments/${original.id}`);
    revalidatePath("/assessments");
    revalidatePath("/dashboard");
  }
  redirect(`/assessments/${result.kind === "queued" ? result.run.id : result.runId}`);
}
