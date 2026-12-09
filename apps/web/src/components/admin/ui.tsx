import Link from "next/link";
import { Icon } from "@/components/icon";
import { getT } from "@/i18n/server";

export { duration, hrefWith, humanize, pageFrom, utc, utcDate, utcInputValue } from "./ui-format";

// Building blocks for the operations console, in the same calm house style as the
// customer portal: white cards, small uppercase labels, neutral status chips with a
// coloured dot, and every time shown in UTC (abuse notices and worker logs are in UTC).

export const LABEL = "text-xs font-semibold uppercase tracking-[0.06em]";
export const CARD = "rounded-[2px] border border-slate-200 bg-white";
export const TABLE_HEAD = `border-b border-slate-200 bg-slate-50 ${LABEL} text-slate-500`;
export const INPUT =
  "w-full rounded-[2px] border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none transition focus:border-blue-700";
export const FIELD_LABEL = "text-xs font-medium text-slate-700";
export const LINK = "text-blue-700 hover:underline";
/** The short explanation of a page, when it sits below the page's main action instead of in the header. */
export const LEAD = "mt-4 max-w-2xl text-sm leading-6 text-slate-500";

export type Tone = "neutral" | "good" | "busy" | "wait" | "bad";

const DOT: Record<Tone, string> = {
  neutral: "bg-slate-300",
  good: "bg-emerald-500",
  busy: "bg-blue-500",
  wait: "bg-amber-500",
  bad: "bg-red-500",
};

/** Status as a neutral chip with a small coloured dot. */
export function StatusChip({ tone = "neutral", children }: { tone?: Tone; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-[2px] border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700">
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT[tone]}`} aria-hidden="true" />
      {children}
    </span>
  );
}

export function runTone(status: string): Tone {
  if (status === "RUNNING" || status === "REPORTING") return "busy";
  if (status === "QUEUED" || status === "PENDING_VERIFICATION") return "wait";
  if (status === "COMPLETE" || status === "PARTIAL") return "good";
  if (status === "FAILED" || status === "CANCELLED") return "bad";
  return "neutral";
}

export function domainTone(status: string): Tone {
  if (status === "VERIFIED") return "good";
  if (status === "PENDING") return "wait";
  if (status === "REVOKED") return "bad";
  return "neutral";
}

export function egressTone(status: string): Tone {
  if (status === "ACTIVE") return "good";
  if (status === "QUARANTINED") return "bad";
  if (status === "RESERVED") return "wait";
  return "neutral";
}

export function PageHeader({
  eyebrow,
  title,
  lead,
  children,
}: {
  eyebrow: string;
  title: string;
  lead?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      {/* min-w-0 and a title that may break anywhere: an account address as a title fits a phone. */}
      <div className="min-w-0">
        <p className={`${LABEL} text-blue-700`}>{eyebrow}</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900 [overflow-wrap:anywhere]">{title}</h1>
        {lead ? <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">{lead}</p> : null}
      </div>
      {children ? <div className="flex flex-wrap items-center gap-3 print:hidden">{children}</div> : null}
    </div>
  );
}

/**
 * Result of the last action: one quiet line, not an alarm. `inStep` is for a notice
 * that sits at the top of a section instead of under the page header.
 */
export function Notice({ kind, children, inStep = false }: { kind: "ok" | "error"; children: React.ReactNode; inStep?: boolean }) {
  return (
    <div
      role={kind === "error" ? "alert" : "status"}
      data-notice={kind}
      className={`${inStep ? "mb-5" : "mt-6"} flex items-start gap-3 ${CARD} px-4 py-3 text-sm text-slate-700 print:hidden`}
    >
      <Icon name={kind === "ok" ? "check_circle" : "error"} size={18} className={`shrink-0 ${kind === "ok" ? "text-emerald-600" : "text-red-600"}`} />
      <p>{children}</p>
    </div>
  );
}

/** Show the message that belongs to ?ok=<code> or ?error=<code>. Unknown codes show nothing. */
export function FlashFromParams({
  params,
  ok,
  error,
  inStep = false,
}: {
  params: { ok?: string; error?: string };
  ok: Record<string, string>;
  error: Record<string, string>;
  inStep?: boolean;
}) {
  // Object.hasOwn: a code like "constructor" must not find something inherited.
  if (params.error && Object.hasOwn(error, params.error)) {
    return (
      <Notice kind="error" inStep={inStep}>
        {error[params.error]}
      </Notice>
    );
  }
  if (params.ok && Object.hasOwn(ok, params.ok)) {
    return (
      <Notice kind="ok" inStep={inStep}>
        {ok[params.ok]}
      </Notice>
    );
  }
  return null;
}

export function Stat({
  label,
  id,
  value,
  note,
  href,
  icon,
}: {
  label: string;
  /** The stable data-stat name, in English, when the label is translated. Defaults to the label. */
  id?: string;
  value: React.ReactNode;
  note?: React.ReactNode;
  href?: string;
  icon?: string;
}) {
  const body = (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className={`${LABEL} text-slate-500`}>{label}</p>
        {icon ? <Icon name={icon} size={17} className="text-slate-400" /> : null}
      </div>
      <p className="mt-3 text-2xl font-semibold tracking-tight text-slate-900" data-stat-value="">
        {value}
      </p>
      {note ? (
        <p className="mt-1 text-xs text-slate-500" data-stat-note="">
          {note}
        </p>
      ) : null}
    </>
  );
  if (href) {
    return (
      <Link href={href} className={`${CARD} block p-5 transition hover:border-slate-400`} data-stat={id ?? label}>
        {body}
      </Link>
    );
  }
  return (
    <div className={`${CARD} p-5`} data-stat={id ?? label}>
      {body}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  text,
  children,
}: {
  icon: string;
  title: string;
  text?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="px-6 py-14 text-center">
      <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-[2px] border border-slate-200 text-slate-400">
        <Icon name={icon} size={22} />
      </span>
      <p className="mt-4 text-sm font-medium text-slate-900">{title}</p>
      {text ? <p className="mx-auto mt-1 max-w-md text-sm leading-6 text-slate-500">{text}</p> : null}
      {children ? <div className="mt-5 flex flex-wrap justify-center gap-3">{children}</div> : null}
    </div>
  );
}

/** Previous / next for a paged table. `hrefFor(page)` builds the link, keeping the filters. `noun` is translated by the caller. */
export async function Pager({
  page,
  pageSize,
  total,
  noun,
  hrefFor,
}: {
  page: number;
  pageSize: number;
  total: number;
  noun: string;
  hrefFor: (page: number) => string;
}) {
  // An empty table already says so in its own words.
  if (total === 0) return null;
  const t = await getT("admin.common");
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  const button = "inline-flex items-center gap-1 rounded-[2px] border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:border-slate-500";
  const disabled = "inline-flex items-center gap-1 rounded-[2px] border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-400";
  return (
    <nav className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-slate-500 print:hidden" aria-label={t("pager.label")}>
      <p>
        {t("pager.range", { first: String(first), last: String(last), total: String(total), noun })}
        {pages > 1 ? t("pager.page", { page: String(page), pages: String(pages) }) : ""}
      </p>
      {pages > 1 ? (
        <div className="flex gap-2">
          {page > 1 ? (
            <Link className={button} href={hrefFor(page - 1)} rel="prev">
              <Icon name="arrow_back" size={15} />
              {t("pager.previous")}
            </Link>
          ) : (
            <span className={disabled}>
              <Icon name="arrow_back" size={15} />
              {t("pager.previous")}
            </span>
          )}
          {page < pages ? (
            <Link className={button} href={hrefFor(page + 1)} rel="next">
              {t("pager.next")}
              <Icon name="arrow_forward" size={15} />
            </Link>
          ) : (
            <span className={disabled}>
              {t("pager.next")}
              <Icon name="arrow_forward" size={15} />
            </span>
          )}
        </div>
      ) : null}
    </nav>
  );
}

/** A reason plus an explicit tick: the two-step confirmation for containment actions. */
export async function ConfirmFields({
  reasonLabel,
  reasonHint,
  confirmLabel,
  reasonName = "reason",
  defaultReason,
  reasonMaxLength = 1000,
}: {
  reasonLabel?: string;
  reasonHint?: string;
  confirmLabel: string;
  reasonName?: string;
  defaultReason?: string;
  reasonMaxLength?: number;
}) {
  const t = await getT("admin.common");
  return (
    <>
      <label className="block">
        <span className={FIELD_LABEL}>{reasonLabel ?? t("reason")}</span>
        <textarea
          name={reasonName}
          required
          minLength={10}
          maxLength={reasonMaxLength}
          rows={2}
          defaultValue={defaultReason}
          placeholder={reasonHint}
          className={`${INPUT} mt-1.5`}
        />
      </label>
      <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
        <input type="checkbox" name="confirm" required className="mt-0.5" />
        <span>{confirmLabel}</span>
      </label>
    </>
  );
}

/** One short help or status line, with an icon in front. */
export function HelpLine({ icon = "info", className = "", children }: { icon?: string; className?: string; children: React.ReactNode }) {
  return (
    <p className={`flex items-start gap-1.5 text-xs leading-5 text-slate-500 ${className}`}>
      <Icon name={icon} size={15} className="mt-0.5 shrink-0 text-slate-400" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/**
 * A longer explanation behind a small toggle, closed until someone opens it. The text stays in
 * the page, so the browser's find and the tests still see it.
 */
export async function MoreInfo({ summary, className = "", children }: { summary?: string; className?: string; children: React.ReactNode }) {
  const t = await getT("admin.common");
  return (
    <details className={`text-xs leading-5 text-slate-500 ${className}`}>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 font-medium text-blue-700 hover:underline [&::-webkit-details-marker]:hidden">
        <Icon name="info" size={15} />
        {summary ?? t("moreInfo")}
      </summary>
      <div className="mt-2 max-w-3xl space-y-1.5">{children}</div>
    </details>
  );
}
