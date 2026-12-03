import Link from "next/link";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import {
  ASSESSMENT_TIERS,
  DURATION_BANDS,
  MAX_RUN_BUDGET_CENTS,
  MIN_RUN_BUDGET_CENTS,
  availableWalletCents,
  briefingCount,
  formatBudget,
} from "@/lib/assessments";
import { AUTHORIZATION_VERSION, DEEP_AUTHORIZATION, STANDARD_AUTHORIZATION } from "@/lib/authorization";
import { formatUsd } from "@/lib/pricing";
import { supportEmail } from "@/lib/email-sender";
import { holdHost, holdIndex, queueSnapshot } from "@/lib/queue";
import { reportKeyFor } from "@/lib/run-lifecycle";
import { walletForDisplay } from "@/lib/wallet";
import { Icon } from "@/components/icon";
import { BTN_PRIMARY } from "@/lib/ui";
import { createAssessmentAction } from "../actions";
import { AllowlistNote } from "../allowlist-note";

export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  tier: "Choose a depth.",
  budget: "Enter the budget as an amount in dollars, for example 200.",
  "budget-min": "This budget is below the minimum for the depth you chose.",
  "budget-max": `A run budget is at most ${formatBudget(MAX_RUN_BUDGET_CENTS)}.`,
  consent: "Tick the authorization box to queue the assessment.",
  "consent-deep": "A Deep assessment needs your explicit consent for tests that change data. Tick the second box as well.",
  statement: "The authorization text was updated while this page was open. Read it again and confirm.",
  balance: "Your available balance is lower than this budget. Add balance or lower the cap.",
  domain: "Choose one of your verified domains.",
  expired: "The ownership proof for this domain has expired. Verify the domain again first.",
  key: "Set a report passphrase first. The final report is sealed to it.",
  hold: "This account is being reviewed. You cannot queue a new assessment until the review is closed.",
  "hold-domain": "This domain is being reviewed. You cannot queue a new assessment for it until the review is closed.",
  rate: "Too many assessment attempts. Try again later.",
  failed: "The assessment could not be queued and nothing was held. Try again.",
  deletion: "Your account is scheduled for deletion, so no new assessment can be queued. Cancel the deletion on your Account page first.",
};

function Requirement({ done, title, text, href, action }: { done: boolean; title: string; text: string; href: string; action: string }) {
  return (
    <div className="rounded-[2px] border border-slate-200 bg-white p-5">
      <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
        <span className={`h-1.5 w-1.5 rounded-full ${done ? "bg-emerald-500" : "bg-amber-400"}`} />
        {done ? "ready" : "needed"}
      </p>
      <p className="mt-3 text-sm font-semibold text-slate-900">{title}</p>
      <p className="mt-1 text-sm leading-6 text-slate-500">{text}</p>
      {done ? null : (
        <Link className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href={href}>
          {action} <Icon name="arrow_forward" size={15} />
        </Link>
      )}
    </div>
  );
}

export default async function NewAssessmentPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const now = new Date();
  const [wallet, domains, key, queue, holds] = await Promise.all([
    // The figure the wallet page shows: credit that passed its date is taken off first.
    walletForDisplay(user.id),
    prisma.domain.findMany({
      where: { userId: user.id, status: "VERIFIED", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      orderBy: { hostname: "asc" },
    }),
    reportKeyFor(user.id),
    queueSnapshot(),
    holdIndex(),
  ]);
  // Contract D8: an account or a domain under an open hold cannot queue (the action refuses it too).
  const underReview = holds.users.has(user.id);
  const reviewedHost = (hostname: string) => holds.hosts.has(holdHost(hostname));
  const freeDomains = domains.filter((domain) => !reviewedHost(domain.hostname));
  const available = availableWalletCents(wallet);
  const hasBalance = available >= MIN_RUN_BUDGET_CENTS;
  const canStart = hasBalance && domains.length > 0 && Boolean(key);
  // An account under review reads the sentence once, in the notice that replaces the form.
  const error = params.error && !(underReview && params.error === "hold") ? (ERRORS[params.error] ?? "Check the form and try again.") : null;
  const waiting = queue.line.length + queue.working.length;

  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">New assessment</p>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">Choose the depth.</h1>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
        The budget is a cap. We hold it while the run is open and release what is not used. The final report is sealed for your key.{" "}
        <Link className="text-blue-700 hover:underline" href="/sample-report">
          See what a report looks like.
        </Link>
      </p>

      {error ? (
        <div className="mt-6 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-700" role="alert">
          <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" />
          {error}
        </div>
      ) : null}

      {underReview ? (
        <div className="mt-8 flex items-start gap-3 rounded-[2px] border border-slate-200 bg-white p-5 text-sm leading-6 text-slate-700" role="status" data-under-review="account">
          <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
          <div>
            <p className="font-medium text-slate-900">{ERRORS.hold}</p>
            <p className="mt-1 text-slate-600">
              Assessments you queued before keep their place in the queue and their hold while they wait, and nothing is
              charged for them meanwhile. Questions about the review:{" "}
              <a className="text-blue-700 hover:underline" href={`mailto:${supportEmail()}`}>
                {supportEmail()}
              </a>
              .
            </p>
          </div>
        </div>
      ) : !canStart ? (
        <>
          <p className="mt-8 max-w-2xl text-sm leading-6 text-slate-600">
            Three things are needed before a run can be queued. Each one protects you: the balance sets a hard limit on what a
            run can cost, the domain check makes sure nobody can point the swarm at a site that is not theirs, and the report
            passphrase means only you can open the final report.
          </p>
          <div className="mt-4 grid gap-4 lg:grid-cols-3">
            <Requirement
              done={hasBalance}
              title="Balance"
              text={`Available ${formatUsd(available)}. A run needs at least ${formatBudget(MIN_RUN_BUDGET_CENTS)}.`}
              href="/wallet"
              action="Add balance"
            />
            <Requirement
              done={domains.length > 0}
              title="Verified domain"
              text="A target needs a domain with a valid ownership proof."
              href="/domains"
              action="Verify a domain"
            />
            <Requirement
              done={Boolean(key)}
              title="Report passphrase"
              text="The report is sealed to your key before it is stored. Without a key there is nothing to seal it to."
              href="/report-key"
              action="Set a passphrase"
            />
          </div>
        </>
      ) : (
        <form action={createAssessmentAction} className="group mt-8 space-y-6">
          <input type="hidden" name="statementVersion" value={AUTHORIZATION_VERSION} />

          <section className="rounded-[2px] border border-slate-200 bg-white p-5 sm:p-6">
            <h2 className="text-sm font-semibold text-slate-900">1. Target</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              Only domains with a valid ownership proof are listed. The proof is checked again when the run starts, so keep
              the DNS record, file or meta tag in place until the run is done.
            </p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {domains.map((domain) => {
                const reviewed = reviewedHost(domain.hostname);
                return (
                  <label
                    key={domain.id}
                    className={`flex items-center gap-3 rounded-[2px] border border-slate-200 p-3 text-sm has-[:checked]:border-blue-700 has-[:checked]:bg-blue-50 ${reviewed ? "bg-slate-50" : "cursor-pointer"}`}
                  >
                    <input
                      type="radio"
                      name="domainId"
                      value={domain.id}
                      required
                      disabled={reviewed}
                      defaultChecked={!reviewed && freeDomains.length === 1}
                    />
                    <span>
                      <span className="block font-medium text-slate-900">{domain.hostname}</span>
                      <span className="block text-xs text-slate-500">
                        {reviewed
                          ? "Under review. No new assessment for this domain until the review is closed."
                          : `proof valid until ${domain.expiresAt ? domain.expiresAt.toLocaleDateString("en-GB") : "further notice"}`}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
            <div className="mt-4 border-t border-slate-100 pt-4">
              <AllowlistNote />
            </div>
          </section>

          <section className="rounded-[2px] border border-slate-200 bg-white p-5 sm:p-6">
            <h2 className="text-sm font-semibold text-slate-900">2. Depth</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              Recon looks without touching anything. Pentest also tries to break in, read-only. Deep runs the full
              swarm and may prove impact by changing objects it creates itself, only with your explicit consent.
            </p>
            <div className="mt-4 grid gap-3 lg:grid-cols-3">
              {ASSESSMENT_TIERS.map((tier, index) => (
                <label key={tier.id} className="cursor-pointer rounded-[2px] border border-slate-200 p-4 has-[:checked]:border-blue-700 has-[:checked]:bg-blue-50">
                  <input type="radio" name="tier" value={tier.id} required defaultChecked={index === 1} className={tier.id === "DEEP" ? "tier-deep" : undefined} />
                  <span className="mt-2 flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900">{tier.name}</span>
                    <span className="font-mono text-[10px] text-slate-500">{formatBudget(tier.minBudgetCents)}+</span>
                  </span>
                  <span className="mt-2 block text-xs leading-5 text-slate-500">{tier.summary}</span>
                  <span className="mt-3 block text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{tier.briefings}</span>
                  <span className="mt-2 block text-[11px] text-slate-400">{tier.includes.join(" · ")}</span>
                </label>
              ))}
            </div>
          </section>

          <section className="rounded-[2px] border border-slate-200 bg-white p-5 sm:p-6">
            <h2 className="text-sm font-semibold text-slate-900">3. Budget cap</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              Available {formatUsd(available)}. A bigger cap buys more agent time and more live briefings, up to{" "}
              {briefingCount(MAX_RUN_BUDGET_CENTS)}. You pay for what the run uses and never more than the cap. A run that
              completes ends with a sealed final report.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm text-slate-600">
                <span className="font-mono">$</span>
                <input
                  name="budgetUsd"
                  type="number"
                  min={MIN_RUN_BUDGET_CENTS / 100}
                  max={MAX_RUN_BUDGET_CENTS / 100}
                  step="1"
                  required
                  placeholder="200"
                  className="w-32 rounded-[2px] border border-slate-300 px-3 py-2.5 font-mono text-sm outline-none focus:border-blue-700"
                />
              </label>
              <span className="text-xs text-slate-500">
                Between {formatBudget(MIN_RUN_BUDGET_CENTS)} and {formatBudget(MAX_RUN_BUDGET_CENTS)}, and at least the minimum of the depth. What a run does not use
                stays on your balance for as long as that credit is valid. The wallet page shows the dates.
              </span>
            </div>
            <div className="mt-5 border-t border-slate-100 pt-4">
              <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">How long a run usually takes</p>
              <div className="mt-2 grid gap-x-6 gap-y-1 text-xs text-slate-600 sm:grid-cols-2 lg:grid-cols-3">
                {DURATION_BANDS.map((band) => (
                  <p key={band.id}>
                    <span className="font-mono text-slate-900">{band.label}</span>: {band.typical}
                  </p>
                ))}
              </div>
              <p className="mt-2 text-xs leading-5 text-slate-500">
                Runs are handled first in, first out.{" "}
                {waiting === 0
                  ? "Nothing is waiting right now."
                  : `${waiting} run${waiting === 1 ? " is" : "s are"} in front of a new one right now.`}{" "}
                After you queue, the run page shows your position and an estimated start.
              </p>
            </div>
          </section>

          <section className="rounded-[2px] border border-slate-200 bg-white p-5 sm:p-6">
            <h2 className="text-sm font-semibold text-slate-900">4. Authorization</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              We keep a record of this authorization with every run: who gave it, when, and for which domain and depth.
            </p>
            <label className="mt-4 flex items-start gap-3 text-sm leading-6 text-slate-700">
              <input name="consent" type="checkbox" required className="mt-1" />
              <span>{STANDARD_AUTHORIZATION}</span>
            </label>
            <label className="mt-4 hidden items-start gap-3 text-sm leading-6 text-slate-700 group-has-[.tier-deep:checked]:flex">
              <input name="consentDeep" type="checkbox" className="mt-1" />
              <span>{DEEP_AUTHORIZATION}</span>
            </label>
          </section>

          <div className="flex flex-wrap items-center gap-4">
            <button className={`${BTN_PRIMARY} px-5 py-3 text-sm`} type="submit">
              Queue assessment
              <Icon name="arrow_forward" size={16} />
            </button>
            <p className="text-xs text-slate-500">You can follow the run live. We notify you the moment it starts.</p>
          </div>
        </form>
      )}
    </div>
  );
}
