"use client";

import { useSearchParams } from "next/navigation";
import { Icon } from "@/components/icon";
import { BTN_SECONDARY } from "@/lib/ui";

/**
 * The line above every portal page of the shared demo account, with the way to its report. After a form that
 * the demo may not use (requireWriter in src/lib/authz.ts, DEMO_READ_ONLY_PATH) it says why nothing happened.
 */
export function DemoBanner({ text, refused, open }: { text: string; refused: string; open: string }) {
  const stopped = useSearchParams().get("demo") === "readonly";
  return (
    <div
      role={stopped ? "alert" : "status"}
      data-demo-banner={stopped ? "refused" : "demo"}
      className={`mb-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-[2px] border px-4 py-3 text-sm ${
        stopped ? "border-amber-200 bg-amber-50 text-amber-900" : "border-blue-200 bg-blue-50 text-slate-700"
      }`}
    >
      <p className="flex min-w-0 items-start gap-2 leading-5">
        <Icon name={stopped ? "lock" : "visibility"} size={18} className={`mt-px shrink-0 ${stopped ? "text-amber-600" : "text-blue-700"}`} />
        <span>{stopped ? refused : text}</span>
      </p>
      <a className={`${BTN_SECONDARY} px-3 py-2 text-xs`} href="/demo/report" target="_blank" rel="noopener">
        {open}
        <Icon name="open_in_new" size={15} className="text-blue-700" />
      </a>
    </div>
  );
}
