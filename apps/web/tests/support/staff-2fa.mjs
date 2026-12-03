// The second factor of staff accounts (S3c in docs/SIMULATION-OPEN-DECISIONS.md), from the test side.
//
// Every staff address, whatever its role (ADMIN_EMAILS, OPS_EMAILS, SUPPORT_EMAILS: S3d), enters
// a 6-digit code from an authenticator app before the console opens. Test staff use one known
// authenticator key, TEST.staffTotpSecret (a test value, not a real secret). This file
//   - computes codes the way an authenticator app does (RFC 6238: HMAC-SHA1, 6 digits, 30-second
//     steps). It is written again here on purpose, so the app's own code is checked against it;
//   - gives a staff test account that key (ensureStaffFactor), encrypted exactly the way
//     src/lib/staff-2fa-core.ts stores it, so a test never needs a phone;
//   - enters the code on /login/two-factor (passSecondFactor). Client.loginAs() does that for
//     every staff address, unless it is called with { secondFactor: false }.
//
// A code works once: the app refuses a 30-second step that this account already used. The
// helper therefore reads the last used step and enters the code of a step after it, waiting
// for the next step when the current and the next one are both taken.

import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { prisma } from "./db.mjs";
import { APP_ENV, TEST } from "./env.mjs";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const STEP_MS = 30_000;

/** True for an address on one of the test stack's staff lists (ADMIN_EMAILS, OPS_EMAILS, SUPPORT_EMAILS). */
export function isStaffAddress(email) {
  return TEST.staffEmails.includes(String(email || "").trim().toLowerCase());
}

/** The role the test stack gives an address: "ADMIN", "OPS", "SUPPORT" (the highest list it is on), or null. */
export function staffRoleOf(email) {
  const wanted = String(email || "").trim().toLowerCase();
  const on = (list) => String(list || "").split(",").map((value) => value.trim().toLowerCase()).includes(wanted);
  if (!wanted) return null;
  if (on(APP_ENV.ADMIN_EMAILS)) return "ADMIN";
  if (on(APP_ENV.OPS_EMAILS)) return "OPS";
  if (on(APP_ENV.SUPPORT_EMAILS)) return "SUPPORT";
  return null;
}

export function base32Decode(text) {
  const clean = String(text).toUpperCase().replace(/[\s=-]/g, "");
  const out = [];
  let bits = 0;
  let value = 0;
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error(`not a base32 key: ${JSON.stringify(char)}`);
    value = ((value << 5) | index) & 0xffffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** The 30-second step a moment falls in. */
export const stepAt = (ms = Date.now()) => Math.floor(ms / STEP_MS);

/** The code an authenticator app shows for one step (RFC 4226 truncation, 6 digits). */
export function codeForStep(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 1_000_000).padStart(6, "0");
}

/** The code an authenticator app shows at this moment. */
export const totpCode = (secret, ms = Date.now()) => codeForStep(secret, stepAt(ms));

/** Six digits that are not the code of any step the app would accept in the next minute. */
export function wrongCode(secret) {
  const now = stepAt();
  const valid = new Set([now - 1, now, now + 1, now + 2].map((step) => codeForStep(secret, step)));
  for (let number = 0; ; number++) {
    const candidate = String(number).padStart(6, "0");
    if (!valid.has(candidate)) return candidate;
  }
}

// ---------------------------------------------------------------- the stored key, as the app stores it

function key(purpose) {
  const secret = APP_ENV.AUTH_SECRET;
  if (!secret) throw new Error("The test stack has no AUTH_SECRET, so staff cannot have a second factor");
  return Buffer.from(hkdfSync("sha256", secret, "hackmywebsite.ai staff second factor", purpose, 32));
}

/** Mirrors sealText(..., "totp-secret", `totp:<userId>`) in src/lib/staff-2fa-core.ts. */
export function sealTotpSecret(secret, userId) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key("totp-secret"), iv);
  cipher.setAAD(Buffer.from(`totp:${userId}`, "utf8"));
  const body = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

/** The key a stored value holds, or null when it is not readable with this stack's secret. */
export function openTotpSecret(sealed, userId) {
  try {
    const [version, iv, tag, body] = String(sealed).split(".");
    if (version !== "v1") return null;
    const decipher = createDecipheriv("aes-256-gcm", key("totp-secret"), Buffer.from(iv, "base64url"));
    decipher.setAAD(Buffer.from(`totp:${userId}`, "utf8"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * Make sure a staff account can pass the challenge with `secret` (the known test key by default):
 * its second factor holds that key and it is not locked. Writes only when something is off.
 * Returns { userId, secret }.
 */
export async function ensureStaffFactor(email, secret = TEST.staffTotpSecret) {
  const user = await prisma.user.findUnique({ where: { email: String(email).trim().toLowerCase() }, select: { id: true, staffTwoFactor: true } });
  if (!user) throw new Error(`ensureStaffFactor: no account for ${email}`);
  const current = user.staffTwoFactor;
  const locked = Boolean(current?.lockedUntil && current.lockedUntil.getTime() > Date.now());
  if (current && !locked && openTotpSecret(current.secret, user.id) === secret) return { userId: user.id, secret };
  const sealed = sealTotpSecret(secret, user.id);
  await prisma.staffTwoFactor.upsert({
    where: { userId: user.id },
    update: { secret: sealed, lockedUntil: null, failedAttempts: 0 },
    create: { userId: user.id, secret: sealed },
  });
  return { userId: user.id, secret };
}

/**
 * The code of a step this account has not used yet: the current step, else the next one (the app
 * accepts one step either side). Waits for the next step when both are taken.
 */
export async function unusedCode(userId, secret) {
  for (;;) {
    const factor = await prisma.staffTwoFactor.findUnique({ where: { userId }, select: { lastUsedStep: true } });
    const last = factor?.lastUsedStep ?? -1;
    const now = Date.now();
    const step = [stepAt(now), stepAt(now) + 1].find((candidate) => candidate > last);
    if (step !== undefined) return codeForStep(secret, step);
    await new Promise((resolve) => setTimeout(resolve, (stepAt(now) + 1) * STEP_MS - now + 250));
  }
}

// ---------------------------------------------------------------- forms

function decodeEntities(value) {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

/** The hidden fields of the server-action form in `html` that contains `pick`, or null. */
export function actionFormFields(html, pick) {
  const form = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map((match) => match[0]).find((item) => item.includes(pick));
  if (!form) return null;
  const fields = [];
  for (const input of form.matchAll(/<input\b[^>]*>/gi)) {
    const tag = input[0];
    const name = tag.match(/\bname="([^"]*)"/i)?.[1];
    const type = (tag.match(/\btype="([^"]*)"/i)?.[1] || "text").toLowerCase();
    if (name && type === "hidden") fields.push([name, decodeEntities(tag.match(/\bvalue="([^"]*)"/i)?.[1] ?? "")]);
  }
  return fields;
}

/** Post a server-action form like a browser without JavaScript. Returns the raw response. */
export async function postActionForm(client, pagePath, fields, values = {}) {
  const body = new FormData();
  for (const [name, value] of fields) if (!(name in values)) body.append(name, value);
  for (const [name, value] of Object.entries(values)) body.append(name, String(value));
  return client.fetch(pagePath, { method: "POST", headers: { origin: client.baseUrl, accept: "text/html,application/xhtml+xml" }, body });
}

// ---------------------------------------------------------------- the challenge

/**
 * Enter the second factor for a signed-in staff session, the way staff do on /login/two-factor.
 * The account gets the known test key first (ensureStaffFactor). Returns the location the app
 * sent the session to after the code was accepted.
 */
export async function passSecondFactor(client, email, { next = "/admin", secret = TEST.staffTotpSecret } = {}) {
  const { userId } = await ensureStaffFactor(email, secret);
  const pagePath = `/login/two-factor?next=${encodeURIComponent(next)}`;
  const page = await client.get(pagePath);
  const fields = actionFormFields(await page.text(), 'name="code"');
  if (!fields) throw new Error(`passSecondFactor(${email}): no code form on ${pagePath} (status ${page.status})`);
  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await postActionForm(client, pagePath, fields, { code: await unusedCode(userId, secret) });
    await response.arrayBuffer().catch(() => undefined);
    const location = response.headers.get("location") || "";
    if (response.status === 303 && location && !/[?&]error=/.test(location)) return location;
    // Another sign-in of this account used that step a moment ago: take the next one.
    if (/[?&]error=used\b/.test(location)) continue;
    throw new Error(`passSecondFactor(${email}): the code was refused (status ${response.status}, location ${location})`);
  }
  throw new Error(`passSecondFactor(${email}): no unused code after five tries`);
}
