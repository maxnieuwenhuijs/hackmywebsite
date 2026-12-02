// Development switches must be dead on a real host, whatever the environment says.

import { test } from "node:test";
import assert from "node:assert/strict";
import { devFlag, ignoredDevFlags, isLocalDeployment } from "../../src/lib/dev-flags.ts";

const prod = (extra = {}) => ({ NODE_ENV: "production", AUTH_URL: "https://hackmywebsite.ai", ...extra });

test("a development build is always local", () => {
  assert.equal(isLocalDeployment({ NODE_ENV: "development" }), true);
  assert.equal(isLocalDeployment({ NODE_ENV: "development", AUTH_URL: "https://hackmywebsite.ai" }), true);
});

test("a production build is local only on a loopback or reserved test host", () => {
  for (const url of ["http://localhost:3123", "http://127.0.0.1:3000", "http://[::1]:3000", "http://app.localhost:3000", "https://portal.test"]) {
    assert.equal(isLocalDeployment({ NODE_ENV: "production", AUTH_URL: url }), true, url);
  }
  for (const url of ["https://hackmywebsite.ai", "https://localhost.evil.com", "https://staging.hackmywebsite.ai", "", "not a url"]) {
    assert.equal(isLocalDeployment({ NODE_ENV: "production", AUTH_URL: url }), false, url || "(empty)");
  }
});

test("NEXT_PUBLIC_APP_URL is the fallback when AUTH_URL is missing", () => {
  assert.equal(isLocalDeployment({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: "http://localhost:3123" }), true);
  assert.equal(isLocalDeployment({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: "https://hackmywebsite.ai" }), false);
});

test("every switch is ignored in production on a real host", () => {
  for (const name of ["ALLOW_DEV_LOGIN", "ALLOW_DEV_ADMIN", "ALLOW_DEV_PAYMENTS", "ALLOW_DEV_EMAIL", "ALLOW_DEV_VERIFICATION", "DEMO_MODE", "RATE_LIMIT_DISABLED"]) {
    assert.equal(devFlag(name, prod({ [name]: "1" })), false, name);
    assert.equal(devFlag(name, { NODE_ENV: "development", [name]: "1" }), true, name);
    assert.equal(devFlag(name, { NODE_ENV: "development", [name]: "0" }), false, name);
    assert.equal(devFlag(name, { NODE_ENV: "development" }), false, name);
  }
});

test("only the exact value 1 switches a flag on", () => {
  for (const value of ["true", "yes", "on", " 1", "01"]) {
    assert.equal(devFlag("ALLOW_DEV_LOGIN", { NODE_ENV: "development", ALLOW_DEV_LOGIN: value }), false, JSON.stringify(value));
  }
});

test("ignored switches are reported so startup can warn about them", () => {
  assert.deepEqual(ignoredDevFlags(prod({ ALLOW_DEV_LOGIN: "1", DEMO_MODE: "1", ALLOW_DEV_EMAIL: "0" })), ["ALLOW_DEV_LOGIN", "DEMO_MODE"]);
  assert.deepEqual(ignoredDevFlags({ NODE_ENV: "development", ALLOW_DEV_LOGIN: "1" }), []);
  assert.deepEqual(ignoredDevFlags(prod()), []);
});
