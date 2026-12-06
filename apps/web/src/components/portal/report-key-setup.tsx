"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/icon";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { useLocale, useT } from "@/i18n/client";
import { intlLocale } from "@/i18n/config";
import type { Translate } from "@/i18n/translator";
import {
  ReportCryptoError,
  buildRecoveryKit,
  createReportKeyMaterial,
  parseRecoveryKit,
  passphraseOpensKey,
  passphraseStrength,
  type WrappedKey,
} from "@/app/delivery/_lib/report-crypto";

export type ReportKeyData = {
  keyId: string;
  publicKeySpki: string;
  encryptedPrivateKey: string;
  kdfSalt: string;
  kdfIters: number;
  createdAt: string;
  /** Reports sealed to this key. */
  reports: number;
  /** Set for a key that was replaced. */
  retiredAt?: string | null;
};

const INPUT ="mt-1.5 w-full rounded-[2px] border border-slate-300 px-3 py-2.5 text-sm outline-none focus:border-blue-700";

function day(value: string | null | undefined, intl = "en-GB") {
  if (!value) return "";
  return new Date(value).toLocaleDateString(intl, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

function message(error: unknown, fallback: string) {
  if (error instanceof ReportCryptoError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function downloadKit(key: WrappedKey & { keyId: string; publicKeySpki: string }) {
  const kit = buildRecoveryKit(key);
  const url = URL.createObjectURL(new Blob([JSON.stringify(kit, null, 2)], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `hackmywebsite-report-key-${key.keyId}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/** Make a key in this browser and register it. Returns the key as the server now holds it. */
async function registerKey(passphrase: string, replace: boolean) {
  const material = await createReportKeyMaterial(passphrase);
  const response = await fetch("/api/report-key", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(replace ? { ...material, replace: true } : material),
  });
  const data = (await response.json().catch(() => ({}))) as { keyId?: string; error?: string };
  return { ok: response.ok, status: response.status, data, material };
}

function StrengthLine({ passphrase, hideHint }: { passphrase: string; hideHint: boolean }) {
  const t = useT("portal.reportKey.setup");
  if (!passphrase) {
    return <p className="mt-2 text-xs leading-5 text-slate-500">{t("strengthEmpty")}</p>;
  }
  const strength = passphraseStrength(passphrase);
  const dot = strength.level === 0 ? "bg-amber-400" : strength.level === 1 ? "bg-slate-400" : "bg-emerald-500";
  return (
    <p className="mt-2 flex flex-wrap items-center gap-2 text-xs leading-5 text-slate-500">
      <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2 py-0.5 font-medium text-slate-700">
        <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
        {t(`strength.label.${strength.level}`)}
      </span>
      {hideHint ? null : <span>{t(`strength.hint.${strength.code}`)}</span>}
    </p>
  );
}

function PassphraseFields({
  first,
  second,
  passphrase,
  confirmation,
  onPassphrase,
  onConfirmation,
  error,
}: {
  first: string;
  second: string;
  passphrase: string;
  confirmation: string;
  onPassphrase: (value: string) => void;
  onConfirmation: (value: string) => void;
  error: string | null;
}) {
  const t = useT("portal.reportKey.setup");
  return (
    <div>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="text-xs font-medium text-slate-700">{first}</span>
          <input
            type="password"
            autoComplete="new-password"
            value={passphrase}
            onChange={(event) => onPassphrase(event.target.value)}
            className={INPUT}
            placeholder={t("placeholderFirst")}
          />
        </label>
        <label className="block">
          <span className="text-xs font-medium text-slate-700">{second}</span>
          <input
            type="password"
            autoComplete="new-password"
            value={confirmation}
            onChange={(event) => onConfirmation(event.target.value)}
            className={INPUT}
            placeholder={t("placeholderSecond")}
          />
        </label>
      </div>
      <StrengthLine passphrase={passphrase} hideHint={Boolean(error) && error === t(`strength.hint.${passphraseStrength(passphrase).code}`)} />
    </div>
  );
}

/** Why a passphrase cannot be used, or null when it can. */
function refusal(passphrase: string, confirmation: string, t: Translate): string | null {
  const strength = passphraseStrength(passphrase);
  if (!strength.ok) return t(`strength.hint.${strength.code}`);
  if (passphrase !== confirmation) return t("noMatch");
  if (!globalThis.crypto?.subtle) return t("noWebCrypto");
  return null;
}

export function ReportKeySetup({
  activeKey,
  retiredKeys = [],
  activeRuns = 0,
}: {
  activeKey: ReportKeyData | null;
  retiredKeys?: ReportKeyData[];
  /** Runs that are queued or in progress right now. */
  activeRuns?: number;
}) {
  const router = useRouter();
  const t = useT("portal.reportKey.setup");
  const intl = intlLocale(useLocale());
  const [passphrase, setPassphrase] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The key this browser just made, shown at once while the page reloads its data.
  const [fresh, setFresh] = useState<ReportKeyData | null>(null);

  // Once the server shows the same key, its data (report count, dates) wins.
  const current = fresh && activeKey?.keyId !== fresh.keyId ? fresh : activeKey ?? fresh;

  async function createKey() {
    setError(null);
    const refused = refusal(passphrase, confirmation, t);
    if (refused) {
      setError(refused);
      return;
    }
    setBusy(true);
    try {
      const saved = await registerKey(passphrase, false);
      if (!saved.ok) {
        if (saved.data.error === "already_configured" && saved.data.keyId) {
          setNotice(
            t("alreadyConfigured", { keyId: saved.data.keyId }),
          );
          setPassphrase("");
          setConfirmation("");
          router.refresh();
          return;
        }
        throw new Error(saved.data.error || t("couldNotSave"));
      }
      setFresh({ keyId: saved.data.keyId || "", ...saved.material, createdAt: new Date().toISOString(), reports: 0 });
      setPassphrase("");
      setConfirmation("");
      router.refresh();
    } catch (err) {
      setError(message(err, t("couldNotCreate")));
    } finally {
      setBusy(false);
    }
  }

  if (!current) {
    return (
      <div className="rounded-[2px] border border-slate-200 bg-white p-6">
        <h2 className="text-sm font-semibold text-slate-900">{t("createTitle")}</h2>
        <p className="mt-2 max-w-xl text-sm leading-6 text-slate-500">
          {t("createIntro")}
        </p>
        {notice ? <p className="mt-4 rounded-[2px] border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">{notice}</p> : null}
        <div className="mt-5">
          <PassphraseFields
            first={t("passphrase")}
            second={t("repeatPassphrase")}
            passphrase={passphrase}
            confirmation={confirmation}
            onPassphrase={setPassphrase}
            onConfirmation={setConfirmation}
            error={error}
          />
        </div>
        <p className="mt-4 text-xs leading-5 text-slate-500">
          {t("noReset")}
        </p>
        {error ? <p role="alert" className="mt-4 rounded-[2px] border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">{error}</p> : null}
        <button type="button" onClick={() => void createKey()} disabled={busy} className={`${BTN_PRIMARY} mt-5 px-4 py-2.5 text-sm`}>
          <Icon name={busy ? "hourglass_top" : "lock"} size={17} />
          {busy ? t("generating") : t("create")}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {notice ? <p className="rounded-[2px] border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">{notice}</p> : null}
      <div className="rounded-[2px] border border-slate-200 bg-white p-6">
        <div className="flex items-start gap-3">
          <Icon name="key" size={22} className="mt-0.5 text-blue-700" />
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              {t("readyTitle")}
            </h2>
            <p className="mt-2 max-w-xl text-sm leading-6 text-slate-500">
              {t("readyText")}
            </p>
            <p className="mt-3 font-mono text-[11px] text-slate-600">{t("keyId", { keyId: current.keyId })}</p>
            <p className="mt-1 text-xs text-slate-500">
              {t("created", { date: day(current.createdAt, intl), count: current.reports })}
            </p>
            <button type="button" onClick={() => downloadKit(current)} className={`${BTN_SECONDARY} mt-4 px-3 py-2 text-xs font-medium`}>
              <Icon name="download" size={15} />
              {t("downloadKit")}
            </button>
            <p className="mt-3 max-w-lg text-xs leading-5 text-slate-500">
              {t("kitText")}
            </p>
          </div>
        </div>
      </div>

      <PassphraseCheck current={current} retiredKeys={retiredKeys} />

      {retiredKeys.length > 0 ? (
        <div className="rounded-[2px] border border-slate-200 bg-white p-6">
          <h2 className="text-sm font-semibold text-slate-900">{t("earlierTitle")}</h2>
          <p className="mt-2 max-w-xl text-xs leading-5 text-slate-500">
            {t("earlierText")}
          </p>
          <ul className="mt-4 divide-y divide-slate-100">
            {retiredKeys.map((key) => (
              <li key={key.keyId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="font-mono text-[11px] text-slate-600">{key.keyId}</p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {t("replaced", { date: day(key.retiredAt, intl), count: key.reports })}
                  </p>
                </div>
                <button type="button" onClick={() => downloadKit(key)} className={`${BTN_SECONDARY} px-3 py-2 text-xs font-medium`}>
                  <Icon name="download" size={15} />
                  {t("kitFor", { keyId: key.keyId })}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <ReplaceKey
        current={current}
        activeRuns={activeRuns}
        onReplaced={(key) => {
          setFresh(key);
          setNotice(
            t("wasReplaced", { newKeyId: key.keyId, oldKeyId: current.keyId }),
          );
          router.refresh();
        }}
      />
    </div>
  );
}

/** Try a passphrase on the stored key, or on a recovery kit file. Everything stays in the browser. */
function PassphraseCheck({ current, retiredKeys }: { current: ReportKeyData; retiredKeys: ReportKeyData[] }) {
  const [passphrase, setPassphrase] = useState("");
  const [kit, setKit] = useState<(WrappedKey & { keyId: string }) | null>(null);
  const [kitNote, setKitNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const t = useT("portal.reportKey.setup");

  async function loadKit(file: File | undefined) {
    setKit(null);
    setKitNote(null);
    setOutcome(null);
    if (!file) return;
    try {
      const parsed = parseRecoveryKit(await file.text());
      setKit(parsed);
      if (parsed.keyId === current.keyId) setKitNote(t("kitCurrent", { keyId: parsed.keyId }));
      else if (retiredKeys.some((key) => key.keyId === parsed.keyId)) setKitNote(t("kitEarlier", { keyId: parsed.keyId }));
      else setKitNote(t("kitOther", { keyId: parsed.keyId }));
    } catch (err) {
      setOutcome({ ok: false, text: message(err, t("fileUnreadable")) });
    }
  }

  async function check() {
    setOutcome(null);
    if (!passphrase) {
      setOutcome({ ok: false, text: t("typeToCheck") });
      return;
    }
    setBusy(true);
    try {
      const target = kit ?? current;
      const opens = await passphraseOpensKey(target, passphrase);
      setOutcome(
        opens
          ? { ok: true, text: t("checkOk", { keyId: target.keyId }) }
          : { ok: false, text: t("checkWrong", { keyId: target.keyId }) },
      );
      setPassphrase("");
    } catch (err) {
      setOutcome({ ok: false, text: message(err, t("checkFailed")) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="group rounded-[2px] border border-slate-200 bg-white">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-6 py-4 [&::-webkit-details-marker]:hidden">
        <Icon name="fact_check" size={18} className="text-slate-500" />
        <span className="flex-1 text-sm font-semibold text-slate-900">{t("checkTitle")}</span>
        <Icon name="expand_more" size={20} className="text-slate-400 transition-transform duration-300 group-open:rotate-180" />
      </summary>
      <div className="border-t border-slate-100 px-6 pb-6 pt-4">
        <p className="max-w-xl text-xs leading-5 text-slate-500">
          {t("checkIntro")}
        </p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs font-medium text-slate-700">{t("checkPassphrase")}</span>
            <input type="password" autoComplete="off" value={passphrase} onChange={(event) => setPassphrase(event.target.value)} className={INPUT} />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-700">{t("checkKit")}</span>
            <input
              type="file"
              accept="application/json,.json"
              onChange={(event) => void loadKit(event.target.files?.[0])}
              className="mt-1.5 block w-full rounded-[2px] border border-slate-300 px-3 py-2 text-sm text-slate-600 file:mr-3 file:rounded-[2px] file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-slate-700"
            />
          </label>
        </div>
        {kitNote ? <p className="mt-2 text-xs text-slate-500">{kitNote}</p> : null}
        {outcome ? (
          <p role="status" className="mt-4 flex items-center gap-2 rounded-[2px] border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${outcome.ok ? "bg-emerald-500" : "bg-amber-400"}`} />
            {outcome.text}
          </p>
        ) : null}
        <button type="button" onClick={() => void check()} disabled={busy} className={`${BTN_SECONDARY} mt-4 px-3 py-2 text-xs font-medium`}>
          <Icon name={busy ? "hourglass_top" : "fact_check"} size={15} />
          {busy ? t("checking") : t("checkButton")}
        </button>
      </div>
    </details>
  );
}

/** Lost passphrase: retire the current key and make a new one for future reports (D21). */
function ReplaceKey({
  current,
  activeRuns,
  onReplaced,
}: {
  current: ReportKeyData;
  activeRuns: number;
  onReplaced: (key: ReportKeyData) => void;
}) {
  const [passphrase, setPassphrase] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const t = useT("portal.reportKey.setup");

  async function replace() {
    setError(null);
    const refused = refusal(passphrase, confirmation, t);
    if (refused) {
      setError(refused);
      return;
    }
    if (!understood) {
      setError(t("tickBox"));
      return;
    }
    setBusy(true);
    try {
      const saved = await registerKey(passphrase, true);
      if (!saved.ok) throw new Error(saved.data.error || t("couldNotReplace"));
      setPassphrase("");
      setConfirmation("");
      setUnderstood(false);
      onReplaced({ keyId: saved.data.keyId || "", ...saved.material, createdAt: new Date().toISOString(), reports: 0 });
    } catch (err) {
      setError(message(err, t("couldNotReplace")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="group rounded-[2px] border border-slate-200 bg-white">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-6 py-4 [&::-webkit-details-marker]:hidden">
        <Icon name="autorenew" size={18} className="text-slate-500" />
        <span className="flex-1 text-sm font-semibold text-slate-900">{t("replaceTitle")}</span>
        <Icon name="expand_more" size={20} className="text-slate-400 transition-transform duration-300 group-open:rotate-180" />
      </summary>
      <div className="border-t border-slate-100 px-6 pb-6 pt-4">
        <div className="max-w-xl space-y-2 text-xs leading-5 text-slate-500">
          <p>
            {t("replaceText1", { keyId: current.keyId })}
          </p>
          <p>
            {t("replaceText2", { count: current.reports })}
          </p>
          {activeRuns > 0 ? (
            <p>
              {t("activeRuns", { count: activeRuns })}
            </p>
          ) : null}
        </div>
        <div className="mt-4">
          <PassphraseFields
            first={t("newPassphrase")}
            second={t("repeatNewPassphrase")}
            passphrase={passphrase}
            confirmation={confirmation}
            onPassphrase={setPassphrase}
            onConfirmation={setConfirmation}
            error={error}
          />
        </div>
        <label className="mt-4 flex items-start gap-3 text-xs leading-5 text-slate-600">
          <input type="checkbox" className="mt-0.5" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} />
          <span>{t("understand")}</span>
        </label>
        {error ? <p role="alert" className="mt-4 rounded-[2px] border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">{error}</p> : null}
        <button type="button" onClick={() => void replace()} disabled={busy} className={`${BTN_SECONDARY} mt-4 px-3 py-2 text-xs font-medium`}>
          <Icon name={busy ? "hourglass_top" : "autorenew"} size={15} />
          {busy ? t("generating") : t("replaceButton")}
        </button>
      </div>
    </details>
  );
}
