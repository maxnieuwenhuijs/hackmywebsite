import { cookies } from "next/headers";
import { PACKAGE_CHOICE_COOKIE, PACKAGE_CHOICE_DAYS, orderPath, packageChoiceValue, tierFromAddress } from "@/lib/packages";
import { appBaseUrl } from "@/lib/email-sender";

// Every "Start" button of the public site leads here. A button on a price card names its package:
// "/start?package=pentest", with "&premium=1" for the Elite agents ("pakket" is read too).
//
// The choice goes on to the order page in its address. A signed-out visitor is sent to sign in from
// there, and the sign-in page shows the package that was picked (src/app/login/page.tsx). A cookie
// keeps the choice as well: a new customer first proves a domain and makes a report key, and comes
// back to the order page without it in the address. The order page reads the cookie then, and the
// order action removes it (src/app/(portal)/assessments). The cookie statement names it.
//
// The cookie is set by a click only. A browser, or the router of the site, may fetch a link before
// anybody clicks it: such a request is sent on like any other, and keeps nothing. For the same
// reason a link with a package is a plain <a>, never a <Link> (tests/unit/package-choice.test.mjs).

/** A request made ahead of a click: by the browser (Sec-Purpose, Purpose, X-Moz) or by the router of the site. */
function fetchedAhead(request: Request): boolean {
  const { headers } = request;
  return (
    /prefetch|prerender/i.test(`${headers.get("sec-purpose") ?? ""} ${headers.get("purpose") ?? ""} ${headers.get("x-moz") ?? ""}`) ||
    headers.has("next-router-prefetch")
  );
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const tier = tierFromAddress(params.get("package") ?? params.get("pakket"));
  const premium = params.get("premium") === "1";
  if ((tier || premium) && !fetchedAhead(request)) {
    (await cookies()).set(PACKAGE_CHOICE_COOKIE, packageChoiceValue({ tier, premium }), {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: PACKAGE_CHOICE_DAYS * 24 * 60 * 60,
      secure: appBaseUrl().startsWith("https://"),
    });
  }
  // A path, not a full address: the browser stays on the host it asked. Never kept by a cache: the
  // answer can carry one visitor's cookie.
  return new Response(null, { status: 307, headers: { Location: orderPath(tier, premium), "Cache-Control": "no-store" } });
}
