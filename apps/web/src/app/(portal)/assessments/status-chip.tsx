import { statusDot, statusLabel } from "@/lib/assessments";

/** Run status as a neutral chip with a small coloured dot. The text is the status itself. */
export function StatusChip({ status, large = false }: { status: string; large?: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white text-xs font-semibold uppercase tracking-[0.06em] text-slate-700 ${
        large ? "px-3 py-1.5" : "px-2 py-1"
      }`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusDot(status)}`} />
      {statusLabel(status)}
    </span>
  );
}
