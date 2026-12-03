import Link from "next/link";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { ASSESSMENT_TIERS, availableWalletCents, durationBand } from "@/lib/assessments";
import { AUTHORIZATION_VERSION, DEEP_AUTHORIZATION, STANDARD_AUTHORIZATION } from "@/lib/authorization";
import { ON_REQUEST, PACKAGES, RETEST_DAYS, formatPrice, priceLabel } from "@/lib/packages";
import type { PackageTier } from "@/lib/packages";
import { formatEur } from "@/lib/pricing";
import { supportEmail } from "@/lib/email-sender";
import { holdHost, holdIndex, queueSnapshot } from "@/lib/queue";
import { reportKeyFor } from "@/lib/run-lifecycle";
import { paymentProvider } from "@/lib/stripe-payments";
import { walletForDisplay } from "@/lib/wallet";
import { Icon } from "@/components/icon";
import { BTN_PRIMARY } from "@/lib/ui";
import { createAssessmentAction } from "../actions";
import { AllowlistNote } from "../allowlist-note";

export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  tier: "Choose a package.",
  consent: "Tick the authorization box to queue the assessment.",
  "consent-deep": "A Deep assessment needs your explicit consent for tests that change data. Tick the second box as well.",
  statement: "The authorization text was updated while this page was open. Read it again and confirm.",
  balance: "Your available balance no longer covers this package. Choose it again to pay for it at checkout.",
  domain: "Choose one of your verified domains.",
  expired: "The ownership proof for this domain has expired. Verify the domain again first.",
  key: "Set a report passphrase first. The final report is sealed to it.",
  hold: "This account is being reviewed. You cannot queue a new assessment until the review is closed.",
  "hold-domain": "This domain is being reviewed. You cannot queue a new assessment for it until the review is closed.",
  rate: "Too many assessment attempts. Try again later.",
  failed: "The assessment could not be queued and nothing was held. Try again.",
  checkout: "We could not start the checkout. Nothing was charged. Try again in a moment.",
  payments: "Payments are not available right now. Nothing was charged.",
  deletion: "Your account is scheduled for deletion, so no new assessment can be queued. Cancel the deletion on your Account page first.",
};

/** The radio of each package carries a class, so the form shows the button of the package that is chosen (CSS only). */
const RADIO_CLASS: Record<PackageTier, string> = { RECON: "pkg-recon", PENTEST: "pkg-pentest", DEEP: "tier-deep" };
const SHOW_WHEN_CHOSEN: Record<PackageTier, string> = {
  RECON: "hidden group-has-[.pkg-recon:checked]:inline-flex",
  PENTEST: "hidden group-has-[.pkg-pentest:checked]:inline-flex",
  DEEP: "hidden group-has-[.tier-deep:checked]:inline-flex",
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
  const provider = paymentProvider();
  // No balance is needed: a test that the balance does not cover is paid for at checkout.
  const canStart = domains.length > 0 && Boolean(key);
  // An account under review reads the sentence once, in the notice that replaces the form.
  const error = params.error && !(underReview && params.error === "hold") ? (ERRORS[params.error] ?? "Check the form and try again.") : null;
  const waiting = queue.line.length + queue.working.length;
  const support = supportEmail();
  const quoteHref = `mailto:${support}?subject=${encodeURIComponent(ON_REQUEST.mailSubject)}`;

  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">New assessment</p>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">Choose a package.</h1>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
        One fixed price per test, excluding VAT. When your balance covers the price, the test starts from it. Otherwise you
        pay for this test at checkout and it starts as soon as the payment is confirmed, with an invoice of its own. The final
        report is sealed for your key.{" "}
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
              <a className="text-blue-700 hover:underline" href={`mailto:${support}`}>
                {support}
              </a>
              .
            </p>
          </div>
        </div>
      ) : !canStart ? (
        <>
          <p className="mt-8 max-w-2xl text-sm leading-6 text-slate-600">
            Two things are needed before a test can start. Each one protects you: the domain check makes sure nobody can point
            the swarm at a site that is not theirs, and the report passphrase means only you can open the final report.
          </p>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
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
        <form action={createAssessmentAction} className="group mt-8 space-y-6" data-new-test>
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
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900">2. Package</h2>
              <p className="text-xs text-slate-500" data-available={available}>
                Your balance: {formatEur(available)} available
              </p>
            </div>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              The Quick scan maps the site and checks it with read-only requests. The Pentest runs the full swarm without
              changing data. The Deep test may also prove impact by changing objects it creates itself, only with your
              explicit consent. Prices exclude VAT; where VAT applies, Stripe adds it at checkout.
            </p>
            <p className="mt-2 text-xs leading-5 text-slate-500">
              A completed test costs its price, a clean result at most €15. A test that ends early or that you stop costs the
              work done, up to the price. What a run does not use stays on your balance for as long as that credit is valid.
              The wallet page shows the dates.
            </p>
            <p className="mt-2 text-xs leading-5 text-slate-500">
              A Pentest and a Deep test include one free retest of the same domain in the same package, to start from the page of
              the completed test within {RETEST_DAYS} days after it completes. The retest holds nothing and costs nothing.
            </p>
            <div className="mt-4 grid gap-3 lg:grid-cols-2 xl:grid-cols-4">
              {PACKAGES.map((entry) => {
                const tier = ASSESSMENT_TIERS.find((candidate) => candidate.id === entry.tier);
                return (
                  <label
                    key={entry.tier}
                    className="flex cursor-pointer flex-col rounded-[2px] border border-slate-200 p-4 has-[:checked]:border-blue-700 has-[:checked]:bg-blue-50"
                    data-package={entry.tier}
                  >
                    <input type="radio" name="tier" value={entry.tier} required defaultChecked={entry.tier === "PENTEST"} className={RADIO_CLASS[entry.tier]} />
                    <span className="mt-2 flex items-baseline justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900">{entry.name}</span>
                      <span className="font-mono text-sm text-slate-900" data-price={entry.priceCents}>
                        {priceLabel(entry)}
                      </span>
                    </span>
                    <span className="mt-2 block text-xs leading-5 text-slate-500">{entry.summary}</span>
                    <ul className="mt-3 space-y-1.5">
                      {entry.contents.map((item) => (
                        <li key={item} className="flex gap-2 text-[11px] leading-5 text-slate-600">
                          <Icon name="check" size={14} className="mt-0.5 shrink-0 text-blue-700" />
                          {item}
                        </li>
                      ))}
                    </ul>
                    {tier ? <span className="mt-3 block text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{tier.briefings}</span> : null}
                    <span className="mt-2 block text-[11px] text-slate-400">Usually {durationBand(entry.priceCents).typical} once it starts</span>
                  </label>
                );
              })}
              <div className="flex flex-col rounded-[2px] border border-slate-200 p-4" data-package="on-request">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900">{ON_REQUEST.name}</span>
                  <span className="text-sm text-slate-900">{ON_REQUEST.priceLabel}</span>
                </span>
                <span className="mt-2 block text-xs leading-5 text-slate-500">{ON_REQUEST.summary}</span>
                <ul className="mt-3 space-y-1.5">
                  {ON_REQUEST.contents.map((item) => (
                    <li key={item} className="flex gap-2 text-[11px] leading-5 text-slate-600">
                      <Icon name="check" size={14} className="mt-0.5 shrink-0 text-blue-700" />
                      {item}
                    </li>
                  ))}
                </ul>
                <a className="mt-auto inline-flex items-center gap-2 pt-4 text-sm font-medium text-blue-700 hover:underline" href={quoteHref} data-quote>
                  Ask for a quote <Icon name="arrow_forward" size={15} />
                </a>
              </div>
            </div>
            <p className="mt-4 border-t border-slate-100 pt-4 text-xs leading-5 text-slate-500">
              Runs are handled first in, first out.{" "}
              {waiting === 0
                ? "Nothing is waiting right now."
                : `${waiting} run${waiting === 1 ? " is" : "s are"} in front of a new one right now.`}{" "}
              After you queue, the run page shows your position and an estimated start.
            </p>
          </section>

          <section className="rounded-[2px] border border-slate-200 bg-white p-5 sm:p-6">
            <h2 className="text-sm font-semibold text-slate-900">3. Authorization</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              We keep a record of this authorization with every run: who gave it, when, and for which domain and package.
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
            {PACKAGES.map((entry) => {
              const fromBalance = available >= entry.priceCents;
              const payable = fromBalance || provider !== "none";
              return (
                <span key={entry.tier} className={SHOW_WHEN_CHOSEN[entry.tier]}>
                  <button
                    className={`${BTN_PRIMARY} px-5 py-3 text-sm`}
                    type="submit"
                    disabled={!payable}
                    data-start={entry.tier}
                    data-from-balance={fromBalance ? "1" : "0"}
                  >
                    {fromBalance ? `Start with ${formatPrice(entry.priceCents)} from your balance` : `Pay ${formatPrice(entry.priceCents)} and start`}
                    <Icon name="arrow_forward" size={16} />
                  </button>
                </span>
              );
            })}
            <p className="text-xs text-slate-500">
              {provider === "none" && PACKAGES.some((entry) => available < entry.priceCents)
                ? "Payments are not available right now. A package your balance covers can still start."
                : "You can follow the run live. We notify you the moment it starts."}
            </p>
          </div>
        </form>
      )}
    </div>
  );
}
