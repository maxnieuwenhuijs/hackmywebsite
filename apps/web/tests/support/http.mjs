// A small HTTP client for API-level tests: keeps cookies like a browser,
// signs in, and can submit the app's server-action forms without JavaScript.

import { TEST } from "./env.mjs";

let ipCounter = Math.floor(Math.random() * 60_000);

/** A fresh client IP per client, so IP-keyed rate limits of one test never hit another. */
export function uniqueIp() {
  ipCounter = (ipCounter + 1) % 65_000;
  return `100.64.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
}

export class Client {
  constructor({ baseUrl = TEST.appUrl, ip = uniqueIp() } = {}) {
    this.baseUrl = baseUrl;
    this.ip = ip;
    this.cookies = new Map();
  }

  cookieHeader() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  storeCookies(response) {
    for (const line of response.headers.getSetCookie?.() || []) {
      const [pair, ...attributes] = line.split(";");
      const index = pair.indexOf("=");
      if (index < 0) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      const expired = attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute)) || value === "";
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  /** One request, no redirect following. Cookies are sent and stored. */
  async fetch(path, init = {}) {
    const url = path.startsWith("http") ? path : `${this.baseUrl}${path}`;
    const headers = new Headers(init.headers || {});
    const cookie = this.cookieHeader();
    if (cookie) headers.set("cookie", cookie);
    if (!headers.has("x-forwarded-for")) headers.set("x-forwarded-for", this.ip);
    const response = await fetch(url, { ...init, headers, redirect: "manual" });
    this.storeCookies(response);
    return response;
  }

  /** GET that follows redirects itself (so cookies set on the way are kept). Returns the final response. */
  async get(path, { maxRedirects = 6 } = {}) {
    let current = path;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const response = await this.fetch(current);
      if (response.status < 300 || response.status >= 400) return response;
      const location = response.headers.get("location");
      if (!location) return response;
      await response.arrayBuffer().catch(() => undefined);
      current = new URL(location, current.startsWith("http") ? current : `${this.baseUrl}${current}`).toString();
    }
    throw new Error(`Too many redirects from ${path}`);
  }

  async postJson(path, body, headers = {}) {
    return this.fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", origin: this.baseUrl, ...headers },
      body: JSON.stringify(body),
    });
  }

  /**
   * Sign in through the Auth.js credentials provider that ALLOW_DEV_LOGIN=1 enables.
   * Creates the user when it does not exist. An address on ADMIN_EMAILS, OPS_EMAILS or
   * SUPPORT_EMAILS is staff with that role (the highest one when it is on several lists, S3d).
   * The magic-link path is tested separately; this is the fast lane for everything else.
   *
   * Staff of every role must pass a second factor before the console opens. For them this
   * also enters the code of the known test key on /login/two-factor (tests/support/staff-2fa.mjs).
   * Pass { secondFactor: false } for a staff session that has not passed it yet.
   */
  async loginAs(email, { secondFactor = true } = {}) {
    const csrfResponse = await this.fetch("/api/auth/csrf");
    const { csrfToken } = await csrfResponse.json();
    const response = await this.fetch("/api/auth/callback/dev", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: this.baseUrl },
      body: new URLSearchParams({ csrfToken, email, callbackUrl: `${this.baseUrl}/dashboard` }),
    });
    await response.arrayBuffer().catch(() => undefined);
    const session = await this.session();
    if (!session?.user?.email || session.user.email.toLowerCase() !== email.toLowerCase()) {
      throw new Error(`loginAs(${email}) failed: status ${response.status}, location ${response.headers.get("location")}`);
    }
    if (secondFactor && TEST.staffEmails.includes(email.trim().toLowerCase())) {
      // Loaded here, so a suite that never signs in staff never opens a database connection for it.
      const { passSecondFactor } = await import("./staff-2fa.mjs");
      await passSecondFactor(this, email);
    }
    return session;
  }

  async session() {
    const response = await this.fetch("/api/auth/session");
    return response.json().catch(() => null);
  }

  /**
   * Submit a <form action={serverAction}> the way a browser without JavaScript would:
   * load the page, find the form, post its hidden action fields plus your values.
   *
   * `pick` chooses the form: a string that must appear in the form's HTML
   * (for example 'name="hostname"'), or a function (formHtml) => boolean.
   * Returns { status, location, response }. A successful action normally answers 303 with a location.
   */
  async submitActionForm(pagePath, pick, fields = {}) {
    const page = await this.get(pagePath);
    const html = await page.text();
    if (page.status !== 200) throw new Error(`submitActionForm: GET ${pagePath} answered ${page.status}`);
    const forms = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map((match) => match[0]);
    const matcher = typeof pick === "function" ? pick : (formHtml) => formHtml.includes(pick);
    const form = forms.find(matcher);
    if (!form) throw new Error(`submitActionForm: no form on ${pagePath} matches ${String(pick)} (found ${forms.length} forms)`);

    const body = new FormData();
    for (const input of form.matchAll(/<input\b[^>]*>/gi)) {
      const tag = input[0];
      const name = tag.match(/\bname="([^"]*)"/i)?.[1];
      if (!name) continue;
      const type = (tag.match(/\btype="([^"]*)"/i)?.[1] || "text").toLowerCase();
      const value = decodeEntities(tag.match(/\bvalue="([^"]*)"/i)?.[1] ?? "");
      if (type === "hidden") body.append(name, value);
      else if ((type === "radio" || type === "checkbox") && /\bchecked\b/i.test(tag) && !(name in fields)) body.append(name, value || "on");
      else if (!["radio", "checkbox", "submit", "button", "file"].includes(type) && !(name in fields) && value) body.append(name, value);
    }
    for (const [name, value] of Object.entries(fields)) {
      if (value === undefined || value === null || value === false) continue;
      body.append(name, value === true ? "on" : String(value));
    }

    const response = await this.fetch(pagePath, {
      method: "POST",
      headers: { origin: this.baseUrl, accept: "text/html,application/xhtml+xml" },
      body,
    });
    const location = response.headers.get("location");
    await response.arrayBuffer().catch(() => undefined);
    return { status: response.status, location, response };
  }
}

function decodeEntities(value) {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

/** Wait until the app answers, so a suite does not start before the dev server compiled. */
export async function waitForApp({ timeoutMs = 120_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${TEST.appUrl}/api/health`);
      if (response.ok) return true;
      lastError = `status ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`The test app at ${TEST.appUrl} did not become ready (${lastError}). Start it with: node tests/support/stack.mjs`);
}
