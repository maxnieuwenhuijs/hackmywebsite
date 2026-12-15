// The portal shows a report in a frame that runs a script only when the sha256 of its text is on a list
// (REPORT_SCRIPT_HASHES in apps/web/src/app/delivery/_lib/report-crypto.ts). Anything else in a report, a script a
// scanned site got into it included, never runs there.
//
// This test builds a report the way the worker does (report_kit_build.mjs, then report-kit/bundle.mjs) and checks
// that every script in it is on that list. When a change to the report kit makes it fail, add the new hash it prints
// to the list, and keep the old ones: reports sealed before still carry the old scripts.
//
// The last step of the worker, the typesetter, puts the PDF document of the report inside the file. That is a
// data block and no script: the test checks that it is the only tag with attributes, at the very end, and that
// the report around it did not change.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { LANGS } from "../i18n.mjs";
import { PDF_LANGS, withoutPdf } from "../report-kit/pdf.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const POLICY_FILE = path.join(REPO_ROOT, "apps", "web", "src", "app", "delivery", "_lib", "report-crypto.ts");

/** The hashes the portal allows, read from its source. */
function allowedHashes() {
  const source = fs.readFileSync(POLICY_FILE, "utf8");
  const list = source.match(/export const REPORT_SCRIPT_HASHES = \[([\s\S]*?)\] as const;/);
  assert.ok(list, "REPORT_SCRIPT_HASHES is in report-crypto.ts");
  return new Set([...list[1].matchAll(/"(sha256-[A-Za-z0-9+/=]+)"/g)].map((match) => match[1]));
}

/** As a browser hashes an inline script for its content policy: the text after parsing, where CR LF is LF. */
const hashOf = (text) => `sha256-${crypto.createHash("sha256").update(text.replace(/\r\n?/g, "\n"), "utf8").digest("base64")}`;

const point = (severity, n) => ({
  source: { title: `Point ${n}`, severity, status: "CONFIRMED", request: "GET /x", response: "HTTP 200", evidence: "seen", impact: "i", rootCause: "r", fix: "f" },
  written: { src_n: [n], title: `Punt ${n}`, where: "/x", sev: { critical: "kritiek", high: "hoog", medium: "middel", low: "laag", info: "info" }[severity], status: "bevestigd", status_note: "", ease: n, impact: n, lede: "Lede.", risk: "Risk.", fix: "Fix.", fix_steps: ["Step."], proof: "Proof." },
});

test("every script in a report is one the portal's preview lets run, in every language", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hmw-report-frame-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.cpSync(path.join(REPO_ROOT, "report-kit"), path.join(root, "report-kit"), { recursive: true });
  const dir = path.join(root, "scans", "scan-test");
  fs.mkdirSync(dir, { recursive: true });

  const points = [point("critical", 1), point("high", 2), point("medium", 3), point("low", 4), point("info", 5)];
  const job = { title: "Job", text: "Text", refs: [1], effort: "klein" };
  const written = { verdict_title: "Titel", verdict_lede: "Lede", alert_title: "", alert_text: "", findings: points.map((entry) => entry.written), plan: { vandaag: [job], week: [job], maand: [job] }, good: [], limits: [], glossary: [] };
  const files = {
    "scan.json": { id: "scan-test", url: "https://example.com", host: "example.com", startedAt: Date.UTC(2026, 11, 10, 12), status: "COMPLETE", budgetUsd: 10, spentUsd: 2, steps: 5, mode: "pentest" },
    "findings.json": { findings: points.map((entry) => entry.source), tested: [] },
    "verification.json": { phase: "copy", builtAt: new Date(Date.UTC(2026, 11, 10, 13)).toISOString(), summary: { supported: 5, partial: 0, unsupported: 0 }, findings: [] },
    ...Object.fromEntries(LANGS.flatMap(({ code }) => [
      [`content.${code}.json`, written],
      [`advice.${code}.json`, { headline: "H", summary: "S", limits: "L", model: "m", items: [] }],
    ])),
  };
  for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, DEEPSEEK_API_KEY: "", DEEPSEEK_BASE_URL: "http://127.0.0.1:9" };

  const allowed = allowedHashes();
  for (const { code } of LANGS) {
    // --force: no audit, because what this report says is no real text.
    const built = spawnSync(process.execPath, [path.join(REPO_ROOT, "report_kit_build.mjs"), dir, "--lang", code, "--force"], { cwd: REPO_ROOT, env, encoding: "utf8" });
    assert.equal(built.status, 0, built.stderr);
    const source = path.join(dir, `rapport.${code}.src.html`);
    const output = path.join(dir, `rapport.${code}.html`);
    const bundled = spawnSync(process.execPath, [path.join(REPO_ROOT, "report-kit", "bundle.mjs"), source, output], { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(bundled.status, 0, bundled.stderr);
    const html = fs.readFileSync(output, "utf8");

    assert.deepEqual(html.match(/<script\b[^>]*>/g)?.filter((tag) => tag !== "<script>") ?? [], [], `${code}: every script is inline, without attributes`);
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
    assert.ok(scripts.length >= 3, `${code}: the report has its scripts (head, kit, end)`);
    for (const script of scripts) {
      const hash = hashOf(script);
      assert.ok(allowed.has(hash), `${code}: a script of the report is not on REPORT_SCRIPT_HASHES. Add "${hash}" (it starts with: ${script.trim().slice(0, 60)})`);
    }
    // What the preview does not allow, the report does not use: no event handler in the markup, no meta refresh.
    assert.doesNotMatch(html.replace(/<script>[\s\S]*?<\/script>/g, ""), /<[^>]+\son[a-z]+\s*=/i, `${code}: no inline event handler`);
    assert.doesNotMatch(html, /http-equiv/i, `${code}: no http-equiv`);

    // The typesetter adds one data block, and only that: every script of the report is as it was.
    const set = spawnSync(process.execPath, [path.join(REPO_ROOT, "report-kit", "pdf.mjs"), "--embed", output], { cwd: REPO_ROOT, encoding: "utf8" });
    const withPdf = fs.readFileSync(output, "utf8");
    if (!PDF_LANGS.includes(code)) {
      assert.equal(set.status, 3, `${code}: no document in this language (${set.stderr})`);
      assert.equal(withPdf, html, `${code}: and the report is left as it was`);
      continue;
    }
    assert.equal(set.status, 0, `${code}: ${set.stderr}`);
    const tags = withPdf.match(/<script\b[^>]*>/g).filter((tag) => tag !== "<script>");
    assert.deepEqual(tags, ['<script type="application/pdf" id="hmw-pdf" data-name="hackmywebsite-example.com.pdf">'], `${code}: one data block, which no browser runs`);
    assert.match(withPdf, /<script type="application\/pdf" id="hmw-pdf" data-name="[^"]*">[A-Za-z0-9+/]+={0,2}<\/script>\r?\n<\/body>\s*<\/html>\s*$/, `${code}: at the very end of the file`);
    assert.equal(withoutPdf(withPdf), html, `${code}: the report around it is the same, character for character`);
    assert.deepEqual([...withPdf.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]), scripts, `${code}: with the same scripts`);
  }
});
