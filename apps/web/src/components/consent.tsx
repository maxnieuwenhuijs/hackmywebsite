"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { CONSENT_COOKIE, CONSENT_DAYS, ORIGIN_COOKIE, ORIGIN_DAYS, consentFrom, reportedAddress, type ConsentChoice } from "@/lib/consent";
import { BTN_SECONDARY } from "@/lib/ui";
import { encodeOrigin, isInternalReferrer, landingPage, measuredPage, originOf } from "@/lib/visitor-origin";
import { useT } from "@/i18n/client";

// The question about cookies, and what follows from the answer (owner decision of 14 December 2026).
//
// A visitor of a public page who has not answered yet is asked once: may we measure visits with Google
// Analytics, and remember through which advertisement or site you reached us? Both buttons look the same
// and either answer is one click. The answer is kept in hmw_consent; the footer link asks again.
//
// After a yes, and only then:
//   - hmw_origin remembers where this browser came from (src/lib/visitor-origin.ts), so a later sign-up
//     can be counted under the right advertisement (src/lib/signup-origin.ts);
//   - the Google tag is loaded and each public page is reported as a page view. The address that goes
//     along is the page and its campaign parameters only (reportedAddress in src/lib/consent.ts).
//
// The portal, the console and addresses with a secret in them are never reported: on such a page the tag
// is switched off (the "ga-disable-<id>" switch of Google's own script), also for a visitor who walked
// there from a public page without loading a new document. In the Analytics property the page view "on
// browser history events" is off for the same reason: only this file sends page views.
//
// Without a measurement id (GA_MEASUREMENT_ID, src/app/layout.tsx) this component is not rendered: no
// question, no cookie, no tag. That is every local deployment and the test stack.

/** The footer link sends this to ask the question again. */
const ASK_EVENT = "hmw:cookie-choice";

type Tagged = Window & {
  dataLayer?: unknown[];
  gtag?: (...values: unknown[]) => void;
  hmwAnalytics?: boolean;
} & Record<string, unknown>;

type Landing = { search: string; referrer: string; path: string };

function readCookie(name: string): string | null {
  const found = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(document.cookie)?.[1];
  if (found === undefined) return null;
  try {
    return decodeURIComponent(found);
  } catch {
    return null;
  }
}

function writeCookie(name: string, value: string, days: number): void {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${days * 24 * 60 * 60}; SameSite=Lax${secure}`;
}

/** Google sets its cookies on the domain of the site, ours are on the host: clear every spelling. */
function dropCookie(name: string): void {
  const host = window.location.hostname;
  const parent = host.split(".").slice(-2).join(".");
  for (const domain of ["", `; Domain=${host}`, `; Domain=.${host}`, `; Domain=.${parent}`]) {
    document.cookie = `${name}=; Path=/; Max-Age=0${domain}`;
  }
}

/** Where this browser came from, for a visitor who agreed. The last advertisement or site wins; a direct visit keeps what was there. */
function rememberOrigin(landing: Landing): void {
  const hosts = [window.location.host];
  const known = readCookie(ORIGIN_COOKIE) !== null;
  const params = new URLSearchParams(landing.search);
  const origin = originOf({ params, referrer: landing.referrer, ownHosts: hosts });
  // A page of ours led here and its address says nothing: where the visit began is not known any more.
  if (origin.channel === "direct" && (known || isInternalReferrer(landing.referrer, hosts))) return;
  writeCookie(ORIGIN_COOKIE, encodeOrigin(origin, landingPage(landing.path)), ORIGIN_DAYS);
}

/** Loads the Google tag once. Advertising signals stay off: this measures visits, it does not build audiences. */
function startAnalytics(measurementId: string): void {
  const page = window as unknown as Tagged;
  if (page.hmwAnalytics) {
    page.gtag?.("consent", "update", { analytics_storage: "granted" });
    return;
  }
  page.hmwAnalytics = true;
  page.dataLayer = page.dataLayer ?? [];
  // Google's script reads the arguments object itself, not an array of them.
  page.gtag = function gtag() {
    // eslint-disable-next-line prefer-rest-params
    page.dataLayer?.push(arguments);
  };
  page.gtag("consent", "default", { analytics_storage: "granted", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" });
  page.gtag("js", new Date());
  page.gtag("config", measurementId, { send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false });
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`;
  document.head.appendChild(script);
}

export function Consent({ measurementId }: { measurementId: string }) {
  const pathname = usePathname();
  const t = useT("consent");
  // undefined: the cookie has not been read yet (the server renders nothing). null: no answer yet.
  const [choice, setChoice] = useState<ConsentChoice | null | undefined>(undefined);
  const [asked, setAsked] = useState(false);
  const landing = useRef<Landing | null>(null);
  const originKept = useRef(false);
  const lastView = useRef<string | null>(null);

  useEffect(() => {
    // The page this document was opened on: later pages of the same visit have no referrer of their own.
    landing.current = { search: window.location.search, referrer: document.referrer, path: window.location.pathname };
    setChoice(consentFrom(readCookie(CONSENT_COOKIE)));
    const ask = () => setAsked(true);
    window.addEventListener(ASK_EVENT, ask);
    return () => window.removeEventListener(ASK_EVENT, ask);
  }, []);

  useEffect(() => {
    if (choice === undefined) return;
    const agreed = choice === "analytics";
    const measured = agreed && measuredPage(pathname);
    (window as unknown as Tagged)[`ga-disable-${measurementId}`] = !measured;
    if (!agreed) return;
    if (!originKept.current && landing.current) {
      originKept.current = true;
      rememberOrigin(landing.current);
    }
    if (!measured) return;
    startAnalytics(measurementId);
    const address = reportedAddress(window.location.origin, window.location.pathname, window.location.search);
    // Once per page, also when React runs an effect twice in development.
    if (lastView.current === address) return;
    const before = lastView.current;
    lastView.current = address;
    // A moment later, so the title is the one of the new page.
    window.setTimeout(() => {
      (window as unknown as Tagged).gtag?.("event", "page_view", {
        page_location: address,
        page_title: document.title,
        ...(before ? { page_referrer: before } : {}),
      });
    }, 150);
  }, [choice, pathname, measurementId]);

  function answer(next: ConsentChoice) {
    writeCookie(CONSENT_COOKIE, next, CONSENT_DAYS);
    if (next === "none") {
      const page = window as unknown as Tagged;
      page[`ga-disable-${measurementId}`] = true;
      page.gtag?.("consent", "update", { analytics_storage: "denied" });
      for (const name of [ORIGIN_COOKIE, "_ga", `_ga_${measurementId.replace(/^G-/, "")}`]) dropCookie(name);
      originKept.current = false;
      lastView.current = null;
    }
    setChoice(next);
    setAsked(false);
  }

  const visible = asked || (choice === null && measuredPage(pathname));
  if (!visible) return null;
  return (
    <section
      aria-label={t("label")}
      data-consent={choice ?? "open"}
      className="fixed inset-x-0 bottom-0 z-[60] border-t border-slate-200 bg-white shadow-[0_-16px_40px_-28px_rgba(15,23,42,0.45)] print:hidden"
    >
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-6 py-5 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
        <div className="min-w-0 text-sm leading-6 text-slate-600">
          <p className="font-semibold text-slate-900">{t("title")}</p>
          <p className="mt-1 max-w-3xl">
            {t("text")}{" "}
            <Link className="text-blue-700 hover:underline" href="/legal/cookies">
              {t("more")}
            </Link>
          </p>
        </div>
        {/* Two buttons that look the same: saying no is as easy as saying yes. */}
        <div className="flex shrink-0 gap-3">
          <button type="button" data-consent-answer="none" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} onClick={() => answer("none")}>
            {t("decline")}
          </button>
          <button type="button" data-consent-answer="analytics" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} onClick={() => answer("analytics")}>
            {t("allow")}
          </button>
        </div>
      </div>
    </section>
  );
}

/** The footer link that asks the question again, so an answer can be changed at any time. */
export function ConsentLink({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <button type="button" data-consent-ask className={className} onClick={() => window.dispatchEvent(new Event(ASK_EVENT))}>
      {children}
    </button>
  );
}
