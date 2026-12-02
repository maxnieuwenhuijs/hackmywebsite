import { promises as fs } from "node:fs";
import path from "node:path";
import { TEST } from "./env.mjs";
import { waitForApp } from "./http.mjs";

const RESULTS = path.resolve("tests", ".results");
const KEEP_MS = 24 * 60 * 60 * 1000;

/** Every run has its own results folder (playwright.config.mjs). Remove the ones older than a day. */
async function removeOldResults() {
  const entries = await fs.readdir(RESULTS, { withFileTypes: true }).catch(() => []);
  const current = process.env.HMW_PW_RUN_ID;
  for (const entry of entries) {
    if (entry.name === current) continue;
    const target = path.join(RESULTS, entry.name);
    const stat = await fs.stat(target).catch(() => null);
    if (!stat || Date.now() - stat.mtimeMs < KEEP_MS) continue;
    await fs.rm(target, { recursive: true, force: true }).catch(() => {});
  }
}

export default async function globalSetup() {
  await removeOldResults();
  await waitForApp();
  const mail = await fetch(`${TEST.mailUrl}/__health`).catch(() => null);
  if (!mail?.ok) {
    throw new Error(`The fake Resend server at ${TEST.mailUrl} is not running. Start the stack with: node tests/support/stack.mjs`);
  }
}
