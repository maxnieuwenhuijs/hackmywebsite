import Link from "next/link";

export function SiteHeader() {
  return (
    <header className="fixed inset-x-0 top-0 z-50 border-b border-slate-200/80 bg-white/85 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6">
        <Link href="/" className="font-mono text-[11px] tracking-[0.2em] text-slate-900">
          HACKMYWEBSITE.AI
        </Link>
        <nav className="flex items-center gap-5 text-xs">
          <Link className="hidden text-slate-500 hover:text-slate-900 sm:block" href="/sample-report">
            Sample report
          </Link>
          <a className="hidden text-slate-500 hover:text-slate-900 sm:block" href="/#pricing">
            Pricing
          </a>
          <Link className="text-slate-500 hover:text-slate-900" href="/login">
            Sign in
          </Link>
          <Link
            className="rounded-[2px] bg-linear-to-r from-blue-600 to-blue-500 px-3 py-2 text-white hover:from-blue-700 hover:to-blue-600"
            href="/start"
          >
            Start
          </Link>
        </nav>
      </div>
    </header>
  );
}
