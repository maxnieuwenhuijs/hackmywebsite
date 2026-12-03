import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { packageForTier, testLabel } from "@/lib/packages";
import { formatEur } from "@/lib/pricing";
import { checkRateLimit } from "@/lib/rate-limit";
import { cancelStripeCheckout, resyncStripePayment } from "@/lib/stripe-payments";
import { fulfilOrder, orderFailureSentence } from "@/lib/test-orders";
import { Icon } from "@/components/icon";

export const dynamic = "force-dynamic";

const MAX_CONFIRM_ATTEMPTS = 10;

function rawObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function Notice({ tone, children }: { tone: "ok" | "wait" | "problem" | "info"; children: React.ReactNode }) {
  const dot = tone === "ok" ? "bg-emerald-500" : tone === "wait" ? "bg-amber-400" : tone === "problem" ? "bg-red-500" : "bg-blue-500";
  return (
    <div className="mt-6 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white p-5 text-sm leading-6 text-slate-700" role="status">
      <span className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
      <div>{children}</div>
    </div>
  );
}

/**
 * Where Stripe sends the customer back after paying for one test (src/lib/test-orders.ts). The page never
 * trusts the address: it reads the order and its payment. When the webhook has not arrived yet it asks Stripe
 * itself, and a paid order is queued from here, once, whichever of the two comes first. Once the run exists the
 * customer goes to its page.
 */
export default async function OrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ checkout?: string; attempt?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  const find = () => prisma.testOrder.findFirst({ where: { id, userId: user.id } });
  let order = await find();
  if (!order) notFound();
  let payment = await prisma.payment.findUnique({ where: { id: order.paymentId } });

  // Looking at this page may ask the payment provider about one's own order. That is bounded, so
  // reloading the address cannot be used to hammer the provider.
  const mayAskProvider = () => checkRateLimit({ key: `order-provider:${user.id}`, limit: 40, windowMs: 10 * 60 * 1000 }).allowed;
  const askable = order.status === "pending" && payment?.status === "PENDING" && payment.provider === "stripe";
  if (askable && query.checkout === "cancelled" && mayAskProvider()) {
    // Back without paying: the session is closed at Stripe so it cannot be paid later, and the order with it.
    // When Stripe says it was paid after all, it is credited and the test queued instead.
    await cancelStripeCheckout({ paymentId: payment!.id, userId: user.id }).catch(() => "unchanged" as const);
  } else if (askable && query.checkout !== "cancelled" && mayAskProvider()) {
    // Back before the webhook: ask Stripe once per page view. A paid session is credited and its test queued.
    await resyncStripePayment(payment!.id).catch(() => undefined);
  }

  order = (await find()) ?? order;
  payment = await prisma.payment.findUnique({ where: { id: order.paymentId } });
  if (order.status === "pending" && !order.runId && (payment?.status === "PAID" || payment?.status === "REFUNDED")) {
    // Paid, and nobody queued the test yet (the webhook is late or failed half way): queue it from here.
    await fulfilOrder(order.id, "return").catch((error: unknown) => console.error("[orders] queueing from the return page failed:", error instanceof Error ? error.message : error));
    order = (await find()) ?? order;
  }
  if (order.runId) redirect(`/assessments/${order.runId}`);

  const sold = packageForTier(order.tier);
  const label = sold ? testLabel(sold, order.host) : order.host;
  const price = formatEur(order.priceCents);
  const checkoutUrl = payment?.status === "PENDING" ? rawObject(payment.raw).checkoutUrl : null;
  const attempt = Math.max(1, Math.min(MAX_CONFIRM_ATTEMPTS, Number(query.attempt) || 1));
  const paid = payment?.status === "PAID" || payment?.status === "REFUNDED";
  const waitingForProvider = order.status === "pending" && payment?.status === "PENDING" && query.checkout !== "cancelled";
  const refreshTo =
    order.status === "pending" && (paid || waitingForProvider) && attempt < MAX_CONFIRM_ATTEMPTS
      ? `/orders/${encodeURIComponent(order.id)}?checkout=success&attempt=${attempt + 1}`
      : null;

  return (
    <div data-order={order.status}>
      {refreshTo ? <meta httpEquiv="refresh" content={`4;url=${refreshTo}`} /> : null}
      <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900" href="/assessments">
        <Icon name="arrow_back" size={15} /> All assessments
      </Link>
      <p className="mt-3 text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Order</p>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">{label}</h1>
      <p className="mt-1 text-sm text-slate-500">
        {price}, excluding VAT · ordered {order.createdAt.toLocaleString("en-GB")}
      </p>

      {order.status === "failed" ? (
        <Notice tone="problem">
          <p className="font-medium text-slate-900">The test could not start.</p>
          <p className="mt-1">
            Your payment of {price} is on your balance. {orderFailureSentence(order.failReason)} When that is resolved, start
            the test again from New assessment: it then starts from your balance and you do not pay again.
          </p>
          <Link className="mt-3 inline-flex items-center gap-2 font-medium text-blue-700 hover:underline" href="/assessments/new">
            New assessment <Icon name="arrow_forward" size={15} />
          </Link>
        </Notice>
      ) : order.status === "cancelled" ? (
        <Notice tone="info">
          <p className="font-medium text-slate-900">Checkout cancelled. Nothing was charged.</p>
          <p className="mt-1">No test was queued. You can choose a package again whenever you like.</p>
          <Link className="mt-3 inline-flex items-center gap-2 font-medium text-blue-700 hover:underline" href="/assessments/new">
            New assessment <Icon name="arrow_forward" size={15} />
          </Link>
        </Notice>
      ) : paid ? (
        <Notice tone="wait">
          <p className="font-medium text-slate-900">Your payment of {price} is in. The test is being queued.</p>
          <p className="mt-1">
            {refreshTo
              ? "This page refreshes by itself and takes you to the run as soon as it is queued."
              : "This takes longer than it should. You get a notification as soon as the test is queued, and the payment is safe on your balance meanwhile."}
          </p>
        </Notice>
      ) : waitingForProvider ? (
        <Notice tone="wait">
          {attempt < MAX_CONFIRM_ATTEMPTS ? (
            <p>Confirming your payment with the payment provider. This page refreshes by itself.</p>
          ) : (
            <p>
              We are still waiting for the payment provider to confirm this payment. You get a notification as soon as the test is
              queued. Nothing is charged before the payment is confirmed.
            </p>
          )}
          {typeof checkoutUrl === "string" ? (
            <a className="mt-3 inline-flex items-center gap-2 font-medium text-blue-700 hover:underline" href={checkoutUrl}>
              Finish payment <Icon name="arrow_forward" size={15} />
            </a>
          ) : null}
        </Notice>
      ) : (
        <Notice tone="info">
          <p>This order is not paid yet. Nothing was charged.</p>
          {typeof checkoutUrl === "string" ? (
            <a className="mt-3 inline-flex items-center gap-2 font-medium text-blue-700 hover:underline" href={checkoutUrl}>
              Finish payment <Icon name="arrow_forward" size={15} />
            </a>
          ) : null}
        </Notice>
      )}
    </div>
  );
}
