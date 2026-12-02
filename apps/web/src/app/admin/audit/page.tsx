import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { requireAdmin } from "@/lib/authz";
import { normalizeTarget, parseUtcDay } from "@/lib/abuse";
import { prisma } from "@/lib/db";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { Explainer } from "@/components/portal/explainer";
import { CARD, EmptyState, FIELD_LABEL, INPUT, LINK, Notice, PageHeader, Pager, TABLE_HEAD, hrefWith, pageFrom, utc } from "@/components/admin/ui";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
/** How many related runs, and rows whose details name a host, the host filter looks at: the newest first. */
const HOST_LOOKUP_LIMIT = 1000;

type Search = { actor?: string; action?: string; target?: string; customer?: string; host?: string; from?: string; to?: string; page?: string };

/** Matches no row: a filter whose value names nothing that exists. */
const NOTHING: Prisma.AuditLogWhereInput = { id: { in: [] } };

/**
 * The account a row is about: an address or an account id, as staff type it or as the
 * customer page links it. Rows about it are the ones that carry its id (AuditLog.userId)
 * or point at it (target user:<id>).
 */
async function accountFilter(value: string): Promise<{ account: { id: string; email: string | null } | null; where: Prisma.AuditLogWhereInput }> {
  const account = value.includes("@")
    ? await prisma.user.findUnique({ where: { email: value.toLowerCase() }, select: { id: true, email: true } })
    : await prisma.user.findUnique({ where: { id: value }, select: { id: true, email: true } });
  if (!account) return { account: null, where: NOTHING };
  return { account, where: { OR: [{ userId: account.id }, { target: `user:${account.id}` }] } };
}

/**
 * Rows that carry a host, with or without www: a target that is the host itself (a hold on
 * it), one of its domains, runs or abuse tickets, or a mailbox at it, and rows whose details
 * hold the host as a value (a queued run, a verification, a new ticket). The details are
 * plain JSON text, so they are searched with LIKE on the quoted name.
 */
async function hostFilter(bare: string): Promise<Prisma.AuditLogWhereInput> {
  const names = [bare, `www.${bare}`];
  const [domains, tickets, named] = await Promise.all([
    prisma.domain.findMany({ where: { hostname: { in: names } }, select: { id: true }, take: 200 }),
    prisma.abuseTicket.findMany({ where: { target: { in: names } }, select: { reference: true }, take: 200 }),
    // The host is a plain name (normalizeTarget allows letters, digits, dots, colons and dashes), so it holds no LIKE wildcard.
    // The limit is HOST_LOOKUP_LIMIT, written out because a LIMIT is no place for a bound value.
    prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM \`AuditLog\` WHERE CAST(meta AS CHAR) LIKE ${`%"${bare}"%`} OR CAST(meta AS CHAR) LIKE ${`%"www.${bare}"%`} ORDER BY createdAt DESC LIMIT 1000`,
  ]);
  const runs = await prisma.run.findMany({
    where: { OR: [{ host: { in: names } }, ...(domains.length ? [{ domainId: { in: domains.map((domain) => domain.id) } }] : [])] },
    orderBy: { createdAt: "desc" },
    take: HOST_LOOKUP_LIMIT,
    select: { id: true },
  });
  const targets = [
    ...names.map((name) => `host:${name}`),
    ...domains.map((domain) => `domain:${domain.id}`),
    ...runs.map((run) => `run:${run.id}`),
    ...tickets.map((ticket) => `abuse:${ticket.reference}`),
  ];
  return {
    OR: [
      { target: { in: targets } },
      ...names.map((name) => ({ target: { endsWith: `@${name}` } })),
      ...(named.length ? [{ id: { in: named.map((row) => row.id) } }] : []),
    ],
  };
}

/** Keys that should never be in the trail. If one slips in, it is not shown. */
const SENSITIVE_KEY = /(code|token|secret|passphrase|password|private)/i;

function metaEntries(meta: Prisma.JsonValue | null): Array<[string, string]> {
  if (meta === null || meta === undefined) return [];
  if (typeof meta !== "object" || Array.isArray(meta)) return [["value", String(JSON.stringify(meta)).slice(0, 300)]];
  return Object.entries(meta as Record<string, Prisma.JsonValue>)
    .filter(([, value]) => value !== null && value !== "")
    .map(([key, value]): [string, string] => {
      if (SENSITIVE_KEY.test(key)) return [key, "[hidden]"];
      const text = typeof value === "string" ? value : JSON.stringify(value);
      return [key, (text ?? "").length > 300 ? `${(text ?? "").slice(0, 300)}...` : (text ?? "")];
    });
}

/** Where a target points to inside the console, when it points anywhere. */
function targetHref(target: string): string | null {
  const [kind, ...rest] = target.split(":");
  const id = rest.join(":");
  if (!id) return null;
  if (kind === "user") return `/admin/customers/${encodeURIComponent(id)}`;
  // "abuse:log" is the abuse log as a whole (an export), any other id is a ticket reference.
  if (kind === "abuse") return id === "log" ? "/admin/abuse" : hrefWith("/admin/abuse", { q: id, status: "all" });
  if (kind === "ip" || kind === "pool") return "/admin/egress";
  return null;
}

export default async function AdminAuditPage({ searchParams }: { searchParams: Promise<Search> }) {
  await requireAdmin();
  const params = await searchParams;
  const actor = (params.actor || "").trim().slice(0, 190);
  const action = (params.action || "").trim().slice(0, 190);
  const target = (params.target || "").trim().slice(0, 190);
  const customer = (params.customer || "").trim().slice(0, 320);
  const hostInput = (params.host || "").trim().slice(0, 300);
  // "https://www.Shop.example.com/login" and "shop.example.com" are the same host.
  const host = hostInput ? (normalizeTarget(hostInput)?.replace(/^www\./, "") ?? null) : null;
  const from = parseUtcDay(params.from);
  const to = parseUtcDay(params.to, true);
  const page = pageFrom(params.page);

  const [byAccount, byHost] = await Promise.all([
    customer ? accountFilter(customer) : null,
    host && host.includes(".") ? hostFilter(host) : hostInput ? NOTHING : null,
  ]);
  const conditions: Prisma.AuditLogWhereInput[] = [
    ...(actor ? [{ actor: { contains: actor } }] : []),
    ...(action ? [{ action: { startsWith: action } }] : []),
    ...(target ? [{ target: target.includes(":") ? target : { contains: target } }] : []),
    ...(byAccount ? [byAccount.where] : []),
    ...(byHost ? [byHost] : []),
    ...(from || to ? [{ createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }] : []),
  ];
  const where: Prisma.AuditLogWhereInput = conditions.length ? { AND: conditions } : {};

  const [total, entries] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
  ]);
  const filtered = Boolean(actor || action || target || customer || hostInput || from || to);
  const filters = { actor, action, target, customer, host: hostInput, from: params.from, to: params.to };
  const account = byAccount?.account ?? null;

  return (
    <div>
      <PageHeader
        eyebrow="Audit"
        title="Who did what, and when."
        lead="Every staff action, every worker event that moves money or stops a run, and every customer action that matters later. Rows are written by the action itself, and nobody can change them from the console."
      />

      <Explainer
        title="How to read a row"
        open={false}
        items={[
          { icon: "person", title: "Actor", text: "admin:<email>, customer:<email>, worker:<name> or system. Search on any part of it." },
          { icon: "bolt", title: "Action", text: "Dotted, like run.cancel or egress.ip.quarantine. Filter on the first part to see one area." },
          { icon: "my_location", title: "Target", text: "What it was done to, as kind:id. The common kinds are run, user, domain, abuse, payment, refund, worker, pool and ip." },
        ]}
        note="Times are UTC. Codes, tokens and report content are never written to this log."
      />

      <form method="get" className={`mt-6 ${CARD} p-5`}>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <label className="block">
            <span className={FIELD_LABEL}>Actor contains</span>
            <input name="actor" defaultValue={actor} placeholder="admin:" className={`${INPUT} mt-1.5`} />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>Action starts with</span>
            <input name="action" defaultValue={action} placeholder="run." className={`${INPUT} mt-1.5`} />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>Target</span>
            <input name="target" defaultValue={target} placeholder="run:<id> or part of it" className={`${INPUT} mt-1.5`} />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>From (UTC day)</span>
            <input name="from" type="date" defaultValue={from ? params.from : ""} className={`${INPUT} mt-1.5`} />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>To (UTC day)</span>
            <input name="to" type="date" defaultValue={to ? params.to : ""} className={`${INPUT} mt-1.5`} />
          </label>
        </div>
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <label className="block">
            <span className={FIELD_LABEL}>Account</span>
            <input name="customer" defaultValue={account?.email || customer} placeholder="customer@example.com" className={`${INPUT} mt-1.5`} />
            <span className="mt-1.5 block text-xs leading-5 text-slate-500">
              The address of an account, or its id. Shows the rows about that account: what it did, and what staff, workers and the system did to it.
            </span>
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>Host</span>
            <input name="host" defaultValue={hostInput} placeholder="shop.example.com" className={`${INPUT} mt-1.5`} />
            <span className="mt-1.5 block text-xs leading-5 text-slate-500">
              With or without www. Shows the rows whose target is that host (a hold on it), one of its domains, runs or abuse tickets, or a mailbox at it, and the rows whose
              details name it, such as a queued run or a verification. Related runs and named rows count from the newest {HOST_LOOKUP_LIMIT.toLocaleString("en-GB")}.
            </span>
          </label>
        </div>
        <div className="mt-4 flex flex-wrap gap-3">
          <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
            Filter
          </button>
          {filtered ? (
            <Link href="/admin/audit" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
              Clear
            </Link>
          ) : null}
        </div>
      </form>

      {customer ? (
        account ? (
          <p className="mt-4 text-xs leading-5 text-slate-500" data-audit-account={account.id}>
            Rows about {account.email || "an account without an address"}.{" "}
            <Link className={LINK} href={`/admin/customers/${account.id}`}>
              Open the account
            </Link>
          </p>
        ) : (
          <Notice kind="error">No account has the address or id &quot;{customer}&quot;, so no row matches.</Notice>
        )
      ) : null}
      {hostInput && !(host && host.includes(".")) ? <Notice kind="error">&quot;{hostInput}&quot; is not a host name, so no row matches. Write it like shop.example.com.</Notice> : null}

      <div className={`mt-6 overflow-hidden ${CARD}`}>
        {entries.length === 0 ? (
          <EmptyState
            icon="policy"
            title={filtered ? "No rows match these filters" : "No audit rows yet"}
            text={filtered ? "Widen the dates or clear a filter." : "The first staff action will show up here."}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-4 py-3">When</th>
                  <th className="px-4 py-3">Actor</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Target</th>
                  <th className="px-4 py-3">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {entries.map((entry) => {
                  const meta = metaEntries(entry.meta);
                  const href = entry.target ? targetHref(entry.target) : null;
                  return (
                    <tr key={entry.id} className="align-top">
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">{utc(entry.createdAt)}</td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        <Link className="hover:text-blue-700" href={hrefWith("/admin/audit", { actor: entry.actor })}>
                          {entry.actor}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-xs font-medium text-slate-900">
                        <Link className="hover:text-blue-700" href={hrefWith("/admin/audit", { action: entry.action })}>
                          {entry.action}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        {entry.target ? (
                          <span className="flex flex-col gap-1">
                            <Link className="whitespace-nowrap hover:text-blue-700" href={hrefWith("/admin/audit", { target: entry.target })}>
                              {entry.target}
                            </Link>
                            {href ? (
                              <Link className={`${LINK} text-[11px]`} href={href}>
                                Open
                              </Link>
                            ) : null}
                          </span>
                        ) : (
                          <span className="text-slate-400">none</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {meta.length === 0 && !entry.ip ? <span className="text-slate-400">none</span> : null}
                        {meta.length > 0 ? (
                          <dl className="space-y-0.5">
                            {meta.map(([key, value]) => (
                              <div key={key} className="flex gap-1.5">
                                <dt className="shrink-0 text-slate-400">{key}</dt>
                                <dd className="break-words text-slate-700">{value}</dd>
                              </div>
                            ))}
                          </dl>
                        ) : null}
                        {entry.ip ? <p className="mt-1 text-[11px] text-slate-400">from {entry.ip}</p> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Pager page={page} pageSize={PAGE_SIZE} total={total} noun="rows" hrefFor={(next) => hrefWith("/admin/audit", { ...filters, page: next })} />
    </div>
  );
}
