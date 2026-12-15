import type { NextConfig } from "next";
import path from "node:path";

// `next dev` (also the test stack) against a build.
const development = process.env.NODE_ENV !== "production";

/** The local stand-in for Stripe of a test stack (STRIPE_API_BASE): its checkout page is where the order form ends. */
function stripeStandIn(): string {
  try {
    return development && process.env.STRIPE_API_BASE ? ` ${new URL(process.env.STRIPE_API_BASE).origin}` : "";
  } catch {
    return "";
  }
}

// The content security policy: a page loads from this site and from nowhere else. Scripts, styles,
// pictures, fonts and requests of another host are refused by the browser, so a script that got
// into a page cannot fetch more code or send data to another server. The fonts and the flags are
// our own files for that reason (src/lib/site-assets.ts).
//
// - script-src and style-src allow inline code: Next writes the page's data in inline scripts, and
//   React writes style attributes. Refusing inline scripts takes a nonce per request on every
//   script Next renders; that is the next step and needs a test on a production build first.
// - data: and blob: are what the page makes itself: a QR code, the textures inside the 3D models of
//   the homepage (three.js fetches them from a blob: address, hence connect-src), and the pictures,
//   fonts and media a sealed report carries inside it (its frame inherits this policy and adds a
//   stricter one of its own, REPORT_CSP in src/app/delivery/_lib/report-crypto.ts).
// - form-action names Stripe: paying is a form on our site that ends on Stripe's checkout page.
// - A service that adds a script or a picture of another host (a chat widget) must be added here, or
//   the browser blocks it.
// - Google Analytics is the one such service (owner decision of 14 December 2026). Its tag is loaded
//   only for a visitor who agreed to it, and only on public pages (src/components/consent.tsx), but
//   the policy is one text for every visitor, so the hosts of the tag are named here: its script
//   (script-src), where it reports to (connect-src) and the picture it reports with (img-src).
// - In development React and Turbopack need eval and a websocket for live reload.
const ANALYTICS_SCRIPT = "https://*.googletagmanager.com";
const ANALYTICS_REPORT = "https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com";
const ANALYTICS_PICTURE = "https://*.google-analytics.com https://*.googletagmanager.com";

const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ""} ${ANALYTICS_SCRIPT}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${ANALYTICS_PICTURE}`,
  "font-src 'self' data:",
  "media-src 'self' data:",
  `connect-src 'self' blob:${development ? " ws: wss:" : ""} ${ANALYTICS_REPORT}`,
  "worker-src 'self'",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  `form-action 'self' https://checkout.stripe.com${stripeStandIn()}`,
  "frame-ancestors 'none'",
].join("; ");

// Sent with every response, whatever proxy stands in front (deploy/Caddyfile only fills
// in the ones a response lacks).
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), browsing-topics=()" },
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
];

// The fonts and the flags sit in a folder with a version in its name (src/lib/site-assets.ts), so a
// browser may keep them for a year: a changed file gets a new address.
const versionedAssetHeaders = [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }];

// A delivery link and a sign-in link are secrets inside the address. A page under these
// paths never passes its address on to another site, or to our own next page.
const secretLinkHeaders = [{ key: "Referrer-Policy", value: "no-referrer" }];

// The report of the demo account is a page by itself (src/app/demo/report/route.ts). "sandbox" gives it what the
// frame of a customer's report has (REPORT_FRAME_SANDBOX in src/app/delivery/_lib/report-crypto.ts): an origin of
// its own, so it cannot reach the portal. It stands here because these headers win from those of a route.
const demoReportHeaders = [{ key: "Content-Security-Policy", value: `${contentSecurityPolicy}; sandbox allow-scripts allow-modals` }];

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
      { source: "/demo/report", headers: demoReportHeaders },
      { source: "/fonts/:path*", headers: versionedAssetHeaders },
      { source: "/flags/:path*", headers: versionedAssetHeaders },
    ];
  },
};

export default nextConfig;
