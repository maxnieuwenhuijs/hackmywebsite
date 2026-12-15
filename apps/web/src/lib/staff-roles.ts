// Staff levels and the second approver for money (scenario S3d of docs/SIMULATION-OPEN-DECISIONS.md).
//
// Three roles, each read from its own list in the environment on every request, the way
// ADMIN_EMAILS has always worked. An address on more than one list gets the highest role.
//
//   SUPPORT  SUPPORT_EMAILS  reads the whole console and works abuse tickets: log a notice,
//                            correct its facts, link the run, record the answer, close, reopen
//   OPS      OPS_EMAILS      also the operational actions (stop runs, holds, quarantine,
//                            verification decisions, mail, switching a worker off and on, a
//                            customer's change of sign-in address, the steps of an account
//                            deletion, releasing a Deep report after its expert review) and the
//                            money actions up to €100
//   ADMIN    ADMIN_EMAILS    everything: settings (workers, address ranges), approving money
//                            actions above €100, overriding the refund rule of a deletion and
//                            resetting another staff member's second factor
//
// Above €100 a refund, a manual adjustment (either way) or a clean-result credit is a request:
// a member of staff with the Ops or Admin role asks, a different person with the Admin role
// approves, and only then does money move (src/lib/money-approvals.ts). Nobody approves their own
// request.
//
// No imports on purpose: the unit tests load this file directly (tests/unit/staff-roles.test.mjs).

export const STAFF_ROLES = ["SUPPORT", "OPS", "ADMIN"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

const RANK: Record<StaffRole, number> = { SUPPORT: 1, OPS: 2, ADMIN: 3 };

/** The variable that lists the addresses of each role. */
export const STAFF_ROLE_LISTS: Record<StaffRole, string> = {
  ADMIN: "ADMIN_EMAILS",
  OPS: "OPS_EMAILS",
  SUPPORT: "SUPPORT_EMAILS",
};

/** How the role is named in the console. */
export const STAFF_ROLE_LABELS: Record<StaffRole, string> = { SUPPORT: "Support", OPS: "Ops", ADMIN: "Admin" };

type Env = Record<string, string | undefined>;

/** The addresses of one comma separated list, trimmed and in lower case. */
export function listedAddresses(value: string | null | undefined): string[] {
  return (value || "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

/** The shared demo account (DEMO_EMAIL in src/lib/demo-account-core.ts) is never staff, whatever a list says. */
const NEVER_STAFF = "demo@hackmywebsite.ai";

/** The staff role of an address: the highest list it is on, or null for a customer. */
export function staffRoleFor(email: string | null | undefined, env: Env = process.env): StaffRole | null {
  const wanted = (email || "").trim().toLowerCase();
  if (!wanted || wanted === NEVER_STAFF) return null;
  for (const role of ["ADMIN", "OPS", "SUPPORT"] as const) {
    if (listedAddresses(env[STAFF_ROLE_LISTS[role]]).includes(wanted)) return role;
  }
  return null;
}

export function isStaffRole(value: unknown): value is StaffRole {
  return typeof value === "string" && (STAFF_ROLES as readonly string[]).includes(value);
}

/** True when `role` is `needed` or higher. */
export function roleAllows(role: StaffRole | null | undefined, needed: StaffRole): boolean {
  return Boolean(role && isStaffRole(role) && RANK[role] >= RANK[needed]);
}

/**
 * Every staff action of the console and the lowest role that may do it. Each server action under
 * src/app/admin names its key right after requireAdmin() (requireStaffAction in src/lib/authz.ts),
 * and the pages show a form only to a role that may use it. Reading is open to every role.
 */
export const STAFF_ACTIONS = {
  // Abuse desk: the ticket itself. Logging, correcting, linking, the answer and closing.
  "abuse.ticket.create": "SUPPORT",
  "abuse.ticket.update": "SUPPORT",
  "abuse.ticket.link_run": "SUPPORT",
  "abuse.ticket.unlink_run": "SUPPORT",
  "abuse.ticket.acknowledge": "SUPPORT",
  "abuse.ticket.close": "SUPPORT",
  "abuse.ticket.reopen": "SUPPORT",

  // Runs and containment.
  "run.cancel": "OPS",
  "run.kill": "OPS",
  "run.kill_address": "OPS",
  "hold.place": "OPS",
  "hold.resolve": "OPS",
  "report.withdraw": "OPS",
  "delivery.reissue": "OPS",
  // The expert review of a Deep test (src/lib/deep-review.ts): its report is released by Ops or Admin.
  "run.review": "OPS",

  // Source addresses: quarantine and release are containment, ranges are settings.
  "egress.ip.quarantine": "OPS",
  "egress.ip.release": "OPS",
  "egress.pool.quarantine": "OPS",
  "egress.pool.release": "OPS",
  "egress.pool.create": "ADMIN",
  "egress.pool.update": "ADMIN",

  // Ownership proofs.
  "domain.approve": "OPS",
  "domain.reject": "OPS",
  "domain.revoke": "OPS",
  "domain.recheck": "OPS",
  "domain.mailbox.switch": "OPS",
  "domain.mailbox.lift": "OPS",

  // Mail.
  "email.flush": "OPS",
  "email.retry": "OPS",
  "email.suppression.remove": "OPS",
  "email.sign_in_limit.reset": "OPS",
  "email.test": "OPS",

  // Workers: switching one off is an incident tool, the rest is set-up.
  "worker.status": "OPS",
  "worker.register": "ADMIN",
  "worker.rotate_token": "ADMIN",
  "worker.egress.update": "ADMIN",

  // Money. Refunds, adjustments and approving a clean-result credit act at once up to €100 and
  // become a request above it. Re-sync, a handled failed refund and declining a credit move nothing.
  "payment.refund": "OPS",
  "wallet.adjust": "OPS",
  "clean_credit.decide": "OPS",
  "payment.resync": "OPS",
  "payment.refund.handled": "OPS",
  "money.approval.approve": "ADMIN",
  "money.approval.reject": "ADMIN",

  // A customer's sign-in address (S3b): logging a request for the customer, applying a request whose two
  // mailboxes are proven, and cancelling one. Support stays read-only.
  "account.email.request": "OPS",
  "account.email.apply": "OPS",
  "account.email.cancel": "OPS",

  // The deletion of a customer account (S3a): logging a request for the customer, the export of the customer's
  // data, the checks, the decision about unused credit (a refund above €100 still waits for a second admin) and
  // cancelling. Only the owner overrides the refund rule: the Admin role.
  "account.delete.request": "OPS",
  "account.export": "OPS",
  "account.delete.verify": "OPS",
  "account.delete.decide": "OPS",
  "account.delete.override": "ADMIN",
  "account.delete.cancel": "OPS",

  // Staff accounts.
  "staff.2fa.reset": "ADMIN",

  // Referrals (docs/REFERRAL-PLAN.md, src/app/admin/referrals): adding a partner, creating and
  // deactivating a link, mailing the partner, marking a payout paid and voiding a fee. Ops runs
  // them like the other operational and money actions; no referral action is a read.
  "referral.add": "OPS",
  "referral.link": "OPS",
  "referral.link_off": "OPS",
  "referral.payout": "OPS",
  "referral.fee_void": "OPS",
  "referral.mail": "OPS",
} as const satisfies Record<string, StaffRole>;

export type StaffAction = keyof typeof STAFF_ACTIONS;

export function isStaffAction(value: unknown): value is StaffAction {
  return typeof value === "string" && Object.hasOwn(STAFF_ACTIONS, value);
}

/** True when `role` may do `action`. */
export function actionAllowed(role: StaffRole | null | undefined, action: StaffAction): boolean {
  return roleAllows(role, STAFF_ACTIONS[action]);
}

/** What each action is, for the page that says a role does not allow it. */
export const STAFF_ACTION_LABELS: Record<StaffAction, string> = {
  "abuse.ticket.create": "Logging an abuse notice",
  "abuse.ticket.update": "Correcting the facts of a ticket",
  "abuse.ticket.link_run": "Linking a run to a ticket",
  "abuse.ticket.unlink_run": "Unlinking a run from a ticket",
  "abuse.ticket.acknowledge": "Recording the acknowledgement of a notice",
  "abuse.ticket.close": "Closing a ticket",
  "abuse.ticket.reopen": "Reopening a ticket",
  "run.cancel": "Cancelling a run",
  "run.kill": "Stopping a run",
  "run.kill_address": "Stopping every run on an address",
  "hold.place": "Placing a hold",
  "hold.resolve": "Releasing or rejecting a hold",
  "report.withdraw": "Withdrawing a report",
  "delivery.reissue": "Sending a new delivery code",
  "run.review": "Releasing the report of a Deep test after its expert review",
  "egress.ip.quarantine": "Quarantining an address",
  "egress.ip.release": "Releasing an address",
  "egress.pool.quarantine": "Quarantining a range",
  "egress.pool.release": "Releasing a range",
  "egress.pool.create": "Adding an address range",
  "egress.pool.update": "Editing an address range",
  "domain.approve": "Approving a signed authorization",
  "domain.reject": "Rejecting a signed authorization",
  "domain.revoke": "Withdrawing a verification",
  "domain.recheck": "Re-checking a proof",
  "domain.mailbox.switch": "Switching mailbox codes off or on",
  "domain.mailbox.lift": "Lifting a pause of mailbox codes",
  "email.flush": "Running the mail job",
  "email.retry": "Sending a mail again",
  "email.suppression.remove": "Taking an address off the suppression list",
  "email.sign_in_limit.reset": "Resetting a sign-in limit",
  "email.test": "Sending a test mail",
  "worker.status": "Switching a worker off or on",
  "worker.register": "Registering a worker",
  "worker.rotate_token": "Giving a worker a new token",
  "worker.egress.update": "Setting the source address of a worker",
  "payment.refund": "Refunding unused credit",
  "wallet.adjust": "Adjusting a balance",
  "clean_credit.decide": "Deciding a clean-result credit",
  "payment.resync": "Re-syncing a payment with Stripe",
  "payment.refund.handled": "Marking a failed refund handled",
  "money.approval.approve": "Approving a money action",
  "money.approval.reject": "Rejecting a money action",
  "account.email.request": "Logging a change of sign-in address for a customer",
  "account.email.apply": "Changing the sign-in address of an account",
  "account.email.cancel": "Cancelling a change of sign-in address",
  "account.delete.request": "Logging a deletion request for a customer",
  "account.export": "Exporting the data of a customer",
  "account.delete.verify": "Recording the checks before a deletion",
  "account.delete.decide": "Deciding about unused credit before a deletion",
  "account.delete.override": "Overriding the refund rule of a deletion",
  "account.delete.cancel": "Cancelling a deletion",
  "staff.2fa.reset": "Resetting the second factor of another staff member",
  "referral.add": "Adding a referral partner",
  "referral.link": "Creating a referral link",
  "referral.link_off": "Deactivating a referral link",
  "referral.payout": "Marking a referral payout paid",
  "referral.fee_void": "Voiding a referral fee",
  "referral.mail": "Mailing a referral partner",
};

// ---------------------------------------------------------------- the second approver

/** Money actions above this amount, either way, wait for a second approver. The wallet is in euros. */
export const SECOND_APPROVER_ABOVE_CENTS = 10_000;

/** True when a money action of this amount needs a second person. €100.00 itself acts at once. */
export function needsSecondApprover(amountCents: number): boolean {
  return Math.abs(amountCents) > SECOND_APPROVER_ABOVE_CENTS;
}

/** The threshold as the console writes it: "€100". */
export function formatThreshold(): string {
  return `€${(SECOND_APPROVER_ABOVE_CENTS / 100).toLocaleString("en-US")}`;
}

/** A request that nobody decided within this time lapses: it can no longer be approved. */
export const APPROVAL_LIFETIME_DAYS = 7;

/** The sentence a member of staff reads after asking for a money action above the threshold. */
export const WAITING_FOR_APPROVAL = "Waiting for a second approver.";
