import Link from "next/link";
import { Icon } from "@/components/icon";
import { Explainer } from "@/components/portal/explainer";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { devFlag } from "@/lib/dev-flags";
import { BTN_PRIMARY } from "@/lib/ui";
import { METHOD_NAMES, countAssessments, domainState, domainsOfAccount, formatDay, methodLabel } from "@/lib/verification";
import { addDomainAction } from "./actions";
import { errorMessage, noticeMessage } from "./messages";
import { DomainPanel, isTab } from "./panel";
import { Flash, INPUT, Label, StateChip } from "./ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Domains | hackmywebsite.ai" };

const DAY = 24 * 60 * 60 * 1000;

export default async function DomainsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const params = await searchParams;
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
  const method = isTab(requestedMethod) ? requestedMethod : "dns";
  const error = errorMessage(one("error"));
  const notice = noticeMessage(one("notice"));
  const noticeIsWarning = one("notice") === "queued";
  const anyVerified = domains.some((domain) => domainState(domain, now) === "verified");

  return (
    <div>
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Ownership</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">Your domains.</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
          We only test what you prove is yours. Prove control of a domain once, with a DNS record, a file on the site, a meta tag, a role mailbox or a signed
          authorization. A proof is valid for 90 days.
        </p>
      </div>

      <Explainer
        title="Five ways to prove control"
        open={!anyVerified}
        items={[
          {
            icon: "dns",
            title: METHOD_NAMES.dns,
            text: "Add a TXT record at _hackmywebsite.<your domain>. Best if you manage the DNS. Changes can take a while to show up.",
          },
          {
            icon: "description",
            title: METHOD_NAMES.file,
            text: "Serve a small text file at /.well-known/hackmywebsite-verification.txt. Best if you can deploy to the site.",
          },
          {
            icon: "code",
            title: METHOD_NAMES.meta,
            text: "Put one meta tag in the head of the home page. Best if you can edit the page template but not the server.",
          },
          {
            icon: "mail",
            title: METHOD_NAMES.email,
            text: "We mail an eight-digit code to a role mailbox of the domain, such as security@ or admin@. The code expires after 15 minutes.",
          },
          {
            icon: "draw",
            title: METHOD_NAMES.manual,
            text: "Upload a signed statement when the other ways are not possible. Our staff confirm the signer before they approve it.",
          },
        ]}
        note="Why we ask: testing a site you do not control is an attack, not an assessment. One proof is enough. It covers the exact hostname and its www form; other subdomains are separate domains. The value to publish does not change on its own, so you can always come back to it. Keep a DNS record, file or meta tag in place: we look for it again when an assessment starts."
      />

      {error ? <Flash tone="error">{error}</Flash> : null}
      {!error && notice ? <Flash tone={noticeIsWarning ? "info" : "ok"}>{notice}</Flash> : null}

      {selected ? (
        <DomainPanel
          domain={selected}
          accountEmail={user.email || ""}
          method={method}
          devVerification={devFlag("ALLOW_DEV_VERIFICATION")}
          confirmRemove={one("remove") === "confirm"}
        />
      ) : null}

      <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_360px]">
        <section aria-label="Domains in your account" className="space-y-3">
          {domains.length === 0 ? (
            <div className="rounded-[2px] border border-slate-200 bg-white px-6 py-12 text-center">
              <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-[2px] border border-slate-200 text-slate-400">
                <Icon name="verified_user" size={22} />
              </span>
              <p className="mt-4 text-sm font-medium text-slate-900">No domains yet</p>
              <p className="mx-auto mt-1 max-w-sm text-sm leading-6 text-slate-500">Add the domain you want assessed. After that you choose how to prove control.</p>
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
                          ? `${methodLabel(domain.verifiedMethod)} · valid until ${formatDay(domain.expiresAt)}${daysLeft !== null && daysLeft <= 14 ? ` (${daysLeft} day${daysLeft === 1 ? "" : "s"} left)` : ""}`
                          : state === "expired"
                            ? `Expired${domain.expiresAt ? ` on ${formatDay(domain.expiresAt)}` : ""}. Verify again to start new assessments.`
                            : state === "revoked"
                              ? "Withdrawn by our staff. You can verify again."
                              : inReview.has(domain.id)
                                ? "Signed authorization waiting for review."
                                : "Not verified yet."}
                      </p>
                      {waiting.get(domain.id) ? (
                        <p data-waiting-runs className="mt-1 text-xs leading-5 text-slate-600">
                          {`${countAssessments(waiting.get(domain.id) ?? 0)} ${waiting.get(domain.id) === 1 ? "waits" : "wait"} for this domain to be verified again.`}
                        </p>
                      ) : null}
                    </div>
                    <StateChip state={state === "pending" && inReview.has(domain.id) ? "review" : state} />
                  </div>
                  <Link className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline" href={`/domains?domain=${domain.id}`}>
                    {state === "verified" ? "Proof and renewal" : state === "pending" ? "Verify this domain" : "Verify again"}
                    <Icon name="arrow_forward" size={14} />
                  </Link>
                </div>
              );
            })
          )}
        </section>

        <aside>
          <div className="rounded-[2px] border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-900">Add a domain</h2>
            <form action={addDomainAction} className="mt-3">
              <Label htmlFor="hostname">Domain or URL</Label>
              <input id="hostname" name="hostname" required placeholder="example.com" autoComplete="off" autoCapitalize="none" spellCheck={false} className={INPUT} />
              <button className={`${BTN_PRIMARY} mt-3 w-full px-4 py-2.5 text-sm`} type="submit">
                Add domain
                <Icon name="add" size={16} />
              </button>
              <p className="mt-3 text-xs leading-5 text-slate-500">
                Adding a domain starts nothing. We accept public domain names only: no IP addresses, no internal names, no government or military domains.
              </p>
            </form>
          </div>
        </aside>
      </div>
    </div>
  );
}
