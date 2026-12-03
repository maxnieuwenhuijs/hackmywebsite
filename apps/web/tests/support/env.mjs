// Shared test configuration.
//
// The test stack runs the real app in dev mode against an isolated database
// (hmw_test) and a fake Resend server. Nothing here talks to the dev database,
// to the real Resend API or to Stripe.
//
// Values come from apps/web/.env.local (secrets stay there) with the overrides
// below applied on top. Import TEST from here; never read .env.local directly.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyAppEnv } from "./verify-stack.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const WEB_ROOT = path.resolve(here, "..", "..");

function parseEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[match[1]] = value;
  }
  return out;
}

const local = parseEnvFile(path.join(WEB_ROOT, ".env.local"));

export const APP_PORT = Number(process.env.TEST_APP_PORT || 3124);
export const MAIL_PORT = Number(process.env.TEST_MAIL_PORT || 3199);
export const STRIPE_PORT = Number(process.env.TEST_STRIPE_PORT || 3198);
export const APP_URL = `http://localhost:${APP_PORT}`;
export const MAIL_URL = `http://127.0.0.1:${MAIL_PORT}`;
export const STRIPE_URL = `http://127.0.0.1:${STRIPE_PORT}`;
export const TEST_DB_NAME = "hmw_test";

function testDatabaseUrl() {
  const raw = local.DATABASE_URL || "mysql://hmw:hmwpass@127.0.0.1:3308/hmw";
  const url = new URL(raw);
  url.pathname = `/${TEST_DB_NAME}`;
  return url.toString();
}

/**
 * Environment for the app under test. Production-like on purpose:
 * mail really goes out through the Resend SDK (to the fake server), there is
 * no dev email shortcut, no dev domain verification and no mock worker.
 * Tests play the worker through the real worker API.
 */
export const APP_ENV = {
  ...local,
  DATABASE_URL: testDatabaseUrl(),
  DATABASE_POOL_SIZE: "8",
  AUTH_URL: APP_URL,
  NEXT_PUBLIC_APP_URL: APP_URL,
  // Fake Resend: the SDK honours RESEND_BASE_URL.
  RESEND_API_KEY: "re_test_local_fake_key",
  RESEND_BASE_URL: MAIL_URL,
  EMAIL_FROM: "hackmywebsite.ai <no-reply@hackmywebsite.test>",
  ALLOW_DEV_EMAIL: "0",
  ALLOW_DEV_VERIFICATION: "0",
  // Kept on: a credentials provider for fast test sign-ins. Payments go through Stripe Checkout
  // against the fake Stripe server (tests/support/fake-stripe.mjs), which is the production path.
  ALLOW_DEV_LOGIN: "1",
  ALLOW_DEV_PAYMENTS: "1",
  ALLOW_DEV_ADMIN: "0",
  DEMO_MODE: "0",
  DEV_DELIVERY_CODE: "",
  // Staff, one list per role (S3d). ADMIN: the seeded admin plus one that does not exist until
  // its first sign-in. OPS and SUPPORT: one account each, created by their first sign-in.
  ADMIN_EMAILS: "admin@hackmywebsite.test,second-admin@e2e.test",
  OPS_EMAILS: "ops@e2e.test",
  SUPPORT_EMAILS: "support@e2e.test",
  // Jobs run only when a test asks for them (tests/support/jobs.mjs).
  SCHEDULER_DISABLED: "1",
  // Test-only signing secret for Resend webhooks (svix format). Not a real secret.
  RESEND_WEBHOOK_SECRET: "whsec_dGVzdC1yZXNlbmQtd2ViaG9vay1zZWNyZXQtMDEyMzQ1Njc4OQ==",
  REPORT_STORAGE_DIR: path.join(WEB_ROOT, "data", "test-reports"),
  // Fake Stripe: a test key plus a local API base. The app refuses any other combination in the stack.
  STRIPE_SECRET_KEY: "sk_test_local_fake_stack_key",
  STRIPE_WEBHOOK_SECRET: "whsec_test_local_fake_stack_secret",
  STRIPE_API_BASE: STRIPE_URL,
  COOKIE_SECURE: "0",
  HMW_TEST_STACK: "1",
  // Fake DNS and fake HTTPS site for ownership checks (tests/support/verify-stack.mjs).
  // The app honours these only on a local deployment with HMW_TEST_STACK=1, and only for loopback values.
  ...verifyAppEnv(WEB_ROOT),
};

/** What tests need to know. Secrets are read from .env.local, never hard-coded. */
export const TEST = {
  appUrl: APP_URL,
  mailUrl: MAIL_URL,
  databaseUrl: APP_ENV.DATABASE_URL,
  adminEmail: "admin@hackmywebsite.test",
  secondAdminEmail: "second-admin@e2e.test",
  /** The staff account with the Ops role (OPS_EMAILS, S3d). */
  opsEmail: "ops@e2e.test",
  /** The staff account with the Support role (SUPPORT_EMAILS, S3d). */
  supportEmail: "support@e2e.test",
  /** Every address on one of the stack's staff lists: staff, who must pass a second factor (S3c), whatever their role. */
  staffEmails: [APP_ENV.ADMIN_EMAILS, APP_ENV.OPS_EMAILS, APP_ENV.SUPPORT_EMAILS]
    .join(",")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean),
  /**
   * The authenticator key of the staff test accounts (tests/support/staff-2fa.mjs). A fixed
   * test value, not a real secret: base32, 160 bits, like the keys the app makes.
   */
  staffTotpSecret: "HMWTESTSTAFFTOTPKNOWNSECRET23456",
  resendWebhookSecret: APP_ENV.RESEND_WEBHOOK_SECRET,
  cronSecret: APP_ENV.CRON_SECRET || "",
  workerToken: APP_ENV.WORKER_TOKEN || "local-worker-token-2026",
  workerTokenPepper: APP_ENV.WORKER_TOKEN_PEPPER || "local-worker-pepper",
  deliveryCodePepper: APP_ENV.DELIVERY_CODE_PEPPER || "local-dev-pepper",
  reportStorageDir: APP_ENV.REPORT_STORAGE_DIR,
};
