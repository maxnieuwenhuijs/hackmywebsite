import Link from "next/link";
import { getT } from "@/i18n/server";
import { LanguagePicker } from "@/components/language-picker";
import { Logo } from "@/components/logo";

export async function SiteHeader() {
  const t = await getT("siteHeader");
  return (
    <header className="fixed inset-x-0 top-0 z-50 border-b border-slate-200/80 bg-white/85 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
        <Link className="flex w-fit" href="/" aria-label="hackmywebsite.ai">
          <Logo />
        </Link>
        <nav className="flex items-center gap-3 text-xs sm:gap-5">
          <LanguagePicker />
          <Link className="hidden text-slate-500 hover:text-slate-900 sm:block" href="/sample-report">
            {t("sampleReport")}
          </Link>
          <Link className="hidden text-slate-500 hover:text-slate-900 md:block" href="/guides">
            {t("guides")}
          </Link>
          <a className="hidden text-slate-500 hover:text-slate-900 sm:block" href="/#pricing">
            {t("pricing")}
          </a>
          <Link className="text-slate-500 hover:text-slate-900" href="/login">
            {t("signIn")}
          </Link>
          <Link
            className="rounded-[2px] bg-linear-to-r from-blue-600 to-blue-500 px-3 py-2 text-white hover:from-blue-700 hover:to-blue-600"
            href="/start"
          >
            {t("start")}
          </Link>
        </nav>
      </div>
    </header>
  );
}
