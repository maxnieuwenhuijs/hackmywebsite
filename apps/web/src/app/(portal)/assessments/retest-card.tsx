import Link from "next/link";
import { AUTHORIZATION_VERSION, DEEP_AUTHORIZATION, RETEST_AUTHORIZATION } from "@/lib/authorization";
import { prisma } from "@/lib/db";
import { packageForTier } from "@/lib/packages";
import { holdHost, holdIndex } from "@/lib/queue";
import { retestOffer } from "@/lib/retests";
import { getI18n, getT } from "@/i18n/server";
import type { Formatters, Translate } from "@/i18n/translator";
import { reportKeyFor } from "@/lib/run-lifecycle";
import { Icon } from "@/components/icon";
import { BTN_PRIMARY } from "@/lib/ui";
import { startRetestAction } from "./actions";
import { StatusChip } from "./status-chip";

export { meterCents } from "@/lib/retests";

// The free retest on the page of a run (src/lib/retests.ts): on a completed Pentest or Deep test the offer, the
// form and later the link to the retest; on a retest the link back to the test it belongs to. Every sentence
// here says what the code does: no hold, no charge, one retest per test, within the days of the package.

const ERROR_KEYS = ["consent", "consent-deep", "statement", "rate", "expired", "not-included", "not-complete", "domain", "domain-expired", "hold", "hold-domain", "key", "deletion", "failed"];

const DAY = { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" } as const;

/** "2 January 2027 at 14:05 UTC". */
function moment(date: Date, t: Translate, f: Formatters): string {
  return t("moment", { day: f.date(date, DAY), time: f.time(date, { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) });
}

function Card({ state, title, chip, children }: { state: string; title: string; chip: string; children: React.ReactNode }) {
  return (
    <section id="retest" className="mt-6 rounded-[2px] border border-slate-200 bg-white p-5" data-retest={state}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2 py-1 text-xs font-semibold uppercase tracking-[0.06em] text-slate-700">
          <span className={`h-1.5 w-1.5 rounded-full ${state === "available" ? "bg-emerald-500" : state === "expired" ? "bg-slate-300" : "bg-blue-500"}`} />
          {chip}
        </span>
      </div>
      {children}
    </section>
  );
}

export async function RetestCard({
  run,
  userId,
  error,
}: {
  run: { id: string; tier: string; status: string; host: string; finishedAt: Date | null; retestOfRunId: string | null; domain: { hostname: string } };
  userId: string;
  error?: string;
}) {
  const { t, f } = await getI18n("portal.run.retest");
  const title = t("title");
  const err = (code: string) => t(`errors.${code}`);
  const root = await getT();
  const testName = (tier: string | undefined) => (tier && packageForTier(tier) ? root(`packages.${tier}.testName`) : "");
  // A retest names the test it belongs to.
  if (run.retestOfRunId) {
    const original = await prisma.run.findFirst({
      where: { id: run.retestOfRunId, userId },
      select: { id: true, tier: true, finishedAt: true },
    });
    const sold = testName(original?.tier ?? run.tier);
    const test = sold || t("test");
    return (
      <Card state="of" title={title} chip={t("chipIncluded")}>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
          {original?.finishedAt
            ? t("ofCompleted", { test, host: run.host, date: f.date(original.finishedAt, DAY) })
            : t("of", { test, host: run.host })}
        </p>
        {original ? (
          <Link className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href={`/assessments/${original.id}`} data-retest-of={original.id}>
            {t("openOriginal")} <Icon name="arrow_forward" size={15} />
          </Link>
        ) : null}
      </Card>
    );
  }

  const sold = packageForTier(run.tier);
  if (!sold?.retestDays) return null;
  const retest = await prisma.run.findUnique({ where: { retestOfRunId: run.id }, select: { id: true, status: true, queuedAt: true } });
  const offer = retestOffer(run, retest);
  const problem = error ? (ERROR_KEYS.includes(error) ? err(error) : t("errors.unknown")) : null;
  const alert = problem ? (
    <p className="mt-3 flex items-start gap-2 text-sm leading-6 text-slate-700" role="alert">
      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" />
      {problem}
    </p>
  ) : null;

  if (offer.state === "none") return null;
  if (offer.state === "used") {
    return (
      <Card state="used" title={title} chip={t("chipUsed")}>
        {alert}
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
          {t("used", { date: f.date(offer.retest.queuedAt, DAY) })}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Link className="inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href={`/assessments/${offer.retest.id}`} data-retest-link={offer.retest.id}>
            {t("openRetest")} <Icon name="arrow_forward" size={15} />
          </Link>
          <StatusChip status={offer.retest.status} />
        </div>
      </Card>
    );
  }
  if (offer.state === "expired") {
    return (
      <Card state="expired" title={title} chip={t("chipExpired")}>
        {alert}
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
          {t("expired", { until: moment(offer.until, t, f), host: run.host })}
        </p>
      </Card>
    );
  }

  // Available: what a retest needs right now, as any test needs it.
  const now = new Date();
  const [domain, key, holds, owner] = await Promise.all([
    prisma.domain.findFirst({
      where: { userId, hostname: run.domain.hostname, status: "VERIFIED", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      select: { id: true },
    }),
    reportKeyFor(userId),
    holdIndex(),
    prisma.user.findUnique({ where: { id: userId }, select: { status: true } }),
  ]);
  const reviewed = holds.users.has(userId) || holds.hosts.has(holdHost(run.domain.hostname));
  const deep = run.tier === "DEEP";
  return (
    <Card state="available" title={title} chip={t("chipIncluded")}>
      {alert}
      <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
        {t("available", { test: testName(run.tier), host: run.host, until: moment(offer.until, t, f) })}
      </p>
      {owner?.status !== "ACTIVE" ? (
        <p className="mt-3 text-sm leading-6 text-slate-600">{err("deletion")}</p>
      ) : reviewed ? (
        <p className="mt-3 text-sm leading-6 text-slate-600" data-retest-blocked="review">
          {holds.users.has(userId) ? err("hold") : err("hold-domain")}
        </p>
      ) : !domain ? (
        <p className="mt-3 text-sm leading-6 text-slate-600" data-retest-blocked="domain">
          {t("blockedDomain", { host: run.domain.hostname })}{" "}
          <Link className="font-medium text-blue-700 hover:underline" href="/domains">
            {t("verifyDomain")}
          </Link>
        </p>
      ) : !key ? (
        <p className="mt-3 text-sm leading-6 text-slate-600" data-retest-blocked="key">
          {t("blockedKey")}{" "}
          <Link className="font-medium text-blue-700 hover:underline" href="/report-key">
            {t("setPassphrase")}
          </Link>
        </p>
      ) : (
        <form action={startRetestAction} className="mt-4 space-y-3" data-start-retest>
          <input type="hidden" name="runId" value={run.id} />
          <input type="hidden" name="statementVersion" value={AUTHORIZATION_VERSION} />
          <label className="flex items-start gap-3 text-sm leading-6 text-slate-700">
            <input name="consent" type="checkbox" required className="mt-1" />
            <span>{RETEST_AUTHORIZATION}</span>
          </label>
          {deep ? (
            <label className="flex items-start gap-3 text-sm leading-6 text-slate-700">
              <input name="consentDeep" type="checkbox" required className="mt-1" />
              <span>{DEEP_AUTHORIZATION}</span>
            </label>
          ) : null}
          <button className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`} type="submit" data-retest-start>
            {t("start")}
            <Icon name="arrow_forward" size={16} />
          </button>
        </form>
      )}
    </Card>
  );
}
