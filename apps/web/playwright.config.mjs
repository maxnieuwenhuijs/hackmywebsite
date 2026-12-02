import path from "node:path";
import { defineConfig } from "@playwright/test";
import { TEST } from "./tests/support/env.mjs";

// Every run writes its traces and screenshots to its own folder, so two runs at the same
// time (one per area) do not delete each other's files. The variable is set once in the
// runner and inherited by its workers. Old folders are removed in global-setup.
const runId = (process.env.HMW_PW_RUN_ID ??= `${Date.now().toString(36)}-${process.pid}`);

// Browser tests run against the local test stack (node tests/support/stack.mjs):
// the real app in dev mode, the hmw_test database and a fake Resend server.
// They use the installed Chrome, so no browser download is needed.
// One worker on purpose: the suite shares one database and one run queue.
export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: /.*\.spec\.mjs$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  outputDir: path.join("tests", ".results", runId),
  globalSetup: "./tests/support/global-setup.mjs",
  use: {
    baseURL: TEST.appUrl,
    channel: "chrome",
    headless: true,
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    actionTimeout: 15_000,
    navigationTimeout: 60_000,
  },
});
