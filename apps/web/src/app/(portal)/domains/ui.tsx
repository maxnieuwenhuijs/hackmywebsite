import type { ReactNode } from "react";
import { Icon } from "@/components/icon";
import type { DomainState } from "@/lib/verification";

export type ChipState = DomainState | "review" | "rejected" | "removed";

const STATE: Record<ChipState, { label: string; dot: string }> = {
  verified: { label: "Verified", dot: "bg-emerald-500" },
  pending: { label: "Not verified", dot: "bg-amber-400" },
  review: { label: "In review", dot: "bg-blue-500" },
  rejected: { label: "Rejected", dot: "bg-slate-400" },
  expired: { label: "Expired", dot: "bg-slate-400" },
  revoked: { label: "Withdrawn", dot: "bg-red-500" },
  // Staff only: the customer took the domain out of the account. The customer no longer sees it.
  removed: { label: "Removed", dot: "bg-slate-400" },
};

/** Status as a neutral chip with a small coloured dot. */
export function StateChip({ state, label }: { state: ChipState; label?: string }) {
  const tone = STATE[state];
  return (
    <span data-state={state} className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[2px] border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700">
      <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} />
      {label ?? tone.label}
    </span>
  );
}

/** A calm one-line message after an action. */
export function Flash({ tone, children }: { tone: "ok" | "error" | "info"; children: ReactNode }) {
  const icon = tone === "ok" ? "check_circle" : tone === "error" ? "error" : "info";
  const colour = tone === "ok" ? "text-emerald-600" : tone === "error" ? "text-red-600" : "text-blue-700";
  return (
    <div role={tone === "error" ? "alert" : "status"} data-flash={tone} className="mt-6 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-700">
      <Icon name={icon} size={18} className={`mt-0.5 ${colour}`} />
      <p>{children}</p>
    </div>
  );
}

export function Label({ children, htmlFor }: { children: ReactNode; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="text-xs font-medium text-slate-700">
      {children}
    </label>
  );
}

export const INPUT = "mt-1.5 w-full rounded-[2px] border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-blue-700";

/** Something the customer must copy exactly. */
export function CopyValue({ children, testId }: { children: string; testId?: string }) {
  return (
    <pre data-testid={testId} className="mt-2 overflow-x-auto rounded-[2px] border border-slate-200 bg-slate-50 px-3 py-2.5 font-mono text-xs leading-5 text-slate-800">
      {children}
    </pre>
  );
}

export function formatMoment(date: Date, intl = "en-GB") {
  return `${date.toLocaleString(intl, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`;
}
