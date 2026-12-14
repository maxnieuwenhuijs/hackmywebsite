import Link from "next/link";
import { requireAdmin } from "@/lib/authz";
import { originReport, periodFrom } from "@/lib/origin-report";
import { CARD, EmptyState, HelpLine, LINK, MoreInfo, PageHeader, Stat, TABLE_HEAD, utcDate } from "@/components/admin/ui";
import { DayColumns, RankBar, SERIES_COLORS } from "@/components/admin/day-columns";
import { codeLabel } from "@/components/admin/i18n";
import { OutcomeCells, OutcomeHeads, PeriodLinks, dayWriters } from "@/components/admin/origin-ui";
import { getI18n, getT } from "@/i18n/server";

export const dynamic = "force-dynamic";

// Where visitors come from (owner request of 14 December 2026): visits to the public pages by the site,
// search engine or advertisement that sent them, and the accounts and customers that followed. The counts
// are the site's own (src/lib/visit-log.ts): no cookie, nobody recognised. Every role reads this page.

export default async function AdminOriginsPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  await requireAdmin();
  const t = await getT("admin.origins");
  const tc = await getT("admin.common");
  const { f } = await getI18n();
  const days = periodFrom((await searchParams).days);
  const report = await originReport(days);
  const { totals } = report;
  const { shortDay, longDay } = dayWriters(f);
  const channelName = (channel: string) => codeLabel(t, "channel", channel);
  const text = (value: string) => value || t("none");
  const mostVisits = Math.max(0, ...report.channels.map((row) => row.visits));
  const mostLandings = Math.max(0, ...report.landings.map((row) => row.visits));
  const empty = totals.visits === 0 && totals.accounts === 0;

  return (
    <div>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} lead={t("lead")}>
        <PeriodLinks path="/admin/origins" days={days} t={t} />
      </PageHeader>

      <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat id="visits" label={t("stats.visits")} value={f.number(totals.visits)} note={t("stats.visitsNote", { perDay: f.number(totals.visits / days, { maximumFractionDigits: 1 }) })} icon="travel_explore" />
        <Stat id="accounts" label={t("stats.accounts")} value={f.number(totals.accounts)} note={t("stats.accountsNote", { known: totals.withOrigin })} icon="person_add" />
        <Stat id="customers" label={t("stats.customers")} value={f.number(totals.customers)} note={t("stats.customersNote")} icon="group" />
        <Stat id="paid" label={t("stats.paid")} value={f.eur(totals.paidCents)} note={t("stats.paidNote")} icon="payments" />
      </div>

      <div className="mt-4 space-y-1">
        <HelpLine icon="visibility_off">{t("how.noVisitor")}</HelpLine>
        <MoreInfo>
          <p>{t("how.counted")}</p>
          <p>{t("how.accounts")}</p>
          <p>{t("how.utc")}</p>
        </MoreInfo>
      </div>

      {empty ? (
        <div className={`mt-6 ${CARD}`}>
          <EmptyState icon="travel_explore" title={t("empty.title")} text={t("empty.text")} />
        </div>
      ) : (
        <>
          <section className={`mt-6 ${CARD} p-5`} aria-labelledby="per-day-heading">
            <h2 id="per-day-heading" className="text-sm font-semibold text-slate-900">
              {t("perDay.heading")}
            </h2>
            <HelpLine className="mt-1">{t("perDay.help", { days })}</HelpLine>
            <DayColumns
              days={report.daily}
              series={[{ name: t("perDay.series"), color: SERIES_COLORS[0] }]}
              shortDay={shortDay}
              longDay={longDay}
              number={(value) => f.number(value)}
              texts={{ table: t("perDay.table"), day: t("perDay.day") }}
            />
          </section>

          <section className={`mt-6 overflow-hidden ${CARD}`} aria-labelledby="channels-heading">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 id="channels-heading" className="text-sm font-semibold text-slate-900">
                {t("channels.heading")}
              </h2>
              <HelpLine className="mt-1">{t("channels.help")}</HelpLine>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-sm" data-origin-channels>
                <thead className={TABLE_HEAD}>
                  <tr>
                    <th className="px-4 py-3">{t("columns.channel")}</th>
                    <th className="px-4 py-3">{t("columns.visits")}</th>
                    <th className="px-4 py-3 text-end">{t("columns.share")}</th>
                    <OutcomeHeads t={t} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.channels.map((row) => (
                    <tr key={row.channel} data-channel={row.channel} data-visits={row.visits} data-accounts={row.accounts}>
                      <td className="px-4 py-3 text-slate-900">{channelName(row.channel)}</td>
                      <td className="px-4 py-3">{row.channel === "unknown" ? "" : <RankBar value={row.visits} longest={mostVisits} label={f.number(row.visits)} />}</td>
                      <td className="px-4 py-3 text-end font-mono text-xs tabular-nums text-slate-500">
                        {row.channel === "unknown" || totals.visits === 0 ? "" : f.number(row.visits / totals.visits, { style: "percent", maximumFractionDigits: 0 })}
                      </td>
                      <OutcomeCells figures={row} f={f} />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className={`mt-6 overflow-hidden ${CARD}`} aria-labelledby="sources-heading">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 id="sources-heading" className="text-sm font-semibold text-slate-900">
                {t("sources.heading")}
              </h2>
              <HelpLine className="mt-1">{t("sources.help")}</HelpLine>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-left text-sm" data-origin-sources>
                <thead className={TABLE_HEAD}>
                  <tr>
                    <th className="px-4 py-3">{t("columns.source")}</th>
                    <th className="px-4 py-3">{t("columns.medium")}</th>
                    <th className="px-4 py-3">{t("columns.campaign")}</th>
                    <th className="px-4 py-3">{t("columns.channel")}</th>
                    <th className="px-4 py-3 text-end">{t("columns.visits")}</th>
                    <OutcomeHeads t={t} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.sources.slice(0, 40).map((row) => (
                    <tr key={JSON.stringify([row.channel, row.source, row.medium, row.campaign])} data-source={row.source} data-campaign={row.campaign} data-visits={row.visits}>
                      <td className="px-4 py-3 text-slate-900 [overflow-wrap:anywhere]">{row.source}</td>
                      <td className="px-4 py-3 text-xs text-slate-500">{row.medium}</td>
                      <td className="px-4 py-3 text-xs text-slate-700 [overflow-wrap:anywhere]">{text(row.campaign)}</td>
                      <td className="px-4 py-3 text-xs text-slate-500">{channelName(row.channel)}</td>
                      <td className="px-4 py-3 text-end font-mono text-xs tabular-nums">{f.number(row.visits)}</td>
                      <OutcomeCells figures={row} f={f} />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <div className="mt-6 grid gap-6 xl:grid-cols-5">
            <section className={`overflow-hidden xl:col-span-2 ${CARD}`} aria-labelledby="landings-heading">
              <div className="border-b border-slate-200 px-5 py-4">
                <h2 id="landings-heading" className="text-sm font-semibold text-slate-900">
                  {t("landings.heading")}
                </h2>
                <HelpLine className="mt-1">{t("landings.help")}</HelpLine>
              </div>
              <table className="w-full text-left text-sm" data-origin-landings>
                <thead className={TABLE_HEAD}>
                  <tr>
                    <th className="px-4 py-3">{t("columns.page")}</th>
                    <th className="px-4 py-3">{t("columns.visits")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.landings.map((row) => (
                    <tr key={row.landing} data-landing={row.landing}>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700 [overflow-wrap:anywhere]">{row.landing}</td>
                      <td className="px-4 py-3">
                        <RankBar value={row.visits} longest={mostLandings} label={f.number(row.visits)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            <section className={`overflow-hidden xl:col-span-3 ${CARD}`} aria-labelledby="recent-heading">
              <div className="border-b border-slate-200 px-5 py-4">
                <h2 id="recent-heading" className="text-sm font-semibold text-slate-900">
                  {t("recent.heading")}
                </h2>
                <HelpLine className="mt-1">{t("recent.help")}</HelpLine>
              </div>
              {report.recent.length === 0 ? (
                <p className="px-5 py-6 text-sm text-slate-500">{t("recent.none")}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] text-left text-sm" data-origin-accounts>
                    <thead className={TABLE_HEAD}>
                      <tr>
                        <th className="px-4 py-3">{t("columns.account")}</th>
                        <th className="px-4 py-3">{t("columns.origin")}</th>
                        <th className="px-4 py-3">{t("columns.term")}</th>
                        <th className="px-4 py-3 text-end">{t("columns.paid")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {report.recent.map((account) => (
                        <tr key={account.userId} data-account-origin={account.channel}>
                          <td className="px-4 py-3">
                            <Link className={`${LINK} text-xs [overflow-wrap:anywhere]`} href={`/admin/customers/${account.userId}`}>
                              {account.email ?? tc("noAddress")}
                            </Link>
                            <p className="mt-0.5 text-xs text-slate-500">{utcDate(account.since)}</p>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700">
                            <p>{channelName(account.channel)}</p>
                            <p className="mt-0.5 text-slate-500 [overflow-wrap:anywhere]">{[account.source, account.campaign].filter(Boolean).join(" · ")}</p>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700 [overflow-wrap:anywhere]">{account.term}</td>
                          <td className="px-4 py-3 text-end font-mono text-xs tabular-nums">{account.paidCents > 0 ? f.eur(account.paidCents) : ""}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
