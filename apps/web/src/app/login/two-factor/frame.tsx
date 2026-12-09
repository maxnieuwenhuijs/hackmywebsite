import Link from "next/link";
import { logoutAction } from "@/app/actions/auth";
import { Icon } from "@/components/icon";
import { LanguagePicker } from "@/components/language-picker";
import { getT } from "@/i18n/server";

// The frame the second-factor pages share: the same calm card as the sign-in confirmation,
// with who is signed in and a way out underneath. Texts: admin.twoFactor (English and Dutch).

export const STEP_LABEL = "text-xs font-semibold uppercase tracking-[0.06em] text-slate-500";
export const FIELD_LABEL = "text-xs font-medium text-slate-700";
export const CODE_INPUT =
  "mt-2 w-full rounded-[2px] border border-slate-300 px-3 py-3 font-mono text-lg tracking-[0.2em] text-slate-900 outline-none transition focus:border-blue-700";

export async function StaffStepFrame({ title, email, children }: { title: string; email: string; children: React.ReactNode }) {
  const t = await getT("admin.twoFactor");
  return (
    <main className="mx-auto flex min-h-[80vh] max-w-md flex-col justify-center px-6 py-20">
      <div className="flex items-center justify-between gap-3">
        <Link className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-slate-900" href="/">
          <Icon name="arrow_back" size={16} />
          hackmywebsite.ai
        </Link>
        <LanguagePicker />
      </div>
      <section className="mt-8 rounded-[2px] border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
        {children}
        <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-100 pt-5 text-xs text-slate-500">
          <span className="min-w-0 break-all">{t("signedInAs", { email })}</span>
          <form action={logoutAction}>
            <button type="submit" className="text-blue-700 hover:underline">
              {t("signOut")}
            </button>
          </form>
        </div>
      </section>
    </main>
  );
}

/** One quiet line with an icon, for a refused code or a lock. */
export function StepNotice({ tone = "error", children }: { tone?: "error" | "wait"; children: React.ReactNode }) {
  return (
    <div role="alert" className="mt-4 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white px-4 py-3 text-sm leading-6 text-slate-700">
      <Icon name={tone === "wait" ? "schedule" : "error"} size={18} className={`mt-0.5 shrink-0 ${tone === "wait" ? "text-amber-600" : "text-red-600"}`} />
      <p>{children}</p>
    </div>
  );
}

/** A short help line under a step, with an icon in front. */
export function StepHelp({ icon = "info", children }: { icon?: string; children: React.ReactNode }) {
  return (
    <p className="mt-2 flex items-start gap-1.5 text-xs leading-5 text-slate-500">
      <Icon name={icon} size={15} className="mt-0.5 shrink-0 text-slate-400" />
      <span>{children}</span>
    </p>
  );
}
