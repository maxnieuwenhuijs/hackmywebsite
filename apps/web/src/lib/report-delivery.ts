import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import path from "node:path";

// Pure rules for sealed report delivery: codes, link tokens, storage paths and the
// shape of an uploaded bundle. Nothing here talks to the database.
//
// This module has no "@/..." imports on purpose: unit tests load it directly.
// Anything that needs the environment takes it as an argument; the callers that
// know the deployment live in report-bundle.ts.

export const DELIVERY_CODE_TTL_MS = 48 * 60 * 60 * 1000;
/**
 * Days a sealed report and the stored findings of its test stay after the test ended. Then the
 * retention job (report-bundle.ts) erases them. The privacy statement, the data processing agreement
 * and the portal say this number; the guides and the chat read it from here.
 */
export const REPORT_RETENTION_DAYS = 90;
export const MAX_WRONG_CODES = 10;
/** New codes a customer may request per report and hour. The code issued at sealing does not count. */
export const MAX_REISSUES_PER_HOUR = 6;
export const MAX_BUNDLE_BYTES = 25 * 1024 * 1024;
export const MIN_BUNDLE_BYTES = 32;

// Crockford base32: no I, L, O or U, so a code can be read out loud and typed back.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

// ----------------------------------------------------------------- the pepper

export const LOCAL_DEV_PEPPER = "local-dev-pepper";
const PLACEHOLDER_PEPPERS = new Set(["replace-with-long-random", "changeme", "secret", LOCAL_DEV_PEPPER]);

/**
 * The secret that codes are hashed with and link tokens are derived from.
 * On a real host a missing, short or placeholder value is refused: without it the
 * hashes in the database protect nothing. A local deployment may run without one.
 */
export function resolveDeliveryPepper(value: string | undefined, local: boolean): string {
  const pepper = (value || "").trim();
  if (pepper.length >= 16 && !PLACEHOLDER_PEPPERS.has(pepper)) return pepper;
  if (local) return pepper || LOCAL_DEV_PEPPER;
  throw new Error("DELIVERY_CODE_PEPPER is not set to a real secret. Delivery codes cannot be issued or checked.");
}

// ---------------------------------------------------------------------- codes

/** A new 48-hour code: 12 symbols, 60 bits, shown as XXXX-XXXX-XXXX. */
export function createDeliveryCode(options: { devCode?: string | null } = {}): string {
  const fixed = (options.devCode || "").trim();
  if (fixed) return fixed.toUpperCase();
  let raw = "";
  // 256 is a multiple of 32, so the modulo does not favour any symbol.
  for (const byte of randomBytes(12)) raw += ALPHABET[byte % ALPHABET.length];
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

/**
 * What a person typed, written the way we issued it. Dashes and spaces are optional,
 * case does not matter, and the letters that look like digits are forgiven
 * (O is 0, I and L are 1). Null when it cannot be one of our codes.
 */
export function normalizeDeliveryCode(input: string): string | null {
  const symbols = String(input || "")
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (symbols.length !== 12) return null;
  for (const symbol of symbols) {
    if (!ALPHABET.includes(symbol)) return null;
  }
  return `${symbols.slice(0, 4)}-${symbols.slice(4, 8)}-${symbols.slice(8, 12)}`;
}

/** The spellings worth checking for one typed code: as typed, and as we would have issued it. */
export function deliveryCodeCandidates(input: string): string[] {
  const typed = String(input || "").trim().toUpperCase();
  const canonical = normalizeDeliveryCode(input);
  if (canonical && canonical !== typed) return [typed, canonical];
  return [typed];
}

export function hashDeliveryCode(code: string, pepper: string): string {
  return createHmac("sha256", pepper).update(code.trim().toUpperCase()).digest("hex");
}

/** Constant time for each candidate, and every candidate is always checked. */
export function deliveryCodeMatches(input: string, codeHmac: string, pepper: string): boolean {
  let matched = false;
  for (const candidate of deliveryCodeCandidates(input)) {
    if (safeHexEqual(hashDeliveryCode(candidate, pepper), codeHmac)) matched = true;
  }
  return matched;
}

export function safeHexEqual(left: string, right: string): boolean {
  if (typeof left !== "string" || typeof right !== "string") return false;
  if (left.length !== right.length || left.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(left) || !/^[0-9a-f]*$/i.test(right)) return false;
  try {
    return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
  } catch {
    return false;
  }
}

// --------------------------------------------------------------- link tokens

/** Row id for a new delivery code. The link token is derived from it. */
export function createDeliveryId(): string {
  return `dlv_${randomBytes(12).toString("hex")}`;
}

/**
 * The token in /delivery/<token>. It is derived from the row id with the pepper, so
 * the portal can show the signed-in owner the same link again without ever storing it.
 * The database keeps only its SHA-256.
 */
export function deriveDeliveryToken(deliveryId: string, pepper: string): string {
  return createHmac("sha256", pepper).update(`delivery-token:v1:${deliveryId}`).digest("base64url");
}

export function hashDeliveryToken(token: string): string {
  return createHash("sha256").update(String(token)).digest("hex");
}

/** A random token, for callers that do not have a row id yet. */
export function createDeliveryToken(): string {
  return randomBytes(32).toString("base64url");
}

// -------------------------------------------------------------------- storage

type Env = Record<string, string | undefined>;

export function reportStorageRoot(env: Env = process.env): string {
  return path.resolve(env.REPORT_STORAGE_DIR || path.join(process.cwd(), "data", "reports"));
}

function isInside(resolved: string, root: string): boolean {
  const relative = path.relative(root, resolved);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

const STORAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;

/**
 * Kept for callers that build a path themselves: the path must be the root or inside it.
 * A plain file name, the form new rows store, is taken relative to the root.
 * Prefer resolveStorageKey() for a ReportBundle.storageKey.
 */
export function assertStoragePath(filePath: string, root: string = reportStorageRoot()): string {
  const plainName = !path.isAbsolute(filePath) && STORAGE_NAME.test(filePath) && !filePath.includes("..");
  const resolved = plainName ? path.resolve(root, filePath) : path.resolve(filePath);
  if (resolved !== root && !isInside(resolved, root)) {
    throw new Error("Report storage path is outside the configured root");
  }
  return resolved;
}

/** What is stored in ReportBundle.storageKey for a new bundle: a file name, never a path. */
export function bundleStorageKey(bundleId: string): string {
  const name = `${bundleId}.bin`;
  if (!STORAGE_NAME.test(name)) throw new Error("Invalid bundle id for storage");
  return name;
}

/**
 * Where a bundle lives on this machine.
 * New rows hold a file name relative to the storage root. Older rows hold the absolute
 * path of the machine that wrote them: that path is used when it is still inside the
 * root, otherwise its file name is looked up in the current root, so moving the storage
 * directory does not orphan every report.
 */
export function resolveStorageKey(storageKey: string, root: string = reportStorageRoot()): string {
  const key = String(storageKey || "");
  if (!key || key.includes("\0")) throw new Error("Empty storage key");
  const absolute = path.isAbsolute(key) || path.win32.isAbsolute(key) || path.posix.isAbsolute(key);
  if (absolute && path.isAbsolute(key)) {
    const resolved = path.resolve(key);
    if (isInside(resolved, root)) return resolved;
  }
  const name = absolute ? key.split(/[\\/]/).pop() || "" : key;
  if (!STORAGE_NAME.test(name) || name.includes("..")) {
    throw new Error("Report storage key is not a plain file name");
  }
  const resolved = path.resolve(root, name);
  if (!isInside(resolved, root)) throw new Error("Report storage path is outside the configured root");
  return resolved;
}

// ------------------------------------------------------------ bundle uploads

const HEX_64 = /^[0-9a-f]{64}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
/** RSA-OAEP output is as long as the key modulus: 2048, 3072 or 4096 bits. */
const WRAPPED_KEY_BYTES = new Set([256, 384, 512]);
const CONTENT_TYPES = new Set(["text/html"]);

/** Standard base64 with correct padding, decoded. Null for base64url, stray characters or bad padding. */
export function decodeStrictBase64(value: unknown): Buffer | null {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0 || !BASE64.test(value)) return null;
  const decoded = Buffer.from(value, "base64");
  return decoded.toString("base64") === value ? decoded : null;
}

/**
 * Encrypted bytes look random. A document, an archive or readable text does not.
 * The markers are long enough, and the share of printable bytes high enough, that
 * real ciphertext is never refused by accident (about 38% of random bytes are printable).
 */
function looksLikePlaintext(bytes: Buffer): boolean {
  const head = bytes.subarray(0, Math.min(bytes.length, 2048));
  const text = head.toString("latin1").toLowerCase();
  if (text.startsWith("<!doctype") || text.startsWith("<html") || text.startsWith("%pdf-") || text.startsWith("pk\u0003\u0004")) {
    return true;
  }
  let printable = 0;
  for (const byte of head) {
    if (byte === 9 || byte === 10 || byte === 13 || (byte >= 32 && byte < 127)) printable += 1;
  }
  return printable / head.length > 0.9;
}

export type BundleEnvelope = {
  version: 1;
  alg: "AES-256-GCM";
  keyAlg: "RSA-OAEP-256";
  wrappedKey: string;
  iv: string;
  tag: string;
  filename: string;
  contentType: string;
  plaintextSha256: string;
};

export type BundleUploadResult =
  | { ok: true; keyId: string; envelope: BundleEnvelope; ciphertext: Buffer; sha256: string }
  | { ok: false; error: string };

/**
 * Is this worker upload a sealed bundle in the one format the browser can open?
 * The portal cannot decrypt, so it checks everything that can be checked without the
 * key: the declared algorithms, exact field lengths, strict base64, the ciphertext
 * hash and size, and that the "ciphertext" is not a readable document.
 * The returned envelope holds the known fields only; nothing else is stored.
 */
export function validateBundleUpload(body: unknown): BundleUploadResult {
  const fail = (error: string): BundleUploadResult => ({ ok: false, error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("Upload body must be a JSON object");
  const input = body as Record<string, unknown>;

  const keyId = typeof input.keyId === "string" ? input.keyId : "";
  if (!/^[A-Za-z0-9_-]{6,80}$/.test(keyId)) return fail("Missing or malformed keyId");

  const raw = input.envelope;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail("Missing envelope");
  const envelope = raw as Record<string, unknown>;
  if (envelope.version !== 1) return fail("Unsupported envelope version: expected 1");
  if (envelope.alg !== "AES-256-GCM") return fail("Unsupported alg: expected AES-256-GCM");
  if (envelope.keyAlg !== "RSA-OAEP-256") return fail("Unsupported keyAlg: expected RSA-OAEP-256");

  const wrappedKey = decodeStrictBase64(envelope.wrappedKey);
  if (!wrappedKey) return fail("wrappedKey must be standard base64");
  if (!WRAPPED_KEY_BYTES.has(wrappedKey.length)) return fail("wrappedKey has the wrong length for an RSA-OAEP key wrap");
  const iv = decodeStrictBase64(envelope.iv);
  if (!iv || iv.length !== 12) return fail("iv must be 12 bytes of standard base64");
  const tag = decodeStrictBase64(envelope.tag);
  if (!tag || tag.length !== 16) return fail("tag must be 16 bytes of standard base64");

  const filename = typeof envelope.filename === "string" ? envelope.filename : "";
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,119}$/.test(filename) || filename.includes("..")) return fail("filename must be a plain file name");
  const contentType = typeof envelope.contentType === "string" ? envelope.contentType : "";
  if (!CONTENT_TYPES.has(contentType)) return fail("Unsupported contentType: expected text/html");
  const plaintextSha256 = typeof envelope.plaintextSha256 === "string" ? envelope.plaintextSha256 : "";
  if (!HEX_64.test(plaintextSha256)) return fail("plaintextSha256 must be 64 lowercase hex characters");

  if (typeof input.ciphertext !== "string" || input.ciphertext.length === 0) return fail("Missing ciphertext");
  // Check the length before decoding: four base64 characters carry three bytes.
  if (input.ciphertext.length > Math.ceil(MAX_BUNDLE_BYTES / 3) * 4 + 4) return fail("Bundle size is out of range");
  const ciphertext = decodeStrictBase64(input.ciphertext);
  if (!ciphertext) return fail("ciphertext must be standard base64");
  if (ciphertext.length < MIN_BUNDLE_BYTES || ciphertext.length > MAX_BUNDLE_BYTES) return fail("Bundle size is out of range");
  if (looksLikePlaintext(ciphertext)) return fail("ciphertext is readable: the bundle is not encrypted");

  const sha256 = createHash("sha256").update(ciphertext).digest("hex");
  if (typeof input.sha256 !== "string" || input.sha256 !== sha256) return fail("Ciphertext hash mismatch");
  if (sha256 === plaintextSha256) return fail("ciphertext and plaintext have the same hash: the bundle is not encrypted");

  return {
    ok: true,
    keyId,
    envelope: {
      version: 1,
      alg: "AES-256-GCM",
      keyAlg: "RSA-OAEP-256",
      wrappedKey: envelope.wrappedKey as string,
      iv: envelope.iv as string,
      tag: envelope.tag as string,
      filename,
      contentType,
      plaintextSha256,
    },
    ciphertext,
    sha256,
  };
}

// ------------------------------------------------------------- report keys

export const NEW_KEY_MODULUS_BITS = 3072;
export const MIN_KDF_ITERATIONS = 600_000;
export const MAX_KDF_ITERATIONS = 5_000_000;

export type ReportKeyInput = {
  publicKeySpki: string;
  encryptedPrivateKey: string;
  kdfSalt: string;
  kdfIters: number;
};

/**
 * The fields of a key registration that can be checked without parsing the key:
 * strict base64, an AES-GCM blob of a plausible size, a real salt and enough
 * key-stretching rounds. The caller parses the public key itself.
 */
export function validateReportKeyFields(body: unknown): { ok: true; key: ReportKeyInput; spki: Buffer } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("Invalid body");
  const input = body as Record<string, unknown>;

  const spki = decodeStrictBase64(input.publicKeySpki);
  if (!spki || spki.length < 200 || spki.length > 1200) return fail("Invalid public key");

  const salt = decodeStrictBase64(input.kdfSalt);
  if (!salt || salt.length < 16 || salt.length > 64) return fail("Invalid KDF salt");

  const kdfIters = Number(input.kdfIters);
  if (!Number.isInteger(kdfIters) || kdfIters < MIN_KDF_ITERATIONS || kdfIters > MAX_KDF_ITERATIONS) return fail("Invalid KDF iterations");

  if (typeof input.encryptedPrivateKey !== "string" || input.encryptedPrivateKey.length > 20_000) return fail("Invalid encrypted private key");
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.encryptedPrivateKey);
  } catch {
    return fail("Invalid encrypted private key");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fail("Invalid encrypted private key");
  const blob = parsed as Record<string, unknown>;
  const iv = decodeStrictBase64(blob.iv);
  const ciphertext = decodeStrictBase64(blob.ciphertext);
  if (!iv || iv.length !== 12) return fail("Invalid encrypted private key");
  // PKCS#8 of an RSA key plus the 16-byte GCM tag: about 1.2 kB for 2048 bits, 2.4 kB for 4096.
  if (!ciphertext || ciphertext.length < 1000 || ciphertext.length > 4000) return fail("Invalid encrypted private key");

  return {
    ok: true,
    spki,
    key: {
      publicKeySpki: input.publicKeySpki as string,
      encryptedPrivateKey: JSON.stringify({ iv: blob.iv, ciphertext: blob.ciphertext }),
      kdfSalt: input.kdfSalt as string,
      kdfIters,
    },
  };
}
