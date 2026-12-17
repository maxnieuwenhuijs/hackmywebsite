"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/icon";
import { Logo } from "@/components/logo";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import type { UnlockRefusal } from "@/lib/report-bundle";
import { readmeWithoutPdf, zipPaths } from "@/lib/report-zip";
import { cryptoText } from "@/app/delivery/_lib/crypto-text";
import {
  FRAME_PRINT_MESSAGE,
  REPORT_FRAME_SANDBOX,
  REPORT_PDF_MESSAGE,
  ReportCryptoError,
  embeddedReportPdf,
  hardenReportHtml,
  stillReportHtml,
  openSealedReport,
  parseRecoveryKit,
  unlockPrivateKey,
  type SealedEnvelope,
  type WrappedKey,
} from "@/app/delivery/_lib/report-crypto";
import { useFormat, useT } from "@/i18n/client";
import type { Translate } from "@/i18n/translator";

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

/** The name of the PDF document of a report about this site (as report-kit/pdf.mjs names it). */
function pdfFilename(host: string) {
  const site = host.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 80);
  return `hackmywebsite-${site || "report"}.pdf`;
}

function readable(error: unknown, t: Translate) {
  if (error instanceof TypeError) return t("unreachable");
  return cryptoText(error, t) ?? t("notOpened");
}

export function DeliveryUnlock({
  token,
  host,
  keyId,
  maxDownloads,
  viewer,
  ownerKey,
  keyRetired = false,
  devCode,
  zipReadme,
}: {
  token: string;
  host: string;
  /** The report key this bundle is sealed to. */
  keyId: string;
  /** How often the code can be used. */
  maxDownloads: number;
  viewer: "owner" | "other" | "anonymous";
  /** The passphrase-wrapped private key. Present only for the signed-in owner of the run. */
  ownerKey: WrappedKey | null;
  keyRetired?: boolean;
  devCode?: string | null;
  /** The page that explains the folders of the ZIP, in every language (src/lib/report-zip-readme.ts). */
  zipReadme: string;
}) {
  const t = useT("delivery.unlock");
  const root = useT();
  const f = useFormat();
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
  // The opened report: the downloads and the facts about them sit behind one button.
  const [menu, setMenu] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  // The preview runs the report's own code, so its intro, its buttons and its risk map work as in the downloaded
  // file. A report that tries to leave its frame (a refresh, a link) is shown again as a still page, without any
  // script. A still report cannot help its own links, so they are written out to stay inside the report.
  const previewFrame = useRef<HTMLIFrameElement>(null);
  const loads = useRef(0);
  const [still, setStill] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  // The PDF document the report carries: the worker's typesetter put it inside the sealed file. The preview shows
  // the report without it. A report sealed before reports had a document has none, and prints instead.
  const pdf = useMemo(() => (result ? embeddedReportPdf(result.html) : null), [result]);
  const shown = useMemo(() => {
    if (!result) return "";
    const report = pdf?.html ?? result.html;
    return still ? stillReportHtml(report) : hardenReportHtml(report);
  }, [result, pdf, still]);

  // An opened report takes the whole window. The page under it does not scroll along and cannot be
  // reached with the keyboard, so the only things in reach are the bar and the report.
  useEffect(() => {
    const box = stage.current;
    if (!result || !box) return;
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";
    const hidden: Element[] = [];
    for (let node: Element = box; node.parentElement && node !== document.body; node = node.parentElement) {
      for (const other of Array.from(node.parentElement.children)) {
        if (other !== node && !other.hasAttribute("inert")) {
          other.setAttribute("inert", "");
          hidden.push(other);
        }
      }
    }
    box.focus();
    return () => {
      root.style.overflow = overflow;
      hidden.forEach((other) => other.removeAttribute("inert"));
    };
  }, [result]);

  useEffect(() => {
    if (!menu) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [menu]);

  async function loadKit(file: File | undefined) {
    setKit(null);
    setKitNote(null);
    setError(null);
    if (!file) return;
    try {
      const parsed = parseRecoveryKit(await file.text());
      if (parsed.keyId !== keyId) {
        setError(t("kitMismatch", { kitKey: parsed.keyId, keyId }));
        return;
      }
      setKit(parsed);
      setKitNote(t("kitLoaded", { kitKey: parsed.keyId }));
    } catch (err) {
      setError(readable(err, t));
    }
  }

  /** Why the server did not hand out the report, in the visitor's language. Its own words for it are English. */
  function refusal(status: number, reason?: UnlockRefusal): string {
    if (status === 429) return root("portal.run.notice.cancelRate");
    if (reason === "wrong") return root("portal.domains.errors.code-wrong");
    if (reason === "damaged") return `${t("codeNotUsed", { message: t("notOpened") })} ${t("contactSupport", { host })}`;
    if (reason && reason !== "empty") return root(`delivery.problem.${reason}`, { max: maxDownloads, stillStored: root("delivery.stillStored") });
    return status >= 500 ? t("codeNotUsed", { message: t("notOpened") }) : t("couldNotOpenLink");
  }

  async function open() {
    setError(null);
    const typed = code.trim();
    if (!typed) {
      setError(t("enterCode"));
      return;
    }
    const wrapped = ownerKey ?? kit;
    if (!wrapped) {
      setError(t("needKit"));
      return;
    }
    if (!passphrase) {
      setError(t("enterPassphrase"));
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
        const answer = (await response.json().catch(() => ({}))) as Partial<UnlockResponse> & { reason?: UnlockRefusal };
        if (!response.ok) {
          setError(refusal(response.status, answer.reason));
          return;
        }
        data = answer as UnlockResponse;
        unlocked.current = { code: typed, data };
      }

      // 3. Decrypt in this browser. Nothing is shown unless every check passes.
      const opened = await openSealedReport({ envelope: data.envelope, ciphertext: data.ciphertext, sha256: data.sha256, privateKey });
      loads.current = 0;
      setStill(false);
      setFrameKey((key) => key + 1);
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
      setError(untouched ? t("codeNotUsed", { message: readable(err, t) }) : readable(err, t));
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
    // Three folders and a page that explains them (src/lib/report-zip.ts): the report to open in a browser,
    // its PDF document when it carries one, and the facts about this download.
    const paths = zipPaths({ html: `${base}.html`, pdf: pdf ? pdfFilename(result.host) : null });
    zip.file(paths.readme, pdf ? zipReadme : readmeWithoutPdf(zipReadme));
    zip.file(paths.html, result.bytes);
    if (pdf && paths.pdf) zip.file(paths.pdf, pdf.bytes);
    zip.file(
      paths.manifest,
      JSON.stringify(
        {
          format: "hackmywebsite-sealed-report",
          version: 2,
          host: result.host,
          createdAt: result.createdAt,
          downloadedAt: new Date().toISOString(),
          reportKeyId: result.keyId,
          sealedBundleSha256: result.sha256,
          reportSha256: result.plaintextSha256,
          files: { explanation: paths.readme, report: paths.html, pdf: pdf ? paths.pdf : null },
          note: "Decrypted locally in the customer's browser. The portal stores the sealed bundle, not this file.",
        },
        null,
        2,
      ),
    );
    const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE" });
    downloadBlob(blob, `${base}.zip`);
  }

  /** The first load is the report. Another one means it left its own page: show it again, still. */
  function frameLoaded() {
    loads.current += 1;
    if (loads.current === 1) return;
    loads.current = 0;
    setStill(true);
    setFrameKey((key) => key + 1);
  }

  /** The report fills the screen, as it does on its own. Esc gives the page back. */
  function fullscreen() {
    void previewFrame.current?.requestFullscreen().catch(() => undefined);
  }

  /**
   * The preview prints itself, with its own scripts: every finding open and the risk map drawn. This page cannot
   * reach into that frame (it has an origin of its own), so it asks.
   *
   * A still report prints from a second frame that cannot run scripts. The report is input from a scanned site:
   * it is never written into a window that shares this page's origin with scripts on.
   */
  function printPdf() {
    if (!result) return;
    setError(null);
    const preview = previewFrame.current?.contentWindow;
    if (!still && preview) {
      preview.postMessage(FRAME_PRINT_MESSAGE, "*");
      return;
    }
    document.querySelectorAll("iframe[data-report-print]").forEach((old) => old.remove());
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-same-origin allow-modals");
    frame.setAttribute("data-report-print", "1");
    frame.setAttribute("title", t("printTitle"));
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    frame.addEventListener("load", () => {
      try {
        frame.contentWindow?.focus();
        frame.contentWindow?.print();
      } catch {
        setError(t("printBlocked"));
      }
    });
    frame.srcdoc = hardenReportHtml(pdf?.html ?? result.html);
    document.body.appendChild(frame);
  }

  /**
   * The report as a document: the PDF that travels inside it, set page by page by the worker's typesetter.
   * A report without one prints, as before.
   */
  function savePdf() {
    if (!result) return;
    if (!pdf) {
      printPdf();
      return;
    }
    setError(null);
    downloadBlob(new Blob([pdf.bytes], { type: "application/pdf" }), pdfFilename(result.host));
  }

  // The report's own "save as PDF" button sits inside the frame, which may not hand out a file. It asks here
  // (FRAME_HELPER), with one fixed word. Only the preview is listened to.
  useEffect(() => {
    if (!result) return;
    const asked = (event: MessageEvent) => {
      if (event.data === REPORT_PDF_MESSAGE && event.source === previewFrame.current?.contentWindow) savePdf();
    };
    window.addEventListener("message", asked);
    return () => window.removeEventListener("message", asked);
  });

  if (result) {
    const used = t("downloadsUsed", { downloads: result.downloads, max: result.maxDownloads, date: f.dateTime(result.expiresAt) });
    return (
      <div ref={stage} tabIndex={-1} data-report-viewer className="fixed inset-0 z-[60] flex h-dvh flex-col bg-white outline-none motion-safe:animate-swarm-in">
        <div className="relative z-20 flex shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-3 py-2 sm:gap-3 sm:px-5">
          {/* The way back to the portal: the page under the report cannot be reached while it is open. */}
          <Link href="/" aria-label="hackmywebsite.ai" className="flex shrink-0 rounded-[2px] p-1.5 hover:bg-slate-100">
            <Logo markOnly />
          </Link>
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
              {/* a phone has room for the name of the site, not for the whole sentence */}
              <span className="truncate sm:hidden">{result.host}</span>
              <span className="hidden truncate sm:inline">{t("decryptedFor", { host: result.host })}</span>
            </p>
            <p className="mt-0.5 hidden truncate ps-3.5 text-xs text-slate-500 sm:block">{used}</p>
          </div>
          <button type="button" onClick={savePdf} aria-label={pdf ? t("downloadPdf") : t("print")} className={`${BTN_SECONDARY} shrink-0 px-2.5 py-2 text-sm`}>
            <Icon name="picture_as_pdf" size={16} />
            <span className="hidden sm:inline">{pdf ? "PDF" : t("print")}</span>
          </button>
          {/* Without the bar and the browser around it. A phone has no room for the button, and little to win. */}
          {typeof document !== "undefined" && document.fullscreenEnabled ? (
            <button
              type="button"
              onClick={fullscreen}
              aria-label={t("fullscreen")}
              title={t("fullscreen")}
              className={`${BTN_SECONDARY} shrink-0 px-2.5 py-2 text-sm max-sm:hidden`}
            >
              <Icon name="fullscreen" size={16} />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setMenu((open) => !open)}
            aria-expanded={menu}
            aria-controls="report-downloads"
            className={`${BTN_PRIMARY} shrink-0 px-3 py-2 text-sm`}
          >
            <Icon name="download" size={16} />
            {t("download")}
            <Icon name={menu ? "expand_less" : "expand_more"} size={16} />
          </button>
        </div>
        {error ? (
          <p role="alert" className="shrink-0 border-b border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700 sm:px-5">
            {error}
          </p>
        ) : null}
        {menu ? (
          <div className="absolute inset-0 z-10" onClick={() => setMenu(false)}>
            <div
              id="report-downloads"
              onClick={(event) => event.stopPropagation()}
              className="absolute end-2 top-[3.75rem] w-[min(26rem,calc(100vw-1rem))] rounded-[2px] border border-slate-200 bg-white p-4 shadow-[0_24px_48px_-20px_rgba(15,23,42,0.35)] sm:end-5"
            >
              <div className="flex gap-2">
                <button type="button" onClick={download} className={`${BTN_PRIMARY} flex-1 px-3 py-2.5 text-sm`}>
                  <Icon name="download" size={16} />
                  HTML
                </button>
                {pdf ? (
                  <button type="button" onClick={savePdf} className={`${BTN_SECONDARY} flex-1 px-3 py-2.5 text-sm`}>
                    <Icon name="picture_as_pdf" size={16} />
                    PDF
                  </button>
                ) : null}
                <button type="button" onClick={() => void downloadZip()} className={`${BTN_SECONDARY} flex-1 px-3 py-2.5 text-sm`}>
                  <Icon name="folder_zip" size={16} />
                  ZIP
                </button>
              </div>
              <p className="mt-3 text-xs leading-5 text-slate-500" data-testid="download-note">
                {t("downloadNote")}
              </p>
              <p className="mt-3 border-t border-slate-100 pt-3 text-xs leading-5 text-slate-500 sm:hidden">{used}</p>
              <dl className="mt-3 grid gap-x-4 gap-y-1 border-t border-slate-100 pt-3 text-xs sm:grid-cols-[auto_1fr]">
                <dt className="font-semibold uppercase tracking-[0.06em] text-slate-500">{t("bundleSha")}</dt>
                <dd className="break-all font-mono text-[11px] text-slate-600" data-testid="bundle-sha256">{result.sha256}</dd>
                <dt className="font-semibold uppercase tracking-[0.06em] text-slate-500">{t("reportKey")}</dt>
                <dd className="font-mono text-[11px] text-slate-600">{result.keyId}</dd>
              </dl>
              <p className="mt-3 text-xs leading-5 text-slate-500">{t("matched")}</p>
            </div>
          </div>
        ) : null}
        {/* The rest of the window is the report: it scrolls there as it does on its own, intro and all. */}
        <iframe
          key={frameKey}
          ref={previewFrame}
          title={t("frameTitle", { host: result.host })}
          sandbox={still ? "" : REPORT_FRAME_SANDBOX}
          allow={still ? undefined : "clipboard-write"}
          srcDoc={shown}
          onLoad={frameLoaded}
          data-report-frame={still ? "still" : "live"}
          className="min-h-0 w-full flex-1 border-0 bg-white"
        />
      </div>
    );
  }

  return (
    <div className="rounded-[2px] border border-slate-200 bg-white p-6">
      {devCode ? (
        <p className="mb-5 rounded-[2px] border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] text-slate-600">
          {t("localCode", { code: devCode })}
        </p>
      ) : null}
      <label className="block">
        <span className="text-xs font-medium text-slate-700">{t("codeLabel")}</span>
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
            {t("ownerKey", { retired: keyRetired ? t("retired", { keyId }) : "" })}
          </span>
        </p>
      ) : (
        <div className="mt-4">
          <label className="block">
            <span className="text-xs font-medium text-slate-700">{t("kitLabel")}</span>
            <input
              type="file"
              accept="application/json,.json"
              onChange={(event) => void loadKit(event.target.files?.[0])}
              className="mt-1.5 block w-full rounded-[2px] border border-slate-300 px-3 py-2 text-sm text-slate-600 file:mr-3 file:rounded-[2px] file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-slate-700"
            />
          </label>
          <p className="mt-2 text-xs leading-5 text-slate-500">
            {kitNote ||
              t("kitHelp", { keyId })}{" "}
            {viewer === "anonymous" ? (
              <>
                {t("noKit")}{" "}
                <Link className="text-blue-700 hover:underline" href="/login">
                  {t("signInOwner")}
                </Link>{" "}
                {t("openAgain")}
              </>
            ) : viewer === "owner" ? (
              t("ownerNoKey")
            ) : (
              t("otherAccount")
            )}
          </p>
        </div>
      )}

      <label className="mt-4 block">
        <span className="text-xs font-medium text-slate-700">{t("passphraseLabel")}</span>
        <input
          type="password"
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
          autoComplete="current-password"
          placeholder={t("passphrasePlaceholder")}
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
        {busy ? t("decrypting") : t("open")}
      </button>
      <p className="mt-4 text-xs leading-5 text-slate-500">
        {t("footer")}
      </p>
    </div>
  );
}
