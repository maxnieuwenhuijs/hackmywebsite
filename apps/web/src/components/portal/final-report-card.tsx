import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { finalReportState, formatUtc, reissueDeliveryForOwner, type FinalReportState } from "@/lib/report-bundle";
import { PARKED_DAYS } from "@/lib/run-lifecycle";
import { Icon } from "@/components/icon";
import { BTN_PRIMARY, BTN_SECONDARY } from "@/lib/ui";

// The "Final report" card of a run page. A server component that shows what is true
// right now, read from the bundle and its delivery code: nothing here depends on
// query parameters or on a notification.
//
//   <FinalReportCard runId={run.id} userId={user.id} />


/** "Email me a new code". Ownership comes from the session, never from the form. */
async function reissueAction(formData: FormData) {
  "use server";
  const user = await requireUser();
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

function size(bytes: number) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function KeyLink({ label = "Set report passphrase" }: { label?: string }) {
  return (
    <Link className={`${BTN_SECONDARY} mt-4 px-3 py-2 text-xs`} href="/report-key">
      <Icon name="key" size={15} />
      {label}
    </Link>
  );
}

function WithoutBundle({ state }: { state: FinalReportState }) {
  const { run } = state;
  if (state.ending === "open") {
    if (state.hasActiveKey) {
      return (
        <p className="mt-2 text-sm leading-6 text-slate-500">
          The report will be sealed and delivered after the run completes. We send a 48-hour code and you decrypt it in the browser.
        </p>
      );
    }
    return (
      <>
        <p className="mt-3"><Chip tone="wait">Report key missing</Chip></p>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          This run cannot start: its report has to be sealed to your report key, and this account has none. Set a report
          passphrase and the run starts by itself. Without one it is cancelled after {PARKED_DAYS} days, at no charge.
        </p>
        <KeyLink />
      </>
    );
  }
  if (state.ending === "none") {
    // Whatever the scanner uploaded before the run ended, it is not a report and is not offered.
    return (
      <>
        <p className="mt-3"><Chip tone="off">No report</Chip></p>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          This run ended without a report. A report is released only for a run that ends with a complete or partial
          result, so there is nothing to open and no code to request.
        </p>
      </>
    );
  }
  if (state.withdrawnAt) {
    return (
      <>
        <p className="mt-3"><Chip tone="off">Report withdrawn</Chip></p>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          The report of this run was withdrawn on {formatUtc(state.withdrawnAt)}. The sealed file and its delivery codes
          are deleted, so it can no longer be opened. Contact support if you have questions about this.
        </p>
      </>
    );
  }
  if (state.demo && !state.hasActiveKey) {
    return (
      <>
        <p className="mt-3"><Chip tone="wait">Report key missing</Chip></p>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          The run is finished, but there is no report key to seal the report to. Set a report passphrase and this preview
          seals the report to your new key right away.
        </p>
        <KeyLink />
      </>
    );
  }
  return (
    <>
      <p className="mt-3"><Chip tone="off">No sealed report</Chip></p>
      <p className="mt-3 text-sm leading-6 text-slate-500">
        This run finished without a sealed report. A report cannot be sealed afterwards, because the portal never holds a
        readable copy. Contact support with the run id {run.id}.
      </p>
    </>
  );
}

function DeliveryLine({ state }: { state: FinalReportState }) {
  const delivery = state.delivery;
  if (!delivery) {
    return (
      <>
        <p className="mt-3"><Chip tone="off">No code</Chip></p>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          There is no delivery code for this report at the moment. The sealed report itself is stored. Request a code below.
        </p>
      </>
    );
  }
  const left = delivery.maxDownloads - delivery.downloads;
  if (delivery.state === "active") {
    return (
      <>
        <p className="mt-3"><Chip tone="ok">Code active</Chip></p>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          The code is valid until {formatUtc(delivery.expiresAt)}. {left} of {delivery.maxDownloads} downloads left. A
          download is one fetch of the encrypted file with the code.
        </p>
        {delivery.link ? (
          <Link href={delivery.link} className={`${BTN_PRIMARY} mt-4 px-3 py-2 text-xs`}>
            <Icon name="lock_open" size={15} />
            Open sealed report
          </Link>
        ) : (
          <p className="mt-2 text-xs leading-5 text-slate-500">Open it with the link in the email, or request a new code below.</p>
        )}
      </>
    );
  }
  const text =
    delivery.state === "expired"
      ? `The last code expired on ${formatUtc(delivery.expiresAt)}.`
      : delivery.state === "used"
        ? `The last code was used ${delivery.maxDownloads} times, which is its limit.`
        : `The last code was locked${delivery.lockedAt ? ` on ${formatUtc(delivery.lockedAt)}` : ""}${delivery.attempts >= 10 ? " after 10 wrong attempts" : ""}.`;
  return (
    <>
      <p className="mt-3">
        <Chip tone={delivery.state === "locked" ? "wait" : "off"}>
          {delivery.state === "expired" ? "Code expired" : delivery.state === "used" ? "Code used up" : "Code locked"}
        </Chip>
      </p>
      <p className="mt-3 text-sm leading-6 text-slate-500">{text} The sealed report itself is untouched. Request a new code below.</p>
    </>
  );
}

function MailLine({ state }: { state: FinalReportState }) {
  const mail = state.delivery?.mail;
  if (!mail || mail.status === "unknown") return null;
  const text =
    mail.status === "sent"
      ? `The code was mailed to ${mail.to}.`
      : mail.status === "pending"
        ? `The mail with the code has not left yet. We keep trying to deliver it to ${mail.to}.`
        : mail.status === "bounced"
          ? `The mail with the code was sent to ${mail.to} but came back undelivered. Contact support: the address of an account cannot be changed in the portal.`
          : mail.status === "suppressed"
            ? `We do not send mail to ${mail.to}: earlier mail to this address bounced or was refused. Contact support.`
            : `The mail with the code could not be sent to ${mail.to}. Request a new code. If this keeps happening, contact support.`;
  return (
    <p className="mt-2 text-xs leading-5 text-slate-500" data-mail-status={mail.status}>
      {text}
    </p>
  );
}

export async function FinalReportCard({ runId, userId }: { runId: string; userId: string }) {
  const state = await finalReportState(runId, userId);
  if (!state) return null;
  const { bundle, reissue } = state;

  // A Deep report waits for its expert review (src/lib/deep-review.ts): no code exists for it yet, and none can be asked for.
  const review = await prisma.runReview.findUnique({ where: { runId: state.run.id }, select: { status: true } });
  if (review?.status === "waiting") {
    return (
      <div id="final-report" data-final-report-card="review" className="rounded-[2px] border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-semibold text-slate-900">Final report</h2>
        <p className="mt-3"><Chip tone="wait">In expert review</Chip></p>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          The report is sealed to your report key. Before it is released to you, a person on our team reviews the findings of this
          Deep test. You get a message with the code to open the report when it is released.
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
      <h2 className="text-sm font-semibold text-slate-900">Final report</h2>
      {!bundle ? (
        <WithoutBundle state={state} />
      ) : (
        <>
          <p className="mt-2 text-sm leading-6 text-slate-500">
            The report is sealed to your report key. The portal stores the sealed file only and cannot open it.
          </p>
          <DeliveryLine state={state} />
          <MailLine state={state} />

          <dl className="mt-4 space-y-3 border-t border-slate-100 pt-4 text-xs">
            <div>
              <dt className="font-semibold uppercase tracking-[0.06em] text-slate-500">Sealed to key</dt>
              <dd className="mt-1 font-mono text-[11px] text-slate-600">{bundle.keyId}</dd>
              {bundle.keyRetired ? (
                <dd className="mt-1 leading-5 text-slate-500">An earlier key. This report opens with the passphrase that key had.</dd>
              ) : null}
            </div>
            <div>
              <dt className="font-semibold uppercase tracking-[0.06em] text-slate-500">Sealed bundle SHA-256</dt>
              <dd className="mt-1 break-all font-mono text-[11px] text-slate-600" data-testid="bundle-sha256">{bundle.sha256}</dd>
              <dd className="mt-1 leading-5 text-slate-500">
                {size(bundle.bytes)}, sealed {formatUtc(bundle.createdAt)}. The delivery page checks the download against this hash before it opens anything.
              </dd>
            </div>
          </dl>

          <div className="mt-4 border-t border-slate-100 pt-4">
            {reissue.allowed ? (
              <form action={reissueAction}>
                <input type="hidden" name="runId" value={state.run.id} />
                <button className={`${BTN_SECONDARY} px-3 py-2 text-xs`} type="submit">
                  <Icon name="mail" size={15} />
                  Email me a new code
                </button>
              </form>
            ) : (
              <p className="text-xs leading-5 text-slate-500" data-reissue="limited">
                You requested {reissue.limit} new codes in the last hour. The next one is possible after {reissue.retryAt ? formatUtc(reissue.retryAt) : "an hour"}.
              </p>
            )}
            <p className="mt-3 text-[11px] leading-5 text-slate-400">
              The delivery code expires after 48 hours. Your passphrase is required to decrypt. A new code replaces the
              current one and goes to the account address only. At most {reissue.limit} new codes per hour.
            </p>
            {state.localCode ? (
              <p className="mt-3 rounded-[2px] border border-slate-200 bg-slate-50 p-2 font-mono text-[10px] text-slate-600">
                Local delivery code: {state.localCode}
              </p>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
