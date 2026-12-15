// worker/report-pipeline.mjs - the real, gated report pipeline for a finished scan.
//
// This replaces the mock report worker.mjs used to build inline. It runs the same
// scripts, in the same order, with the same flags and timeouts as server.mjs does for
// /rapport.html, with the repository root as the working directory:
//
//   1. node evidence_build.mjs <scanDir>                                       60 s
//   2. node verify_claims.mjs <scanDir>                                       120 s
//   3. node report_ai.mjs <scanDir> --lang <lang>                            1200 s  (needs DEEPSEEK_API_KEY)
//   4. node verify_claims.mjs <scanDir> --copy --lang <lang>                  120 s  (the gate)
//   5. node advisor.mjs <scanDir> --lang <lang>                               120 s
//   6. node report_kit_build.mjs <scanDir> --lang <lang>                       60 s  (refuses without a fresh passing copy audit)
//   7. node report-kit/bundle.mjs <scanDir>/rapport.<lang>.src.html <scanDir>/rapport.<lang>.html  60 s
//   8. node report-kit/pdf.mjs --embed <scanDir>/rapport.<lang>.html           60 s  (the typesetter; optional)
//
// FAIL CLOSED. The bundled HTML is only returned (html, published: true) when every step
// exited 0 AND step 4 left <scanDir>/verification.json with copy.publishable === true.
// On any other outcome the pipeline stops at once and returns blocked: true with an
// empty html, so the worker must complete the run as inconclusive/failed for staff review
// instead of delivering a report. There is no retry loop and --force is NEVER passed:
// report_kit_build.mjs uses --force to skip the gate, and the worker must never be able
// to publish an unverified report. A timeout or an abort kills the running child and also
// blocks. Nothing is written by this module; the child scripts write only inside
// scanDir, the bundle output path is derived from the sanitized lang and always lies
// inside scanDir. No portal, no database.
//
// THE TYPESETTER IS THE ONE STEP THAT MAY FAIL. Step 8 sets the finished, gated report as a
// PDF document and puts it inside the report file (see report-kit/pdf.mjs). It writes no
// sentence of its own, so it needs no gate, and a report without the document is still a
// complete report: its PDF button prints the page instead. So when step 8 fails, times out,
// cannot set this report (exit 3: a language its fonts lack) or leaves a file that is not
// the gated report plus one document block, the pipeline logs it and returns the report of
// step 7 unchanged. Only an abort still blocks. Its entry in `steps` carries optional: true
// and, when it did not make it, skipped: <why>.
//
// Dependency-free: node:fs, node:path and node:child_process only.
//
// Injected child runner (`spawnImpl`), for offline tests:
//   spawnImpl(command, args, options) -> result | Promise<result>
//   result: {
//     status,    // exit code (0 = success; null when killed / never started)
//     stdout,    // captured stdout text
//     stderr,    // captured stderr text
//     timedOut,  // optional: true when the implementation killed the child for timeout
//     aborted,   // optional: true when it killed the child because options.signal aborted
//     error,     // optional: Error (e.g. spawn failure), .code "ETIMEDOUT" also counts as timeout
//   }
//   options: { cwd, env, timeout, signal }
// The default `nodeSpawn` spawns asynchronously with node:child_process.spawn, captures
// the pipes, kills the child on timeout or on options.signal abort, and resolves with the
// shape above. A plain spawnSync-style function returning { status, stdout, stderr } is
// also accepted (it is simply awaited); such an implementation is responsible for
// its own timeout/kill behaviour.
//
// `timeoutMs` optionally overrides the per-step timeout: a positive number applies to
// every step, or an object maps step ids (`evidence_build`, `verify_claims`, `report_ai`,
// `verify_claims_copy`, `advisor`, `report_kit_build`, `bundle`, `pdf`) to a timeout.
//
// `log(message)` is optional. `env` defaults to process.env and is merged over it, so the
// DEEPSEEK_API_KEY the worker already has reaches report_ai.mjs and advisor.mjs.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const MAX_STDIO = 8 * 1024 * 1024; // keep a runaway child from exhausting memory
const REASON_TAIL = 400; // characters of stderr propagated in a blocked reason

/** Resolve a repo-root script, so the pipeline works from any working directory. */
const script = (file) => path.join(REPO_ROOT, file);

/**
 * The single source of truth for the order, the arguments and the timeouts.
 * `label` is what a blocked reason names; `id` is used by the timeoutMs override map.
 */
const STEPS = [
  { id: "evidence_build", label: "evidence_build", file: "evidence_build.mjs", timeoutMs: 60_000, args: ({ scanDir }) => [script("evidence_build.mjs"), scanDir] },
  { id: "verify_claims", label: "verify_claims", file: "verify_claims.mjs", timeoutMs: 120_000, args: ({ scanDir }) => [script("verify_claims.mjs"), scanDir] },
  // One model call per batch of findings plus the summary: a 200-finding report is ~11 calls.
  { id: "report_ai", label: "report_ai", file: "report_ai.mjs", timeoutMs: 1_200_000, args: ({ scanDir, lang }) => [script("report_ai.mjs"), scanDir, "--lang", lang] },
  { id: "verify_claims_copy", label: "verify_claims --copy", file: "verify_claims.mjs", timeoutMs: 120_000, args: ({ scanDir, lang }) => [script("verify_claims.mjs"), scanDir, "--copy", "--lang", lang] },
  { id: "advisor", label: "advisor", file: "advisor.mjs", timeoutMs: 120_000, args: ({ scanDir, lang }) => [script("advisor.mjs"), scanDir, "--lang", lang] },
  { id: "report_kit_build", label: "report_kit_build", file: "report_kit_build.mjs", timeoutMs: 60_000, args: ({ scanDir, lang }) => [script("report_kit_build.mjs"), scanDir, "--lang", lang] },
  { id: "bundle", label: "bundle", file: "report-kit/bundle.mjs", timeoutMs: 60_000, args: ({ scanDir, lang, srcFile, outFile }) => [script("report-kit/bundle.mjs"), srcFile, outFile] },
];
const COPY_GATE_STEP = "verify_claims_copy";
/** The typesetter: runs after the gated steps, on the file they made, and never blocks (see the header). */
const PDF_STEP = { id: "pdf", label: "pdf", file: "report-kit/pdf.mjs", timeoutMs: 60_000, args: ({ outFile }) => [script("report-kit/pdf.mjs"), "--embed", outFile] };
/** How the document block the typesetter adds starts and ends (report-kit/pdf.mjs, embedPdf). */
const PDF_BLOCK_OPEN = '<script type="application/pdf" id="hmw-pdf"';
const PDF_BLOCK_CLOSE = "</script>";

/** Languages are 1-5 lowercase letters (same rule as server.mjs); anything else cannot escape the scan dir. */
function sanitizeLang(value) {
  const cleaned = String(value ?? "").toLowerCase().replace(/[^a-z]/g, "").slice(0, 5);
  return cleaned || "en";
}

function timeoutFor(step, override) {
  if (typeof override === "number" && Number.isFinite(override) && override > 0) return override;
  if (override && typeof override === "object") {
    const value = override[step.id];
    if (Number.isFinite(value) && value > 0) return value;
  }
  return step.timeoutMs;
}

/** Tail of a child's stderr/stdout, trimmed; the reasons stay one readable line. */
function tail(value, max = REASON_TAIL) {
  const text = String(value ?? "").trim();
  return text.length > max ? text.slice(-max) : text;
}

function errorText(error) {
  return tail(error instanceof Error ? error.message : error);
}

function isTimeout(outcome) {
  return outcome?.timedOut === true || outcome?.error?.code === "ETIMEDOUT";
}

/**
 * The copy gate. verify_claims.mjs exits non-zero when the copy audit blocks, but the
 * worker also checks verification.json itself: an exit 0 with copy.publishable !== true
 * must never be treated as publishable, and a missing/unreadable audit file is a block.
 */
function readCopyGate(scanDir) {
  const file = path.join(scanDir, "verification.json");
  let verification;
  try {
    verification = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { ok: false, reason: `verify_claims --copy: verification.json is missing or unreadable; the copy audit did not run` };
  }
  if (verification?.copy?.publishable !== true) {
    const blocking = Array.isArray(verification?.issues)
      ? verification.issues.filter((issue) => issue && issue.level === "block").slice(0, 3)
      : [];
    const detail = blocking.map((issue) => issue.message || issue.code).filter(Boolean).join("; ");
    return { ok: false, reason: `verify_claims --copy: copy.publishable !== true${detail ? ` (${detail})` : ""}` };
  }
  return { ok: true };
}

/**
 * True when `after` is the gated report with one document block added and nothing else changed:
 * taking the block out gives back `before`, character for character. The typesetter is not
 * gated, so the pipeline itself makes sure it did not touch a word of the report.
 */
function isReportWithDocument(before, after) {
  const start = after.lastIndexOf(PDF_BLOCK_OPEN);
  if (start < 0) return false;
  const close = after.indexOf(PDF_BLOCK_CLOSE, start);
  if (close < 0) return false;
  // the block holds base64 and nothing else
  const open = after.indexOf(">", start);
  if (open < 0 || open > close || !/^[A-Za-z0-9+/=]+$/.test(after.slice(open + 1, close))) return false;
  let end = close + PDF_BLOCK_CLOSE.length;
  if (after[end] === "\n") end += 1;
  return after.slice(0, start) + after.slice(end) === before;
}

/**
 * Default child runner: spawn asynchronously so a timeout or abort can actually kill the
 * child. Resolves with the spawnSync-shaped result documented in the header plus the
 * timedOut/aborted flags. Never rejects.
 */
function nodeSpawn(command, args, options = {}) {
  return new Promise((resolve) => {
    const timeout = Number.isFinite(options.timeout) && options.timeout > 0 ? options.timeout : 0;
    let child = null;
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let timer = null;
    let forceTimer = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (forceTimer) clearTimeout(forceTimer);
      options.signal?.removeEventListener?.("abort", onAbort);
      resolve({ stdout, stderr, ...result });
    };

    const kill = () => {
      try {
        child?.kill("SIGKILL");
      } catch {
        // the child may already be gone
      }
      // A killed child normally closes immediately; do not wait forever if it does not.
      forceTimer = setTimeout(() => finish({ status: null, timedOut, aborted }), 2_000);
    };

    const onAbort = () => {
      aborted = true;
      kill();
    };

    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      finish({ status: null, error, timedOut, aborted });
      return;
    }

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      if (stdout.length < MAX_STDIO) stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < MAX_STDIO) stderr += chunk;
    });
    child.on("error", (error) => finish({ status: null, error, timedOut, aborted }));
    child.on("close", (status, signal) => finish({ status, signal, timedOut, aborted }));

    if (timeout) {
      timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, timeout);
    }
    if (options.signal) {
      if (options.signal.aborted) onAbort();
      else options.signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

/**
 * Run the real report pipeline for one finished scan and return the bundled HTML.
 *
 * @param {object} options
 * @param {string} options.scanDir  absolute path of <repo>/scans/<runId> produced by runner.mjs
 * @param {string} [options.lang="en"] report language (1-5 lowercase letters; sanitized)
 * @param {AbortSignal} [options.signal] aborts the run: the running child is killed and the result is blocked
 * @param {(message: string) => void} [options.log] progress logger
 * @param {object} [options.env=process.env] environment merged over process.env for the children
 * @param {Function} [options.spawnImpl=nodeSpawn] injected child runner (see the header comment)
 * @param {number|object} [options.timeoutMs] per-step timeout override
 * @returns {Promise<{html: string|null, published: boolean, blocked: boolean, reasons: string[], steps: object[]}>}
 */
export async function buildReportHtml({ scanDir, lang = "en", signal, log, env = process.env, spawnImpl = nodeSpawn, timeoutMs } = {}) {
  const steps = [];
  const blockedWith = (reason) => ({ html: null, published: false, blocked: true, reasons: [reason], steps });
  const aborted = () => Boolean(signal && signal.aborted);
  const emit = (message) => {
    try {
      log?.(message);
    } catch {
      // a logger must never break the report
    }
  };

  if (!scanDir || typeof scanDir !== "string") return blockedWith("scanDir: missing");
  if (aborted()) return blockedWith("aborted");

  const dir = path.resolve(scanDir);
  const language = sanitizeLang(lang);
  const srcFile = path.join(dir, `rapport.${language}.src.html`);
  const outFile = path.join(dir, `rapport.${language}.html`);
  const childEnv = { ...process.env, ...(env || {}) };
  const context = { scanDir: dir, lang: language, srcFile, outFile };

  emit(`report-pipeline: ${path.basename(dir)} lang=${language}`);

  for (let index = 0; index < STEPS.length; index++) {
    const step = STEPS[index];
    if (aborted()) return blockedWith("aborted");

    const args = step.args(context);
    const stepTimeout = timeoutFor(step, timeoutMs);
    const startedAt = Date.now();
    emit(`report-pipeline: step ${index + 1}/${STEPS.length} ${step.label}`);

    let outcome;
    try {
      // Awaiting a plain object from a spawnSync-style implementation is fine.
      outcome = await spawnImpl(process.execPath, args, { cwd: REPO_ROOT, env: childEnv, timeout: stepTimeout, signal });
    } catch (error) {
      steps.push({ id: step.id, label: step.label, file: step.file, args, timeoutMs: stepTimeout, status: null, ok: false, ms: Date.now() - startedAt, error: errorText(error) });
      if (aborted()) return blockedWith("aborted");
      return blockedWith(`${step.label}: ${errorText(error) || "the child runner threw"}`);
    }

    const entry = {
      id: step.id,
      label: step.label,
      file: step.file,
      args,
      timeoutMs: stepTimeout,
      status: outcome?.status ?? null,
      ok: outcome?.status === 0,
      ms: Date.now() - startedAt,
    };
    if (outcome?.timedOut) entry.timedOut = true;
    if (outcome?.aborted) entry.aborted = true;
    if (outcome?.error) entry.error = errorText(outcome.error);
    steps.push(entry);

    // Abort wins over everything: the run was stopped, so no report may be published.
    if (aborted() || outcome?.aborted) return blockedWith("aborted");
    if (isTimeout(outcome)) return blockedWith(`${step.label}: timeout after ${stepTimeout}ms`);
    if (outcome?.error) return blockedWith(`${step.label}: ${errorText(outcome.error)}`);
    if (outcome?.status !== 0) {
      const detail = tail(outcome?.stderr) || tail(outcome?.stdout) || `exited with status ${outcome?.status ?? "null"}`;
      return blockedWith(`${step.label}: ${detail}`);
    }

    // The gate: after the copy audit, verification.json must say the copy is publishable.
    if (step.id === COPY_GATE_STEP) {
      const gate = readCopyGate(dir);
      if (!gate.ok) return blockedWith(gate.reason);
    }
  }

  // The last gated step produced the file the worker encrypts; it must exist and carry content.
  let html;
  try {
    if (!existsSync(outFile)) return blockedWith(`bundle: output ${path.basename(outFile)} is missing`);
    const stats = statSync(outFile);
    if (!stats.isFile() || stats.size === 0) return blockedWith(`bundle: output ${path.basename(outFile)} is empty`);
    html = readFileSync(outFile, "utf8");
    if (!html.trim()) return blockedWith(`bundle: output ${path.basename(outFile)} is empty`);
  } catch (error) {
    return blockedWith(`bundle: cannot read ${path.basename(outFile)}: ${errorText(error) || "unknown error"}`);
  }

  // The typesetter. From here on nothing blocks but an abort: `html` is a complete, gated report.
  if (aborted()) return blockedWith("aborted");
  const pdfArgs = PDF_STEP.args(context);
  const pdfTimeout = timeoutFor(PDF_STEP, timeoutMs);
  const pdfStartedAt = Date.now();
  emit(`report-pipeline: step ${STEPS.length + 1}/${STEPS.length + 1} ${PDF_STEP.label} (optional)`);
  let pdfOutcome = null;
  let skipped = "";
  try {
    pdfOutcome = await spawnImpl(process.execPath, pdfArgs, { cwd: REPO_ROOT, env: childEnv, timeout: pdfTimeout, signal });
  } catch (error) {
    skipped = errorText(error) || "the child runner threw";
  }
  const pdfEntry = {
    id: PDF_STEP.id,
    label: PDF_STEP.label,
    file: PDF_STEP.file,
    args: pdfArgs,
    timeoutMs: pdfTimeout,
    status: pdfOutcome?.status ?? null,
    ok: false,
    optional: true,
    ms: Date.now() - pdfStartedAt,
  };
  if (pdfOutcome?.timedOut) pdfEntry.timedOut = true;
  if (pdfOutcome?.aborted) pdfEntry.aborted = true;
  if (pdfOutcome?.error) pdfEntry.error = errorText(pdfOutcome.error);
  steps.push(pdfEntry);
  if (aborted() || pdfOutcome?.aborted) return blockedWith("aborted");

  let published = html;
  if (!skipped && isTimeout(pdfOutcome)) skipped = `timeout after ${pdfTimeout}ms`;
  else if (!skipped && pdfOutcome?.error) skipped = errorText(pdfOutcome.error);
  else if (!skipped && pdfOutcome?.status !== 0) {
    skipped = tail(pdfOutcome?.stderr) || tail(pdfOutcome?.stdout) || `exited with status ${pdfOutcome?.status ?? "null"}`;
  } else if (!skipped) {
    try {
      const withDocument = readFileSync(outFile, "utf8");
      if (isReportWithDocument(html, withDocument)) published = withDocument;
      else skipped = "the file is not the report plus one document";
    } catch (error) {
      skipped = `cannot read ${path.basename(outFile)}: ${errorText(error) || "unknown error"}`;
    }
  }
  if (skipped) {
    pdfEntry.skipped = skipped;
    emit(`report-pipeline: no PDF document (${skipped}); the report goes out without it`);
  } else {
    pdfEntry.ok = true;
  }

  emit(`report-pipeline: published ${path.basename(outFile)} (${Buffer.byteLength(published)} bytes${skipped ? "" : ", with its PDF document"})`);
  return { html: published, published: true, blocked: false, reasons: [], steps };
}
