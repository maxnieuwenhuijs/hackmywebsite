import type { NextConfig } from "next";
import path from "node:path";

// Sent with every response, whatever proxy stands in front (deploy/Caddyfile only fills
// in the ones a response lacks). No full content security policy yet: that needs a nonce
// for every script Next renders.
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), browsing-topics=()" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'" },
];

// A delivery link and a sign-in link are secrets inside the address. A page under these
// paths never passes its address on to another site, or to our own next page.
const secretLinkHeaders = [{ key: "Referrer-Policy", value: "no-referrer" }];

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  turbopack: {
    root: path.resolve("."),
  },
  outputFileTracingRoot: path.resolve("."),
  experimental: {
    workerThreads: true,
    cpus: 1,
  },
  // The local sandbox blocks the child process Next uses for `tsc`.
  // Run `tsc --noEmit` separately; production builds keep type checking on.
  typescript: {
    ignoreBuildErrors: process.env.NEXT_IGNORE_TYPES === "1",
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Later rules win for the same header name.
      { source: "/delivery/:path*", headers: secretLinkHeaders },
      { source: "/login/:path*", headers: secretLinkHeaders },
    ];
  },
};

export default nextConfig;
