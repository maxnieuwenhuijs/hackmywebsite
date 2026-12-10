"use client";

import { Icon } from "@/components/icon";
import { BTN_SECONDARY } from "@/lib/ui";

/** Opens the browser's print dialog, which is also how a reader saves the page as a PDF. */
export function PrintButton({ label }: { label: string }) {
  return (
    <button type="button" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm print:hidden`} onClick={() => window.print()}>
      <Icon name="print" size={18} />
      {label}
    </button>
  );
}
