"use client";

import { useState } from "react";
import { Icon } from "@/components/icon";
import { useT } from "@/i18n/client";
import { BTN_SECONDARY } from "@/lib/ui";

/** Copy a draft to the clipboard. The text stays selectable for browsers that refuse. */
export function CopyButton({ text, label }: { text: string; label?: string }) {
  const t = useT("admin.tools");
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={`${BTN_SECONDARY} px-3 py-2 text-sm`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          setCopied(false);
        }
      }}
    >
      <Icon name={copied ? "check" : "content_copy"} size={16} />
      {copied ? t("copied") : (label ?? t("copy"))}
    </button>
  );
}

export function PrintButton({ label }: { label?: string }) {
  const t = useT("admin.tools");
  return (
    <button type="button" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} onClick={() => window.print()}>
      <Icon name="print" size={16} />
      {label ?? t("print")}
    </button>
  );
}
