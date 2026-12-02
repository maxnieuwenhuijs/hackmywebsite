import { netConfigFromEnv, testHooksActive } from "@/lib/verification-net";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Lets the test suite see whether this app was started with the fake DNS server and
// the fake HTTPS site (tests/support/verify-stack.mjs). On a real host the overrides
// are never honoured, netConfigFromEnv() returns {} and this route does not exist.

export async function GET() {
  const config = netConfigFromEnv();
  if (!testHooksActive(config)) return new Response("Not found", { status: 404 });
  return Response.json({
    active: true,
    dns: Boolean(config.dnsServers?.length),
    https: Boolean(config.httpsPort),
    loopback: Boolean(config.allowAddresses?.length),
    authority: Boolean(config.caFile),
  });
}
