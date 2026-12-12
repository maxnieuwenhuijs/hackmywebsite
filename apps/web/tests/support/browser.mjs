// Helpers for Playwright specs.

import { TEST } from "./env.mjs";
import { Client } from "./http.mjs";

/**
 * Give a browser context a signed-in session without going through the login page.
 * Uses the dev credentials provider. The magic-link flow has its own spec.
 * Staff pass their second factor on the way (Client.loginAs), unless options say
 * { secondFactor: false }.
 * Returns the API client that holds the same session, for mixed UI/API tests.
 */
export async function signIn(context, email, options = {}) {
  const client = new Client();
  await client.loginAs(email, options);
  const { hostname } = new URL(TEST.appUrl);
  await context.addCookies(
    [...client.cookies].map(([name, value]) => ({
      name,
      value,
      domain: hostname,
      path: "/",
      httpOnly: name.includes("session-token") || name.includes("csrf-token") || name.startsWith("hmw_2fa"),
      sameSite: "Lax",
    })),
  );
  return client;
}

/**
 * What a page does that the content security policy of the site forbids, or that leaves the site:
 * every rule it breaks and every request to another host. Call it before the first goto, and read
 * `await policy.found()` at the end: an empty list means the page lives on this site alone.
 */
export function trackPolicy(page) {
  const outside = [];
  const own = new URL(TEST.appUrl).hostname;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (["data:", "blob:", "about:"].includes(url.protocol)) return;
    if (url.hostname !== own && url.hostname !== "127.0.0.1" && url.hostname !== "localhost") outside.push(`outside: ${url.origin}${url.pathname}`);
  });
  const ready = page.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => window.__policy.push(`${event.violatedDirective} blocks ${event.blockedURI.slice(0, 120)}`));
  });
  return {
    ready,
    /** What was found since the last call, on the page that is open now. */
    async found() {
      const broken = await page.evaluate(() => window.__policy?.splice(0) ?? []);
      return [...new Set([...outside.splice(0), ...broken])];
    },
  };
}

/** Fail the test when the page logs a console error or throws, hydration warnings included. */
export function trackPageErrors(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    // Dev-server noise that says nothing about the app.
    if (text.includes("webpack-hmr") || text.includes("Failed to load resource: the server responded with a status of 404 (Not Found)")) return;
    // Playwright's own trace snapshotter trying to run inside the sandboxed report frame.
    if (text.includes("Blocked script execution in 'about:srcdoc'")) return;
    errors.push(`console: ${text}`);
  });
  return errors;
}
