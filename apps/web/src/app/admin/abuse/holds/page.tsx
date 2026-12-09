import Link from "next/link";
import { HOLD_ATTENTION_DAYS, isOldHold, oldHoldCutoff } from "@/lib/abuse";
import { requireAdmin, staffCan } from "@/lib/authz";
import { STAFF_ROLE_LABELS } from "@/lib/staff-roles";
import { prisma } from "@/lib/db";
import { BTN_PRIMARY } from "@/lib/ui";
import { Icon } from "@/components/icon";
import { HoldDecision } from "@/components/admin/hold-forms";
import { Explainer } from "@/components/portal/explainer";
import { getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";
import { codeMessages } from "@/components/admin/i18n";
import {
  CARD,
  ConfirmFields,
  EmptyState,
  FIELD_LABEL,
  FlashFromParams,
  HelpLine,
  INPUT,
  LEAD,
  LINK,
  PageHeader,
  StatusChip,
  TABLE_HEAD,
  duration,
  utc,
} from "@/components/admin/ui";
import { placeHoldAction } from "../contain-actions";
import { holdCovers, listHolds, type HoldRow } from "../containment";

export const dynamic = "force-dynamic";

const OPEN_SHOWN = 200;
const DECIDED_SHOWN = 25;

const OK_CODES = ["hold-placed", "hold-exists", "hold-decided", "hold-released", "hold-rejected"] as const;
const ERROR_CODES = ["confirm", "reason", "hold-scope", "hold-target", "hold-missing"] as const;

function scopeOf(hold: HoldRow): "run" | "customer" | "host" {
  return hold.runId ? "run" : hold.userId ? "customer" : "host";
}

/** Where to read more about what a hold covers. */
function HoldLinks({ hold, t }: { hold: HoldRow; t: Translate }) {
  const customer = hold.user ?? hold.run?.user ?? null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      {hold.ticketId && hold.ticketReference ? (
        <Link className={LINK} href={`/admin/abuse/${hold.ticketId}`}>
          {t("links.ticket", { reference: hold.ticketReference })}
        </Link>
      ) : null}
      {hold.run ? (
        <Link className={LINK} href={`/admin/runs/${hold.run.id}`}>
          {t("links.run")}
        </Link>
      ) : null}
      {customer ? (
        <Link className={LINK} href={`/admin/customers/${customer.id}`}>
          {t("links.customer")}
        </Link>
      ) : null}
    </div>
  );
}

export default async function HoldsPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; n?: string }> }) {
  const admin = await requireAdmin();
  const t = await getT("admin.holds");
  const tc = await getT("admin.common");
  const th = await getT("admin.holdCovers");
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
  // The released and rejected messages add how many runs went back in line or were stopped.
  const withCount = (base: string, none: string, some: string) => (counted === null ? base : `${base} ${counted === 0 ? none : some}`);
  const ok: Record<string, string> = {
    ...codeMessages(t, "ok", OK_CODES),
    "hold-released": withCount(t("ok.hold-released"), t("released.none"), t("released.some", { count: counted ?? 0 })),
    "hold-rejected": withCount(t("ok.hold-rejected"), t("rejected.none"), t("rejected.some", { count: counted ?? 0 })),
  };

  return (
    <div>
      <Link className="inline-flex items-center gap-2 text-xs text-slate-500 hover:text-slate-900" href="/admin/abuse">
        <Icon name="arrow_back" size={15} />
        {t("desk")}
      </Link>
      <div className="mt-3">
        <PageHeader eyebrow={t("desk")} title={t("title")} />
      </div>

      <FlashFromParams params={params} ok={ok} error={codeMessages(t, "error", ERROR_CODES)} />

      {/* The main work of the page: the open holds and the decision on each. The explanation follows. */}
      <section className={`mt-6 ${CARD}`} data-open-holds={openTotal} data-old-holds={oldTotal}>
        <div className="space-y-1 border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">{t("open.heading")}</h2>
          <HelpLine icon="pause_circle">
            {openTotal === 0
              ? t("open.none")
              : openTotal > open.length
                ? t("open.some", { total: openTotal, shown: open.length })
                : t("open.all", { count: openTotal })}
          </HelpLine>
          {oldTotal > 0 ? (
            <HelpLine icon="schedule">{t("open.old", { count: oldTotal, days: HOLD_ATTENTION_DAYS })}</HelpLine>
          ) : null}
        </div>
        {open.length === 0 ? (
          <EmptyState icon="pause_circle" title={t("open.emptyTitle")} text={t("open.emptyText")} />
        ) : (
          <ul className="divide-y divide-slate-100">
            {open.map((hold) => {
              const old = isOldHold(hold.createdAt, now);
              return (
                <li key={hold.id} className="px-5 py-4" data-hold={hold.id} data-hold-scope={scopeOf(hold)} data-hold-old={old ? "true" : "false"}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium text-slate-900">{holdCovers(th, hold)}</p>
                      <p className="mt-1 break-words text-sm leading-6 text-slate-700">{hold.reason}</p>
                      {hold.note ? <p className="mt-1 whitespace-pre-line break-words text-xs leading-5 text-slate-500">{hold.note}</p> : null}
                      <p className="mt-1 text-xs leading-5 text-slate-500">
                        {t("item.placed", { when: utc(hold.createdAt), who: hold.createdBy || tc("unknown") })}{" "}
                        <span data-hold-age={hold.id}>{t("item.age", { time: duration(now.getTime() - hold.createdAt.getTime(), tc) })}</span>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {old ? <StatusChip tone="bad">{t("item.old", { days: HOLD_ATTENTION_DAYS })}</StatusChip> : null}
                      <StatusChip tone={hold.openRuns > 0 ? "wait" : "neutral"}>
                        {hold.openRuns === 0 ? t("item.noRuns") : t("item.runs", { count: hold.openRuns })}
                      </StatusChip>
                    </div>
                  </div>
                  <div className="mt-2">
                    <HoldLinks hold={hold} t={t} />
                  </div>
                  {can("hold.resolve") ? <HoldDecision flagId={hold.id} openRuns={hold.openRuns} /> : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <p className={LEAD}>{t("lead")}</p>

      <Explainer
        title={t("explainer.title")}
        open={open.length === 0}
        items={[
          { icon: "pause_circle", title: t("explainer.wait.title"), text: t("explainer.wait.text") },
          { icon: "play_circle", title: t("explainer.release.title"), text: t("explainer.release.text") },
          { icon: "block", title: t("explainer.reject.title"), text: t("explainer.reject.text") },
        ]}
        note={t("explainer.note", { days: HOLD_ATTENTION_DAYS })}
      />

      <section id="place" className={`mt-6 scroll-mt-6 ${CARD} p-5`}>
        <h2 className="text-sm font-semibold text-slate-900">{t("place.heading")}</h2>
        <HelpLine className="mt-1 max-w-2xl">{t("place.when")}</HelpLine>
        {can("hold.place") ? (
          <form action={placeHoldAction} className="mt-4 max-w-2xl">
            <div className="grid gap-4 sm:grid-cols-[14rem_1fr]">
              <label className="block">
                <span className={FIELD_LABEL}>{t("place.scope")}</span>
                <select name="scope" required defaultValue="run" className={`${INPUT} mt-1.5`}>
                  <option value="run">{t("place.scopeRun")}</option>
                  <option value="customer">{t("place.scopeCustomer")}</option>
                  <option value="host">{t("place.scopeHost")}</option>
                </select>
              </label>
              <label className="block">
                <span className={FIELD_LABEL}>{t("place.value")}</span>
                <input name="value" required maxLength={320} placeholder="shop.example.com" className={`${INPUT} mt-1.5`} />
              </label>
            </div>
            <div className="mt-4">
              <ConfirmFields reasonHint={t("place.reasonHint")} reasonMaxLength={190} confirmLabel={t("place.confirm")} />
            </div>
            <button type="submit" className={`${BTN_PRIMARY} mt-4 px-4 py-2.5 text-sm`}>
              {t("place.submit")}
            </button>
          </form>
        ) : (
          <p className="mt-4 flex items-start gap-1.5 text-xs leading-5 text-slate-500" data-role-note>
            <Icon name="lock" size={15} className="mt-0.5 shrink-0 text-slate-400" />
            <span className="min-w-0">{t("place.roleNote", { role: STAFF_ROLE_LABELS[admin.role] })}</span>
          </p>
        )}
      </section>

      <section className={`mt-6 overflow-hidden ${CARD}`}>
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-900">{t("decided.heading")}</h2>
          <HelpLine className="mt-1">{t("decided.text", { count: DECIDED_SHOWN })}</HelpLine>
        </div>
        {decided.length === 0 ? (
          <p className="px-5 py-5 text-sm text-slate-500">{t("decided.empty")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className={TABLE_HEAD}>
                <tr>
                  <th className="px-4 py-3">{t("decided.covered")}</th>
                  <th className="px-4 py-3">{t("decided.decision")}</th>
                  <th className="px-4 py-3">{t("decided.placed")}</th>
                  <th className="px-4 py-3">{t("decided.readMore")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {decided.map((hold) => (
                  <tr key={hold.id} className="align-top" data-hold-decided={hold.status}>
                    <td className="px-4 py-3">
                      <p className="break-words text-slate-900">{holdCovers(th, hold)}</p>
                      <p className="mt-0.5 break-words text-xs text-slate-500">{hold.reason}</p>
                    </td>
                    <td className="px-4 py-3">
                      <StatusChip tone={hold.status === "released" ? "good" : "bad"}>
                        {hold.status === "released" ? t("decided.released") : t("decided.rejected")}
                      </StatusChip>
                      <p className="mt-1 text-xs text-slate-500">{t("decided.when", { when: utc(hold.clearedAt, tc("notSet")), who: hold.clearedBy || tc("unknown") })}</p>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500">
                      {utc(hold.createdAt)}
                      <br />
                      {t("decided.by", { who: hold.createdBy || tc("unknown") })}
                    </td>
                    <td className="px-4 py-3">
                      <HoldLinks hold={hold} t={t} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="border-t border-slate-100 px-5 py-3 text-xs">
          <Link className={LINK} href="/admin/audit?action=run.hold">
            {t("decided.audit")}
          </Link>
        </p>
      </section>
    </div>
  );
}
