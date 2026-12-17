// Check whether the OrcaRouter workspace this key belongs to is under a Zero Data Retention
// agreement, and record the proof OrcaRouter documents for it: the `X-Orca-ZDR: active` response
// header. Absent header = no ZDR grant (the workspace may still be on the default: bodies are not
// logged unless the workspace owner turned request logging on; that is a setting, not a lock).
//
//   node scripts/orca-zdr-check.mjs [--model orca/orcacyber-flash-1214]
//
// Reads ORCAROUTER_API_KEY from the environment or from $DSH_HOME/.credentials.yaml (the same
// place the worker reads it). Makes one tiny chat completion request (~$0.01).
//
// Exit code: 0 = X-Orca-ZDR: active, 2 = request ok but no ZDR header, 1 = no key or request failed.
//
// ZDR itself is granted per workspace by OrcaRouter: the workspace owner signs the DPA under
// Compliance in the console, waits for it to show Executed, and asks the OrcaRouter account
// manager to enable ZDR. It is not a per-request switch; once granted, nothing changes in the
// worker's requests. See https://docs.orcarouter.ai/operations/zero-data-retention
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function readKey() {
  if (String(process.env.ORCAROUTER_API_KEY || "").trim()) return process.env.ORCAROUTER_API_KEY.trim();
  const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  for (const file of [path.join(home, ".credentials.yaml"), path.join(os.homedir(), ".dsh", ".credentials.yaml")]) {
    try {
      const match = fs.readFileSync(file, "utf8").match(/^\s*ORCAROUTER_API_KEY:\s*["']?([^\s"']+)/m);
      if (match) return match[1];
    } catch {}
  }
  return "";
}

const args = process.argv.slice(2);
const modelIndex = args.indexOf("--model");
const model = (modelIndex >= 0 ? args[modelIndex + 1] : "") || "orca/orcacyber-flash-1214";
const key = readKey();
if (!key) {
  console.error("No OrcaRouter key: set ORCAROUTER_API_KEY or write it to $DSH_HOME/.credentials.yaml");
  process.exit(1);
}

let workspaceId = null;
try {
  const info = await fetch("https://api.orcarouter.ai/api/v1/key", { headers: { authorization: `Bearer ${key}` } });
  if (info.ok) workspaceId = (await info.json())?.data?.workspace_id ?? null;
} catch {}

let response;
try {
  response = await fetch("https://api.orcarouter.ai/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: "Reply with exactly: ok" }],
      max_tokens: 32,
      reasoning_effort: "low",
    }),
  });
} catch (error) {
  console.error(JSON.stringify({ model, error: `request failed: ${error instanceof Error ? error.message : String(error)}` }));
  process.exit(1);
}

const header = response.headers.get("x-orca-zdr");
const active = String(header || "").trim().toLowerCase() === "active";
const body = await response.text();
let reportedModel = null;
try { reportedModel = JSON.parse(body)?.model ?? null; } catch {}
const result = {
  checkedAt: new Date().toISOString(),
  model,
  reportedModel,
  workspaceId,
  httpStatus: response.status,
  zdrHeader: header,
  zdrActive: active,
  requestId: response.headers.get("x-orca-request-id"),
  route: response.headers.get("x-orca-route"),
};
if (!response.ok) {
  result.error = body.slice(0, 300);
  console.error(JSON.stringify(result));
  process.exit(1);
}
console.log(JSON.stringify(result));
process.exit(active ? 0 : 2);
