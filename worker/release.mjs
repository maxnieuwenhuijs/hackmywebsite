// Which release this worker runs, and when a newer one stands on disk.
//
// A worker loads its code once, when it starts: worker/*.mjs and the scan engine (runner.mjs,
// swarm.mjs). A release moves the checkout to another commit and restarts nothing, so a worker
// kept the code it started with until somebody restarted it by hand. On the pool that takes sudo
// for every instance but the first: on 2026-12-15 seven of the eight workers still ran the code
// of the day before.
//
// So the worker looks for itself, between two runs and never during one. When the checkout stands
// on another commit than the one the worker started from, that commit has stood still for a
// moment, and the code on disk loads, the worker stops; its service starts it again on the new
// code (the units in deploy/ and scripts/ say Restart=always). A release that does not load is
// refused and the worker keeps running what it has in memory, so a broken commit on main cannot
// take the pool down. It is tried again later, in case the failure was the host and not the code.
//
// The commit is read from the files git keeps, without the git program: a pool worker runs as
// another user than the owner of the checkout, and git refuses to work in such a folder.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** The argument that makes worker.mjs load everything a run needs and leave (checkReleaseLoads below). */
export const LOAD_CHECK_FLAG = "--load-check";
/** The line worker.mjs prints when that went well. Exit code 0 alone is not enough: this line says the file knows the flag. */
export const LOAD_CHECK_OK = "worker load check: ok";

/** Nothing listens here (the discard port), so a file that is started for a load check cannot reach a portal. */
const DEAD_PORTAL = "http://127.0.0.1:9";

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const REF = /^refs\/[A-Za-z0-9._/-]+$/;

/** The first seven characters, as git prints a commit. Null when there is none. */
export const shortCommit = (commit) => (typeof commit === "string" && commit ? commit.slice(0, 7) : null);

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function asCommit(text) {
  const value = String(text ?? "").trim().toLowerCase();
  return SHA.test(value) ? value : null;
}

/**
 * The git folder of a checkout, and the folder its branches are kept in. They are the same folder,
 * except in a linked worktree: there `.git` is a file that points at the worktree's own folder, and
 * that folder names the shared one in `commondir`.
 */
function gitDirs(repoRoot) {
  const dotGit = path.join(repoRoot, ".git");
  let stat;
  try {
    stat = fs.statSync(dotGit);
  } catch {
    return null;
  }
  let gitDir = dotGit;
  if (stat.isFile()) {
    const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(readText(dotGit) || "");
    if (!pointer) return null;
    gitDir = path.resolve(repoRoot, pointer[1]);
  }
  const common = (readText(path.join(gitDir, "commondir")) || "").trim();
  return { gitDir, commonDir: common ? path.resolve(gitDir, common) : gitDir };
}

/**
 * The commit the checkout stands on, or null when that cannot be read (no checkout, a tarball, a
 * folder git is busy in). Never throws: a worker that cannot tell keeps running.
 */
export function readCheckoutCommit(repoRoot) {
  const dirs = gitDirs(repoRoot);
  if (!dirs) return null;
  const head = (readText(path.join(dirs.gitDir, "HEAD")) || "").trim();
  // A detached checkout names the commit itself.
  const detached = asCommit(head);
  if (detached) return detached;
  const ref = /^ref:\s*(\S+)$/.exec(head)?.[1];
  if (!ref || !REF.test(ref) || ref.includes("..")) return null;
  // A branch is a file of its own until git packs it; the file wins, as it does for git.
  for (const dir of new Set([dirs.gitDir, dirs.commonDir])) {
    const loose = asCommit(readText(path.join(dir, ...ref.split("/"))));
    if (loose) return loose;
  }
  for (const line of (readText(path.join(dirs.commonDir, "packed-refs")) || "").split("\n")) {
    const [commit, name] = line.trim().split(" ");
    if (name === ref) return asCommit(commit);
  }
  return null;
}

/**
 * Whether the worker may stop for a new release. HMW_SELF_RESTART=1 or 0 decides; without it the
 * answer is yes only under systemd (which gives every process of a service an INVOCATION_ID), so
 * a worker somebody started by hand in a terminal does not leave after a commit.
 */
export function selfRestartEnabled(env = process.env) {
  const flag = String(env.HMW_SELF_RESTART ?? "").trim().toLowerCase();
  if (["1", "true", "on", "yes"].includes(flag)) return true;
  if (["0", "false", "off", "no"].includes(flag)) return false;
  return Boolean(env.INVOCATION_ID);
}

/**
 * The watch a worker keeps on its own checkout.
 *
 *   started    the commit the worker started from (null: unreadable, and the watch is off)
 *   active     whether the watch does anything at all
 *   observe()  look at the checkout; cheap, so a busy worker keeps looking during a run and can
 *              act the moment the run ends
 *   due()      between two runs: resolves to { from, to } when the worker should stop for the
 *              release that stands on disk, else to null
 *
 * `loads(commit)` answers whether the code on disk loads: true or { ok, reason }.
 * `settleMs` is how long the new commit must have stood still. Five minutes, for three reasons: a
 * checkout that git is still moving is left alone, a row of releases in a few minutes gives one
 * restart and not one each, and the portal is rebuilt in those minutes, so a worker does not run
 * ahead of the portal it talks to. `retryMs` is when a refused release is looked at again.
 */
export function createReleaseWatch({
  repoRoot,
  enabled,
  loads,
  log = () => {},
  // A clock that only runs forward: the waits below must not follow a correction of the host's time.
  now = () => performance.now(),
  readCommit = readCheckoutCommit,
  settleMs = 5 * 60_000,
  retryMs = 10 * 60_000,
}) {
  const started = readCommit(repoRoot);
  const active = Boolean(enabled && started && typeof loads === "function");
  // The newer commit on disk and since when it stands there. Null while the checkout is where we started.
  let candidate = null;
  // Releases that did not load, and when that was found.
  const refused = new Map();

  function observe() {
    if (!active) return null;
    const current = readCommit(repoRoot);
    if (!current || current === started) candidate = null;
    else if (!candidate || candidate.commit !== current) candidate = { commit: current, since: now() };
    return candidate;
  }

  async function due() {
    const seen = observe();
    if (!seen) return null;
    if (now() - seen.since < settleMs) return null;
    const refusedAt = refused.get(seen.commit);
    if (refusedAt !== undefined && now() - refusedAt < retryMs) return null;

    let ok = false;
    let reason = "";
    try {
      const answer = await loads(seen.commit);
      ok = answer === true || answer?.ok === true;
      reason = answer && typeof answer === "object" && answer.reason ? String(answer.reason) : "";
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    if (!ok) {
      refused.set(seen.commit, now());
      log("new release does not load, staying on the running code", {
        running: shortCommit(started),
        release: shortCommit(seen.commit),
        reason: reason.slice(0, 300),
      });
      return null;
    }
    // The checkout may have moved again while the check ran: what was checked must be what stands
    // there. If it moved, the wait of the newer commit starts here.
    if (observe()?.commit !== seen.commit) return null;
    return { from: started, to: seen.commit };
  }

  return { started, active, observe, due };
}

/**
 * Whether the worker code on disk loads: start `worker/worker.mjs --load-check` from the checkout
 * and wait for its answer. That run loads the worker's own modules and the scan engine and
 * leaves, so a syntax error or a missing file anywhere in them shows here and not in eight
 * workers that restart at once. Resolves to { ok, reason } and never rejects.
 *
 * The file is started with a portal that does not exist and without the worker's token: whatever
 * stands on disk, it cannot claim a run.
 */
export function checkReleaseLoads({ repoRoot, env = process.env, timeoutMs = 60_000, execPath = process.execPath }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(execPath, [path.join(repoRoot, "worker", "worker.mjs"), LOAD_CHECK_FLAG], {
        cwd: repoRoot,
        env: { ...env, HMW_WEB_URL: DEAD_PORTAL, HMW_WORKER_TOKEN: "load-check", HMW_SELF_RESTART: "0" },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      resolve({ ok: false, reason: `could not start: ${error instanceof Error ? error.message : String(error)}` });
      return;
    }

    let out = "";
    let err = "";
    let done = false;
    const keep = (text, chunk) => (text + chunk).slice(-4_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { out = keep(out, chunk); });
    child.stderr.on("data", (chunk) => { err = keep(err, chunk); });

    const finish = (answer) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(answer);
    };
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      finish({ ok: false, reason: `no answer within ${Math.round(timeoutMs / 1000)} s` });
    }, timeoutMs);

    child.on("error", (error) => finish({ ok: false, reason: `could not start: ${error.message}` }));
    child.on("close", (code, signal) => {
      if (code === 0 && out.includes(LOAD_CHECK_OK)) return finish({ ok: true, reason: "" });
      const lines = err.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      // Node prints the source line first; the line that names the error is the one worth keeping.
      const why = lines.find((line) => /^[A-Za-z]*Error\b[^:]*:/.test(line)) || lines.at(-1) || (code === 0 ? "the file does not know the load check" : "");
      finish({ ok: false, reason: `${signal ? `signal ${signal}` : `exit ${code}`}${why ? `: ${why}` : ""}` });
    });
  });
}
