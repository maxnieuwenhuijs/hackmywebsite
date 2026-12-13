// The browser's side of sealed reports (src/app/delivery/_lib/report-crypto.ts),
// run under Node's WebCrypto, against the worker's side as tests/support/crypto.mjs
// plays it. Proves the two agree in both directions, that old 2048-bit keys still
// open, and that every failure is a clean, readable refusal with no partial output.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createPublicKey } from "node:crypto";
import fs from "node:fs";
import {
  FRAME_HELPER,
  FRAME_HELPER_HASH,
  FRAME_PRINT_MESSAGE,
  KDF_ITERATIONS,
  REPORT_CSP,
  REPORT_FRAME_SANDBOX,
  REPORT_SCRIPT_HASHES,
  RSA_MODULUS_BITS,
  ReportCryptoError,
  buildRecoveryKit,
  createReportKeyMaterial,
  hardenReportHtml,
  openSealedReport,
  parseRecoveryKit,
  passphraseOpensKey,
  passphraseStrength,
  stillReportHtml,
  unlockPrivateKey,
} from "../../src/app/delivery/_lib/report-crypto.ts";
import * as mirror from "../support/crypto.mjs";

const PASSPHRASE = "four unrelated words here 2026";
const REPORT = "<!doctype html><html><body><h1>Report éñ ✓</h1><p>Evidence for the unit test.</p></body></html>";

// One key for the whole file: generating a 3072-bit key takes a moment.
const browserKey = await createReportKeyMaterial(PASSPHRASE);
const sealed = await mirror.sealForKey({ keyId: "rk_unit", publicKeySpki: browserKey.publicKeySpki, plaintext: REPORT });

function bits(publicKeySpki) {
  return createPublicKey({ key: Buffer.from(publicKeySpki, "base64"), format: "der", type: "spki" }).asymmetricKeyDetails.modulusLength;
}

async function refusal(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail("expected a refusal, but the report was opened");
}

test("a new report key is RSA-OAEP 3072 with 600,000 PBKDF2 rounds, and the passphrase is not in it", () => {
  assert.equal(RSA_MODULUS_BITS, 3072);
  assert.equal(bits(browserKey.publicKeySpki), 3072);
  assert.equal(browserKey.kdfIters, 600_000);
  assert.equal(KDF_ITERATIONS, mirror.KDF_ITERATIONS);
  assert.equal(Buffer.from(browserKey.kdfSalt, "base64").length, 16);
  const blob = JSON.parse(browserKey.encryptedPrivateKey);
  assert.equal(Buffer.from(blob.iv, "base64").length, 12);
  assert.ok(!JSON.stringify(browserKey).includes(PASSPHRASE));
});

test("the test mirror makes the same kind of key", async () => {
  assert.equal(mirror.RSA_MODULUS_BITS, RSA_MODULUS_BITS);
  const key = await mirror.createReportKey(PASSPHRASE);
  assert.equal(bits(key.publicKeySpki), 3072);
  assert.equal(key.kdfIters, 600_000);
});

test("what a worker seals to the browser's key, the browser opens", async () => {
  const privateKey = await unlockPrivateKey(browserKey, PASSPHRASE);
  const opened = await openSealedReport({ envelope: sealed.envelope, ciphertext: sealed.ciphertext, sha256: sealed.sha256, privateKey });
  assert.equal(opened.text, REPORT);
  assert.equal(opened.plaintextSha256, sealed.envelope.plaintextSha256);
  assert.equal(Buffer.from(opened.bytes).toString("utf8"), REPORT);
});

test("the browser module and the test mirror open each other's keys", async () => {
  // Browser key, opened by the mirror (what an API test does).
  const viaMirror = await mirror.openDelivery({ envelope: sealed.envelope, ciphertext: sealed.ciphertext, sha256: sealed.sha256 }, PASSPHRASE, { key: browserKey });
  assert.equal(viaMirror.text, REPORT);
  // Mirror key, opened by the browser module (what the real page does with a factory customer).
  const mirrorKey = await mirror.createReportKey(PASSPHRASE);
  const forMirror = await mirror.sealForKey({ keyId: "rk_mirror", publicKeySpki: mirrorKey.publicKeySpki, plaintext: REPORT });
  const privateKey = await unlockPrivateKey(mirrorKey, PASSPHRASE);
  assert.equal((await openSealedReport({ envelope: forMirror.envelope, ciphertext: forMirror.ciphertext, privateKey })).text, REPORT);
});

test("a 2048-bit key from before the change still opens its reports", async () => {
  const oldKey = await mirror.createReportKey(PASSPHRASE, { modulusLength: 2048 });
  assert.equal(bits(oldKey.publicKeySpki), 2048);
  const oldReport = await mirror.sealForKey({ keyId: "rk_old", publicKeySpki: oldKey.publicKeySpki, plaintext: REPORT });
  assert.equal(Buffer.from(oldReport.envelope.wrappedKey, "base64").length, 256);
  const privateKey = await unlockPrivateKey(oldKey, PASSPHRASE);
  assert.equal((await openSealedReport({ envelope: oldReport.envelope, ciphertext: oldReport.ciphertext, sha256: oldReport.sha256, privateKey })).text, REPORT);
  assert.equal((await mirror.openDelivery(oldReport, PASSPHRASE, { key: oldKey })).text, REPORT);
});

test("a wrong passphrase is refused with the sentence the page shows", async () => {
  const error = await refusal(unlockPrivateKey(browserKey, `${PASSPHRASE}!`));
  assert.ok(error instanceof ReportCryptoError);
  assert.equal(error.code, "wrong-passphrase");
  assert.equal(error.message, "Wrong passphrase. The report was not decrypted.");
  assert.equal(await passphraseOpensKey(browserKey, `${PASSPHRASE}!`), false);
  assert.equal(await passphraseOpensKey(browserKey, PASSPHRASE), true);
  await assert.rejects(mirror.openDelivery(sealed, "not the passphrase", { key: browserKey }), /Wrong passphrase/);
});

test("everything that can go wrong is told in the visitor's language", () => {
  const lib = (name) => fs.readFileSync(new URL(`../../src/app/delivery/_lib/${name}`, import.meta.url), "utf8");
  const thrown = new Set([...lib("report-crypto.ts").matchAll(/new ReportCryptoError\("[^"]+", "([^"]+)"\)/g)].map((match) => match[1]));
  const translated = new Map([...lib("crypto-text.ts").matchAll(/^ {2}"([^"]+)": "([^"]+)",$/gm)].map((match) => [match[1], match[2]]));
  const texts = JSON.parse(fs.readFileSync(new URL("../../messages/en.json", import.meta.url), "utf8")).delivery.unlock.crypto;
  assert.ok(thrown.size > 5);
  for (const message of thrown) assert.equal(texts[translated.get(message)], message);
});

test("a download that differs from the stored hash is refused before anything is decrypted", async () => {
  const privateKey = await unlockPrivateKey(browserKey, PASSPHRASE);
  const flipped = Buffer.from(sealed.ciphertext, "base64");
  flipped[7] ^= 1;
  const error = await refusal(openSealedReport({ envelope: sealed.envelope, ciphertext: flipped.toString("base64"), sha256: sealed.sha256, privateKey }));
  assert.equal(error.code, "damaged");
  assert.match(error.message, /SHA-256/);
});

test("a tampered bundle fails the authenticated decryption: no partial report", async () => {
  const privateKey = await unlockPrivateKey(browserKey, PASSPHRASE);
  const flipped = Buffer.from(sealed.ciphertext, "base64");
  flipped[flipped.length - 1] ^= 1;
  const truncated = Buffer.from(sealed.ciphertext, "base64").subarray(0, 20);
  const badTag = Buffer.from(sealed.envelope.tag, "base64");
  badTag[0] ^= 1;
  const cases = [
    ["flipped byte", { envelope: sealed.envelope, ciphertext: flipped.toString("base64") }],
    ["truncated", { envelope: sealed.envelope, ciphertext: truncated.toString("base64") }],
    ["tampered tag", { envelope: { ...sealed.envelope, tag: badTag.toString("base64") }, ciphertext: sealed.ciphertext }],
    ["wrong plaintext hash", { envelope: { ...sealed.envelope, plaintextSha256: "0".repeat(64) }, ciphertext: sealed.ciphertext }],
  ];
  for (const [name, input] of cases) {
    const error = await refusal(openSealedReport({ ...input, privateKey }));
    assert.ok(error instanceof ReportCryptoError, name);
    assert.equal(error.code, "integrity", name);
    assert.ok(error.message.length > 20, `${name}: a readable message, not an empty browser error`);
  }
});

test("a report sealed to another key says so", async () => {
  const other = await mirror.createReportKey("somebody else entirely 2026");
  const forOther = await mirror.sealForKey({ keyId: "rk_other", publicKeySpki: other.publicKeySpki, plaintext: REPORT });
  const privateKey = await unlockPrivateKey(browserKey, PASSPHRASE);
  const error = await refusal(openSealedReport({ envelope: forOther.envelope, ciphertext: forOther.ciphertext, privateKey }));
  assert.equal(error.code, "wrong-key");
  assert.match(error.message, /different report key/);
});

test("malformed fields are a readable refusal, not a browser exception", async () => {
  const privateKey = await unlockPrivateKey(browserKey, PASSPHRASE);
  const urlSafe = Buffer.from(sealed.envelope.wrappedKey, "base64").toString("base64url");
  for (const envelope of [{ ...sealed.envelope, wrappedKey: `${urlSafe}-_` }, { ...sealed.envelope, iv: "***" }, { iv: "x" }, null]) {
    const error = await refusal(openSealedReport({ envelope, ciphertext: sealed.ciphertext, privateKey }));
    assert.ok(error instanceof ReportCryptoError);
    assert.ok(["malformed", "wrong-key"].includes(error.code), error.code);
    assert.ok(error.message.length > 20);
  }
  const broken = await refusal(unlockPrivateKey({ ...browserKey, encryptedPrivateKey: "not json" }, PASSPHRASE));
  assert.equal(broken.code, "malformed");
});

// ---------------------------------------------------------------- recovery kit

test("a recovery kit holds the locked key and no passphrase, and opens a report without the server", async () => {
  const kit = buildRecoveryKit({ ...browserKey, keyId: "rk_unit", createdAt: "2026-12-02T10:00:00.000Z" });
  const file = JSON.stringify(kit, null, 2);
  assert.equal(kit.format, "hackmywebsite-ai-report-key");
  assert.equal(kit.keyId, "rk_unit");
  assert.equal(kit.kdf.iterations, 600_000);
  assert.ok(!file.includes(PASSPHRASE), "the passphrase is not in the kit");
  assert.match(kit.warning, /does not contain your passphrase/);

  const fromFile = parseRecoveryKit(file);
  assert.equal(fromFile.keyId, "rk_unit");
  const privateKey = await unlockPrivateKey(fromFile, PASSPHRASE);
  assert.equal((await openSealedReport({ envelope: sealed.envelope, ciphertext: sealed.ciphertext, sha256: sealed.sha256, privateKey })).text, REPORT);
  assert.equal(await passphraseOpensKey(fromFile, "a wrong passphrase"), false);
});

test("the kit the test mirror builds is the same file", () => {
  const kit = buildRecoveryKit({ ...browserKey, keyId: "rk_unit", createdAt: "2026-12-02T10:00:00.000Z" });
  const mirrored = mirror.recoveryKitFor({ ...browserKey, keyId: "rk_unit", createdAt: "2026-12-02T10:00:00.000Z" });
  assert.deepEqual(mirrored, kit);
  assert.deepEqual(mirror.keyFromRecoveryKit(mirrored).encryptedPrivateKey, parseRecoveryKit(JSON.stringify(kit)).encryptedPrivateKey);
});

test("a file that is not a recovery kit is refused with a clear message", () => {
  const kit = buildRecoveryKit({ ...browserKey, keyId: "rk_unit" });
  const cases = [
    "",
    "not json",
    "[]",
    "{}",
    JSON.stringify({ ...kit, format: "something-else" }),
    JSON.stringify({ ...kit, keyId: "" }),
    JSON.stringify({ ...kit, encryptedPrivateKey: { iv: "x" } }),
    JSON.stringify({ ...kit, kdf: { ...kit.kdf, name: "scrypt" } }),
    JSON.stringify({ ...kit, kdf: { ...kit.kdf, iterations: 10_000_000_000 } }),
    "x".repeat(200_000),
  ];
  for (const text of cases) {
    assert.throws(() => parseRecoveryKit(text), (error) => error instanceof ReportCryptoError && error.code === "bad-kit" && /recovery kit/.test(error.message), text.slice(0, 40));
  }
  assert.throws(() => parseRecoveryKit(JSON.stringify({ ...kit, version: 2 })), /newer format/);
});

// ------------------------------------------------------------- passphrase rules

test("the passphrase check refuses what is obviously weak and says why", () => {
  const refused = [
    ["too short", /at least 12 characters/],
    ["aaaaaaaaaaaaaaaa", /repetitive/],
    ["abcabcabcabcabc", /repetitive|pattern/],
    ["hunter2hunter2hunter2", /pattern/],
    ["password12345", /easy to guess/],
    ["Password2026!!", /easy to guess/],
    ["hackmywebsite2026", /easy to guess/],
    ["123456789012345", /easy to guess|sequence/],
    ["abcdefghijklmnop", /sequence/],
    ["twelve chars", /more characters|another word/],
  ];
  for (const [passphrase, reason] of refused) {
    const strength = passphraseStrength(passphrase);
    assert.equal(strength.ok, false, passphrase);
    assert.equal(strength.level, 0);
    assert.match(strength.hint, reason, `${passphrase}: ${strength.hint}`);
  }
  assert.equal(passphraseStrength("too short").hint, "Use at least 12 characters. A longer phrase is better.");
});

test("the passphrase check accepts a real phrase, whatever words it contains", () => {
  for (const passphrase of [
    "correct horse battery staple",
    "journey passphrase 3f2b8c1e-5d6a-4b7c-8d9e-0f1a2b3c4d5e",
    "my password is four unrelated words",
    "Tr0ub4dor&3 plus a second thought",
    "kT9#mQ2$vL7!xB4@",
  ]) {
    const strength = passphraseStrength(passphrase);
    assert.equal(strength.ok, true, `${passphrase}: ${strength.hint}`);
    assert.ok(strength.level >= 1);
  }
});

// ------------------------------------------------------------ hostile markup

test("the content policy is the first thing in a report that is shown or printed", () => {
  const hostile = "<!DOCTYPE html>\n<html><head><script>alert(1)</script><meta http-equiv=\"Content-Security-Policy\" content=\"default-src *\"></head><body>x</body></html>";
  const hardened = hardenReportHtml(hostile);
  assert.ok(hardened.startsWith(`<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${REPORT_CSP}">`));
  assert.ok(hardened.indexOf(REPORT_CSP) < hardened.indexOf("<script>"), "our policy comes before any markup of the report");
  assert.ok(hardened.endsWith("<body>x</body></html>"), "the report itself is unchanged after the guard");

  const noDoctype = hardenReportHtml("<script>alert(1)</script><p>x</p>");
  assert.ok(noDoctype.startsWith(`<!doctype html><meta http-equiv="Content-Security-Policy" content="${REPORT_CSP}">`));
  const commentFirst = hardenReportHtml("<!-- hi --><!doctype html><p>x</p>");
  assert.ok(commentFirst.startsWith("<!doctype html><meta http-equiv=\"Content-Security-Policy\""));
});

test("on the still page a link to a section of the report points at the frame itself", () => {
  // No script runs there to keep such a link inside the report. "#plan" would start from the address of the portal
  // page, and the frame would try to load the portal.
  const report = [
    '<!doctype html><html><body>',
    '<nav><a href="#plan">Plan</a><a class="x" data-href="#no" href=\'#top\'>Top</a><A\n  HREF = "#Bevindingen" title="t">B</A><a href=#kort>K</a></nav>',
    '<svg><use href="#i-check"/></svg><a href="https://example.com/#plan">out</a><a href="page.html#plan">other</a><abbr href="#no">x</abbr>',
    '<h2 id="plan">Plan</h2><p>Zie href="#plan" in de tekst.</p>',
    "</body></html>",
  ].join("");
  const shown = stillReportHtml(report);
  assert.ok(shown.startsWith(`<!doctype html><meta http-equiv="Content-Security-Policy" content="${REPORT_CSP}">`), "behind the same guard");
  for (const link of ['<a href="about:srcdoc#plan">Plan</a>', `<a class="x" data-href="#no" href='about:srcdoc#top'>Top</a>`, '<A\n  HREF = "about:srcdoc#Bevindingen" title="t">B</A>', "<a href=about:srcdoc#kort>K</a>"]) {
    assert.ok(shown.includes(link), link);
  }
  // nothing else changes: icons, links that leave the report, other elements, plain text
  for (const kept of ['<use href="#i-check"/>', '<a href="https://example.com/#plan">out</a>', '<a href="page.html#plan">other</a>', '<abbr href="#no">x</abbr>', '<p>Zie href="#plan" in de tekst.</p>', '<h2 id="plan">Plan</h2>']) {
    assert.ok(shown.includes(kept), kept);
  }
  assert.equal(shown.split("about:srcdoc#").length - 1, 4);
  assert.equal(stillReportHtml(shown).split("about:srcdoc#").length - 1, 4, "a link that already points at the frame is left alone");
  // a report shaped to make the search slow costs no more time than its length
  for (const slow of ["<a href ".repeat(400_000), `${"<a href ".repeat(400_000)}>`, `${"<a x".repeat(200_000)}>${"<a href=\"#p\">".repeat(50_000)}`]) {
    const started = performance.now();
    const out = stillReportHtml(`<!doctype html>${slow}`);
    assert.ok(performance.now() - started < 3_000, `searched ${slow.length} characters in ${Math.round(performance.now() - started)} ms`);
    assert.equal(out.split("about:srcdoc#").length - 1, slow.split('href="#p"').length - 1);
  }
  // the live preview and the print copy keep the report's own links: a script of ours handles them, or nobody clicks
  assert.ok(hardenReportHtml(report).includes('<a href="#plan">Plan</a>'));
  assert.ok(!hardenReportHtml(report).includes("about:srcdoc"));
});

test("a report is shown light, also an older one that goes dark with the computer", () => {
  const report = '<html lang="nl"><head><style>@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {} }</style></head><body>x</body></html>';
  const hardened = hardenReportHtml(`<!doctype html>${report}`);
  // A second <html> tag gives its attributes to the first one: the page has both lang="nl" and data-theme="light".
  assert.ok(hardened.endsWith(`<html data-theme="light">${report}`));
});

test("the content policy allows the report's own scripts, inline styles and embedded images, and nothing else", () => {
  assert.match(REPORT_CSP, /default-src 'none'/);
  assert.match(REPORT_CSP, /form-action 'none'/);
  assert.match(REPORT_CSP, /base-uri 'none'/);
  assert.doesNotMatch(REPORT_CSP, /unsafe-eval|unsafe-hashes|strict-dynamic|'self'|https?:|\*|blob:/);
  assert.ok(!REPORT_CSP.includes('"'), "safe inside a double-quoted attribute");
  // Scripts: only these, each by the hash of its text. No inline script or handler of a scanned site matches one.
  const scripts = REPORT_CSP.split("; ").find((directive) => directive.startsWith("script-src "));
  assert.deepEqual(scripts.split(" ").slice(1), [...REPORT_SCRIPT_HASHES, FRAME_HELPER_HASH].map((hash) => `'${hash}'`));
  for (const hash of REPORT_SCRIPT_HASHES) assert.match(hash, /^sha256-[A-Za-z0-9+/]{43}=$/);
  assert.equal(new Set(REPORT_SCRIPT_HASHES).size, REPORT_SCRIPT_HASHES.length);
});

test("our own script in front of a report is the one the policy names, and only prints when the page asks", () => {
  assert.equal(FRAME_HELPER_HASH, `sha256-${createHash("sha256").update(FRAME_HELPER, "utf8").digest("base64")}`);
  assert.ok(FRAME_HELPER.includes("e.source===parent"), "a message from anywhere else is ignored");
  assert.ok(FRAME_HELPER.includes(`"${FRAME_PRINT_MESSAGE}"`));
  assert.doesNotMatch(FRAME_HELPER, /fetch|XMLHttpRequest|postMessage|location|cookie|storage|open\(/i);
  const hardened = hardenReportHtml("<!doctype html><html><head><script>x()</script></head><body>x</body></html>");
  assert.ok(hardened.startsWith(`<!doctype html><meta http-equiv="Content-Security-Policy" content="${REPORT_CSP}"><meta name="referrer" content="no-referrer"><script>${FRAME_HELPER}</script><html data-theme="light">`));
});

test("the preview frame runs scripts in an origin of its own, and may not open, submit or move anything", () => {
  const flags = REPORT_FRAME_SANDBOX.split(" ");
  assert.ok(flags.includes("allow-scripts"));
  assert.ok(!flags.includes("allow-same-origin"), "with both, a script could lift the sandbox off its own frame");
  for (const flag of ["allow-popups", "allow-top-navigation", "allow-top-navigation-by-user-activation", "allow-forms", "allow-downloads", "allow-popups-to-escape-sandbox"]) {
    assert.ok(!flags.includes(flag), flag);
  }
});
