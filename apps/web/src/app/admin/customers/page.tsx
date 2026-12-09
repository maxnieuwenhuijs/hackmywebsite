import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { openDeletions } from "@/lib/account-deletion";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { readyEmailChanges } from "@/lib/email-change";
import { formatEur } from "@/lib/pricing";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { isRemovedDomain } from "@/lib/verification";
import { Icon } from "@/components/icon";
import { getT } from "@/i18n/server";
import { codeMessages } from "@/components/admin/i18n";
import { CARD, EmptyState, FIELD_LABEL, FlashFromParams, HelpLine, INPUT, LEAD, PageHeader, Pager, StatusChip, TABLE_HEAD, hrefWith, pageFrom, utcDate } from "@/components/admin/ui";
import { accountsUnderHold } from "../abuse/containment";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

const ERROR_CODES = ["run"] as const;

export default async function AdminCustomersPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string; error?: string }> }) {
  await requireAdmin();
  const t = await getT("admin.customers");
  const tc = await getT("admin.common");
  const params = await searchParams;
  const q = (params.q || "").trim().slice(0, 190);
  const page = pageFrom(params.page);

  // One box finds an account by its address or name, by one of its domains, or by a run id.
  const where: Prisma.UserWhereInput = q
    ? {
        OR: [
          { email: { contains: q } },
          { name: { contains: q } },
          { id: q },
          { domains: { some: { hostname: { contains: q.toLowerCase() } } } },
          { runs: { some: { id: q } } },
        ],
      }
    : {};

  const [total, users] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        status: true,
        createdAt: true,
        wallet: { select: { balanceCents: true, heldCents: true } },
        _count: { select: { runs: true, domains: true } },
      },
    }),
  ]);
  const ids = users.map((user) => user.id);
  const [held, domainRows, readyChanges, deletions] = await Promise.all([
    // Accounts with an open hold on the account, on one of their runs or on one of their hosts.
    accountsUnderHold(ids),
    // A domain the customer removed stays as a row (with its proofs), but is not one of the account's domains any more.
    ids.length ? prisma.domain.findMany({ where: { userId: { in: ids } }, select: { userId: true, evidence: true } }) : [],
    // Changes of sign-in address whose two mailboxes are proven (S3b): they wait for staff. Not part of a search.
    q || page > 1 ? [] : readyEmailChanges(),
    // Deletions that are scheduled (S3a): staff check and decide before the date. Not part of a search.
    q || page > 1 ? [] : openDeletions(),
  ]);
  const now = new Date();
  const removedOf = new Map<string, number>();
  for (const row of domainRows) if (isRemovedDomain(row)) removedOf.set(row.userId, (removedOf.get(row.userId) ?? 0) + 1);

  return (
    <div>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} />

      <FlashFromParams params={params} ok={{}} error={codeMessages(t, "error", ERROR_CODES)} />

      {/* The main action of the page: find an account. The explanation and the waiting work follow it. */}
      <form method="get" className={`mt-6 flex flex-wrap items-end gap-3 ${CARD} p-5`}>
        <label className="block min-w-0 flex-1">
          <span className={FIELD_LABEL}>{tc("search")}</span>
          <input name="q" type="search" defaultValue={q} placeholder={t("searchHint")} className={`${INPUT} mt-1.5`} />
        </label>
        <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
          {tc("search")}
        </button>
        {q ? (
          <Link href="/admin/customers" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
            {tc("clear")}
          </Link>
        ) : null}
      </form>

      <p className={LEAD}>{t("lead")}</p>

      {readyChanges.length > 0 ? (
        <section className={`mt-6 ${CARD} p-5`} data-email-changes-ready={readyChanges.length}>
          <p className="flex items-center gap-2 text-sm font-medium text-slate-900">
            <Icon name="alternate_email" size={18} className="shrink-0 text-blue-600" />
            {t("emailChanges.heading", { count: readyChanges.length })}
          </p>
          <HelpLine className="mt-1">{t("emailChanges.note")}</HelpLine>
          <ul className="mt-3 space-y-1.5 text-sm">
            {readyChanges.map((request) => (
              <li key={request.id} className="break-words">
                <Link className="font-medium text-slate-900 hover:text-blue-700" href={`/admin/customers/${request.userId}#sign-in-address`}>
                  {request.user.email || request.oldEmail}
                </Link>{" "}
                <span className="text-xs text-slate-500">{t("emailChanges.item", { newEmail: request.newEmail, date: utcDate(request.expiresAt) })}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {deletions.length > 0 ? (
        <section className={`mt-6 ${CARD} p-5`} data-deletions-open={deletions.length}>
          <p className="flex items-center gap-2 text-sm font-medium text-slate-900">
            <Icon name="person_remove" size={18} className="shrink-0 text-amber-600" />
            {t("deletions.heading", { count: deletions.length })}
          </p>
          <HelpLine className="mt-1">{t("deletions.note")}</HelpLine>
          <ul className="mt-3 space-y-1.5 text-sm">
            {deletions.map((deletion) => {
              const date = deletion.scheduledFor.toISOString().slice(0, 10);
              const state = !deletion.verifiedAt ? t("deletions.checksMissing") : !deletion.decidedAt ? t("deletions.decisionMissing") : t("deletions.ready");
              return (
                <li key={deletion.id} className="break-words">
                  <Link className="font-medium text-slate-900 hover:text-blue-700" href={`/admin/customers/${deletion.userId}#deletion`}>
                    {deletion.user.email || deletion.userId}
                  </Link>
                  <span className="text-xs text-slate-500">
                    {deletion.scheduledFor <= now ? t("deletions.itemDue", { date, state }) : t("deletions.item", { date, state })}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <div className={`mt-6 overflow-hidden ${CARD}`}>
        {users.length === 0 ? (
          <EmptyState
            icon="group"
            title={q ? t("empty.noMatch") : t("empty.none")}
            text={q ? t("empty.noMatchText") : t("empty.noneText")}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-4 py-3">{t("head.account")}</th>
                  <th className="px-4 py-3">{t("head.role")}</th>
                  <th className="px-4 py-3">{t("head.balance")}</th>
                  <th className="px-4 py-3">{t("head.held")}</th>
                  <th className="px-4 py-3">{t("head.runs")}</th>
                  <th className="px-4 py-3">{t("head.domains")}</th>
                  <th className="px-4 py-3">{t("head.joined")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((user) => (
                  <tr key={user.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <Link className="font-medium text-slate-900 hover:text-blue-700" href={`/admin/customers/${user.id}`}>
                        {user.email || tc("noAddress")}
                      </Link>
                      {user.name ? <p className="mt-0.5 text-xs text-slate-500">{user.name}</p> : null}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        <StatusChip tone={user.role !== "USER" ? "busy" : "neutral"}>{user.role !== "USER" ? t("chip.staff") : t("chip.customer")}</StatusChip>
                        {user.status === "DELETED" ? <StatusChip tone="neutral">{t("chip.deleted")}</StatusChip> : null}
                        {user.status === "DELETE_REQUESTED" ? <StatusChip tone="wait">{t("chip.deletionScheduled")}</StatusChip> : null}
                        {held.has(user.id) ? (
                          <span data-under-hold={user.id}>
                            <StatusChip tone="wait">{t("chip.underHold")}</StatusChip>
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{formatEur(user.wallet?.balanceCents || 0)}</td>
                    <td className="px-4 py-3 text-slate-700">{formatEur(user.wallet?.heldCents || 0)}</td>
                    <td className="px-4 py-3 text-slate-700">{user._count.runs}</td>
                    <td className="px-4 py-3 text-slate-700" data-domains={user._count.domains - (removedOf.get(user.id) ?? 0)}>
                      {user._count.domains - (removedOf.get(user.id) ?? 0)}
                      {removedOf.get(user.id) ? <p className="mt-0.5 text-xs text-slate-500">{t("removed", { count: removedOf.get(user.id) ?? 0 })}</p> : null}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">{utcDate(user.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Pager page={page} pageSize={PAGE_SIZE} total={total} noun={t("pagerNoun")} hrefFor={(next) => hrefWith("/admin/customers", { q, page: next })} />
    </div>
  );
}
