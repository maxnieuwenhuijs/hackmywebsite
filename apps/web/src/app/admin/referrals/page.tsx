import Link from "next/link";
import { CARD, EmptyState, FIELD_LABEL, HelpLine, INPUT, LEAD, Notice, PageHeader, StatusChip, TABLE_HEAD } from "@/components/admin/ui";
import { requireAdmin, staffCan } from "@/lib/authz";
import { publicBaseUrl } from "@/lib/abuse-contact";
import { prisma } from "@/lib/db";
import { appBaseUrl } from "@/lib/email-sender";
import { formatEur } from "@/lib/pricing";
import { PAYOUT_MIN_CENTS, payoutPlan, payoutTotals, referralLinkUrl } from "@/lib/referrals";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";
import {
  addReferrerAction,
  createLinkAction,
  deactivateLinkAction,
  markPayoutPaidAction,
  resendLinkMailAction,
  voidFeeAction,
} from "./actions";

export const dynamic = "force-dynamic";

// Admin: the referral programme (docs/REFERRAL-PLAN.md, src/lib/referrals.ts).
//
// Every row comes from the referral tables; the totalled numbers are the pure helpers of
// src/lib/referrals.ts (payoutTotals, payoutPlan), so the page and the actions agree on what is
// due and what may be paid. Every role reads this page; adding a referrer or a link, mailing a
// partner, marking a payout paid and voiding a fee are Ops actions (STAFF_ACTIONS referral.*)
// and their forms are only shown to a role that may use them.
//
// The labels here are English, like the rest of the referral admin.

const DONE: Record<string, { kind: "ok" | "error"; text: string }> = {
  "referrer-added": { kind: "ok", text: "Referrer added and its first link created. The link mail was queued." },
  "link-created": { kind: "ok", text: "Link created. The link mail with all active links was queued." },
  "link-off": { kind: "ok", text: "Link deactivated: new visits are counted for nothing and get no cookie." },
  "mail-sent": { kind: "ok", text: "The link mail was queued for the referrer." },
  "payout-paid": { kind: "ok", text: "Payout marked paid. The fee rows are PAID and the payout overview mail was queued." },
  "fee-voided": { kind: "ok", text: "Fee voided: it will not be paid out." },
  "name-invalid": { kind: "error", text: "A referrer needs a name of at least two characters." },
  "email-invalid": { kind: "error", text: "That is not a valid e-mail address." },
  "email-taken": { kind: "error", text: "A referrer with that e-mail address already exists." },
  "referrer-failed": { kind: "error", text: "The referrer could not be created. Nothing was saved." },
  "link-failed": { kind: "error", text: "The link could not be created. Nothing was saved." },
  "mail-no-links": { kind: "error", text: "That referrer has no active link to mail." },
  "payout-fields": { kind: "error", text: "A payout needs a method and a reference." },
  "payout-minimum": { kind: "error", text: `Pending fees are below the ${formatEur(PAYOUT_MIN_CENTS)} payout minimum.` },
  "payout-none": { kind: "error", text: "There are no pending fees to pay out." },
  "payout-failed": { kind: "error", text: "The payout could not be marked paid. Nothing was changed." },
  "fee-not-pending": { kind: "error", text: "Only a pending fee can be voided; nothing was changed." },
  missing: { kind: "error", text: "That record no longer exists." },
};

const INLINE_INPUT = "mt-1 w-full rounded-[2px] border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900 outline-none focus:border-blue-700";

/** UTC time to the second, as the console shows it. */
function utc(date: Date | null | undefined): string {
  return date ? `${date.toISOString().slice(0, 19).replace("T", " ")} UTC` : "-";
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-[2px] border border-slate-200 bg-slate-50 px-3 py-2">
      <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">{label}</p>
      <p className="mt-0.5 font-mono text-base text-slate-900">{value}</p>
      {hint ? <p className="mt-0.5 text-[11px] leading-4 text-slate-500">{hint}</p> : null}
    </div>
  );
}

export default async function AdminReferralsPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; referrer?: string }>;
}) {
  const admin = await requireAdmin();
  const can = staffCan(admin.role);
  const query = await searchParams;
  const done = query.done && Object.hasOwn(DONE, query.done) ? DONE[query.done] : null;
  const base = appBaseUrl() || publicBaseUrl();

  const [referrers, links, fees, payouts, signupGroups] = await Promise.all([
    prisma.referrer.findMany({ orderBy: [{ createdAt: "asc" }] }),
    prisma.referralLink.findMany({ orderBy: [{ createdAt: "asc" }], include: { _count: { select: { clicks: true } } } }),
    prisma.referralFee.findMany({ orderBy: [{ createdAt: "desc" }], take: 5_000 }),
    prisma.referralPayout.findMany({ orderBy: [{ paidAt: "desc" }], take: 500 }),
    prisma.user.groupBy({ by: ["referrerId"], where: { referrerId: { not: null } }, _count: { _all: true } }),
  ]);
  // The run records of the fee rows, for the host; a run deleted with its account leaves only the fee.
  const runIds = [...new Set(fees.map((fee) => fee.runId))];
  const runs = runIds.length ? await prisma.run.findMany({ where: { id: { in: runIds } }, select: { id: true, host: true } }) : [];

  const linksByReferrer = new Map<string, typeof links>();
  for (const link of links) {
    const list = linksByReferrer.get(link.referrerId) ?? [];
    list.push(link);
    linksByReferrer.set(link.referrerId, list);
  }
  const feesByReferrer = new Map<string, typeof fees>();
  for (const fee of fees) {
    const list = feesByReferrer.get(fee.referrerId) ?? [];
    list.push(fee);
    feesByReferrer.set(fee.referrerId, list);
  }
  const signupsByReferrer = new Map<string, number>();
  for (const row of signupGroups) if (row.referrerId) signupsByReferrer.set(row.referrerId, row._count._all);
  const runHost = new Map(runs.map((run) => [run.id, run.host]));
  const referrerName = new Map(referrers.map((referrer) => [referrer.id, referrer.name]));
  const payoutReference = new Map(payouts.map((payout) => [payout.id, payout.reference]));
  const totalPending = referrers.reduce((sum, referrer) => sum + payoutTotals(feesByReferrer.get(referrer.id) ?? []).pendingCents, 0);
  const totalPaid = referrers.reduce((sum, referrer) => sum + payoutTotals(feesByReferrer.get(referrer.id) ?? []).paidCents, 0);

  return (
    <div>
      <PageHeader
        eyebrow="Referrals"
        title="Referral partners"
        lead="Partners with a link. A new account that signs up through a link is attributed once; each paid run of that account earns the partner 20% of the net amount (20% of the clean fee kept on a clean result) for 12 months from its first paid run."
      >
        <span className="rounded-[2px] border border-slate-200 bg-white px-3 py-2 text-xs font-semibold uppercase tracking-[0.06em] text-slate-600">
          {referrers.length} partners - {formatEur(totalPending)} due - {formatEur(totalPaid)} paid
        </span>
        <a className={`${BTN_SECONDARY} px-4 py-2.5 text-sm`} href="/admin/referrals/export">
          Export fee ledger (CSV)
        </a>
        {can("referral.add") ? (
          <a href="#add" className={`${BTN_PRIMARY} px-4 py-2.5 text-sm`}>
            Add referrer
          </a>
        ) : null}
      </PageHeader>

      {done ? <Notice kind={done.kind}>{done.text}</Notice> : null}

      <p className={LEAD}>
        Clicks are counted per link; sign-ups are accounts attributed to the partner; paid runs are the fee rows (one per
        settled run); net revenue is the fee base of those runs; fee due is pending, not yet paid out. Payouts are made
        manually, from {formatEur(PAYOUT_MIN_CENTS)} of pending fees, with a method and a reference. Voiding a fee (for
        example after a refund or chargeback) keeps the row but removes it from the payout.
      </p>

      {referrers.length === 0 ? (
        <div className={`mt-8 ${CARD}`}>
          <EmptyState
            icon="handshake"
            title="No referral partners yet"
            text="Add a partner with a name and an e-mail address; the first link is created with it and the link mail is queued."
          />
        </div>
      ) : (
        <div className="mt-8 space-y-6">
          {referrers.map((referrer) => {
            const own = feesByReferrer.get(referrer.id) ?? [];
            const totals = payoutTotals(own);
            const plan = payoutPlan(own);
            const ownLinks = linksByReferrer.get(referrer.id) ?? [];
            const clicks = ownLinks.reduce((sum, link) => sum + link._count.clicks, 0);
            return (
              <section key={referrer.id} className="rounded-[2px] border border-slate-200 bg-white">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-semibold text-slate-900">{referrer.name}</h2>
                      <span className="font-mono text-xs text-slate-500">{referrer.code}</span>
                      <StatusChip tone={referrer.status === "ACTIVE" ? "good" : "bad"}>{referrer.status === "ACTIVE" ? "Active" : "Disabled"}</StatusChip>
                    </div>
                    <p className="mt-1 break-all text-xs text-slate-600">{referrer.email}</p>
                    {referrer.note ? <p className="mt-1 max-w-2xl whitespace-pre-wrap text-xs leading-5 text-slate-500">{referrer.note}</p> : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {can("referral.mail") && ownLinks.some((link) => link.active) ? (
                      <form action={resendLinkMailAction}>
                        <input type="hidden" name="referrerId" value={referrer.id} />
                        <button className={`${BTN_SECONDARY} px-3 py-2 text-xs`} type="submit">
                          Resend link mail
                        </button>
                      </form>
                    ) : null}
                  </div>
                </div>

                <div className="grid gap-2 p-5 sm:grid-cols-3 lg:grid-cols-6">
                  <Stat label="Clicks" value={String(clicks)} />
                  <Stat label="Sign-ups" value={String(signupsByReferrer.get(referrer.id) ?? 0)} />
                  <Stat label="Paid runs" value={String(totals.paidRuns)} />
                  <Stat label="Net revenue" value={formatEur(totals.netRevenueCents)} />
                  <Stat label="Fee due" value={formatEur(totals.pendingCents)} hint={totals.pendingCount ? `${totals.pendingCount} pending fee rows` : undefined} />
                  <Stat label="Paid out" value={formatEur(totals.paidCents)} hint={totals.voidCount ? `${formatEur(totals.voidCents)} void` : undefined} />
                </div>

                <div className="grid gap-6 border-t border-slate-200 p-5 lg:grid-cols-2">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Links</p>
                    {ownLinks.length === 0 ? (
                      <p className="mt-2 text-sm text-slate-500">No links.</p>
                    ) : (
                      <div className="mt-2 space-y-2">
                        {ownLinks.map((link) => {
                          const url = referralLinkUrl(base, link.code);
                          return (
                            <div key={link.id} className="rounded-[2px] border border-slate-200 px-3 py-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-xs font-semibold text-slate-700">{link.label || link.code}</span>
                                  <StatusChip tone={link.active ? "good" : "neutral"}>{link.active ? "Active" : "Inactive"}</StatusChip>
                                  <span className="text-[11px] text-slate-500">
                                    {link._count.clicks} click{link._count.clicks === 1 ? "" : "s"}
                                  </span>
                                </div>
                                {link.active && can("referral.link_off") ? (
                                  <form action={deactivateLinkAction}>
                                    <input type="hidden" name="linkId" value={link.id} />
                                    <button className={`${BTN_SECONDARY} px-2.5 py-1.5 text-xs`} type="submit">
                                      Deactivate
                                    </button>
                                  </form>
                                ) : null}
                              </div>
                              <a className="mt-1 block break-all font-mono text-xs text-blue-700 hover:underline" href={url} target="_blank" rel="noreferrer">
                                {url}
                              </a>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {can("referral.link") ? (
                      <form action={createLinkAction} className="mt-3 flex flex-wrap items-end gap-2">
                        <input type="hidden" name="referrerId" value={referrer.id} />
                        <label className={`${FIELD_LABEL} min-w-40 flex-1`}>
                          New link label (optional)
                          <input name="label" maxLength={80} placeholder="campaign or website" className={INLINE_INPUT} />
                        </label>
                        <button className={`${BTN_SECONDARY} px-3 py-1.5 text-xs`} type="submit">
                          Create link
                        </button>
                      </form>
                    ) : null}
                  </div>

                  <div>
                    <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Payout</p>
                    {plan.eligible ? (
                      <>
                        <p className="mt-2 text-sm leading-6 text-slate-600">
                          {plan.feeIds.length} pending fee row{plan.feeIds.length === 1 ? "" : "s"} total{" "}
                          <span className="font-mono text-slate-900">{formatEur(plan.amountCents)}</span>. Marking a payout paid
                          creates the payout for exactly those rows and mails the partner the overview.
                        </p>
                        {can("referral.payout") ? (
                          <form action={markPayoutPaidAction} className="mt-3 grid gap-2 sm:grid-cols-2">
                            <input type="hidden" name="referrerId" value={referrer.id} />
                            <label className={FIELD_LABEL}>
                              Method
                              <input name="method" required maxLength={60} placeholder="Bank transfer" className={INLINE_INPUT} />
                            </label>
                            <label className={FIELD_LABEL}>
                              Reference
                              <input name="reference" required maxLength={140} placeholder="transfer reference" className={INLINE_INPUT} />
                            </label>
                            <label className={`${FIELD_LABEL} sm:col-span-2`}>
                              Note (optional, internal)
                              <input name="note" maxLength={500} className={INLINE_INPUT} />
                            </label>
                            <div className="sm:col-span-2">
                              <button className={`${BTN_PRIMARY} px-3 py-2 text-xs`} type="submit">
                                Mark payout paid ({formatEur(plan.amountCents)})
                              </button>
                            </div>
                          </form>
                        ) : (
                          <HelpLine icon="lock" className="mt-2">
                            Marking a payout paid needs the Ops role.
                          </HelpLine>
                        )}
                      </>
                    ) : (
                      <p className="mt-2 text-sm leading-6 text-slate-500">
                        {totals.pendingCents > 0
                          ? `${formatEur(totals.pendingCents)} pending; a payout needs ${formatEur(PAYOUT_MIN_CENTS)}. Another ${formatEur(plan.shortfallCents)} to go.`
                          : `Nothing pending. A payout needs ${formatEur(PAYOUT_MIN_CENTS)} of pending fees.`}
                      </p>
                    )}
                    {referrer.status !== "ACTIVE" ? (
                      <HelpLine icon="block" className="mt-2">
                        This referrer is disabled: its links no longer attribute new accounts (fees already earned stay).
                      </HelpLine>
                    ) : null}
                  </div>
                </div>

                <div className="border-t border-slate-200">
                  <p className="px-5 pt-4 text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">Fee rows</p>
                  {own.length === 0 ? (
                    <p className="px-5 pb-4 pt-2 text-sm text-slate-500">No fee rows yet.</p>
                  ) : (
                    <div className="mt-2 overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className={TABLE_HEAD}>
                          <tr>
                            <th className="px-4 py-2 font-semibold">Created</th>
                            <th className="px-4 py-2 font-semibold">Run</th>
                            <th className="px-4 py-2 text-right font-semibold">Base</th>
                            <th className="px-4 py-2 text-right font-semibold">Fee</th>
                            <th className="px-4 py-2 font-semibold">Status</th>
                            <th className="px-4 py-2 font-semibold">Payout</th>
                            <th className="px-4 py-2 font-semibold">Void / note</th>
                          </tr>
                        </thead>
                        <tbody>
                          {own.map((fee) => (
                            <tr key={fee.id} className="border-b border-slate-100 last:border-0">
                              <td className="whitespace-nowrap px-4 py-2 text-slate-600">{utc(fee.createdAt)}</td>
                              <td className="px-4 py-2">
                                {runHost.get(fee.runId) ? (
                                  <Link className="text-blue-700 hover:underline" href={`/admin/runs/${fee.runId}`}>
                                    {runHost.get(fee.runId)}
                                  </Link>
                                ) : (
                                  <span className="text-slate-500">run removed</span>
                                )}
                                <span className="block font-mono text-[11px] text-slate-400">{fee.runId}</span>
                              </td>
                              <td className="whitespace-nowrap px-4 py-2 text-right font-mono">{formatEur(fee.baseCents)}</td>
                              <td className="whitespace-nowrap px-4 py-2 text-right font-mono">{formatEur(fee.feeCents)}</td>
                              <td className="whitespace-nowrap px-4 py-2">
                                <StatusChip tone={fee.status === "PAID" ? "good" : fee.status === "VOID" ? "bad" : "wait"}>{fee.status}</StatusChip>
                              </td>
                              <td className="px-4 py-2 text-slate-600">
                                {fee.payoutId ? (
                                  <span className="font-mono text-[11px]">{payoutReference.get(fee.payoutId) ?? fee.payoutId}</span>
                                ) : (
                                  "-"
                                )}
                              </td>
                              <td className="px-4 py-2">
                                {fee.status === "PENDING" && can("referral.fee_void") ? (
                                  <form action={voidFeeAction} className="flex flex-wrap items-center gap-1.5">
                                    <input type="hidden" name="feeId" value={fee.id} />
                                    <input name="note" maxLength={500} placeholder="reason" aria-label="Reason to void this fee" className="w-36 rounded-[2px] border border-slate-300 px-2 py-1 text-xs text-slate-900 outline-none focus:border-blue-700" />
                                    <button className={`${BTN_SECONDARY} px-2.5 py-1 text-xs`} type="submit">
                                      Void
                                    </button>
                                  </form>
                                ) : fee.status === "VOID" ? (
                                  <span className="text-slate-500">
                                    {utc(fee.voidedAt)}
                                    {fee.note ? ` - ${fee.note}` : ""}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">-</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <section id="add" className={`mt-8 ${CARD} p-5`}>
        <h2 className="text-sm font-semibold text-slate-900">Add referrer</h2>
        <HelpLine icon="info" className="mt-1">
          The e-mail address is stored in lower case and must be unique. The referrer gets a code and one active link;
          the first link mail is queued with kind &quot;referral&quot;.
        </HelpLine>
        {can("referral.add") ? (
          <form action={addReferrerAction} className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className={FIELD_LABEL}>
              Name
              <input name="name" required maxLength={100} placeholder="Partner name" className={INPUT} />
            </label>
            <label className={FIELD_LABEL}>
              E-mail
              <input name="email" type="email" required maxLength={190} placeholder="partner@example.com" className={INPUT} />
            </label>
            <label className={`${FIELD_LABEL} sm:col-span-2`}>
              Note (optional, internal)
              <input name="note" maxLength={500} className={INPUT} />
            </label>
            <div className="sm:col-span-2">
              <button className={`${BTN_PRIMARY} px-4 py-2 text-sm`} type="submit">
                Add referrer and create link
              </button>
            </div>
          </form>
        ) : (
          <HelpLine icon="lock" className="mt-3">
            Adding a referrer needs the Ops role.
          </HelpLine>
        )}
      </section>

      <section className={`mt-8 ${CARD}`}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">Payouts</h2>
          <span className="text-xs text-slate-500">{payouts.length} paid</span>
        </div>
        {payouts.length === 0 ? (
          <p className="px-5 py-4 text-sm text-slate-500">No payouts yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-4 py-2 font-semibold">Paid</th>
                  <th className="px-4 py-2 font-semibold">Referrer</th>
                  <th className="px-4 py-2 text-right font-semibold">Amount</th>
                  <th className="px-4 py-2 font-semibold">Method</th>
                  <th className="px-4 py-2 font-semibold">Reference</th>
                  <th className="px-4 py-2 font-semibold">Note</th>
                </tr>
              </thead>
              <tbody>
                {payouts.map((payout) => (
                  <tr key={payout.id} className="border-b border-slate-100 last:border-0">
                    <td className="whitespace-nowrap px-4 py-2 text-slate-600">{utc(payout.paidAt)}</td>
                    <td className="px-4 py-2 text-slate-700">{referrerName.get(payout.referrerId) ?? payout.referrerId}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-right font-mono">{formatEur(payout.amountCents)}</td>
                    <td className="px-4 py-2 text-slate-600">{payout.method}</td>
                    <td className="px-4 py-2 font-mono text-[11px] text-slate-600">{payout.reference}</td>
                    <td className="px-4 py-2 text-slate-500">{payout.note || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
