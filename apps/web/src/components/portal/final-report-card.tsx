import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireWriter } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { finalReportState, reissueDeliveryForOwner, type FinalReportState } from "@/lib/report-bundle";
import { getI18n, getT } from "@/i18n/server";
import type { Formatters, Translate } from "@/i18n/translator";
import { PARKED_DAYS } from "@/lib/run-lifecycle";
import { Icon } from "@/components/icon";
import { MoreInfo } from "@/components/portal/more-info";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";

// The "Final report" card of a run page. A server component that shows what is true
// right now, read from the bundle and its delivery code: nothing here depends on
// query parameters or on a notification.
//
//   <FinalReportCard runId={run.id} userId={user.id} />


/** "Email me a new code". Ownership comes from the session, never from the form. */
async function reissueAction(formData: FormData) {
  "use server";
  const user = await requireWriter();
  const runId = String(formData.get("runId") || "");
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(runId)) redirect("/assessments");
  const result = await reissueDeliveryForOwner({ runId, userId: user.id, email: user.email });
  revalidatePath(`/assessments/${runId}`);
  if (result.status === "missing") redirect(`/assessments/${runId}?error=report`);
  if (result.status === "limited") redirect(`/assessments/${runId}?reissue=limited`);
  // The code exists and the old one is dead, whatever happened to the mail.
  // The card itself says whether the mail left.
  redirect(`/assessments/${runId}?reissued=1`);
}

function Chip({ tone, children }: { tone: "ok" | "wait" | "off"; children: React.ReactNode }) {
  const dot = tone === "ok" ? "bg-emerald-500" : tone === "wait" ? "bg-amber-400" : "bg-slate-300";
  return (
    <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700">
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
      {children}
    </span>
  );
}

type I = { t: Translate; f: Formatters };

/** The card heading with its icon in front, outside the heading itself. */
function Title({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <Icon name="lock" size={17} className="shrink-0 text-blue-700" />
      <h2 className="text-sm font-semibold text-slate-900">{children}</h2>
    </div>
  );
}

/** "4 December 2026, 10:42 UTC" in English, the same parts in the visitor's language. */
function utc(f: Formatters, t: Translate, date: Date) {
  const day = f.date(date, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const time = f.time(date, { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
  return t("utc", { day, time });
}

function size(bytes: number, t: Translate, f: Formatters) {
  if (bytes < 1024) return t("bytes", { size: bytes });
  if (bytes < 1024 * 1024) return t("kb", { size: f.locale === "en" ? (bytes / 1024).toFixed(1) : f.number(bytes / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) });
  return t("mb", { size: f.locale === "en" ? (bytes / (1024 * 1024)).toFixed(1) : f.number(bytes / (1024 * 1024), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) });
}

function KeyLink({ label }: { label: string }) {
  return (
    <Link className={`${BTN_SECONDARY} mt-4 px-3 py-2 text-xs`} href="/report-key">
      <Icon name="key" size={15} />
      {label}
    </Link>
  );
}

function WithoutBundle({ state, t, f }: { state: FinalReportState } & I) {
  const { run } = state;
  if (state.ending === "open") {
    if (state.hasActiveKey) {
      return (
        <p className="mt-2 text-sm leading-6 text-slate-500">
          {t("open")}
        </p>
      );
    }
    return (
      <>
        <p className="mt-3"><Chip tone="wait">{t("chip.keyMissing")}</Chip></p>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          {t("parked", { days: PARKED_DAYS })}
        </p>
        <KeyLink label={t("setKey")} />
      </>
    );
  }
  if (state.ending === "none") {
    // Whatever the scanner uploaded before the run ended, it is not a report and is not offered.
    return (
      <>
        <p className="mt-3"><Chip tone="off">{t("chip.noReport")}</Chip></p>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          {t("noReport")}
        </p>
      </>
    );
  }
  if (state.withdrawnAt) {
    return (
      <>
        <p className="mt-3"><Chip tone="off">{t("chip.withdrawn")}</Chip></p>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          {t("withdrawn", { date: utc(f, t, state.withdrawnAt) })}
        </p>
      </>
    );
  }
  if (state.demo && !state.hasActiveKey) {
    return (
      <>
        <p className="mt-3"><Chip tone="wait">{t("chip.keyMissing")}</Chip></p>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          {t("demoNoKey")}
        </p>
        <KeyLink label={t("setKey")} />
      </>
    );
  }
  return (
    <>
      <p className="mt-3"><Chip tone="off">{t("chip.noBundle")}</Chip></p>
      <p className="mt-3 text-sm leading-6 text-slate-500">
        {t("noBundle", { id: run.id })}
      </p>
    </>
  );
}

function DeliveryLine({ state, t, f }: { state: FinalReportState } & I) {
  const delivery = state.delivery;
  if (!delivery) {
    return (
      <>
        <p className="mt-3"><Chip tone="off">{t("chip.noCode")}</Chip></p>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          {t("noCode")}
        </p>
      </>
    );
  }
  const left = delivery.maxDownloads - delivery.downloads;
  if (delivery.state === "active") {
    return (
      <>
        <p className="mt-3"><Chip tone="ok">{t("chip.active")}</Chip></p>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          {t("active", { until: utc(f, t, delivery.expiresAt), left, max: delivery.maxDownloads })}
        </p>
        {delivery.link ? (
          <Link href={delivery.link} className={`${BTN_PRIMARY} mt-4 px-3 py-2 text-xs`}>
            <Icon name="lock_open" size={15} />
            {t("openReport")}
          </Link>
        ) : (
          <p className="mt-2 text-xs leading-5 text-slate-500">{t("openByMail")}</p>
        )}
      </>
    );
  }
  const text =
    delivery.state === "expired"
      ? t("expired", { date: utc(f, t, delivery.expiresAt) })
      : delivery.state === "used"
        ? t("usedUp", { max: delivery.maxDownloads })
        : t(delivery.lockedAt ? "lockedOn" : "locked", { date: delivery.lockedAt ? utc(f, t, delivery.lockedAt) : "", attempts: delivery.attempts >= 10 ? "yes" : "no" });
  return (
    <>
      <p className="mt-3">
        <Chip tone={delivery.state === "locked" ? "wait" : "off"}>
          {delivery.state === "expired" ? t("chip.expired") : delivery.state === "used" ? t("chip.usedUp") : t("chip.locked")}
        </Chip>
      </p>
      <p className="mt-3 text-sm leading-6 text-slate-500">{text} {t("untouched")}</p>
    </>
  );
}

function MailLine({ state, t }: { state: FinalReportState; t: Translate }) {
  const mail = state.delivery?.mail;
  if (!mail || mail.status === "unknown") return null;
  const text =
    mail.status === "sent"
      ? t("mail.sent", { to: mail.to })
      : mail.status === "pending"
        ? t("mail.pending", { to: mail.to })
        : mail.status === "bounced"
          ? t("mail.bounced", { to: mail.to })
          : mail.status === "suppressed"
            ? t("mail.suppressed", { to: mail.to })
            : t("mail.failed", { to: mail.to });
  return (
    <p className="mt-2 text-xs leading-5 text-slate-500" data-mail-status={mail.status}>
      {text}
    </p>
  );
}

/** The same card for the test of the shared demo account: its report is there for every demo visitor (src/app/demo/report/route.ts). */
export async function DemoReportCard() {
  const [t, demo] = await Promise.all([getT("portal.finalReport"), getT("demo.report")]);
  return (
    <div id="final-report" data-final-report-card="demo" className="rounded-[2px] border border-slate-200 bg-white p-5">
      <Title>{t("title")}</Title>
      <p className="mt-3"><Chip tone="ok">{demo("ready")}</Chip></p>
      <p className="mt-3 text-sm leading-6 text-slate-500">{demo("body")}</p>
      <a className={`${BTN_PRIMARY} mt-4 px-3 py-2 text-xs`} href="/demo/report" target="_blank" rel="noopener">
        <Icon name="lock_open" size={15} />
        {demo("open")}
      </a>
    </div>
  );
}

export async function FinalReportCard({ runId, userId }: { runId: string; userId: string }) {
  const state = await finalReportState(runId, userId);
  if (!state) return null;
  const { bundle, reissue } = state;
  const { t, f } = await getI18n("portal.finalReport");
  const more = (await getT("portal.explainer"))("more");

  // A Deep report waits for its expert review (src/lib/deep-review.ts): no code exists for it yet, and none can be asked for.
  const review = await prisma.runReview.findUnique({ where: { runId: state.run.id }, select: { status: true } });
  if (review?.status === "waiting") {
    return (
      <div id="final-report" data-final-report-card="review" className="rounded-[2px] border border-slate-200 bg-white p-5">
        <Title>{t("title")}</Title>
        <p className="mt-3"><Chip tone="wait">{t("chip.review")}</Chip></p>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          {t("review")}
        </p>
      </div>
    );
  }

  return (
    <div
      id="final-report"
      data-final-report-card={
        bundle
          ? state.delivery?.state ?? "no-code"
          : state.ending === "open"
            ? "open"
            : state.ending === "none"
              ? "no-report"
              : state.withdrawnAt
                ? "withdrawn"
                : "no-bundle"
      }
      className="rounded-[2px] border border-slate-200 bg-white p-5"
    >
      <Title>{t("title")}</Title>
      {!bundle ? (
        <WithoutBundle state={state} t={t} f={f} />
      ) : (
        <>
          <DeliveryLine state={state} t={t} f={f} />
          <MailLine state={state} t={t} />
          <p className="mt-2 text-xs leading-5 text-slate-500">{t("retention")}</p>

          <div className="mt-4 border-t border-slate-100 pt-4">
            {reissue.allowed ? (
              <form action={reissueAction}>
                <input type="hidden" name="runId" value={state.run.id} />
                <button className={`${BTN_SECONDARY} px-3 py-2 text-xs`} type="submit">
                  <Icon name="mail" size={15} />
                  {t("reissue")}
                </button>
              </form>
            ) : (
              <p className="text-xs leading-5 text-slate-500" data-reissue="limited">
                {t("limited", { limit: reissue.limit, retry: reissue.retryAt ? utc(f, t, reissue.retryAt) : t("anHour") })}
              </p>
            )}
            {state.localCode ? (
              <p className="mt-3 rounded-[2px] border border-slate-200 bg-slate-50 p-2 font-mono text-[10px] text-slate-600">
                {t("localCode", { code: state.localCode })}
              </p>
            ) : null}
          </div>

          {/* How the report is sealed and delivered: there for whoever wants to check it, not in the way. */}
          <MoreInfo className="mt-4" label={more}>
            <p>{t("sealed")}</p>
            <p className="mt-2">{t("rules", { limit: reissue.limit })}</p>
            <dl className="mt-3 space-y-3 border-t border-slate-200 pt-3">
              <div>
                <dt className="font-semibold uppercase tracking-[0.06em] text-slate-500">{t("sealedToKey")}</dt>
                <dd className="mt-1 font-mono text-[11px] text-slate-600">{bundle.keyId}</dd>
                {bundle.keyRetired ? (
                  <dd className="mt-1 leading-5 text-slate-500">{t("earlierKey")}</dd>
                ) : null}
              </div>
              <div>
                <dt className="font-semibold uppercase tracking-[0.06em] text-slate-500">{t("sha")}</dt>
                <dd className="mt-1 break-all font-mono text-[11px] text-slate-600" data-testid="bundle-sha256">{bundle.sha256}</dd>
                <dd className="mt-1 leading-5 text-slate-500">
                  {t("bundleLine", { size: size(bundle.bytes, t, f), date: utc(f, t, bundle.createdAt) })}
                </dd>
              </div>
            </dl>
          </MoreInfo>
        </>
      )}
    </div>
  );
}
