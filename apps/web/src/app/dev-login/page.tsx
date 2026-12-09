import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/icon";
import { Logo } from "@/components/logo";
import { DEV_ADMIN_EMAIL, devAdminEnabled, getDevAdmin } from "@/lib/dev-admin";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";

export const metadata = {
  title: "Dev admin | hackmywebsite.ai",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function DevLoginPage() {
  // Local deployments only. On a real host the switch is ignored and this page does not exist.
  if (!devAdminEnabled()) notFound();
  const active = await getDevAdmin();

  return (
    <main className="mx-auto flex min-h-[70vh] max-w-lg flex-col justify-center px-6 py-16">
      <Link className="mb-8 flex w-fit" href="/" aria-label="hackmywebsite.ai">
        <Logo />
      </Link>
      <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Local only</p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight text-slate-900">Dev admin session.</h1>
      <p className="mt-3 text-sm leading-6 text-slate-600">
        A shortcut into the operations console for local work. It needs{" "}
        <code className="font-mono text-[12px]">ALLOW_DEV_ADMIN=1</code> and only works on a local address. On a real
        host the switch is ignored and this page answers 404.
      </p>

      <div className="mt-8 rounded-[2px] border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm font-medium text-slate-900">{DEV_ADMIN_EMAIL}</span>
          <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 px-2 py-1 text-xs font-medium text-slate-700">
            <span className={`h-1.5 w-1.5 rounded-full ${active ? "bg-emerald-500" : "bg-slate-300"}`} />
            {active ? "Session active" : "No session"}
          </span>
        </div>
        <p className="mt-2 text-xs leading-5 text-slate-500">
          No password and no email. A signed cookie is set for this browser and lasts 12 hours. Every sign-in is written
          to the audit log.
        </p>
        {active ? (
          <div className="mt-4 flex flex-wrap gap-3">
            <Link className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`} href="/admin">
              Open the console
              <Icon name="arrow_forward" size={16} />
            </Link>
            <form action="/api/dev/logout" method="post">
              <button type="submit" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
                Leave dev session
              </button>
            </form>
          </div>
        ) : (
          <form action="/api/dev/login" method="post" className="mt-4">
            <button type="submit" className={`${BTN_PRIMARY} w-full px-4 py-2.5 text-sm`}>
              Enter as dev admin
              <Icon name="arrow_forward" size={16} />
            </button>
          </form>
        )}
      </div>

      <div className="mt-6 flex gap-4 text-sm">
        <Link className="text-blue-700 hover:underline" href="/">
          Back to the site
        </Link>
        <Link className="text-slate-600 hover:underline" href="/login">
          Normal sign-in
        </Link>
      </div>
    </main>
  );
}
