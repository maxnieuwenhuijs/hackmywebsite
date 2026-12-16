import { Prisma, type Run, type TestOrder } from "@prisma/client";
import { audit, customerActor } from "@/lib/audit";
import { briefingThresholds, getTier } from "@/lib/assessments";
import { authorizationStatement, type StatementWords } from "@/lib/authorization";
import { prisma } from "@/lib/db";
import { notify } from "@/lib/notifications";
import { packageForTier, premiumForTier, priceForTier } from "@/lib/packages";
import type { PackageTier } from "@/lib/packages";
import { internalCapCents } from "@/lib/pricing";
import { etaTextIn, holdHost, holdIndex, queueViewForRun, type QueueView } from "@/lib/queue";
import { reportLanguage } from "@/lib/report-languages";
import type { Locale } from "@/i18n/config";
import { i18nFor } from "@/i18n/mail";
import type { Translate } from "@/i18n/translator";
import { userLocale } from "@/lib/user-locale";
import { ownershipSnapshot, reportKeyFor } from "@/lib/run-lifecycle";
import { createStripeTestCheckout, openCheckoutUrlFor, paymentProvider } from "@/lib/stripe-payments";
import { createRunWithHold, creditPayment, isWalletError, openTestOrder } from "@/lib/wallet";

// Buying one test (fixed packages, the owner's decision of 3 December 2026).
//
// A test starts from the wallet when its available credit covers the package price. Otherwise the customer
// pays for exactly that test: an order (TestOrder) and its payment are written together (wallet.openTestOrder),
// then a Stripe Checkout for the package price whose line names the test, so each test has an invoice of its
// own. The order keeps what the customer chose and accepted until the payment is in.
//
// The payment is credited to the wallet like a top-up, by the webhook or by the return page, whichever comes
// first. Then the test is queued from that credit by fulfilOrder(), which every one of them calls: the webhook
// after crediting, the return page (/orders/<id>) when it finds the order paid, and the credits job for an order
// whose payment is in but whose run was never queued (both of the others lost). The order is claimed in the same
// transaction that creates its run and its hold, under the wallet lock (wallet.createRunWithHold with orderId),
// so it queues once however many of them arrive at the same moment.
//
// A paid order that cannot be queued (the domain lost its proof, a hold, no report key, a deletion) is closed as
// failed and the customer is told: the money stays on the balance, and the test starts from it, without paying
// again, once the cause is gone.

/** What the customer accepted when ordering: becomes the run's RunAuthorization when the run is queued. */
export type TestAuthorization = {
  statementVersion: string;
  statementHash: string;
  statement: string;
  aggressive: boolean;
  accountEmail: string;
  ip: string | null;
  userAgent: string | null;
  /** ISO time of acceptance. */
  acceptedAt: string;
};

export function testAuthorization(input: {
  tier: PackageTier;
  /** The statement in the language the customer read it in. */
  words: StatementWords;
  accountEmail: string | null | undefined;
  ip: string | null;
  userAgent: string | null;
  at?: Date;
}): TestAuthorization {
  const statement = authorizationStatement(input.tier, input.words);
  return {
    statementVersion: statement.version,
    statementHash: statement.hash,
    statement: statement.text,
    aggressive: statement.aggressive,
    accountEmail: (input.accountEmail ?? "").toLowerCase(),
    ip: input.ip,
    userAgent: input.userAgent,
    acceptedAt: (input.at ?? new Date()).toISOString(),
  };
}

function readAuthorization(value: unknown): TestAuthorization | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const text = (key: string) => (typeof row[key] === "string" ? (row[key] as string) : null);
  const statementVersion = text("statementVersion");
  const statementHash = text("statementHash");
  const statement = text("statement");
  const acceptedAt = text("acceptedAt");
  if (!statementVersion || !statementHash || !statement || !acceptedAt || Number.isNaN(new Date(acceptedAt).getTime())) return null;
  return {
    statementVersion,
    statementHash,
    statement,
    aggressive: row.aggressive === true,
    accountEmail: text("accountEmail") ?? "",
    ip: text("ip"),
    userAgent: text("userAgent"),
    acceptedAt,
  };
}

// ------------------------------------------------------------------ queueing

/**
 * Queue a test: the run, the hold of its package price, its authorization record and the audit row, in one
 * transaction. From credit (no order), or for a paid order (`orderId`, claimed in that same transaction).
 * Throws what createRunWithHold throws: the caller turns a WalletError into a reason it can show.
 */
export async function queueTestRun(input: {
  userId: string;
  accountEmail: string | null;
  domain: { id: string; hostname: string };
  tier: PackageTier;
  authorization: TestAuthorization;
  /** The premium-agent variant, priced from the benchmark (src/lib/packages.ts). */
  premium?: boolean;
  /** The language of the report (src/lib/report-languages.ts). */
  language?: string;
  /** The context the customer took out of their previous report in the browser; null: start without one. */
  reportContext?: Prisma.InputJsonValue | null;
  orderId?: string;
}): Promise<Run> {
  const tier = getTier(input.tier);
  const sold = packageForTier(input.tier);
  if (!tier || !sold) throw new Error(`no package for tier ${input.tier}`);
  const premium = input.premium === true;
  const premiumOption = premium ? premiumForTier(input.tier) : null;
  if (premium && !premiumOption) throw new Error(`no premium option for tier ${input.tier}`);
  const priceCents = priceForTier(input.tier, premium);
  // Read before the money transaction, so nothing slow happens while the wallet row is locked.
  const proof = await ownershipSnapshot(input.domain.id);
  const actor = customerActor(input.accountEmail);
  const authorization = input.authorization;
  return createRunWithHold({
    userId: input.userId,
    domainId: input.domain.id,
    url: `https://${input.domain.hostname}/`,
    host: input.domain.hostname,
    tier: tier.id,
    mode: tier.mode,
    aggressive: tier.aggressive,
    premium,
    requestedModel: premiumOption?.model ?? null,
    language: input.language,
    reportContext: input.reportContext,
    customerBudgetCents: priceCents,
    // The swarm's internal budget: the price divided by the markup.
    internalCapCents: internalCapCents(priceCents),
    orderId: input.orderId,
    // In the same transaction as the run and its hold (contract D7, D8): a run never exists without its
    // authorization record. The money side may run this again after a lost race: every write goes through
    // `tx` and a repeat changes nothing.
    inTx: async (tx, created) => {
      await tx.run.updateMany({
        where: { id: created.id },
        data: { briefingPlan: { thresholds: briefingThresholds(priceCents), version: 1 } },
      });
      const record = {
        userId: input.userId,
        accountEmail: authorization.accountEmail || (input.accountEmail ?? ""),
        hostname: input.domain.hostname,
        url: created.url,
        tier: tier.id,
        mode: tier.mode,
        aggressive: authorization.aggressive,
        statementVersion: authorization.statementVersion,
        statementHash: authorization.statementHash,
        statement: authorization.statement,
        ownershipProofId: proof.proofId,
        ownership: proof.snapshot,
        ip: authorization.ip,
        userAgent: authorization.userAgent,
        acceptedAt: new Date(authorization.acceptedAt),
      };
      await tx.runAuthorization.upsert({ where: { runId: created.id }, create: { runId: created.id, ...record }, update: {} });
      await audit({
        tx,
        actor,
        action: "run.queue",
        target: `run:${created.id}`,
        userId: input.userId,
        ip: authorization.ip,
        userAgent: authorization.userAgent,
        meta: {
          host: input.domain.hostname,
          tier: tier.id,
          package: sold.name,
          mode: tier.mode,
          aggressive: authorization.aggressive,
          budgetCents: priceCents,
          premium,
          requestedModel: premiumOption?.model ?? null,
          statementVersion: authorization.statementVersion,
          statementHash: authorization.statementHash,
          ownershipProofId: proof.proofId,
          ...(input.orderId ? { orderId: input.orderId } : {}),
        },
      });
    },
  });
}

/**
 * The facts of a queue view as notification values (notifications.orderQueued): the queue sentence is an
 * ICU select on `queue`, so the portal renders it in the reader's language. The estimate is written in
 * the account's language at notify time.
 */
function queueParams(view: QueueView, t: Translate): Record<string, string> {
  const queue =
    view.state === "held" ? "held"
    : view.state === "parked" ? "parked"
    : view.state === "blocked" ? (view.blocker === "report-key" ? "blockedKey" : "blockedProof")
    : view.state !== "in-line" || view.position === null ? "waiting"
    : view.workers === 0 ? "offline"
    : view.etaText ? "eta" : "soon";
  return {
    queue,
    position: String(view.position ?? ""),
    total: String(view.total),
    eta: queue === "eta" ? etaTextIn(view.eta, t) ?? view.etaText ?? "" : "",
  };
}

/** The queued notice, in the portal and by mail. For a paid order it says the payment came in. */
export async function tellQueued(input: { userId: string; runId: string; host: string; paidCents?: number }): Promise<void> {
  try {
    const view = await queueViewForRun({ id: input.runId, status: "QUEUED" }, { fresh: true });
    const { t } = i18nFor(await userLocale(input.userId), "queue");
    await notify({
      userId: input.userId,
      kind: "queued",
      key: "orderQueued",
      params: { paid: input.paidCents ? "yes" : "no", amountCents: input.paidCents ?? 0, host: input.host, ...queueParams(view, t) },
      href: `/assessments/${input.runId}`,
      email: true,
    });
  } catch (error) {
    console.error("[test-orders] queued notification failed:", error instanceof Error ? error.message : error);
  }
}

// -------------------------------------------------------------------- orders

export type OrderFailure = "domain" | "expired" | "hold" | "key" | "deletion" | "balance" | "refunded" | "error";

const FAILURE_SENTENCES: Record<OrderFailure, string> = {
  domain: "The domain is no longer verified for your account.",
  expired: "The ownership proof of the domain has expired. Verify the domain again first.",
  hold: "Your account or this domain is being reviewed by our abuse desk, so no new test can start until the review is closed.",
  key: "Your account has no report passphrase, so there is nothing to seal the report to. Set one first.",
  deletion: "Your account is scheduled for deletion. Cancel the deletion on your Account page first.",
  balance: "The credit of this payment was used for another test before this one could be queued.",
  refunded: "The payment was refunded before the test could be queued.",
  error: "Something went wrong on our side while queueing it.",
};

/** One sentence about why a paid order could not be queued. With `t` (scoped to orders.failure) in that language. */
export function orderFailureSentence(reason: string | null | undefined, t?: Translate): string {
  const known = (reason ?? "error") in FAILURE_SENTENCES ? ((reason ?? "error") as OrderFailure) : "error";
  return t ? t(known) : FAILURE_SENTENCES[known];
}

export type OrderState = {
  status: "pending" | "queued" | "failed" | "cancelled";
  runId: string | null;
  reason: string | null;
};

function stateOf(order: Pick<TestOrder, "status" | "runId" | "failReason"> | null): OrderState {
  if (!order) return { status: "cancelled", runId: null, reason: "missing" };
  if (order.runId) return { status: "queued", runId: order.runId, reason: null };
  const status = order.status === "failed" || order.status === "cancelled" ? order.status : "pending";
  return { status, runId: null, reason: order.failReason };
}

/** Close a paid order that cannot be queued, once, and tell its customer that the money is on the balance. */
async function failOrder(order: TestOrder, reason: OrderFailure, detail?: string): Promise<OrderState> {
  const claimed = await prisma.testOrder.updateMany({
    where: { id: order.id, status: "pending", runId: null },
    data: { status: "failed", failReason: reason },
  });
  if (claimed.count === 1) {
    const sold = packageForTier(order.tier);
    await audit({
      actor: "system",
      action: "order.failed",
      target: `order:${order.id}`,
      userId: order.userId,
      meta: { reason, host: order.host, tier: order.tier, priceCents: order.priceCents, paymentId: order.paymentId, ...(detail ? { detail: detail.slice(0, 300) } : {}) },
      ip: null,
      userAgent: null,
    }).catch((error: unknown) => console.error("[test-orders] failure was not audited:", error instanceof Error ? error.message : error));
    // The test name is written in the account's language at notify time; the rest renders per reader.
    const { t: root } = i18nFor(await userLocale(order.userId).catch(() => "en"));
    await notify({
      userId: order.userId,
      kind: "order_failed",
      key: "orderFailed",
      params: { test: sold ? root(`packages.${order.tier}.testName`) : root("orders.testFallback"), host: order.host, amountCents: order.priceCents, reason },
      href: "/assessments/new",
      email: true,
    }).catch((error: unknown) => console.error("[test-orders] failure notice failed:", error instanceof Error ? error.message : error));
  }
  return stateOf(await prisma.testOrder.findUnique({ where: { id: order.id } }));
}

/**
 * Queue the test of a paid order, once. Safe to call from the webhook, the return page and the credits job
 * at the same moment: the order is claimed with its run under the wallet lock, and the one call that queued
 * it sends the queued notice. An order whose payment is not in yet stays pending. A paid order that cannot
 * be queued is closed as failed (failOrder). A problem on our side (the database, the network) is thrown, so
 * the caller tries again later; the order stays pending.
 */
export async function fulfilOrder(orderId: string, source: "webhook" | "provider" | "return" | "job" | "dev"): Promise<OrderState> {
  const order = await prisma.testOrder.findUnique({ where: { id: orderId } });
  if (!order || order.runId || order.status !== "pending") return stateOf(order);
  const payment = await prisma.payment.findUnique({ where: { id: order.paymentId }, select: { status: true } });
  if (!payment || payment.status === "PENDING") return stateOf(order);
  if (payment.status === "FAILED") return stateOf(await prisma.testOrder.findUnique({ where: { id: order.id } }));
  if (payment.status === "REFUNDED") return failOrder(order, "refunded");

  // The checks of the new-test form (createAssessmentAction), again: time passed since the order was made.
  const user = await prisma.user.findUnique({ where: { id: order.userId }, select: { id: true, email: true, status: true } });
  if (!user || user.status !== "ACTIVE") return failOrder(order, "deletion");
  const domain = await prisma.domain.findFirst({ where: { id: order.domainId, userId: order.userId } });
  if (!domain || (domain.status !== "VERIFIED" && domain.status !== "EXPIRED")) return failOrder(order, "domain");
  if (domain.status === "EXPIRED" || (domain.expiresAt && domain.expiresAt.getTime() <= Date.now())) return failOrder(order, "expired");
  const holds = await holdIndex();
  const hold = holds.users.get(order.userId) ?? holds.hosts.get(holdHost(domain.hostname)) ?? null;
  if (hold) {
    await audit({
      actor: "system",
      action: "run.queue.refused",
      target: `user:${order.userId}`,
      userId: order.userId,
      meta: { reason: holds.users.has(order.userId) ? "account-hold" : "host-hold", flagId: hold, host: domain.hostname, tier: order.tier, orderId: order.id },
      ip: null,
      userAgent: null,
    }).catch((error: unknown) => console.error("[test-orders] refusal was not audited:", error instanceof Error ? error.message : error));
    return failOrder(order, "hold");
  }
  if (!(await reportKeyFor(order.userId))) return failOrder(order, "key");
  const authorization = readAuthorization(order.authorization);
  if (!authorization) return failOrder(order, "error", "the order holds no readable authorization");

  let run: Run;
  try {
    run = await queueTestRun({
      userId: order.userId,
      accountEmail: user.email,
      domain: { id: domain.id, hostname: domain.hostname },
      tier: order.tier,
      authorization,
      premium: order.premium,
      language: order.language,
      reportContext: order.reportContext,
      orderId: order.id,
    });
  } catch (error) {
    if (isWalletError(error)) {
      if (error.code === "ORDER_CLOSED" || error.code === "ORDER_NOT_FOUND") return stateOf(await prisma.testOrder.findUnique({ where: { id: order.id } }));
      const reason: OrderFailure | null =
        error.code === "INSUFFICIENT_BALANCE"
          ? "balance"
          : error.code === "DOMAIN_EXPIRED"
            ? "expired"
            : error.code === "DOMAIN_NOT_VERIFIED" || error.code === "TARGET_MISMATCH"
              ? "domain"
              : error.code === "ACCOUNT_CLOSING"
                ? "deletion"
                : null;
      if (reason) return failOrder(order, reason);
    }
    throw error;
  }
  console.log(`[test-orders] order ${order.id} queued run ${run.id} (${source})`);
  await tellQueued({ userId: order.userId, runId: run.id, host: run.host, paidCents: order.priceCents });
  return { status: "queued", runId: run.id, reason: null };
}

/**
 * Part of the credits job: orders whose payment is in but whose run was never queued, because the webhook
 * and the return page both did not get that far. Older than a minute, so a webhook that is busy with it is
 * left alone (fulfilOrder is safe next to it anyway).
 */
export async function fulfilPaidOrders(limit = 25): Promise<{ checked: number; queued: number; failed: number; errors: number }> {
  const summary = { checked: 0, queued: 0, failed: 0, errors: 0 };
  const waiting = await prisma.testOrder.findMany({
    where: { status: "pending", runId: null, createdAt: { lt: new Date(Date.now() - 60_000) } },
    orderBy: { createdAt: "asc" },
    take: Math.max(1, Math.min(200, limit * 4)),
    select: { id: true, paymentId: true },
  });
  if (!waiting.length) return summary;
  const paid = new Set(
    (await prisma.payment.findMany({ where: { id: { in: waiting.map((order) => order.paymentId) }, status: { in: ["PAID", "REFUNDED"] } }, select: { id: true } })).map(
      (payment) => payment.id,
    ),
  );
  for (const order of waiting.filter((entry) => paid.has(entry.paymentId)).slice(0, limit)) {
    summary.checked += 1;
    try {
      const state = await fulfilOrder(order.id, "job");
      if (state.status === "queued") summary.queued += 1;
      else if (state.status === "failed") summary.failed += 1;
    } catch (error) {
      summary.errors += 1;
      console.error(`[test-orders] could not queue order ${order.id}: ${error instanceof Error ? error.message : error}`);
    }
  }
  return summary;
}

// ------------------------------------------------------------------ checkout

/** A second press on "Pay and start" within this time goes back to the checkout of the first press. */
const ORDER_REUSE_MS = 10 * 60 * 1000;

export type StartedOrder =
  | { kind: "checkout"; url: string; orderId: string }
  | { kind: "order"; orderId: string }
  | { kind: "unavailable" };

/**
 * Pay for one test: the order and its payment, then the checkout for exactly the package price. Returns where
 * to send the customer: the checkout, or the page of the order (the local dev provider credits at once). The
 * same test of the same customer asked again within ten minutes goes back to its checkout while that is open,
 * so a double click never opens two checkouts. Throws a WalletError (ACCOUNT_CLOSING) or what Stripe throws.
 */
export async function startTestOrder(input: {
  userId: string;
  domain: { id: string; hostname: string };
  tier: PackageTier;
  authorization: TestAuthorization;
  /** The premium-agent variant; the price and the provider model come from the package table. */
  premium?: boolean;
  /** The language of the report (src/lib/report-languages.ts). */
  language?: string;
  /** The context the customer took out of their previous report in the browser; null: start without one. */
  reportContext?: Prisma.InputJsonValue | null;
  /** The language of the site, for the payment page and the invoice. */
  locale: Locale;
}): Promise<StartedOrder> {
  const provider = paymentProvider();
  const sold = packageForTier(input.tier);
  if (provider === "none" || !sold) return { kind: "unavailable" };
  const premium = input.premium === true;
  const premiumOption = premium ? premiumForTier(input.tier) : null;
  if (premium && !premiumOption) return { kind: "unavailable" };
  const priceCents = priceForTier(input.tier, premium);
  if (provider === "stripe") {
    const recent = await prisma.testOrder.findFirst({
      where: {
        userId: input.userId,
        domainId: input.domain.id,
        tier: input.tier,
        premium,
        status: "pending",
        runId: null,
        priceCents,
        createdAt: { gte: new Date(Date.now() - ORDER_REUSE_MS) },
      },
      orderBy: { createdAt: "desc" },
    });
    if (recent) {
      const open = await openCheckoutUrlFor(recent.paymentId);
      if (open) {
        // The same test, perhaps with its report in another language or another context by now: the last choice counts.
        await prisma.testOrder.updateMany({
          where: { id: recent.id, runId: null },
          data: {
            language: reportLanguage(input.language),
            priorContext: Boolean(input.reportContext),
            reportContext: input.reportContext === undefined || input.reportContext === null ? Prisma.DbNull : input.reportContext,
          },
        });
        return { kind: "checkout", url: open, orderId: recent.id };
      }
    }
  }
  const { payment, order } = await openTestOrder({
    userId: input.userId,
    provider,
    cents: priceCents,
    domainId: input.domain.id,
    host: input.domain.hostname,
    tier: input.tier,
    premium,
    language: input.language,
    reportContext: input.reportContext,
    authorization: input.authorization,
  });
  if (provider === "dev") {
    // The local payment provider: no money involved, the payment is credited at once and the test queued.
    await creditPayment({ paymentId: payment.id, raw: { mode: "local" } });
    await fulfilOrder(order.id, "dev");
    return { kind: "order", orderId: order.id };
  }
  const { t } = i18nFor(input.locale, "packages");
  const host = input.domain.hostname;
  const url = await createStripeTestCheckout({
    userId: input.userId,
    payment,
    test: {
      orderId: order.id,
      label: `${t("testLabel", { test: t(`${input.tier}.testName`), host })}${premium ? " (Elite)" : ""}`,
      packageName: `${t(`${input.tier}.name`)}${premium ? " Elite" : ""}`,
      host,
    },
    locale: input.locale,
  });
  return { kind: "checkout", url, orderId: order.id };
}
