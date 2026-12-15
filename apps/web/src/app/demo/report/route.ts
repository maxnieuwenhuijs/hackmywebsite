import { hardenReportHtml } from "@/app/delivery/_lib/report-crypto";
import { getSessionUser } from "@/lib/authz";
import { demoReportHtml } from "@/lib/demo-account";
import { isDemoEmail } from "@/lib/demo-account-core";

// The report of the demo test (src/lib/demo-account.ts), for whoever is signed in to the demo account.
//
// A customer's report is opened in the browser of that customer, in a frame with a policy of its own. This one is
// a page by itself under the same two limits: the policy inside the document (hardenReportHtml: only the report's
// own scripts run and nothing is loaded from elsewhere) and an origin of its own (demoReportHeaders in next.config.ts).

export const dynamic = "force-dynamic";

function to(location: string) {
  return new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
}

export async function GET() {
  const user = await getSessionUser();
  if (!isDemoEmail(user?.email)) return to("/demo");
  const html = await demoReportHtml();
  if (!html) return to("/dashboard");
  return new Response(hardenReportHtml(html), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}
