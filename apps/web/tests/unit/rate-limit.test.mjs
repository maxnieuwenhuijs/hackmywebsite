// Rate limits and the client address they are keyed on. Pure: no app, no database.

import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// The app's TypeScript files import each other without an extension. Node needs one.
register(
  `data:text/javascript,${encodeURIComponent(
    `export async function resolve(specifier, context, next) {
       try { return await next(specifier, context); }
       catch (error) {
         if (specifier.startsWith(".") && !/\\.[a-z]+$/i.test(specifier)) return next(specifier + ".ts", context);
         throw error;
       }
     }`,
  )}`,
  import.meta.url,
);
const { checkRateLimit, clientIpFromHeaders, getRequestIp, resetRateLimits } = await import("../../src/lib/rate-limit.ts");

const bag = (headers) => ({ get: (name) => headers[name.toLowerCase()] ?? null });

test("a key is blocked after its limit and says when to retry", () => {
  resetRateLimits();
  const options = { key: "test:route", limit: 3, windowMs: 60_000 };
  assert.equal(checkRateLimit(options).allowed, true);
  assert.equal(checkRateLimit(options).allowed, true);
  const third = checkRateLimit(options);
  assert.equal(third.allowed, true);
  assert.equal(third.remaining, 0);
  const blocked = checkRateLimit(options);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterSeconds >= 1 && blocked.retryAfterSeconds <= 60);
});

test("the window opens again when it has passed", async () => {
  resetRateLimits();
  const short = { key: "test:short", limit: 1, windowMs: 20 };
  assert.equal(checkRateLimit(short).allowed, true);
  assert.equal(checkRateLimit(short).allowed, false);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(checkRateLimit(short).allowed, true);
});

test("keys do not share a budget", () => {
  resetRateLimits();
  const separate = { limit: 1, windowMs: 60_000 };
  assert.equal(checkRateLimit({ ...separate, key: "ip:a" }).allowed, true);
  assert.equal(checkRateLimit({ ...separate, key: "ip:b" }).allowed, true);
  assert.equal(checkRateLimit({ ...separate, key: "ip:a" }).allowed, false);
});

test("a second copy of the module counts on the same budget", async () => {
  resetRateLimits();
  // The bundler loads the module once per bundle. A query string gives Node a second copy too.
  const copy = await import("../../src/lib/rate-limit.ts?second-bundle");
  assert.notEqual(copy.checkRateLimit, checkRateLimit);
  const options = { key: "test:shared", limit: 2, windowMs: 60_000 };
  assert.equal(checkRateLimit(options).allowed, true);
  assert.equal(copy.checkRateLimit(options).allowed, true);
  assert.equal(checkRateLimit(options).allowed, false);
  assert.equal(copy.checkRateLimit(options).allowed, false);
});

test("the map stays bounded when someone floods it with new keys", () => {
  resetRateLimits();
  const first = { key: "flood:first", limit: 5, windowMs: 60_000 };
  checkRateLimit(first);
  for (let index = 0; index < 50_200; index += 1) {
    checkRateLimit({ key: `flood:${index}`, limit: 5, windowMs: 60_000 });
  }
  const store = globalThis.__hmwRateLimits;
  assert.ok(store.buckets.size <= 50_001, `size ${store.buckets.size}`);
  assert.equal(store.buckets.has("flood:first"), false, "the oldest bucket made room");
  assert.equal(store.buckets.has("flood:50199"), true);
  resetRateLimits();
});

test("the switch that turns limits off works locally and is dead on a real host", () => {
  const before = { ...process.env };
  try {
    resetRateLimits();
    const options = { key: "test:switch", limit: 1, windowMs: 60_000 };
    process.env.RATE_LIMIT_DISABLED = "1";
    process.env.NODE_ENV = "development";
    assert.equal(checkRateLimit(options).allowed, true);
    assert.equal(checkRateLimit(options).allowed, true, "off on a local deployment");

    process.env.NODE_ENV = "production";
    process.env.AUTH_URL = "https://hackmywebsite.ai";
    resetRateLimits();
    assert.equal(checkRateLimit(options).allowed, true);
    assert.equal(checkRateLimit(options).allowed, false, "still enforced on a real host");
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
    resetRateLimits();
  }
});

test("the client address is the one our own proxy added, not what the client sent", () => {
  const one = {};
  // One proxy (the default): the last entry is ours, anything before it came from the client.
  assert.equal(clientIpFromHeaders(bag({ "x-forwarded-for": "203.0.113.9" }), one), "203.0.113.9");
  assert.equal(clientIpFromHeaders(bag({ "x-forwarded-for": "10.0.0.1, 203.0.113.9" }), one), "203.0.113.9");
  assert.equal(clientIpFromHeaders(bag({ "x-forwarded-for": "127.0.0.1,  198.51.100.4 , 203.0.113.9" }), one), "203.0.113.9");
  assert.equal(clientIpFromHeaders(bag({ "x-forwarded-for": "2001:db8::1" }), one), "2001:db8::1");
  assert.equal(clientIpFromHeaders(bag({ "x-forwarded-for": "::ffff:127.0.0.1" }), one), "::ffff:127.0.0.1");
});

test("two proxies in a row: the address is the second entry from the right", () => {
  const two = { TRUSTED_PROXY_HOPS: "2" };
  assert.equal(clientIpFromHeaders(bag({ "x-forwarded-for": "6.6.6.6, 198.51.100.4, 172.18.0.2" }), two), "198.51.100.4");
  // Fewer entries than proxies: the request skipped one, take what there is.
  assert.equal(clientIpFromHeaders(bag({ "x-forwarded-for": "198.51.100.4" }), two), "198.51.100.4");
});

test("without a proxy the header is not trusted at all", () => {
  const none = { TRUSTED_PROXY_HOPS: "0" };
  assert.equal(clientIpFromHeaders(bag({ "x-forwarded-for": "203.0.113.9", "x-real-ip": "203.0.113.9" }), none), null);
});

test("a nonsense proxy count falls back to one proxy", () => {
  for (const value of ["-1", "6", "1.5", "many", " "]) {
    assert.equal(clientIpFromHeaders(bag({ "x-forwarded-for": "10.0.0.1, 203.0.113.9" }), { TRUSTED_PROXY_HOPS: value }), "203.0.113.9", JSON.stringify(value));
  }
});

test("x-real-ip is the fallback and garbage is never used as an address", () => {
  assert.equal(clientIpFromHeaders(bag({ "x-real-ip": "203.0.113.9" }), {}), "203.0.113.9");
  assert.equal(clientIpFromHeaders(bag({}), {}), null);
  assert.equal(clientIpFromHeaders(bag({ "x-forwarded-for": "<script>alert(1)</script>" }), {}), null);
  assert.equal(clientIpFromHeaders(bag({ "x-forwarded-for": "203.0.113.9, not-an-address" }), {}), null);
  assert.equal(clientIpFromHeaders(bag({ "x-forwarded-for": "1".repeat(60) }), {}), null);
});

test("getRequestIp gives a usable key for a Request", () => {
  const before = process.env.TRUSTED_PROXY_HOPS;
  delete process.env.TRUSTED_PROXY_HOPS;
  try {
    assert.equal(getRequestIp(new Request("http://localhost/", { headers: { "x-forwarded-for": "1.1.1.1, 203.0.113.9" } })), "203.0.113.9");
    assert.equal(getRequestIp(new Request("http://localhost/")), "unknown");
  } finally {
    if (before !== undefined) process.env.TRUSTED_PROXY_HOPS = before;
  }
});
