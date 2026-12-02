"use client";

import Link from "next/link";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";

// Shown inside the console when a page or an action fails unexpectedly. The details
// stay in the server log: the reference below is what to look for there.

export default function AdminError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="rounded-[2px] border border-slate-200 bg-white px-6 py-12 text-center">
      <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Operations</p>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight text-slate-900">That did not work.</h1>
      <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-slate-600">
        Nothing was changed unless the page says so after a reload. Try again. If it keeps failing, check the server log.
      </p>
      {error.digest ? <p className="mt-3 font-mono text-xs text-slate-400">Reference {error.digest}</p> : null}
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        <button type="button" onClick={() => reset()} className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
          Try again
        </button>
        <Link href="/admin" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
          Back to the overview
        </Link>
      </div>
    </div>
  );
}
