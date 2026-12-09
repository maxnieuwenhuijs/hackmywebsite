import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Icon } from "@/components/icon";
import { QrCode } from "@/components/qr-code";
import { requireStaffSession } from "@/lib/authz";
import { challengePath, pendingSetup, shownRecoveryCodes, staffReturnPath } from "@/lib/staff-2fa";
import { TOTP_ISSUER, groupKey, otpauthUri } from "@/lib/staff-2fa-core";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { confirmSetupAction, finishSetupAction, startSetupAction } from "../actions";
import { CODE_INPUT, FIELD_LABEL, STEP_LABEL, StaffStepFrame, StepNotice } from "../frame";

// Setting up the second factor: a staff account without one is sent here before the console
// opens. It is turned on only after one valid code, and the recovery codes are shown once.
// A staff member who already has one cannot set up another here: only another admin resets it.

export const metadata: Metadata = {
  title: "Set up your second factor | hackmywebsite.ai",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export const dynamic = "force-dynamic";

const TITLE = "Set up your second factor";

const STEPS = [
  "Scan a QR code with your authenticator app.",
  "Enter the code the app shows. Only then is the second factor on.",
  "Save ten recovery codes for the day you cannot use your phone.",
];

// Three ways to add the account, the most common first. The QR code and the setup link carry the
// same secret as the setup key on the page, and the code is drawn here, never by an outside service.
const SETUP_WAYS: [icon: string, text: string][] = [
  ["qr_code_scanner", "Scan the code with your authenticator app."],
  ["smartphone", "On your phone? Tap the button below."],
  ["keyboard", "No camera? Type the setup key."],
];

function setupRefusal(code: string | undefined): string | null {
  switch (code) {
    case "wrong":
      return "That code did not match. Check that the time on your phone is set automatically, and enter the newest code.";
    case "format":
      return "Enter the 6 digits from your authenticator app.";
    default:
      return null;
  }
}

export default async function SetupSecondFactorPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const params = await searchParams;
  const next = staffReturnPath(params.next);
  const staff = await requireStaffSession(next);

  if (staff.secondFactor !== "enroll") {
    // Just turned on in this browser: the recovery codes, this once.
    const codes = await shownRecoveryCodes(staff.userId);
    if (!codes) redirect(challengePath(next));
    const file = [
      `Recovery codes for ${staff.email} at ${TOTP_ISSUER}`,
      "Each code opens the staff console once.",
      "",
      ...codes,
      "",
    ].join("\n");
    return (
      <StaffStepFrame title="Save your recovery codes" email={staff.email}>
        <p className="mt-3 text-sm leading-6 text-slate-600">
          Your second factor is on. Each of these codes opens the console once, for the day you cannot use your phone. They are shown only now:
          we keep them in a form that nobody can read back, staff included.
        </p>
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
          Download as a text file
        </a>
        <p className="mt-4 text-xs leading-5 text-slate-500">Keep them somewhere safe and away from your phone, for example in a password manager.</p>
        <form action={finishSetupAction} data-finish-setup className="mt-6">
          <input type="hidden" name="next" value={next} />
          <button type="submit" className={`${BTN_PRIMARY} w-full px-4 py-3 text-sm`}>
            I have saved these codes
          </button>
        </form>
      </StaffStepFrame>
    );
  }

  const pending = await pendingSetup(staff.userId, staff.signedInAt);
  if (!pending) {
    return (
      <StaffStepFrame title={TITLE} email={staff.email}>
        <p className="mt-3 text-sm leading-6 text-slate-600">
          The staff console asks for a second step on top of the sign-in link: a 6-digit code from an authenticator app on your phone. Any app that
          supports time-based codes works.
        </p>
        {params.error === "expired" ? <StepNotice tone="wait">The setup key expired after 30 minutes. Start again.</StepNotice> : null}
        <ol className="mt-5 space-y-3 text-sm leading-6 text-slate-600">
          {STEPS.map((text, index) => (
            <li key={text} className="flex gap-3">
              <span className="mt-0.5 font-mono text-[11px] text-slate-400">{`0${index + 1}`}</span>
              <span>{text}</span>
            </li>
          ))}
        </ol>
        <form action={startSetupAction} data-start-setup className="mt-6">
          <input type="hidden" name="next" value={next} />
          <button type="submit" className={`${BTN_PRIMARY} w-full px-4 py-3 text-sm`}>
            Start setup
          </button>
        </form>
      </StaffStepFrame>
    );
  }

  const refused = setupRefusal(params.error);
  const setupUri = otpauthUri(pending.secret, staff.email);
  return (
    <StaffStepFrame title={TITLE} email={staff.email}>
      <p className={`mt-5 ${STEP_LABEL}`}>Step 1</p>
      <div className="mt-3 flex flex-col items-center gap-4 sm:flex-row">
        <div data-setup-qr className="shrink-0 rounded-[2px] border border-slate-200 bg-white p-1">
          <QrCode text={setupUri} label="QR code that adds this account to your authenticator app" className="block h-48 w-48" />
        </div>
        <ul className="grid gap-2.5 text-sm leading-5 text-slate-600">
          {SETUP_WAYS.map(([icon, text]) => (
            <li key={icon} className="flex items-start gap-2">
              <Icon name={icon} size={18} className="shrink-0 text-blue-700" />
              <span>{text}</span>
            </li>
          ))}
        </ul>
      </div>
      <a data-setup-link href={setupUri} className={`${BTN_SECONDARY} mt-4 w-full px-4 py-2.5 text-sm`}>
        <Icon name="open_in_new" size={16} />
        Open in your authenticator app
      </a>
      <p className={`mt-4 ${FIELD_LABEL}`}>Setup key</p>
      <p data-setup-key className="mt-1 break-all rounded-[2px] border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm tracking-[0.08em] text-slate-900">
        {groupKey(pending.secret)}
      </p>
      <p className="mt-2 text-xs leading-5 text-slate-500">{`Account ${TOTP_ISSUER} (${staff.email}). 6 digits, a new code every 30 seconds.`}</p>

      <p className={`mt-6 ${STEP_LABEL}`}>Step 2</p>
      <p className="mt-2 text-sm leading-6 text-slate-600">Enter the 6-digit code from your authenticator app.</p>
      {refused ? <StepNotice>{refused}</StepNotice> : null}
      <form action={confirmSetupAction} data-confirm-setup className="mt-4">
        <input type="hidden" name="next" value={next} />
        <label className={FIELD_LABEL} htmlFor="code">
          6-digit code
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
          Turn on
        </button>
      </form>
      <p className="mt-4 text-xs leading-5 text-slate-500">Nothing changes until the code is right. The setup key works for 30 minutes; after that, start again.</p>
    </StaffStepFrame>
  );
}
