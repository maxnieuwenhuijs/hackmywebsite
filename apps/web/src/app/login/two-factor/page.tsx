import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireStaffSession } from "@/lib/authz";
import { challengePath, challengeView, setupPath, staffReturnPath } from "@/lib/staff-2fa";
import { LOCK_MINUTES } from "@/lib/staff-2fa-core";
import { BTN_PRIMARY } from "@/lib/ui";
import { verifySecondFactorAction } from "./actions";
import { CODE_INPUT, FIELD_LABEL, StaffStepFrame, StepNotice } from "./frame";

// The challenge: a staff member who signed in enters the code from the authenticator app, or
// one of the recovery codes, before the console opens. Only staff ever see this page; for
// anyone else it does not exist (requireStaffSession).

export const metadata: Metadata = {
  title: "Staff sign-in | hackmywebsite.ai",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export const dynamic = "force-dynamic";

function utcTime(date: Date): string {
  return `${date.toISOString().slice(11, 16)} UTC`;
}

function triesLeft(left: number): string {
  return `${left} more ${left === 1 ? "try" : "tries"} before the console locks for ${LOCK_MINUTES} minutes.`;
}

function refusal(code: string | undefined, recovery: boolean, left: number): string | null {
  switch (code) {
    case "wrong":
      return recovery ? `That recovery code did not work. Each code works once. ${triesLeft(left)}` : `That code is not right. ${triesLeft(left)}`;
    case "used":
      return "That code was used already. Wait for the next code in your authenticator app.";
    case "format":
      return recovery ? "Enter a recovery code as it was shown, for example 7kq2m-x9p4d." : "Enter the 6 digits from your authenticator app.";
    case "unreadable":
      return UNREADABLE;
    default:
      return null;
  }
}

const UNREADABLE = "Your second factor cannot be read on this server, for example after its secret was changed. Another admin can reset it, and you then set it up again.";

function recoveryLeft(left: number): string {
  if (left === 0) return "No recovery codes are left.";
  return left === 1 ? "1 recovery code is left." : `${left} recovery codes are left.`;
}

export default async function TwoFactorPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; method?: string; error?: string; used?: string }>;
}) {
  const params = await searchParams;
  const next = staffReturnPath(params.next);
  const staff = await requireStaffSession(next);
  if (staff.secondFactor === "enroll") redirect(setupPath(next));
  const view = await challengeView(staff.userId);
  if (!view) redirect(setupPath(next));

  if (staff.secondFactor === "passed") {
    // Straight on, unless a recovery code was just used: that is said first, with what is left.
    if (params.used !== "recovery") redirect(next);
    const left = view.recoveryCodesLeft;
    return (
      <StaffStepFrame title="Recovery code used" email={staff.email}>
        <p role="status" className="mt-3 text-sm leading-6 text-slate-600" data-recovery-left={left}>
          {`You are in with a recovery code. That code cannot be used again. ${recoveryLeft(left)}`}
        </p>
        {left <= 3 ? (
          <p className="mt-3 text-sm leading-6 text-slate-600">
            Ask another admin to reset your second factor soon. When you set it up again, you get ten new codes.
          </p>
        ) : null}
        <Link href={next} className={`${BTN_PRIMARY} mt-6 w-full px-4 py-3 text-sm`}>
          Continue
        </Link>
      </StaffStepFrame>
    );
  }

  const recovery = params.method === "recovery";
  if (view.lockedUntil) {
    return (
      <StaffStepFrame title="Confirm it is you" email={staff.email}>
        <StepNotice tone="wait">
          {`Too many wrong codes. The console is locked for this account until ${utcTime(view.lockedUntil)}. Another admin can reset your second factor if you need to get in sooner.`}
        </StepNotice>
      </StaffStepFrame>
    );
  }

  const refused = refusal(params.error, recovery, view.triesLeft);
  return (
    <StaffStepFrame title="Confirm it is you" email={staff.email}>
      <p className="mt-3 text-sm leading-6 text-slate-600">
        {recovery
          ? "Enter one of the recovery codes you saved when you set up your authenticator app. Each code works once."
          : "Enter the 6-digit code from your authenticator app."}
      </p>
      {refused ? <StepNotice>{refused}</StepNotice> : null}
      {!refused && !recovery && !view.readable ? <StepNotice>{UNREADABLE}</StepNotice> : null}
      <form action={verifySecondFactorAction} className="mt-6">
        <input type="hidden" name="next" value={next} />
        <input type="hidden" name="method" value={recovery ? "recovery" : "totp"} />
        <label className={FIELD_LABEL} htmlFor="code">
          {recovery ? "Recovery code" : "6-digit code"}
        </label>
        {recovery ? (
          <input
            id="code"
            name="code"
            required
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={16}
            placeholder="xxxxx-xxxxx"
            className={CODE_INPUT}
          />
        ) : (
          <input
            id="code"
            name="code"
            required
            autoFocus
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]{6,7}"
            maxLength={7}
            placeholder="123456"
            className={CODE_INPUT}
          />
        )}
        <button type="submit" className={`${BTN_PRIMARY} mt-4 w-full px-4 py-3 text-sm`}>
          Continue
        </button>
      </form>
      <p className="mt-4 text-sm">
        <Link className="text-blue-700 hover:underline" href={challengePath(next, { method: recovery ? undefined : "recovery" })}>
          {recovery ? "Use the authenticator app instead" : "Use a recovery code instead"}
        </Link>
      </p>
      <p className="mt-4 text-xs leading-5 text-slate-500">
        Lost your phone and your recovery codes? Another admin can reset your second factor. You then set it up again at your next sign-in.
      </p>
    </StaffStepFrame>
  );
}
