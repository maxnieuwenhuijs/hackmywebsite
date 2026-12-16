"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icon";
import {
  CONTEXT_MAX_AGE_DAYS,
  extractReportDocument,
  isReportContextFresh,
  makeReportContext,
  reportContextMatchesHost,
  type ReportContext,
} from "@/lib/report-context";
import {
  ReportCryptoError,
  openSealedReport,
  parseRecoveryKit,
  unlockPrivateKey,
  type WrappedKey,
} from "@/app/delivery/_lib/report-crypto";

// The context block on the new-test form. The customer can add the context of their previous
// report to this test in two ways, both inside this browser:
//   1. open the sealed report in their account: report key + passphrase, then "get context from
//      report" — the report is fetched as ciphertext and decrypted here, never on the server;
//   2. upload the report file they downloaded — it is read here and never sent anywhere.
// From either one this browser takes the findings, the summary, the advice and what the report says
// was not tested. Only that compact summary travels with the test (a hidden field); the passphrase,
// the report key and the report file itself stay in this browser. Without a report context the test
// starts without one. A report older than 90 days is not accepted.

export type ReportContextTarget = {
  domainId: string;
  /** The chosen domain's hostname, as verified in the account. */
  host: string;
  /** The newest sealed report of this domain within 90 days, if there is one. */
  report: { runId: string; host: string; finishedAt: string | null; dateLabel: string } | null;
};

export type ReportContextLabels = {
  title: string;
  note: string;
  limit: string;
  keyLabel: string;
  keyHelp: string;
  kitLabel: string;
  passphraseLabel: string;
  fetch: string;
  uploadLabel: string;
  noReport: string;
  added: string;
  include: string;
  remove: string;
  panelTitle: string;
  findingsTitle: string;
  noFindings: string;
  summaryTitle: string;
  adviceTitle: string;
  limitsTitle: string;
  disclaimer: string;
  view: string;
  hide: string;
  close: string;
  notOpened: string;
  enterPassphrase: string;
  unreachable: string;
  errors: { notReport: string; wrongHost: string; tooOld: string };
  crypto: {
    unsupported: string;
    malformedData: string;
    malformedKey: string;
    wrongPassphrase: string;
    damaged: string;
    wrongKey: string;
    integrity: string;
    badKit: string;
    newerKit: string;
  };
  severity: Record<string, string>;
  status: Record<string, string>;
};

const SEVERITY_DOT: Record<string, string> = {
  critical: "bg-red-600",
  high: "bg-orange-500",
  medium: "bg-amber-400",
  low: "bg-sky-500",
  info: "bg-slate-400",
};

type KeyMaterial = {
  keyId?: string | null;
  publicKeySpki?: string | null;
  encryptedPrivateKey: string;
  kdfSalt: string;
  kdfIters: number;
};

/** Fill the placeholders of a translated template ("{count}") with values. */
function fill(template: string, values: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? String(values[key]) : match));
}

export function ReportContextPanel({
  targets,
  labels,
  initialDomainId = "",
}: {
  targets: ReportContextTarget[];
  labels: ReportContextLabels;
  initialDomainId?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const selected = useRef(initialDomainId);
  const [domainId, setDomainId] = useState(initialDomainId);
  const [keyInput, setKeyInput] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [kit, setKit] = useState<(WrappedKey & { keyId: string }) | null>(null);
  const [kitName, setKitName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [context, setContext] = useState<ReportContext | null>(null);
  const [include, setInclude] = useState(true);
  const [previewOpen, setPreviewOpen] = useState(false);
  const kitInput = useRef<HTMLInputElement>(null);
  const uploadInput = useRef<HTMLInputElement>(null);

  // The chosen domain lives in the form's radio group; follow it without controlling the form.
  useEffect(() => {
    const form = root.current?.closest("form");
    if (!form) return;
    const sync = () => {
      const checked = form.querySelector<HTMLInputElement>('input[name="domainId"]:checked');
      const next = checked?.value ?? "";
      if (next === selected.current) return;
      selected.current = next;
      setDomainId(next);
      // A context belongs to the domain it was taken for: a switch starts the block clean.
      setContext(null);
      setError(null);
      setKeyInput("");
      setPassphrase("");
      setKit(null);
      setKitName("");
      setInclude(true);
      setPreviewOpen(false);
      if (uploadInput.current) uploadInput.current.value = "";
    };
    sync();
    form.addEventListener("change", sync);
    return () => form.removeEventListener("change", sync);
  }, []);

  const target = targets.find((entry) => entry.domainId === domainId);
  if (!target) return null;
  // A stable alias: the handlers below and the JSX use this one, so it is always defined.
  const active: ReportContextTarget = target;

  const cryptoMessage = (err: unknown): string => {
    if (err instanceof ReportCryptoError) {
      switch (err.code) {
        case "unsupported": return labels.crypto.unsupported;
        case "wrong-passphrase": return labels.crypto.wrongPassphrase;
        case "wrong-key": return labels.crypto.wrongKey;
        case "damaged": return labels.crypto.damaged;
        case "integrity": return labels.crypto.integrity;
        case "bad-kit": return labels.crypto.badKit;
        default: return labels.crypto.malformedData;
      }
    }
    return labels.unreachable;
  };

  const reasonMessage = (reason: unknown): string => {
    switch (String(reason || "")) {
      case "expired": return labels.errors.tooOld;
      case "no_report": return labels.noReport;
      case "key_mismatch": return labels.crypto.wrongKey;
      case "damaged": return labels.crypto.damaged;
      case "invalid": return labels.keyHelp;
      default: return labels.notOpened;
    }
  };

  async function onKitFile(file: File | undefined) {
    setKit(null);
    setKitName("");
    setError(null);
    if (!file) return;
    try {
      const parsed = parseRecoveryKit(await file.text());
      setKit(parsed);
      setKitName(file.name);
    } catch (err) {
      setError(cryptoMessage(err));
    }
  }

  async function onReportFile(file: File | undefined) {
    setError(null);
    if (!file) return;
    setBusy(true);
    try {
      if (file.size > 8_000_000) {
        setError(labels.errors.notReport);
        return;
      }
      const report = extractReportDocument(await file.text());
      if (!report) {
        setError(labels.errors.notReport);
        return;
      }
      if (!reportContextMatchesHost({ host: report.host }, active.host)) {
        setError(fill(labels.errors.wrongHost, { host: report.host, domain: active.host }));
        return;
      }
      if (!report.reportDate || !isReportContextFresh({ reportDate: report.reportDate })) {
        setError(labels.errors.tooOld);
        return;
      }
      setContext(makeReportContext({ source: "upload", report, host: active.host, reportDate: report.reportDate }));
      setInclude(true);
      setPreviewOpen(true);
      setError(null);
      setPassphrase("");
    } catch {
      setError(labels.errors.notReport);
    } finally {
      setBusy(false);
      if (uploadInput.current) uploadInput.current.value = "";
    }
  }

  async function onFetchFromReport() {
    setError(null);
    if (!active.report) {
      setError(labels.noReport);
      return;
    }
    const keyId = kit ? kit.keyId : keyInput.trim().toLowerCase();
    if (!kit && !/^rk_[a-z0-9]{6,64}$/i.test(keyId)) {
      setError(labels.keyHelp);
      return;
    }
    if (!passphrase) {
      setError(labels.enterPassphrase);
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/assessments/report-context", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId: active.report.runId, keyId }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        envelope?: unknown;
        ciphertext?: string;
        sha256?: string;
        keyId?: string;
        key?: { keyId: string; publicKeySpki: string; encryptedPrivateKey: string; kdfSalt: string; kdfIters: number } | null;
        run?: { id: string; host: string; finishedAt: string | null };
        reason?: string;
      };
      if (!response.ok) {
        setError(reasonMessage(data.reason));
        return;
      }
      if (data.keyId !== keyId) {
        setError(labels.crypto.wrongKey);
        return;
      }
      const material = (kit ?? data.key) as KeyMaterial | null | undefined;
      if (!material?.encryptedPrivateKey || !material.kdfSalt || !material.kdfIters) {
        setError(labels.crypto.wrongKey);
        return;
      }
      const privateKey = await unlockPrivateKey(
        {
          keyId: material.keyId ?? keyId,
          publicKeySpki: material.publicKeySpki ?? null,
          encryptedPrivateKey: material.encryptedPrivateKey,
          kdfSalt: material.kdfSalt,
          kdfIters: material.kdfIters,
        },
        passphrase,
      );
      const opened = await openSealedReport({
        envelope: data.envelope as Parameters<typeof openSealedReport>[0]["envelope"],
        ciphertext: String(data.ciphertext ?? ""),
        sha256: data.sha256 ?? null,
        privateKey,
      });
      const report = extractReportDocument(opened.text);
      if (!report) {
        setError(labels.errors.notReport);
        return;
      }
      if (!reportContextMatchesHost({ host: report.host }, active.host)) {
        setError(fill(labels.errors.wrongHost, { host: report.host, domain: active.host }));
        return;
      }
      // The server only hands out a report of at most 90 days old; the run's end is its date.
      const reportDate = active.report.finishedAt || report.reportDate || "";
      if (!reportDate || !isReportContextFresh({ reportDate })) {
        setError(labels.errors.tooOld);
        return;
      }
      setContext(makeReportContext({ source: "sealed", runId: active.report.runId, report, host: active.host, reportDate }));
      setInclude(true);
      setPreviewOpen(true);
      setPassphrase("");
      setKeyInput("");
      setKit(null);
      setKitName("");
      if (kitInput.current) kitInput.current.value = "";
    } catch (err) {
      setError(cryptoMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const inputClass = "mt-1 w-full rounded-[2px] border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-blue-700";

  return (
    <div ref={root} data-report-context className="text-[13px] leading-6 text-slate-700">
      <p className="text-sm font-semibold text-slate-900">{labels.title}</p>
      <p className="mt-0.5 text-xs leading-5 text-slate-600">{labels.note}</p>
      <p className="mt-0.5 text-xs leading-5 text-slate-500">{labels.limit}</p>

      {context ? (
        <div className="mt-2 rounded-[2px] border border-slate-200 bg-white p-3">
          <p className="text-xs font-medium text-slate-800" data-report-context-added>
            {fill(labels.added, { count: context.findings.length })}
          </p>
          <label className="mt-1.5 flex cursor-pointer items-start gap-2 text-xs text-slate-700">
            <input type="checkbox" checked={include} onChange={(event) => setInclude(event.target.checked)} className="mt-1" data-report-context-include />
            <span>{labels.include}</span>
          </label>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1">
            <button type="button" aria-expanded={previewOpen} aria-controls="report-context-panel" onClick={() => setPreviewOpen((value) => !value)} className="inline-flex cursor-pointer items-center gap-1 rounded-[2px] text-xs font-medium text-blue-700 hover:underline">
              <Icon name={previewOpen ? "expand_less" : "visibility"} size={16} />
              {previewOpen ? labels.hide : labels.view}
            </button>
            <button type="button" onClick={() => { setContext(null); setInclude(true); setPreviewOpen(false); }} className="cursor-pointer text-xs font-medium text-slate-500 hover:text-slate-900 hover:underline">
              {labels.remove}
            </button>
          </div>
          {previewOpen ? (
            <div id="report-context-panel" role="region" aria-label={labels.panelTitle} className="mt-2 max-h-[24rem] overflow-y-auto rounded-[2px] border border-slate-200 bg-slate-50 px-3 py-2 text-[13px] leading-6" data-report-context-panel>
              <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900">{labels.panelTitle}</p>
                  <p className="text-[11px] leading-5 text-slate-500">{active.host}</p>
                </div>
                <button type="button" onClick={() => setPreviewOpen(false)} aria-label={labels.close} title={labels.close} className="shrink-0 cursor-pointer rounded-[2px] p-0.5 text-slate-400 hover:text-slate-700">
                  <Icon name="close" size={16} />
                </button>
              </div>
              <p className="mt-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">{fill(labels.findingsTitle, { count: context.findingsTotal })}</p>
              {context.findings.length ? (
                <ul className="mt-1.5 space-y-1.5">
                  {context.findings.map((finding, index) => (
                    <li key={`${index}-${finding.title}`} className="flex items-start gap-2">
                      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${SEVERITY_DOT[finding.severity] ?? SEVERITY_DOT.medium}`} title={labels.severity[finding.severity] ?? finding.severity} />
                      <span className="min-w-0">
                        <span className="text-slate-800">{finding.title}</span>
                        <span className="block text-[11px] leading-4 text-slate-500">
                          {finding.endpoint ? `${finding.endpoint} · ` : ""}
                          {labels.status[finding.status] ?? finding.status}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-[12px] text-slate-500">{labels.noFindings}</p>
              )}

              {context.story.title || context.story.lede ? (
                <>
                  <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">{labels.summaryTitle}</p>
                  {context.story.title ? <p className="mt-1 text-slate-800">{context.story.title}</p> : null}
                  {context.story.lede ? <p className="mt-0.5 text-[12px] text-slate-600">{context.story.lede}</p> : null}
                </>
              ) : null}

              {context.advice && (context.advice.headline || context.advice.items.length) ? (
                <>
                  <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">{labels.adviceTitle}</p>
                  {context.advice.headline ? <p className="mt-1 text-slate-800">{context.advice.headline}</p> : null}
                  {context.advice.summary ? <p className="mt-0.5 text-[12px] text-slate-600">{context.advice.summary}</p> : null}
                  <ul className="mt-1.5 space-y-1">
                    {context.advice.items.map((item, index) => (
                      <li key={`${index}-${item.title}`} className="text-[12px] text-slate-600">
                        <span className="font-medium text-slate-800">{item.title}</span>
                        {item.what ? ` — ${item.what}` : ""}
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}

              {context.limits.length ? (
                <>
                  <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">{labels.limitsTitle}</p>
                  <ul className="mt-1.5 space-y-1">
                    {context.limits.map((limit, index) => (
                      <li key={`${index}-${limit.title}`} className="text-[12px] text-slate-600">
                        {limit.title ? <span className="font-medium text-slate-800">{limit.title}: </span> : null}
                        {limit.text}
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}

              <p className="mt-3 border-t border-slate-200 pt-2 text-[11px] leading-5 text-slate-500">{labels.disclaimer}</p>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="mt-2 grid gap-2">
          {active.report ? (
            <div className="grid gap-1.5 rounded-[2px] border border-slate-200 bg-white p-3">
              <p className="text-xs text-slate-600">{fill(labels.panelTitle)} — {active.report.dateLabel}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="block text-[11px] font-medium text-slate-600">
                  {labels.keyLabel}
                  <input value={keyInput} onChange={(event) => setKeyInput(event.target.value)} placeholder="rk_…" autoComplete="off" spellCheck={false} className={inputClass} data-report-context-key />
                </label>
                <label className="block text-[11px] font-medium text-slate-600">
                  {labels.kitLabel}
                  <input ref={kitInput} type="file" accept=".json,application/json" onChange={(event) => onKitFile(event.target.files?.[0])} className="mt-1 block w-full cursor-pointer text-[11px] text-slate-600 file:mr-2 file:cursor-pointer file:rounded-[2px] file:border file:border-slate-300 file:bg-white file:px-2 file:py-1 file:text-[11px] file:text-slate-700" data-report-context-kit />
                </label>
              </div>
              {kitName ? <p className="text-[11px] text-emerald-700">{kitName}</p> : <p className="text-[11px] leading-4 text-slate-500">{labels.keyHelp}</p>}
              <div className="flex flex-wrap items-end gap-2">
                <label className="block min-w-44 flex-1 text-[11px] font-medium text-slate-600">
                  {labels.passphraseLabel}
                  <input type="password" value={passphrase} onChange={(event) => setPassphrase(event.target.value)} autoComplete="off" className={inputClass} data-report-context-passphrase />
                </label>
                <button type="button" onClick={onFetchFromReport} disabled={busy} className="inline-flex cursor-pointer items-center gap-1.5 rounded-[2px] bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:cursor-wait disabled:opacity-60" data-report-context-fetch>
                  <Icon name="lock_open" size={15} />
                  {labels.fetch}
                </button>
              </div>
            </div>
          ) : (
            <p className="rounded-[2px] border border-slate-200 bg-white p-3 text-xs leading-5 text-slate-600">{labels.noReport}</p>
          )}
          <label className="block text-[11px] font-medium text-slate-600">
            {labels.uploadLabel}
            <input ref={uploadInput} type="file" accept=".html,.htm,text/html" onChange={(event) => onReportFile(event.target.files?.[0])} className="mt-1 block w-full cursor-pointer text-[11px] text-slate-600 file:mr-2 file:cursor-pointer file:rounded-[2px] file:border file:border-slate-300 file:bg-white file:px-2 file:py-1 file:text-[11px] file:text-slate-700" data-report-context-upload />
          </label>
        </div>
      )}

      {error ? (
        <p className="mt-2 text-xs leading-5 text-red-600" role="alert" data-report-context-error>
          {error}
        </p>
      ) : null}

      {include && context ? <input type="hidden" name="reportContext" value={JSON.stringify(context)} /> : null}
    </div>
  );
}
