import { NextResponse, type NextRequest } from "next/server";

// Tells server components which page was asked for.
//
// A layout or a guard such as requireUser() does not know the address of the page it
// protects. This proxy copies it into a request header, so a signed-out visitor can be
// sent to /login?next=<that page> and land there after signing in. The value is checked
// again before it is used (loginPathFor in src/app/login/return-path.ts): only a plain
// path on our own site is accepted.
//
// The header is always overwritten here, so a value sent by a client never survives on
// a page request. The name is repeated in the guards: keep the two in step.
const REQUEST_PATH_HEADER = "x-hmw-path";

export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  const { pathname, search } = request.nextUrl;
  const query = new URLSearchParams(search);
  // Client-side navigation adds its own cache key. It is not part of the page's address.
  query.delete("_rsc");
  const rest = query.toString();
  headers.set(REQUEST_PATH_HEADER, `${pathname}${rest ? `?${rest}` : ""}`.slice(0, 512));
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Pages only: not the API, not Next's own files, not anything with a file extension.
  matcher: ["/((?!api/|_next/|.*\\..*).*)"],
};
