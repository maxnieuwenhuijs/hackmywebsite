"use client";

import Link from "next/link";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { useT } from "@/i18n/client";

// Shown inside the console when a page or an action fails unexpectedly. The details
// stay in the server log: the reference below is what to look for there.

export default function AdminError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useT("admin.error");
  return (
    <div className="rounded-[2px] border border-slate-200 bg-white px-6 py-12 text-center">
      <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">{t("eyebrow")}</p>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight text-slate-900">{t("title")}</h1>
      <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-slate-600">{t("nothingChanged")}</p>
      <p className="mx-auto max-w-md text-sm leading-6 text-slate-600">{t("tryAgainText")}</p>
      {error.digest ? <p className="mt-3 font-mono text-xs text-slate-400">{t("reference", { digest: error.digest })}</p> : null}
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        <button type="button" onClick={() => reset()} className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
          {t("tryAgain")}
        </button>
        <Link href="/admin" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
          {t("back")}
        </Link>
      </div>
    </div>
  );
}
