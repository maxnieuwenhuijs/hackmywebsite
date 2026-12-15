import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthError } from "next-auth";
import { auth, DemoSignInError, signIn } from "@/auth";
import { Icon } from "@/components/icon";
import { LanguagePicker } from "@/components/language-picker";
import { Logo } from "@/components/logo";
import { DEMO_SIGN_IN_LIMIT, isDemoEmail } from "@/lib/demo-account-core";
import { BTN_PRIMARY } from "@/lib/ui";
import { getT } from "@/i18n/server";

// The sign-in of the shared demo account (src/lib/demo-account.ts): a name and a password, and the visitor
// is in the portal. The normal sign-in (/login) has no password, so this is a page of its own. Nothing
// links to it and no search engine lists it: whoever is to see the demo gets the address.

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT("demo"))("metaTitle"), robots: { index: false, follow: false } };
}
export const dynamic = "force-dynamic";

const ERRORS = ["wrong", "rate", "unavailable"] as const;
const FIELD = "mt-2 w-full rounded-[2px] border border-slate-300 px-3 py-3 text-base outline-none transition focus:border-blue-700 sm:text-sm";

async function demoAction(formData: FormData) {
  "use server";
  let failure: string | null = null;
  try {
    await signIn("demo", {
      username: String(formData.get("username") ?? ""),
      password: String(formData.get("password") ?? ""),
      redirect: false,
    });
  } catch (error) {
    if (error instanceof DemoSignInError) failure = error.code;
    else if (error instanceof AuthError) failure = "unavailable";
    else throw error;
  }
  redirect(failure ? `/demo?error=${failure}` : "/dashboard");
}

export default async function DemoPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const [params, session, t] = await Promise.all([searchParams, auth(), getT("demo")]);
  if (isDemoEmail(session?.user?.email)) redirect("/dashboard");
  const error = ERRORS.find((code) => code === params.error);
  return (
    <main className="mx-auto flex min-h-[80vh] max-w-md flex-col justify-center px-6 py-16">
      <div className="flex items-center justify-between gap-3">
        <Link className="flex w-fit" href="/" aria-label="hackmywebsite.ai">
          <Logo />
        </Link>
        <LanguagePicker />
      </div>
      <section className="mt-8 rounded-[2px] border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{t("title")}</h1>
        <p className="mt-3 text-sm leading-6 text-slate-600">{t("intro")}</p>
        {error ? (
          <div role="alert" className="mt-5 flex gap-3 rounded-[2px] border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            <Icon name="error" size={18} />
            <p>{t(`errors.${error}`, { minutes: Math.round(DEMO_SIGN_IN_LIMIT.windowMs / 60_000) })}</p>
          </div>
        ) : null}
        <form action={demoAction} className="mt-6" data-demo-sign-in>
          <label className="text-xs font-medium text-slate-700" htmlFor="username">
            {t("username")}
          </label>
          <input id="username" name="username" required autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={100} className={FIELD} />
          <label className="mt-4 block text-xs font-medium text-slate-700" htmlFor="password">
            {t("password")}
          </label>
          <input id="password" name="password" type="password" required autoComplete="current-password" maxLength={200} className={FIELD} />
          <button type="submit" className={`${BTN_PRIMARY} mt-6 w-full px-4 py-3 text-sm`}>
            {t("title")}
            <Icon name="arrow_forward" size={18} />
          </button>
        </form>
      </section>
    </main>
  );
}
