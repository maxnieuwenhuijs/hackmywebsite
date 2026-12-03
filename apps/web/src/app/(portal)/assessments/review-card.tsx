import { callLink } from "@/lib/deep-review";
import { needsExpertReview } from "@/lib/packages";
import { retestDay } from "@/lib/retests";
import { Icon } from "@/components/icon";

// The expert review on the page of a Deep test or of its retest (src/lib/deep-review.ts): before the run ends what
// will happen, while the review is open that a person on our team reviews the findings, and once the report is
// released the link to plan a call about it. No sentence promises a duration: the review has no deadline in the code.

function Card({ state, chip, children }: { state: string; chip: string; children: React.ReactNode }) {
  return (
    <section className="mt-6 rounded-[2px] border border-slate-200 bg-white p-5" data-review={state}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-slate-900">Expert review</h2>
        <span className="inline-flex items-center gap-1.5 rounded-[2px] border border-slate-200 bg-white px-2 py-1 text-xs font-semibold uppercase tracking-[0.06em] text-slate-700">
          <span className={`h-1.5 w-1.5 rounded-full ${state === "released" ? "bg-emerald-500" : state === "waiting" ? "bg-amber-400" : "bg-blue-500"}`} />
          {chip}
        </span>
      </div>
      {children}
    </section>
  );
}

export function ReviewCard({
  run,
}: {
  run: { tier: string; status: string; host: string; review: { status: string; releasedAt: Date | null } | null };
}) {
  if (!needsExpertReview(run.tier)) return null;
  if (!run.review) {
    // Only an open run gets here without a review: one that ended without a report has nothing to review.
    if (!["QUEUED", "PENDING_VERIFICATION", "RUNNING", "REPORTING"].includes(run.status)) return null;
    return (
      <Card state="ahead" chip="After the run">
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
          When this Deep test ends with a report, a person on our team reviews every finding before the report is released to
          you. You get a message when it is released.
        </p>
      </Card>
    );
  }
  if (run.review.status === "waiting") {
    return (
      <Card state="waiting" chip="In review">
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
          A person on our team is reviewing the findings of this Deep test before the report is released to you. You get a message
          when the report is released, with the code to open it.
        </p>
      </Card>
    );
  }
  // A report withdrawn while it waited has nothing to release: the final report card says that it was withdrawn.
  if (run.review.status !== "released") return null;
  return (
    <Card state="released" chip="Released">
      <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
        A person on our team reviewed the findings of this Deep test and released the report
        {run.review.releasedAt ? ` on ${retestDay(run.review.releasedAt)}` : ""}. Would you like to go through it with us?
      </p>
      <a className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline" href={callLink(run.host)} data-call-link>
        Plan a call about this report <Icon name="arrow_forward" size={15} />
      </a>
    </Card>
  );
}
