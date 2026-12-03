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

/** One sentence for a ledger row. The row itself also shows its kind, date, run and amount. */
export function describeLedgerEntry(entry: { kind: string; amountCents: number; meta?: unknown }): string {
  const meta = asMeta(entry.meta);
  switch (entry.kind) {
    case "TOPUP":
      // The payment of one test (test-orders.ts) names the test: "Payment for Pentest of example.com".
      if (typeof meta.test === "string" && meta.test) return `Payment for ${meta.test}`;
      return meta.provider === "dev" ? "Top-up with the local dev provider" : "Top-up";
    case "HOLD":
      return "Price held for a run";
    case "RELEASE": {
      // Credit that came back at or past the end of its 42 days got a new date (wallet.ts, settleRun).
      const cents = typeof meta.graceCents === "number" ? meta.graceCents : 0;
      const until = typeof meta.graceUntil === "string" ? new Date(meta.graceUntil) : null;
      if (cents > 0 && until && !Number.isNaN(until.getTime())) {
        return `Hold released: ${eur(cents)} of it stays valid until ${until.toLocaleDateString("en-GB")}`;
      }
      return "Hold released";
    }
    case "CHARGE":
      return meta.status === "CANCELLED" ? "Charged for the work done before the run was stopped" : "Charged for the run";
    case "CLEAN_CREDIT":
      return "Clean result: charge credited back";
    case "EXPIRY":
      return "Unused credit expired after 42 days";
    case "REFUND":
      if (meta.source === "dispute") return "Taken out for a card dispute";
      if (meta.source === "provider") return "Refunded to your card by the payment provider";
      // Only a card payment has a card to refund to.
      if (typeof meta.provider === "string" && meta.provider !== "stripe") return "Unused credit removed";
      return "Refunded to your card";
    case "ADJUSTMENT":
      if (meta.reason === "refund_failed") return "Refund could not be sent: credit returned";
      if (meta.reason === "dispute_won") return "Card dispute closed in your favour: credit returned";
      return typeof meta.reason === "string" && meta.reason ? `Adjustment by support: ${meta.reason}` : "Adjustment by support";
    default:
      return entry.kind.replaceAll("_", " ").toLowerCase();
  }
}

export type StatusTone = "green" | "amber" | "slate" | "red";

/** Label and dot colour for a payment in the history. `refundedCents` is what already went back to the card. */
export function describePayment(payment: { status: string; amountCents: number; raw?: unknown }, refundedCents = 0): { label: string; tone: StatusTone } {
  const raw = asMeta(payment.raw);
  if (payment.status === "PAID") {
    return refundedCents > 0 ? { label: "Paid, partly refunded", tone: "green" } : { label: "Paid", tone: "green" };
  }
  if (payment.status === "REFUNDED") return { label: "Refunded", tone: "slate" };
  if (payment.status === "PENDING") return { label: "Not paid yet", tone: "amber" };
  if (raw.reason === "cancelled_by_customer") return { label: "Cancelled", tone: "slate" };
  if (raw.reason === "checkout_expired") return { label: "Expired, not paid", tone: "slate" };
  return { label: "Not completed", tone: "red" };
}
