import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Icon } from "@/components/icon";
import { requireStaffSession } from "@/lib/authz";
import { challengePath, challengeView, setupPath, staffReturnPath } from "@/lib/staff-2fa";
import { LOCK_MINUTES } from "@/lib/staff-2fa-core";
import { BTN_PRIMARY } from "@/lib/ui";
import { getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { verifySecondFactorAction } from "./actions";
import { CODE_INPUT, FIELD_LABEL, StaffStepFrame, StepHelp, StepNotice } from "./frame";

// The challenge: a staff member who signed in enters the code from the authenticator app, or
// one of the recovery codes, before the console opens. Only staff ever see this page; for
// anyone else it does not exist (requireStaffSession).

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("admin.twoFactor");
  return {
    title: t("metaTitle"),
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}
export const dynamic = "force-dynamic";

function utcTime(date: Date): string {
  return `${date.toISOString().slice(11, 16)} UTC`;
}

function refusal(t: Translate, code: string | undefined, recovery: boolean, left: number): string | null {
  const tries = t("triesLeft", { left, minutes: LOCK_MINUTES });
  switch (code) {
    case "wrong":
      return recovery ? t("refusal.wrongRecovery", { tries }) : t("refusal.wrong", { tries });
    case "used":
      return t("refusal.used");
    case "format":
      return recovery ? t("refusal.formatRecovery") : t("refusal.format");
    case "unreadable":
      return t("unreadable");
    default:
      return null;
  }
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
  const t = await getT("admin.twoFactor");

  if (staff.secondFactor === "passed") {
    // Straight on, unless a recovery code was just used: that is said first, with what is left.
    if (params.used !== "recovery") redirect(next);
    const left = view.recoveryCodesLeft;
    return (
      <StaffStepFrame title={t("recoveryUsed.title")} email={staff.email}>
        <p role="status" className="mt-3 flex items-start gap-2 text-sm leading-6 text-slate-600" data-recovery-left={left}>
          <Icon name="key" size={18} className="mt-0.5 shrink-0 text-slate-400" />
          <span>{t("recoveryUsed.text", { left: t("recoveryLeft", { count: left }) })}</span>
        </p>
        {left <= 3 ? <StepHelp icon="warning">{t("recoveryUsed.low")}</StepHelp> : null}
        <Link href={next} className={`${BTN_PRIMARY} mt-6 w-full px-4 py-3 text-sm`}>
          {t("continue")}
        </Link>
      </StaffStepFrame>
    );
  }

  const recovery = params.method === "recovery";
  if (view.lockedUntil) {
    return (
      <StaffStepFrame title={t("title")} email={staff.email}>
        <StepNotice tone="wait">{t("locked", { time: utcTime(view.lockedUntil) })}</StepNotice>
      </StaffStepFrame>
    );
  }

  const refused = refusal(t, params.error, recovery, view.triesLeft);
  return (
    <StaffStepFrame title={t("title")} email={staff.email}>
      <p className="mt-3 text-sm leading-6 text-slate-600">{recovery ? t("intro.recovery") : t("intro.totp")}</p>
      {refused ? <StepNotice>{refused}</StepNotice> : null}
      {!refused && !recovery && !view.readable ? <StepNotice>{t("unreadable")}</StepNotice> : null}
      <form action={verifySecondFactorAction} className="mt-6">
        <input type="hidden" name="next" value={next} />
        <input type="hidden" name="method" value={recovery ? "recovery" : "totp"} />
        <label className={FIELD_LABEL} htmlFor="code">
          {recovery ? t("codeLabel.recovery") : t("codeLabel.totp")}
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
          {t("continue")}
        </button>
      </form>
      <p className="mt-4 text-sm">
        <Link className="text-blue-700 hover:underline" href={challengePath(next, { method: recovery ? undefined : "recovery" })}>
          {recovery ? t("switch.toApp") : t("switch.toRecovery")}
        </Link>
      </p>
      <StepHelp icon="help">{t("lost")}</StepHelp>
    </StaffStepFrame>
  );
}
