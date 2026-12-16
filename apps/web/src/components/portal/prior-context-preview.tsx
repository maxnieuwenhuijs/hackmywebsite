"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icon";
import type { PriorContextPreview } from "@/lib/prior-context";

// The context of the previous test on the chosen domain, readable next to the checkbox on the
// new-test form: a link that opens a panel with the findings, the tested areas and the tested
// notes the next run receives. No report text, no evidence and no cost. The panel is rendered on
// the server too (empty until the visitor opens it), so it costs nothing until it is read.

export type PriorContextPreviewLabels = {
  view: string;
  hide: string;
  title: string;
  /** "{date} op {host}" / "{date} on {host}" */
  meta: string;
  findingsTitle: string;
  testedTitle: string;
  notesTitle: string;
  noFindings: string;
  testedSummary: string;
  testedNoDetail: string;
  disclaimer: string;
  /** "{shown} of {total}" (portal.run.findings.shownOf) */
  shownOf: string;
  close: string;
  severity: Record<string, string>;
  status: Record<string, string>;
};

const SEVERITY_DOT: Record<string, string> = {
  critical: "bg-red-600",
  high: "bg-orange-500",
  medium: "bg-amber-400",
  low: "bg-sky-500",
  info: "bg-slate-400",
};

/** Fill the placeholders of a translated template ("{count}") with values. */
function fill(template: string, values: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? String(values[key]) : match));
}

export function PriorContextPreview({
  items,
  labels,
  initialDomainId = "",
}: {
  items: PriorContextPreview[];
  labels: PriorContextPreviewLabels;
  initialDomainId?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const selected = useRef(initialDomainId);
  const [domainId, setDomainId] = useState(initialDomainId);
  const [open, setOpen] = useState(false);

  // The chosen domain lives in the form's radio group; follow it without controlling the form.
  useEffect(() => {
    const form = root.current?.closest("form");
    if (!form) return;
    const sync = () => {
      const checked = form.querySelector<HTMLInputElement>('input[name="domainId"]:checked');
      const next = checked?.value ?? "";
      if (next === selected.current) return;
      selected.current = next;
      setDomainId(next);
      setOpen(false);
    };
    sync();
    form.addEventListener("change", sync);
    return () => form.removeEventListener("change", sync);
  }, []);

  const item = items.find((entry) => entry.domainId === domainId);
  if (!item) return null;

  return (
    <div ref={root} className="ms-7 mt-1.5 text-xs leading-5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="prior-context-panel"
        onClick={() => setOpen((value) => !value)}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-[2px] font-medium text-blue-700 hover:underline"
      >
        <Icon name={open ? "expand_less" : "visibility"} size={16} />
        {open ? labels.hide : labels.view}
      </button>
      {open ? (
        <div id="prior-context-panel" role="region" aria-label={labels.title} className="mt-2 rounded-[2px] border border-slate-200 bg-white text-[13px] leading-6" data-prior-context-panel>
          <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-3 py-2">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900">{labels.title}</p>
              <p className="text-[11px] leading-5 text-slate-500">{fill(labels.meta, { date: item.dateLabel, host: item.host })}</p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={labels.close}
              title={labels.close}
              className="shrink-0 cursor-pointer rounded-[2px] p-0.5 text-slate-400 hover:text-slate-700"
            >
              <Icon name="close" size={16} />
            </button>
          </div>
          <div className="max-h-[24rem] overflow-y-auto px-3 py-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">
              {fill(labels.findingsTitle, { count: item.findingsTotal })}
            </p>
            {item.findings.length ? (
              <ul className="mt-1.5 space-y-1.5">
                {item.findings.map((finding, index) => (
                  <li key={`${index}-${finding.title}`} className="flex items-start gap-2">
                    <span
                      className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${SEVERITY_DOT[finding.severity] ?? SEVERITY_DOT.medium}`}
                      title={labels.severity[finding.severity] ?? finding.severity}
                    />
                    <span className="min-w-0">
                      <span className="text-slate-800">{finding.title}</span>
                      <span className="block text-[11px] leading-4 text-slate-500">
                        {finding.endpoint ? `${finding.endpoint} · ` : ""}
                        {labels.status[finding.status] ?? finding.status}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-[12px] text-slate-500">{labels.noFindings}</p>
            )}
            {item.findingsTotal > item.findings.length ? (
              <p className="mt-1 text-[11px] text-slate-500">{fill(labels.shownOf, { shown: item.findings.length, total: item.findingsTotal })}</p>
            ) : null}

            <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">
              {fill(labels.testedTitle, { count: item.testedRoutes })}
            </p>
            {item.hasTestedDetail ? (
              <>
                <ul className="mt-1.5 space-y-1">
                  {item.tested.map((area) => (
                    <li key={area.route} className="flex flex-wrap items-baseline gap-x-2">
                      <span className="break-all font-mono text-[11px] text-slate-700">{area.route}</span>
                      <span className="text-[11px] text-slate-500">{area.classes.join(", ")}</span>
                    </li>
                  ))}
                </ul>
                {item.testedRoutes > item.tested.length ? (
                  <p className="mt-1 text-[11px] text-slate-500">{fill(labels.shownOf, { shown: item.tested.length, total: item.testedRoutes })}</p>
                ) : null}
                <p className="mt-1 text-[11px] text-slate-500">{fill(labels.testedSummary, { routes: item.routesKnown, cells: item.cellsTotal, done: item.testedCells })}</p>
              </>
            ) : item.routesKnown || item.cellsTotal || item.testedCells ? (
              <p className="mt-1 text-[12px] text-slate-600">{fill(labels.testedSummary, { routes: item.routesKnown, cells: item.cellsTotal, done: item.testedCells })}</p>
            ) : null}
            {!item.hasTestedDetail ? <p className="mt-1 text-[12px] text-slate-500">{labels.testedNoDetail}</p> : null}

            {item.notes.length ? (
              <>
                <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">
                  {fill(labels.notesTitle, { count: item.notesTotal })}
                </p>
                <ul className="mt-1.5 space-y-1">
                  {item.notes.map((note, index) => (
                    <li key={`${index}-${note}`} className="text-[12px] leading-5 text-slate-600">
                      {note}
                    </li>
                  ))}
                </ul>
                {item.notesTotal > item.notes.length ? (
                  <p className="mt-1 text-[11px] text-slate-500">{fill(labels.shownOf, { shown: item.notes.length, total: item.notesTotal })}</p>
                ) : null}
              </>
            ) : null}

            <p className="mt-3 border-t border-slate-200 pt-2 text-[11px] leading-5 text-slate-500">{labels.disclaimer}</p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
