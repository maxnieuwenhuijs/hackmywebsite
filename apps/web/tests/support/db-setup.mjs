// Brings the test database (hmw_test) in line with prisma/schema.prisma and
// seeds the baseline rows (admin user, demo customer, worker token, egress pool).
//
// Usage (from apps/web):
//   node tests/support/db-setup.mjs            push schema + seed
//   node tests/support/db-setup.mjs --reset    drop all data first, then push + seed
//
// It only ever touches the database named hmw_test.

import { spawnSync } from "node:child_process";
import path from "node:path";
import { APP_ENV, TEST_DB_NAME, WEB_ROOT } from "./env.mjs";

const url = new URL(APP_ENV.DATABASE_URL);
if (url.pathname !== `/${TEST_DB_NAME}`) {
  console.error(`Refusing to run: DATABASE_URL does not point at ${TEST_DB_NAME}.`);
  process.exit(1);
}

const env = { ...process.env, ...APP_ENV };
const reset = process.argv.includes("--reset");
const prismaBin = path.join(WEB_ROOT, "node_modules", "prisma", "build", "index.js");

function run(label, args) {
  console.log(`[db-setup] ${label}`);
  const result = spawnSync(process.execPath, args, { cwd: WEB_ROOT, env, stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`[db-setup] ${label} failed`);
    process.exit(result.status ?? 1);
  }
}

run(
  reset ? "prisma db push --force-reset" : "prisma db push",
  [prismaBin, "db", "push", "--accept-data-loss", ...(reset ? ["--force-reset"] : [])],
);
run("seed baseline rows", [path.join(WEB_ROOT, "scripts", "seed.mjs")]);
console.log("[db-setup] done");
