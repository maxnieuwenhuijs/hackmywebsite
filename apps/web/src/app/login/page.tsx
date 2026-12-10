import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AuthError } from "next-auth";
import { auth, signIn, SignInCodeError, SignInMailError } from "@/auth";
import { Icon } from "@/components/icon";
import { Logo } from "@/components/logo";
import { devFlag } from "@/lib/dev-flags";
import { SIGN_IN_LIMITS, SIGN_IN_LINK_MINUTES, normalizeAddress } from "@/lib/email-core";
import { appBaseUrl, emailMode, supportEmail } from "@/lib/email-sender";
import { sessionLimits } from "@/lib/session-core";
import { currentSession } from "@/lib/sessions";
import { SIGN_IN_CODES_PER_IP, SIGN_IN_CODE_LOCK_MINUTES } from "@/lib/sign-in-code-core";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { LanguagePicker } from "@/components/language-picker";
import { getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { DEFAULT_RETURN_PATH, returnPathFromUrl, safeReturnPath } from "./return-path";
import { CODE_INPUT } from "./two-factor/frame";

export async function generateMetadata() {
  return { title: (await getT("login"))("metaTitle") };
}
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
 * The address that was typed, kept for the "on its way" notice so a typo is visible, and for the
 * code from the mail, for as long as that code works.
 * A short-lived cookie for the login page only: the address never goes into the address bar,
 * and it is shown back to the browser that typed it, whether or not an account exists.
 */
const TYPED_ADDRESS_COOKIE = "hmw_signin_to";
const TYPED_ADDRESS_SECONDS = SIGN_IN_LINK_MINUTES * 60;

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

/** The 6-digit code from the mail, for the address that was typed in this browser a moment ago. */
async function codeAction(formData: FormData) {
  "use server";
  const next = safeReturnPath(formData.get("next"));
  const jar = await cookies();
  const email = normalizeAddress(jar.get(TYPED_ADDRESS_COOKIE)?.value);
  if (emailMode() !== "resend" || !email) redirect(loginUrl({ error: "code" }, next));

  let failure: string | null = null;
  try {
    const code = String(formData.get("code") ?? "");
    failure = errorCodeFrom(await signIn("mail-code", { email, code, redirect: false, redirectTo: DEFAULT_RETURN_PATH }));
  } catch (error) {
    if (error instanceof SignInCodeError) failure = error.code === "locked" ? "codeLocked" : error.code === "rate" ? "codeRate" : "code";
    else if (error instanceof AuthError) failure = "signin";
    else throw error;
  }
  if (failure) redirect(loginUrl({ sent: "1", error: failure }, next));
  jar.set(TYPED_ADDRESS_COOKIE, "", { path: "/login", maxAge: 0 });
  redirect(next ?? DEFAULT_RETURN_PATH);
}

/**
 * A translated sentence with one value set in bold, wherever the language puts it: the sentence is
 * formatted with a marker in place of the value and split around it.
 */
function withBold(sentence: (marker: string) => string, value: string) {
  const MARKER = "";
  const [before, after = ""] = sentence(MARKER).split(MARKER);
  return (
    <>
      {before}
      <strong className="font-semibold text-emerald-900">{value}</strong>
      {after}
    </>
  );
}

/**
 * The line under the form that ties signing in to the general terms (their article 2: the agreement starts at
 * the first sign-in) and points at the privacy statement. The sentence is formatted with a marker for each
 * document name and split around them, so every language puts the two links where its grammar wants them.
 */
function legalLine(t: Translate) {
  const TERMS = "";
  const PRIVACY = "";
  const link = "text-slate-700 underline underline-offset-2 hover:text-blue-700";
  return t("legal", { terms: TERMS, privacy: PRIVACY })
    .split(/([])/)
    .map((part, index) =>
      part === TERMS ? (
        <Link key={index} className={link} href="/legal/terms">
          {t("legalTerms")}
        </Link>
      ) : part === PRIVACY ? (
        <Link key={index} className={link} href="/legal/privacy">
          {t("legalPrivacy")}
        </Link>
      ) : (
        part
      ),
    );
}

function errorMessage(code: string, t: Translate): string {
  switch (code) {
    case "email":
      return t("errors.email");
    case "config":
      return t("errors.config");
    case "rate":
      return t("errors.rate", { minutes: Math.round(SIGN_IN_LIMITS.perIp.windowMs / 60_000) });
    case "send":
    case "Configuration":
      return t("errors.send");
    case "undeliverable":
      return t("errors.undeliverable", { support: supportEmail() });
    case "Verification":
      return t("errors.verification", { minutes: SIGN_IN_LINK_MINUTES });
    case "code":
    case "CredentialsSignin":
      return t("errors.code");
    case "codeLocked":
      return t("errors.codeLocked", { minutes: SIGN_IN_CODE_LOCK_MINUTES });
    case "codeRate":
      return t("errors.rate", { minutes: Math.round(SIGN_IN_CODES_PER_IP.windowMs / 60_000) });
    case "AccessDenied":
      return t("errors.accessDenied");
    default:
      return t("errors.default");
  }
}

/** The sign-in of this browser ended by itself: the line that says why. Null when there is nothing to say. */
async function endedLine(t: Translate): Promise<string | null> {
  const past = await currentSession().catch(() => null);
  if (!past || past.state === "active") return null;
  const { idleMs, maxMs } = sessionLimits(past.staff);
  return past.state === "idle"
    ? t("signedOut.idle", { minutes: Math.round(idleMs / 60_000) })
    : t("signedOut.max", { hours: Math.round(maxMs / 3_600_000) });
}

type Line = [icon: string, text: string];

/** Short lines under a form, each with its own icon. */
function Notes({ lines }: { lines: Line[] }) {
  return (
    <ul className="mt-4 grid gap-1.5 text-xs leading-5 text-slate-500">
      {lines.map(([icon, text]) => (
        <li key={icon} className="flex items-start gap-2">
          <Icon name={icon} size={16} className="mt-0.5 shrink-0 text-slate-400" />
          <span>{text}</span>
        </li>
      ))}
    </ul>
  );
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
  const asked = normalizeAddress((await cookies()).get(TYPED_ADDRESS_COOKIE)?.value);
  const typed = sent ? asked : null;
  const perAddress = SIGN_IN_LIMITS.perAddress;
  const t = await getT("login");
  // The code from the mail is typed here, in the browser that asked for it.
  const codeForm = magic && typed !== null;
  // Only when there is no newer news: a mail that is on its way, or an error.
  const ended = sent || error ? null : await endedLine(t);
  const expiry: Line = ["timer", t("sentNotice.expiry", { minutes: SIGN_IN_LINK_MINUTES })];
  // After a link was asked for: one short line per fact, each with its own icon.
  const sentNotes: Line[] = [
    expiry,
    ["search", t("sentNotice.spam")],
    ...(typed ? ([["edit", t("sentNotice.wrong")]] as Line[]) : []),
    ["info", t("sentNotice.limit", { limit: perAddress.limit, minutes: Math.round(perAddress.windowMs / 60_000), daily: SIGN_IN_LIMITS.perAddressDaily.limit })],
  ];
  // Before that, under the form: what the mail will be.
  const notes: Line[] = [];
  if (dev) notes.push(["info", t("localNote")]);
  else if (!sent) notes.push(["mail", t("mailNotes.both")], expiry, ["shield", t("mailNotes.address")]);
  if (next) notes.push(["arrow_forward", t("continueNote")]);

  return (
    <main className="mx-auto grid min-h-[80vh] max-w-6xl gap-12 px-6 py-20 lg:grid-cols-[1fr_420px] lg:items-center">
      <section>
        <Link className="flex w-fit" href="/" aria-label="hackmywebsite.ai">
          <Logo />
        </Link>
        <p className="mt-16 text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
        <h1 className="mt-4 max-w-xl text-4xl font-semibold tracking-[-0.04em] text-slate-900 sm:text-6xl">
          {t("title")}
        </h1>
        <p className="mt-6 max-w-md text-base leading-7 text-slate-600">
          {t("intro")}
        </p>
        <div className="mt-10 grid max-w-md gap-4 text-sm text-slate-600">
          {[
            ["verified_user", t("point1")],
            ["payments", t("point2")],
            ["monitoring", t("point3")],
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
          {t("sampleReport")}
          <Icon name="arrow_forward" size={16} className="transition-transform group-hover:translate-x-0.5" />
        </Link>
      </section>

      <section className="rounded-[2px] border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-slate-900">{t("signIn")}</h2>
          <div className="flex items-center gap-2">
            {dev ? (
              <span className="rounded-[2px] border border-amber-200 bg-amber-50 px-2 py-1 text-xs font-semibold uppercase tracking-[0.06em] text-amber-700">
                {t("localMode")}
              </span>
            ) : null}
            <LanguagePicker />
          </div>
        </div>
        {sent ? (
          <div role="status" className="mt-5 rounded-[2px] border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[2px] border border-emerald-200 bg-white text-emerald-700">
                <Icon name="mark_email_read" size={20} />
              </span>
              <div className="min-w-0">
                <p className="font-semibold leading-5 text-emerald-900">{t("sentNotice.title")}</p>
                <p className="mt-0.5 break-words leading-5">
                  {typed ? withBold((marker) => t("sentNotice.to", { email: marker }), typed) : t("sentNotice.anon")}
                </p>
              </div>
            </div>
            {/* With an error there is something more important to read. */}
            {error ? null : (
              <ul className="mt-3 grid gap-1.5 border-t border-emerald-200 pt-3 text-[13px] leading-5">
                {sentNotes.map(([icon, text]) => (
                  <li key={icon} className="flex items-start gap-2">
                    <Icon name={icon} size={16} className="mt-0.5 shrink-0 text-emerald-600" />
                    <span>{text}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
        {ended ? (
          <div role="status" className="mt-5 flex gap-3 rounded-[2px] border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <Icon name="timer_off" size={18} className="shrink-0 text-amber-600" />
            <p>{ended}</p>
          </div>
        ) : null}
        {error ? (
          <div role="alert" className="mt-5 flex gap-3 rounded-[2px] border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            <Icon name="error" size={18} />
            <p>{errorMessage(error, t)}</p>
          </div>
        ) : null}
        {codeForm ? (
          <form action={codeAction} className="mt-6 border-b border-slate-100 pb-6" data-sign-in-code>
            {next ? <input type="hidden" name="next" value={next} /> : null}
            <label className="text-xs font-medium text-slate-700" htmlFor="code">
              {t("code.label")}
            </label>
            <input
              id="code"
              name="code"
              required
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]{6,7}"
              maxLength={7}
              placeholder="123456"
              className={CODE_INPUT}
            />
            <button type="submit" className={`${BTN_PRIMARY} mt-4 w-full px-4 py-3 text-sm`}>
              {t("signIn")}
              <Icon name="arrow_forward" size={18} />
            </button>
          </form>
        ) : null}
        <form action={loginAction} className="mt-6">
          {next ? <input type="hidden" name="next" value={next} /> : null}
          <label className="text-xs font-medium text-slate-700" htmlFor="email">
            {t("workEmail")}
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
            className={`${codeForm ? BTN_SECONDARY : BTN_PRIMARY} mt-4 w-full px-4 py-3 text-sm`}
          >
            {dev ? t("enterLocal") : t("sendLink")}
            <Icon name="arrow_forward" size={18} />
          </button>
        </form>
        {magic && !sent && asked ? (
          <Link className="mt-3 inline-flex items-center gap-1.5 text-sm text-blue-700 hover:underline" href={loginUrl({ sent: "1" }, next)}>
            <Icon name="password" size={16} />
            {t("code.have")}
          </Link>
        ) : null}
        {notes.length ? <Notes lines={notes} /> : null}
        <p className="mt-3 text-xs leading-5 text-slate-500" data-legal-line>
          {legalLine(t)}
        </p>
        <div className="mt-6 flex gap-4 border-t border-slate-100 pt-5 text-sm">
          <Link className="text-blue-700 hover:underline" href="/">
            {t("backToSite")}
          </Link>
          <a className="text-slate-500 hover:underline" href={`mailto:${supportEmail()}`}>
            {t("needHelp")}
          </a>
        </div>
      </section>
    </main>
  );
}
