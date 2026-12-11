import Link from "next/link";
import { MoreInfo } from "@/components/portal/more-info";
import { KeptInput, LinkIcon, StepFooter, StepLink, StepScreen, StepSubmit } from "@/components/portal/step-flow";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { devFlag } from "@/lib/dev-flags";
import { reportKeyFor } from "@/lib/run-lifecycle";
import { STEP_INPUT } from "@/lib/ui";
import { METHOD_NAMES, domainState, domainsOfAccount, methodLabel } from "@/lib/verification";
import { addDomainAction } from "./actions";
import { errorMessage, noticeMessage } from "./messages";
import { DomainScreens } from "./panel";
import { Flash, StateChip } from "./ui";
import { ClientMessages } from "@/i18n/client-messages";
import { getI18n, getLocale, getT } from "@/i18n/server";

// One screen at a time, one address per screen:
//   /domains                              the domains of the account, or the first step when there are none
//   /domains?add=1                        step 1: which domain
//   /domains?domain=<id>                  where that domain stands: step 2 while nothing proves it
//   /domains?domain=<id>&method=choose    step 2: how to prove it
//   /domains?domain=<id>&method=dns       step 3: what to do for that method (./panel.tsx)
//   /domains?domain=<id>&remove=confirm   the question before a domain is removed
// The steps are presentation only. Every action (./actions.ts) checks everything itself.

export const dynamic = "force-dynamic";
export async function generateMetadata() {
  const name = (await getT("portal.shell.nav"))("domains");
  return { title: `${name.charAt(0).toLocaleUpperCase(await getLocale())}${name.slice(1)} | hackmywebsite.ai` };
}

const DAY = 24 * 60 * 60 * 1000;

export default async function DomainsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const params = await searchParams;
  const { t } = await getI18n("portal.domains");
  const one = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : undefined);

  // A domain the customer removed is gone from the page; its row and records stay (D18).
  const domains = await domainsOfAccount(user.id);
  const selected = domains.find((domain) => domain.id === one("domain")) ?? null;
  const error = errorMessage(one("error"), t);
  const notice = noticeMessage(one("notice"), t);
  const message = error ? <Flash tone="error">{error}</Flash> : notice ? <Flash tone="ok">{notice}</Flash> : null;

  if (selected) {
    return (
      <ClientMessages namespaces={["portal.steps"]}>
        <DomainScreens
          domain={selected}
          accountEmail={user.email || ""}
          hasKey={Boolean(await reportKeyFor(user.id))}
          method={one("method")}
          step={one("step")}
          confirmRemove={one("remove") === "confirm"}
          error={one("error")}
          notice={one("notice")}
          devVerification={devFlag("ALLOW_DEV_VERIFICATION")}
        />
      </ClientMessages>
    );
  }

  // What went wrong with a domain that is being added is shown where it is added.
  const adding = domains.length === 0 || one("add") === "1" || (error && one("error") !== "domain");
  return (
    <ClientMessages namespaces={["portal.steps"]}>
      {adding ? <AddDomain back={domains.length > 0 ? "/domains" : undefined} message={message} /> : <DomainList userId={user.id} domains={domains} message={message} />}
    </ClientMessages>
  );
}

/** Step 1: which domain. */
async function AddDomain({ back, message }: { back?: string; message: React.ReactNode }) {
  const { t } = await getI18n("portal.domains");
  const tAll = (await getI18n()).t;
  return (
    <StepScreen flow="domain" id="add" step={1} total={3} back={back} title={t("ask.domain")} notice={message}>
      <form action={addDomainAction}>
        <KeptInput
          name="hostname"
          required
          placeholder="example.com"
          aria-label={t("domainOrUrl")}
          autoComplete="off"
          autoCapitalize="none"
          inputMode="url"
          spellCheck={false}
          className={`mt-6 ${STEP_INPUT}`}
        />
        <MoreInfo className="mt-4" label={tAll("portal.explainer.more")}>
          {t("addNote")}
        </MoreInfo>
        <StepFooter>
          <StepSubmit data-step-next>{tAll("portal.steps.next")}</StepSubmit>
        </StepFooter>
      </form>
    </StepScreen>
  );
}

/** The domains of the account, each a way into its own screen. */
async function DomainList({ userId, domains, message }: { userId: string; domains: Awaited<ReturnType<typeof domainsOfAccount>>; message: React.ReactNode }) {
  const now = new Date();
  const { t, f } = await getI18n("portal.domains");
  const day = (date: Date) => date.toLocaleDateString(f.intl, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const method = (m: string | null | undefined) => (m && Object.hasOwn(METHOD_NAMES, m) ? t(`methods.${m}`) : methodLabel(m));
  const [openRequests, parked] = await Promise.all([
    prisma.domainVerification.findMany({ where: { method: "manual", usedAt: null, domain: { userId } }, select: { domainId: true } }),
    // Assessments that wait for a domain to be verified again.
    prisma.run.findMany({ where: { userId, status: "PENDING_VERIFICATION" }, select: { domainId: true } }),
  ]);
  const inReview = new Set(openRequests.map((request) => request.domainId));
  const waiting = new Map<string, number>();
  for (const run of parked) waiting.set(run.domainId, (waiting.get(run.domainId) ?? 0) + 1);

  return (
    <StepScreen flow="domain" id="list" title={t("title")} notice={message}>
      <section aria-label={t("listLabel")} className="mt-6 grid gap-3">
        {domains.map((domain) => {
          const state = domainState(domain, now);
          const shown = state === "pending" && inReview.has(domain.id) ? "review" : state;
          const daysLeft = domain.expiresAt ? Math.ceil((domain.expiresAt.getTime() - now.getTime()) / DAY) : null;
          const line =
            state === "verified" && domain.expiresAt
              ? `${t("validUntil", { method: method(domain.verifiedMethod), date: day(domain.expiresAt) })}${daysLeft !== null && daysLeft <= 14 ? ` ${t("daysLeft", { count: daysLeft })}` : ""}`
              : state === "expired"
                ? domain.expiresAt
                  ? t("expiredOn", { date: day(domain.expiresAt) })
                  : t("expired")
                : state === "revoked"
                  ? t("revoked")
                  : null;
          return (
            <div key={domain.id} className="relative rounded-[2px] border border-slate-200 bg-white p-4 transition-colors hover:border-slate-400">
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <h2 className="min-w-0 text-base font-semibold break-all text-slate-900">{domain.hostname}</h2>
                <StateChip state={shown} label={t(`state.${shown}`)} />
              </div>
              {line ? <p className="mt-1 text-xs leading-5 text-slate-500">{line}</p> : null}
              {waiting.get(domain.id) ? (
                <p data-waiting-runs className="mt-1 text-xs leading-5 text-slate-600">
                  {t("waitingRuns", { count: waiting.get(domain.id) ?? 0 })}
                </p>
              ) : null}
              {/* The whole card can be pressed. */}
              <Link className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-blue-700 after:absolute after:inset-0 hover:underline" href={`/domains?domain=${domain.id}`}>
                {state === "verified" ? t("proofAndRenewal") : state === "pending" ? t("verifyThis") : t("verifyAgain")}
                <LinkIcon size={16} />
              </Link>
            </div>
          );
        })}
      </section>
      <StepFooter>
        <StepLink href="/domains?add=1" icon="add">
          {t("addButton")}
        </StepLink>
      </StepFooter>
    </StepScreen>
  );
}
