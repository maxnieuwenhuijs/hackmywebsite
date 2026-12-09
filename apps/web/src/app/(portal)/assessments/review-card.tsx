import { callLink } from "@/lib/deep-review";
import { needsExpertReview } from "@/lib/packages";
import { Icon } from "@/components/icon";
import { getI18n } from "@/i18n/server";

// The expert review on the page of a Deep test (src/lib/deep-review.ts): before the run ends what
// will happen, while the review is open that an expert from our team reviews the findings, and once the report is
// released the link to plan a call about it. No sentence promises a duration: the review has no deadline in the code.

function Card({ state, chip, title, children }: { state: string; chip: string; title: string; children: React.ReactNode }) {
  return (
    <section className="mt-6 rounded-[2px] border border-slate-200 bg-white p-5" data-review={state}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Icon name="person_search" size={17} className="shrink-0 text-blue-700" />
          <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2 py-1 text-xs font-semibold uppercase tracking-[0.06em] text-slate-700">
          <span className={`h-1.5 w-1.5 rounded-full ${state === "released" ? "bg-emerald-500" : state === "waiting" ? "bg-amber-400" : "bg-blue-500"}`} />
          {chip}
        </span>
      </div>
      {children}
    </section>
  );
}

export async function ReviewCard({
  run,
}: {
  run: { tier: string; status: string; host: string; review: { status: string; releasedAt: Date | null } | null };
}) {
  if (!needsExpertReview(run.tier)) return null;
  const { t, f } = await getI18n("portal.run.review");
  const title = t("title");
  if (!run.review) {
    // Only an open run gets here without a review: one that ended without a report has nothing to review.
    if (!["QUEUED", "PENDING_VERIFICATION", "RUNNING", "REPORTING"].includes(run.status)) return null;
    return (
      <Card state="ahead" chip={t("chipAhead")} title={title}>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
          {t("ahead")}
        </p>
      </Card>
    );
  }
  if (run.review.status === "waiting") {
    return (
      <Card state="waiting" chip={t("chipWaiting")} title={title}>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
          {t("waiting")}
        </p>
      </Card>
    );
  }
  // A report withdrawn while it waited has nothing to release: the final report card says that it was withdrawn.
  if (run.review.status !== "released") return null;
  return (
    <Card state="released" chip={t("chipReleased")} title={title}>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
        {run.review.releasedAt ? t("releasedOn", { date: f.date(run.review.releasedAt, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) }) : t("released")}
      </p>
      <a className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href={callLink(run.host)} data-call-link>
        {t("call")} <Icon name="arrow_forward" size={15} />
      </a>
    </Card>
  );
}
