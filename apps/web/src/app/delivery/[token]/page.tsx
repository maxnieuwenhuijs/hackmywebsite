import { ClientMessages } from "@/i18n/client-messages";
import type { Metadata } from "next";
import Link from "next/link";
import { getSessionUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { formatUtc, localDeliveryCode, runHasReport } from "@/lib/report-bundle";
import { MAX_WRONG_CODES, hashDeliveryToken } from "@/lib/report-delivery";
import { reportZipReadme } from "@/lib/report-zip-readme";
import { Icon } from "@/components/icon";
import { Logo } from "@/components/logo";
import { DeliveryUnlock } from "@/components/delivery-unlock";
import { BTN_PRIMARY } from "@/lib/ui";
import { getI18n, getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";

export const dynamic = "force-dynamic";

// The address of this page is a secret: keep it out of search engines and out of
// the Referer header of anything the page links to.
export async function generateMetadata(): Promise<Metadata> {
  return {
  title: (await getT("delivery"))("metaTitle"),
  robots: { index: false, follow: false },
  referrer: "no-referrer",
  };
}

/** Why a delivery link cannot be used. "unknown" also covers a run that has no report. */
type Problem = "unknown" | "replaced" | "locked" | "expired" | "used";

function problemText(problem: Problem, maxDownloads: number, t: Translate): string {
  return t(`problem.${problem}`, { max: maxDownloads, stillStored: t("stillStored") });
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

  const { t, f } = await getI18n("delivery");
  if (!delivery || problem) {
    const reason: Problem = problem ?? "unknown";
    return (
      <main className="mx-auto flex min-h-[70vh] max-w-xl flex-col justify-center px-6 py-16">
        <Link className="flex w-fit" href="/" aria-label="hackmywebsite.ai">
          <Logo />
        </Link>
        <div className="mt-8 rounded-[2px] border border-slate-200 bg-white p-6" data-delivery-problem={reason}>
          <Icon name="link_off" size={24} className="text-slate-400" />
          <h1 className="mt-3 text-2xl font-semibold tracking-tight text-slate-900">{t("notAvailable")}</h1>
          <p className="mt-2 text-sm leading-6 text-slate-500">{problemText(reason, delivery?.maxDownloads ?? 0, t)}</p>
          {isOwner && delivery ? (
            <Link className={`${BTN_PRIMARY} mt-5 px-4 py-2.5 text-sm`} href={`/assessments/${delivery.bundle.run.id}`}>
              {reason === "unknown" ? t("openRun") : t("requestCode")}
              <Icon name="arrow_forward" size={16} />
            </Link>
          ) : (
            <Link className={`${BTN_PRIMARY} mt-5 px-4 py-2.5 text-sm`} href="/login">
              {reason === "unknown" ? t("signIn") : t("signInReissue")}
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
      <Link className="flex w-fit" href="/" aria-label="hackmywebsite.ai">
        <Logo />
      </Link>
      <div className="mt-8">
        <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">{t("title")}</h1>
        <p className="mt-2 max-w-xl text-sm leading-6 text-slate-500">
          {t("intro", { host: delivery.bundle.run.host })}
        </p>
        <p className="mt-2 max-w-xl text-xs leading-5 text-slate-400">
          {t("expires", { date: f.locale === "en" ? formatUtc(delivery.expiresAt) : t("utc", { date: f.dateTime(delivery.expiresAt, { dateStyle: "long", timeStyle: "short", timeZone: "UTC" }) }), left })}
        </p>
      </div>
      <div className="mt-6">
        <ClientMessages namespaces={["delivery.unlock", "delivery.problem", "delivery.stillStored", "portal.domains.errors.code-wrong", "portal.run.notice.cancelRate"]}>
        <DeliveryUnlock
          token={token}
          host={delivery.bundle.run.host}
          keyId={delivery.bundle.keyId}
          maxDownloads={delivery.maxDownloads}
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
          zipReadme={reportZipReadme()}
        />
        </ClientMessages>
      </div>
      <div className="mt-6 flex gap-3 rounded-[2px] border border-slate-200 bg-white p-4 text-xs leading-5 text-slate-500">
        <Icon name="lock" size={16} className="mt-0.5 shrink-0 text-blue-700" />
        <p>
          {t("support", { max: delivery.maxDownloads })}
        </p>
      </div>
    </main>
  );
}
