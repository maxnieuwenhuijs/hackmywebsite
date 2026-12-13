// Helpers for the customer-journey browser specs (customer-journey, queue,
// live-updates), and a few page helpers the area specs share
// (wallet figures, run page, delivery form). Only what the other helpers in this
// folder do not offer. Everything goes through the app, with one exception that the
// global run queue forces on every suite: abandonRun() closes a run a failed test
// left open.

import fs from "node:fs";
import { expect } from "@playwright/test";
import { prisma } from "./db.mjs";
import { TEST } from "./env.mjs";
import { Client, uniqueIp, waitForApp } from "./http.mjs";
import { linkFrom, matchFrom, waitForMail } from "./mail.mjs";
import { closeRuns } from "./runs.mjs";
import { WorkerClient } from "./worker.mjs";

const OPEN = ["QUEUED", "PENDING_VERIFICATION", "RUNNING", "REPORTING"];
const WORKING = ["RUNNING", "REPORTING"];

export function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** "+€50.00", "-€50.00" and "€1,000.00" become signed cents. */
export function cents(text) {
  const number = Number(String(text).replace(/[^0-9.-]/g, ""));
  if (!Number.isFinite(number)) throw new Error(`No amount in "${text}"`);
  return Math.round(number * 100);
}

// ---------------------------------------------------------------- run queue

/**
 * Finish a run this suite created, whatever state a failed test left it in: a run a
 * worker holds is reported as failed through the worker API (nothing is charged), any
 * other open run is closed in the test database and its hold released. Safe to call twice.
 * Before a test claims, empty the queue with drainQueue() from runs.mjs.
 */
export async function abandonRun(runId, worker = new WorkerClient()) {
  if (!runId) return;
  const run = await prisma.run.findUnique({ where: { id: runId }, select: { status: true, workerId: true } });
  if (!run || !OPEN.includes(run.status)) return;
  if (run.workerId && WORKING.includes(run.status)) {
    const done = await worker.complete(runId, { status: "FAILED", error: "Abandoned by the e2e suite" });
    if (done.status === 200) return;
  }
  await closeRuns([runId]);
}

/**
 * The seeded worker for a long test. The dev server restarts itself when it runs low on
 * memory, and a call that is under way at that moment fails with "fetch failed". Such a
 * call waits until the app answers its health check again and is then sent once more.
 * Every worker call may be repeated: upload, events and progress are idempotent, and a
 * claim or completion that did get through answers the repeat with a refusal the test sees.
 */
export function patientWorker(options) {
  const worker = new WorkerClient(options);
  const plainCall = worker.call.bind(worker);
  worker.call = async (method, path, body) => {
    try {
      return await plainCall(method, path, body);
    } catch (error) {
      if (!(error instanceof TypeError) || !/fetch failed/i.test(String(error.message))) throw error;
      await waitForApp();
      return plainCall(method, path, body);
    }
  };
  return worker;
}

/**
 * Queue a run through the real server action, without a browser. For tests that
 * only need a queued run as their starting point. The customer needs balance that
 * covers the package price (a Quick scan is €249), a verified domain and a report key
 * (runCustomer in runs.mjs). Returns the run id.
 */
export async function queueRunOverHttp({ email, domainId, tier = "RECON" }) {
  const client = new Client();
  await client.loginAs(email);
  const result = await client.submitActionForm("/assessments/new", "data-new-test", {
    domainId,
    tier,
    consent: true,
  });
  const runId = result.location?.match(/\/assessments\/([a-z0-9]+)$/)?.[1];
  if (result.status !== 303 || !runId || runId === "new") {
    throw new Error(`queueRunOverHttp: expected a redirect to the run page, got ${result.status} ${result.location}`);
  }
  return runId;
}

/** The HTML a test worker seals. The marker proves in the browser that this exact plaintext came back. */
export function reportHtml({ host, marker }) {
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8"><title>Sealed assessment report</title></head>',
    `<body><h1>Assessment report for ${host}</h1>`,
    `<p id="marker">${marker}</p>`,
    "<p>Written by the end-to-end test worker.</p></body></html>",
  ].join("\n");
}

// ------------------------------------------------------------------ browser

/**
 * Make the delivery API see this browser context as a visitor from another address,
 * for the limit that is keyed on client IP and delivery link.
 * Do not use the extraHTTPHeaders context option for this: it also adds the header
 * to the cross-origin font requests (fonts.gstatic.com), their CORS preflight then
 * fails and every page logs console errors. Do not combine it with
 * ownNetworkAddress() from mail-area.mjs on one context: the route that was added
 * last answers first.
 */
export async function visitFromAnotherAddress(context, ip = uniqueIp()) {
  await context.route("**/api/delivery/**", (route) =>
    route.continue({ headers: { ...route.request().headers(), "x-forwarded-for": ip } }),
  );
  return ip;
}

/** The app's cookies of a context: one customer's session, to carry from test to test with context.addCookies(). */
export async function sessionCookies(context) {
  const { hostname } = new URL(TEST.appUrl);
  return (await context.cookies()).filter((cookie) => cookie.domain.replace(/^\./, "") === hostname);
}

/**
 * Client components ignore typing and clicks until React has hydrated them.
 * Wait for that on the control you are about to use.
 */
export async function hydrated(locator) {
  await locator.evaluate(
    (element) =>
      new Promise((resolve) => {
        const check = () => {
          if (Object.keys(element).some((key) => key.startsWith("__reactProps$"))) requestAnimationFrame(() => resolve(true));
          else setTimeout(check, 20);
        };
        check();
      }),
  );
  return locator;
}

/**
 * The lines collected by trackPageErrors() that say something about the app.
 * Dropped: the "Blocked script execution in 'about:srcdoc'" lines that Playwright's
 * own trace snapshotter causes in the sandboxed report frame (the config traces
 * every test), and the "Failed to load resource" lines for refusals a test
 * provokes on purpose (pass their status codes in allowStatus).
 */
export function appErrors(errors, { allowStatus = [] } = {}) {
  return errors.filter((line) => {
    if (line.includes("Blocked script execution in 'about:srcdoc'")) return false;
    return !allowStatus.some((status) => line.includes(`the server responded with a status of ${status} `));
  });
}

// ------------------------------------------------------------- step by step

/** The heading of the step in view. The other steps of a flow can be on the page as well, hidden. */
export function stepHeading(page) {
  return page.locator("[data-step-heading]").filter({ visible: true });
}

/** The big button of the step in view that leads to the next one. */
export function nextButton(page) {
  return page.locator("[data-step-next]").filter({ visible: true });
}

/** "Back" above the step in view. */
export function backButton(page) {
  return page.locator("[data-step-back]");
}

// ---------------------------------------------------------------- dashboard

/** The "Getting started" checklist on the dashboard. */
export function gettingStarted(page) {
  const section = page.locator("section").filter({ has: page.getByRole("heading", { name: "Getting started" }) });
  return {
    section,
    progress: section.getByText(/^\d of \d done$/),
    step: (number) => section.getByRole("listitem").nth(number - 1),
    stepLabel: (number) => section.getByRole("listitem").nth(number - 1).getByText(/^Step \d/),
    callToAction: section.getByRole("link", { name: "Do this now" }),
  };
}

/** One of the four number cards at the top of the dashboard or of a run page, by its label. */
export function statCard(page, label) {
  return page.locator("p", { hasText: new RegExp(`^${escapeRegExp(label)}$`) }).locator("xpath=ancestor::div[contains(@class,'border')][1]");
}

/** One of the three "ready / needed" cards /assessments/new shows while a run cannot be queued yet, by its title. */
export function requirementCard(page, title) {
  return page.locator("p", { hasText: new RegExp(`^${escapeRegExp(title)}$`) }).locator("xpath=..");
}

// ------------------------------------------------------------------- wallet

/** The three amounts in the balance card of /wallet, in cents. */
export async function walletFigures(page) {
  const available = await page.getByText("Available now", { exact: true }).locator("xpath=following-sibling::p[1]").innerText();
  const balance = await page.getByText(/^Balance €/).innerText();
  const held = await page.getByText(/^Held €/).innerText();
  return { availableCents: cents(available), balanceCents: cents(balance), heldCents: cents(held) };
}

function ledgerCard(page) {
  return page.getByRole("heading", { name: "Ledger", exact: true }).locator("xpath=../..");
}

// The page shows the kind of a ledger row as a word, in capitals.
const ENTRY_KINDS = new Map(
  Object.entries(JSON.parse(fs.readFileSync(new URL("../../messages/en.json", import.meta.url), "utf8")).portal.wallet.entryKind).map(([kind, word]) => [word.toUpperCase(), kind]),
);
const entryKind = (word) => ENTRY_KINDS.get(word.toUpperCase()) ?? word;

/** The ledger on /wallet as [{ kind, cents }], newest first as the page shows it. */
export async function ledgerRows(page) {
  const texts = await ledgerCard(page).locator("xpath=./div[2]/div").allInnerTexts();
  return texts.map((text) => {
    const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
    return { kind: entryKind(lines[0]), cents: cents(lines.at(-1)) };
  });
}

/**
 * The ledger rows on /wallet that link to one run, newest first, as
 * [kind, what the row says, cents, available after in cents].
 */
export async function ledgerOfRun(page, runId) {
  const rows = ledgerCard(page).locator("xpath=./div[2]/div").filter({ has: page.locator(`a[href="/assessments/${runId}"]`) });
  const texts = await rows.allInnerTexts();
  return texts.map((text) => {
    const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
    return [entryKind(lines[0]), lines[1], cents(lines.at(-1)), cents(text.match(/available after (-?€[\d,.]+)/)[1])];
  });
}

// ------------------------------------------------------------------ domains

/** The one-line message /domains shows after an action. */
export function domainFlash(page) {
  return page.locator("[data-flash]");
}

/** The screens of one domain on /domains. */
export function domainPanel(page, host) {
  return page.getByRole("region", { name: `Verification of ${host}` });
}

/** A status chip inside a container on /domains: pending, verified, expired, revoked or review. */
export function domainChip(container, state) {
  return container.locator(`[data-state="${state}"]`);
}

// ---------------------------------------------------------------- run pages

/** The first two steps of a new test: the site and the package. The price and the authorization are in view after it. */
export async function chooseTest(page, { host, tier = "RECON" }) {
  await page.goto("/assessments/new");
  await expect(stepHeading(page)).toHaveText("Which site do we test?");
  await hydrated(nextButton(page));
  await page.getByRole("radio", { name: new RegExp(escapeRegExp(host)) }).check();
  await nextButton(page).click();
  await expect(stepHeading(page)).toHaveText("Which package?");
  await page.locator(`input[name="tier"][value="${tier}"]`).check();
  await nextButton(page).click();
  await expect(stepHeading(page)).toHaveText("Agree and start");
}

/**
 * Go through the steps of a new test like a customer and start it from the balance, which must cover
 * the package price. Returns the run id from the run page URL.
 */
export async function queueAssessment(page, { host, tier = "RECON", consent = true }) {
  await chooseTest(page, { host, tier });
  if (consent) await page.locator('input[name="consent"]').check();
  await page.locator(`button[data-start="${tier}"]`).click();
  await page.waitForURL(/\/assessments\/(?!new$)[a-z0-9]+$/);
  return runIdFromUrl(page.url());
}

export function runIdFromUrl(url) {
  return new URL(url).pathname.split("/").pop();
}

/** The status chip next to the hostname on a run page. */
export function runStatusBadge(page) {
  return page.locator("h1").locator("xpath=../following-sibling::span[1]");
}

export function swarmPanel(page) {
  return page.getByRole("region", { name: "Swarm thinking" });
}

/** The "Final report" card on a run page. Its data-final-report-card attribute is the state of the delivery code. */
export function finalReportCard(page) {
  return page.locator("[data-final-report-card]");
}

// ----------------------------------------------------------------- delivery

const DELIVERY_CODE = /\b([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})\b/;

/** Code and link from a "Sealed report ready" or "New delivery code" mail. */
export function deliveryFromMail(message) {
  const code = matchFrom(message, DELIVERY_CODE)?.[1] ?? null;
  const link = linkFrom(message, /https?:\/\/[^\s"<]+\/delivery\/[A-Za-z0-9_-]+/);
  return { code, link, token: link ? link.split("/delivery/")[1] : null };
}

/** A code with the right shape that the app can never issue: its alphabet has no letter O. */
export function impossibleCode(index = 1) {
  return `OOOO-OOOO-${String(index).padStart(4, "O")}`;
}

/** Every POST to the delivery API this page makes from now on: one per code that reached the server. */
export function watchUnlocks(page) {
  const unlocks = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/delivery/")) unlocks.push(request.url());
  });
  return unlocks;
}

/**
 * Fill the delivery form and return its button, without pressing it. For the cases
 * that end in the browser and never send the code (no kit, a wrong passphrase).
 * `kit` is a recovery kit file as { name, mimeType, buffer } or a path: a visitor who
 * is not signed in as the owner needs it. It is page state: pass it again after every
 * goto or reload.
 */
export async function fillDeliveryForm(page, { code, passphrase, kit }) {
  const button = page.getByRole("button", { name: "Open sealed report" });
  await hydrated(button);
  if (kit) {
    // The page reads the file in the background: wait until it says so. A kit that is already loaded stays loaded.
    const loaded = page.getByText(/Recovery kit for key \S+ loaded\. It stays in this browser\./);
    if ((await loaded.count()) === 0) {
      await page.getByLabel("Recovery kit file").setInputFiles(kit);
      await expect(loaded).toBeVisible({ timeout: 30_000 });
    }
  }
  await page.getByLabel("48-hour delivery code").fill(code);
  await page.getByLabel("Report passphrase").fill(passphrase);
  return button;
}

/**
 * Type the code and the passphrase into the delivery form and submit it.
 * Returns the answer of POST /api/delivery/:token as { status, body, request } so a
 * test can tell two identical error messages apart. Only for a right passphrase:
 * a wrong one is caught in the browser and no request follows (use fillDeliveryForm).
 */
export async function submitDeliveryForm(page, { code, passphrase, kit }) {
  const button = await fillDeliveryForm(page, { code, passphrase, kit });
  const answered = page.waitForResponse((response) => response.url().includes("/api/delivery/") && response.request().method() === "POST");
  await button.click();
  const response = await answered;
  return { status: response.status(), body: await response.json().catch(() => null), request: response.request() };
}

/** The decrypted report inside the sandboxed preview frame. */
export function reportFrame(page) {
  return page.frameLocator('iframe[title^="Sealed report for"]');
}

/**
 * An opened report fills the window. Its downloads (HTML, ZIP) and the facts about them (the hash, the
 * key, the sentence about a downloaded file) sit behind the Download button of the bar: open that panel.
 */
export async function openReportDownloads(page) {
  const button = page.getByRole("button", { name: "Download", exact: true });
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  await page.getByTestId("download-note").waitFor();
}

/**
 * Click "Email me a new code" on the run page as the signed-in owner and read the
 * new mail. Returns { message, code, link, token }. A report gets at most six new
 * codes per hour.
 */
export async function requestNewDeliveryCode(page, { runId, email }) {
  const since = Date.now();
  await page.goto(`/assessments/${runId}`);
  // The stack is shared with other suites: the action behind the button can take many seconds.
  await finalReportCard(page).getByRole("button", { name: "Email me a new code" }).click({ timeout: 60_000 });
  await page.waitForURL(/reissued=1/);
  await expect(page.getByText("A new delivery code was created. The old code no longer works.")).toBeVisible({ timeout: 60_000 });
  const message = await waitForMail({ to: email, subject: "New delivery code", since, timeoutMs: 60_000 });
  return { message, ...deliveryFromMail(message) };
}
