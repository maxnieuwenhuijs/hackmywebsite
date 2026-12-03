import Link from "next/link";
import { HOLD_ATTENTION_DAYS, isOldHold, oldHoldCutoff } from "@/lib/abuse";
import { requireAdmin, staffCan } from "@/lib/authz";
import { STAFF_ROLE_LABELS } from "@/lib/staff-roles";
import { prisma } from "@/lib/db";
import { BTN_PRIMARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { HoldDecision } from "@/components/admin/hold-forms";
import { Explainer } from "@/components/portal/explainer";
import { CARD, ConfirmFields, EmptyState, FIELD_LABEL, FlashFromParams, INPUT, LINK, PageHeader, StatusChip, TABLE_HEAD, duration, utc } from "@/components/admin/ui";
import { placeHoldAction } from "../contain-actions";
import { listHolds, type HoldRow } from "../containment";

export const dynamic = "force-dynamic";

const OPEN_SHOWN = 200;
const DECIDED_SHOWN = 25;

const ERROR: Record<string, string> = {
  confirm: "Tick the confirmation box first.",
  reason: "Write a reason of at least 10 characters. It goes into the audit log.",
  "hold-scope": "Choose what the hold covers.",
  "hold-target": "Nothing was found under that. A run needs its id, a customer the address of the account, a host a name like shop.example.com.",
  "hold-missing": "That hold does not exist.",
};

const runs = (count: number) => `${count} run${count === 1 ? "" : "s"}`;

function scopeOf(hold: HoldRow): "run" | "customer" | "host" {
  return hold.runId ? "run" : hold.userId ? "customer" : "host";
}

/** Where to read more about what a hold covers. */
function HoldLinks({ hold }: { hold: HoldRow }) {
  const customer = hold.user ?? hold.run?.user ?? null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      {hold.ticketId && hold.ticketReference ? (
        <Link className={LINK} href={`/admin/abuse/${hold.ticketId}`}>
          Ticket {hold.ticketReference}
        </Link>
      ) : null}
      {hold.run ? (
        <Link className={LINK} href={`/admin/runs/${hold.run.id}`}>
          Run file
        </Link>
      ) : null}
      {customer ? (
        <Link className={LINK} href={`/admin/customers/${customer.id}`}>
          Customer
        </Link>
      ) : null}
    </div>
  );
}

export default async function HoldsPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; n?: string }> }) {
  const admin = await requireAdmin();
  // Every role reads the holds; placing and deciding one needs Ops (S3d).
  const can = staffCan(admin.role);
  const params = await searchParams;
  const now = new Date();
  const [open, decided, openTotal, oldTotal] = await Promise.all([
    listHolds({ status: "open" }, OPEN_SHOWN),
    listHolds({ status: { not: "open" } }, DECIDED_SHOWN, "decided"),
    prisma.abuseFlag.count({ where: { status: "open" } }),
    // Q&A S29: a hold has no time limit, so the old ones are counted and marked.
    prisma.abuseFlag.count({ where: { status: "open", createdAt: { lt: oldHoldCutoff(now) } } }),
  ]);

  const counted = /^\d{1,4}$/.test(params.n || "") ? Number(params.n) : null;
  const ok: Record<string, string> = {
    "hold-placed": "The hold is placed. Runs under it do not start until it is released.",
    "hold-exists": "An open hold already covers exactly this. Nothing was added.",
    "hold-decided": "That hold was already decided.",
    "hold-released": `The hold is lifted.${counted === null ? "" : counted === 0 ? " No run went back in line." : ` ${runs(counted)} went back in line.`}`,
    "hold-rejected": `The hold is rejected.${
      counted === null ? "" : counted === 0 ? " No run was stopped." : ` ${runs(counted)} under it ${counted === 1 ? "was" : "were"} stopped at no charge to the customer.`
    }`,
  };

  return (
    <div>
      <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900" href="/admin/abuse">
        <Icon name="arrow_back" size={15} />
        Abuse desk
      </Link>
      <div className="mt-3">
        <PageHeader
          eyebrow="Abuse desk"
          title="Holds"
          lead="A hold keeps runs from starting while a matter is looked into. It covers one run, every run of one customer, or every run against one host."
        />
      </div>

      <Explainer
        title="What a hold does"
        open={open.length === 0}
        items={[
          {
            icon: "pause_circle",
            title: "Runs under it wait",
            text: "A run under a hold is skipped when a worker asks for work. A run that is being worked on is paused and goes back in line. Nothing is charged while it waits.",
          },
          { icon: "play_circle", title: "Release", text: "The matter is cleared. The runs keep their place in line and start when a worker is free." },
          { icon: "block", title: "Reject", text: "The runs under the hold are stopped for good. The customer is not charged for them." },
        ]}
        note={`Placing, releasing and rejecting a hold are written to the audit log with your reason. A hold placed from an abuse ticket is also written on that ticket. A hold has no time limit: the runs under it wait and keep their budget reserved, so a hold that is open for more than ${HOLD_ATTENTION_DAYS} days is listed under Needs attention on the overview.`}
      />

      <FlashFromParams params={params} ok={ok} error={ERROR} />

      <section className={`mt-6 ${CARD}`} data-open-holds={openTotal} data-old-holds={oldTotal}>
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">Open holds</h2>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            {openTotal === 0
              ? "Nothing is on hold."
              : openTotal > open.length
                ? `${openTotal} open holds. The ${open.length} newest are shown.`
                : `${openTotal} open hold${openTotal === 1 ? "" : "s"}, newest first.`}
            {oldTotal > 0 ? ` ${oldTotal === 1 ? "One has" : `${oldTotal} have`} been open for more than ${HOLD_ATTENTION_DAYS} days.` : ""}
          </p>
        </div>
        {open.length === 0 ? (
          <EmptyState icon="pause_circle" title="No open hold" text="Place a hold when a run, a customer or a target has to wait until a complaint is cleared." />
        ) : (
          <ul className="divide-y divide-slate-100">
            {open.map((hold) => {
              const old = isOldHold(hold.createdAt, now);
              return (
                <li key={hold.id} className="px-5 py-4" data-hold={hold.id} data-hold-scope={scopeOf(hold)} data-hold-old={old ? "true" : "false"}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium text-slate-900">{hold.covers}</p>
                      <p className="mt-1 break-words text-sm leading-6 text-slate-700">{hold.reason}</p>
                      {hold.note ? <p className="mt-1 whitespace-pre-line break-words text-xs leading-5 text-slate-500">{hold.note}</p> : null}
                      <p className="mt-1 text-xs leading-5 text-slate-500">
                        Placed {utc(hold.createdAt)} by {hold.createdBy || "unknown"}.{" "}
                        <span data-hold-age={hold.id}>Open for {duration(now.getTime() - hold.createdAt.getTime())}.</span>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {old ? <StatusChip tone="bad">Open more than {HOLD_ATTENTION_DAYS} days</StatusChip> : null}
                      <StatusChip tone={hold.openRuns > 0 ? "wait" : "neutral"}>{hold.openRuns === 0 ? "No open run under it" : `${runs(hold.openRuns)} under it`}</StatusChip>
                    </div>
                  </div>
                  <div className="mt-2">
                    <HoldLinks hold={hold} />
                  </div>
                  {can("hold.resolve") ? <HoldDecision flagId={hold.id} openRuns={hold.openRuns} /> : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section id="place" className={`mt-6 scroll-mt-6 ${CARD} p-5`}>
        <h2 className="text-sm font-semibold text-slate-900">Place a hold</h2>
        <p className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">
          For a matter that has no abuse ticket yet. With a ticket, place the hold from the ticket, so the two stay together.
        </p>
        {can("hold.place") ? (
          <form action={placeHoldAction} className="mt-4 max-w-2xl">
            <div className="grid gap-4 sm:grid-cols-[14rem_1fr]">
              <label className="block">
                <span className={FIELD_LABEL}>What the hold covers</span>
                <select name="scope" required defaultValue="run" className={`${INPUT} mt-1.5`}>
                  <option value="run">One run</option>
                  <option value="customer">Every run of a customer</option>
                  <option value="host">Every run against a host</option>
                </select>
              </label>
              <label className="block">
                <span className={FIELD_LABEL}>Run id, account address or host name</span>
                <input name="value" required maxLength={320} placeholder="shop.example.com" className={`${INPUT} mt-1.5`} />
              </label>
            </div>
            <div className="mt-4">
              <ConfirmFields
                reasonHint="The owner of the target disputes the test, waiting for their answer"
                reasonMaxLength={190}
                confirmLabel="Place the hold. Runs under it do not start, and a run that is being worked on is paused."
              />
            </div>
            <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2.5 text-sm`}>
              Place hold
            </button>
          </form>
        ) : (
          <p className="mt-4 text-xs leading-5 text-slate-500" data-role-note>
            You are signed in with the {STAFF_ROLE_LABELS[admin.role]} role. Placing, releasing and rejecting a hold need the Ops role or higher.
          </p>
        )}
      </section>

      <section className={`mt-6 overflow-hidden ${CARD}`}>
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">Recently decided</h2>
          <p className="mt-1 text-xs leading-5 text-slate-500">The last {DECIDED_SHOWN} holds that were released or rejected. The audit log has all of them.</p>
        </div>
        {decided.length === 0 ? (
          <p className="px-5 py-5 text-sm text-slate-500">No hold has been decided yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-4 py-3">Covered</th>
                  <th className="px-4 py-3">Decision</th>
                  <th className="px-4 py-3">Placed</th>
                  <th className="px-4 py-3">Read more</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {decided.map((hold) => (
                  <tr key={hold.id} className="align-top" data-hold-decided={hold.status}>
                    <td className="px-4 py-3">
                      <p className="break-words text-slate-900">{hold.covers}</p>
                      <p className="mt-0.5 break-words text-xs text-slate-500">{hold.reason}</p>
                    </td>
                    <td className="px-4 py-3">
                      <StatusChip tone={hold.status === "released" ? "good" : "bad"}>{hold.status === "released" ? "Released" : "Rejected"}</StatusChip>
                      <p className="mt-1 text-xs text-slate-500">
                        {utc(hold.clearedAt)} by {hold.clearedBy || "unknown"}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500">
                      {utc(hold.createdAt)}
                      <br />
                      by {hold.createdBy || "unknown"}
                    </td>
                    <td className="px-4 py-3">
                      <HoldLinks hold={hold} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="border-t border-slate-100 px-5 py-3 text-xs">
          <Link className={LINK} href="/admin/audit?action=run.hold">
            Holds in the audit log
          </Link>
        </p>
      </section>
    </div>
  );
}
