// Offline tests for worker/report-pipeline.mjs.
//
// No real scripts are executed: every test injects a fake spawnImpl that records the
// calls and returns a spawnSync-shaped result ({ status, stdout, stderr }). No network,
// no DSH, no portal, no real report pipeline. The only files touched are temporary scan
// directories under the OS temp dir (the fake bundle step writes the HTML there).
// The typesetter itself (report-kit/pdf.mjs) is tested in worker/report-pdf.test.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { buildReportHtml } from "./report-pipeline.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const STEP_IDS = ["evidence_build", "verify_claims", "report_ai", "verify_claims_copy", "advisor", "report_kit_build", "bundle"];
const DEFAULT_TIMEOUTS = [60_000, 120_000, 1_200_000, 120_000, 120_000, 60_000, 60_000];
// the typesetter (report-kit/pdf.mjs --embed) runs after the seven gated steps and never blocks
const PDF_TIMEOUT = 60_000;
const REPORT = '<!doctype html><html><body><h1>sealed report</h1></body></html>';
const PDF_BLOCK = '<script type="application/pdf" id="hmw-pdf" data-name="hackmywebsite-example.com.pdf">JVBERi0xLjcK</script>\n';
const REPORT_WITH_PDF = REPORT.replace("</body>", `${PDF_BLOCK}</body>`);
const OK = { status: 0, stdout: "", stderr: "" };

/** A throwaway scan directory that is removed when the test ends. */
function makeScanDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hmw-report-pipeline-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The copy gate reads <scanDir>/verification.json; write the fixture verify_claims leaves. */
function writeVerification(scanDir, { publishable = true, issues = [], languages = ["en"] } = {}) {
  fs.writeFileSync(
    path.join(scanDir, "verification.json"),
    JSON.stringify({
      version: 1,
      phase: "copy",
      language: "en",
      builtAt: new Date().toISOString(),
      copy: { languages, publishable, issues },
      findings: [{ index: 1, earnedFlags: [] }],
      issues,
      publishable,
    }),
  );
}

/**
 * Fake child runner. `handler(call)` returns/awaits a spawnSync-shaped result; `call`
 * carries the recorded command, args and options plus its 0-based index.
 */
function fakeSpawn(handler) {
  const calls = [];
  const spawnImpl = (command, args, options) => {
    const call = { index: calls.length, command, args: [...args], options };
    calls.push(call);
    return handler(call);
  };
  return { spawnImpl, calls };
}

/** Write the bundled HTML when the bundle step (index 6) runs. */
function bundleWrites(html) {
  return (call) => {
    if (call.index === 6) fs.writeFileSync(call.args[2], html, "utf8");
    return OK;
  };
}

/** The seven gated steps pass and write `html`; `typesetter(call)` answers the eighth call. */
function withTypesetter(html, typesetter) {
  return (call) => {
    if (call.index === 6) fs.writeFileSync(call.args[2], html, "utf8");
    return call.index === 7 ? typesetter(call) : OK;
  };
}

const runPipeline = (overrides) => buildReportHtml({ lang: "en", log: () => {}, ...overrides });

test("runs the seven gated steps and the typesetter in order with the server's args, cwd, env and timeouts", async (t) => {
  const scanDir = makeScanDir(t);
  writeVerification(scanDir);
  const controller = new AbortController();
  const { spawnImpl, calls } = fakeSpawn(bundleWrites('<!doctype html><html><body><h1>sealed report</h1></body></html>'));

  const result = await buildReportHtml({
    scanDir,
    lang: "en",
    signal: controller.signal,
    spawnImpl,
    env: { DEEPSEEK_API_KEY: "test-key" },
    log: () => {},
  });

  assert.equal(result.published, true);
  assert.equal(result.blocked, false);
  assert.deepEqual(result.reasons, []);
  assert.equal(result.html, '<!doctype html><html><body><h1>sealed report</h1></body></html>');
  assert.equal(result.steps.length, 8);
  assert.deepEqual(result.steps.map((step) => step.id), [...STEP_IDS, "pdf"]);
  assert.ok(result.steps.slice(0, 7).every((step) => step.ok && step.status === 0 && step.ms >= 0 && !step.optional));
  assert.deepEqual(result.steps.map((step) => step.timeoutMs), [...DEFAULT_TIMEOUTS, PDF_TIMEOUT]);
  // This fake typesetter exits 0 without touching the file: no document, and the report still goes out.
  assert.equal(result.steps[7].optional, true);
  assert.equal(result.steps[7].ok, false);
  assert.equal(result.steps[7].skipped, "the file is not the report plus one document");

  assert.equal(calls.length, 8);
  for (const call of calls) {
    assert.equal(call.command, process.execPath);
    assert.equal(call.options.cwd, REPO_ROOT);
    assert.equal(call.options.signal, controller.signal);
    // The worker already carries the DeepSeek key; the module merges env over process.env.
    assert.equal(call.options.env.DEEPSEEK_API_KEY, "test-key");
    assert.ok(call.options.env.PATH || call.options.env.Path);
    // Fail closed: the worker must never be able to skip the gate.
    assert.ok(!call.args.includes("--force"), `--force must never be passed: ${call.args.join(" ")}`);
  }

  assert.deepEqual(calls[0].args, [path.join(REPO_ROOT, "evidence_build.mjs"), scanDir]);
  assert.deepEqual(calls[1].args, [path.join(REPO_ROOT, "verify_claims.mjs"), scanDir]);
  assert.deepEqual(calls[2].args, [path.join(REPO_ROOT, "report_ai.mjs"), scanDir, "--lang", "en"]);
  assert.deepEqual(calls[3].args, [path.join(REPO_ROOT, "verify_claims.mjs"), scanDir, "--copy", "--lang", "en"]);
  assert.deepEqual(calls[4].args, [path.join(REPO_ROOT, "advisor.mjs"), scanDir, "--lang", "en"]);
  assert.deepEqual(calls[5].args, [path.join(REPO_ROOT, "report_kit_build.mjs"), scanDir, "--lang", "en"]);
  assert.deepEqual(calls[6].args, [
    path.join(REPO_ROOT, "report-kit", "bundle.mjs"),
    path.join(scanDir, "rapport.en.src.html"),
    path.join(scanDir, "rapport.en.html"),
  ]);
  assert.deepEqual(calls[7].args, [path.join(REPO_ROOT, "report-kit", "pdf.mjs"), "--embed", path.join(scanDir, "rapport.en.html")]);
  assert.deepEqual(calls.map((call) => call.options.timeout), [...DEFAULT_TIMEOUTS, PDF_TIMEOUT]);
  assert.deepEqual(result.steps.map((step) => step.args), calls.map((call) => call.args));
});

test("the typesetter's document goes out inside the report", async (t) => {
  const scanDir = makeScanDir(t);
  writeVerification(scanDir);
  const messages = [];
  const { spawnImpl } = fakeSpawn(withTypesetter(REPORT, (call) => {
    fs.writeFileSync(call.args[2], REPORT_WITH_PDF, "utf8");
    return OK;
  }));

  const result = await runPipeline({ scanDir, spawnImpl, log: (message) => messages.push(message) });

  assert.equal(result.published, true);
  assert.equal(result.blocked, false);
  assert.equal(result.html, REPORT_WITH_PDF);
  assert.equal(result.steps[7].ok, true);
  assert.equal(result.steps[7].optional, true);
  assert.equal(result.steps[7].skipped, undefined);
  assert.match(messages.at(-1), /with its PDF document/);
});

test("a typesetter that fails never blocks: the gated report goes out without a document", async (t) => {
  const failures = [
    { name: "cannot set this language", answer: () => ({ status: 3, stdout: "", stderr: 'pdf: a report in "zh" cannot be set' }), skipped: /cannot be set/ },
    { name: "crashes", answer: () => ({ status: 1, stdout: "", stderr: "pdf: boom" }), skipped: /boom/ },
    { name: "times out", answer: () => ({ status: null, stdout: "", stderr: "", timedOut: true }), skipped: /^timeout after 60000ms$/ },
    { name: "cannot start", answer: () => ({ status: null, stdout: "", stderr: "", error: new Error("spawn ENOENT") }), skipped: /ENOENT/ },
    { name: "throws", answer: () => { throw new Error("runner broke"); }, skipped: /runner broke/ },
  ];
  for (const failure of failures) {
    const scanDir = makeScanDir(t);
    writeVerification(scanDir);
    const messages = [];
    const { spawnImpl, calls } = fakeSpawn(withTypesetter(REPORT, failure.answer));

    const result = await runPipeline({ scanDir, spawnImpl, log: (message) => messages.push(message) });

    assert.equal(result.published, true, failure.name);
    assert.equal(result.blocked, false, failure.name);
    assert.deepEqual(result.reasons, [], failure.name);
    assert.equal(result.html, REPORT, failure.name);
    assert.equal(calls.length, 8, failure.name);
    assert.equal(result.steps[7].ok, false, failure.name);
    assert.match(result.steps[7].skipped, failure.skipped, failure.name);
    assert.ok(messages.some((message) => /no PDF document/.test(message)), failure.name);
  }
});

test("a typesetter that changes the report is ignored: only the gated words go out", async (t) => {
  const changed = [
    REPORT_WITH_PDF.replace("sealed report", "another report"),
    // a second block, or one that holds more than base64, is not the document the kit makes
    REPORT_WITH_PDF.replace("</body>", `${PDF_BLOCK}</body>`),
    REPORT.replace("</body>", '<script type="application/pdf" id="hmw-pdf">JVBERi0</script><script>alert(1)</script></body>'),
    REPORT.replace("</body>", '<script type="application/pdf" id="hmw-pdf">not base64!</script></body>'),
    "",
  ];
  for (const html of changed) {
    const scanDir = makeScanDir(t);
    writeVerification(scanDir);
    const { spawnImpl } = fakeSpawn(withTypesetter(REPORT, (call) => {
      fs.writeFileSync(call.args[2], html, "utf8");
      return OK;
    }));

    const result = await runPipeline({ scanDir, spawnImpl });

    assert.equal(result.published, true);
    assert.equal(result.html, REPORT);
    assert.equal(result.steps[7].ok, false);
    assert.equal(result.steps[7].skipped, "the file is not the report plus one document");
  }
});

test("an abort during the typesetter still blocks", async (t) => {
  const scanDir = makeScanDir(t);
  writeVerification(scanDir);
  const controller = new AbortController();
  const { spawnImpl } = fakeSpawn(withTypesetter(REPORT, () => {
    controller.abort();
    return { status: null, stdout: "", stderr: "", aborted: true };
  }));

  const result = await runPipeline({ scanDir, spawnImpl, signal: controller.signal });

  assert.equal(result.blocked, true);
  assert.equal(result.published, false);
  assert.equal(result.html, null);
  assert.deepEqual(result.reasons, ["aborted"]);
});

test("a non-zero exit stops the pipeline and propagates the step's stderr tail", async (t) => {
  const scanDir = makeScanDir(t);
  writeVerification(scanDir);
  const { spawnImpl, calls } = fakeSpawn((call) =>
    call.index === 3
      ? { status: 1, stdout: "", stderr: "verify_claims: 2 blocking copy issues\n" }
      : OK,
  );

  const result = await runPipeline({ scanDir, spawnImpl });

  assert.equal(result.published, false);
  assert.equal(result.blocked, true);
  assert.equal(result.html, null);
  assert.equal(result.reasons.length, 1);
  assert.ok(result.reasons[0].startsWith("verify_claims --copy: "), result.reasons[0]);
  assert.match(result.reasons[0], /blocking copy issues/);
  assert.equal(calls.length, 4, "steps after the failing one must not run");
  assert.equal(result.steps.length, 4);
  assert.equal(result.steps[3].ok, false);
  assert.equal(result.steps[3].status, 1);
});

test("the gate blocks when verify_claims exits 0 but copy.publishable is not true", async (t) => {
  const scanDir = makeScanDir(t);
  writeVerification(scanDir, {
    publishable: false,
    issues: [{ level: "block", code: "copy-claim", message: "finding #2 is not supported by evidence" }],
  });
  const { spawnImpl, calls } = fakeSpawn(bundleWrites("<html>must not be used</html>"));

  const result = await runPipeline({ scanDir, spawnImpl });

  assert.equal(result.published, false);
  assert.equal(result.blocked, true);
  assert.equal(result.html, null);
  assert.equal(calls.length, 4, "the build steps after the gate must not run");
  assert.equal(result.steps.length, 4);
  assert.ok(result.reasons[0].startsWith("verify_claims --copy: "), result.reasons[0]);
  assert.match(result.reasons[0], /copy\.publishable !== true/);
  assert.match(result.reasons[0], /finding #2 is not supported by evidence/);
});

test("an unreadable copy audit blocks the report", async (t) => {
  const scanDir = makeScanDir(t);
  // No verification.json at all: exit 0 from verify_claims is not enough.
  const { spawnImpl, calls } = fakeSpawn(() => OK);

  const result = await runPipeline({ scanDir, spawnImpl });

  assert.equal(result.blocked, true);
  assert.equal(result.published, false);
  assert.equal(calls.length, 4);
  assert.match(result.reasons[0], /verification\.json is missing or unreadable/);
});

test("a crashing first step blocks immediately with its stderr", async (t) => {
  const scanDir = makeScanDir(t);
  const { spawnImpl, calls } = fakeSpawn(() => ({ status: 2, stdout: "partial", stderr: "missing findings.json" }));

  const result = await runPipeline({ scanDir, spawnImpl });

  assert.equal(result.blocked, true);
  assert.equal(result.published, false);
  assert.equal(result.html, null);
  assert.equal(calls.length, 1);
  assert.equal(result.steps.length, 1);
  assert.deepEqual(result.reasons, ["evidence_build: missing findings.json"]);
});

test("a missing bundled HTML is blocked", async (t) => {
  const scanDir = makeScanDir(t);
  writeVerification(scanDir);
  const { spawnImpl, calls } = fakeSpawn(() => OK);

  const result = await runPipeline({ scanDir, spawnImpl });

  assert.equal(result.published, false);
  assert.equal(result.blocked, true);
  assert.equal(result.html, null);
  assert.equal(calls.length, 7, "all seven steps ran; the output check failed after them");
  assert.equal(result.steps.length, 7);
  assert.deepEqual(result.reasons, ["bundle: output rapport.en.html is missing"]);
});

test("an empty bundled HTML is blocked", async (t) => {
  const scanDir = makeScanDir(t);
  writeVerification(scanDir);
  const { spawnImpl } = fakeSpawn(bundleWrites("   \n\t "));

  const result = await runPipeline({ scanDir, spawnImpl });

  assert.equal(result.published, false);
  assert.equal(result.blocked, true);
  assert.equal(result.html, null);
  assert.deepEqual(result.reasons, ["bundle: output rapport.en.html is empty"]);
});

test("a timeout kills the step and is blocked with the step name", async (t) => {
  const scanDir = makeScanDir(t);
  const { spawnImpl, calls } = fakeSpawn((call) =>
    call.index === 2 ? { status: null, stdout: "", stderr: "", timedOut: true } : OK,
  );

  const result = await runPipeline({ scanDir, spawnImpl, timeoutMs: { report_ai: 7 } });

  assert.equal(result.blocked, true);
  assert.equal(result.published, false);
  assert.equal(result.html, null);
  assert.deepEqual(result.reasons, ["report_ai: timeout after 7ms"]);
  assert.equal(calls.length, 3);
  assert.equal(result.steps.length, 3);
  assert.equal(result.steps[2].timedOut, true);
  assert.equal(result.steps[2].ok, false);
  assert.equal(result.steps[2].status, null);
  // Only the overridden step changed; the other steps keep the server.mjs timeouts.
  assert.deepEqual(calls.map((call) => call.options.timeout), [60_000, 120_000, 7]);
});

test("timeoutMs as a number overrides every step", async (t) => {
  const scanDir = makeScanDir(t);
  writeVerification(scanDir);
  const { spawnImpl, calls } = fakeSpawn(bundleWrites("<html>ok</html>"));

  const result = await runPipeline({ scanDir, spawnImpl, timeoutMs: 1_000 });

  assert.equal(result.published, true);
  assert.deepEqual(calls.map((call) => call.options.timeout), [...DEFAULT_TIMEOUTS, PDF_TIMEOUT].map(() => 1_000));
});

test("timeoutMs can set the typesetter's own timeout", async (t) => {
  const scanDir = makeScanDir(t);
  writeVerification(scanDir);
  const { spawnImpl, calls } = fakeSpawn(bundleWrites("<html>ok</html>"));

  await runPipeline({ scanDir, spawnImpl, timeoutMs: { pdf: 5_000 } });

  assert.deepEqual(calls.map((call) => call.options.timeout), [...DEFAULT_TIMEOUTS, 5_000]);
});

test("an aborted run kills the child and returns blocked with reason 'aborted'", async (t) => {
  const scanDir = makeScanDir(t);
  writeVerification(scanDir);
  const controller = new AbortController();
  const { spawnImpl, calls } = fakeSpawn((call) => {
    if (call.index === 1) {
      // The real nodeSpawn kills the child on abort; the fake reports the same shape.
      controller.abort();
      return { status: null, stdout: "", stderr: "", aborted: true };
    }
    return OK;
  });

  const result = await runPipeline({ scanDir, spawnImpl, signal: controller.signal });

  assert.equal(result.blocked, true);
  assert.equal(result.published, false);
  assert.equal(result.html, null);
  assert.deepEqual(result.reasons, ["aborted"]);
  assert.equal(calls.length, 2);
  assert.equal(result.steps.length, 2);
  assert.equal(result.steps[1].aborted, true);
  assert.ok(!result.steps.some((step) => step.ok && step.id === "bundle"));
});

test("a signal aborted before the pipeline starts spawns nothing", async (t) => {
  const scanDir = makeScanDir(t);
  const controller = new AbortController();
  controller.abort();
  const { spawnImpl, calls } = fakeSpawn(() => OK);

  const result = await runPipeline({ scanDir, spawnImpl, signal: controller.signal });

  assert.equal(result.blocked, true);
  assert.deepEqual(result.reasons, ["aborted"]);
  assert.equal(result.html, null);
  assert.equal(calls.length, 0);
  assert.equal(result.steps.length, 0);
});

test("the language is sanitized and the bundle output stays inside the scan dir", async (t) => {
  const scanDir = makeScanDir(t);
  writeVerification(scanDir);
  const { spawnImpl, calls } = fakeSpawn(bundleWrites("<html>ok</html>"));

  const result = await buildReportHtml({
    scanDir,
    lang: "../EN!",
    spawnImpl,
    log: () => {},
  });

  assert.equal(result.published, true);
  // "../EN!" -> "en": no separator or traversal character can reach a file name or flag.
  assert.deepEqual(calls[2].args, [path.join(REPO_ROOT, "report_ai.mjs"), scanDir, "--lang", "en"]);
  assert.deepEqual(calls[3].args, [path.join(REPO_ROOT, "verify_claims.mjs"), scanDir, "--copy", "--lang", "en"]);
  assert.equal(calls[6].args[1], path.join(scanDir, "rapport.en.src.html"));
  assert.equal(calls[6].args[2], path.join(scanDir, "rapport.en.html"));
  assert.ok(calls[6].args[2].startsWith(scanDir + path.sep));
});

test("lang defaults to en", async (t) => {
  const scanDir = makeScanDir(t);
  writeVerification(scanDir);
  const { spawnImpl, calls } = fakeSpawn(bundleWrites("<html>ok</html>"));

  await buildReportHtml({ scanDir, spawnImpl, log: () => {} });

  assert.deepEqual(calls[2].args, [path.join(REPO_ROOT, "report_ai.mjs"), scanDir, "--lang", "en"]);
  assert.equal(calls[6].args[2], path.join(scanDir, "rapport.en.html"));
});

test("a missing scanDir is blocked without spawning anything", async (t) => {
  const { spawnImpl, calls } = fakeSpawn(() => OK);

  const result = await buildReportHtml({ spawnImpl, log: () => {} });

  assert.equal(result.blocked, true);
  assert.equal(result.published, false);
  assert.equal(result.html, null);
  assert.deepEqual(result.reasons, ["scanDir: missing"]);
  assert.equal(calls.length, 0);
});

test("a throwing child runner is blocked, not thrown", async (t) => {
  const scanDir = makeScanDir(t);
  const { spawnImpl } = fakeSpawn(() => {
    throw new Error("spawn failed: ENOENT");
  });

  const result = await runPipeline({ scanDir, spawnImpl });

  assert.equal(result.blocked, true);
  assert.equal(result.published, false);
  assert.equal(result.html, null);
  assert.match(result.reasons[0], /^evidence_build: spawn failed/);
});
