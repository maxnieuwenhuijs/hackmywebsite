// Wiring for the two fake servers that domain verification needs in the test stack:
// a DNS server (fake-dns.mjs) and an HTTPS site (fake-site.mjs).
//
// This file imports nothing from the rest of tests/support on purpose, so both
// env.mjs and stack.mjs can use it:
//
//   env.mjs    APP_ENV = { ...local, ...verifyAppEnv(WEB_ROOT), ... }
//   stack.mjs  const fakes = await startVerifyFakes({ webRoot: WEB_ROOT });  ...  await fakes.close();
//
// The app honours the VERIFY_* variables only on a local deployment that runs with
// HMW_TEST_STACK=1 (src/lib/verification-net.ts), and only for loopback addresses.

import { createHash } from "node:crypto";
import path from "node:path";
import { startFakeDns } from "./fake-dns.mjs";
import { startFakeSite } from "./fake-site.mjs";

export const VERIFY_PORTS = {
  dns: Number(process.env.TEST_DNS_PORT || 18053),
  dnsControl: Number(process.env.TEST_DNS_CONTROL_PORT || 18054),
  site: Number(process.env.TEST_SITE_PORT || 18443),
  siteControl: Number(process.env.TEST_SITE_CONTROL_PORT || 18444),
};

export const VERIFY_URLS = {
  dnsControl: `http://127.0.0.1:${VERIFY_PORTS.dnsControl}`,
  siteControl: `http://127.0.0.1:${VERIFY_PORTS.siteControl}`,
};

/** The authority certificate of the fake site. Written at every start of the fake site. */
export function verifyCaFile(webRoot) {
  return path.join(webRoot, "data", "test-verify", "ca.pem");
}

/** Environment for the app under test. Spread into APP_ENV. */
export function verifyAppEnv(webRoot) {
  return {
    VERIFY_DNS_SERVER: `127.0.0.1:${VERIFY_PORTS.dns}`,
    VERIFY_HTTPS_PORT: String(VERIFY_PORTS.site),
    VERIFY_ALLOW_ADDRESSES: "127.0.0.1",
    VERIFY_CA_FILE: verifyCaFile(webRoot),
    AUTHORIZATION_STORAGE_DIR: path.join(webRoot, "data", "test-authorizations"),
  };
}

/** Start both fake servers on the fixed test ports. Returns { dns, site, close }. */
export async function startVerifyFakes({ webRoot, quiet = false } = {}) {
  const dns = await startFakeDns({ port: VERIFY_PORTS.dns, controlPort: VERIFY_PORTS.dnsControl, quiet });
  const site = await startFakeSite({
    port: VERIFY_PORTS.site,
    controlPort: VERIFY_PORTS.siteControl,
    caFile: webRoot ? verifyCaFile(webRoot) : null,
    quiet,
  });
  return {
    dns,
    site,
    close: async () => {
      await Promise.allSettled([dns.close(), site.close()]);
    },
  };
}

/**
 * The value a domain row must publish (TXT record, file or meta tag). Mirrors
 * publishValue() in src/lib/verification-core.ts; a unit test keeps the two equal.
 * Use it for fixture domains. A test that goes through the UI should read the value from the page.
 */
export function publishValueFor(domain) {
  const digest = createHash("sha256")
    .update(`hackmywebsite-verification:v1:${domain.id}:${domain.verificationVersion ?? 1}`)
    .digest("hex");
  return `hmw-verify=${digest.slice(0, 40)}`;
}
