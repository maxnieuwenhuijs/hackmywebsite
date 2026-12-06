"use client";

import { Icon } from "@/components/icon";
import { useT } from "@/i18n/client";

export type ExplainerItem = { icon: string; title: string; text: string };

const COLS: Record<number, string> = {
  2: "sm:grid-cols-2",
  3: "sm:grid-cols-2 lg:grid-cols-3",
  4: "sm:grid-cols-2 lg:grid-cols-4",
};

/** Short, collapsible "how this works" block for the top of a portal page. */
export function Explainer({
  title,
  items,
  note,
  open = true,
}: {
  title?: string;
  items: ExplainerItem[];
  note?: React.ReactNode;
  open?: boolean;
}) {
  const t = useT("portal.explainer");
  return (
    <details open={open} className="group mt-6 rounded-[2px] border border-slate-200 bg-white">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-4 [&::-webkit-details-marker]:hidden">
        <span className="flex h-7 w-7 items-center justify-center rounded-[2px] bg-linear-to-br from-blue-600 to-blue-500 text-white">
          <Icon name="lightbulb" size={16} />
        </span>
        <span className="flex-1 text-sm font-semibold text-slate-900">{title ?? t("title")}</span>
        <Icon
          name="expand_more"
          size={20}
          className="text-slate-400 transition-transform duration-300 group-open:rotate-180"
        />
      </summary>
      <div className="border-t border-slate-100 px-5 pb-5 pt-4">
        <ol className={`grid gap-5 ${COLS[items.length] ?? COLS[3]}`}>
          {items.map((item, index) => (
            <li key={item.title} className="flex gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] border border-slate-200 text-blue-700">
                <Icon name={item.icon} size={17} />
              </span>
              <div>
                <p className="text-sm font-medium text-slate-900">
                  <span className="mr-1.5 font-mono text-[10px] text-slate-400">0{index + 1}</span>
                  {item.title}
                </p>
                <p className="mt-1 text-xs leading-5 text-slate-500">{item.text}</p>
              </div>
            </li>
          ))}
        </ol>
        {note ? <p className="mt-5 border-t border-slate-100 pt-4 text-xs leading-5 text-slate-500">{note}</p> : null}
      </div>
    </details>
  );
}
