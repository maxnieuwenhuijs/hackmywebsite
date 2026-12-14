import Link from "next/link";
import { REPORT_PERIODS, type Figures, type ReportPeriod } from "@/lib/origin-report";
import type { Formatters, Translate } from "@/i18n/translator";
import { hrefWith } from "./ui-format";

// What /admin/origins and /admin/analytics share: the period switch above the page, the four figures of a
// row (visits, new accounts, paying customers, what they paid) and the way a day is written.

/** 7, 30 or 90 days: one row above everything it scopes. 30 days is the page without a parameter. */
export function PeriodLinks({ path, days, t }: { path: string; days: ReportPeriod; t: Translate }) {
  return (
    <nav aria-label={t("period.label")} className="flex gap-1" data-period={days}>
      {REPORT_PERIODS.map((value) => (
        <Link
          key={value}
          href={hrefWith(path, { days: value === 30 ? undefined : value })}
          aria-current={value === days ? "page" : undefined}
          className={`rounded-[2px] border px-3 py-2 text-sm transition-colors ${
            value === days ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white text-slate-600 hover:border-slate-400 hover:text-slate-900"
          }`}
        >
          {t("period.days", { days: value })}
        </Link>
      ))}
    </nav>
  );
}

const utcDay = (day: string) => new Date(`${day}T00:00:00Z`);

/** How a day is written under a chart ("14 Dec") and in its figures ("Mon 14 December 2026"). Days are UTC. */
export function dayWriters(f: Formatters): { shortDay: (day: string) => string; longDay: (day: string) => string } {
  return {
    shortDay: (day) => f.date(utcDay(day), { day: "numeric", month: "short", timeZone: "UTC" }),
    longDay: (day) => f.date(utcDay(day), { weekday: "short", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }),
  };
}

/** The three figures that follow the visits of a row: new accounts, paying customers and what they paid. */
export function OutcomeCells({ figures, f }: { figures: Figures; f: Formatters }) {
  return (
    <>
      <td className="px-4 py-3 text-end font-mono text-xs tabular-nums">{figures.accounts > 0 ? f.number(figures.accounts) : ""}</td>
      <td className="px-4 py-3 text-end font-mono text-xs tabular-nums">{figures.customers > 0 ? f.number(figures.customers) : ""}</td>
      <td className="px-4 py-3 text-end font-mono text-xs tabular-nums">{figures.paidCents > 0 ? f.eur(figures.paidCents) : ""}</td>
    </>
  );
}

/** The headings of those three columns (admin.origins.columns). */
export function OutcomeHeads({ t }: { t: Translate }) {
  return (
    <>
      <th className="px-4 py-3 text-end">{t("columns.accounts")}</th>
      <th className="px-4 py-3 text-end">{t("columns.customers")}</th>
      <th className="px-4 py-3 text-end">{t("columns.paid")}</th>
    </>
  );
}
