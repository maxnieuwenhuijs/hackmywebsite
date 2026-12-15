// Helpers for the sealed-report tests (tests/api/sealed-*, tests/e2e/sealed-*).

import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recoveryKitFor } from "./crypto.mjs";
import { prisma } from "./db.mjs";
import { TEST } from "./env.mjs";
import { createCustomer, createSealedReport, uniqueEmail } from "./factories.mjs";
import { Client } from "./http.mjs";

/** A customer with a verified domain, a report key and one sealed report waiting behind a delivery code. */
export async function customerWithReport({ prefix = "sealed", passphrase = `sealed passphrase ${randomUUID()}`, ...report } = {}) {
  const customer = await createCustomer({ email: uniqueEmail(prefix), verifiedDomain: true, reportKeyPassphrase: passphrase });
  const sealed = await createSealedReport({ user: customer.user, domain: customer.domain, key: customer.key, ...report });
  return { ...customer, ...sealed, passphrase };
}

/** POST /api/delivery/:token as this client. Returns { status, body, headers }. */
export async function unlock(client, token, code) {
  const response = await client.postJson(`/api/delivery/${token}`, { code });
  return { status: response.status, body: await response.json().catch(() => null), headers: response.headers };
}

/** A visitor who is not signed in, on an address of its own (the delivery limit is per address and link). */
export function visitor() {
  return new Client();
}

/** The recovery kit file of a UserKey row, as { name, mimeType, buffer } for Playwright's setInputFiles(). */
export function kitFile(keyRow) {
  return {
    name: `hackmywebsite-report-key-${keyRow.keyId}.json`,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(recoveryKitFor(keyRow), null, 2)),
  };
}

/** The link token the app derives for a delivery row (mirrors deriveDeliveryToken in src/lib/report-delivery.ts). */
export function derivedToken(deliveryId) {
  return createHmac("sha256", TEST.deliveryCodePepper).update(`delivery-token:v1:${deliveryId}`).digest("base64url");
}

export function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

/** How the app stores a delivery code (mirrors hashDeliveryCode in src/lib/report-delivery.ts). */
export function codeHmac(code) {
  return createHmac("sha256", TEST.deliveryCodePepper).update(code.trim().toUpperCase()).digest("hex");
}

/** Code, link and token from a "Sealed report ready" or "New delivery code" mail. */
export function deliveryMail(message) {
  const source = `${message.text || ""}\n${message.html || ""}`;
  const code = source.match(/\b([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})\b/)?.[1] ?? null;
  const link = source.match(/https?:\/\/[^\s"<]+\/delivery\/[A-Za-z0-9_-]+/)?.[0] ?? null;
  return { code, link, token: link ? link.split("/delivery/")[1] : null };
}

/** Where the app reads a bundle from, whatever form its storageKey has. */
export function bundleFile(bundle) {
  return path.join(TEST.reportStorageDir, bundle.storageKey.split(/[\\/]/).pop());
}

export async function latestDelivery(bundleId) {
  return prisma.deliveryCode.findFirst({ where: { bundleId }, orderBy: { createdAt: "desc" } });
}

/**
 * Every place a raw delivery secret could be left behind. Returns the names of the
 * tables whose rows for this user contain the given text.
 */
export async function tablesHolding(userId, secret) {
  const [notifications, mails, audits, codes] = await Promise.all([
    prisma.notification.findMany({ where: { userId } }),
    prisma.emailOutbox.findMany({ where: { userId } }),
    prisma.auditLog.findMany({ where: { userId } }),
    prisma.deliveryCode.findMany({ where: { userId } }),
  ]);
  const holds = (rows) => rows.some((row) => JSON.stringify(row).includes(secret));
  return [
    holds(notifications) && "Notification",
    holds(mails) && "EmailOutbox",
    holds(audits) && "AuditLog",
    holds(codes) && "DeliveryCode",
  ].filter(Boolean);
}

/**
 * A report as a scanned site could try to shape it: script, event handlers, remote
 * resources, a form, a refresh and a frame. `beacon` is a URL prefix the test watches:
 * no request to it may ever leave the browser.
 */
export function hostileReportHtml({ marker, beacon }) {
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8"><title>Hostile report</title>',
    `<meta http-equiv="refresh" content="2;url=${beacon}/refresh">`,
    `<link rel="stylesheet" href="${beacon}/style.css">`,
    `<style>body { background: url("${beacon}/background.png"); }</style>`,
    `<script>try { top.document.title = "PWNED"; top.__pwned = "script"; } catch (error) {} fetch("${beacon}/script-fetch");</script>`,
    "</head><body>",
    `<h1 id="marker">${marker}</h1>`,
    `<img src="${beacon}/pixel.png" onerror="top.__pwned = 'onerror'" alt="">`,
    `<img src="x" onerror="parent.__pwned = 'onerror-local'; new Image().src = '${beacon}/onerror'" alt="">`,
    `<form id="phish" action="${beacon}/form" method="post"><input name="passphrase" value="x"><button id="send" type="submit">Confirm your passphrase</button></form>`,
    `<iframe src="${beacon}/frame"></iframe>`,
    `<a id="out" href="${beacon}/link" target="_top">Open</a>`,
    `<svg onload="top.__pwned = 'svg'"><script>top.__pwned = "svg-script";</script></svg>`,
    "</body></html>",
  ].join("\n");
}

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..", "..");

/**
 * A report as the worker makes it: report_kit_build.mjs writes it, report-kit/bundle.mjs puts the kit's style and
 * script inside. Five findings, one of each severity, in Dutch. Built offline, in a folder of its own.
 * With `pdf` the typesetter runs too, as the last step of the worker does: report-kit/pdf.mjs puts the PDF document
 * of the report inside the file.
 */
export function kitReportHtml({ pdf = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hmw-kit-report-"));
  try {
    fs.cpSync(path.join(REPO_ROOT, "report-kit"), path.join(root, "report-kit"), { recursive: true });
    const dir = path.join(root, "scans", "scan-e2e");
    fs.mkdirSync(dir, { recursive: true });
    const severities = [["critical", "kritiek"], ["high", "hoog"], ["medium", "middel"], ["low", "laag"], ["info", "info"]];
    const findings = severities.map(([severity], i) => ({ title: `Point ${i + 1}`, severity, status: "CONFIRMED", request: "GET /x", response: "HTTP 200", evidence: "seen", impact: "i", rootCause: "r", fix: "f" }));
    const written = severities.map(([, sev], i) => ({ src_n: [i + 1], title: `Bevinding ${i + 1}`, where: "/x", sev, status: "bevestigd", status_note: "", ease: 5 - i, impact: 5 - i, lede: "Wat er mis is.", risk: "Wat het betekent.", fix: "Wat je doet.", fix_steps: ["Een stap."], proof: "Het bewijs." }));
    const job = { title: "Een taak", text: "Begin hier.", refs: [1], effort: "klein" };
    const files = {
      "scan.json": { id: "scan-e2e", url: "https://example.com", host: "example.com", startedAt: Date.UTC(2026, 11, 10, 12), status: "COMPLETE", budgetUsd: 10, spentUsd: 2, steps: 5, mode: "pentest" },
      "findings.json": { findings, tested: [] },
      "verification.json": { phase: "copy", builtAt: new Date(Date.UTC(2026, 11, 10, 13)).toISOString(), summary: { supported: 5, partial: 0, unsupported: 0 }, findings: [] },
      "content.nl.json": { verdict_title: "Het oordeel", verdict_lede: "Kort gezegd.", alert_title: "", alert_text: "", findings: written, plan: { vandaag: [job], week: [job], maand: [job] }, good: [], limits: [], glossary: [] },
      "advice.nl.json": { headline: "Advies", summary: "Samengevat.", limits: "Grenzen.", model: "test", items: [] },
    };
    for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
    // Offline: no model, and --force skips the audit of what the report says.
    const env = { ...process.env, HOME: dir, USERPROFILE: dir, DEEPSEEK_API_KEY: "", DEEPSEEK_BASE_URL: "http://127.0.0.1:9" };
    const built = spawnSync(process.execPath, [path.join(REPO_ROOT, "report_kit_build.mjs"), dir, "--lang", "nl", "--force"], { cwd: REPO_ROOT, env, encoding: "utf8" });
    if (built.status !== 0) throw new Error(`report_kit_build.mjs failed: ${built.stderr}`);
    const output = path.join(dir, "rapport.nl.html");
    const bundled = spawnSync(process.execPath, [path.join(REPO_ROOT, "report-kit", "bundle.mjs"), path.join(dir, "rapport.nl.src.html"), output], { cwd: REPO_ROOT, encoding: "utf8" });
    if (bundled.status !== 0) throw new Error(`bundle.mjs failed: ${bundled.stderr}`);
    if (pdf) {
      const set = spawnSync(process.execPath, [path.join(REPO_ROOT, "report-kit", "pdf.mjs"), "--embed", output], { cwd: REPO_ROOT, encoding: "utf8" });
      if (set.status !== 0) throw new Error(`pdf.mjs failed: ${set.stderr}`);
    }
    return fs.readFileSync(output, "utf8");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/**
 * Read a server-action form off a page now, to post it later with postForm(): a tab
 * that was left open while the page changed. `pick` gets the form's HTML.
 */
export async function captureForm(client, pagePath, pick) {
  let page = await client.get(pagePath);
  if (page.status === 500) {
    // The dev server sometimes fails one render while another route is compiling. Loading a page is safe to repeat.
    await page.arrayBuffer().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    page = await client.get(pagePath);
  }
  const html = await page.text();
  if (page.status !== 200) throw new Error(`captureForm: GET ${pagePath} answered ${page.status}`);
  const forms = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map((match) => match[0]);
  const form = forms.find(pick);
  if (!form) throw new Error(`captureForm: no matching form on ${pagePath} (found ${forms.length} forms)`);
  const fields = [];
  for (const input of form.matchAll(/<input\b[^>]*>/gi)) {
    const tag = input[0];
    const name = tag.match(/\bname="([^"]*)"/i)?.[1];
    const type = (tag.match(/\btype="([^"]*)"/i)?.[1] || "text").toLowerCase();
    if (!name || type !== "hidden") continue;
    fields.push([name, (tag.match(/\bvalue="([^"]*)"/i)?.[1] ?? "").replaceAll("&quot;", '"').replaceAll("&amp;", "&")]);
  }
  return { pagePath, fields };
}

/** Post a captured form. Returns { status, location }. */
export async function postForm(client, captured, extra = {}) {
  const body = new FormData();
  for (const [name, value] of captured.fields) body.append(name, value);
  for (const [name, value] of Object.entries(extra)) body.append(name, value === true ? "on" : String(value));
  const response = await client.fetch(captured.pagePath, {
    method: "POST",
    headers: { origin: client.baseUrl, accept: "text/html,application/xhtml+xml" },
    body,
  });
  const location = response.headers.get("location");
  await response.arrayBuffer().catch(() => undefined);
  return { status: response.status, location };
}
