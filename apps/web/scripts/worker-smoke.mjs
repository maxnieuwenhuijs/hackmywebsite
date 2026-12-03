// worker-smoke.mjs - walk ONE queued run through the worker API by hand.
//
// It claims a real queued run of the portal you point it at, reports a little
// progress, uploads a sealed test report and completes the run. The customer is
// charged the price of the run's package (a completed test costs its price, for a
// Quick scan €249.00). So it needs an explicit target and a run you queued for this purpose:
//
//   WORKER_SMOKE_URL=http://localhost:3124 node --env-file=.env.local scripts/worker-smoke.mjs
//
// The automated version of this is tests/api/runs-*.test.mjs.
import { createCipheriv, createHash, createPublicKey, randomBytes, publicEncrypt, constants } from "node:crypto";

const base = (process.env.WORKER_SMOKE_URL || "").replace(/\/+$/, "");
if (!base) {
  console.error("Set WORKER_SMOKE_URL to the portal to test, for example http://localhost:3124.");
  console.error("This script claims a queued run and completes it, so it never guesses its target.");
  process.exit(1);
}
const token = process.env.WORKER_TOKEN || "local-worker-token-2026";
// The portal measures the address every heartbeat comes from and stops a run whose traffic does not
// leave from its assigned address (S2). A local portal has no egress tunnel in front: after the claim
// this script says the run's address itself, as the tunnel would. Behind a real proxy the proxy
// appends the address it saw, and that one counts, not this.
let sourceIp = null;

async function api(pathname, body) {
  const response = await fetch(`${base}${pathname}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", ...(sourceIp ? { "x-forwarded-for": sourceIp } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let answer;
  try { answer = JSON.parse(text); } catch { answer = text; }
  if (!response.ok) throw new Error(`${pathname} -> ${response.status}: ${text.slice(0, 300)}`);
  return answer;
}

const claim = await api("/api/worker/claim", {});
if (!claim.run) {
  console.log(claim.reason ? `No run for this worker: ${claim.reason}.` : "No queued run. Queue one in the portal first.");
  process.exit(0);
}
const run = claim.run;
sourceIp = claim.egress?.ip ?? null;
console.log(JSON.stringify({ claimed: run.id, host: run.host, tier: run.tier, attempt: run.attempt, egress: claim.egress }, null, 2));

try {
  const beat = await api(`/api/worker/runs/${run.id}/heartbeat`, { version: "smoke-2", ...(claim.egress ? { egressIp: claim.egress.ip } : {}) });
  console.log(JSON.stringify({ heartbeat: beat }, null, 2));
  await api(`/api/worker/runs/${run.id}/events`, {
    events: [{ seq: claim.nextEventSeq, type: "thought", payload: { agent: "mapper", text: "Smoke test note.", important: false, tag: "smoke" } }],
  });
  const progress = await api(`/api/worker/runs/${run.id}/progress`, {
    internalCostCents: 40,
    findings: [{ title: "Smoke finding", severity: "high", status: "confirmed", endpoint: "/smoke" }],
    coverage: { routesProbed: 12, complete: false },
  });
  console.log(JSON.stringify({ progress }, null, 2));
  const control = await api(`/api/worker/runs/${run.id}/control`);
  if (control.cancelRequested) throw new Error("The run has a stop order");

  const html = `<!doctype html><html><body><h1>Worker smoke report</h1><p>${run.host}</p></body></html>`;
  const fileKey = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", fileKey, iv);
  const ciphertext = Buffer.concat([cipher.update(html, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const publicKey = createPublicKey({ key: Buffer.from(claim.reportKey.publicKeySpki, "base64"), format: "der", type: "spki" });
  const wrappedKey = publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, fileKey);
  const upload = await api(`/api/worker/runs/${run.id}/upload`, {
    keyId: claim.reportKey.keyId,
    ciphertext: ciphertext.toString("base64"),
    sha256: createHash("sha256").update(ciphertext).digest("hex"),
    envelope: {
      version: 1,
      alg: "AES-256-GCM",
      keyAlg: "RSA-OAEP-256",
      wrappedKey: wrappedKey.toString("base64"),
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      filename: "worker-smoke.html",
      contentType: "text/html",
      plaintextSha256: createHash("sha256").update(html, "utf8").digest("hex"),
    },
  });
  console.log(JSON.stringify({ uploaded: upload }, null, 2));

  // The portal derives the charge from the internal cost: 40 cents is $5.00.
  const complete = await api(`/api/worker/runs/${run.id}/complete`, {
    status: "COMPLETE",
    internalCostCents: 40,
    coverage: { routesProbed: 12, complete: true },
    findings: [{ title: "Smoke finding", severity: "high", status: "confirmed", endpoint: "/smoke" }],
  });
  console.log(JSON.stringify({ completed: complete }, null, 2));
} catch (error) {
  console.error(`Smoke run failed: ${error.message}`);
  // Do not leave the run hanging on this worker for ten minutes.
  await api(`/api/worker/runs/${run.id}/complete`, { status: "FAILED", error: `worker-smoke: ${error.message}`.slice(0, 500) }).catch(() => undefined);
  process.exit(1);
}
