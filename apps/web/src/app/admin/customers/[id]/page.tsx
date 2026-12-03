import Link from "next/link";
import { notFound } from "next/navigation";
import { deletionState, deletionsFor } from "@/lib/account-deletion";
import { STAFF_VIEW_ACTIONS, recordStaffView, requireAdmin, staffCan, staffRoleOf } from "@/lib/authz";
import { isOpenRun, methodLabel } from "@/lib/abuse";
import { prisma } from "@/lib/db";
import { emailChangesFor } from "@/lib/email-change";
import { describeTax } from "@/lib/invoice-core";
import { formatEur } from "@/lib/pricing";
import { runHasReport } from "@/lib/report-bundle";
import { secondFactorSummary } from "@/lib/staff-2fa";
import { MAX_WRONG_CODES, RECOVERY_CODE_COUNT } from "@/lib/staff-2fa-core";
import { STAFF_ROLE_LABELS } from "@/lib/staff-roles";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { isRemovedDomain } from "@/lib/verification";
import { Icon } from "@/components/icon";
import { deliveryLog, deliveryLogSummary } from "@/components/admin/delivery-log";
import { CARD, FIELD_LABEL, FlashFromParams, INPUT, LABEL, LINK, PageHeader, Stat, StatusChip, TABLE_HEAD, domainTone, duration, hrefWith, humanize, runTone, utc, utcDate } from "@/components/admin/ui";
import { bareHost, holdsCoveringCustomer } from "../../abuse/containment";
import { reissueDeliveryAction, resetSecondFactorAction } from "../actions";
import { ADDRESS_ERROR, ADDRESS_OK, SignInAddress } from "./sign-in-address";
import { DELETION_ERROR, DELETION_OK, Deletion } from "./deletion";

export const dynamic = "force-dynamic";

// Support view of one account. Metadata only, on purpose: what the customer owns,
// paid and ran, when they last signed in, and whether a sealed report was delivered and
// opened. No findings, no briefings, no agent notes, no delivery code or link, no key
// material. Staff cannot open a report, and this page gives them nothing to try with.
// The one thing staff can do with a report is have a new delivery code mailed to its owner.
// On a staff account the page also shows its second factor (S3c), and another admin can
// reset it there; nobody can reset their own. The sign-in address section (S3b) shows a
// change of address the customer asked for, and staff with the Ops role apply it there. The
// deletion section (S3a) carries a deletion request through its export, checks and decision.
//
// Opening this page is itself recorded (customer.view), so looking leaves a trace.

const VIEWS_WINDOW_DAYS = 30;
const VIEW_ACTIONS: string[] = Object.values(STAFF_VIEW_ACTIONS);

const ERROR: Record<string, string> = {
  confirm: "Tick the box first.",
  "reissue-missing": "This run has no sealed report, so there is no code to send.",
  "reissue-review": "This Deep report waits for its expert review. No code was sent: it goes to the customer when the review is released in the run file.",
};

function Section({ id, title, note, flash, children }: { id?: string; title: string; note?: string; flash?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section id={id} className={`mt-6 scroll-mt-6 overflow-hidden ${CARD}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        {note ? <span className="text-xs text-slate-500">{note}</span> : null}
      </div>
      {flash ? <div className="px-5 pt-5">{flash}</div> : null}
      {children}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-5 py-8 text-sm text-slate-500">{children}</p>;
}

/** When and by whom a domain was taken out of the account (Domain.evidence, written by removeDomain in @/lib/verification). */
function removal(evidence: unknown): { at: Date | null; by: string | null; methodBefore: string | null } {
  const record = evidence && typeof evidence === "object" && !Array.isArray(evidence) ? (evidence as Record<string, unknown>) : {};
  const at = typeof record.removedAt === "string" ? new Date(record.removedAt) : null;
  return {
    at: at && !Number.isNaN(at.getTime()) ? at : null,
    by: typeof record.removedBy === "string" ? record.removedBy : null,
    methodBefore: typeof record.methodBefore === "string" ? record.methodBefore : null,
  };
}

export default async function AdminCustomerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; error?: string; run?: string }>;
}) {
  const admin = await requireAdmin();
  const { id } = await params;
  const query = await searchParams;

  const user = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      createdAt: true,
      emailVerified: true,
      status: true,
      deletedAt: true,
      wallet: { select: { balanceCents: true, heldCents: true } },
      _count: { select: { runs: true, domains: true, payments: true } },
    },
  });
  if (!user) notFound();
  // Before anything of the account is read for display: who looked, and when.
  await recordStaffView(admin, { kind: "customer", id: user.id });

  const now = new Date();
  const viewsSince = new Date(now.getTime() - VIEWS_WINDOW_DAYS * 24 * 60 * 60_000);
  const [domains, runs, payments, ledger, lots, keys, openHolds, pastHolds, tickets, trail, notices, noticeTotal, noticeUnread, lastSignIn, viewCount, lastView, factor, addressChanges, deletions] = await Promise.all([
    // Every domain row of the account, the removed ones too: staff see what the customer took out.
    // The evidence is read for the removal mark only and never shown.
    prisma.domain.findMany({
      where: { userId: id },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: { id: true, hostname: true, status: true, method: true, verifiedMethod: true, verifiedAt: true, expiresAt: true, evidence: true },
    }),
    prisma.run.findMany({
      where: { userId: id },
      orderBy: { createdAt: "desc" },
      take: 25,
      // Explicit columns: findings, coverage, events and briefings are never loaded here.
      select: {
        id: true,
        host: true,
        tier: true,
        status: true,
        customerBudgetCents: true,
        chargedCents: true,
        queuedAt: true,
        startedAt: true,
        finishedAt: true,
        egressIp: true,
        stopRequestedAt: true,
        worker: { select: { name: true } },
        // The expert review of a Deep test: while it waits, no code can be sent (src/lib/deep-review.ts).
        review: { select: { status: true } },
        bundle: {
          select: {
            createdAt: true,
            bytes: true,
            // The delivery codes that are still stored, newest first, with what happened to each:
            // times, counts and addresses. Never the code, the link or their hashes.
            deliveryCodes: {
              orderBy: { createdAt: "desc" },
              take: 12,
              select: {
                createdAt: true,
                expiresAt: true,
                downloads: true,
                maxDownloads: true,
                lockedAt: true,
                events: { orderBy: { createdAt: "asc" }, take: 60, select: { kind: true, ip: true, createdAt: true } },
              },
            },
          },
        },
      },
    }),
    prisma.payment.findMany({
      where: { userId: id },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, provider: true, amountCents: true, status: true, createdAt: true },
    }),
    prisma.ledgerEntry.findMany({
      where: { userId: id },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, kind: true, amountCents: true, balanceAfterCents: true, createdAt: true, runId: true },
    }),
    prisma.creditLot.findMany({
      where: { userId: id, remainingCents: { gt: 0 } },
      orderBy: { expiresAt: "asc" },
      take: 20,
      select: { id: true, cents: true, remainingCents: true, source: true, expiresAt: true },
    }),
    // Whether a report key exists and since when. The key itself stays in the database.
    prisma.userKey.findMany({ where: { userId: id }, orderBy: { createdAt: "desc" }, select: { keyId: true, createdAt: true, revokedAt: true } }),
    // Open holds that stand in front of this customer: on the account, on a run, or on a host.
    holdsCoveringCustomer(id),
    prisma.abuseFlag.findMany({
      where: { status: { not: "open" }, OR: [{ userId: id }, { run: { userId: id } }] },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, reason: true, status: true, host: true, runId: true, createdAt: true, createdBy: true, clearedAt: true, clearedBy: true },
    }),
    prisma.abuseTicket.findMany({
      where: { userId: id },
      orderBy: { receivedAt: "desc" },
      take: 20,
      select: { id: true, reference: true, status: true, receivedAt: true, target: true, deadlineAt: true },
    }),
    // What was done, not who looked: the views have their own line under the header.
    prisma.auditLog.findMany({
      where: { OR: [{ userId: id }, { target: `user:${id}` }], action: { notIn: VIEW_ACTIONS } },
      orderBy: { createdAt: "desc" },
      take: 15,
      select: { id: true, actor: true, action: true, target: true, createdAt: true },
    }),
    // What the portal told the customer: the title and whether it was read. Never the body.
    prisma.notification.findMany({
      where: { userId: id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 8,
      select: { id: true, kind: true, title: true, createdAt: true, readAt: true },
    }),
    prisma.notification.count({ where: { userId: id } }),
    prisma.notification.count({ where: { userId: id, readAt: null } }),
    // The last completed sign-in, with the address and browser it came from. Sign-ins are
    // recorded since the audit row auth.sign_in exists: an older one leaves "not recorded".
    prisma.auditLog.findFirst({
      where: { action: "auth.sign_in", target: `user:${id}` },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { createdAt: true, ip: true, userAgent: true },
    }),
    // Who opened this page, this visit included.
    prisma.auditLog.count({ where: { action: STAFF_VIEW_ACTIONS.customer, target: `user:${id}`, createdAt: { gte: viewsSince } } }),
    prisma.auditLog.findFirst({
      where: { action: STAFF_VIEW_ACTIONS.customer, target: `user:${id}`, createdAt: { gte: viewsSince } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { actor: true, createdAt: true },
    }),
    // The second factor of a staff account (S3c): when it was set up, codes left, a lock. Never the key.
    secondFactorSummary(id),
    // A change of the sign-in address (S3b): the open request and the last closed ones. Never a token.
    emailChangesFor(id),
    // The deletion of the account (S3a): the open request and the earlier ones.
    deletionsFor(id),
  ]);
  // An open deletion with the facts staff check and what still holds it back.
  const deletionView = deletions.open ? await deletionState(deletions.open, now) : null;
  // A report that staff took away: who, when and why, for the runs on this page.
  const withdrawals = new Map(
    (runs.some((run) => !run.bundle)
      ? await prisma.auditLog.findMany({
          where: { action: "report.withdraw", target: { in: runs.filter((run) => !run.bundle).map((run) => `run:${run.id}`) } },
          orderBy: { createdAt: "asc" },
          select: { target: true, actor: true, createdAt: true },
        })
      : []
    ).map((row) => [row.target, row] as const),
  );

  // Stripe's invoice of each card top-up on this page, with the credit notes of its refunds (S3f).
  const invoices = new Map(
    (payments.length
      ? await prisma.invoice.findMany({
          where: { paymentId: { in: payments.map((payment) => payment.id) } },
          include: { creditNotes: { orderBy: { issuedAt: "asc" } } },
        })
      : []
    ).map((invoice) => [invoice.paymentId, invoice] as const),
  );

  const balance = user.wallet?.balanceCents || 0;
  const held = user.wallet?.heldCents || 0;
  // A domain the customer removed no longer exists for the customer: it is listed, but not counted.
  const removedDomains = domains.filter((domain) => isRemovedDomain(domain)).length;
  const activeDomains = Math.max(0, user._count.domains - removedDomains);
  const activeKey = keys.find((key) => !key.revokedAt) || null;
  const accountHeld = openHolds.some((hold) => hold.userId === user.id);
  const heldHosts = new Set(openHolds.map((hold) => hold.host).filter((host): host is string => Boolean(host)).map(bareHost));
  const heldRuns = new Set(openHolds.map((hold) => hold.runId).filter((runId): runId is string => Boolean(runId)));
  const runHeld = (run: { id: string; host: string; status: string }) =>
    isOpenRun(run.status) && (accountHeld || heldRuns.has(run.id) || heldHosts.has(bareHost(run.host)));

  // The result of "send a new code", in words. The code itself is never part of it.
  const flashRun = runs.find((run) => run.id === query.run) || null;
  const report = flashRun ? `the report of ${flashRun.host}` : "the report";
  const ok: Record<string, string> = {
    "reissue-sent": `A new code for ${report} was mailed to the account address. The old code no longer works.`,
    "reissue-pending": `A new code for ${report} is issued and its mail is waiting to go out. The old code no longer works.`,
    "reissue-unknown": `A new code for ${report} is issued. The old code no longer works. The email page shows whether the mail has left.`,
  };
  const error: Record<string, string> = {
    ...ERROR,
    "reissue-suppressed": `A new code for ${report} is issued, but we do not mail this address: it bounced, reported our mail as spam, or is not a valid mailbox. Nothing was sent, and the old code no longer works.`,
    "reissue-failed": `A new code for ${report} is issued, but its mail could not be handed over. The old code no longer works. Send a new code again in a moment.`,
    "reissue-no-address": `A new code for ${report} is issued, but this account has no address, so nothing was sent. The old code no longer works.`,
  };

  // The second factor section: staff accounts of every role, and any account that still has one.
  const staffRole = staffRoleOf(user.email);
  const staffAccount = user.role !== "USER" || staffRole !== null;
  const ownAccount = admin.userId === user.id;
  // Every role reads this page; the forms follow the role (S3d).
  const can = staffCan(admin.role);
  const factorFlash = Boolean(query.ok?.startsWith("2fa-") || query.error?.startsWith("2fa-"));
  const factorOk: Record<string, string> = {
    "2fa-reset": `The second factor of ${user.email || "this account"} is reset and every session of that account has ended. It sets up a new authenticator app at its next sign-in.`,
  };
  const factorError: Record<string, string> = {
    "2fa-self": "You cannot reset your own second factor. Another admin can.",
    "2fa-reason": "Write down why, in 10 characters or more.",
    "2fa-confirm": "Tick the box first.",
    "2fa-none": "This account has no second factor to reset.",
  };
  const addressFlash = Boolean(query.ok?.startsWith("email-") || query.error?.startsWith("email-"));
  const deletionFlash = Boolean(query.ok?.startsWith("deletion-") || query.error?.startsWith("deletion-"));

  return (
    <div>
      <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900" href="/admin/customers">
        <Icon name="arrow_back" size={15} />
        All customers
      </Link>
      <div className="mt-3">
        <PageHeader
          eyebrow={user.status === "DELETED" ? "Deleted account" : staffAccount ? `Staff account${staffRole ? `, ${STAFF_ROLE_LABELS[staffRole]} role` : ""}` : "Customer"}
          title={user.email || (user.status === "DELETED" ? `Deleted ${utcDate(user.deletedAt)}` : "Account without an address")}
          lead={
            <>
              {user.name ? `${user.name}. ` : ""}Joined {utcDate(user.createdAt)}. Account id <span className="font-mono text-xs">{user.id}</span>.
            </>
          }
        >
          {openHolds.length > 0 ? <StatusChip tone="wait">Under hold</StatusChip> : null}
          {user.status === "DELETE_REQUESTED" && deletions.open ? <StatusChip tone="wait">{`Deletion on ${deletions.open.scheduledFor.toISOString().slice(0, 10)}`}</StatusChip> : null}
          <Link className={`${LINK} text-sm`} href={hrefWith("/admin/audit", { customer: user.id })}>
            Audit trail
          </Link>
        </PageHeader>
      </div>

      <dl className="mt-4 grid gap-x-8 gap-y-2 text-xs leading-5 text-slate-500 sm:grid-cols-2">
        <div data-last-sign-in={lastSignIn ? lastSignIn.createdAt.toISOString() : "none"}>
          <dt className="inline font-medium text-slate-700">Last sign-in: </dt>
          <dd className="inline">
            {lastSignIn ? (
              <>
                {utc(lastSignIn.createdAt)}
                {lastSignIn.ip ? ` from ${lastSignIn.ip}` : ", address not recorded"}
                <span className="block break-words">{lastSignIn.userAgent ? `Browser: ${lastSignIn.userAgent}` : "Browser not recorded"}</span>
              </>
            ) : (
              "not recorded"
            )}
          </dd>
        </div>
        <div data-staff-views={viewCount}>
          <dt className="inline font-medium text-slate-700">Opened by staff: </dt>
          <dd className="inline">
            {viewCount} {viewCount === 1 ? "time" : "times"} in the last {VIEWS_WINDOW_DAYS} days
            {lastView ? `, last by ${lastView.actor} on ${utc(lastView.createdAt)}` : ""}.{" "}
            <Link className={LINK} href={hrefWith("/admin/audit", { action: STAFF_VIEW_ACTIONS.customer, target: `user:${user.id}` })}>
              Who looked
            </Link>
          </dd>
        </div>
      </dl>

      {openHolds.length > 0 ? (
        <section className={`mt-6 ${CARD} p-5`} data-under-hold={accountHeld ? "account" : "partly"}>
          <p className="flex items-center gap-2 text-sm font-medium text-slate-900">
            <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
            {accountHeld ? "Every run of this account is on hold" : openHolds.length === 1 ? "A hold stands in front of runs of this account" : `${openHolds.length} holds stand in front of runs of this account`}
          </p>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            Runs under a hold do not start. They keep their place in line and nothing is charged while they wait, until staff release or reject the hold.
          </p>
          <ul className="mt-3 space-y-3">
            {openHolds.map((hold) => (
              <li key={hold.id} className="text-sm" data-hold={hold.id}>
                <p className="break-words text-slate-900">{hold.covers}</p>
                <p className="mt-0.5 break-words text-xs leading-5 text-slate-500">
                  Reason: {hold.reason}
                  <br />
                  Placed {utc(hold.createdAt)} by {hold.createdBy || "unknown"}, open for {duration(now.getTime() - hold.createdAt.getTime())}.{" "}
                  {hold.ticketId && hold.ticketReference ? (
                    <Link className={LINK} href={`/admin/abuse/${hold.ticketId}`}>
                      Ticket {hold.ticketReference}
                    </Link>
                  ) : null}
                </p>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs">
            <Link className={LINK} href="/admin/abuse/holds">
              Release or reject on the holds page
            </Link>
          </p>
        </section>
      ) : null}

      <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Available" value={formatEur(Math.max(0, balance - held))} note={`Balance ${formatEur(balance)}, held ${formatEur(held)}`} icon="account_balance_wallet" />
        <Stat
          label="Runs"
          value={user._count.runs}
          note={`${activeDomains} domain${activeDomains === 1 ? "" : "s"}${removedDomains ? `, ${removedDomains} removed by the customer` : ""}`}
          icon="radar"
        />
        <Stat
          label="Report key"
          value={activeKey ? "Set" : "Not set"}
          note={activeKey ? `Since ${utcDate(activeKey.createdAt)}${keys.length > 1 ? `, ${keys.length - 1} retired` : ""}` : "No report can be sealed yet"}
          icon="key"
        />
        <Stat
          label="Holds"
          value={openHolds.length}
          note={openHolds.length ? "Runs of this account wait for staff" : "Nothing is blocked"}
          icon="front_hand"
        />
      </div>

      {query.run || factorFlash || addressFlash || deletionFlash ? null : <FlashFromParams params={query} ok={ok} error={error} />}

      {staffAccount || factor ? (
        <Section
          id="second-factor"
          title="Second factor"
          note="Authenticator app for the staff console"
          flash={factorFlash ? <FlashFromParams params={query} ok={factorOk} error={factorError} inStep /> : null}
        >
          <div className="px-5 py-4" data-second-factor={factor ? "on" : "off"} data-recovery-left={factor ? factor.recoveryCodesLeft : undefined}>
            {factor ? (
              <>
                <p className="flex flex-wrap items-center gap-2 text-sm text-slate-900">
                  <StatusChip tone="good">On</StatusChip>
                  <span>{`Set up ${utc(factor.setUpAt)}.`}</span>
                </p>
                <p className="mt-2 text-xs leading-5 text-slate-500">
                  {`${factor.recoveryCodesLeft} of ${RECOVERY_CODE_COUNT} recovery codes left. Last code accepted ${utc(factor.lastUsedAt, "never")}.`}
                </p>
                {factor.lockedUntil ? (
                  <p className="mt-1 text-xs leading-5 text-slate-500" data-second-factor-locked>
                    {`Locked after ${MAX_WRONG_CODES} wrong codes until ${utc(factor.lockedUntil)}.`}
                  </p>
                ) : null}
              </>
            ) : (
              <p className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
                <StatusChip tone="wait">Not set up</StatusChip>
                <span>The console stays closed to this account until it sets up an authenticator app at its next sign-in.</span>
              </p>
            )}
            {ownAccount ? (
              <p className="mt-3 text-xs leading-5 text-slate-500" data-own-account>
                This is your own account: only another admin can reset its second factor.
              </p>
            ) : factor && !can("staff.2fa.reset") ? (
              <p className="mt-3 text-xs leading-5 text-slate-500" data-role-note>
                Resetting the second factor of another member of staff needs the Admin role.
              </p>
            ) : factor ? (
              <details className="mt-4" data-reset-second-factor>
                <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>Reset second factor</summary>
                <form action={resetSecondFactorAction} className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
                  <input type="hidden" name="userId" value={user.id} />
                  <label className={FIELD_LABEL} htmlFor="second-factor-reason">
                    Reason
                  </label>
                  <textarea
                    id="second-factor-reason"
                    name="reason"
                    required
                    minLength={10}
                    maxLength={500}
                    rows={2}
                    placeholder="Lost phone, confirmed by a call"
                    className={`mt-1.5 ${INPUT}`}
                  />
                  <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
                    <input type="checkbox" name="confirm" required className="mt-0.5" />
                    <span>{`Reset the second factor of ${user.email || "this account"}. Every session of this account ends, and it sets up a new authenticator app at its next sign-in.`}</span>
                  </label>
                  <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
                    Reset second factor
                  </button>
                </form>
                <p className="mt-1.5 max-w-md text-[11px] leading-4 text-slate-500">
                  Check by phone or in person that the request comes from this member of staff. The reset is written to the audit log under your address.
                </p>
              </details>
            ) : null}
            <p className="mt-3 text-xs">
              <Link className={LINK} href={hrefWith("/admin/audit", { action: "staff.2fa", target: `user:${user.id}` })}>
                Second factor history
              </Link>
            </p>
          </div>
        </Section>
      ) : null}

      <Section
        id="sign-in-address"
        title="Sign-in address"
        note="Where sign-in links and report codes go"
        flash={addressFlash ? <FlashFromParams params={query} ok={ADDRESS_OK} error={ADDRESS_ERROR} inStep /> : null}
      >
        <SignInAddress
          user={{ id: user.id, email: user.email, emailVerified: user.emailVerified }}
          open={addressChanges.open}
          history={addressChanges.history}
          canRequest={can("account.email.request") && user.status === "ACTIVE"}
          canApply={can("account.email.apply") && user.status === "ACTIVE"}
          canCancel={can("account.email.cancel")}
          ownAccount={ownAccount}
          staffAccount={staffAccount}
          now={now}
        />
      </Section>

      <Section
        id="deletion"
        title="Deletion"
        note="Asked for by the customer or logged by staff, completed after 7 days"
        flash={deletionFlash ? <FlashFromParams params={query} ok={DELETION_OK} error={DELETION_ERROR} inStep /> : null}
      >
        <Deletion
          user={{ id: user.id, email: user.email, status: user.status, deletedAt: user.deletedAt }}
          open={deletions.open}
          history={deletions.history}
          facts={deletionView?.facts ?? null}
          blockers={deletionView?.blockers ?? []}
          can={can}
          ownAccount={ownAccount}
          staffAccount={staffAccount}
          now={now}
        />
      </Section>

      <Section
        title="Domains"
        note={removedDomains ? `${activeDomains} in use, ${removedDomains} removed by the customer. Their revoked proofs are kept as evidence.` : "Ownership proof per hostname"}
      >
        {domains.length === 0 ? (
          <Empty>No domain added yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-5 py-3">Hostname</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3">Proven by</th>
                  <th className="px-5 py-3">Verified</th>
                  <th className="px-5 py-3">Valid until</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {domains.map((domain) => {
                  if (isRemovedDomain(domain)) {
                    const removed = removal(domain.evidence);
                    return (
                      <tr key={domain.id} data-domain-removed={domain.id}>
                        <td className="px-5 py-3 font-medium text-slate-500">{domain.hostname}</td>
                        <td className="px-5 py-3">
                          <StatusChip tone="neutral">Removed</StatusChip>
                          <p className="mt-1 text-[11px] text-slate-500">
                            {removed.at ? `On ${utc(removed.at)}` : "Date not recorded"}
                            {removed.by ? ` by ${removed.by}` : ""}
                          </p>
                        </td>
                        <td className="px-5 py-3 text-slate-700">{removed.methodBefore ? `Before removal: ${methodLabel(removed.methodBefore)}` : "Nothing now"}</td>
                        <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">not verified</td>
                        <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">not set</td>
                      </tr>
                    );
                  }
                  return (
                    <tr key={domain.id}>
                      <td className="px-5 py-3 font-medium text-slate-900">{domain.hostname}</td>
                      <td className="px-5 py-3">
                        <StatusChip tone={domainTone(domain.status)}>{humanize(domain.status)}</StatusChip>
                      </td>
                      <td className="px-5 py-3 text-slate-700">{domain.status === "PENDING" ? "not yet" : methodLabel(domain.verifiedMethod || domain.method)}</td>
                      <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">{utc(domain.verifiedAt, "not verified")}</td>
                      <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">
                        {domain.expiresAt ? `${utcDate(domain.expiresAt)}${domain.expiresAt < now ? " (passed)" : ""}` : "not set"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section
        id="runs"
        title="Runs"
        note={user._count.runs > runs.length ? `Newest ${runs.length} of ${user._count.runs}` : "Status, money and delivery. No findings."}
        flash={query.run && (query.ok || query.error) ? <FlashFromParams params={query} ok={ok} error={error} inStep /> : null}
      >
        {runs.length === 0 ? (
          <Empty>No assessment yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-5 py-3">Target</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3">Budget</th>
                  <th className="px-5 py-3">Charged</th>
                  <th className="px-5 py-3">Window (UTC)</th>
                  <th className="px-5 py-3">Source</th>
                  <th className="px-5 py-3">Sealed report</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {runs.map((run) => {
                  const delivery = run.bundle?.deliveryCodes[0] || null;
                  const accessLog = run.bundle ? deliveryLog(run.bundle.deliveryCodes, now) : [];
                  // A report is released only for a run that ended with one, whatever was uploaded.
                  const released = runHasReport(run.status);
                  const withdrawal = withdrawals.get(`run:${run.id}`) || null;
                  return (
                    <tr key={run.id} className="align-top">
                      <td className="px-5 py-3">
                        <p className="font-medium text-slate-900">{run.host}</p>
                        <p className="mt-0.5 font-mono text-[11px] text-slate-400">{run.id}</p>
                        <p className="mt-0.5 text-xs text-slate-500">{humanize(run.tier)}</p>
                      </td>
                      <td className="px-5 py-3">
                        <StatusChip tone={runTone(run.status)}>{humanize(run.status)}</StatusChip>
                        {run.stopRequestedAt ? <p className="mt-1 text-[11px] text-slate-500">Stop ordered {utc(run.stopRequestedAt)}</p> : null}
                        {runHeld(run) ? (
                          <p className="mt-1 text-[11px] text-slate-500" data-run-held={run.id}>
                            On hold
                          </p>
                        ) : null}
                      </td>
                      <td className="px-5 py-3 text-slate-700">{formatEur(run.customerBudgetCents)}</td>
                      <td className="px-5 py-3 text-slate-700">{formatEur(run.chargedCents)}</td>
                      <td className="px-5 py-3 text-xs text-slate-500">
                        <p>Queued {utc(run.queuedAt)}</p>
                        <p>Started {utc(run.startedAt, "not yet")}</p>
                        <p>Finished {utc(run.finishedAt, "not yet")}</p>
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-500">
                        <p className="font-mono text-slate-700">{run.egressIp || "no address recorded"}</p>
                        <p>{run.worker?.name || "no worker"}</p>
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-500">
                        {run.bundle ? (
                          <>
                            <p className="text-slate-700">Sealed {utc(run.bundle.createdAt)}</p>
                            {delivery ? (
                              <p>
                                Code issued {utc(delivery.createdAt)}, {delivery.lockedAt ? "locked" : delivery.expiresAt < now ? "expired" : `valid until ${utc(delivery.expiresAt)}`},{" "}
                                {delivery.downloads} of {delivery.maxDownloads} unlocks used
                              </p>
                            ) : (
                              <p>No delivery code issued yet</p>
                            )}
                            {accessLog.length > 0 ? (
                              <details className="mt-2" data-access-log={run.id}>
                                <summary className={`cursor-pointer ${LINK}`}>Access log: {deliveryLogSummary(accessLog)}</summary>
                                <ol className="mt-2 max-w-72 space-y-1.5">
                                  {accessLog.map((line, index) => (
                                    <li key={index} data-access={line.kind}>
                                      <span className="block text-slate-700">{line.text}</span>
                                      <span className="block">
                                        {utc(line.at)}
                                        {line.ip ? ` from ${line.ip}` : ""}
                                      </span>
                                    </li>
                                  ))}
                                </ol>
                                <p className="mt-2 max-w-72 text-[11px] leading-4">
                                  Codes are removed some time after they expire or are replaced, and their lines go with them. A code or a link is never shown here.
                                </p>
                              </details>
                            ) : null}
                            {!released ? (
                              <p className="mt-2 max-w-60" data-report-held-back={run.id}>
                                This run did not end with a report, so the uploaded one is not released: the customer cannot open it and no code can be sent.
                              </p>
                            ) : run.review?.status === "waiting" ? (
                              <p className="mt-2 max-w-60" data-report-in-review={run.id}>
                                This Deep report waits for its expert review, so no code can be sent yet. It goes to the customer when the review is released in the{" "}
                                <Link className={LINK} href={`/admin/runs/${run.id}#review`}>
                                  run file
                                </Link>
                                .
                              </p>
                            ) : user.email && !can("delivery.reissue") ? (
                              <p className="mt-2 max-w-60" data-role-note>
                                A new code can be sent by the Ops role or higher.
                              </p>
                            ) : user.email ? (
                              <div className="mt-2" data-reissue={run.id}>
                                <details>
                                  <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-2.5 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>Send a new code</summary>
                                  <form action={reissueDeliveryAction} className="mt-2 w-60 rounded-[2px] border border-slate-200 p-3">
                                    <input type="hidden" name="runId" value={run.id} />
                                    <label className="flex items-start gap-2 text-xs leading-5 text-slate-600">
                                      <input type="checkbox" name="confirm" required className="mt-0.5" />
                                      <span>
                                        Mail a new code for {run.host} to {user.email}. The current code stops working.
                                      </span>
                                    </label>
                                    <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
                                      Send
                                    </button>
                                  </form>
                                </details>
                                <p className="mt-1.5 max-w-60 text-[11px] leading-4 text-slate-500">It goes to the account address only. You never see the code or the link.</p>
                              </div>
                            ) : (
                              <p className="mt-2">This account has no address, so a new code cannot be mailed.</p>
                            )}
                          </>
                        ) : withdrawal ? (
                          <p className="max-w-60" data-report-withdrawn={run.id}>
                            <span className="block text-slate-700">Report withdrawn {utc(withdrawal.createdAt)}</span>
                            By {withdrawal.actor}. The codes, the sealed file and its record are gone.{" "}
                            <Link className={LINK} href={hrefWith("/admin/audit", { action: "report.withdraw", target: `run:${run.id}` })}>
                              Why
                            </Link>
                          </p>
                        ) : (
                          <p>No sealed report</p>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Payments" note={user._count.payments > payments.length ? `Newest ${payments.length}` : undefined}>
          {payments.length === 0 ? (
            <Empty>No payment yet.</Empty>
          ) : (
            <div className="divide-y divide-slate-100">
              {payments.map((payment) => {
                const invoice = invoices.get(payment.id) ?? null;
                return (
                <div key={payment.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900">{formatEur(payment.amountCents)}</p>
                    <p className="text-xs text-slate-500">
                      {payment.provider}, {utc(payment.createdAt)}
                    </p>
                    {invoice ? (
                      <div className="mt-1 text-xs leading-5 text-slate-500" data-invoice={invoice.number}>
                        <p>
                          Invoice <span className="font-mono text-slate-700">{invoice.number}</span>: {describeTax(invoice)}, {formatEur(invoice.totalCents)} charged.{" "}
                          {invoice.pdfUrl ? (
                            <a className={LINK} href={invoice.pdfUrl} target="_blank" rel="noopener noreferrer" aria-label={`PDF of invoice ${invoice.number}`}>
                              PDF
                            </a>
                          ) : null}
                        </p>
                        {invoice.creditNotes.map((note) => (
                          <p key={note.id} data-credit-note={note.number}>
                            Credit note <span className="font-mono text-slate-700">{note.number}</span>: {formatEur(note.refundCents)} back to the card.{" "}
                            {note.pdfUrl ? (
                              <a className={LINK} href={note.pdfUrl} target="_blank" rel="noopener noreferrer" aria-label={`PDF of credit note ${note.number}`}>
                                PDF
                              </a>
                            ) : null}
                          </p>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <StatusChip tone={payment.status === "PAID" ? "good" : payment.status === "PENDING" ? "wait" : payment.status === "FAILED" ? "bad" : "neutral"}>
                    {humanize(payment.status)}
                  </StatusChip>
                </div>
                );
              })}
            </div>
          )}
        </Section>

        <Section title="Ledger" note="Newest 20 entries">
          {ledger.length === 0 ? (
            <Empty>No ledger entry yet.</Empty>
          ) : (
            <div className="divide-y divide-slate-100">
              {ledger.map((entry) => (
                <div key={entry.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                  <div>
                    <p className="font-medium text-slate-900">{humanize(entry.kind)}</p>
                    <p className="text-xs text-slate-500">
                      {utc(entry.createdAt)}
                      {entry.runId ? <span className="font-mono"> run {entry.runId}</span> : null}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-slate-900">
                      {entry.amountCents >= 0 ? "+" : ""}
                      {formatEur(entry.amountCents)}
                    </p>
                    <p className="text-xs text-slate-500">available after {formatEur(entry.balanceAfterCents)}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Section>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Credit" note="Lots with balance left">
          {lots.length === 0 ? (
            <Empty>No credit lot with balance.</Empty>
          ) : (
            <div className="divide-y divide-slate-100">
              {lots.map((lot) => (
                <div key={lot.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                  <div>
                    <p className="font-medium text-slate-900">{formatEur(lot.remainingCents)} left</p>
                    <p className="text-xs text-slate-500">
                      of {formatEur(lot.cents)}, {lot.source}
                    </p>
                  </div>
                  <p className="text-xs text-slate-500">
                    expires {utcDate(lot.expiresAt)}
                    {lot.expiresAt < now ? " (passed)" : ""}
                  </p>
                </div>
              ))}
            </div>
          )}
        </Section>

        <Section title="Holds and abuse tickets">
          {openHolds.length === 0 && pastHolds.length === 0 && tickets.length === 0 ? (
            <Empty>No hold and no abuse ticket for this account.</Empty>
          ) : (
            <div className="divide-y divide-slate-100">
              {[...openHolds, ...pastHolds].map((hold) => (
                <div key={hold.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="break-words font-medium text-slate-900">Hold: {hold.reason}</p>
                    <p className="text-xs text-slate-500">
                      {hold.host ? `host ${hold.host}` : hold.runId ? `run ${hold.runId}` : "whole account"}, placed {utc(hold.createdAt)}
                      {hold.createdBy ? ` by ${hold.createdBy}` : ""}
                      {hold.clearedAt ? `, decided ${utc(hold.clearedAt)}${hold.clearedBy ? ` by ${hold.clearedBy}` : ""}` : ""}
                    </p>
                  </div>
                  <StatusChip tone={hold.status === "open" ? "wait" : "neutral"}>{humanize(hold.status)}</StatusChip>
                </div>
              ))}
              {tickets.map((ticket) => (
                <div key={ticket.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                  <div>
                    <Link className="font-medium text-slate-900 hover:text-blue-700" href={`/admin/abuse/${ticket.id}`}>
                      Ticket {ticket.reference}
                    </Link>
                    <p className="text-xs text-slate-500">
                      {ticket.target || "no target"}, received {utc(ticket.receivedAt)}
                    </p>
                  </div>
                  <StatusChip tone={ticket.status === "closed" ? "neutral" : "wait"}>{humanize(ticket.status)}</StatusChip>
                </div>
              ))}
            </div>
          )}
        </Section>
      </div>

      <Section
        id="notifications"
        title="Notifications"
        note={noticeTotal === 0 ? "What the portal told this customer" : `${noticeTotal} in total, ${noticeUnread} unread`}
      >
        {notices.length === 0 ? (
          <Empty>The portal has not told this customer anything yet.</Empty>
        ) : (
          <div className="divide-y divide-slate-100" data-notifications={noticeTotal} data-unread={noticeUnread}>
            {notices.map((notice) => (
              <div key={notice.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm" data-notice-kind={notice.kind}>
                <div className="min-w-0">
                  <p className="break-words font-medium text-slate-900">{notice.title}</p>
                  <p className="text-xs text-slate-500">
                    {humanize(notice.kind)}, {utc(notice.createdAt)}
                  </p>
                </div>
                <StatusChip tone={notice.readAt ? "neutral" : "wait"}>{notice.readAt ? `Read ${utc(notice.readAt)}` : "Unread"}</StatusChip>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title="Recent activity" note="From the audit log">
        {trail.length === 0 ? (
          <Empty>No audit row for this account yet.</Empty>
        ) : (
          <div className="divide-y divide-slate-100">
            {trail.map((entry) => (
              <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-xs">
                <span className="font-medium text-slate-900">{entry.action}</span>
                <span className="text-slate-500">
                  {entry.actor}, {utc(entry.createdAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>

      <p className={`mt-6 ${LABEL} text-slate-400`}>
        The sealed report opens only with the customer&apos;s passphrase. This page shows no findings and no report content.
      </p>
    </div>
  );
}
