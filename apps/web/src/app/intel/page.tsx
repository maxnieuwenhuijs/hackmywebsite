import type { Metadata } from "next";
import { Icon } from "@/components/icon";
import { Reveal } from "@/components/reveal";
import { SiteHeader } from "@/components/site-header";
import { getI18n, getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { dataClassKey, getKevCatalog, getRecentBreaches } from "@/lib/vuln-intel";
import type { BreachSummary, KevEntry } from "@/lib/vuln-intel";

// The two public feeds change slowly and both fetchers cache for six hours. An hourly page
// refresh is ample, and it keeps a third-party hiccup from reaching the visitor.
export const revalidate = 3600;

const EXPLOITS_ON_PAGE = 12;
const BREACHES_ON_PAGE = 12;

const NVD_URL = "https://nvd.nist.gov/vuln/detail/";
const CISA_SOURCE_URL = "https://www.cisa.gov/known-exploited-vulnerabilities-catalog";
const HIBP_SOURCE_URL = "https://haveibeenpwned.com/PwnedWebsites";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT("intel");
  return { title: t("metaTitle"), description: t("metaDescription"), alternates: { canonical: "/intel" } };
}

/** A plain "YYYY-MM-DD" from a feed at noon UTC, so the visitor's date for it never shifts a day. */
function feedDate(value: string): Date | null {
  if (!value) return null;
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00Z` : value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The newest entries first. KEV's own date format sorts as text. */
function newestExploits(byCve: Map<string, KevEntry>, limit: number): KevEntry[] {
  return [...byCve.values()]
    .sort((a, b) => b.dateAdded.localeCompare(a.dateAdded))
    .slice(0, limit);
}

/** A kind of leaked data in the visitor's language. One we have no text for stays as the source names it. */
function dataClassText(name: string, t: Translate): string {
  const key = dataClassKey(name);
  const text = t(key);
  return text.endsWith(key) ? name : text;
}

function hibpEntryUrl(name: string): string {
  return `${HIBP_SOURCE_URL}#${encodeURIComponent(name)}`;
}

function SourceLink({ href, label }: { href: string; label: string }) {
  return (
    <p className="mt-6 text-xs text-slate-500">
      <a className="inline-flex items-center gap-1.5 text-blue-700 hover:underline" href={href} target="_blank" rel="noopener">
        {label}
        <Icon name="open_in_new" size={13} />
      </a>
    </p>
  );
}

export default async function IntelPage() {
  const { t, f } = await getI18n("intel");
  // Both fetchers are fail-open: a source that is down comes back as `unavailable`, never as a
  // throw. The catches are the last belt and braces, so a bug in a feed can never break the page.
  const [kev, breachFeed] = await Promise.all([
    getKevCatalog().catch(() => ({ byCve: new Map<string, KevEntry>(), fetchedAt: null, unavailable: true })),
    getRecentBreaches(BREACHES_ON_PAGE).catch(() => ({ breaches: [], fetchedAt: null, unavailable: true })),
  ]);
  const exploits = kev.unavailable
    ? []
    : newestExploits(kev.byCve, EXPLOITS_ON_PAGE).map((entry) => ({ ...entry, added: feedDate(entry.dateAdded) }));
  const breaches: BreachSummary[] = breachFeed.breaches;

  return (
    <main className="bg-white">
      <SiteHeader />

      <section className="border-b border-slate-200 pb-16 pt-32 sm:pt-36">
        <div className="mx-auto max-w-4xl px-6">
          <h1 className="text-[clamp(1.9rem,4.6vw,3rem)] font-medium leading-[1.08] tracking-[-0.03em] text-slate-900">
            {t("title")}
          </h1>
          <p className="mt-4 max-w-2xl text-base leading-7 text-slate-500">{t("intro")}</p>
        </div>
      </section>

      <section className="border-b border-slate-200 py-16 sm:py-20">
        <div className="mx-auto max-w-4xl px-6">
          <Reveal>
            <div className="flex items-center gap-2">
              <Icon name="bug_report" size={20} className="text-blue-700" />
              <h2 className="text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">{t("exploits.title")}</h2>
            </div>
            <p className="mt-4 max-w-2xl text-base leading-7 text-slate-600">{t("exploits.intro")}</p>
          </Reveal>

          {kev.unavailable ? (
            <p className="mt-8 rounded-[2px] border border-slate-200 bg-slate-50 p-5 text-sm leading-6 text-slate-600">{t("unavailable")}</p>
          ) : exploits.length === 0 ? (
            <p className="mt-8 text-sm leading-6 text-slate-500">{t("exploits.empty")}</p>
          ) : (
            <ul className="mt-8 divide-y divide-slate-100 overflow-hidden rounded-[2px] border border-slate-200 bg-white">
              {exploits.map((entry, index) => (
                <Reveal as="li" key={entry.cveID} delay={(index % 3) * 60}>
                  <div className="flex flex-wrap items-start justify-between gap-3 p-5">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <a
                          className="font-mono text-xs font-semibold text-blue-700 hover:underline"
                          href={`${NVD_URL}${entry.cveID}`}
                          target="_blank"
                          rel="noopener"
                        >
                          {entry.cveID}
                        </a>
                        <span className="text-xs text-slate-400">{entry.added ? f.date(entry.added) : null}</span>
                      </p>
                      <p className="mt-1 text-sm font-medium text-slate-900">{entry.vulnerabilityName}</p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {[entry.vendorProject, entry.product].filter(Boolean).join(" / ")}
                      </p>
                    </div>
                    {entry.knownRansomwareCampaignUse.toLowerCase() === "known" ? (
                      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-[2px] border border-red-200 bg-red-50 px-2 py-1 text-xs font-medium text-red-700">
                        <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
                        {t("ransomware")}
                      </span>
                    ) : null}
                  </div>
                </Reveal>
              ))}
            </ul>
          )}

          <SourceLink href={CISA_SOURCE_URL} label={t("exploits.source")} />
        </div>
      </section>

      <section className="border-b border-slate-200 bg-slate-50 py-16 sm:py-20">
        <div className="mx-auto max-w-4xl px-6">
          <Reveal>
            <div className="flex items-center gap-2">
              <Icon name="shield_person" size={20} className="text-blue-700" />
              <h2 className="text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">{t("breaches.title")}</h2>
            </div>
            <p className="mt-4 max-w-2xl text-base leading-7 text-slate-600">{t("breaches.intro")}</p>
          </Reveal>

          {breachFeed.unavailable ? (
            <p className="mt-8 rounded-[2px] border border-slate-200 bg-white p-5 text-sm leading-6 text-slate-600">{t("unavailable")}</p>
          ) : breaches.length === 0 ? (
            <p className="mt-8 text-sm leading-6 text-slate-500">{t("breaches.empty")}</p>
          ) : (
            <ul className="mt-8 grid gap-4 sm:grid-cols-2">
              {breaches.map((breach, index) => {
                const breachDate = feedDate(breach.BreachDate);
                return (
                  <Reveal as="li" key={breach.Name || breach.Title || index} delay={(index % 2) * 60}>
                    <div className="card-lift h-full rounded-[2px] border border-slate-200 bg-white p-5">
                      <a
                        className="text-base font-semibold text-slate-900 hover:text-blue-700"
                        href={hibpEntryUrl(breach.Name)}
                        target="_blank"
                        rel="noopener"
                      >
                        {breach.Title}
                      </a>
                      <p className="mt-0.5 break-all text-xs text-slate-500">{breach.Domain}</p>
                      <p className="mt-3 text-xs text-slate-500">
                        {breachDate ? `${f.date(breachDate)} · ` : ""}
                        {t("affected", { count: breach.PwnCount })}
                      </p>
                      {breach.DataClasses.length > 0 ? (
                        <p className="mt-2 text-xs leading-5 text-slate-600">{breach.DataClasses.map((name) => dataClassText(name, t)).join(", ")}</p>
                      ) : null}
                    </div>
                  </Reveal>
                );
              })}
            </ul>
          )}

          <SourceLink href={HIBP_SOURCE_URL} label={t("breaches.source")} />
        </div>
      </section>
    </main>
  );
}
