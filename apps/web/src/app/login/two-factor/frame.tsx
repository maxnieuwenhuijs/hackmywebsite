import Link from "next/link";
import { logoutAction } from "@/app/actions/auth";
import { Icon } from "@/components/icon";

// The frame the second-factor pages share: the same calm card as the sign-in confirmation,
// with who is signed in and a way out underneath.

export const STEP_LABEL = "text-xs font-semibold uppercase tracking-[0.06em] text-slate-500";
export const FIELD_LABEL = "text-xs font-medium text-slate-700";
export const CODE_INPUT =
  "mt-2 w-full rounded-[2px] border border-slate-300 px-3 py-3 font-mono text-lg tracking-[0.2em] text-slate-900 outline-none transition focus:border-blue-700";

export function StaffStepFrame({ title, email, children }: { title: string; email: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-[80vh] max-w-md flex-col justify-center px-6 py-20">
      <Link className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-slate-900" href="/">
        <Icon name="arrow_back" size={16} />
        hackmywebsite.ai
      </Link>
      <section className="mt-8 rounded-[2px] border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Staff console</p>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
        {children}
        <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-100 pt-5 text-xs text-slate-500">
          <span className="min-w-0 break-all">{`Signed in as ${email}.`}</span>
          <form action={logoutAction}>
            <button type="submit" className="text-blue-700 hover:underline">
              Sign out
            </button>
          </form>
        </div>
      </section>
    </main>
  );
}

/** One quiet line with a coloured dot, for a refused code or a lock. */
export function StepNotice({ tone = "error", children }: { tone?: "error" | "wait"; children: React.ReactNode }) {
  return (
    <div role="alert" className="mt-4 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white px-4 py-3 text-sm leading-6 text-slate-700">
      <span className={`mt-2 h-2 w-2 shrink-0 rounded-full ${tone === "wait" ? "bg-amber-500" : "bg-red-500"}`} aria-hidden="true" />
      <p>{children}</p>
    </div>
  );
}
