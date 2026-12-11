// How a ledger row and a payment are described to the customer.
// Pure, without imports: the unit tests load this file directly.

type Meta = Record<string, unknown>;

function asMeta(value: unknown): Meta {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Meta) : {};
}

/** "€1,234.50", as formatEur in pricing.ts writes it (this file has no imports). */
function eur(cents: number): string {
  const [whole, fraction] = (Math.abs(Math.round(cents)) / 100).toFixed(2).split(".");
  return `${cents < 0 ? "-" : ""}€${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction}`;
}

/**
 * Optional translation hooks (src/i18n): a translator scoped to portal.wallet.ledger, the amount
 * formatter, the Intl locale, and what turns the English name of a test ("Pentest of example.com") into
 * the reader's language. Without them the English text below is returned, as the unit tests expect.
 */
export type LedgerI18n = {
  t: (key: string, values?: Record<string, string | number>) => string;
  eur?: (cents: number) => string;
  intl?: string;
  test?: (stored: string) => string;
};

function say(i18n: LedgerI18n | undefined, key: string, english: string, values?: Record<string, string | number>): string {
  return i18n ? i18n.t(key, values) : english;
}

/** One sentence for a ledger row. The row itself also shows its kind, date, run and amount. */
export function describeLedgerEntry(entry: { kind: string; amountCents: number; meta?: unknown }, i18n?: LedgerI18n): string {
  const meta = asMeta(entry.meta);
  switch (entry.kind) {
    case "TOPUP":
      // The payment of one test (test-orders.ts) names the test: "Payment for Pentest of example.com".
      if (typeof meta.test === "string" && meta.test) return say(i18n, "paymentFor", `Payment for ${meta.test}`, { test: i18n?.test ? i18n.test(meta.test) : meta.test });
      return meta.provider === "dev" ? say(i18n, "topupDev", "Top-up with the local dev provider") : say(i18n, "topup", "Top-up");
    case "HOLD":
      return say(i18n, "hold", "Price held for a run");
    case "RELEASE": {
      // Credit that came back at or past the end of its 42 days got a new date (wallet.ts, settleRun).
      const cents = typeof meta.graceCents === "number" ? meta.graceCents : 0;
      const until = typeof meta.graceUntil === "string" ? new Date(meta.graceUntil) : null;
      if (cents > 0 && until && !Number.isNaN(until.getTime())) {
        return say(i18n, "releaseGrace", `Hold released: ${eur(cents)} of it stays valid until ${until.toLocaleDateString("en-GB")}`, {
          amount: i18n?.eur ? i18n.eur(cents) : eur(cents),
          date: until.toLocaleDateString(i18n?.intl || "en-GB"),
        });
      }
      return say(i18n, "release", "Hold released");
    }
    case "CHARGE":
      return meta.status === "CANCELLED" ? say(i18n, "chargeStopped", "Charged for the work done before the run was stopped") : say(i18n, "charge", "Charged for the run");
    case "CLEAN_CREDIT":
      return say(i18n, "clean", "Clean result: charge credited back");
    case "EXPIRY":
      return say(i18n, "expiry", "Unused credit expired after 42 days");
    case "REFUND":
      if (meta.source === "dispute") return say(i18n, "refundDispute", "Taken out for a card dispute");
      if (meta.source === "provider") return say(i18n, "refundProvider", "Refunded to your card by the payment provider");
      // Only a card payment has a card to refund to.
      if (typeof meta.provider === "string" && meta.provider !== "stripe") return say(i18n, "refundRemoved", "Unused credit removed");
      return say(i18n, "refund", "Refunded to your card");
    case "ADJUSTMENT":
      if (meta.reason === "refund_failed") return say(i18n, "refundFailed", "Refund could not be sent: credit returned");
      if (meta.reason === "dispute_won") return say(i18n, "disputeWon", "Card dispute closed in your favour: credit returned");
      return typeof meta.reason === "string" && meta.reason
        ? say(i18n, "adjustmentReason", `Adjustment by support: ${meta.reason}`, { reason: meta.reason })
        : say(i18n, "adjustment", "Adjustment by support");
    default:
      return entry.kind.replaceAll("_", " ").toLowerCase();
  }
}

export type StatusTone = "green" | "amber" | "slate" | "red";

/** Label and dot colour for a payment in the history. `refundedCents` is what already went back to the card. */
export function describePayment(payment: { status: string; amountCents: number; raw?: unknown }, refundedCents = 0, i18n?: LedgerI18n): { label: string; tone: StatusTone } {
  const raw = asMeta(payment.raw);
  const l = (key: string, english: string) => say(i18n, `payment.${key}`, english);
  if (payment.status === "PAID") {
    return refundedCents > 0 ? { label: l("partlyRefunded", "Paid, partly refunded"), tone: "green" } : { label: l("paid", "Paid"), tone: "green" };
  }
  if (payment.status === "REFUNDED") return { label: l("refunded", "Refunded"), tone: "slate" };
  if (payment.status === "PENDING") return { label: l("pending", "Not paid yet"), tone: "amber" };
  if (raw.reason === "cancelled_by_customer") return { label: l("cancelled", "Cancelled"), tone: "slate" };
  if (raw.reason === "checkout_expired") return { label: l("expired", "Expired, not paid"), tone: "slate" };
  return { label: l("notCompleted", "Not completed"), tone: "red" };
}
