// The local dev admin (src/lib/dev-admin.ts): it exists only where devFlag() allows it
// and a signing secret is set, and its cookie cannot be forged, stretched or reused late.

import { before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { register } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// dev-admin.ts imports "@/lib/dev-flags". Node knows nothing of the "@/" alias, so this
// file teaches it for the duration of the test: "@/x" is "src/x.ts".
const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
const hooks = `
  import path from "node:path";
  import { pathToFileURL } from "node:url";
  const SRC = ${JSON.stringify(src)};
  export async function resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(pathToFileURL(path.join(SRC, specifier.slice(2) + ".ts")).href, context);
    return next(specifier, context);
  }
`;
register(`data:text/javascript,${encodeURIComponent(hooks)}`, pathToFileURL(`${src}/`));

const SECRET = "unit-test-secret-0123456789";
const TTL = 12 * 60 * 60 * 1000;
let devAdmin;

before(async () => {
  devAdmin = await import("../../src/lib/dev-admin.ts");
});

beforeEach(() => {
  // A local development deployment with the switch on.
  process.env.NODE_ENV = "development";
  process.env.ALLOW_DEV_ADMIN = "1";
  process.env.AUTH_SECRET = SECRET;
  delete process.env.DEV_ADMIN_SECRET;
  delete process.env.AUTH_URL;
  delete process.env.NEXT_PUBLIC_APP_URL;
});

const forge = (payload, secret = SECRET) => `${payload}.${createHmac("sha256", secret).update(payload).digest("hex")}`;

test("a token signed here verifies here", () => {
  assert.equal(devAdmin.devAdminEnabled(), true);
  const token = devAdmin.signDevAdminToken(Date.now() + TTL);
  assert.match(token, /^admin\.\d+\.[0-9a-f]{64}$/);
  assert.equal(devAdmin.verifyDevAdminToken(token), true);
});

test("a tampered, expired, stretched or malformed token is refused", () => {
  const expiresAt = Date.now() + TTL;
  const token = devAdmin.signDevAdminToken(expiresAt);
  const [role, expires, signature] = token.split(".");

  assert.equal(devAdmin.verifyDevAdminToken(`${role}.${Number(expires) + 1}.${signature}`), false, "another expiry under the old signature");
  assert.equal(devAdmin.verifyDevAdminToken(`${role}.${expires}.${signature.replace(/.$/, signature.endsWith("0") ? "1" : "0")}`), false, "one changed character");
  assert.equal(devAdmin.verifyDevAdminToken(forge(`superadmin.${expiresAt}`)), false, "another role");
  assert.equal(devAdmin.verifyDevAdminToken(forge(`admin.${Date.now() - 1000}`)), false, "expired, even when correctly signed");
  assert.equal(devAdmin.verifyDevAdminToken(forge(`admin.${Date.now() + 365 * 24 * 60 * 60 * 1000}`)), false, "dated further ahead than a session ever lasts");
  assert.equal(devAdmin.verifyDevAdminToken(forge(`admin.${expiresAt}`, "another-secret-0123456789")), false, "signed with another secret");
  assert.equal(devAdmin.verifyDevAdminToken(token, Date.now() + TTL + 1000), false, "the same token, after its time");
  for (const junk of ["", undefined, null, "admin", "admin.123", "a.b.c.d", `admin.1e99.${signature}`, `admin.${expires}.`]) {
    assert.equal(devAdmin.verifyDevAdminToken(junk), false, JSON.stringify(junk));
  }
});

test("without a signing secret the dev admin stays off: there is no built-in secret", () => {
  delete process.env.AUTH_SECRET;
  assert.equal(devAdmin.devAdminEnabled(), false);
  assert.throws(() => devAdmin.signDevAdminToken(Date.now() + TTL), /DEV_ADMIN_SECRET or AUTH_SECRET/);
  // A token made with the secret older versions fell back to must not work.
  assert.equal(devAdmin.verifyDevAdminToken(forge(`admin.${Date.now() + TTL}`, "dev-only-insecure-secret")), false);

  process.env.AUTH_SECRET = "too-short";
  assert.equal(devAdmin.devAdminEnabled(), false, "a secret of a few characters does not count");
});

test("DEV_ADMIN_SECRET takes precedence over AUTH_SECRET", () => {
  process.env.DEV_ADMIN_SECRET = "a-dedicated-dev-secret-123";
  const token = devAdmin.signDevAdminToken(Date.now() + TTL);
  assert.equal(devAdmin.verifyDevAdminToken(token), true);
  delete process.env.DEV_ADMIN_SECRET;
  assert.equal(devAdmin.verifyDevAdminToken(token), false, "the AUTH_SECRET does not accept it");
});

test("the switch is ignored on a real host, whatever the environment says", () => {
  process.env.NODE_ENV = "production";
  process.env.AUTH_URL = "https://hackmywebsite.ai";
  assert.equal(devAdmin.devAdminEnabled(), false, "production build on a public address");

  process.env.AUTH_URL = "http://localhost:3123";
  assert.equal(devAdmin.devAdminEnabled(), true, "production build on a local address: the local preview");

  process.env.ALLOW_DEV_ADMIN = "0";
  assert.equal(devAdmin.devAdminEnabled(), false, "and off when the switch is off");
  delete process.env.ALLOW_DEV_ADMIN;
  assert.equal(devAdmin.devAdminEnabled(), false);
});

test("the cookie is not readable by scripts and lasts as long as the token", () => {
  const options = devAdmin.devAdminCookieOptions();
  assert.equal(options.httpOnly, true);
  assert.equal(options.sameSite, "lax");
  assert.equal(options.path, "/");
  assert.equal(options.maxAge, devAdmin.DEV_ADMIN_TTL_SECONDS);
  assert.equal(devAdmin.DEV_ADMIN_TTL_SECONDS, 12 * 60 * 60);
});
