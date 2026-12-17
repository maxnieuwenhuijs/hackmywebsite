// Usage: node dsh-retention-selftest.mjs   (exit 0 = all assertions passed, 1 = failure)
//
// No network, no DSH, no database. Checks that the worker's DSH transcript cleanup removes exactly
// what it should: the session directories, their project-cache rows and their attachments of
// finished runs, while keeping the sessions of a run that is still going on (the runner resumes
// its own session between phases; see pruneDshSessions() in scan_retention.mjs).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { dshHome, pruneDshSessions } = await import("./scan_retention.mjs");

const SCRATCH = path.join(os.tmpdir(), `hmw-dsh-retention-${process.pid}-${Date.now()}`);
const home = path.join(SCRATCH, "dsh");
const now = Date.now();
const OLD = new Date(now - 3 * 60 * 60 * 1000);
const BEFORE = now - 60 * 1000;

let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name}${detail ? `\n      ${detail}` : ""}`);
  }
}

function put(file, when = null, text = "transcript") {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (when) fs.utimesSync(file, when, when);
  return file;
}

fs.rmSync(SCRATCH, { recursive: true, force: true });

const sessionsRoot = path.join(home, "sessions");
const cacheDir = path.join(home, "storages", "session_projcache", "sessions");
const attachments = path.join(home, "attachments", "v1");

// An earlier run: two sessions (one under another project key), its cache rows and attachments.
const oldSessionA = path.join(sessionsRoot, "--opt-hackmywebsite--", "session-old-a");
const oldSessionC = path.join(sessionsRoot, "--home-hmw--", "session-old-c");
put(path.join(oldSessionA, "session.v4.jsonl.zstd"), OLD);
put(path.join(oldSessionA, "session.lock"), OLD);
put(path.join(oldSessionC, "session.v4.jsonl.zstd"), OLD);
put(path.join(cacheDir, "session-old-a.json"), OLD);
put(path.join(cacheDir, "session-orphan.json"), OLD);
put(path.join(attachments, "objects", "ab", "old-blob.bin"), OLD);
put(path.join(attachments, "tmp", "old-tmp.bin"), OLD);

// The run that is going on now (sessions touched recently, one of them resumed after it started).
const currentSession = path.join(sessionsRoot, "--opt-hackmywebsite--", "session-current-b");
put(path.join(currentSession, "session.v4.jsonl.zstd"), new Date(now - 10 * 1000));
put(path.join(currentSession, "session.lock"), OLD); // the lock can be older than the resumed transcript
put(path.join(cacheDir, "session-current-b.json"), new Date(now - 10 * 1000));
put(path.join(attachments, "objects", "cd", "new-blob.bin"), new Date(now - 10 * 1000));
put(path.join(attachments, "tmp", "new-tmp.bin"), new Date(now - 10 * 1000));

// 1. A prune during a run only removes what is older than the run; the run's own transcripts stay.
const during = pruneDshSessions({ home, before: BEFORE });
check(
  "prune during a run removes the older sessions, cache rows and attachments and keeps the current run's",
  during.sessions === 2 && during.cacheRows === 2 && during.attachments === 2
    && !fs.existsSync(oldSessionA) && !fs.existsSync(oldSessionC)
    && !fs.existsSync(path.join(cacheDir, "session-old-a.json")) && !fs.existsSync(path.join(cacheDir, "session-orphan.json"))
    && !fs.existsSync(path.join(attachments, "objects", "ab")) && !fs.existsSync(path.join(attachments, "tmp", "old-tmp.bin"))
    && fs.existsSync(path.join(currentSession, "session.v4.jsonl.zstd"))
    && fs.existsSync(path.join(cacheDir, "session-current-b.json"))
    && fs.existsSync(path.join(attachments, "objects", "cd", "new-blob.bin"))
    && fs.existsSync(path.join(attachments, "tmp", "new-tmp.bin")),
  JSON.stringify({ during, oldA: fs.existsSync(oldSessionA), cur: fs.existsSync(currentSession) }),
);
check(
  "the empty project directory of the removed sessions is gone too",
  !fs.existsSync(path.join(sessionsRoot, "--home-hmw--")) && fs.existsSync(path.join(sessionsRoot, "--opt-hackmywebsite--")),
);

// 2. A prune when the run is over (the worker's finally block, startup, the idle half-hourly pass)
//    removes everything, including the transcripts of the run that just ended.
const after = pruneDshSessions({ home, before: Date.now() });
check(
  "a prune after the run removes the run's own sessions, cache rows and attachments",
  after.sessions === 1 && after.cacheRows === 1 && after.attachments === 2
    && !fs.existsSync(currentSession) && !fs.existsSync(path.join(cacheDir, "session-current-b.json"))
    && !fs.existsSync(path.join(attachments, "objects", "cd")) && !fs.existsSync(path.join(attachments, "tmp", "new-tmp.bin")),
  JSON.stringify({ after, cur: fs.existsSync(currentSession) }),
);
check(
  "nothing of a transcript is left in the DSH home afterwards",
  !fs.existsSync(sessionsRoot) || fs.readdirSync(sessionsRoot).length === 0
    ? true
    : fs.readdirSync(sessionsRoot).every((project) => fs.readdirSync(path.join(sessionsRoot, project)).length === 0),
);
const emptyDir = (dir) => !fs.existsSync(dir) || fs.readdirSync(dir).length === 0;
check(
  "no cache row or attachment file remains",
  emptyDir(cacheDir) && emptyDir(path.join(attachments, "objects")) && emptyDir(path.join(attachments, "tmp")),
);

// 3. Nothing to prune (fresh host, unknown home, junk files) is not an error.
const empty = pruneDshSessions({ home: path.join(SCRATCH, "does-not-exist") });
check("a missing DSH home yields zero removals and no throw", empty.sessions === 0 && empty.cacheRows === 0 && empty.attachments === 0);
const keep = path.join(SCRATCH, "dsh-keep");
put(path.join(keep, "sessions", "--x--", "not-a-session", "file.txt"), OLD);
put(path.join(keep, "storages", "session_projcache", "sessions", "notes.txt"), OLD);
const untouched = pruneDshSessions({ home: keep, before: Date.now() });
check(
  "files that are not sessions or session rows are left alone",
  untouched.sessions === 0 && untouched.cacheRows === 0
    && fs.existsSync(path.join(keep, "sessions", "--x--", "not-a-session", "file.txt"))
    && fs.existsSync(path.join(keep, "storages", "session_projcache", "sessions", "notes.txt")),
);

// 4. dshHome follows the worker environment: HMW_DSH_HOME, then DSH_HOME, then ~/.dsh.
const saved = { HMW_DSH_HOME: process.env.HMW_DSH_HOME, DSH_HOME: process.env.DSH_HOME };
process.env.HMW_DSH_HOME = "/tmp/hmw-dsh-test";
process.env.DSH_HOME = "/var/lib/hmw/.dsh";
const fromOverride = dshHome();
delete process.env.HMW_DSH_HOME;
const fromDshHomeEnv = dshHome();
delete process.env.DSH_HOME;
const fromDefault = dshHome();
check(
  "dshHome() uses HMW_DSH_HOME, then DSH_HOME, then ~/.dsh",
  fromOverride === "/tmp/hmw-dsh-test" && fromDshHomeEnv === "/var/lib/hmw/.dsh" && fromDefault === path.join(os.homedir(), ".dsh"),
  JSON.stringify({ fromOverride, fromDshHomeEnv, fromDefault }),
);
for (const [name, value] of Object.entries(saved)) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

fs.rmSync(SCRATCH, { recursive: true, force: true });

console.log(`dsh-retention-selftest: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
