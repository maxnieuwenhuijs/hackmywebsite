import type { Metadata } from "next";
import Link from "next/link";
import { getSessionUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { formatUtc, localDeliveryCode, runHasReport } from "@/lib/report-bundle";
import { MAX_WRONG_CODES, hashDeliveryToken } from "@/lib/report-delivery";
import { Icon } from "@/components/icon";
import { DeliveryUnlock } from "@/components/delivery-unlock";
import { BTN_PRIMARY } from "@/lib/ui";

export const dynamic = "force-dynamic";

// The address of this page is a secret: keep it out of search engines and out of
// the Referer header of anything the page links to.
export const metadata: Metadata = {
  title: "Open your sealed report",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/** Why a delivery link cannot be used. "unknown" also covers a run that has no report. */
type Problem = "unknown" | "replaced" | "locked" | "expired" | "used";

const STILL_STORED = "The sealed report itself is still stored in the account. Its owner can request a new code after signing in.";

function problemText(problem: Problem, maxDownloads: number): string {
  switch (problem) {
    case "replaced":
      return "A newer code was issued for this report, so this code and its link no longer work. The newer code goes by email to the account owner, with a link of its own.";
    case "locked":
      return `This delivery code was locked after too many wrong codes and no longer works. ${STILL_STORED}`;
    case "expired":
      return `This delivery code has expired. A code is valid for 48 hours. ${STILL_STORED}`;
    case "used":
      return `This delivery code has been used ${maxDownloads} times, which is its limit. ${STILL_STORED}`;
    default:
      return "This link does not lead to a report. It may be incomplete, or the report behind it is no longer offered. If you are the owner, sign in: the run page shows whether a report is there.";
  }
}

export default async function DeliveryPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [delivery, viewer] = await Promise.all([
    prisma.deliveryCode.findUnique({
      where: { tokenHash: hashDeliveryToken(token) },
      include: { bundle: { select: { keyId: true, run: { select: { id: true, host: true, status: true, userId: true } } } } },
    }),
    getSessionUser(),
  ]);
  const isOwner = Boolean(delivery && viewer && viewer.id === delivery.bundle.run.userId);

  // Why the link cannot be used, one honest reason per case, in words a visitor may read.
  // A link we do not know and a link of a run without a report read the same. The tested
  // site, the run and the owner are never named on this side of the code: a stranger with
  // the link learns nothing here that the link itself does not already tell.
  const problem: Problem | null =
    !delivery || !runHasReport(delivery.bundle.run.status)
      ? "unknown"
      : delivery.lockedAt
        ? delivery.attempts >= MAX_WRONG_CODES
          ? "locked"
          : "replaced"
        : delivery.expiresAt <= new Date()
          ? "expired"
          : delivery.downloads >= delivery.maxDownloads
            ? "used"
            : null;

  if (!delivery || problem) {
    const reason: Problem = problem ?? "unknown";
    return (
      <main className="mx-auto flex min-h-[70vh] max-w-xl flex-col justify-center px-6 py-16">
        <Link className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-slate-900" href="/">
          <Icon name="arrow_back" size={16} /> hackmywebsite.ai
        </Link>
        <div className="mt-8 rounded-[2px] border border-slate-200 bg-white p-6" data-delivery-problem={reason}>
          <Icon name="link_off" size={24} className="text-slate-400" />
          <h1 className="mt-3 text-2xl font-semibold tracking-tight text-slate-900">This delivery link is not available.</h1>
          <p className="mt-2 text-sm leading-6 text-slate-500">{problemText(reason, delivery?.maxDownloads ?? 0)}</p>
          {isOwner && delivery ? (
            <Link className={`${BTN_PRIMARY} mt-5 px-4 py-2.5 text-sm`} href={`/assessments/${delivery.bundle.run.id}`}>
              {reason === "unknown" ? "Open the run page" : "Request a new code"}
              <Icon name="arrow_forward" size={16} />
            </Link>
          ) : (
            <Link className={`${BTN_PRIMARY} mt-5 px-4 py-2.5 text-sm`} href="/login">
              {reason === "unknown" ? "Sign in" : "Sign in to reissue"}
              <Icon name="arrow_forward" size={16} />
            </Link>
          )}
        </div>
      </main>
    );
  }

  // The wrapped private key goes to the signed-in owner only (D20). Anybody else with
  // the link reads it from their own recovery kit file, in their own browser.
  const ownerKey = isOwner
    ? await prisma.userKey.findFirst({ where: { keyId: delivery.bundle.keyId, userId: viewer!.id } })
    : null;
  const left = delivery.maxDownloads - delivery.downloads;

  return (
    <main className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
      <Link className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-slate-900" href="/">
        <Icon name="arrow_back" size={16} /> hackmywebsite.ai
      </Link>
      <div className="mt-8">
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Sealed delivery</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">Open your report.</h1>
        <p className="mt-2 max-w-xl text-sm leading-6 text-slate-500">
          The report for {delivery.bundle.run.host} is sealed to your report key. Enter the 48-hour code from the email and your report passphrase. Decryption happens in this browser.
        </p>
        <p className="mt-2 max-w-xl text-xs leading-5 text-slate-400">
          Link expires {formatUtc(delivery.expiresAt)}. {left} {left === 1 ? "download" : "downloads"} left. A download is
          one fetch of the encrypted file with this code. Saving or printing the opened report does not count.
        </p>
      </div>
      <div className="mt-6">
        <DeliveryUnlock
          token={token}
          host={delivery.bundle.run.host}
          keyId={delivery.bundle.keyId}
          viewer={isOwner ? "owner" : viewer ? "other" : "anonymous"}
          ownerKey={
            ownerKey?.encryptedPrivateKey && ownerKey.kdfSalt && ownerKey.kdfIters
              ? {
                  keyId: ownerKey.keyId,
                  encryptedPrivateKey: ownerKey.encryptedPrivateKey,
                  kdfSalt: ownerKey.kdfSalt,
                  kdfIters: ownerKey.kdfIters,
                }
              : null
          }
          keyRetired={Boolean(ownerKey?.revokedAt)}
          devCode={localDeliveryCode()}
        />
      </div>
      <div className="mt-6 flex gap-3 rounded-[2px] border border-slate-200 bg-white p-4 text-xs leading-5 text-slate-500">
        <Icon name="lock" size={16} className="mt-0.5 shrink-0 text-blue-700" />
        <p>
          Support cannot decrypt the report or reset your passphrase. That is on purpose: the sealed report opens only with
          your report key and your passphrase. A code can be used {delivery.maxDownloads} times. Typing the wrong
          passphrase does not use one up.
        </p>
      </div>
    </main>
  );
}
