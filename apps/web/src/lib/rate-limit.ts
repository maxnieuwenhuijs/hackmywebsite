import { devFlag } from "./dev-flags";

// In-memory rate limits for one web process.
//
// The bundler can load this module more than once (pages and server actions in one
// bundle, route handlers in another). Each copy would count on its own, so the
// buckets live on globalThis: one budget per key for the whole process.
//
// One process only: a second web instance needs a shared store (docs/TODO.md).

type Bucket = {
  count: number;
  resetAt: number;
};

type Store = { buckets: Map<string, Bucket>; lastSweep: number };

const MAX_BUCKETS = 50_000;

const globalForLimits = globalThis as unknown as { __hmwRateLimits?: Store };
const store: Store = (globalForLimits.__hmwRateLimits ??= { buckets: new Map(), lastSweep: 0 });

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

/** Keeps the map bounded: expired buckets go first, then the oldest ones. */
function sweep(now: number) {
  const { buckets } = store;
  if (buckets.size <= MAX_BUCKETS) return;
  if (now - store.lastSweep >= 1_000) {
    store.lastSweep = now;
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }
  let excess = buckets.size - MAX_BUCKETS;
  for (const key of buckets.keys()) {
    if (excess <= 0) break;
    buckets.delete(key);
    excess -= 1;
  }
}

export function checkRateLimit(input: { key: string; limit: number; windowMs: number }): RateLimitResult {
  // A development switch: ignored on a real host (see dev-flags.ts).
  if (devFlag("RATE_LIMIT_DISABLED")) {
    return { allowed: true, remaining: input.limit, retryAfterSeconds: 0 };
  }
  const now = Date.now();
  const { buckets } = store;
  sweep(now);
  const current = buckets.get(input.key);
  if (!current || current.resetAt <= now) {
    buckets.delete(input.key);
    buckets.set(input.key, { count: 1, resetAt: now + input.windowMs });
    return { allowed: true, remaining: Math.max(0, input.limit - 1), retryAfterSeconds: 0 };
  }
  if (current.count >= input.limit) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
    };
  }
  current.count += 1;
  return { allowed: true, remaining: Math.max(0, input.limit - current.count), retryAfterSeconds: 0 };
}

type HeaderBag = { get(name: string): string | null };

function cleanIp(value: string | null | undefined) {
  const ip = (value || "").trim();
  if (!ip || ip.length > 45 || !/^[0-9a-fA-F:.]+$/.test(ip)) return null;
  return ip;
}

/** How many reverse proxies we run in front of the app. Each one appends the address it saw. */
function trustedProxyHops(env: Record<string, string | undefined>) {
  const raw = (env.TRUSTED_PROXY_HOPS ?? "").trim();
  if (!raw) return 1;
  const hops = Number(raw);
  return Number.isInteger(hops) && hops >= 0 && hops <= 5 ? hops : 1;
}

/**
 * The client address as our own proxy reported it.
 *
 * x-forwarded-for is a list that every proxy appends to, and a client can send any start
 * of that list itself. Only the entries our own proxies added can be trusted, so the
 * address is counted from the right: with one proxy (the default) it is the last entry.
 * TRUSTED_PROXY_HOPS=0 means there is no proxy and the header is not trusted at all.
 */
export function clientIpFromHeaders(bag: HeaderBag, env: Record<string, string | undefined> = process.env): string | null {
  const hops = trustedProxyHops(env);
  if (hops === 0) return null;
  const chain = (bag.get("x-forwarded-for") || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (chain.length === 0) return cleanIp(bag.get("x-real-ip"));
  return cleanIp(chain[Math.max(0, chain.length - hops)]);
}

export function getRequestIp(request: Request) {
  return clientIpFromHeaders(request.headers) ?? "unknown";
}

export function rateLimitResponse(result: RateLimitResult) {
  return Response.json(
    { error: "Too many requests. Try again shortly." },
    {
      status: 429,
      headers: { "Retry-After": String(result.retryAfterSeconds) },
    },
  );
}

export function resetRateLimits() {
  store.buckets.clear();
  store.lastSweep = 0;
}
