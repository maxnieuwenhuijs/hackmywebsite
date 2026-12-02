"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/icon";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import {
  ReportCryptoError,
  hardenReportHtml,
  openSealedReport,
  parseRecoveryKit,
  unlockPrivateKey,
  type SealedEnvelope,
  type WrappedKey,
} from "@/app/delivery/_lib/report-crypto";

type UnlockResponse = {
  report: { host: string; createdAt: string };
  envelope: SealedEnvelope;
  ciphertext: string;
  sha256: string;
  bytes: number;
  keyId: string;
  delivery: { expiresAt: string; downloads: number; maxDownloads: number };
};

type Opened = {
  html: string;
  bytes: Uint8Array<ArrayBuffer>;
  filename: string;
  host: string;
  createdAt: string;
  expiresAt: string;
  downloads: number;
  maxDownloads: number;
  keyId: string;
  sha256: string;
  plaintextSha256: string;
};

function safeFilename(value: string | undefined) {
  const name = (value || "").replace(/[^A-Za-z0-9._ -]/g, "_").replace(/^\.+/, "").slice(0, 120);
  if (!name) return "hackmywebsite-report.html";
  return /\.html?$/i.test(name) ? name : `${name}.html`;
}

function readable(error: unknown) {
  if (error instanceof ReportCryptoError) return error.message;
  if (error instanceof TypeError) return "Could not reach the server. Check your connection and try again.";
  if (error instanceof Error && error.message) return error.message;
  return "The report could not be opened. Nothing was shown.";
}

export function DeliveryUnlock({
  token,
  host,
  keyId,
  viewer,
  ownerKey,
  keyRetired = false,
  devCode,
}: {
  token: string;
  host: string;
  /** The report key this bundle is sealed to. */
  keyId: string;
  viewer: "owner" | "other" | "anonymous";
  /** The passphrase-wrapped private key. Present only for the signed-in owner of the run. */
  ownerKey: WrappedKey | null;
  keyRetired?: boolean;
  devCode?: string | null;
}) {
  const [code, setCode] = useState(devCode || "");
  const [passphrase, setPassphrase] = useState("");
  const [kit, setKit] = useState<(WrappedKey & { keyId: string }) | null>(null);
  const [kitNote, setKitNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Opened | null>(null);
  // The answer to one correct code is kept here, so anything that goes wrong after it
  // (a typo, a wrong kit) can be retried without spending another unlock.
  const unlocked = useRef<{ code: string; data: UnlockResponse } | null>(null);

  async function loadKit(file: File | undefined) {
    setKit(null);
    setKitNote(null);
    setError(null);
    if (!file) return;
    try {
      const parsed = parseRecoveryKit(await file.text());
      if (parsed.keyId !== keyId) {
        setError(`This recovery kit is for key ${parsed.keyId}. This report is sealed to key ${keyId}. Load the kit of that key.`);
        return;
      }
      setKit(parsed);
      setKitNote(`Recovery kit for key ${parsed.keyId} loaded. It stays in this browser.`);
    } catch (err) {
      setError(readable(err));
    }
  }

  async function open() {
    setError(null);
    const typed = code.trim();
    if (!typed) {
      setError("Enter the 48-hour delivery code.");
      return;
    }
    const wrapped = ownerKey ?? kit;
    if (!wrapped) {
      setError("Load your recovery kit file first, or sign in as the account owner. Your code has not been used.");
      return;
    }
    if (!passphrase) {
      setError("Enter your report passphrase.");
      return;
    }
    setBusy(true);
    try {
      // 1. The passphrase is tried on the key here, before anything is asked of the
      //    server. A typo costs nothing: the code is not sent until the key opens.
      const privateKey = await unlockPrivateKey(wrapped, passphrase);

      // 2. One exchange of the code for the ciphertext.
      let data = unlocked.current?.code === typed ? unlocked.current.data : null;
      if (!data) {
        const response = await fetch(`/api/delivery/${encodeURIComponent(token)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: typed }),
        });
        const answer = (await response.json().catch(() => ({}))) as Partial<UnlockResponse> & { error?: string };
        if (!response.ok) throw new Error(answer.error || "Could not open this delivery link.");
        data = answer as UnlockResponse;
        unlocked.current = { code: typed, data };
      }

      // 3. Decrypt in this browser. Nothing is shown unless every check passes.
      const opened = await openSealedReport({ envelope: data.envelope, ciphertext: data.ciphertext, sha256: data.sha256, privateKey });
      setResult({
        html: opened.text,
        bytes: opened.bytes,
        filename: safeFilename(data.envelope.filename),
        host: data.report.host,
        createdAt: data.report.createdAt,
        expiresAt: data.delivery.expiresAt,
        downloads: data.delivery.downloads,
        maxDownloads: data.delivery.maxDownloads,
        keyId: data.keyId,
        sha256: data.sha256,
        plaintextSha256: opened.plaintextSha256,
      });
      setPassphrase("");
    } catch (err) {
      // A wrong passphrase is found before the code is sent. Say so: people worry about their five uses.
      const untouched = err instanceof ReportCryptoError && err.code === "wrong-passphrase" && !unlocked.current;
      setError(untouched ? `${err.message} Your code was not used.` : readable(err));
    } finally {
      setBusy(false);
    }
  }

  function downloadBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  /** The report exactly as it was sealed: the bytes whose hash is shown above. */
  function download() {
    if (!result) return;
    downloadBlob(new Blob([result.bytes], { type: "text/html;charset=utf-8" }), result.filename);
  }

  async function downloadZip() {
    if (!result) return;
    const JSZip = (await import("jszip")).default;
    const zip = new JSZip();
    const base = result.filename.replace(/\.html?$/i, "") || "hackmywebsite-report";
    zip.file(`${base}.html`, result.bytes);
    zip.file(
      "manifest.json",
      JSON.stringify(
        {
          format: "hackmywebsite-sealed-report",
          version: 1,
          host: result.host,
          createdAt: result.createdAt,
          downloadedAt: new Date().toISOString(),
          reportKeyId: result.keyId,
          sealedBundleSha256: result.sha256,
          reportSha256: result.plaintextSha256,
          note: "Decrypted locally in the customer's browser. The portal stores the sealed bundle, not this file.",
        },
        null,
        2,
      ),
    );
    const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE" });
    downloadBlob(blob, `${base}.zip`);
  }

  /**
   * Print from a frame that cannot run scripts. The report is input from a scanned site:
   * it is never written into a window that shares this page's origin with scripts on.
   */
  function printPdf() {
    if (!result) return;
    setError(null);
    document.querySelectorAll("iframe[data-report-print]").forEach((old) => old.remove());
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-same-origin allow-modals");
    frame.setAttribute("data-report-print", "1");
    frame.setAttribute("title", "Print copy of the report");
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    frame.addEventListener("load", () => {
      try {
        frame.contentWindow?.focus();
        frame.contentWindow?.print();
      } catch {
        setError("This browser blocked printing from the page. Download the HTML and print that file.");
      }
    });
    frame.srcdoc = hardenReportHtml(result.html);
    document.body.appendChild(frame);
  }

  if (result) {
    return (
      <div>
        <div className="rounded-[2px] border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                Report decrypted for {result.host}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {result.downloads} of {result.maxDownloads} downloads used. Code expires {new Date(result.expiresAt).toLocaleString("en-GB")}.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={download} className={`${BTN_PRIMARY} px-3 py-2 text-sm`}>
                <Icon name="download" size={16} />
                HTML
              </button>
              <button type="button" onClick={() => void downloadZip()} className={`${BTN_SECONDARY} px-3 py-2 text-sm`}>
                <Icon name="folder_zip" size={16} />
                ZIP
              </button>
              <button type="button" onClick={printPdf} className={`${BTN_SECONDARY} px-3 py-2 text-sm`}>
                <Icon name="picture_as_pdf" size={16} />
                Print / PDF
              </button>
            </div>
          </div>
          <dl className="mt-4 grid gap-3 border-t border-slate-100 pt-4 text-xs sm:grid-cols-[auto_1fr] sm:gap-x-4">
            <dt className="font-semibold uppercase tracking-[0.06em] text-slate-500">Sealed bundle SHA-256</dt>
            <dd className="break-all font-mono text-[11px] text-slate-600" data-testid="bundle-sha256">{result.sha256}</dd>
            <dt className="font-semibold uppercase tracking-[0.06em] text-slate-500">Report key</dt>
            <dd className="font-mono text-[11px] text-slate-600">{result.keyId}</dd>
          </dl>
          <p className="mt-3 text-xs leading-5 text-slate-500">
            The sealed bundle matched this hash before it was opened. The preview below cannot run scripts or load anything
            from outside.
          </p>
          <p className="mt-2 text-xs leading-5 text-slate-500" data-testid="download-note">
            A downloaded HTML or ZIP file is no longer protected once it is on your device: it is not encrypted, and the
            safeguards of this preview do not apply to it.
          </p>
          {error ? <p role="alert" className="mt-3 rounded-[2px] border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">{error}</p> : null}
        </div>
        <iframe
          title={`Sealed report for ${result.host}`}
          sandbox=""
          srcDoc={hardenReportHtml(result.html)}
          className="mt-5 h-[70vh] w-full rounded-[2px] border border-slate-200 bg-white"
        />
      </div>
    );
  }

  return (
    <div className="rounded-[2px] border border-slate-200 bg-white p-6">
      {devCode ? (
        <p className="mb-5 rounded-[2px] border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] text-slate-600">
          Local delivery code: {devCode}
        </p>
      ) : null}
      <label className="block">
        <span className="text-xs font-medium text-slate-700">48-hour delivery code</span>
        <input
          value={code}
          onChange={(event) => setCode(event.target.value.toUpperCase())}
          placeholder="XXXX-XXXX-XXXX"
          autoComplete="one-time-code"
          spellCheck={false}
          className="mt-1.5 w-full rounded-[2px] border border-slate-300 px-3 py-2.5 font-mono text-sm uppercase tracking-[0.08em] outline-none focus:border-blue-700"
        />
      </label>

      {ownerKey ? (
        <p className="mt-4 flex items-start gap-2 text-xs leading-5 text-slate-500">
          <Icon name="key" size={15} className="mt-0.5 shrink-0 text-blue-700" />
          <span>
            You are signed in as the account owner, so this browser already has your locked report key
            {keyRetired ? ` (${keyId}, an earlier key: use the passphrase you had for it)` : ""}. It still needs your passphrase.
          </span>
        </p>
      ) : (
        <div className="mt-4">
          <label className="block">
            <span className="text-xs font-medium text-slate-700">Recovery kit file</span>
            <input
              type="file"
              accept="application/json,.json"
              onChange={(event) => void loadKit(event.target.files?.[0])}
              className="mt-1.5 block w-full rounded-[2px] border border-slate-300 px-3 py-2 text-sm text-slate-600 file:mr-3 file:rounded-[2px] file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-slate-700"
            />
          </label>
          <p className="mt-2 text-xs leading-5 text-slate-500">
            {kitNote ||
              `The file you saved when you created your report key (${keyId}). It is read in this browser and never uploaded.`}{" "}
            {viewer === "anonymous" ? (
              <>
                No kit at hand?{" "}
                <Link className="text-blue-700 hover:underline" href="/login">
                  Sign in as the account owner
                </Link>{" "}
                and open this link again.
              </>
            ) : viewer === "owner" ? (
              "Your account no longer holds the locked key for this report, so the kit is the only way to open it."
            ) : (
              "You are signed in to an account that does not own this report."
            )}
          </p>
        </div>
      )}

      <label className="mt-4 block">
        <span className="text-xs font-medium text-slate-700">Report passphrase</span>
        <input
          type="password"
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
          autoComplete="current-password"
          placeholder="Your report passphrase"
          className="mt-1.5 w-full rounded-[2px] border border-slate-300 px-3 py-2.5 text-sm outline-none focus:border-blue-700"
        />
      </label>
      {error ? <p role="alert" className="mt-4 rounded-[2px] border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">{error}</p> : null}
      <button
        type="button"
        onClick={() => void open()}
        disabled={busy}
        className={`${BTN_PRIMARY} mt-5 px-4 py-2.5 text-sm`}
      >
        <Icon name={busy ? "hourglass_top" : "lock_open"} size={17} />
        {busy ? "Decrypting..." : "Open sealed report"}
      </button>
      <p className="mt-4 text-xs leading-5 text-slate-500">
        Decryption happens in this browser. Your passphrase is never sent to the server. It is checked against your key
        first, so a typo does not use up the code.
      </p>
    </div>
  );
}
