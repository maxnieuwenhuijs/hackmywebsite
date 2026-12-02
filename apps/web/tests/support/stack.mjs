// Starts the whole local test stack in one process tree:
//   1. the fake Resend server (captures every outgoing mail)
//   2. the fake Stripe server (API, checkout page, signed webhooks)
//   3. a fake DNS server and a fake HTTPS site, so ownership checks run for real
//   4. the app in dev mode, with the production-like test environment from env.mjs
//
// A watchdog asks /api/health every 30 seconds. When the app stops answering three
// times in a row (a dev server that has grown too large can stall for minutes), the
// app is restarted. The fake servers keep running, so captured mail survives.
//
// Usage (from apps/web):  node tests/support/stack.mjs
// The app listens on http://localhost:3124 and uses the hmw_test database only.

import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { APP_ENV, APP_PORT, APP_URL, MAIL_PORT, STRIPE_PORT, WEB_ROOT } from "./env.mjs";
import { startFakeResend } from "./fake-resend.mjs";
import { startFakeStripe } from "./fake-stripe.mjs";
import { startVerifyFakes } from "./verify-stack.mjs";

const WATCH_EVERY_MS = 30_000;
const HEALTH_TIMEOUT_MS = 20_000;
const START_GRACE_MS = 3 * 60_000;
const FAILURES_BEFORE_RESTART = 3;

fs.mkdirSync(APP_ENV.REPORT_STORAGE_DIR, { recursive: true });

const mail = await startFakeResend({ port: MAIL_PORT });
const stripe = await startFakeStripe({ port: STRIPE_PORT, appUrl: APP_URL, webhookSecret: APP_ENV.STRIPE_WEBHOOK_SECRET });
const verifyFakes = await startVerifyFakes({ webRoot: WEB_ROOT });

const nextBin = path.join(WEB_ROOT, "node_modules", "next", "dist", "bin", "next");

let app = null;
let startedAt = 0;
let stopping = false;
let restarting = false;
let failures = 0;

function log(message) {
  console.log(`[stack] ${new Date().toISOString()} ${message}`);
}

function startApp() {
  startedAt = Date.now();
  const child = spawn(process.execPath, [nextBin, "dev", "-p", String(APP_PORT)], {
    cwd: WEB_ROOT,
    env: { ...process.env, ...APP_ENV },
    stdio: "inherit",
  });
  app = child;
  child.on("exit", (code) => {
    // An exit we caused ourselves, or one of an app we already replaced, is not the end of the stack.
    if (stopping || restarting || child !== app) return;
    void stop(code ?? 0);
  });
}

/** Ends the app and everything it started (next dev runs its server in a child process). */
function killTree(pid) {
  return new Promise((resolve) => {
    if (!pid) return resolve();
    if (process.platform === "win32") {
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
      killer.on("exit", () => resolve());
      killer.on("error", () => resolve());
      return;
    }
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
    resolve();
  });
}

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

async function waitForPortFree(port, timeoutMs = 30_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (!(await portInUse(port))) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

async function healthy() {
  try {
    const response = await fetch(`${APP_URL}/api/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    await response.arrayBuffer().catch(() => undefined);
    return response.ok;
  } catch {
    return false;
  }
}

async function restartApp(reason) {
  restarting = true;
  log(`restarting the app: ${reason}`);
  try {
    await killTree(app?.pid);
    if (!(await waitForPortFree(APP_PORT))) log(`port ${APP_PORT} is still in use after the restart; starting anyway`);
    startApp();
    log("app started again");
  } finally {
    restarting = false;
  }
}

const watchdog = setInterval(async () => {
  if (stopping || restarting || Date.now() - startedAt < START_GRACE_MS) return;
  if (await healthy()) {
    failures = 0;
    return;
  }
  failures += 1;
  log(`health check failed (${failures} of ${FAILURES_BEFORE_RESTART})`);
  if (failures < FAILURES_BEFORE_RESTART) return;
  failures = 0;
  await restartApp(`no answer from /api/health within ${HEALTH_TIMEOUT_MS / 1000} s, ${FAILURES_BEFORE_RESTART} times in a row`);
}, WATCH_EVERY_MS);

startApp();
log(`app on http://localhost:${APP_PORT} (database ${new URL(APP_ENV.DATABASE_URL).pathname.slice(1)}), mail on http://127.0.0.1:${MAIL_PORT}`);

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  clearInterval(watchdog);
  await killTree(app?.pid);
  await mail.close().catch(() => undefined);
  await Promise.resolve(stripe.close()).catch(() => undefined);
  await Promise.resolve(verifyFakes.close()).catch(() => undefined);
  process.exit(code);
}

process.on("SIGINT", () => void stop(0));
process.on("SIGTERM", () => void stop(0));
