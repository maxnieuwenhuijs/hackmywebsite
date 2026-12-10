import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { auth, signInLinkIsValid } from "@/auth";
import { Icon } from "@/components/icon";
import { Logo } from "@/components/logo";
import { SIGN_IN_LINK_MINUTES, normalizeAddress } from "@/lib/email-core";
import { appBaseUrl } from "@/lib/email-sender";
import { BTN_PRIMARY } from "@/lib/ui";
import { getT } from "@/i18n/server";
import { DEFAULT_RETURN_PATH, returnPathFromUrl } from "../return-path";

// Where the link in the sign-in mail lands.
//
// Opening this page changes nothing: the link is only used up when the button is pressed.
// That keeps the link alive when a mail scanner fetches it first, and it shows which
// account is about to be opened before anyone is signed in to it.

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getT("login.confirm"))("metaTitle"),
    robots: { index: false, follow: false },
    // The address of this page holds the one-time token: never pass it on to another site.
    referrer: "no-referrer",
  };
}
export const dynamic = "force-dynamic";

export default async function ConfirmSignInPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; email?: string; callbackUrl?: string }>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : "";
  const email = normalizeAddress(params.email);
  if (!email || !(await signInLinkIsValid(token, email))) redirect("/login?error=Verification");

  // The page that was asked for before sign-in travels in the link. It is input from the address
  // bar: only a path on our own site is kept, anything else means the dashboard.
  const destination = returnPathFromUrl(params.callbackUrl, appBaseUrl()) ?? DEFAULT_RETURN_PATH;

  const session = await auth();
  const current = session?.user?.email?.toLowerCase() || null;
  if (current === email) redirect(destination);

  // Auth.js reads the token from the query string and checks the return path once more (callbacks.redirect).
  const action = `/api/auth/callback/resend?${new URLSearchParams({ callbackUrl: destination, token, email })}`;

  const t = await getT("login");
  return (
    <main className="mx-auto flex min-h-[80vh] max-w-md flex-col justify-center px-6 py-20">
      <Link className="flex w-fit" href="/" aria-label="hackmywebsite.ai">
        <Logo />
      </Link>
      <section className="mt-8 rounded-[2px] border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight text-slate-900">{t("confirm.title")}</h1>
        <p className="mt-3 text-sm leading-6 text-slate-600">{t("confirm.aboutTo")}</p>
        <p className="mt-1 break-all text-sm font-semibold text-slate-900">{email}</p>
        {current ? (
          <p className="mt-3 text-sm leading-6 text-slate-600">
            {t("confirm.switching", { current })}
          </p>
        ) : null}
        <form method="post" action={action} data-confirm-sign-in className="mt-6">
          <button type="submit" className={`${BTN_PRIMARY} w-full px-4 py-3 text-sm`}>
            {t("confirm.button")}
            <Icon name="arrow_forward" size={18} />
          </button>
        </form>
        <ul className="mt-4 grid gap-1.5 text-xs leading-5 text-slate-500">
          {[
            ["timer", t("sentNotice.expiry", { minutes: SIGN_IN_LINK_MINUTES })],
            ["block", t("confirm.notAsked")],
          ].map(([icon, text]) => (
            <li key={icon} className="flex items-start gap-2">
              <Icon name={icon} size={16} className="mt-0.5 shrink-0 text-slate-400" />
              <span>{text}</span>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
