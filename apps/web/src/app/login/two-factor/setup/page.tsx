import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Icon } from "@/components/icon";
import { QrCode } from "@/components/qr-code";
import { requireStaffSession } from "@/lib/authz";
import { challengePath, pendingSetup, shownRecoveryCodes, staffReturnPath } from "@/lib/staff-2fa";
import { TOTP_ISSUER, groupKey, otpauthUri } from "@/lib/staff-2fa-core";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { getT } from "@/i18n/server";
import { confirmSetupAction, finishSetupAction, startSetupAction } from "../actions";
import { CODE_INPUT, FIELD_LABEL, STEP_LABEL, StaffStepFrame, StepHelp, StepNotice } from "../frame";

// Setting up the second factor: a staff account without one is sent here before the console
// opens. It is turned on only after one valid code, and the recovery codes are shown once.
// A staff member who already has one cannot set up another here: only another admin resets it.

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("admin.twoFactor");
  return {
    title: t("setup.metaTitle"),
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}
export const dynamic = "force-dynamic";

const STEPS = ["one", "two", "three"] as const;

// Three ways to add the account, the most common first. The QR code and the setup link carry the
// same secret as the setup key on the page, and the code is drawn here, never by an outside service.
const SETUP_WAYS = [
  ["qr_code_scanner", "scan"],
  ["smartphone", "tap"],
  ["keyboard", "type"],
] as const;

export default async function SetupSecondFactorPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const params = await searchParams;
  const next = staffReturnPath(params.next);
  const staff = await requireStaffSession(next);
  const t = await getT("admin.twoFactor");

  if (staff.secondFactor !== "enroll") {
    // Just turned on in this browser: the recovery codes, this once.
    const codes = await shownRecoveryCodes(staff.userId);
    if (!codes) redirect(challengePath(next));
    const file = [t("saved.fileTitle", { email: staff.email, issuer: TOTP_ISSUER }), t("saved.fileText"), "", ...codes, ""].join("\n");
    return (
      <StaffStepFrame title={t("saved.title")} email={staff.email}>
        <div className="mt-3 space-y-1 text-sm leading-6 text-slate-600">
          <p className="flex items-start gap-2">
            <Icon name="check_circle" size={18} className="mt-0.5 shrink-0 text-emerald-600" />
            <span>{t("saved.on")}</span>
          </p>
          <p>{t("saved.text")}</p>
          <p>{t("saved.onlyNow")}</p>
        </div>
        <ol className="mt-5 grid grid-cols-2 gap-2">
          {codes.map((code) => (
            <li key={code} data-recovery-code className="rounded-[2px] border border-slate-200 bg-slate-50 px-3 py-2 text-center font-mono text-sm text-slate-900">
              {code}
            </li>
          ))}
        </ol>
        <a
          download="hackmywebsite-recovery-codes.txt"
          href={`data:text/plain;charset=utf-8,${encodeURIComponent(file)}`}
          className={`${BTN_SECONDARY} mt-4 w-full px-4 py-2.5 text-sm`}
        >
          {t("saved.download")}
        </a>
        <StepHelp icon="lock">{t("saved.keep")}</StepHelp>
        <form action={finishSetupAction} data-finish-setup className="mt-6">
          <input type="hidden" name="next" value={next} />
          <button type="submit" className={`${BTN_PRIMARY} w-full px-4 py-3 text-sm`}>
            {t("saved.done")}
          </button>
        </form>
      </StaffStepFrame>
    );
  }

  const pending = await pendingSetup(staff.userId, staff.signedInAt);
  if (!pending) {
    return (
      <StaffStepFrame title={t("setup.title")} email={staff.email}>
        {params.error === "expired" ? <StepNotice tone="wait">{t("setup.expired")}</StepNotice> : null}
        <p className="mt-3 text-sm leading-6 text-slate-600">{t("setup.intro")}</p>
        {/* The one action of this step first, what follows after it. */}
        <form action={startSetupAction} data-start-setup className="mt-5">
          <input type="hidden" name="next" value={next} />
          <button type="submit" className={`${BTN_PRIMARY} w-full px-4 py-3 text-sm`}>
            {t("setup.start")}
          </button>
        </form>
        <ol className="mt-6 space-y-3 text-sm leading-6 text-slate-600">
          {STEPS.map((key, index) => (
            <li key={key} className="flex gap-3">
              <span className="mt-0.5 font-mono text-[11px] text-slate-400">{`0${index + 1}`}</span>
              <span>{t(`setup.steps.${key}`)}</span>
            </li>
          ))}
        </ol>
        <StepHelp icon="smartphone">{t("setup.anyApp")}</StepHelp>
      </StaffStepFrame>
    );
  }

  const refused = params.error === "wrong" ? t("setup.wrong") : params.error === "format" ? t("refusal.format") : null;
  const setupUri = otpauthUri(pending.secret, staff.email);
  return (
    <StaffStepFrame title={t("setup.title")} email={staff.email}>
      <p className={`mt-5 ${STEP_LABEL}`}>{t("setup.step", { n: "1" })}</p>
      <div className="mt-3 flex flex-col items-center gap-4 sm:flex-row">
        <div data-setup-qr className="shrink-0 rounded-[2px] border border-slate-200 bg-white p-1">
          <QrCode text={setupUri} label={t("setup.qrLabel")} className="block h-48 w-48" />
        </div>
        <ul className="grid gap-2.5 text-sm leading-5 text-slate-600">
          {SETUP_WAYS.map(([icon, key]) => (
            <li key={icon} className="flex items-start gap-2">
              <Icon name={icon} size={18} className="shrink-0 text-blue-700" />
              <span>{t(`setup.ways.${key}`)}</span>
            </li>
          ))}
        </ul>
      </div>
      <a data-setup-link href={setupUri} className={`${BTN_SECONDARY} mt-4 w-full px-4 py-2.5 text-sm`}>
        <Icon name="open_in_new" size={16} />
        {t("setup.openApp")}
      </a>
      <p className={`mt-4 ${FIELD_LABEL}`}>{t("setup.key")}</p>
      <p data-setup-key className="mt-1 break-all rounded-[2px] border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm tracking-[0.08em] text-slate-900">
        {groupKey(pending.secret)}
      </p>
      <StepHelp icon="schedule">{t("setup.account", { issuer: TOTP_ISSUER, email: staff.email })}</StepHelp>

      <p className={`mt-6 ${STEP_LABEL}`}>{t("setup.step", { n: "2" })}</p>
      <p className="mt-2 text-sm leading-6 text-slate-600">{t("intro.totp")}</p>
      {refused ? <StepNotice>{refused}</StepNotice> : null}
      <form action={confirmSetupAction} data-confirm-setup className="mt-4">
        <input type="hidden" name="next" value={next} />
        <label className={FIELD_LABEL} htmlFor="code">
          {t("codeLabel.totp")}
        </label>
        <input
          id="code"
          name="code"
          required
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]{6,7}"
          maxLength={7}
          placeholder="123456"
          className={CODE_INPUT}
        />
        <button type="submit" className={`${BTN_PRIMARY} mt-4 w-full px-4 py-3 text-sm`}>
          {t("setup.turnOn")}
        </button>
      </form>
      <StepHelp>{t("setup.nothingChanges")}</StepHelp>
      <StepHelp icon="timer">{t("setup.keyExpires")}</StepHelp>
    </StaffStepFrame>
  );
}
