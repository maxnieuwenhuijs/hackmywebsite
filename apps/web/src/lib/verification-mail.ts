// Mail from the ownership area that does not go to the account itself:
//   - the verification code, to a role mailbox of the domain
//   - the "waiting for review" note, to staff
//   - the abuse desk's alert when mailbox codes for a domain pause (S4, abuse.ts > mailboxPauseAlertMail)
// All of them leave through queueEmail() of the mail area: house template, retries,
// suppression list, and the body is removed once the mail has left.
//
// Notices to the customer (expiring, expired, approved, rejected, withdrawn) do not
// come through here: they are notify({ ..., email: true }) in verification.ts.

import { queueEmail, type QueueEmailInput, type QueueEmailResult } from "@/lib/email-sender";

export type VerificationMail = Omit<QueueEmailInput, "sendNow">;

/** One inline attempt. "pending" means it has not left yet and the mail job retries it. */
export async function sendVerificationMail(mail: VerificationMail): Promise<QueueEmailResult> {
  return queueEmail(mail);
}

/** Staff addresses for operational mail: the admin allowlist. */
export function staffAddresses(): string[] {
  return (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter((value) => /^[^\s@,;<>]+@[^\s@,;<>]+$/.test(value))
    .slice(0, 10);
}
