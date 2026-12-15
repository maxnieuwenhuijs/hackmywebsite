// Everything the customer's browser does with a report key and a sealed report.
//
// Used by the report-key page and the delivery page. It runs on WebCrypto only and has
// no imports, so the same code also runs under Node in the unit tests.
// tests/support/crypto.mjs mirrors these parameters for tests that play the browser.
//
// The passphrase and the unwrapped private key never leave this module's caller:
// nothing in here makes a network request.

export const KDF_ITERATIONS = 600_000;
/** New keys. Keys made earlier with 2048 bits keep working. */
export const RSA_MODULUS_BITS = 3072;
export const MIN_PASSPHRASE_LENGTH = 12;
export const RECOVERY_KIT_FORMAT = "hackmywebsite-ai-report-key";

export type ReportCryptoErrorCode =
  | "unsupported"
  | "wrong-passphrase"
  | "wrong-key"
  | "damaged"
  | "integrity"
  | "malformed"
  | "bad-kit";

/** An error whose message can be shown to the customer as it is. */
export class ReportCryptoError extends Error {
  code: ReportCryptoErrorCode;

  constructor(code: ReportCryptoErrorCode, message: string) {
    super(message);
    this.name = "ReportCryptoError";
    this.code = code;
  }
}

/** The passphrase-wrapped private key, as the server stores it and as a recovery kit holds it. */
export type WrappedKey = {
  keyId?: string | null;
  publicKeySpki?: string | null;
  /** JSON string of { iv, ciphertext }, both base64. The ciphertext ends with the GCM tag. */
  encryptedPrivateKey: string;
  kdfSalt: string;
  kdfIters: number;
  createdAt?: string | null;
};

export type SealedEnvelope = {
  wrappedKey: string;
  iv: string;
  tag: string;
  filename?: string;
  contentType?: string;
  plaintextSha256?: string;
};

function subtle(): SubtleCrypto {
  const api = globalThis.crypto?.subtle;
  if (!api) throw new ReportCryptoError("unsupported", "This browser does not support WebCrypto. Use a current browser over HTTPS.");
  return api;
}

// ------------------------------------------------------------------ encoding

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

export function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    throw new ReportCryptoError("malformed", "The report data is malformed and could not be read.");
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = "";
  for (const byte of view) out += byte.toString(16).padStart(2, "0");
  return out;
}

export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return toHex(await subtle().digest("SHA-256", bytes));
}

// ----------------------------------------------------------------- the key

async function passphraseKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations: number, usages: KeyUsage[]) {
  const material = await subtle().importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    usages,
  );
}

/**
 * A new report key: an RSA-OAEP pair made in this browser, with the private half
 * locked under the passphrase (PBKDF2-SHA-256, then AES-256-GCM).
 * This is exactly what is sent to the server. The passphrase is not part of it.
 */
export async function createReportKeyMaterial(
  passphrase: string,
  options: { modulusLength?: number; iterations?: number } = {},
): Promise<{ publicKeySpki: string; encryptedPrivateKey: string; kdfSalt: string; kdfIters: number }> {
  const iterations = options.iterations ?? KDF_ITERATIONS;
  const pair = await subtle().generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: options.modulusLength ?? RSA_MODULUS_BITS,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["encrypt", "decrypt"],
  );
  const spki = new Uint8Array(await subtle().exportKey("spki", pair.publicKey));
  const pkcs8 = new Uint8Array(await subtle().exportKey("pkcs8", pair.privateKey));
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const aesKey = await passphraseKey(passphrase, salt, iterations, ["encrypt"]);
  const encrypted = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv }, aesKey, pkcs8));
  pkcs8.fill(0);
  return {
    publicKeySpki: toBase64(spki),
    encryptedPrivateKey: JSON.stringify({ iv: toBase64(iv), ciphertext: toBase64(encrypted) }),
    kdfSalt: toBase64(salt),
    kdfIters: iterations,
  };
}

function parseWrappedBlob(wrapped: WrappedKey): { iv: Uint8Array<ArrayBuffer>; ciphertext: Uint8Array<ArrayBuffer> } {
  let blob: unknown;
  try {
    blob = typeof wrapped.encryptedPrivateKey === "string" ? JSON.parse(wrapped.encryptedPrivateKey) : wrapped.encryptedPrivateKey;
  } catch {
    blob = null;
  }
  const candidate = blob as { iv?: unknown; ciphertext?: unknown } | null;
  if (!candidate || typeof candidate.iv !== "string" || typeof candidate.ciphertext !== "string") {
    throw new ReportCryptoError("malformed", "The report key is malformed and could not be read.");
  }
  return { iv: fromBase64(candidate.iv), ciphertext: fromBase64(candidate.ciphertext) };
}

/**
 * Open the private key with the passphrase. Works for every key size we ever issued.
 * A wrong passphrase is the only way the AES-GCM step can fail on an intact blob.
 */
export async function unlockPrivateKey(wrapped: WrappedKey, passphrase: string): Promise<CryptoKey> {
  const blob = parseWrappedBlob(wrapped);
  const iterations = Number(wrapped.kdfIters);
  if (!wrapped.kdfSalt || !Number.isInteger(iterations) || iterations < 1) {
    throw new ReportCryptoError("malformed", "The report key is malformed and could not be read.");
  }
  const aesKey = await passphraseKey(passphrase, fromBase64(wrapped.kdfSalt), iterations, ["decrypt"]);
  let pkcs8: ArrayBuffer;
  try {
    pkcs8 = await subtle().decrypt({ name: "AES-GCM", iv: blob.iv }, aesKey, blob.ciphertext);
  } catch {
    throw new ReportCryptoError("wrong-passphrase", "Wrong passphrase. The report was not decrypted.");
  }
  try {
    return await subtle().importKey("pkcs8", pkcs8, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]);
  } catch {
    throw new ReportCryptoError("malformed", "The report key is malformed and could not be read.");
  }
}

/** True when this passphrase opens this key. Nothing is sent anywhere. */
export async function passphraseOpensKey(wrapped: WrappedKey, passphrase: string): Promise<boolean> {
  try {
    await unlockPrivateKey(wrapped, passphrase);
    return true;
  } catch (error) {
    if (error instanceof ReportCryptoError && error.code === "wrong-passphrase") return false;
    throw error;
  }
}

// ------------------------------------------------------------ the sealed report

/**
 * Decrypt a sealed report with an unlocked private key.
 * The order matters: first the hash of what was downloaded, then the key unwrap, then
 * the authenticated decryption. Nothing is returned unless every check passed, so there
 * is never a partly decrypted report.
 */
export async function openSealedReport(input: {
  envelope: SealedEnvelope;
  ciphertext: Uint8Array<ArrayBuffer> | string;
  /** SHA-256 of the ciphertext as the server stored it. */
  sha256?: string | null;
  privateKey: CryptoKey;
}): Promise<{ bytes: Uint8Array<ArrayBuffer>; text: string; plaintextSha256: string }> {
  const { envelope, privateKey } = input;
  if (!envelope || typeof envelope.wrappedKey !== "string" || typeof envelope.iv !== "string" || typeof envelope.tag !== "string") {
    throw new ReportCryptoError("malformed", "The report data is malformed and could not be read.");
  }
  const ciphertext = typeof input.ciphertext === "string" ? fromBase64(input.ciphertext) : input.ciphertext;
  if (input.sha256) {
    const digest = await sha256Hex(ciphertext);
    if (digest !== input.sha256.toLowerCase()) {
      throw new ReportCryptoError("damaged", "The download does not match the stored report (its SHA-256 differs). Nothing was opened. Try again.");
    }
  }

  let fileKey: CryptoKey;
  try {
    const raw = await subtle().decrypt({ name: "RSA-OAEP" }, privateKey, fromBase64(envelope.wrappedKey));
    fileKey = await subtle().importKey("raw", raw, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  } catch (error) {
    if (error instanceof ReportCryptoError) throw error;
    throw new ReportCryptoError("wrong-key", "This report was sealed to a different report key. Use the passphrase or recovery kit of the key it was sealed to.");
  }

  const tag = fromBase64(envelope.tag);
  const sealed = new Uint8Array(ciphertext.length + tag.length);
  sealed.set(ciphertext);
  sealed.set(tag, ciphertext.length);
  let plain: Uint8Array<ArrayBuffer>;
  try {
    plain = new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: fromBase64(envelope.iv), tagLength: 128 }, fileKey, sealed));
  } catch (error) {
    if (error instanceof ReportCryptoError) throw error;
    throw new ReportCryptoError("integrity", "The report failed its integrity check and was not opened. The stored bundle may be damaged.");
  }
  const plaintextSha256 = await sha256Hex(plain);
  if (envelope.plaintextSha256 && plaintextSha256 !== envelope.plaintextSha256.toLowerCase()) {
    throw new ReportCryptoError("integrity", "The report failed its integrity check and was not opened. The stored bundle may be damaged.");
  }
  return { bytes: plain, text: new TextDecoder().decode(plain), plaintextSha256 };
}

// ------------------------------------------------------------- passphrase rules

export type PassphraseStrength = {
  ok: boolean;
  /** 0 too weak, 1 acceptable, 2 good, 3 strong. */
  level: 0 | 1 | 2 | 3;
  /** Which hint applies, for a translated one (portal.reportKey.setup.strength.hint.<code>). */
  code: "short" | "repetitive" | "pattern" | "guessable" | "sequence" | "more" | "acceptable" | "good" | "strong";
  label: string;
  hint: string;
};

const WEAK_WORDS = ["password", "passphrase", "passwort", "wachtwoord", "qwerty", "azerty", "letmein", "welcome", "iloveyou", "admin", "hackmywebsite", "secret", "changeme"];

/**
 * A guess at how hard a passphrase is to guess. Deliberately simple and honest about
 * it: it refuses what is obviously weak and asks for length. It cannot prove strength.
 * The check runs in the browser only. The server never sees the passphrase.
 */
export function passphraseStrength(passphrase: string): PassphraseStrength {
  const weak = (hint: string, code: PassphraseStrength["code"]): PassphraseStrength => ({ ok: false, level: 0, label: "Too weak", hint, code });
  const characters = [...passphrase];
  if (characters.length < MIN_PASSPHRASE_LENGTH) return weak("Use at least 12 characters. A longer phrase is better.", "short");
  if (new Set(characters.map((character) => character.toLowerCase())).size < 6) {
    return weak("Too repetitive. Use several different words.", "repetitive");
  }
  if (/^(.{1,10})\1+$/s.test(passphrase)) return weak("That repeats one short pattern. Use several different words.", "pattern");

  // What is left once the obvious words, digits and punctuation are taken away?
  let rest = passphrase.toLowerCase();
  for (const word of WEAK_WORDS) rest = rest.split(word).join("");
  rest = rest.replace(/[^a-z\u00c0-\uffff]/g, "");
  if (rest.length < 6) return weak("Too easy to guess. Use a few unrelated words instead of a common word with numbers.", "guessable");

  let steps = 0;
  for (let index = 1; index < characters.length; index++) {
    const distance = Math.abs(characters[index].charCodeAt(0) - characters[index - 1].charCodeAt(0));
    if (distance <= 1) steps += 1;
  }
  if (steps / (characters.length - 1) > 0.6) return weak("That is a keyboard or counting sequence. Use several different words.", "sequence");

  // A rough upper bound: the size of the alphabet in use, per character. A space
  // between words counts as one more symbol, not as "uses punctuation".
  let pool = 0;
  if (/[a-z]/.test(passphrase)) pool += 26;
  if (/[A-Z]/.test(passphrase)) pool += 26;
  if (/[0-9]/.test(passphrase)) pool += 10;
  if (/ /.test(passphrase)) pool += 1;
  if (/[^a-zA-Z0-9 ]/.test(passphrase)) pool += 32;
  const bits = characters.length * Math.log2(Math.max(pool, 2));
  if (bits < 60) return weak("Add more characters or another word.", "more");
  if (bits < 80) return { ok: true, level: 1, label: "Acceptable", hint: "It will do. One more word makes it much stronger.", code: "acceptable" };
  if (bits < 110) return { ok: true, level: 2, label: "Good", hint: "A good length. Keep it in a password manager.", code: "good" };
  return { ok: true, level: 3, label: "Strong", hint: "A strong passphrase. Keep it in a password manager.", code: "strong" };
}

// ---------------------------------------------------------------- recovery kit

export type RecoveryKit = {
  format: typeof RECOVERY_KIT_FORMAT;
  version: 1;
  keyId: string;
  publicKeySpki: string;
  encryptedPrivateKey: { iv: string; ciphertext: string };
  kdf: { name: "PBKDF2"; hash: "SHA-256"; iterations: number; salt: string };
  createdAt: string | null;
  warning: string;
};

/** The file a customer keeps: the locked private key and what is needed to unlock it, never the passphrase. */
export function buildRecoveryKit(key: WrappedKey & { keyId: string; publicKeySpki: string }): RecoveryKit {
  const blob = parseWrappedBlob(key);
  return {
    format: RECOVERY_KIT_FORMAT,
    version: 1,
    keyId: key.keyId,
    publicKeySpki: key.publicKeySpki,
    encryptedPrivateKey: { iv: toBase64(blob.iv), ciphertext: toBase64(blob.ciphertext) },
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations: key.kdfIters, salt: key.kdfSalt },
    createdAt: key.createdAt ?? null,
    warning:
      "This file does not contain your passphrase. Without your passphrase this key cannot decrypt reports. Store the passphrase separately.",
  };
}

/** Read a recovery kit file in the browser. The file is parsed here and never uploaded. */
export function parseRecoveryKit(text: string): WrappedKey & { keyId: string } {
  const bad = () => new ReportCryptoError("bad-kit", "This file is not a hackmywebsite.ai recovery kit.");
  if (typeof text !== "string" || text.length > 100_000) throw bad();
  let kit: unknown;
  try {
    kit = JSON.parse(text);
  } catch {
    throw bad();
  }
  if (!kit || typeof kit !== "object" || Array.isArray(kit)) throw bad();
  const data = kit as Record<string, unknown>;
  if (data.format !== RECOVERY_KIT_FORMAT) throw bad();
  if (data.version !== 1) throw new ReportCryptoError("bad-kit", "This recovery kit has a newer format than this page understands.");
  const blob = (typeof data.encryptedPrivateKey === "string" ? safeJson(data.encryptedPrivateKey) : data.encryptedPrivateKey) as
    | { iv?: unknown; ciphertext?: unknown }
    | null;
  const kdf = data.kdf as { name?: unknown; hash?: unknown; iterations?: unknown; salt?: unknown } | null | undefined;
  if (typeof data.keyId !== "string" || !data.keyId) throw bad();
  if (!blob || typeof blob.iv !== "string" || typeof blob.ciphertext !== "string") throw bad();
  if (!kdf || typeof kdf.salt !== "string" || kdf.name !== "PBKDF2" || kdf.hash !== "SHA-256") throw bad();
  const iterations = Number(kdf.iterations);
  // A kit is a file from disk: do not let a doctored one freeze the page for minutes.
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 10_000_000) throw bad();
  return {
    keyId: data.keyId,
    publicKeySpki: typeof data.publicKeySpki === "string" ? data.publicKeySpki : null,
    encryptedPrivateKey: JSON.stringify({ iv: blob.iv, ciphertext: blob.ciphertext }),
    kdfSalt: kdf.salt,
    kdfIters: iterations,
    createdAt: typeof data.createdAt === "string" ? data.createdAt : null,
  };
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ hostile markup

/**
 * The scripts a report may run in the preview: the report's own code, nothing else. A browser runs an inline script
 * only when the sha256 of its text is on this list, so a script that a scanned site got into a report never runs.
 * A report has three scripts: one in its head (from report-kit/voorbeeld.html), the report kit
 * (report-kit/hackmywebsite-report.js, inlined by report-kit/bundle.mjs) and one at the end (report_kit_build.mjs).
 * Earlier versions stay on the list, so a report sealed before keeps working. A change to one of those scripts needs
 * its new hash here: worker/report-frame.test.mjs builds a report and fails until it is.
 */
export const REPORT_SCRIPT_HASHES = [
  // the script in the head: 2026-12-10 (657a41f), 2026-12-09 (abc8ec4)
  "sha256-Y2DlndXu2GOYO2S8vY1GfnPyM+O2PAmFf6B+MP7m3gg=",
  "sha256-AimMkkcva0Gf0U3KAmY4Hsx45CkH/+evegvAno1Ja24=",
  // the report kit: 2026-12-15 (its PDF button hands out the document of the report), 2026-12-13 (29bab70, with the
  // scroll intro), 2026-12-10 (657a41f), 2026-12-09 (abc8ec4), 2026-11-13 (d8a8fa4), 2026-11-12 (d243b46)
  "sha256-V5eF5p5QrJZXL/T55uK4xTpWIKaJZI6G9VgXAliQkVk=",
  "sha256-a5XzI/9k4mhQkbweM2YKO6JPz0TJjHX5zYI4TpKtMa4=",
  "sha256-fLOfI3Z8nQJMpBx4O655xBlDOvQO2ZePbp3XoON1LxQ=",
  "sha256-CaAmTkj8lYN6Yq6169NE/UDxKtUQi7H0tjj9pZb1/tk=",
  "sha256-9RZegKYBJ3fzTW0Nat73rEyIcWz8NBA6iHFBDZtdokk=",
  "sha256-9RoPgqlh15I5Ce+hIC59S06ERdPXIvQr6YldK3s1hNs=",
  // the script at the end, that shows the real numbers when printing: unchanged since 2026-11-12
  "sha256-Y1AYlCTlAjbe7cIoTFRJurmMLRCHKv3+TQS6koh4Hs4=",
] as const;

/**
 * Our own script in front of the report. The report has no address of its own in the frame (about:srcdoc), and the
 * page cannot reach into a frame of another origin, so it helps the report with four things.
 * FRAME_HELPER_HASH is its sha256.
 */
export const FRAME_HELPER = [
  // Print / PDF of the page asks the frame to print: every finding opens first.
  'addEventListener("message",function(e){if(e.source===parent&&e.data==="hmw:print"){document.querySelectorAll("details").forEach(function(d){d.open=true});print()}});',
  // A link to a place in the report scrolls there. The browser would read "#plan" as an address of the page around
  // the frame, and leave the report. (The kit opens the finding around the place first: it listens on the document.)
  'addEventListener("click",function(e){var a=e.target.closest&&e.target.closest(\'a[href^="#"]\');if(!a||e.defaultPrevented)return;e.preventDefault();try{var id=decodeURIComponent(a.getAttribute("href").slice(1)),t=id&&document.getElementById(id);if(t)t.scrollIntoView();else if(!id||id==="top")scrollTo(0,0)}catch(x){}});',
  // The kit writes the open finding in the address bar. A frame without an address of its own refuses that: let it.
  '(function(){var r=history.replaceState;history.replaceState=function(){try{return r.apply(history,arguments)}catch(x){}}})();',
  // The report's own "save as PDF" button asks the page for the PDF document: a frame like this one may not hand
  // out a file. It says one fixed word, only after a real click, and nothing of the report goes along. Only in a
  // frame: a report that is a page by itself (the demo report) has no page to ask, and its button prints.
  'addEventListener("click",function(e){if(parent!==self&&e.isTrusted&&e.target.closest&&e.target.closest("[data-print]")){e.preventDefault();e.stopImmediatePropagation();parent.postMessage("hmw:pdf","*")}},true);',
].join("");
export const FRAME_HELPER_HASH = "sha256-32iHfe8MeCBekVjeDNzWg1pSeUhnKNVbofZ3mibiSD8=";
/** What the page sends the frame to print it. */
export const FRAME_PRINT_MESSAGE = "hmw:print";
/** What the frame sends the page when the report's own "save as PDF" button is clicked. The only word it ever says. */
export const REPORT_PDF_MESSAGE = "hmw:pdf";

/**
 * A decrypted report is input from a scanned website and is treated as hostile.
 * This policy rides inside the document, in front of everything else: only the report's own scripts (by hash),
 * no network, no forms, no frames. Inline styles and embedded images stay.
 */
export const REPORT_CSP = [
  "default-src 'none'",
  `script-src ${[...REPORT_SCRIPT_HASHES, FRAME_HELPER_HASH].map((hash) => `'${hash}'`).join(" ")}`,
  "style-src 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  "media-src data:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

/**
 * The frame the preview shows a report in. It runs scripts (the policy lets only the report's own run) and may open
 * the print dialog. It never gets allow-same-origin: the report has an origin of its own, so it cannot reach this
 * page, its cookies or its storage, and it cannot open windows, submit forms or move the page.
 */
export const REPORT_FRAME_SANDBOX = "allow-scripts allow-modals";

/**
 * The same report with the policy injected as the first thing the parser sees, and then our frame script.
 * For display and print only. Always light: an older report goes dark with the computer, unless its <html> says
 * otherwise. The parser adds the attribute of our <html> to the one of the report.
 */
export function hardenReportHtml(html: string): string {
  const guard = `<meta http-equiv="Content-Security-Policy" content="${REPORT_CSP}"><meta name="referrer" content="no-referrer"><script>${FRAME_HELPER}</script><html data-theme="light">`;
  const doctype = html.match(/^\uFEFF?\s*<!doctype[^>]*>/i);
  if (doctype) return `${doctype[0]}${guard}${html.slice(doctype[0].length)}`;
  return `<!doctype html>${guard}${html}`;
}

/** The address of a report that is shown in a srcdoc frame. */
const FRAME_ADDRESS = "about:srcdoc";
/** Where an <a ...> tag of the report starts. */
const LINK_OPEN = /<a(?=\s)/gi;
/** Such a tag that points at one of the report's own sections: href="#plan". */
const SECTION_HREF = /^(<a[^>]*?\shref\s*=\s*["']?)#/i;

/**
 * The guarded report for the still page: the frame that runs no script, so FRAME_HELPER cannot keep a link inside
 * the report (not for the live preview, and not for printing).
 * A report in a srcdoc frame inherits the address of this portal page, so the browser reads a link to one of the
 * report's own sections ("#plan") as a link to the portal and tries to load that inside the frame. The portal
 * refuses to be framed, and the reader is left with an empty frame. Written out as the frame's own address, the
 * same link scrolls inside the report. A <base> cannot do this here: the frame also inherits the content policy
 * of the portal page, which refuses one.
 * Only the address of such a link changes. The live preview and the print copy stay as hardenReportHtml() makes
 * them, with the links the report has.
 */
export function stillReportHtml(html: string): string {
  const guarded = hardenReportHtml(html);
  // Tag by tag, and never back over text that was already read: a report holds content of the tested website,
  // and one that was shaped to be slow to search must not cost the browser more time than its length.
  const opening = new RegExp(LINK_OPEN.source, LINK_OPEN.flags);
  let out = "";
  let done = 0;
  for (let open = opening.exec(guarded); open; open = opening.exec(guarded)) {
    const close = guarded.indexOf(">", open.index);
    if (close < 0) break; // no tag closes after this point
    const tag = guarded.slice(open.index, close + 1);
    const pointed = tag.replace(SECTION_HREF, `$1${FRAME_ADDRESS}#`);
    if (pointed !== tag) {
      out += guarded.slice(done, open.index) + pointed;
      done = close + 1;
    }
    opening.lastIndex = close + 1;
  }
  return out + guarded.slice(done);
}

// ---------------------------------------------------------- the PDF document

const PDF_BLOCK_OPEN = '<script type="application/pdf" id="hmw-pdf"';
const PDF_BLOCK_CLOSE = "</script>";
/** A document larger than this is not handed out. A report with its document inside stays under the upload limit. */
const MAX_PDF_BYTES = 20 * 1024 * 1024;

/**
 * The PDF document a report carries, and the report without it.
 *
 * The worker's typesetter sets a finished report as an A4 document and puts that at the very end of the file, as a
 * block of base64 that a browser never runs (report-kit/pdf.mjs). The page hands that file out as the PDF, and shows
 * the report without the block: the preview has no use for it.
 *
 * Null when the report has none: one sealed before reports had a document, or one the typesetter could not set (the
 * page then prints the report, as before). Only a block at the very end of the file counts, where the typesetter
 * puts it. A report holds content of the tested website, and a block that a site got into the middle of a report is
 * never handed out as our document. The name in the block is not used: the page names the file itself.
 */
export function embeddedReportPdf(html: string): { bytes: Uint8Array<ArrayBuffer>; html: string } | null {
  const start = html.lastIndexOf(PDF_BLOCK_OPEN);
  if (start < 0) return null;
  const open = html.indexOf(">", start + PDF_BLOCK_OPEN.length);
  if (open < 0 || open - start > 200 || !/^(?: data-name="[A-Za-z0-9._-]*")?$/.test(html.slice(start + PDF_BLOCK_OPEN.length, open))) return null;
  const close = html.indexOf(PDF_BLOCK_CLOSE, open);
  if (close < 0) return null;
  let end = close + PDF_BLOCK_CLOSE.length;
  // after the block the page ends, and nothing else follows
  if (html.length - end > 64 || !/^\s*<\/body>\s*<\/html>\s*$/i.test(html.slice(end))) return null;
  const data = html.slice(open + 1, close);
  if (data.length > Math.ceil(MAX_PDF_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64(data);
  } catch {
    return null;
  }
  // a whole PDF file: it says so at its start and at its end
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(Math.max(0, from), to));
  if (ascii(0, 5) !== "%PDF-" || !ascii(bytes.length - 1024, bytes.length).includes("%%EOF")) return null;
  if (html[end] === "\n") end += 1;
  return { bytes, html: html.slice(0, start) + html.slice(end) };
}
