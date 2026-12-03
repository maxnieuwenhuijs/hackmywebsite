import Link from "next/link";
import { AUTHORIZATION_VERSION, DEEP_AUTHORIZATION, RETEST_AUTHORIZATION } from "@/lib/authorization";
import { prisma } from "@/lib/db";
import { packageForTier } from "@/lib/packages";
import { holdHost, holdIndex } from "@/lib/queue";
import { retestDay, retestOffer } from "@/lib/retests";
import { reportKeyFor } from "@/lib/run-lifecycle";
import { Icon } from "@/components/icon";
import { BTN_PRIMARY } from "@/lib/ui";
import { startRetestAction } from "./actions";
import { StatusChip } from "./status-chip";

export { meterCents } from "@/lib/retests";

// The free retest on the page of a run (src/lib/retests.ts): on a completed Pentest or Deep test the offer, the
// form and later the link to the retest; on a retest the link back to the test it belongs to. Every sentence
// here says what the code does: no hold, no charge, one retest per test, within the days of the package.

const ERRORS: Record<string, string> = {
  consent: "Tick the authorization box to start the retest.",
  "consent-deep": "A Deep retest needs your explicit consent for tests that change data. Tick the second box as well.",
  statement: "The authorization text was updated while this page was open. Read it again and confirm.",
  rate: "Too many attempts. Try again later.",
  expired: "The days for the free retest of this test are over.",
  "not-included": "This test has no free retest.",
  "not-complete": "The free retest can start once this test has completed.",
  domain: "The domain of this test is not verified in your account any more. Verify it again first.",
  "domain-expired": "The ownership proof of this domain has expired. Verify the domain again first.",
  hold: "This account is being reviewed. You cannot start a retest until the review is closed.",
  "hold-domain": "This domain is being reviewed. You cannot start a retest for it until the review is closed.",
  key: "Set a report passphrase first. The final report is sealed to it.",
  deletion: "Your account is scheduled for deletion, so no retest can start. Cancel the deletion on your Account page first.",
  failed: "The retest could not be queued, and it is still available. Try again.",
};

/** "2 January 2027 at 14:05 UTC". */
function moment(date: Date): string {
  return `${retestDay(date)} at ${date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`;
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
  // A retest names the test it belongs to.
  if (run.retestOfRunId) {
    const original = await prisma.run.findFirst({
      where: { id: run.retestOfRunId, userId },
      select: { id: true, tier: true, finishedAt: true },
    });
    const sold = packageForTier(original?.tier ?? run.tier);
    return (
      <Card state="of" title="Free retest" chip="Included">
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
          This is the free retest of your {sold?.testName ?? "test"} of {run.host}
          {original?.finishedAt ? ` that completed on ${retestDay(original.finishedAt)}` : ""}. Nothing is held or charged for it, also
          when it is cancelled or ends early, and it is the one retest of that test.
        </p>
        {original ? (
          <Link className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href={`/assessments/${original.id}`} data-retest-of={original.id}>
            Open the test it retests <Icon name="arrow_forward" size={15} />
          </Link>
        ) : null}
      </Card>
    );
  }

  const sold = packageForTier(run.tier);
  if (!sold?.retestDays) return null;
  const retest = await prisma.run.findUnique({ where: { retestOfRunId: run.id }, select: { id: true, status: true, queuedAt: true } });
  const offer = retestOffer(run, retest);
  const problem = error ? (ERRORS[error] ?? "The retest could not start. Check the page and try again.") : null;
  const alert = problem ? (
    <p className="mt-3 flex items-start gap-2 text-sm leading-6 text-slate-700" role="alert">
      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" />
      {problem}
    </p>
  ) : null;

  if (offer.state === "none") return null;
  if (offer.state === "used") {
    return (
      <Card state="used" title="Free retest" chip="Used">
        {alert}
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
          The one free retest of this test was started on {retestDay(offer.retest.queuedAt)}. A test has one retest, also when it
          is cancelled or ends early.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Link className="inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href={`/assessments/${offer.retest.id}`} data-retest-link={offer.retest.id}>
            Open the retest <Icon name="arrow_forward" size={15} />
          </Link>
          <StatusChip status={offer.retest.status} />
        </div>
      </Card>
    );
  }
  if (offer.state === "expired") {
    return (
      <Card state="expired" title="Free retest" chip="Expired">
        {alert}
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
          The free retest of this test could be started until {moment(offer.until)}. A new test of {run.host} starts from New
          assessment, at the price of its package.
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
    <Card state="available" title="Free retest" chip="Included">
      {alert}
      <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
        One free retest is included with this {sold.testName}: the same package on {run.host} once more, for example to check
        your fixes. Nothing is held and nothing is charged. Start it before {moment(offer.until)}. It needs a valid ownership
        proof of the domain and your authorization again, and it is the one retest of this test.
      </p>
      {owner?.status !== "ACTIVE" ? (
        <p className="mt-3 text-sm leading-6 text-slate-600">{ERRORS.deletion}</p>
      ) : reviewed ? (
        <p className="mt-3 text-sm leading-6 text-slate-600" data-retest-blocked="review">
          {holds.users.has(userId) ? ERRORS.hold : ERRORS["hold-domain"]}
        </p>
      ) : !domain ? (
        <p className="mt-3 text-sm leading-6 text-slate-600" data-retest-blocked="domain">
          Verify {run.domain.hostname} again to start the retest: the ownership proof of the domain is not valid now.{" "}
          <Link className="font-medium text-blue-700 hover:underline" href="/domains">
            Verify a domain
          </Link>
        </p>
      ) : !key ? (
        <p className="mt-3 text-sm leading-6 text-slate-600" data-retest-blocked="key">
          Set a report passphrase to start the retest: its report is sealed to your key.{" "}
          <Link className="font-medium text-blue-700 hover:underline" href="/report-key">
            Set a passphrase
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
            Start the free retest
            <Icon name="arrow_forward" size={16} />
          </button>
        </form>
      )}
    </Card>
  );
}
