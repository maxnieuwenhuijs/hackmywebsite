"use client";

// The report key: the steps that make it, one screen each, and what there is to do with a key that exists.
//
// The passphrase is in the memory of this page and nowhere else. Its fields have no name, so no form can send
// them, and it is not put in the address, in the storage of the browser or in a request, also not to carry it
// from one step to the next. A reload halfway therefore starts again with an empty passphrase.

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Icon } from "@/components/icon";
import { IconLines } from "@/components/portal/more-info";
import { StepFlow, StepFooter, StepLink, StepScreen, StepSubmit, type FlowStep } from "@/components/portal/step-flow";
import { BTN_SECONDARY, CHOICE, CHOICE_INPUT, STEP_INPUT } from "@/lib/ui";
import { useLocale, useT } from "@/i18n/client";
import { intlLocale } from "@/i18n/config";
import { cryptoText } from "@/app/delivery/_lib/crypto-text";
import {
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

const INPUT = "mt-1.5 w-full rounded-[2px] border border-slate-300 px-3 py-2.5 text-sm outline-none focus:border-blue-700";

function day(value: string | null | undefined, intl = "en-GB") {
  if (!value) return "";
  return new Date(value).toLocaleDateString(intl, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

function kitName(keyId: string) {
  return `hackmywebsite-report-key-${keyId}.json`;
}

function downloadKit(key: WrappedKey & { keyId: string; publicKeySpki: string }) {
  const kit = buildRecoveryKit(key);
  const url = URL.createObjectURL(new Blob([JSON.stringify(kit, null, 2)], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = kitName(key.keyId);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/** Make a key in this browser and register it. The passphrase is not in what is sent. */
async function registerKey(passphrase: string, replace: boolean) {
  const material = await createReportKeyMaterial(passphrase);
  const response = await fetch("/api/report-key", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(replace ? { ...material, replace: true } : material),
  });
  const data = (await response.json().catch(() => ({}))) as { keyId?: string; error?: string };
  return { status: response.status, data };
}

const STRENGTH = ["bg-amber-400", "bg-slate-400", "bg-emerald-400", "bg-emerald-500"];

/** How strong the passphrase is: a line that fills up, and one word. `quiet` leaves the advice out. */
function Strength({ passphrase, quiet }: { passphrase: string; quiet: boolean }) {
  const t = useT("portal.reportKey.setup");
  const strength = passphrase ? passphraseStrength(passphrase) : null;
  return (
    <>
      <div aria-hidden="true" className="mt-3 flex gap-1.5">
        {STRENGTH.map((colour, index) => (
          <span key={colour} className={`h-1 flex-1 rounded-[2px] transition-colors ${strength && index <= strength.level ? STRENGTH[strength.level] : "bg-slate-200"}`} />
        ))}
      </div>
      <p className="mt-2 flex min-h-5 flex-wrap gap-x-2 text-xs leading-5 text-slate-500">
        {strength ? <span className="font-semibold text-slate-900">{t(`strength.label.${strength.level}`)}</span> : <span>{t("strengthEmpty")}</span>}
        {strength && !quiet ? <span>{t(`strength.hint.${strength.code}`)}</span> : null}
      </p>
    </>
  );
}

/** The one field of a step with a passphrase. It has no name on purpose: see the top of this file. */
function Passphrase({ label, value, onValue, error }: { label: string; value: string; onValue: (value: string) => void; error: string | null }) {
  return (
    <>
      <input
        type="password"
        autoComplete="new-password"
        aria-label={label}
        aria-invalid={error ? true : undefined}
        value={value}
        onChange={(event) => onValue(event.target.value)}
        className={`mt-6 ${STEP_INPUT}`}
      />
      {error ? (
        <div className="mt-3 flex items-start gap-2 text-sm leading-6 text-slate-900">
          <Icon name="error" size={18} className="mt-0.5 shrink-0 text-red-600" />
          <p role="alert">{error}</p>
        </div>
      ) : null}
    </>
  );
}

/**
 * The steps that make a key: the passphrase, the passphrase again and the recovery kit. A key that takes the
 * place of another one starts with what that means for the reports of the old key (D21).
 */
function KeySteps({
  account,
  current,
  replace,
  made,
  landing,
  activeRuns,
  info,
  kitInfo,
  onMade,
  onTaken,
  onKit,
}: {
  account: string;
  current: ReportKeyData | null;
  replace: boolean;
  /** The key is there: the last step is open. */
  made: boolean;
  /** The key is there, and the page with the last step is on its way. */
  landing: boolean;
  activeRuns: number;
  info: React.ReactNode;
  kitInfo: React.ReactNode;
  onMade: () => void;
  /** The account turned out to have a key already. */
  onTaken: (keyId: string) => void;
  /** The recovery kit was saved: the last step is done. */
  onKit: () => void;
}) {
  const t = useT("portal.reportKey.setup");
  const tUnlock = useT("delivery.unlock");
  const tooMany = useT("portal.run.notice")("cancelRate");
  const pathname = usePathname();
  const [passphrase, setPassphrase] = useState("");
  const [again, setAgain] = useState("");
  const [making, setMaking] = useState(false);
  const [error, setError] = useState<{ step: string; text: string } | null>(null);
  const busy = making || landing;
  const errorIn = (step: string) => (error?.step === step ? error.text : null);
  const strength = passphraseStrength(passphrase);

  function refuse(step: string, text: string) {
    setError({ step, text });
    return false;
  }

  /** Makes the key. The page with the next step comes from the server, with the key as the server holds it. */
  async function make() {
    setMaking(true);
    try {
      const saved = await registerKey(passphrase, replace);
      const taken = !replace && saved.data.error === "already_configured";
      if (!saved.data.keyId || !(saved.status === 200 || taken)) return refuse("repeat", saved.status === 429 ? tooMany : t(replace ? "couldNotReplace" : "couldNotSave"));
      setPassphrase("");
      setAgain("");
      if (taken) onTaken(saved.data.keyId);
      else onMade();
    } catch (err) {
      refuse("repeat", cryptoText(err, tUnlock) ?? t(replace ? "couldNotReplace" : "couldNotCreate"));
    } finally {
      setMaking(false);
    }
    return false;
  }

  function next(step: string): boolean | Promise<boolean> {
    setError(null);
    if (step === "passphrase") {
      if (!strength.ok) return refuse(step, t(`strength.hint.${strength.code}`));
      if (!globalThis.crypto?.subtle) return refuse(step, t("noWebCrypto"));
    }
    if (step === "repeat") return passphrase === again ? make() : refuse(step, t("noMatch"));
    if (step === "kit" && current) {
      downloadKit(current);
      onKit();
      return false;
    }
    return true;
  }

  const first = replace ? t("newPassphrase") : t("passphrase");
  const second = replace ? t("repeatNewPassphrase") : t("repeatPassphrase");
  const steps: FlowStep[] = [
    {
      id: "passphrase",
      title: replace ? first : t("createTitle"),
      lead: t("onlyYou"),
      body: (
        <>
          <Passphrase
            label={first}
            value={passphrase}
            onValue={(value) => {
              setPassphrase(value);
              setError(null);
            }}
            error={errorIn("passphrase")}
          />
          <Strength passphrase={passphrase} quiet={Boolean(errorIn("passphrase"))} />
          {replace ? null : info}
        </>
      ),
    },
    {
      id: "repeat",
      title: second,
      body: (
        <Passphrase
          label={second}
          value={again}
          onValue={(value) => {
            setAgain(value);
            setError(null);
          }}
          error={errorIn("repeat")}
        />
      ),
      end: (
        <StepSubmit formNoValidate busy={busy} icon="key" data-step-next>
          {busy ? t("generating") : replace ? t("replaceButton") : t("create")}
        </StepSubmit>
      ),
    },
    {
      id: "kit",
      title: t("saveKit"),
      lead: t("saveKitLead"),
      final: true,
      body: (
        <>
          <p className="mt-6 flex items-center gap-3 rounded-[2px] border border-slate-200 bg-white p-4 font-mono text-xs leading-5 break-all text-slate-700">
            <Icon name="key" size={24} className="shrink-0 text-blue-700" />
            {current ? kitName(current.keyId) : null}
          </p>
          {kitInfo}
        </>
      ),
      end: <StepSubmit icon="download">{t("downloadKit")}</StepSubmit>,
    },
  ];
  if (replace && current) {
    steps.unshift({
      id: "replace",
      title: t("replaceButton"),
      body: (
        <>
          <IconLines
            className="mt-6"
            lines={[
              ["autorenew", t("replaceText1", { keyId: current.keyId })],
              ["lock", t("replaceText2", { count: current.reports })],
              ...(activeRuns > 0 ? [["schedule", t("activeRuns", { count: activeRuns })] as [string, string]] : []),
            ]}
          />
          <label className={`mt-6 flex cursor-pointer items-start gap-4 p-4 text-sm leading-6 text-slate-700 ${CHOICE}`}>
            <input type="checkbox" required className={`mt-0.5 ${CHOICE_INPUT}`} />
            <span>{t("understand")}</span>
          </label>
        </>
      ),
    });
  }

  return (
    <StepFlow
      flow={replace ? "replace-key" : "report-key"}
      steps={steps}
      reach={made ? steps.length : 1}
      onNext={next}
      busy={busy}
      exit={replace ? pathname : undefined}
    >
      {/* For the password manager: whose passphrase it keeps. No name here either. */}
      <input type="text" autoComplete="username" value={account} readOnly hidden />
    </StepFlow>
  );
}

export function ReportKeySetup({
  account,
  activeKey: current,
  retiredKeys = [],
  activeRuns = 0,
  after,
  info,
  kitInfo,
}: {
  /** The address of the account. */
  account: string;
  activeKey: ReportKeyData | null;
  retiredKeys?: ReportKeyData[];
  /** Runs that are queued or in progress right now. */
  activeRuns?: number;
  /** What there is to do once the key is there. */
  after: { href: string; label: string };
  /** The explanations behind a toggle: of the passphrase, and of the recovery kit. */
  info: React.ReactNode;
  kitInfo: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const t = useT("portal.reportKey.setup");
  const intl = intlLocale(useLocale());
  const [notice, setNotice] = useState<string | null>(null);
  // A key was made here, and the page with the step after it is on its way.
  const [landing, setLanding] = useState(false);
  // A key was replaced here, so the steps before that are over.
  const [replaced, setReplaced] = useState(false);

  const replace = Boolean(current) && params.get("replace") === "1";
  const last = replace ? "4" : "3";
  const made = Boolean(current) && params.get("step") === last;
  if (landing && made) setLanding(false);

  if (!current || landing || made || (replace && !replaced)) {
    return (
      <KeySteps
        key={replace ? "replace" : "create"}
        account={account}
        current={current}
        replace={replace}
        made={made}
        landing={landing}
        activeRuns={activeRuns}
        info={info}
        kitInfo={kitInfo}
        onMade={() => {
          setLanding(true);
          if (replace) setReplaced(true);
          router.push(`${pathname}?${replace ? "replace=1&" : ""}step=${last}`);
        }}
        onTaken={(keyId) => {
          setNotice(t("alreadyConfigured", { keyId }));
          router.refresh();
        }}
        onKit={() => window.history.pushState(null, "", pathname)}
      />
    );
  }

  return (
    <StepScreen flow="report-key" id="ready" done title={t("readyTitle")} lead={t("readyLead")}>
      {notice ? (
        <p role="status" className="mt-6 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-700">
          <Icon name="info" size={18} className="mt-0.5 shrink-0 text-blue-700" />
          <span>{notice}</span>
        </p>
      ) : null}
      <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[2px] border border-slate-200 bg-white p-4">
        <Icon name="key" size={24} className="shrink-0 text-blue-700" />
        <div className="min-w-0 flex-1">
          <p className="font-mono text-xs break-all text-slate-900">{t("keyId", { keyId: current.keyId })}</p>
          <p className="mt-1 text-xs text-slate-500">{t("created", { date: day(current.createdAt, intl), count: current.reports })}</p>
        </div>
        <button type="button" onClick={() => downloadKit(current)} className={`${BTN_SECONDARY} w-full px-3 py-2.5 text-xs font-medium sm:w-auto sm:py-2`}>
          <Icon name="download" size={15} />
          {t("downloadKit")}
        </button>
      </div>
      <StepFooter>
        <StepLink href={after.href}>{after.label}</StepLink>
      </StepFooter>

      <div className="mt-8 space-y-3">
        <PassphraseCheck current={current} retiredKeys={retiredKeys} />
        <Link
          href={`${pathname}?replace=1`}
          onClick={() => setReplaced(false)}
          className="flex items-center gap-3 rounded-[2px] border border-slate-200 bg-white px-4 py-3.5 transition-colors hover:border-slate-400"
        >
          <Icon name="autorenew" size={18} className="text-slate-500" />
          <span className="flex-1 text-sm font-medium text-slate-900">{t("replaceTitle")}</span>
          <Icon name="arrow_forward" size={18} className="text-slate-400 rtl:rotate-180" />
        </Link>
      </div>

      {retiredKeys.length > 0 ? (
        <div className="mt-8">
          <h2 className="text-sm font-semibold text-slate-900">{t("earlierTitle")}</h2>
          <p className="mt-1 text-xs leading-5 text-slate-500">{t("earlierText")}</p>
          <ul className="mt-3 divide-y divide-slate-100 rounded-[2px] border border-slate-200 bg-white px-4">
            {retiredKeys.map((key) => (
              <li key={key.keyId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="font-mono text-xs break-all text-slate-600">{key.keyId}</p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {t("replaced", { date: day(key.retiredAt, intl), count: key.reports })}
                  </p>
                </div>
                <button type="button" onClick={() => downloadKit(key)} className={`${BTN_SECONDARY} w-full px-3 py-2.5 text-xs font-medium sm:w-auto sm:py-2`}>
                  <Icon name="download" size={15} />
                  {t("kitFor", { keyId: key.keyId })}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {info}
    </StepScreen>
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
  const tUnlock = useT("delivery.unlock");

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
      setOutcome({ ok: false, text: cryptoText(err, tUnlock) ?? t("fileUnreadable") });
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
      setOutcome({ ok: false, text: cryptoText(err, tUnlock) ?? t("checkFailed") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="group rounded-[2px] border border-slate-200 bg-white">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3.5 [&::-webkit-details-marker]:hidden">
        <Icon name="fact_check" size={18} className="text-slate-500" />
        <span className="flex-1 text-sm font-medium text-slate-900">{t("checkTitle")}</span>
        <Icon name="expand_more" size={20} className="text-slate-400 transition-transform duration-300 group-open:rotate-180" />
      </summary>
      <div className="border-t border-slate-100 px-4 pb-5 pt-4">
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
