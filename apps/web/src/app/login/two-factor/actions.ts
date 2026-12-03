"use server";

import { redirect } from "next/navigation";
import { requireStaffSession } from "@/lib/authz";
import {
  challengePath,
  checkStaffCode,
  confirmSetup,
  forgetShownRecoveryCodes,
  grantPass,
  setupPath,
  staffReturnPath,
  startSetup,
} from "@/lib/staff-2fa";

// The forms of the second-factor pages. Each starts with requireStaffSession(): a signed-out
// visitor goes to the login page, anyone who is not staff gets a 404. The page to continue to
// comes back from a hidden field and is checked again (staffReturnPath).

/** A code from the authenticator app, or a recovery code. */
export async function verifySecondFactorAction(formData: FormData) {
  const next = staffReturnPath(formData.get("next"));
  const staff = await requireStaffSession(next);
  if (staff.secondFactor === "enroll") redirect(setupPath(next));
  if (staff.secondFactor === "passed") redirect(next);

  const recovery = formData.get("method") === "recovery";
  const result = await checkStaffCode({ userId: staff.userId, email: staff.email, method: recovery ? "recovery" : "totp", code: formData.get("code") });
  if (!result.ok) {
    if (result.reason === "none") redirect(setupPath(next));
    redirect(challengePath(next, { method: recovery ? "recovery" : undefined, error: result.reason }));
  }
  await grantPass(staff.userId, staff.signedInAt);
  // A used recovery code is said out loud first, with how many are left.
  redirect(result.method === "recovery_code" ? challengePath(next, { used: "recovery" }) : next);
}

/** Make a key for this session and show it. */
export async function startSetupAction(formData: FormData) {
  const next = staffReturnPath(formData.get("next"));
  const staff = await requireStaffSession(next);
  // Nobody replaces or switches off their own second factor: only another admin resets it.
  if (staff.secondFactor !== "enroll") redirect(challengePath(next));
  await startSetup(staff.userId, staff.signedInAt);
  redirect(setupPath(next));
}

/** Turn the second factor on with one valid code. */
export async function confirmSetupAction(formData: FormData) {
  const next = staffReturnPath(formData.get("next"));
  const staff = await requireStaffSession(next);
  if (staff.secondFactor !== "enroll") redirect(challengePath(next));
  const result = await confirmSetup({ userId: staff.userId, email: staff.email, signedInAt: staff.signedInAt, code: formData.get("code") });
  if (!result.ok) {
    if (result.reason === "enrolled") redirect(challengePath(next));
    redirect(setupPath(next, { error: result.reason }));
  }
  // The same page now shows the recovery codes, once.
  redirect(setupPath(next));
}

/** The recovery codes are saved: on to the page that was asked for. */
export async function finishSetupAction(formData: FormData) {
  const next = staffReturnPath(formData.get("next"));
  await requireStaffSession(next);
  await forgetShownRecoveryCodes();
  redirect(next);
}
