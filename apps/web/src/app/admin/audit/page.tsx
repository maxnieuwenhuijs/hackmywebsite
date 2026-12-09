import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { requireAdmin } from "@/lib/authz";
import { normalizeTarget, parseUtcDay } from "@/lib/abuse";
import { prisma } from "@/lib/db";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { Explainer } from "@/components/portal/explainer";
import { getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import {
  CARD,
  EmptyState,
  FIELD_LABEL,
  HelpLine,
  INPUT,
  LEAD,
  LINK,
  MoreInfo,
  Notice,
  PageHeader,
  Pager,
  TABLE_HEAD,
  hrefWith,
  pageFrom,
  utc,
} from "@/components/admin/ui";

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

/** The details of a row as key and value. The keys and values are the row's own; only the marker for a withheld value is translated. */
function metaEntries(t: Translate, meta: Prisma.JsonValue | null): Array<[string, string]> {
  if (meta === null || meta === undefined) return [];
  if (typeof meta !== "object" || Array.isArray(meta)) return [["value", String(JSON.stringify(meta)).slice(0, 300)]];
  return Object.entries(meta as Record<string, Prisma.JsonValue>)
    .filter(([, value]) => value !== null && value !== "")
    .map(([key, value]): [string, string] => {
      if (SENSITIVE_KEY.test(key)) return [key, t("hidden")];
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
  const t = await getT("admin.audit");
  const tc = await getT("admin.common");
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
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} />

      {/* The main action of the page: the filter. The explanation follows it. */}
      <form method="get" className={`mt-6 ${CARD} p-5`}>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <label className="block">
            <span className={FIELD_LABEL}>{t("filter.actor")}</span>
            <input name="actor" defaultValue={actor} placeholder="admin:" className={`${INPUT} mt-1.5`} />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>{t("filter.action")}</span>
            <input name="action" defaultValue={action} placeholder="run." className={`${INPUT} mt-1.5`} />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>{t("filter.target")}</span>
            <input name="target" defaultValue={target} placeholder={t("filter.targetPlaceholder")} className={`${INPUT} mt-1.5`} />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>{t("filter.from")}</span>
            <input name="from" type="date" defaultValue={from ? params.from : ""} className={`${INPUT} mt-1.5`} />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>{t("filter.to")}</span>
            <input name="to" type="date" defaultValue={to ? params.to : ""} className={`${INPUT} mt-1.5`} />
          </label>
        </div>
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <div>
            <label className="block">
              <span className={FIELD_LABEL}>{t("filter.account")}</span>
              <input name="customer" defaultValue={account?.email || customer} placeholder="customer@example.com" className={`${INPUT} mt-1.5`} />
            </label>
            <HelpLine className="mt-1.5">{t("filter.accountHelp")}</HelpLine>
          </div>
          <div>
            <label className="block">
              <span className={FIELD_LABEL}>{t("filter.host")}</span>
              <input name="host" defaultValue={hostInput} placeholder="shop.example.com" className={`${INPUT} mt-1.5`} />
            </label>
            <HelpLine className="mt-1.5">{t("filter.hostHelp")}</HelpLine>
            <MoreInfo className="mt-1">
              <p>{t("filter.hostTargets")}</p>
              <p>{t("filter.hostLimit", { limit: HOST_LOOKUP_LIMIT.toLocaleString("en-GB") })}</p>
            </MoreInfo>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-3">
          <button type="submit" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
            {tc("filter")}
          </button>
          {filtered ? (
            <Link href="/admin/audit" className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`}>
              {tc("clear")}
            </Link>
          ) : null}
        </div>
      </form>

      {customer ? (
        account ? (
          <p className="mt-4 flex items-start gap-1.5 text-xs leading-5 text-slate-500" data-audit-account={account.id}>
            <Icon name="person" size={15} className="mt-0.5 shrink-0 text-slate-400" />
            <span className="min-w-0">
              {t("account.rows", { email: account.email || t("account.noAddress") })}{" "}
              <Link className={LINK} href={`/admin/customers/${account.id}`}>
                {t("account.open")}
              </Link>
            </span>
          </p>
        ) : (
          <Notice kind="error">{t("error.noAccount", { customer })}</Notice>
        )
      ) : null}
      {hostInput && !(host && host.includes(".")) ? <Notice kind="error">{t("error.notHost", { host: hostInput })}</Notice> : null}

      <p className={LEAD}>{t("lead")}</p>
      <HelpLine icon="lock" className="mt-1">
        {t("locked")}
      </HelpLine>

      <Explainer
        title={t("explainer.title")}
        open={false}
        items={[
          { icon: "person", title: t("explainer.actorTitle"), text: t("explainer.actorText") },
          { icon: "bolt", title: t("explainer.actionTitle"), text: t("explainer.actionText") },
          { icon: "my_location", title: t("explainer.targetTitle"), text: t("explainer.targetText") },
        ]}
        note={t("explainer.note")}
      />

      <div className={`mt-6 overflow-hidden ${CARD}`}>
        {entries.length === 0 ? (
          <EmptyState
            icon="policy"
            title={filtered ? t("empty.filteredTitle") : t("empty.title")}
            text={filtered ? t("empty.filteredText") : t("empty.text")}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-4 py-3">{t("col.when")}</th>
                  <th className="px-4 py-3">{t("col.actor")}</th>
                  <th className="px-4 py-3">{t("col.action")}</th>
                  <th className="px-4 py-3">{t("col.target")}</th>
                  <th className="px-4 py-3">{t("col.details")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {entries.map((entry) => {
                  const meta = metaEntries(t, entry.meta);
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
                                {tc("open")}
                              </Link>
                            ) : null}
                          </span>
                        ) : (
                          <span className="text-slate-400">{tc("none")}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {meta.length === 0 && !entry.ip ? <span className="text-slate-400">{tc("none")}</span> : null}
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
                        {entry.ip ? <p className="mt-1 text-[11px] text-slate-400">{t("fromIp", { ip: entry.ip })}</p> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Pager page={page} pageSize={PAGE_SIZE} total={total} noun={t("pagerNoun")} hrefFor={(next) => hrefWith("/admin/audit", { ...filters, page: next })} />
    </div>
  );
}
