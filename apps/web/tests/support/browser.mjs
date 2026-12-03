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
