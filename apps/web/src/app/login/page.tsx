import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AuthError } from "next-auth";
import { auth, signIn, SignInMailError } from "@/auth";
import { Icon } from "@/components/icon";
import { devFlag } from "@/lib/dev-flags";
import { SIGN_IN_LIMITS, SIGN_IN_LINK_MINUTES, normalizeAddress } from "@/lib/email-core";
import { appBaseUrl, emailMode, supportEmail } from "@/lib/email-sender";
import { BTN_PRIMARY } from "@/lib/ui";
import { DEFAULT_RETURN_PATH, returnPathFromUrl, safeReturnPath } from "./return-path";

export const metadata = { title: "Sign in | hackmywebsite.ai" };
export const dynamic = "force-dynamic";

/** Error codes this page can show. Anything else falls back to a general line. */
const KNOWN_ERRORS = new Set(["email", "config", "rate", "send", "undeliverable", "signin", "Verification", "AccessDenied", "Configuration"]);

/** Auth.js reports some failures as a redirect to its error page. Pull the code out of that address. */
function errorCodeFrom(target: unknown): string | null {
  if (typeof target !== "string") return null;
  try {
    const code = new URL(target, "http://local").searchParams.get("error");
    if (!code) return null;
    return code === "Configuration" ? "send" : KNOWN_ERRORS.has(code) ? code : "signin";
  } catch {
    return null;
  }
}

/**
 * The address that was typed, kept for the "on its way" notice so a typo is visible.
 * A short-lived cookie for the login page only: the address never goes into the address bar,
 * and it is shown back to the browser that typed it, whether or not an account exists.
 */
const TYPED_ADDRESS_COOKIE = "hmw_signin_to";
const TYPED_ADDRESS_SECONDS = 15 * 60;

/** "/login" with the given parameters, keeping the page the visitor asked for. */
function loginUrl(params: Record<string, string>, next: string | null): string {
  const query = new URLSearchParams(params);
  if (next) query.set("next", next);
  const text = query.toString();
  return text ? `/login?${text}` : "/login";
}

async function loginAction(formData: FormData) {
  "use server";
  // The page the visitor wanted comes back from a hidden field: check it again, it is input.
  const next = safeReturnPath(formData.get("next"));
  const email = normalizeAddress(formData.get("email"));
  if (!email) redirect(loginUrl({ error: "email" }, next));
  const destination = next ?? DEFAULT_RETURN_PATH;

  if (emailMode() === "resend") {
    // The answer is the same whether or not an account exists for this address,
    // and also when a limit quietly dropped the request.
    let failure: string | null = null;
    try {
      const result = await signIn("resend", { email, redirect: false, redirectTo: destination });
      failure = errorCodeFrom(result);
    } catch (error) {
      if (error instanceof SignInMailError) failure = error.reason;
      else if (error instanceof AuthError) failure = "send";
      else throw error;
    }
    if (failure) redirect(loginUrl({ error: failure }, next));
    (await cookies()).set(TYPED_ADDRESS_COOKIE, email, {
      httpOnly: true,
      sameSite: "lax",
      path: "/login",
      maxAge: TYPED_ADDRESS_SECONDS,
      secure: appBaseUrl().startsWith("https://"),
    });
    redirect(loginUrl({ sent: "1" }, next));
  }

  // Local deployments only: sign in at once, without mail.
  if (devFlag("ALLOW_DEV_LOGIN")) {
    try {
      await signIn("dev", { email, redirectTo: destination });
    } catch (error) {
      if (error instanceof AuthError) redirect(loginUrl({ error: "signin" }, next));
      throw error;
    }
    return;
  }
  redirect(loginUrl({ error: "config" }, next));
}

function errorMessage(code: string): string {
  switch (code) {
    case "email":
      return "Enter a valid email address.";
    case "config":
      return "Sign-in by email is not set up on this server yet.";
    case "rate":
      return `Too many sign-in requests from this network. Wait ${Math.round(SIGN_IN_LIMITS.perIp.windowMs / 60_000)} minutes and try again.`;
    case "send":
    case "Configuration":
      return "We could not send the sign-in mail just now. Try again in a minute.";
    case "undeliverable":
      return `We do not send mail to this address: earlier mail to it bounced or was reported as unwanted, so no link was sent. Write to ${supportEmail()} from that mailbox and we look into it. Signing in with another address opens a separate, empty account.`;
    case "Verification":
      return `That sign-in link is no longer valid. A link works once and expires after ${SIGN_IN_LINK_MINUTES} minutes. Ask for a new one below.`;
    case "AccessDenied":
      return "This account cannot sign in.";
    default:
      return "Sign-in did not work. Try again.";
  }
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ sent?: string; type?: string; error?: string; next?: string; callbackUrl?: string }>;
}) {
  const params = await searchParams;
  // The page the visitor asked for before being sent here. Only a path on our own site survives the check.
  const wanted = safeReturnPath(params.next) ?? returnPathFromUrl(params.callbackUrl, appBaseUrl());
  const next = wanted && wanted !== DEFAULT_RETURN_PATH ? wanted : null;
  const session = await auth();
  if (session?.user) redirect(next ?? DEFAULT_RETURN_PATH);
  // One rule for the form and for the action behind it: with a mail provider the link is mailed,
  // and the local shortcut only exists where there is none.
  const magic = emailMode() === "resend";
  const dev = !magic && devFlag("ALLOW_DEV_LOGIN");
  const sent = Boolean(params.sent) || params.type === "email";
  const error = typeof params.error === "string" && params.error ? params.error : null;
  const typed = sent ? normalizeAddress((await cookies()).get(TYPED_ADDRESS_COOKIE)?.value) : null;
  const perAddress = SIGN_IN_LIMITS.perAddress;

  return (
    <main className="mx-auto grid min-h-[80vh] max-w-6xl gap-12 px-6 py-20 lg:grid-cols-[1fr_420px] lg:items-center">
      <section>
        <Link className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-slate-900" href="/">
          <Icon name="arrow_back" size={16} />
          hackmywebsite.ai
        </Link>
        <p className="mt-16 text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Portal</p>
        <h1 className="mt-4 max-w-xl text-4xl font-semibold tracking-[-0.04em] text-slate-900 sm:text-6xl">
          Sign in and see what is exposed.
        </h1>
        <p className="mt-6 max-w-md text-base leading-7 text-slate-600">
          A magic link keeps the account simple. Your balance, verified domains and assessments
          are in one place. We are the good guys: we test what you own, with your permission, and
          only you can open the final report.
        </p>
        <div className="mt-10 grid max-w-md gap-4 text-sm text-slate-600">
          {[
            ["verified_user", "Verify a domain you own with a DNS record, a file, a meta tag or a role mailbox."],
            ["payments", "Top up once. What a run does not use goes back to your balance."],
            ["monitoring", "Get notified when the swarm starts and when a briefing is ready."],
          ].map(([icon, text]) => (
            <div key={text} className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] border border-slate-200 bg-white text-slate-500">
                <Icon name={icon} size={18} />
              </span>
              <p className="leading-6">{text}</p>
            </div>
          ))}
        </div>
        <Link
          className="group mt-8 inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline"
          href="/sample-report"
        >
          See what a report looks like
          <Icon name="arrow_forward" size={16} className="transition-transform group-hover:translate-x-0.5" />
        </Link>
      </section>

      <section className="rounded-[2px] border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-slate-900">Sign in</h2>
          {dev ? (
            <span className="rounded-[2px] border border-amber-200 bg-amber-50 px-2 py-1 text-xs font-semibold uppercase tracking-[0.06em] text-amber-700">
              local mode
            </span>
          ) : null}
        </div>
        {sent ? (
          <div role="status" className="mt-5 flex gap-3 rounded-[2px] border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
            <Icon name="mark_email_read" size={18} />
            <div>
              <p>
                {typed
                  ? `A sign-in link is on its way to ${typed}, if that address can receive our mail.`
                  : "A sign-in link is on its way, if the address you entered can receive our mail."}
              </p>
              <p className="mt-1 text-emerald-700">
                {`The link works once and expires after ${SIGN_IN_LINK_MINUTES} minutes.${typed ? " Not your address? Enter the right one below." : ""}`}
              </p>
              <p className="mt-1 text-emerald-700">
                {`Nothing after a few minutes? Look in the spam folder. One address gets at most ${perAddress.limit} links per ${Math.round(perAddress.windowMs / 60_000)} minutes and ${SIGN_IN_LIMITS.perAddressDaily.limit} per day: a request above that is dropped without a message.`}
              </p>
            </div>
          </div>
        ) : null}
        {error ? (
          <div role="alert" className="mt-5 flex gap-3 rounded-[2px] border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            <Icon name="error" size={18} />
            <p>{errorMessage(error)}</p>
          </div>
        ) : null}
        <form action={loginAction} className="mt-6">
          {next ? <input type="hidden" name="next" value={next} /> : null}
          <label className="text-xs font-medium text-slate-700" htmlFor="email">
            Work email
          </label>
          <input
            id="email"
            name="email"
            type="email"
            required
            autoComplete="email"
            placeholder="you@company.com"
            defaultValue={dev ? "admin@hackmywebsite.test" : ""}
            className="mt-2 w-full rounded-[2px] border border-slate-300 px-3 py-3 text-sm outline-none transition focus:border-blue-700"
          />
          <button
            type="submit"
            className={`${BTN_PRIMARY} mt-4 w-full px-4 py-3 text-sm`}
          >
            {dev ? "Enter local portal" : "Send magic link"}
            <Icon name="arrow_forward" size={18} />
          </button>
        </form>
        <p className="mt-4 text-xs leading-5 text-slate-500">
          {dev
            ? "Local mode signs you in immediately. It only exists on a local deployment."
            : `We mail you a link that works once and expires after ${SIGN_IN_LINK_MINUTES} minutes. We only use this address for your account, notifications and delivery codes.`}
        </p>
        {next ? <p className="mt-2 text-xs leading-5 text-slate-500">After signing in you continue to the page you asked for.</p> : null}
        <div className="mt-6 flex gap-4 border-t border-slate-100 pt-5 text-sm">
          <Link className="text-blue-700 hover:underline" href="/">
            Back to the site
          </Link>
          <a className="text-slate-500 hover:underline" href={`mailto:${supportEmail()}`}>
            Need help?
          </a>
        </div>
      </section>
    </main>
  );
}
