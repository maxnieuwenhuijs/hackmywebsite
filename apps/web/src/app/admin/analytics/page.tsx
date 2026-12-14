import { requireAdmin } from "@/lib/authz";
import { measurementIdFrom } from "@/lib/consent";
import { googleReport, periodFrom } from "@/lib/origin-report";
import { BTN_SECONDARY } from "@/lib/ui";
import { CARD, EmptyState, HelpLine, MoreInfo, PageHeader, Stat, StatusChip, TABLE_HEAD } from "@/components/admin/ui";
import { DayColumns, RankBar, SERIES_COLORS } from "@/components/admin/day-columns";
import { rich } from "@/components/admin/i18n";
import { OutcomeCells, OutcomeHeads, PeriodLinks, dayWriters } from "@/components/admin/origin-ui";
import { Icon } from "@/components/icon";
import { getI18n, getT } from "@/i18n/server";

export const dynamic = "force-dynamic";

// What Google sends us (owner request of 14 December 2026): visits from Google Ads and from Google search,
// per day, campaign, search term and first page, with the accounts and customers that followed. These are
// the site's own counts (src/lib/visit-log.ts), so they include the visitors who declined the cookies for
// statistics. Google Analytics itself has the rest for the visitors who agreed: this page says whether its
// tag is on and links to it. Every role reads this page.

const GOOGLE_ANALYTICS = "https://analytics.google.com/analytics/web/";

export default async function AdminAnalyticsPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  await requireAdmin();
  const t = await getT("admin.analytics");
  const to = await getT("admin.origins");
  const { f } = await getI18n();
  const days = periodFrom((await searchParams).days);
  const report = await googleReport(days);
  const { ads, organic } = report.totals;
  const { shortDay, longDay } = dayWriters(f);
  const measurementId = measurementIdFrom(process.env.GA_MEASUREMENT_ID);
  const text = (value: string) => value || to("none");
  const mostLandings = Math.max(0, ...report.landings.map((row) => row.visits));
  const empty = ads.visits === 0 && organic.visits === 0 && ads.accounts === 0 && organic.accounts === 0;

  return (
    <div>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} lead={t("lead")}>
        <PeriodLinks path="/admin/analytics" days={days} t={to} />
      </PageHeader>

      <section className={`mt-6 ${CARD} p-5`} aria-labelledby="tag-heading" data-analytics-tag={measurementId ? "on" : "off"}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 max-w-3xl">
            <h2 id="tag-heading" className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
              {t("tag.heading")}
              <StatusChip tone={measurementId ? "good" : "neutral"}>{measurementId ? t("tag.on") : t("tag.off")}</StatusChip>
            </h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              {measurementId ? rich(t, "tag.onText", { id: <span className="font-mono text-xs">{measurementId}</span> }) : rich(t, "tag.offText", { name: <span className="font-mono text-xs">GA_MEASUREMENT_ID</span> })}
            </p>
            <HelpLine icon="balance" className="mt-2">
              {t("tag.difference")}
            </HelpLine>
          </div>
          <a className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} href={GOOGLE_ANALYTICS} target="_blank" rel="noopener noreferrer">
            <Icon name="open_in_new" size={16} />
            {t("tag.open")}
          </a>
        </div>
      </section>

      <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat id="ads-visits" label={t("stats.adsVisits")} value={f.number(ads.visits)} note={t("stats.adsVisitsNote", { accounts: ads.accounts })} icon="ads_click" />
        <Stat id="ads-paid" label={t("stats.adsPaid")} value={f.eur(ads.paidCents)} note={t("stats.adsPaidNote", { customers: ads.customers })} icon="payments" />
        <Stat id="organic-visits" label={t("stats.organicVisits")} value={f.number(organic.visits)} note={t("stats.organicVisitsNote", { accounts: organic.accounts })} icon="search" />
        <Stat id="organic-paid" label={t("stats.organicPaid")} value={f.eur(organic.paidCents)} note={t("stats.organicPaidNote", { customers: organic.customers })} icon="payments" />
      </div>

      <div className="mt-4 space-y-1">
        <HelpLine icon="euro">{t("how.cost")}</HelpLine>
        <MoreInfo>
          <p>{t("how.ads")}</p>
          <p>{t("how.organic")}</p>
          <p>{to("how.counted")}</p>
          <p>{to("how.accounts")}</p>
        </MoreInfo>
      </div>

      {empty ? (
        <div className={`mt-6 ${CARD}`}>
          <EmptyState icon="ads_click" title={t("empty.title")} text={t("empty.text")} />
        </div>
      ) : (
        <>
          <section className={`mt-6 ${CARD} p-5`} aria-labelledby="per-day-heading">
            <h2 id="per-day-heading" className="text-sm font-semibold text-slate-900">
              {t("perDay.heading")}
            </h2>
            <HelpLine className="mt-1">{to("perDay.help", { days })}</HelpLine>
            <DayColumns
              days={report.daily}
              series={[
                { name: t("series.ads"), color: SERIES_COLORS[0] },
                { name: t("series.organic"), color: SERIES_COLORS[1] },
              ]}
              shortDay={shortDay}
              longDay={longDay}
              number={(value) => f.number(value)}
              texts={{ table: to("perDay.table"), day: to("perDay.day") }}
            />
          </section>

          <section className={`mt-6 overflow-hidden ${CARD}`} aria-labelledby="campaigns-heading">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 id="campaigns-heading" className="text-sm font-semibold text-slate-900">
                {t("campaigns.heading")}
              </h2>
              <HelpLine className="mt-1">{t("campaigns.help")}</HelpLine>
            </div>
            {report.campaigns.length === 0 ? (
              <p className="px-5 py-6 text-sm text-slate-500">{t("campaigns.none")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm" data-google-campaigns>
                  <thead className={TABLE_HEAD}>
                    <tr>
                      <th className="px-4 py-3">{to("columns.campaign")}</th>
                      <th className="px-4 py-3 text-end">{to("columns.visits")}</th>
                      <OutcomeHeads t={to} />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.campaigns.map((row) => (
                      <tr key={row.campaign} data-campaign={row.campaign} data-visits={row.visits} data-accounts={row.accounts}>
                        <td className="px-4 py-3 text-slate-900 [overflow-wrap:anywhere]">{text(row.campaign)}</td>
                        <td className="px-4 py-3 text-end font-mono text-xs tabular-nums">{f.number(row.visits)}</td>
                        <OutcomeCells figures={row} f={f} />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className={`mt-6 overflow-hidden ${CARD}`} aria-labelledby="terms-heading">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 id="terms-heading" className="text-sm font-semibold text-slate-900">
                {t("terms.heading")}
              </h2>
              <HelpLine className="mt-1">{t("terms.help")}</HelpLine>
            </div>
            {report.terms.length === 0 ? (
              <p className="px-5 py-6 text-sm text-slate-500">{t("campaigns.none")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-sm" data-google-terms>
                  <thead className={TABLE_HEAD}>
                    <tr>
                      <th className="px-4 py-3">{to("columns.term")}</th>
                      <th className="px-4 py-3">{to("columns.campaign")}</th>
                      <th className="px-4 py-3 text-end">{to("columns.visits")}</th>
                      <OutcomeHeads t={to} />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.terms.slice(0, 60).map((row) => (
                      <tr key={JSON.stringify([row.campaign, row.term])} data-term={row.term} data-visits={row.visits} data-accounts={row.accounts}>
                        <td className="px-4 py-3 text-slate-900 [overflow-wrap:anywhere]">{text(row.term)}</td>
                        <td className="px-4 py-3 text-xs text-slate-500 [overflow-wrap:anywhere]">{text(row.campaign)}</td>
                        <td className="px-4 py-3 text-end font-mono text-xs tabular-nums">{f.number(row.visits)}</td>
                        <OutcomeCells figures={row} f={f} />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className={`mt-6 overflow-hidden ${CARD}`} aria-labelledby="organic-heading">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 id="organic-heading" className="text-sm font-semibold text-slate-900">
                {t("organic.heading")}
              </h2>
              <HelpLine className="mt-1">{t("organic.help")}</HelpLine>
            </div>
            {report.landings.length === 0 ? (
              <p className="px-5 py-6 text-sm text-slate-500">{t("organic.none")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm" data-google-landings>
                  <thead className={TABLE_HEAD}>
                    <tr>
                      <th className="px-4 py-3">{to("columns.page")}</th>
                      <th className="px-4 py-3">{to("columns.visits")}</th>
                      <OutcomeHeads t={to} />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.landings.map((row) => (
                      <tr key={row.landing} data-landing={row.landing} data-visits={row.visits}>
                        <td className="px-4 py-3 font-mono text-xs text-slate-700 [overflow-wrap:anywhere]">{text(row.landing)}</td>
                        <td className="px-4 py-3">
                          <RankBar value={row.visits} longest={mostLandings} label={f.number(row.visits)} />
                        </td>
                        <OutcomeCells figures={row} f={f} />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
