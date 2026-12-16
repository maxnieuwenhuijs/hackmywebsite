"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { RedirectType, redirect } from "next/navigation";
import { audit, customerActor } from "@/lib/audit";
import { requireWriter } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { availableWalletCents, FINAL_STATUSES, getTier, isOpenStatus } from "@/lib/assessments";
import { AUTHORIZATION_VERSION } from "@/lib/authorization";
import { PACKAGE_CHOICE_COOKIE, packageForTier, premiumForTier, priceForTier } from "@/lib/packages";
import { holdHost, holdIndex } from "@/lib/queue";
import { checkRateLimit } from "@/lib/rate-limit";
import { isReportLanguage, reportLanguage } from "@/lib/report-languages";
import { requestMeta } from "@/lib/request-meta";
import { reportKeyFor, stopRun } from "@/lib/run-lifecycle";
import { queueTestRun, startTestOrder, tellQueued, testAuthorization } from "@/lib/test-orders";
import { isReportContextFresh, reportContextMatchesHost, sanitizeReportContext } from "@/lib/report-context";
import type { StartedOrder } from "@/lib/test-orders";
import { isWalletError, walletForDisplay } from "@/lib/wallet";
import { isLocale } from "@/i18n/config";
import { i18nFor } from "@/i18n/mail";
import { getLocale } from "@/i18n/server";

/**
 * Back to the form with a reason it can explain, and with the domain, the package and the language that were chosen: the same
 * answers the form keeps in its address while the customer goes through its steps. Never returns.
 */
function refuseForm(code: string, formData: FormData): never {
  const query = new URLSearchParams({ error: code });
  const domain = String(formData.get("domainId") || "");
  const tier = getTier(String(formData.get("tier") || ""));
  if (/^[a-z0-9]{1,64}$/i.test(domain)) query.set("domain", domain);
  if (tier) query.set("tier", tier.id);
  if (String(formData.get("premium") || "") === "on") query.set("premium", "1");
  const language = formData.get("language");
  if (isReportLanguage(language)) query.set("language", language);
  // It takes the place of the step it was sent from: the browser's back button leads to the step before.
  redirect(`/assessments/new?${query}`, RedirectType.replace);
}

/**
 * Start a test of one package (fixed packages in euros, contract D7, D8, D13). When the available credit
 * covers the price, the test is queued from it at once and holds the price. Otherwise the customer pays
 * for exactly this test: a checkout for the package price, after which the test is queued by itself
 * (src/lib/test-orders.ts). Every refusal is a redirect with a reason: nothing in here throws at the customer.
 */
/** The package picked on the public site (src/app/start/route.ts) has become an order: the cookie has done its work. */
async function forgetPackageChoice() {
  (await cookies()).delete(PACKAGE_CHOICE_COOKIE);
}

export async function createAssessmentAction(formData: FormData) {
  const refuse: (code: string) => never = (code) => refuseForm(code, formData);
  const user = await requireWriter();
  // An account whose deletion is scheduled queues no new run (S3a).
  if (user.status !== "ACTIVE") refuse("deletion");

  const tier = getTier(String(formData.get("tier") || ""));
  const sold = tier ? packageForTier(tier.id) : null;
  if (!tier || !sold) refuse("tier");
  // Premium agents are a priced variant of the Quick scan; checking it on another tier is refused.
  const premium = String(formData.get("premium") || "") === "on";
  const premiumOption = premium ? premiumForTier(tier.id) : null;
  if (premium && !premiumOption) refuse("tier");
  const priceCents = priceForTier(tier.id, premium);
  // The language of the report. A form without the choice takes the language of the portal.
  const language = reportLanguage(formData.get("language"), await getLocale());
  // The context from a previous report, if the customer took one out of their report in the browser
  // (the "context halen uit rapport" block on the new-test form; src/lib/report-context.ts). It is
  // checked here again: known fields only, about the chosen domain, and at most 90 days old. Anything
  // else is dropped, so a run without a valid context starts without one.
  const rawReportContext = formData.get("reportContext");
  let reportContext = typeof rawReportContext === "string" && rawReportContext.trim() ? sanitizeReportContext(rawReportContext) : null;

  // Consent is required for every tier, and Deep has a box of its own.
  if (String(formData.get("consent") || "") !== "on") refuse("consent");
  if (tier.id === "DEEP" && String(formData.get("consentDeep") || "") !== "on") refuse("consent-deep");
  // The customer must have seen the words we are about to store.
  if (String(formData.get("statementVersion") || "") !== AUTHORIZATION_VERSION) refuse("statement");
  // In the language the form showed them in: the language of the site can change while the page is open.
  const statementLocale = String(formData.get("statementLocale") || "");
  if (!isLocale(statementLocale)) refuse("statement");

  const limit = checkRateLimit({ key: `assessment:${user.id}`, limit: 10, windowMs: 60 * 60 * 1000 });
  if (!limit.allowed) refuse("rate");

  const domainId = String(formData.get("domainId") || "");
  const domain = domainId ? await prisma.domain.findFirst({ where: { id: domainId, userId: user.id } }) : null;
  if (!domain || (domain.status !== "VERIFIED" && domain.status !== "EXPIRED")) refuse("domain");
  if (domain.status === "EXPIRED" || (domain.expiresAt && domain.expiresAt.getTime() <= Date.now())) refuse("expired");
  if (reportContext) {
    if (!reportContextMatchesHost(reportContext, domain.hostname) || !isReportContextFresh(reportContext)) {
      reportContext = null;
    } else if (reportContext.source === "sealed") {
      // The sealed path names the run whose report was opened: it must be this customer's run on this
      // domain. A context that only claims to come from a sealed report is treated as an upload.
      const prior = reportContext.runId
        ? await prisma.run.findFirst({
          where: { id: reportContext.runId, userId: user.id, domainId: domain.id, status: { in: [...FINAL_STATUSES] } },
          select: { finishedAt: true },
        })
        : null;
      if (!prior) {
        const { runId: _dropped, ...rest } = reportContext;
        reportContext = { ...rest, source: "upload" };
      }
    }
  }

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
      premium,
      customerBudgetCents: priceCents,
      status: "QUEUED",
      createdAt: { gte: new Date(Date.now() - 30_000) },
    },
    select: { id: true },
  });
  if (twin) redirect(`/assessments/${twin.id}`);

  // What the customer accepts now is stored with the run: at once from credit, or when the payment is in.
  const meta = await requestMeta();
  const { t: statement } = i18nFor(statementLocale, "portal.newTest.statement");
  const authorization = testAuthorization({
    tier: tier.id,
    words: { standard: statement("standard"), deep: statement("deep") },
    accountEmail: user.email,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  // The balance as the wallet page shows it: credit that passed its date is not counted.
  const wallet = await walletForDisplay(user.id);
  if (availableWalletCents(wallet) < priceCents) {
    // Not enough credit: the customer pays for exactly this test, and it starts once the payment is in.
    let started: StartedOrder;
    try {
      started = await startTestOrder({ userId: user.id, domain: { id: domain.id, hostname: domain.hostname }, tier: tier.id, premium, language, reportContext, authorization, locale: statementLocale });
    } catch (error) {
      const code = isWalletError(error) ? error.code : null;
      console.error("[assessments] checkout could not be started:", error instanceof Error ? error.message : error);
      refuse(code === "ACCOUNT_CLOSING" ? "deletion" : "checkout");
    }
    if (started.kind === "unavailable") refuse("payments");
    await forgetPackageChoice();
    redirect(started.kind === "checkout" ? started.url : `/orders/${started.orderId}`);
  }

  let run: { id: string; host: string };
  try {
    // The run, the hold of the price, the authorization record and the audit row, in one transaction
    // (contract D7, D8). If any of it fails, nothing is queued and nothing is held.
    run = await queueTestRun({ userId: user.id, accountEmail: user.email, domain: { id: domain.id, hostname: domain.hostname }, tier: tier.id, premium, language, reportContext, authorization });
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
  await forgetPackageChoice();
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
  const user = await requireWriter();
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

// There is no action to start a free retest: the offer ended on 9 December 2026 (src/lib/retests.ts). A retest form
// from a page loaded before then names an action that no longer exists, so Next refuses the post and nothing runs.
