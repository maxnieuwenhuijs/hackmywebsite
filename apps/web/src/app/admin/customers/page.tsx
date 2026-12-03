import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { openDeletions } from "@/lib/account-deletion";
import { requireAdmin } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { readyEmailChanges } from "@/lib/email-change";
import { formatEur } from "@/lib/pricing";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { isRemovedDomain } from "@/lib/verification";
import { CARD, EmptyState, FlashFromParams, INPUT, PageHeader, Pager, StatusChip, TABLE_HEAD, hrefWith, pageFrom, utcDate } from "@/components/admin/ui";
import { accountsUnderHold } from "../abuse/containment";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

const ERROR: Record<string, string> = {
  run: "That run does not exist.",
};

export default async function AdminCustomersPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string; error?: string }> }) {
  await requireAdmin();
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
      <PageHeader
        eyebrow="Customers"
        title="Every account."
        lead="Find an account by email, name, domain or run id. A customer page shows balance, domains and runs, never report content."
      />

      <FlashFromParams params={params} ok={{}} error={ERROR} />

      {readyChanges.length > 0 ? (
        <section className={`mt-6 ${CARD} p-5`} data-email-changes-ready={readyChanges.length}>
          <p className="flex items-center gap-2 text-sm font-medium text-slate-900">
            <span className="h-2 w-2 shrink-0 rounded-full bg-blue-500" aria-hidden="true" />
            {readyChanges.length === 1 ? "A change of sign-in address waits for staff" : `${readyChanges.length} changes of sign-in address wait for staff`}
          </p>
          <p className="mt-1 text-xs leading-5 text-slate-500">Both mailboxes are proven. Staff with the Ops role apply the change on the customer page.</p>
          <ul className="mt-3 space-y-1.5 text-sm">
            {readyChanges.map((request) => (
              <li key={request.id} className="break-words">
                <Link className="font-medium text-slate-900 hover:text-blue-700" href={`/admin/customers/${request.userId}#sign-in-address`}>
                  {request.user.email || request.oldEmail}
                </Link>
                <span className="text-xs text-slate-500">{` to ${request.newEmail}, lapses ${utcDate(request.expiresAt)}`}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {deletions.length > 0 ? (
        <section className={`mt-6 ${CARD} p-5`} data-deletions-open={deletions.length}>
          <p className="flex items-center gap-2 text-sm font-medium text-slate-900">
            <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
            {deletions.length === 1 ? "An account deletion is scheduled" : `${deletions.length} account deletions are scheduled`}
          </p>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            Before the date, staff with the Ops role download the data, record the checks and decide about unused credit on the customer page. The accounts job deletes the account after the date, once nothing holds it back.
          </p>
          <ul className="mt-3 space-y-1.5 text-sm">
            {deletions.map((deletion) => (
              <li key={deletion.id} className="break-words">
                <Link className="font-medium text-slate-900 hover:text-blue-700" href={`/admin/customers/${deletion.userId}#deletion`}>
                  {deletion.user.email || deletion.userId}
                </Link>
                <span className="text-xs text-slate-500">
                  {`, deletion on ${deletion.scheduledFor.toISOString().slice(0, 10)}${deletion.scheduledFor <= now ? " (due)" : ""}: ${
                    !deletion.verifiedAt ? "checks not recorded" : !deletion.decidedAt ? "decision not recorded" : "checked and decided"
                  }`}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <form method="get" className={`mt-6 flex flex-wrap items-end gap-3 ${CARD} p-5`}>
        <label className="block min-w-0 flex-1">
          <span className="text-xs font-medium text-slate-700">Search</span>
          <input
            name="q"
            type="search"
            defaultValue={q}
            placeholder="name@company.com, example.com or a run id"
            className={`${INPUT} mt-1.5`}
          />
        </label>
        <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
          Search
        </button>
        {q ? (
          <Link href="/admin/customers" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
            Clear
          </Link>
        ) : null}
      </form>

      <div className={`mt-6 overflow-hidden ${CARD}`}>
        {users.length === 0 ? (
          <EmptyState
            icon="group"
            title={q ? "No account matches" : "No accounts yet"}
            text={q ? "Try part of the address, the bare domain, or the full run id." : "Accounts appear here after their first sign-in."}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-4 py-3">Account</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Balance</th>
                  <th className="px-4 py-3">Held</th>
                  <th className="px-4 py-3">Runs</th>
                  <th className="px-4 py-3">Domains</th>
                  <th className="px-4 py-3">Joined</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((user) => (
                  <tr key={user.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <Link className="font-medium text-slate-900 hover:text-blue-700" href={`/admin/customers/${user.id}`}>
                        {user.email || "no address"}
                      </Link>
                      {user.name ? <p className="mt-0.5 text-xs text-slate-500">{user.name}</p> : null}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        <StatusChip tone={user.role !== "USER" ? "busy" : "neutral"}>{user.role !== "USER" ? "Staff" : "Customer"}</StatusChip>
                        {user.status === "DELETED" ? <StatusChip tone="neutral">Deleted</StatusChip> : null}
                        {user.status === "DELETE_REQUESTED" ? <StatusChip tone="wait">Deletion scheduled</StatusChip> : null}
                        {held.has(user.id) ? (
                          <span data-under-hold={user.id}>
                            <StatusChip tone="wait">Under hold</StatusChip>
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{formatEur(user.wallet?.balanceCents || 0)}</td>
                    <td className="px-4 py-3 text-slate-700">{formatEur(user.wallet?.heldCents || 0)}</td>
                    <td className="px-4 py-3 text-slate-700">{user._count.runs}</td>
                    <td className="px-4 py-3 text-slate-700" data-domains={user._count.domains - (removedOf.get(user.id) ?? 0)}>
                      {user._count.domains - (removedOf.get(user.id) ?? 0)}
                      {removedOf.get(user.id) ? <p className="mt-0.5 text-xs text-slate-500">{removedOf.get(user.id)} removed</p> : null}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">{utcDate(user.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Pager page={page} pageSize={PAGE_SIZE} total={total} noun="accounts" hrefFor={(next) => hrefWith("/admin/customers", { q, page: next })} />
    </div>
  );
}
