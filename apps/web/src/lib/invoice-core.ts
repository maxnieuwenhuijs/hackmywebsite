// Invoices and credit notes without Stripe (scenario S3f of docs/SIMULATION-OPEN-DECISIONS.md).
//
// Stripe Tax computes the VAT and Stripe issues, numbers and keeps the invoices and credit notes. This
// file only decides what of such a document the portal records, how its VAT is put into words, which
// addresses a PDF may be fetched from, and how an amount on the card relates to the wallet's amount,
// which never includes VAT. Nothing here computes tax.
//
// Pure, without imports: the unit tests load this file directly (tests/unit/money-invoice-core.test.mjs).

/** How Stripe Tax treated the VAT of an invoice. */
export type TaxTreatment = "vat" | "reverse_charge" | "none";

type TaxLike = { amount?: number | null; taxability_reason?: string | null };
type IdLike = string | { id?: string | null } | null | undefined;

/** The parts of a Stripe invoice the portal reads. A real invoice and the test stand-in both fit. */
export type InvoiceLike = {
  id: string;
  number?: string | null;
  status?: string | null;
  currency?: string | null;
  subtotal?: number | null;
  subtotal_excluding_tax?: number | null;
  total?: number | null;
  total_excluding_tax?: number | null;
  total_taxes?: TaxLike[] | null;
  customer?: IdLike;
  customer_name?: string | null;
  customer_address?: { country?: string | null } | null;
  customer_tax_ids?: Array<{ type?: string | null; value?: string | null }> | null;
  hosted_invoice_url?: string | null;
  invoice_pdf?: string | null;
  lines?: { data?: Array<{ id?: string | null }> | null } | null;
  status_transitions?: { finalized_at?: number | null } | null;
  created?: number | null;
  metadata?: Record<string, string> | null;
};

/** The parts of a Stripe credit note the portal reads. */
export type CreditNoteLike = {
  id: string;
  number?: string | null;
  status?: string | null;
  currency?: string | null;
  invoice?: IdLike;
  subtotal?: number | null;
  subtotal_excluding_tax?: number | null;
  total?: number | null;
  total_excluding_tax?: number | null;
  total_taxes?: TaxLike[] | null;
  refunds?: Array<{ amount_refunded?: number | null; refund?: IdLike }> | null;
  pdf?: string | null;
  created?: number | null;
  effective_at?: number | null;
  metadata?: Record<string, string> | null;
};

/** The id of a Stripe reference, which is either the id or the expanded object. */
export function idOf(value: IdLike): string | null {
  if (typeof value === "string" && value) return value;
  if (value && typeof value === "object" && typeof value.id === "string" && value.id) return value.id;
  return null;
}

function whole(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;
}

/** The VAT on a document: the sum of its tax lines, else what the total has above the amount without tax. */
export function taxCentsOf(taxes: TaxLike[] | null | undefined, totalCents: number, subtotalCents: number): number {
  const amounts = (taxes ?? []).map((tax) => whole(tax.amount)).filter((amount): amount is number => amount !== null);
  return amounts.length ? amounts.reduce((sum, amount) => sum + amount, 0) : Math.max(0, totalCents - subtotalCents);
}

/** VAT charged, reverse charged (an EU business with a VAT number) or none at all (for example outside the EU). */
export function taxTreatmentOf(taxes: TaxLike[] | null | undefined, taxCents: number): TaxTreatment {
  if (taxCents > 0) return "vat";
  return (taxes ?? []).some((tax) => tax.taxability_reason === "reverse_charge") ? "reverse_charge" : "none";
}

/** An invoice is issued once Stripe finalized it: it has a number then. A draft or a void invoice is not recorded. */
const ISSUED_STATES = ["open", "paid", "uncollectible"];

export type InvoiceRecord = {
  ready: boolean;
  number: string;
  status: string;
  currency: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  taxTreatment: TaxTreatment;
  customerId: string | null;
  customerName: string | null;
  customerCountry: string | null;
  customerTaxId: string | null;
  lineItemId: string | null;
  hostedUrl: string | null;
  pdfUrl: string | null;
  issuedAt: Date;
};

/** What the portal records of a Stripe invoice. `ready` is false while Stripe has not issued it. */
export function invoiceRecord(invoice: InvoiceLike): InvoiceRecord {
  const totalCents = whole(invoice.total) ?? 0;
  const subtotalCents = whole(invoice.total_excluding_tax) ?? whole(invoice.subtotal_excluding_tax) ?? whole(invoice.subtotal) ?? totalCents;
  const taxCents = taxCentsOf(invoice.total_taxes, totalCents, subtotalCents);
  const number = (invoice.number || "").trim();
  const status = (invoice.status || "").trim();
  const issued = whole(invoice.status_transitions?.finalized_at) ?? whole(invoice.created);
  const taxId = (invoice.customer_tax_ids ?? []).find((entry) => typeof entry.value === "string" && entry.value.trim());
  return {
    ready: Boolean(number) && ISSUED_STATES.includes(status),
    number,
    status,
    currency: (invoice.currency || "eur").toLowerCase(),
    subtotalCents,
    taxCents,
    totalCents,
    taxTreatment: taxTreatmentOf(invoice.total_taxes, taxCents),
    customerId: idOf(invoice.customer),
    customerName: invoice.customer_name?.trim() || null,
    customerCountry: invoice.customer_address?.country?.trim().toUpperCase() || null,
    customerTaxId: taxId?.value?.trim() || null,
    lineItemId: (invoice.lines?.data ?? []).map((line) => line.id).find((value): value is string => typeof value === "string" && value !== "") ?? null,
    hostedUrl: invoice.hosted_invoice_url || null,
    pdfUrl: invoice.invoice_pdf || null,
    issuedAt: issued !== null ? new Date(issued * 1000) : new Date(),
  };
}

export type CreditNoteRecord = {
  number: string;
  status: string;
  currency: string;
  stripeInvoiceId: string | null;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  refundCents: number;
  stripeRefundId: string | null;
  pdfUrl: string | null;
  issuedAt: Date;
};

/** What the portal records of a Stripe credit note. */
export function creditNoteRecord(note: CreditNoteLike): CreditNoteRecord {
  const totalCents = whole(note.total) ?? 0;
  const subtotalCents = whole(note.total_excluding_tax) ?? whole(note.subtotal_excluding_tax) ?? whole(note.subtotal) ?? totalCents;
  const refunds = note.refunds ?? [];
  const issued = whole(note.effective_at) ?? whole(note.created);
  return {
    number: (note.number || "").trim(),
    status: (note.status || "issued").trim(),
    currency: (note.currency || "eur").toLowerCase(),
    stripeInvoiceId: idOf(note.invoice),
    subtotalCents,
    taxCents: taxCentsOf(note.total_taxes, totalCents, subtotalCents),
    totalCents,
    refundCents: refunds.reduce((sum, refund) => sum + (whole(refund.amount_refunded) ?? 0), 0),
    stripeRefundId: refunds.map((refund) => idOf(refund.refund)).find((value): value is string => value !== null) ?? null,
    pdfUrl: note.pdf || null,
    issuedAt: issued !== null ? new Date(issued * 1000) : new Date(),
  };
}

/**
 * What the card was charged for a top-up of `netCents`: the first known figure that is at least the
 * top-up itself (the invoice total, the session total of Stripe), else the top-up. VAT only adds.
 */
export function chargedCents(netCents: number, candidates: Array<number | null | undefined>): number {
  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isInteger(candidate) && candidate >= netCents) return candidate;
  }
  return netCents;
}

/**
 * The part of an amount on the card that is wallet credit. A top-up of €100.00 charged €121.00 with VAT:
 * €48.40 back on the card is €40.00 of credit. Rounded to the cent, never below 0 or above the top-up.
 */
export function walletShareOfCard(cardCents: number, netCents: number, grossCents: number): number {
  const card = Math.max(0, Math.round(cardCents));
  if (!(grossCents > 0) || grossCents <= netCents) return Math.min(card, netCents);
  return Math.max(0, Math.min(netCents, Math.round((card * netCents) / grossCents)));
}

/** "€1,234.50", as formatEur in pricing.ts writes it (this file has no imports). */
function eur(cents: number): string {
  const [whole, fraction] = (Math.abs(Math.round(cents)) / 100).toFixed(2).split(".");
  return `${cents < 0 ? "-" : ""}€${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction}`;
}

/**
 * The VAT of an invoice or credit note in a few calm words: "€100.00 plus €21.00 VAT".
 * Pass `i18n` (t scoped to tax, eur from the locale's formatters) for another language; English by default.
 */
export function describeTax(
  document: { taxTreatment: string; subtotalCents: number; taxCents: number },
  i18n?: { t: (key: string, values?: Record<string, string>) => string; eur: (cents: number) => string },
): string {
  const money = i18n ? i18n.eur : eur;
  const kind = document.taxTreatment === "vat" || document.taxCents > 0 ? "vat" : document.taxTreatment === "reverse_charge" ? "reverseCharge" : "none";
  if (i18n) return i18n.t(kind, { subtotal: money(document.subtotalCents), tax: money(document.taxCents) });
  if (kind === "vat") return `${eur(document.subtotalCents)} plus ${eur(document.taxCents)} VAT`;
  if (kind === "reverseCharge") return `${eur(document.subtotalCents)}, VAT reverse charged`;
  return `${eur(document.subtotalCents)}, no VAT charged`;
}

export type LocalStandIn = { protocol: "http" | "https"; host: string; port: string };

function parsed(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return url.username || url.password ? null : url;
  } catch {
    return null;
  }
}

function isStandIn(url: URL, standIn: LocalStandIn | null): boolean {
  if (!standIn) return false;
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return url.protocol === `${standIn.protocol}:` && url.hostname.toLowerCase() === standIn.host.toLowerCase() && port === standIn.port;
}

/**
 * Whether the portal may fetch a document (an invoice or credit note PDF) from this address, as Stripe's
 * API gave it: Stripe's own hosts over https, or the local stand-in that STRIPE_API_BASE names on a test
 * stack (see stripeApiBase in stripe-core.ts, which allows that only for a test key on a local deployment).
 */
export function documentAddressAllowed(raw: string, standIn: LocalStandIn | null): boolean {
  const url = parsed(raw);
  if (!url) return false;
  const host = url.hostname.toLowerCase();
  if (url.protocol === "https:" && (host === "stripe.com" || host.endsWith(".stripe.com"))) return true;
  return isStandIn(url, standIn);
}

/**
 * Whether a redirect from such an address may be followed: wherever Stripe sends it (its file storage may
 * sit on another host), but over https only, or within the local stand-in.
 */
export function documentRedirectAllowed(raw: string, standIn: LocalStandIn | null): boolean {
  const url = parsed(raw);
  if (!url) return false;
  return url.protocol === "https:" || isStandIn(url, standIn);
}
