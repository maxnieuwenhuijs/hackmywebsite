// A worker follows a release by itself (release.mjs). This file checks the three parts and the
// whole: which commit a checkout stands on, when the watch says "stop for the new code", the load
// check that guards that step, and the real worker file doing all of it against a portal that
// hands out no run.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  LOAD_CHECK_FLAG,
  LOAD_CHECK_OK,
  checkReleaseLoads,
  createReleaseWatch,
  readCheckoutCommit,
  selfRestartEnabled,
  shortCommit,
} from "./release.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

/**
 * What a test must undo when it ends, the last thing first: a worker is stopped before the folder
 * it runs in is removed (Windows refuses to remove a folder a program still stands in), and one
 * step that fails does not keep the others from running.
 */
const undo = new WeakMap();
function onEnd(t, step) {
  let steps = undo.get(t);
  if (!steps) {
    steps = [];
    undo.set(t, steps);
    t.after(async () => {
      for (const each of steps.reverse()) {
        try {
          await each();
        } catch (error) {
          t.diagnostic(`not undone: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    });
  }
  steps.push(step);
}

/** A folder of this test's own, removed afterwards. */
function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hmw-release-"));
  // Patient: on Windows a folder stays locked for a moment after the program that stood in it was stopped.
  onEnd(t, () => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 }));
  return dir;
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** The files git keeps for a checkout, written by hand: HEAD, branches as files, packed branches. */
function gitFiles(gitDir, { head = "ref: refs/heads/main\n", refs = {}, packed = null } = {}) {
  if (head !== null) write(path.join(gitDir, "HEAD"), head);
  for (const [name, commit] of Object.entries(refs)) write(path.join(gitDir, ...name.split("/")), `${commit}\n`);
  if (packed !== null) write(path.join(gitDir, "packed-refs"), packed);
}

// ------------------------------------------------------------------ the commit of a checkout

test("a branch that is a file of its own names the commit", (t) => {
  const root = tmp(t);
  gitFiles(path.join(root, ".git"), { refs: { "refs/heads/main": A } });
  assert.equal(readCheckoutCommit(root), A);
});

test("a packed branch is read from packed-refs", (t) => {
  const root = tmp(t);
  gitFiles(path.join(root, ".git"), {
    packed: `# pack-refs with: peeled fully-peeled sorted \n${C} refs/heads/other\n${B} refs/heads/main\n^${C}\n`,
  });
  assert.equal(readCheckoutCommit(root), B);
});

test("the file wins over the packed line, as it does for git", (t) => {
  const root = tmp(t);
  gitFiles(path.join(root, ".git"), { refs: { "refs/heads/main": A }, packed: `${B} refs/heads/main\n` });
  assert.equal(readCheckoutCommit(root), A);
});

test("a detached checkout names the commit itself", (t) => {
  const root = tmp(t);
  gitFiles(path.join(root, ".git"), { head: `${B.toUpperCase()}\n` });
  assert.equal(readCheckoutCommit(root), B);
});

test("a linked worktree is followed to its own folder and to the shared branches", (t) => {
  const base = tmp(t);
  const common = path.join(base, "main", ".git");
  const own = path.join(common, "worktrees", "side");
  gitFiles(common, { refs: { "refs/heads/main": A, "refs/heads/feature/x": C } });
  gitFiles(own, { head: "ref: refs/heads/feature/x\n" });
  write(path.join(own, "commondir"), "../..\n");
  const root = path.join(base, "side");
  write(path.join(root, ".git"), `gitdir: ${own}\n`);
  assert.equal(readCheckoutCommit(root), C);
  assert.equal(readCheckoutCommit(path.join(base, "main")), A, "the main checkout still reads its own branch");
});

test("what is not a readable checkout gives null, never an error", (t) => {
  const none = tmp(t);
  assert.equal(readCheckoutCommit(none), null, "a folder without .git");
  assert.equal(readCheckoutCommit(path.join(none, "missing")), null, "a folder that does not exist");

  const cases = {
    "HEAD is not a commit and not a branch": { head: "something else\n" },
    "HEAD is missing": { head: null, refs: { "refs/heads/main": A } },
    "the branch has no file and no packed line": { packed: `${B} refs/heads/other\n` },
    "the branch file holds no commit": { refs: { "refs/heads/main": "not a commit" } },
    "HEAD points outside refs/": { head: "ref: HEAD2\n" },
    "HEAD climbs out of the folder": { head: "ref: refs/../../secret\n" },
  };
  for (const [what, files] of Object.entries(cases)) {
    const root = tmp(t);
    gitFiles(path.join(root, ".git"), files);
    assert.equal(readCheckoutCommit(root), null, what);
  }

  const pointer = tmp(t);
  write(path.join(pointer, ".git"), "nothing useful\n");
  assert.equal(readCheckoutCommit(pointer), null, "a .git file that points nowhere");
});

test("this checkout: the same answer as git itself", (t) => {
  let expected;
  try {
    expected = execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    t.skip("no git program or no checkout here");
    return;
  }
  assert.equal(readCheckoutCommit(REPO_ROOT), expected);
});

test("shortCommit prints seven characters, or null", () => {
  assert.equal(shortCommit(A), "aaaaaaa");
  assert.equal(shortCommit(null), null);
  assert.equal(shortCommit(""), null);
});

// ------------------------------------------------------------------ the switch

test("self-restart: the switch decides, and without it only a systemd service does it", () => {
  assert.equal(selfRestartEnabled({}), false, "a worker started by hand stays");
  assert.equal(selfRestartEnabled({ INVOCATION_ID: "4f1c" }), true, "a systemd service follows a release");
  assert.equal(selfRestartEnabled({ INVOCATION_ID: "4f1c", HMW_SELF_RESTART: "0" }), false, "0 switches it off under systemd");
  assert.equal(selfRestartEnabled({ HMW_SELF_RESTART: "1" }), true, "1 switches it on anywhere");
  assert.equal(selfRestartEnabled({ HMW_SELF_RESTART: " Off " }), false);
  assert.equal(selfRestartEnabled({ HMW_SELF_RESTART: "yes" }), true);
  assert.equal(selfRestartEnabled({ HMW_SELF_RESTART: "maybe", INVOCATION_ID: "4f1c" }), true, "an unknown value falls back to the default");
});

// ------------------------------------------------------------------ the watch

/** A watch on a pretend checkout with a clock the test moves. */
function pretend({ commit = A, enabled = true, loads = () => true, settleMs = 20_000, retryMs = 600_000 } = {}) {
  const state = { commit, at: 1_000_000, logs: [], checked: [] };
  const watch = createReleaseWatch({
    repoRoot: "/nowhere",
    enabled,
    loads: async (release) => {
      state.checked.push(release);
      return loads(release, state);
    },
    log: (message, extra) => state.logs.push({ message, extra }),
    now: () => state.at,
    readCommit: () => state.commit,
    settleMs,
    retryMs,
  });
  return { state, watch };
}

test("the watch is off when it is switched off, or when the commit cannot be read", async () => {
  const off = pretend({ enabled: false });
  assert.equal(off.watch.active, false);
  off.state.commit = B;
  off.state.at += 3_600_000;
  assert.equal(await off.watch.due(), null);
  assert.equal(off.watch.observe(), null);

  const blind = pretend({ commit: null });
  assert.equal(blind.watch.started, null);
  assert.equal(blind.watch.active, false, "no commit at the start: nothing to compare with");
  blind.state.commit = B;
  blind.state.at += 3_600_000;
  assert.equal(await blind.watch.due(), null);
  assert.deepEqual(blind.state.checked, []);

  const noCheck = createReleaseWatch({ repoRoot: "/nowhere", enabled: true, readCommit: () => A });
  assert.equal(noCheck.active, false, "without a load check the watch never stops a worker");
});

test("the commit the worker started from: nothing to do, and no load check", async () => {
  const { state, watch } = pretend();
  assert.equal(watch.started, A);
  assert.equal(watch.active, true);
  for (let i = 0; i < 5; i++) {
    state.at += 60_000;
    assert.equal(await watch.due(), null);
  }
  assert.deepEqual(state.checked, []);
});

test("a new commit is left alone until it has stood still, then checked and answered", async () => {
  const { state, watch } = pretend();
  state.commit = B;
  assert.equal(await watch.due(), null, "first sight");
  state.at += 19_999;
  assert.equal(await watch.due(), null, "one millisecond short");
  assert.deepEqual(state.checked, [], "no load check while it settles");
  state.at += 1;
  assert.deepEqual(await watch.due(), { from: A, to: B });
  assert.deepEqual(state.checked, [B]);
  assert.deepEqual(state.logs, [], "nothing to report: the worker says it stops");
});

test("left to itself the wait is five minutes: the release finishes on the host first", async () => {
  let at = 1_000_000;
  let commit = A;
  const checked = [];
  const watch = createReleaseWatch({ repoRoot: "/nowhere", enabled: true, readCommit: () => commit, now: () => at, loads: (seen) => { checked.push(seen); return true; } });
  commit = B;
  assert.equal(await watch.due(), null);
  at += 5 * 60_000 - 1;
  assert.equal(await watch.due(), null);
  assert.deepEqual(checked, [], "no load check while it settles");
  at += 1;
  assert.deepEqual(await watch.due(), { from: A, to: B });
});

test("a checkout that keeps moving starts the wait again", async () => {
  const { state, watch } = pretend();
  state.commit = B;
  await watch.due();
  state.at += 15_000;
  state.commit = C;
  assert.equal(await watch.due(), null);
  state.at += 10_000;
  assert.equal(await watch.due(), null, "25 s after the first move, 10 s after the second");
  state.at += 10_000;
  assert.deepEqual(await watch.due(), { from: A, to: C });
  assert.deepEqual(state.checked, [C], "the commit in between was never checked");
});

test("back on the commit the worker started from: nothing to do", async () => {
  const { state, watch } = pretend();
  state.commit = B;
  await watch.due();
  state.at += 30_000;
  state.commit = A;
  assert.equal(await watch.due(), null);
  state.commit = B;
  assert.equal(await watch.due(), null, "and a later move waits its own time");
  state.at += 20_000;
  assert.deepEqual(await watch.due(), { from: A, to: B });
});

test("a commit that cannot be read for a moment is not a release", async () => {
  const { state, watch } = pretend();
  state.commit = B;
  await watch.due();
  state.at += 30_000;
  state.commit = null;
  assert.equal(await watch.due(), null);
  assert.deepEqual(state.checked, []);
});

test("a release that does not load is refused, said once, and looked at again later", async () => {
  let broken = true;
  const { state, watch } = pretend({ loads: () => (broken ? { ok: false, reason: "exit 1: SyntaxError: Unexpected token ';'" } : { ok: true }) });
  state.commit = B;
  await watch.due();
  state.at += 20_000;
  assert.equal(await watch.due(), null, "refused");
  assert.equal(state.logs.length, 1);
  assert.equal(state.logs[0].message, "new release does not load, staying on the running code");
  assert.deepEqual(state.logs[0].extra, { running: "aaaaaaa", release: "bbbbbbb", reason: "exit 1: SyntaxError: Unexpected token ';'" });

  for (let i = 0; i < 20; i++) {
    state.at += 5_000;
    assert.equal(await watch.due(), null);
  }
  assert.deepEqual(state.checked, [B], "not checked again on every poll");
  assert.equal(state.logs.length, 1, "and not said again");

  state.at += 600_000;
  assert.equal(await watch.due(), null, "still broken at the next look");
  assert.deepEqual(state.checked, [B, B]);
  assert.equal(state.logs.length, 2);

  broken = false;
  state.at += 600_000;
  assert.deepEqual(await watch.due(), { from: A, to: B }, "the same commit loads now (the host was the cause)");
});

test("a fix on top of a broken release is checked right after its own wait", async () => {
  const { state, watch } = pretend({ loads: (release) => release === C });
  state.commit = B;
  await watch.due();
  state.at += 20_000;
  assert.equal(await watch.due(), null, "B is refused");
  state.commit = C;
  assert.equal(await watch.due(), null);
  state.at += 20_000;
  assert.deepEqual(await watch.due(), { from: A, to: C });
});

test("a load check that throws, or answers nonsense, counts as not loading", async () => {
  for (const loads of [() => { throw new Error("spawn EAGAIN"); }, () => undefined, () => "yes", () => ({ ok: "true" })]) {
    const { state, watch } = pretend({ loads });
    state.commit = B;
    await watch.due();
    state.at += 20_000;
    assert.equal(await watch.due(), null);
    assert.equal(state.logs.length, 1);
  }
  const thrown = pretend({ loads: () => { throw new Error("spawn EAGAIN"); } });
  thrown.state.commit = B;
  await thrown.watch.due();
  thrown.state.at += 20_000;
  await thrown.watch.due();
  assert.equal(thrown.state.logs[0].extra.reason, "spawn EAGAIN");
});

test("a busy worker keeps looking during its run and acts the moment the run ends", async () => {
  const { state, watch } = pretend();
  // The release lands while a scan runs; the heartbeat calls observe().
  state.commit = B;
  assert.deepEqual(watch.observe(), { commit: B, since: state.at });
  state.at += 45 * 60_000;
  watch.observe();
  assert.deepEqual(state.checked, [], "observing never starts a load check");
  // The run ends: the first look between two runs is enough.
  assert.deepEqual(await watch.due(), { from: A, to: B });
});

test("a checkout that moves while the load check runs is not answered for the commit that was checked", async () => {
  const { state, watch } = pretend({
    loads: (release, s) => {
      if (release === B) s.commit = C;
      return true;
    },
  });
  state.commit = B;
  await watch.due();
  state.at += 20_000;
  assert.equal(await watch.due(), null, "B was checked, C stands there");
  state.at += 20_000;
  assert.deepEqual(await watch.due(), { from: A, to: C });
  assert.deepEqual(state.checked, [B, C]);
});

// ------------------------------------------------------------------ the load check

/** A checkout with nothing but a worker file that the test wrote. */
function stubCheckout(t, source) {
  const root = tmp(t);
  if (source !== null) write(path.join(root, "worker", "worker.mjs"), source);
  return root;
}

test("the load check starts the file on disk, away from the portal, and believes its answer", async (t) => {
  const root = stubCheckout(
    t,
    `import fs from "node:fs";
fs.writeFileSync(new URL("./seen.json", import.meta.url), JSON.stringify({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  web: process.env.HMW_WEB_URL,
  token: process.env.HMW_WORKER_TOKEN,
  self: process.env.HMW_SELF_RESTART,
  kept: process.env.HMW_SCAN_ENGINE,
}));
console.log(${JSON.stringify(LOAD_CHECK_OK)});
`,
  );
  const answer = await checkReleaseLoads({
    repoRoot: root,
    env: { ...process.env, HMW_WEB_URL: "https://portal.example", HMW_WORKER_TOKEN: "the-real-token", HMW_SELF_RESTART: "1", HMW_SCAN_ENGINE: "swarm" },
  });
  assert.deepEqual(answer, { ok: true, reason: "" });
  const seen = JSON.parse(fs.readFileSync(path.join(root, "worker", "seen.json"), "utf8"));
  assert.deepEqual(seen.args, [LOAD_CHECK_FLAG]);
  assert.equal(fs.realpathSync(seen.cwd).toLowerCase(), fs.realpathSync(root).toLowerCase(), "started from the checkout");
  assert.equal(seen.web, "http://127.0.0.1:9", "a portal that does not exist");
  assert.equal(seen.token, "load-check", "never the worker's own token");
  assert.equal(seen.self, "0");
  assert.equal(seen.kept, "swarm", "the rest of the environment is the worker's, so the same engine is loaded");
});

test("the load check refuses code that does not load, and says why", async (t) => {
  const syntax = await checkReleaseLoads({ repoRoot: stubCheckout(t, "const = ;\n") });
  assert.equal(syntax.ok, false);
  assert.match(syntax.reason, /^exit 1: .*SyntaxError/);

  const missing = await checkReleaseLoads({ repoRoot: stubCheckout(t, `import "./gone.mjs";\nconsole.log(${JSON.stringify(LOAD_CHECK_OK)});\n`) });
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /ERR_MODULE_NOT_FOUND|Cannot find module/);

  const thrown = await checkReleaseLoads({ repoRoot: stubCheckout(t, `throw new TypeError("boom at the top");\n`) });
  assert.equal(thrown.ok, false);
  assert.match(thrown.reason, /TypeError: boom at the top/);

  const noFile = await checkReleaseLoads({ repoRoot: stubCheckout(t, null) });
  assert.equal(noFile.ok, false);
  assert.match(noFile.reason, /^exit 1/);
});

test("exit code 0 is not enough: the file must say it knows the load check", async (t) => {
  const answer = await checkReleaseLoads({ repoRoot: stubCheckout(t, `console.log("hello");\n`) });
  assert.deepEqual(answer, { ok: false, reason: "exit 0: the file does not know the load check" });
});

test("a file that does not come back is stopped and refused", async (t) => {
  const root = stubCheckout(t, `import fs from "node:fs";\nfs.writeFileSync(new URL("./pid", import.meta.url), String(process.pid));\nsetInterval(() => {}, 1_000);\n`);
  const startedAt = Date.now();
  const answer = await checkReleaseLoads({ repoRoot: root, timeoutMs: 1_500 });
  assert.equal(answer.ok, false);
  assert.match(answer.reason, /^no answer within 2 s$/);
  assert.ok(Date.now() - startedAt < 10_000, "the check itself came back");
  const pid = Number(fs.readFileSync(path.join(root, "worker", "pid"), "utf8"));
  await until(() => !alive(pid), 5_000, "the started file is gone");
});

// ------------------------------------------------------------------ the real worker file

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** What the promise settles to, or null when it does not settle in time. Leaves no timer behind. */
function within(promise, ms) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

async function until(condition, timeoutMs, what, detail = () => "") {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await condition()) return;
    if (Date.now() > deadline) assert.fail(`timed out waiting for: ${what}\n${detail()}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** A portal that only knows the claim, and never has a run. It keeps what it was sent. */
async function fakePortal(t) {
  const requests = [];
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      let body = null;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"); } catch {}
      requests.push({ line: `${request.method} ${request.url}`, authorization: request.headers.authorization ?? null, body });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ run: null }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  onEnd(t, () => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

/**
 * A checkout of its own for the worker under test: the worker's modules, the engine files of this
 * repository and the pricing files the engine reads while it loads, and git files written by hand
 * so the test can move the branch.
 */
function copiedCheckout(t, commit = A) {
  const root = tmp(t);
  for (const name of fs.readdirSync(REPO_ROOT)) {
    if (name.endsWith(".mjs") || /^pricing[\w.-]*\.json$/.test(name)) fs.copyFileSync(path.join(REPO_ROOT, name), path.join(root, name));
  }
  fs.mkdirSync(path.join(root, "worker"));
  for (const name of fs.readdirSync(path.join(REPO_ROOT, "worker"))) {
    if (name.endsWith(".mjs") && !name.endsWith(".test.mjs")) fs.copyFileSync(path.join(REPO_ROOT, "worker", name), path.join(root, "worker", name));
  }
  gitFiles(path.join(root, ".git"), { refs: { "refs/heads/main": commit } });
  return root;
}

const release = (root, commit) => write(path.join(root, ".git", "refs", "heads", "main"), `${commit}\n`);

/** Start worker/worker.mjs of a checkout against the portal. The mock adapter: no run is ever handed out anyway. */
function startWorker(t, root, portal, env = {}) {
  const base = { ...process.env };
  // Nothing of the machine the test runs on may decide the outcome, and the worker under test may
  // touch nothing outside its own checkout: not a service's id, not a pricing file elsewhere, not
  // the folders a real worker keeps its scans and the context of earlier tests in (the worker
  // prunes both when it starts).
  for (const name of ["INVOCATION_ID", "HMW_SELF_RESTART", "HMW_RELEASE_SETTLE_MS", "HMW_SCAN_ENGINE", "HMW_EGRESS_IP", "DSH_PRICING_FILE", "DSH_HOME", "HMW_HANDOFF_DIR", "HMW_SCANS_DIR"]) delete base[name];
  const child = spawn(process.execPath, [path.join(root, "worker", "worker.mjs")], {
    cwd: root,
    env: {
      ...base,
      HMW_WEB_URL: portal.url,
      HMW_WORKER_TOKEN: "token-of-this-test",
      HMW_RUNS_DIR: path.join(root, "runs"),
      HMW_SCAN_ADAPTER: "mock",
      HMW_POLL_MS: "50",
      HMW_RELEASE_SETTLE_MS: "150",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let out = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.stderr.on("data", (chunk) => { out += chunk; });
  let ended = null;
  const exited = new Promise((resolve) => child.on("close", (code, signal) => { ended = { code, signal }; resolve(ended); }));
  onEnd(t, async () => {
    if (!ended) child.kill("SIGKILL");
    await exited;
  });
  return { child, exited, output: () => out, ended: () => ended };
}

const claims = (portal) => portal.requests.filter((request) => request.line === "POST /api/worker/claim");

/** The real scan adapter, with the engine that loads the most code. No run is handed out, so no scan ever starts. */
const REAL_SCAN = { HMW_SCAN_ADAPTER: "swarm", HMW_SCAN_ENGINE: "swarm" };

test("worker.mjs --load-check loads the worker and the engine, says so and calls no portal", async (t) => {
  const portal = await fakePortal(t);
  for (const engine of ["agent", "swarm"]) {
    const result = await new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(REPO_ROOT, "worker", "worker.mjs"), LOAD_CHECK_FLAG], {
        cwd: REPO_ROOT,
        env: { ...process.env, HMW_WEB_URL: portal.url, HMW_WORKER_TOKEN: "token-of-this-test", HMW_SCAN_ENGINE: engine, HMW_SELF_RESTART: "1" },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk) => { out += chunk; });
      child.stderr.on("data", (chunk) => { err += chunk; });
      child.on("close", (code) => resolve({ code, out, err }));
    });
    assert.equal(result.code, 0, `${engine}: ${result.err}`);
    assert.equal(result.out.trim(), LOAD_CHECK_OK, `${engine}: only the answer, no worker loop`);
  }
  assert.deepEqual(portal.requests, [], "the load check never talks to the portal");

  const real = await checkReleaseLoads({ repoRoot: REPO_ROOT });
  assert.deepEqual(real, { ok: true, reason: "" }, "and the check a running worker does passes on this checkout");
});

test("an idle worker stops by itself when the checkout moves to a release that loads", async (t) => {
  const portal = await fakePortal(t);
  const root = copiedCheckout(t);
  const worker = startWorker(t, root, portal, { ...REAL_SCAN, HMW_SELF_RESTART: "1" });
  await until(() => claims(portal).length >= 3, 20_000, "the worker polls for a run", worker.output);
  assert.match(worker.output(), /\[worker\] \S+ started .*"version":"worker-service-[\d.]+\+aaaaaaa".*"selfRestart":true/);
  // The whole engine is in memory before the first claim, so the worker holds one release.
  assert.match(worker.output(), /scan engine loaded \{"engine":"swarm"\}[\s\S]*\] \S+ started /);
  assert.equal(worker.ended(), null, "nothing to do on its own commit");

  release(root, B);
  const end = await within(worker.exited, 30_000);
  assert.ok(end, `the worker left\n${worker.output()}`);
  assert.deepEqual(end, { code: 0, signal: null }, worker.output());
  assert.match(worker.output(), /new release on disk, stopping so the service starts it \{"running":"aaaaaaa","release":"bbbbbbb"\}/);
  assert.match(worker.output(), /\[worker\] \S+ stopped\s*$/);

  // What the portal was told: the client version with the commit the worker started from, on every claim.
  for (const claim of claims(portal)) {
    assert.match(claim.body.version, /^worker-service-[\d.]+\+aaaaaaa$/);
    assert.equal(claim.authorization, "Bearer token-of-this-test", "the load check never used this portal");
  }
  assert.ok(portal.requests.every((request) => request.line === "POST /api/worker/claim"));
});

test("a release that does not load keeps the worker running on what it has", async (t) => {
  const portal = await fakePortal(t);
  const root = copiedCheckout(t);
  const worker = startWorker(t, root, portal, { ...REAL_SCAN, HMW_SELF_RESTART: "1" });
  await until(() => claims(portal).length >= 2, 20_000, "the worker polls for a run", worker.output);
  // The worker loaded its engine when it started: what is released after that cannot replace it.
  assert.match(worker.output(), /scan engine loaded \{"engine":"swarm"\}/);

  // The release breaks the engine.
  fs.writeFileSync(path.join(root, "runner.mjs"), "export const broken = ;\n");
  release(root, B);
  await until(() => /new release does not load, staying on the running code/.test(worker.output()), 30_000, "the refusal", worker.output);
  assert.match(worker.output(), /"running":"aaaaaaa","release":"bbbbbbb","reason":"exit 1: [^"]*SyntaxError/);

  const before = claims(portal).length;
  await until(() => claims(portal).length >= before + 5, 20_000, "the worker keeps polling", worker.output);
  assert.equal(worker.ended(), null, "still running");
  assert.equal((worker.output().match(/does not load/g) || []).length, 1, "said once");
  assert.doesNotMatch(worker.output(), /new release on disk/);
});

test("a worker whose engine does not load says so when it starts, and keeps polling", async (t) => {
  const portal = await fakePortal(t);
  const root = copiedCheckout(t);
  fs.writeFileSync(path.join(root, "swarm.mjs"), "export const broken = ;\n");
  const worker = startWorker(t, root, portal, REAL_SCAN);
  await until(() => claims(portal).length >= 3, 20_000, "the worker polls for a run", worker.output);
  assert.match(worker.output(), /scan engine does not load, a run will fail on it \{"engine":"swarm","error":"[^"]+"\}/);
  assert.doesNotMatch(worker.output(), /scan engine loaded/);
  assert.equal(worker.ended(), null, "still running");
});

test("a worker somebody started by hand stays when the checkout moves", async (t) => {
  const portal = await fakePortal(t);
  const root = copiedCheckout(t);
  const worker = startWorker(t, root, portal);
  await until(() => claims(portal).length >= 2, 20_000, "the worker polls for a run", worker.output);
  assert.match(worker.output(), /started .*"selfRestart":false/);
  assert.doesNotMatch(worker.output(), /scan engine/, "the mock scan loads no engine");

  release(root, B);
  const before = claims(portal).length;
  await until(() => claims(portal).length >= before + 15, 20_000, "the worker keeps polling", worker.output);
  assert.equal(worker.ended(), null, "still running");
  assert.doesNotMatch(worker.output(), /new release/);
});

test("a stop order from the service ends an idle worker cleanly", { skip: process.platform === "win32" ? "Windows has no SIGTERM to handle" : false }, async (t) => {
  const portal = await fakePortal(t);
  const root = copiedCheckout(t);
  const worker = startWorker(t, root, portal);
  await until(() => claims(portal).length >= 2, 20_000, "the worker polls for a run", worker.output);
  worker.child.kill("SIGTERM");
  const end = await within(worker.exited, 20_000);
  assert.deepEqual(end, { code: 0, signal: null }, worker.output());
  assert.match(worker.output(), /\[worker\] \S+ stopped\s*$/);
});
