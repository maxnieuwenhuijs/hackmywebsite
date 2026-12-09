import Link from "next/link";
import { Icon } from "@/components/icon";
import { IconLines, MoreInfo } from "@/components/portal/more-info";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { devFlag } from "@/lib/dev-flags";
import { BTN_PRIMARY } from "@/lib/ui";
import { METHOD_NAMES, domainState, domainsOfAccount, methodLabel } from "@/lib/verification";
import { addDomainAction } from "./actions";
import { errorMessage, noticeMessage } from "./messages";
import { DomainPanel, isTab } from "./panel";
import { Flash, INPUT, Label, StateChip } from "./ui";
import { getI18n } from "@/i18n/server";

export const dynamic = "force-dynamic";
export const metadata = { title: "Domains | hackmywebsite.ai" };

const DAY = 24 * 60 * 60 * 1000;

export default async function DomainsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const params = await searchParams;
  const { t, f } = await getI18n("portal.domains");
  const day = (date: Date) => date.toLocaleDateString(f.intl, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const method = (m: string | null | undefined) => (m && Object.hasOwn(METHOD_NAMES, m) ? t(`methods.${m}`) : methodLabel(m));
  const one = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : undefined);

  const now = new Date();
  const [domains, openRequests, parked] = await Promise.all([
    // A domain the customer removed is gone from the page; its row and records stay (D18).
    domainsOfAccount(user.id),
    prisma.domainVerification.findMany({ where: { method: "manual", usedAt: null, domain: { userId: user.id } }, select: { domainId: true } }),
    // Assessments that wait for a domain to be verified again.
    prisma.run.findMany({ where: { userId: user.id, status: "PENDING_VERIFICATION" }, select: { domainId: true } }),
  ]);
  const inReview = new Set(openRequests.map((request) => request.domainId));
  const waiting = new Map<string, number>();
  for (const run of parked) waiting.set(run.domainId, (waiting.get(run.domainId) ?? 0) + 1);
  const selected = one("domain") ? domains.find((domain) => domain.id === one("domain")) ?? null : null;
  const requestedMethod = one("method");
  const tab = isTab(requestedMethod) ? requestedMethod : "dns";
  const error = errorMessage(one("error"), t);
  const notice = noticeMessage(one("notice"), t);
  const noticeIsWarning = one("notice") === "queued";

  // The five ways to prove control, one short line each, and why we ask. Closed: the panel of a domain explains its method in full.
  const howItWorks = (
    <MoreInfo className="mt-8" label={t("explainer.title")}>
      <IconLines
        lines={[
          ["dns", <><span className="font-medium text-slate-900">{t("methods.dns")}</span>: {t("explainer.dns")}</>],
          ["description", <><span className="font-medium text-slate-900">{t("methods.file")}</span>: {t("explainer.file")}</>],
          ["code", <><span className="font-medium text-slate-900">{t("methods.meta")}</span>: {t("explainer.meta")}</>],
          ["mail", <><span className="font-medium text-slate-900">{t("methods.email")}</span>: {t("explainer.email")}</>],
          ["draw", <><span className="font-medium text-slate-900">{t("methods.manual")}</span>: {t("explainer.manual")}</>],
        ]}
      />
      <IconLines
        className="mt-3 border-t border-slate-200 pt-3"
        lines={[
          ["gpp_maybe", t("explainer.why")],
          ["looks_one", t("explainer.oneProof")],
          ["event", t("explainer.valid")],
          ["push_pin", t("explainer.keep")],
        ]}
      />
    </MoreInfo>
  );

  return (
    <div>
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">{t("title")}</h1>
      </div>

      {/* The main action of the page comes first: adding a domain. */}
      <div className="mt-6 rounded-[2px] border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-semibold text-slate-900">{t("addTitle")}</h2>
        <form action={addDomainAction} className="mt-3">
          <Label htmlFor="hostname">{t("domainOrUrl")}</Label>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
            <input id="hostname" name="hostname" required placeholder="example.com" autoComplete="off" autoCapitalize="none" spellCheck={false} className={`${INPUT} sm:max-w-md`} />
            <button className={`${BTN_PRIMARY} shrink-0 px-4 py-2.5 text-sm sm:mt-1.5`} type="submit">
              {t("addButton")}
              <Icon name="add" size={16} />
            </button>
          </div>
          <IconLines className="mt-3" lines={[["info", t("addNote")]]} />
        </form>
      </div>

      {error ? <Flash tone="error">{error}</Flash> : null}
      {!error && notice ? <Flash tone={noticeIsWarning ? "info" : "ok"}>{notice}</Flash> : null}

      {selected ? (
        <DomainPanel
          domain={selected}
          accountEmail={user.email || ""}
          method={tab}
          devVerification={devFlag("ALLOW_DEV_VERIFICATION")}
          confirmRemove={one("remove") === "confirm"}
        />
      ) : null}

      <div className="mt-6">
        <section aria-label={t("listLabel")} className="space-y-3">
          {domains.length === 0 ? (
            <div className="flex items-start gap-3 rounded-[2px] border border-dashed border-slate-300 bg-white p-5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[2px] border border-slate-200 text-slate-400">
                <Icon name="verified_user" size={20} />
              </span>
              <div>
                <p className="text-sm font-medium text-slate-900">{t("emptyTitle")}</p>
                <p className="mt-1 max-w-xl text-sm leading-6 text-slate-500">{t("emptyText")}</p>
              </div>
            </div>
          ) : (
            domains.map((domain) => {
              const state = domainState(domain, now);
              const daysLeft = domain.expiresAt ? Math.ceil((domain.expiresAt.getTime() - now.getTime()) / DAY) : null;
              const isSelected = selected?.id === domain.id;
              return (
                <div key={domain.id} className={`rounded-[2px] border bg-white p-5 ${isSelected ? "border-blue-700" : "border-slate-200"}`}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="break-all text-sm font-semibold text-slate-900">{domain.hostname}</h2>
                      <p className="mt-1 text-xs leading-5 text-slate-500">
                        {state === "verified" && domain.expiresAt
                          ? `${t("validUntil", { method: method(domain.verifiedMethod), date: day(domain.expiresAt) })}${daysLeft !== null && daysLeft <= 14 ? ` ${t("daysLeft", { count: daysLeft })}` : ""}`
                          : state === "expired"
                            ? domain.expiresAt
                              ? t("expiredOn", { date: day(domain.expiresAt) })
                              : t("expired")
                            : state === "revoked"
                              ? t("revoked")
                              : inReview.has(domain.id)
                                ? t("inReview")
                                : t("notVerified")}
                      </p>
                      {waiting.get(domain.id) ? (
                        <p data-waiting-runs className="mt-1 text-xs leading-5 text-slate-600">
                          {t("waitingRuns", { count: waiting.get(domain.id) ?? 0 })}
                        </p>
                      ) : null}
                    </div>
                    <StateChip state={state === "pending" && inReview.has(domain.id) ? "review" : state} label={t(`state.${state === "pending" && inReview.has(domain.id) ? "review" : state}`)} />
                  </div>
                  <Link className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline" href={`/domains?domain=${domain.id}`}>
                    {state === "verified" ? t("proofAndRenewal") : state === "pending" ? t("verifyThis") : t("verifyAgain")}
                    <Icon name="arrow_forward" size={14} />
                  </Link>
                </div>
              );
            })
          )}
        </section>
      </div>

      {howItWorks}
    </div>
  );
}
