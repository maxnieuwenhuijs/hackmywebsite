import { headers } from "next/headers";
import { clientIpFromHeaders } from "@/lib/rate-limit";

// Who is calling: the client IP and user agent, recorded with authorizations,
// audit rows and abuse evidence.
//
// The IP is the entry of x-forwarded-for that our own reverse proxy added (see
// clientIpFromHeaders). It is only trustworthy when the app is reachable through
// that proxy alone: the deployment must not publish the app port.

export type RequestMeta = { ip: string | null; userAgent: string | null };

type HeaderBag = { get(name: string): string | null };

function fromHeaders(bag: HeaderBag): RequestMeta {
  const ip = clientIpFromHeaders(bag);
  const userAgent = (bag.get("user-agent") || "").trim().slice(0, 400) || null;
  return { ip, userAgent };
}

/** For server actions and server components. Never throws: outside a request it returns nulls. */
export async function requestMeta(): Promise<RequestMeta> {
  try {
    return fromHeaders(await headers());
  } catch {
    return { ip: null, userAgent: null };
  }
}

/** For route handlers, which already hold the Request. */
export function requestMetaFrom(request: Request): RequestMeta {
  return fromHeaders(request.headers);
}
