// The customer's browser crypto, reproduced with Node's WebCrypto so API-level
// tests can act as the browser (create a report key, open a delivered report)
// and as the worker (seal a report to the customer's public key).
//
// Parameters mirror src/app/delivery/_lib/report-crypto.ts exactly (the module the
// report-key page and the delivery page run in the browser). If those change, change
// this too. tests/unit/sealed-crypto.test.mjs proves the two agree in both directions.

import { createHash, webcrypto } from "node:crypto";

const subtle = webcrypto.subtle;
export const KDF_ITERATIONS = 600_000;
/** New report keys (contract D21). Keys made with 2048 bits before that still open their reports. */
export const RSA_MODULUS_BITS = 3072;
export const RECOVERY_KIT_FORMAT = "hackmywebsite-ai-report-key";

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const unb64 = (value) => new Uint8Array(Buffer.from(value, "base64"));

async function passphraseKey(passphrase, salt, iterations, usages) {
  const material = await subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    usages,
  );
}

/**
 * What the browser sends to POST /api/report-key.
 * Returns { publicKeySpki, encryptedPrivateKey, kdfSalt, kdfIters }.
 * The API refuses fewer than 600,000 rounds and keys under 3072 bits. Pass a lower
 * `iterations` or `modulusLength: 2048` only when you insert the key straight into the
 * database, for example to arrange a key from before the 3072-bit change.
 */
export async function createReportKey(passphrase, { iterations = KDF_ITERATIONS, modulusLength = RSA_MODULUS_BITS } = {}) {
  const pair = await subtle.generateKey(
    { name: "RSA-OAEP", modulusLength, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["encrypt", "decrypt"],
  );
  const spki = new Uint8Array(await subtle.exportKey("spki", pair.publicKey));
  const pkcs8 = new Uint8Array(await subtle.exportKey("pkcs8", pair.privateKey));
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const aesKey = await passphraseKey(passphrase, salt, iterations, ["encrypt"]);
  const encrypted = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv }, aesKey, pkcs8));
  return {
    publicKeySpki: b64(spki),
    encryptedPrivateKey: JSON.stringify({ iv: b64(iv), ciphertext: b64(encrypted) }),
    kdfSalt: b64(salt),
    kdfIters: iterations,
  };
}

/**
 * What a worker does before POST /api/worker/runs/:id/upload: encrypt the report
 * to the customer's public key. Returns { keyId, envelope, ciphertext, sha256 }.
 */
export async function sealForKey({ keyId, publicKeySpki, plaintext, filename = "hackmywebsite-report.html", contentType = "text/html" }) {
  const data = typeof plaintext === "string" ? new TextEncoder().encode(plaintext) : plaintext;
  const publicKey = await subtle.importKey("spki", unb64(publicKeySpki), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
  const fileKeyRaw = webcrypto.getRandomValues(new Uint8Array(32));
  const fileKey = await subtle.importKey("raw", fileKeyRaw, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, tagLength: 128 }, fileKey, data));
  const ciphertext = sealed.subarray(0, sealed.length - 16);
  const tag = sealed.subarray(sealed.length - 16);
  const wrappedKey = new Uint8Array(await subtle.encrypt({ name: "RSA-OAEP" }, publicKey, fileKeyRaw));
  return {
    keyId,
    envelope: {
      version: 1,
      alg: "AES-256-GCM",
      keyAlg: "RSA-OAEP-256",
      wrappedKey: b64(wrappedKey),
      iv: b64(iv),
      tag: b64(tag),
      filename,
      contentType,
      plaintextSha256: createHash("sha256").update(data).digest("hex"),
    },
    ciphertext: b64(ciphertext),
    sha256: createHash("sha256").update(ciphertext).digest("hex"),
  };
}

/**
 * The recovery kit file the report-key page offers for download, built from a UserKey
 * row (or anything with keyId, publicKeySpki, encryptedPrivateKey, kdfSalt, kdfIters).
 * Returns the object; JSON.stringify it to get the file a customer would load.
 */
export function recoveryKitFor(key) {
  const blob = typeof key.encryptedPrivateKey === "string" ? JSON.parse(key.encryptedPrivateKey) : key.encryptedPrivateKey;
  return {
    format: RECOVERY_KIT_FORMAT,
    version: 1,
    keyId: key.keyId,
    publicKeySpki: key.publicKeySpki,
    encryptedPrivateKey: { iv: blob.iv, ciphertext: blob.ciphertext },
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations: key.kdfIters, salt: key.kdfSalt },
    createdAt: key.createdAt instanceof Date ? key.createdAt.toISOString() : key.createdAt ?? null,
    warning:
      "This file does not contain your passphrase. Without your passphrase this key cannot decrypt reports. Store the passphrase separately.",
  };
}

/** A recovery kit (object or JSON text) as the wrapped key openDelivery() takes. */
export function keyFromRecoveryKit(kit) {
  const data = typeof kit === "string" ? JSON.parse(kit) : kit;
  if (data?.format !== RECOVERY_KIT_FORMAT) throw new Error("Not a recovery kit");
  return {
    keyId: data.keyId,
    publicKeySpki: data.publicKeySpki,
    encryptedPrivateKey: JSON.stringify(data.encryptedPrivateKey),
    kdfSalt: data.kdf.salt,
    kdfIters: data.kdf.iterations,
  };
}

/**
 * What the delivery page does with the JSON from POST /api/delivery/:token.
 *
 * Since contract D20 the link and the code return ciphertext only. The wrapped
 * private key comes from one of two places:
 *   - `unlockResponse.key`, which the API includes only for the signed-in owner
 *     of the run (a Client that called loginAs(owner)), or
 *   - `options.key`: a UserKey row, or keyFromRecoveryKit(kit) for a visitor who
 *     loads the recovery kit file in the browser.
 *
 * Throws "Wrong passphrase", "No report key" or an integrity error like the browser does.
 * Returns { text, bytes, filename }.
 */
export async function openDelivery(unlockResponse, passphrase, { key = unlockResponse.key } = {}) {
  if (!key?.encryptedPrivateKey) {
    throw new Error("No report key: the delivery API gives the wrapped key only to the signed-in owner. Pass { key } from a recovery kit or a UserKey row.");
  }
  const encryptedKey = JSON.parse(key.encryptedPrivateKey);
  const aesKey = await passphraseKey(passphrase, unb64(key.kdfSalt), key.kdfIters, ["decrypt"]);
  let pkcs8;
  try {
    pkcs8 = await subtle.decrypt({ name: "AES-GCM", iv: unb64(encryptedKey.iv) }, aesKey, unb64(encryptedKey.ciphertext));
  } catch {
    throw new Error("Wrong passphrase");
  }
  const privateKey = await subtle.importKey("pkcs8", pkcs8, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]);
  const ciphertext = unb64(unlockResponse.ciphertext);
  if (unlockResponse.sha256 && createHash("sha256").update(ciphertext).digest("hex") !== unlockResponse.sha256) {
    throw new Error("Integrity check failed: the download does not match the stored bundle");
  }
  let fileKeyRaw;
  try {
    fileKeyRaw = await subtle.decrypt({ name: "RSA-OAEP" }, privateKey, unb64(unlockResponse.envelope.wrappedKey));
  } catch {
    throw new Error("Wrong key: the report was sealed to a different report key");
  }
  const fileKey = await subtle.importKey("raw", fileKeyRaw, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const tag = unb64(unlockResponse.envelope.tag);
  const combined = new Uint8Array(ciphertext.length + tag.length);
  combined.set(ciphertext);
  combined.set(tag, ciphertext.length);
  let plain;
  try {
    plain = new Uint8Array(
      await subtle.decrypt({ name: "AES-GCM", iv: unb64(unlockResponse.envelope.iv), tagLength: 128 }, fileKey, combined),
    );
  } catch {
    throw new Error("Integrity check failed");
  }
  const digest = createHash("sha256").update(plain).digest("hex");
  if (unlockResponse.envelope.plaintextSha256 && digest !== unlockResponse.envelope.plaintextSha256) {
    throw new Error("Integrity check failed");
  }
  return { text: new TextDecoder().decode(plain), bytes: plain, filename: unlockResponse.envelope.filename };
}
