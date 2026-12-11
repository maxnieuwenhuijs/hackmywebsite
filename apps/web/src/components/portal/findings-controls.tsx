"use client";

import { useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Icon } from "@/components/icon";

export type FindingOption = {
  value: string;
  label: string;
  /** Material symbol shown before the label (the sort options use it). */
  icon?: string;
  /** Colour of that icon. */
  tone?: string;
  /** A coloured dot instead of an icon (the severity options use it), e.g. "bg-red-500". */
  dot?: string;
};

/** The mark in front of an option: a dot, an icon, or nothing. */
function Mark({ option, size = 15 }: { option: FindingOption; size?: number }) {
  if (option.dot) {
    return <span className={`h-2 w-2 shrink-0 rounded-full ${option.dot}`} />;
  }
  if (option.icon) {
    return <Icon name={option.icon} size={size} className={option.tone ?? "text-slate-400"} />;
  }
  return <span className="h-2 w-2 shrink-0" />;
}

function Dropdown({
  name,
  label,
  current,
  options,
  open,
  setOpen,
  onPick,
}: {
  name: string;
  label: string;
  current: FindingOption;
  options: FindingOption[];
  open: string | null;
  setOpen: (value: string | null) => void;
  onPick: (value: string) => void;
}) {
  const isOpen = open === name;
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen(isOpen ? null : name)}
        aria-expanded={isOpen}
        className="inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 transition hover:border-slate-300 hover:bg-slate-50"
      >
        <Mark option={current} />
        <span className="text-slate-500">{label}</span>
        <span className="font-medium">{current.label}</span>
        <Icon name="expand_more" size={15} className={`text-slate-400 transition ${isOpen ? "rotate-180" : ""}`} />
      </button>
      {isOpen ? (
        <>
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className="fixed inset-0 z-10 cursor-default"
            onClick={() => setOpen(null)}
          />
          <div className="absolute left-0 z-20 mt-1 w-52 rounded-[2px] border border-slate-200 bg-white py-1 shadow-lg">
            {options.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => onPick(option.value)}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition hover:bg-slate-50 ${
                  option.value === current.value ? "font-semibold text-blue-700" : "text-slate-700"
                }`}
              >
                <Mark option={option} />
                <span className="flex-1">{option.label}</span>
                {option.value === current.value ? <Icon name="check" size={14} className="text-blue-700" /> : null}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

/**
 * Sort and severity of the live findings, as two small dropdowns. The choice goes into the query,
 * so the server renders the list in that order and a refresh keeps it while the run goes on.
 */
export function FindingsControls({
  sort,
  severity,
  sortOptions,
  severityOptions,
  sortLabel,
  severityLabel,
  countLabel,
}: {
  sort: string;
  severity: string;
  sortOptions: FindingOption[];
  severityOptions: FindingOption[];
  sortLabel: string;
  severityLabel: string;
  /** "5 of 44" while a filter is on; empty when everything is shown. */
  countLabel: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState<string | null>(null);

  function go(next: { sort?: string; sev?: string }) {
    const params = new URLSearchParams();
    const nextSort = next.sort ?? sort;
    const nextSeverity = next.sev ?? severity;
    if (nextSort !== "strong") params.set("sort", nextSort);
    if (nextSeverity !== "all") params.set("sev", nextSeverity);
    const query = params.toString();
    startTransition(() => router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false }));
    setOpen(null);
  }

  const sortCurrent = sortOptions.find((option) => option.value === sort) ?? sortOptions[0];
  const severityCurrent = severityOptions.find((option) => option.value === severity) ?? severityOptions[0];

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-5 py-2.5">
      <Dropdown
        name="sort"
        label={sortLabel}
        current={sortCurrent}
        options={sortOptions}
        open={open}
        setOpen={setOpen}
        onPick={(value) => go({ sort: value })}
      />
      <Dropdown
        name="severity"
        label={severityLabel}
        current={severityCurrent}
        options={severityOptions}
        open={open}
        setOpen={setOpen}
        onPick={(value) => go({ sev: value })}
      />
      {countLabel ? <span className="ml-auto text-[11px] font-medium text-slate-500">{countLabel}</span> : null}
      {pending ? <span className="text-[10px] text-slate-400">…</span> : null}
    </div>
  );
}
