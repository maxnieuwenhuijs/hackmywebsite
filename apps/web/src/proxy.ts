import { NextResponse, type NextRequest } from "next/server";
import { DEFAULT_LOCALE, REQUEST_LOCALE_HEADER, prefixLocale, splitLocalePath } from "@/i18n/config";

// Tells server components which page was asked for, and in which language.
//
// 1. The page. A layout or a guard such as requireUser() does not know the address of the page it
//    protects. This proxy copies it into a request header, so a signed-out visitor can be sent to
//    /login?next=<that page> and land there after signing in. The value is checked again before
//    it is used (loginPathFor in src/app/login/return-path.ts): only a plain path on our own site
//    is accepted.
//
// 2. The language. Four kinds of public page have an address per language ("/nl/guides/<slug>",
//    see "Language addresses" in src/i18n/config.ts). The page itself lives at the address without
//    a prefix, so a language address is rewritten to it and the language travels in a second
//    header, which getLocale() reads before the cookie (src/i18n/server.ts). English has no
//    prefix: "/en/guides/<slug>" is sent on to "/guides/<slug>" for good, so English never has
//    two addresses. A prefix in front of any other page ("/nl/login", "/nl/nothing-here") is not
//    an address: the request is not rewritten and is not found. Only the language travels along,
//    so the page that says "not found" is in the language that was asked for.
//
// Both headers are always overwritten or removed here, so a value sent by a client never survives
// on a page request. The first name is repeated in the guards: keep the two in step.
const REQUEST_PATH_HEADER = "x-hmw-path";

export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  const { pathname, search } = request.nextUrl;
  const query = new URLSearchParams(search);
  // Client-side navigation adds its own cache key. It is not part of the page's address.
  query.delete("_rsc");
  const rest = query.toString();
  headers.set(REQUEST_PATH_HEADER, `${pathname}${rest ? `?${rest}` : ""}`.slice(0, 512));
  headers.delete(REQUEST_LOCALE_HEADER);

  const address = splitLocalePath(pathname);
  if (!address.locale) {
    const asked = prefixLocale(pathname);
    if (asked) headers.set(REQUEST_LOCALE_HEADER, asked);
    return NextResponse.next({ request: { headers } });
  }

  const target = request.nextUrl.clone();
  target.pathname = address.path;
  if (address.locale === DEFAULT_LOCALE) return NextResponse.redirect(target, 308);
  headers.set(REQUEST_LOCALE_HEADER, address.locale);
  return NextResponse.rewrite(target, { request: { headers } });
}

export const config = {
  // Pages only: not the API, not Next's own files, not anything with a file extension.
  matcher: ["/((?!api/|_next/|.*\\..*).*)"],
};
