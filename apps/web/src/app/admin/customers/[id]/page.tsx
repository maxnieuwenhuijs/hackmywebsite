import Link from "next/link";
import { notFound } from "next/navigation";
import { deletionState, deletionsFor } from "@/lib/account-deletion";
import { COOLING_OFF_DAYS } from "@/lib/account-deletion-core";
import { STAFF_VIEW_ACTIONS, recordStaffView, requireAdmin, staffCan, staffRoleOf } from "@/lib/authz";
import { isOpenRun } from "@/lib/abuse";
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
import { getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { codeLabel, codeMessages, maybeT, rich } from "@/components/admin/i18n";
import { deliveryLog, deliveryLogSummary } from "@/components/admin/delivery-log";
import { CARD, FIELD_LABEL, FlashFromParams, HelpLine, INPUT, LABEL, LINK, PageHeader, Stat, StatusChip, TABLE_HEAD, domainTone, duration, hrefWith, humanize, runTone, utc, utcDate } from "@/components/admin/ui";
import { bareHost, holdCovers, holdsCoveringCustomer } from "../../abuse/containment";
import { reissueDeliveryAction, resetSecondFactorAction } from "../actions";
import { SignInAddress, addressMessages } from "./sign-in-address";
import { Deletion, deletionMessages } from "./deletion";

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
const LEDGER_ROWS = 20;
const VIEW_ACTIONS: string[] = Object.values(STAFF_VIEW_ACTIONS);

// The ?ok= and ?error= codes of this page (the sections for the sign-in address and the deletion have their own).
const OK_CODES = ["reissue-sent", "reissue-pending", "reissue-unknown"] as const;
const ERROR_CODES = ["confirm", "reissue-missing", "reissue-review", "reissue-suppressed", "reissue-failed", "reissue-no-address"] as const;
const FACTOR_OK_CODES = ["2fa-reset"] as const;
const FACTOR_ERROR_CODES = ["2fa-self", "2fa-reason", "2fa-confirm", "2fa-none"] as const;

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

/** How ownership of a domain was proven, in words. An unknown method shows as stored. */
function proofMethod(te: Translate, tc: Translate, method: string | null | undefined): string {
  if (!method) return tc("notRecorded");
  return maybeT(te, `abuseMethod.${method.toLowerCase()}`) ?? method;
}

export default async function AdminCustomerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; error?: string; run?: string }>;
}) {
  const admin = await requireAdmin();
  const t = await getT("admin.customer");
  const tc = await getT("admin.common");
  const te = await getT("admin.enums");
  const th = await getT("admin.holdCovers");
  const tdl = await getT("admin.deliveryLog");
  const ttax = await getT("tax");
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
      take: LEDGER_ROWS,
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
  const report = flashRun ? t("report.of", { host: flashRun.host }) : t("report.any");
  const ok = codeMessages(t, "ok", OK_CODES, { report });
  const error = codeMessages(t, "error", ERROR_CODES, { report });

  // The second factor section: staff accounts of every role, and any account that still has one.
  const staffRole = staffRoleOf(user.email);
  const staffAccount = user.role !== "USER" || staffRole !== null;
  const ownAccount = admin.userId === user.id;
  // Every role reads this page; the forms follow the role (S3d).
  const can = staffCan(admin.role);
  const factorFlash = Boolean(query.ok?.startsWith("2fa-") || query.error?.startsWith("2fa-"));
  const factorEmail = user.email || t("factor.thisAccount");
  const factorOk = codeMessages(t, "factor.ok", FACTOR_OK_CODES, { email: factorEmail });
  const factorError = codeMessages(t, "factor.error", FACTOR_ERROR_CODES);
  const addressFlash = Boolean(query.ok?.startsWith("email-") || query.error?.startsWith("email-"));
  const deletionFlash = Boolean(query.ok?.startsWith("deletion-") || query.error?.startsWith("deletion-"));
  const address = addressFlash ? await addressMessages() : null;
  const deletion = deletionFlash ? await deletionMessages() : null;

  const eyebrow =
    user.status === "DELETED"
      ? t("eyebrow.deleted")
      : staffAccount
        ? staffRole
          ? t("eyebrow.staffRole", { role: STAFF_ROLE_LABELS[staffRole] })
          : t("eyebrow.staff")
        : t("eyebrow.customer");
  const idSpan = <span className="font-mono text-xs">{user.id}</span>;

  return (
    <div>
      <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900" href="/admin/customers">
        <Icon name="arrow_back" size={15} />
        {t("back")}
      </Link>
      <div className="mt-3">
        <PageHeader
          eyebrow={eyebrow}
          title={user.email || (user.status === "DELETED" ? t("titleDeleted", { date: utcDate(user.deletedAt, tc("notSet")) }) : t("titleNoAddress"))}
          lead={
            user.name
              ? rich(t, "leadNamed", { name: user.name, date: utcDate(user.createdAt), id: idSpan })
              : rich(t, "lead", { date: utcDate(user.createdAt), id: idSpan })
          }
        >
          {openHolds.length > 0 ? <StatusChip tone="wait">{t("chip.underHold")}</StatusChip> : null}
          {user.status === "DELETE_REQUESTED" && deletions.open ? (
            <StatusChip tone="wait">{t("chip.deletionOn", { date: deletions.open.scheduledFor.toISOString().slice(0, 10) })}</StatusChip>
          ) : null}
          <Link className={`${LINK} text-sm`} href={hrefWith("/admin/audit", { customer: user.id })}>
            {t("auditTrail")}
          </Link>
        </PageHeader>
      </div>

      <dl className="mt-4 grid gap-x-8 gap-y-2 text-xs leading-5 text-slate-500 sm:grid-cols-2">
        <div data-last-sign-in={lastSignIn ? lastSignIn.createdAt.toISOString() : "none"}>
          <dt className="inline font-medium text-slate-700">
            <Icon name="login" size={15} className="mr-1 align-[-3px] text-slate-400" />
            {t("signIn.label")}{" "}
          </dt>
          <dd className="inline">
            {lastSignIn ? (
              <>
                {lastSignIn.ip ? t("signIn.at", { date: utc(lastSignIn.createdAt), ip: lastSignIn.ip }) : t("signIn.atNoIp", { date: utc(lastSignIn.createdAt) })}
                <span className="block break-words">{lastSignIn.userAgent ? t("signIn.browser", { agent: lastSignIn.userAgent }) : t("signIn.noBrowser")}</span>
              </>
            ) : (
              tc("notRecorded")
            )}
          </dd>
        </div>
        <div data-staff-views={viewCount}>
          <dt className="inline font-medium text-slate-700">
            <Icon name="visibility" size={15} className="mr-1 align-[-3px] text-slate-400" />
            {t("views.label")}{" "}
          </dt>
          <dd className="inline">
            {lastView
              ? t("views.countLast", { count: viewCount, days: VIEWS_WINDOW_DAYS, actor: lastView.actor, date: utc(lastView.createdAt) })
              : t("views.count", { count: viewCount, days: VIEWS_WINDOW_DAYS })}{" "}
            <Link className={LINK} href={hrefWith("/admin/audit", { action: STAFF_VIEW_ACTIONS.customer, target: `user:${user.id}` })}>
              {t("views.who")}
            </Link>
          </dd>
        </div>
      </dl>

      {openHolds.length > 0 ? (
        <section className={`mt-6 ${CARD} p-5`} data-under-hold={accountHeld ? "account" : "partly"}>
          <p className="flex items-center gap-2 text-sm font-medium text-slate-900">
            <Icon name="pause_circle" size={18} className="shrink-0 text-amber-600" />
            {accountHeld ? t("holds.account") : t("holds.partly", { count: openHolds.length })}
          </p>
          <HelpLine className="mt-1">{t("holds.note")}</HelpLine>
          <ul className="mt-3 space-y-3">
            {openHolds.map((hold) => (
              <li key={hold.id} className="text-sm" data-hold={hold.id}>
                <p className="break-words text-slate-900">{holdCovers(th, hold)}</p>
                <p className="mt-0.5 break-words text-xs leading-5 text-slate-500">
                  {t("holds.reason", { reason: hold.reason })}
                  <br />
                  {t("holds.placed", { date: utc(hold.createdAt), who: hold.createdBy || tc("unknown"), duration: duration(now.getTime() - hold.createdAt.getTime(), tc) })}{" "}
                  {hold.ticketId && hold.ticketReference ? (
                    <Link className={LINK} href={`/admin/abuse/${hold.ticketId}`}>
                      {t("ticket", { reference: hold.ticketReference })}
                    </Link>
                  ) : null}
                </p>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs">
            <Link className={LINK} href="/admin/abuse/holds">
              {t("holds.decide")}
            </Link>
          </p>
        </section>
      ) : null}

      <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          id="Available"
          label={t("stat.available")}
          value={formatEur(Math.max(0, balance - held))}
          note={t("stat.availableNote", { balance: formatEur(balance), held: formatEur(held) })}
          icon="account_balance_wallet"
        />
        <Stat
          id="Runs"
          label={t("stat.runs")}
          value={user._count.runs}
          note={removedDomains ? t("stat.domainsRemoved", { count: activeDomains, removed: removedDomains }) : t("stat.domains", { count: activeDomains })}
          icon="radar"
        />
        <Stat
          id="Report key"
          label={t("stat.reportKey")}
          value={activeKey ? t("stat.keySet") : t("stat.keyNotSet")}
          note={
            activeKey
              ? keys.length > 1
                ? t("stat.keySinceRetired", { date: utcDate(activeKey.createdAt), count: keys.length - 1 })
                : t("stat.keySince", { date: utcDate(activeKey.createdAt) })
              : t("stat.keyNone")
          }
          icon="key"
        />
        <Stat
          id="Holds"
          label={t("stat.holds")}
          value={openHolds.length}
          note={openHolds.length ? t("stat.holdsWaiting") : t("stat.holdsNone")}
          icon="front_hand"
        />
      </div>

      {query.run || factorFlash || addressFlash || deletionFlash ? null : <FlashFromParams params={query} ok={ok} error={error} />}

      {staffAccount || factor ? (
        <Section
          id="second-factor"
          title={t("factor.title")}
          note={t("factor.note")}
          flash={factorFlash ? <FlashFromParams params={query} ok={factorOk} error={factorError} inStep /> : null}
        >
          <div className="px-5 py-4" data-second-factor={factor ? "on" : "off"} data-recovery-left={factor ? factor.recoveryCodesLeft : undefined}>
            {factor ? (
              <>
                <p className="flex flex-wrap items-center gap-2 text-sm text-slate-900">
                  <StatusChip tone="good">{t("factor.on")}</StatusChip>
                  <span>{t("factor.setUp", { date: utc(factor.setUpAt) })}</span>
                </p>
                <p className="mt-2 text-xs leading-5 text-slate-500">
                  {t("factor.codes", { left: factor.recoveryCodesLeft, count: RECOVERY_CODE_COUNT, date: utc(factor.lastUsedAt, t("factor.never")) })}
                </p>
                {factor.lockedUntil ? (
                  <p className="mt-1 text-xs leading-5 text-slate-500" data-second-factor-locked>
                    {t("factor.locked", { count: MAX_WRONG_CODES, date: utc(factor.lockedUntil) })}
                  </p>
                ) : null}
              </>
            ) : (
              <p className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
                <StatusChip tone="wait">{t("factor.notSetUp")}</StatusChip>
                <span>{t("factor.closed")}</span>
              </p>
            )}
            {ownAccount ? (
              <p className="mt-3 flex items-start gap-1.5 text-xs leading-5 text-slate-500" data-own-account>
                <Icon name="person" size={15} className="mt-0.5 shrink-0 text-slate-400" />
                <span>{t("factor.own")}</span>
              </p>
            ) : factor && !can("staff.2fa.reset") ? (
              <p className="mt-3 flex items-start gap-1.5 text-xs leading-5 text-slate-500" data-role-note>
                <Icon name="lock" size={15} className="mt-0.5 shrink-0 text-slate-400" />
                <span>{t("factor.roleNote")}</span>
              </p>
            ) : factor ? (
              <details className="mt-4" data-reset-second-factor>
                <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-3 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>{t("factor.reset")}</summary>
                <form action={resetSecondFactorAction} className="mt-3 max-w-md rounded-[2px] border border-slate-200 p-4">
                  <input type="hidden" name="userId" value={user.id} />
                  <label className={FIELD_LABEL} htmlFor="second-factor-reason">
                    {tc("reason")}
                  </label>
                  <textarea
                    id="second-factor-reason"
                    name="reason"
                    required
                    minLength={10}
                    maxLength={500}
                    rows={2}
                    placeholder={t("factor.reasonHint")}
                    className={`mt-1.5 ${INPUT}`}
                  />
                  <label className="mt-3 flex items-start gap-2 text-xs leading-5 text-slate-600">
                    <input type="checkbox" name="confirm" required className="mt-0.5" />
                    <span>{t("factor.confirm", { email: factorEmail })}</span>
                  </label>
                  <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
                    {t("factor.reset")}
                  </button>
                </form>
                <HelpLine icon="call" className="mt-1.5 max-w-md">
                  {t("factor.check")}
                </HelpLine>
              </details>
            ) : null}
            <p className="mt-3 text-xs">
              <Link className={LINK} href={hrefWith("/admin/audit", { action: "staff.2fa", target: `user:${user.id}` })}>
                {t("factor.history")}
              </Link>
            </p>
          </div>
        </Section>
      ) : null}

      <Section
        id="sign-in-address"
        title={t("address.title")}
        note={t("address.note")}
        flash={address ? <FlashFromParams params={query} ok={address.ok} error={address.error} inStep /> : null}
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
        title={t("deletion.title")}
        note={t("deletion.note", { days: COOLING_OFF_DAYS })}
        flash={deletion ? <FlashFromParams params={query} ok={deletion.ok} error={deletion.error} inStep /> : null}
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
        title={t("domains.title")}
        note={removedDomains ? t("domains.noteRemoved", { active: activeDomains, removed: removedDomains }) : t("domains.note")}
      >
        {domains.length === 0 ? (
          <Empty>{t("domains.empty")}</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-5 py-3">{t("domains.head.hostname")}</th>
                  <th className="px-5 py-3">{t("domains.head.status")}</th>
                  <th className="px-5 py-3">{t("domains.head.provenBy")}</th>
                  <th className="px-5 py-3">{t("domains.head.verified")}</th>
                  <th className="px-5 py-3">{t("domains.head.validUntil")}</th>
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
                          <StatusChip tone="neutral">{t("domains.removed")}</StatusChip>
                          <p className="mt-1 text-[11px] text-slate-500">
                            {removed.at ? t("domains.removedOn", { date: utc(removed.at) }) : t("domains.removedNoDate")}
                            {removed.by ? ` ${t("domains.removedBy", { who: removed.by })}` : ""}
                          </p>
                        </td>
                        <td className="px-5 py-3 text-slate-700">
                          {removed.methodBefore ? t("domains.before", { method: proofMethod(te, tc, removed.methodBefore) }) : t("domains.nothingNow")}
                        </td>
                        <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">{t("domains.notVerified")}</td>
                        <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">{tc("notSet")}</td>
                      </tr>
                    );
                  }
                  return (
                    <tr key={domain.id}>
                      <td className="px-5 py-3 font-medium text-slate-900">{domain.hostname}</td>
                      <td className="px-5 py-3">
                        <StatusChip tone={domainTone(domain.status)}>{codeLabel(te, "domainStatus", domain.status)}</StatusChip>
                      </td>
                      <td className="px-5 py-3 text-slate-700">{domain.status === "PENDING" ? t("notYet") : proofMethod(te, tc, domain.verifiedMethod || domain.method)}</td>
                      <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">{utc(domain.verifiedAt, t("domains.notVerified"))}</td>
                      <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">
                        {domain.expiresAt
                          ? domain.expiresAt < now
                            ? t("passed", { date: utcDate(domain.expiresAt) })
                            : utcDate(domain.expiresAt)
                          : tc("notSet")}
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
        title={t("runs.title")}
        note={user._count.runs > runs.length ? t("runs.newest", { shown: runs.length, total: user._count.runs }) : t("runs.note")}
        flash={query.run && (query.ok || query.error) ? <FlashFromParams params={query} ok={ok} error={error} inStep /> : null}
      >
        {runs.length === 0 ? (
          <Empty>{t("runs.empty")}</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-5 py-3">{t("runs.head.target")}</th>
                  <th className="px-5 py-3">{t("runs.head.status")}</th>
                  <th className="px-5 py-3">{t("runs.head.budget")}</th>
                  <th className="px-5 py-3">{t("runs.head.charged")}</th>
                  <th className="px-5 py-3">{t("runs.head.window")}</th>
                  <th className="px-5 py-3">{t("runs.head.source")}</th>
                  <th className="px-5 py-3">{t("runs.head.report")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {runs.map((run) => {
                  const delivery = run.bundle?.deliveryCodes[0] || null;
                  const accessLog = run.bundle ? deliveryLog(run.bundle.deliveryCodes, now, tdl) : [];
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
                        <StatusChip tone={runTone(run.status)}>{codeLabel(te, "runStatus", run.status)}</StatusChip>
                        {run.stopRequestedAt ? <p className="mt-1 text-[11px] text-slate-500">{t("runs.stopOrdered", { date: utc(run.stopRequestedAt) })}</p> : null}
                        {runHeld(run) ? (
                          <p className="mt-1 text-[11px] text-slate-500" data-run-held={run.id}>
                            {t("runs.onHold")}
                          </p>
                        ) : null}
                      </td>
                      <td className="px-5 py-3 text-slate-700">{formatEur(run.customerBudgetCents)}</td>
                      <td className="px-5 py-3 text-slate-700">{formatEur(run.chargedCents)}</td>
                      <td className="px-5 py-3 text-xs text-slate-500">
                        <p>{t("runs.queued", { date: utc(run.queuedAt, tc("notSet")) })}</p>
                        <p>{t("runs.started", { date: utc(run.startedAt, t("notYet")) })}</p>
                        <p>{t("runs.finished", { date: utc(run.finishedAt, t("notYet")) })}</p>
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-500">
                        <p className="font-mono text-slate-700">{run.egressIp || t("runs.noEgress")}</p>
                        <p>{run.worker?.name || t("runs.noWorker")}</p>
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-500">
                        {run.bundle ? (
                          <>
                            <p className="text-slate-700">{t("runs.sealed", { date: utc(run.bundle.createdAt) })}</p>
                            {delivery ? (
                              <p>
                                {t("runs.code", {
                                  date: utc(delivery.createdAt),
                                  state: delivery.lockedAt
                                    ? t("runs.codeLocked")
                                    : delivery.expiresAt < now
                                      ? t("runs.codeExpired")
                                      : t("runs.codeValid", { date: utc(delivery.expiresAt) }),
                                  used: delivery.downloads,
                                  max: delivery.maxDownloads,
                                })}
                              </p>
                            ) : (
                              <p>{t("runs.noCode")}</p>
                            )}
                            {accessLog.length > 0 ? (
                              <details className="mt-2" data-access-log={run.id}>
                                <summary className={`cursor-pointer ${LINK}`}>{t("runs.accessLog", { summary: deliveryLogSummary(accessLog, tdl) })}</summary>
                                <ol className="mt-2 max-w-72 space-y-1.5">
                                  {accessLog.map((line, index) => (
                                    <li key={index} data-access={line.kind}>
                                      <span className="block text-slate-700">{line.text}</span>
                                      <span className="block">
                                        {utc(line.at)}
                                        {line.ip ? ` ${t("from", { ip: line.ip })}` : ""}
                                      </span>
                                    </li>
                                  ))}
                                </ol>
                                <p className="mt-2 max-w-72 text-[11px] leading-4">{t("runs.accessNote")}</p>
                              </details>
                            ) : null}
                            {!released ? (
                              <p className="mt-2 max-w-60" data-report-held-back={run.id}>
                                {t("runs.heldBack")}
                              </p>
                            ) : run.review?.status === "waiting" ? (
                              <p className="mt-2 max-w-60" data-report-in-review={run.id}>
                                {rich(t, "runs.inReview", {
                                  link: (
                                    <Link className={LINK} href={`/admin/runs/${run.id}#review`}>
                                      {t("runs.runFile")}
                                    </Link>
                                  ),
                                })}
                              </p>
                            ) : user.email && !can("delivery.reissue") ? (
                              <p className="mt-2 flex max-w-60 items-start gap-1.5" data-role-note>
                                <Icon name="lock" size={15} className="mt-0.5 shrink-0 text-slate-400" />
                                <span>{t("runs.roleNote")}</span>
                              </p>
                            ) : user.email ? (
                              <div className="mt-2" data-reissue={run.id}>
                                <details>
                                  <summary className={`${BTN_SECONDARY} cursor-pointer list-none px-2.5 py-1.5 text-xs [&::-webkit-details-marker]:hidden`}>{t("runs.reissue")}</summary>
                                  <form action={reissueDeliveryAction} className="mt-2 w-60 rounded-[2px] border border-slate-200 p-3">
                                    <input type="hidden" name="runId" value={run.id} />
                                    <label className="flex items-start gap-2 text-xs leading-5 text-slate-600">
                                      <input type="checkbox" name="confirm" required className="mt-0.5" />
                                      <span>{t("runs.reissueConfirm", { host: run.host, email: user.email })}</span>
                                    </label>
                                    <button type="submit" className={`${BTN_PRIMARY} mt-3 px-3 py-1.5 text-xs`}>
                                      {t("runs.send")}
                                    </button>
                                  </form>
                                </details>
                                <HelpLine icon="mail" className="mt-1.5 max-w-60">
                                  {t("runs.reissueHelp")}
                                </HelpLine>
                              </div>
                            ) : (
                              <p className="mt-2">{t("runs.noAddress")}</p>
                            )}
                          </>
                        ) : withdrawal ? (
                          <p className="max-w-60" data-report-withdrawn={run.id}>
                            <span className="block text-slate-700">{t("runs.withdrawn", { date: utc(withdrawal.createdAt) })}</span>
                            {t("runs.withdrawnBy", { actor: withdrawal.actor })}{" "}
                            <Link className={LINK} href={hrefWith("/admin/audit", { action: "report.withdraw", target: `run:${run.id}` })}>
                              {t("runs.why")}
                            </Link>
                          </p>
                        ) : (
                          <p>{t("runs.noReport")}</p>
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
        <Section title={t("payments.title")} note={user._count.payments > payments.length ? t("payments.newest", { count: payments.length }) : undefined}>
          {payments.length === 0 ? (
            <Empty>{t("payments.empty")}</Empty>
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
                          {rich(t, "payments.invoice", {
                            number: <span className="font-mono text-slate-700">{invoice.number}</span>,
                            tax: describeTax(invoice, { t: ttax, eur: formatEur }),
                            total: formatEur(invoice.totalCents),
                          })}{" "}
                          {invoice.pdfUrl ? (
                            <a className={LINK} href={invoice.pdfUrl} target="_blank" rel="noopener noreferrer" aria-label={t("payments.invoicePdf", { number: invoice.number })}>
                              {t("payments.pdf")}
                            </a>
                          ) : null}
                        </p>
                        {invoice.creditNotes.map((note) => (
                          <p key={note.id} data-credit-note={note.number}>
                            {rich(t, "payments.creditNote", {
                              number: <span className="font-mono text-slate-700">{note.number}</span>,
                              amount: formatEur(note.refundCents),
                            })}{" "}
                            {note.pdfUrl ? (
                              <a className={LINK} href={note.pdfUrl} target="_blank" rel="noopener noreferrer" aria-label={t("payments.creditNotePdf", { number: note.number })}>
                                {t("payments.pdf")}
                              </a>
                            ) : null}
                          </p>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <StatusChip tone={payment.status === "PAID" ? "good" : payment.status === "PENDING" ? "wait" : payment.status === "FAILED" ? "bad" : "neutral"}>
                    {codeLabel(t, "paymentStatus", payment.status)}
                  </StatusChip>
                </div>
                );
              })}
            </div>
          )}
        </Section>

        <Section title={t("ledger.title")} note={t("ledger.note", { count: LEDGER_ROWS })}>
          {ledger.length === 0 ? (
            <Empty>{t("ledger.empty")}</Empty>
          ) : (
            <div className="divide-y divide-slate-100">
              {ledger.map((entry) => (
                <div key={entry.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                  <div>
                    <p className="font-medium text-slate-900">{codeLabel(t, "ledgerKind", entry.kind)}</p>
                    <p className="text-xs text-slate-500">
                      {utc(entry.createdAt)}
                      {entry.runId ? <span className="font-mono"> {t("ledger.run", { id: entry.runId })}</span> : null}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-slate-900">
                      {entry.amountCents >= 0 ? "+" : ""}
                      {formatEur(entry.amountCents)}
                    </p>
                    <p className="text-xs text-slate-500">{t("ledger.after", { amount: formatEur(entry.balanceAfterCents) })}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Section>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title={t("credit.title")} note={t("credit.note")}>
          {lots.length === 0 ? (
            <Empty>{t("credit.empty")}</Empty>
          ) : (
            <div className="divide-y divide-slate-100">
              {lots.map((lot) => (
                <div key={lot.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                  <div>
                    <p className="font-medium text-slate-900">{t("credit.left", { amount: formatEur(lot.remainingCents) })}</p>
                    <p className="text-xs text-slate-500">
                      {t("credit.of", { amount: formatEur(lot.cents), source: maybeT(t, `lotSource.${lot.source}`) ?? lot.source })}
                    </p>
                  </div>
                  <p className="text-xs text-slate-500">
                    {lot.expiresAt < now ? t("credit.expiresPassed", { date: utcDate(lot.expiresAt) }) : t("credit.expires", { date: utcDate(lot.expiresAt) })}
                  </p>
                </div>
              ))}
            </div>
          )}
        </Section>

        <Section title={t("abuse.title")}>
          {openHolds.length === 0 && pastHolds.length === 0 && tickets.length === 0 ? (
            <Empty>{t("abuse.empty")}</Empty>
          ) : (
            <div className="divide-y divide-slate-100">
              {[...openHolds, ...pastHolds].map((hold) => (
                <div key={hold.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="break-words font-medium text-slate-900">{t("abuse.hold", { reason: hold.reason })}</p>
                    <p className="text-xs text-slate-500">
                      {t("abuse.placed", {
                        scope: hold.host ? t("abuse.scopeHost", { host: hold.host }) : hold.runId ? t("abuse.scopeRun", { id: hold.runId }) : t("abuse.scopeAccount"),
                        date: utc(hold.createdAt),
                      })}
                      {hold.createdBy ? ` ${t("abuse.by", { who: hold.createdBy })}` : ""}
                      {hold.clearedAt ? `, ${t("abuse.decided", { date: utc(hold.clearedAt) })}${hold.clearedBy ? ` ${t("abuse.by", { who: hold.clearedBy })}` : ""}` : ""}
                    </p>
                  </div>
                  <StatusChip tone={hold.status === "open" ? "wait" : "neutral"}>{codeLabel(t, "holdStatus", hold.status)}</StatusChip>
                </div>
              ))}
              {tickets.map((ticket) => (
                <div key={ticket.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                  <div>
                    <Link className="font-medium text-slate-900 hover:text-blue-700" href={`/admin/abuse/${ticket.id}`}>
                      {t("ticket", { reference: ticket.reference })}
                    </Link>
                    <p className="text-xs text-slate-500">{t("abuse.received", { target: ticket.target || t("abuse.noTarget"), date: utc(ticket.receivedAt) })}</p>
                  </div>
                  <StatusChip tone={ticket.status === "closed" ? "neutral" : "wait"}>{codeLabel(t, "ticketStatus", ticket.status)}</StatusChip>
                </div>
              ))}
            </div>
          )}
        </Section>
      </div>

      <Section
        id="notifications"
        title={t("notices.title")}
        note={noticeTotal === 0 ? t("notices.noteEmpty") : t("notices.note", { total: noticeTotal, unread: noticeUnread })}
      >
        {notices.length === 0 ? (
          <Empty>{t("notices.empty")}</Empty>
        ) : (
          <div className="divide-y divide-slate-100" data-notifications={noticeTotal} data-unread={noticeUnread}>
            {notices.map((notice) => (
              <div key={notice.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm" data-notice-kind={notice.kind}>
                <div className="min-w-0">
                  {/* The title as it was stored for the customer (English for older rows). */}
                  <p className="break-words font-medium text-slate-900">{notice.title}</p>
                  <p className="text-xs text-slate-500">
                    {codeLabel(t, "noticeKind", notice.kind)}, {utc(notice.createdAt)}
                  </p>
                </div>
                <StatusChip tone={notice.readAt ? "neutral" : "wait"}>{notice.readAt ? t("notices.read", { date: utc(notice.readAt) }) : t("notices.unread")}</StatusChip>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title={t("activity.title")} note={t("activity.note")}>
        {trail.length === 0 ? (
          <Empty>{t("activity.empty")}</Empty>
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

      <p className={`mt-6 ${LABEL} text-slate-400`}>{t("footer")}</p>
    </div>
  );
}
