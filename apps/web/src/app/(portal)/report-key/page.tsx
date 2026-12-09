import Link from "next/link";
import { ClientMessages } from "@/i18n/client-messages";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { Icon } from "@/components/icon";
import { ReportKeySetup, type ReportKeyData } from "@/components/portal/report-key-setup";
import { IconLines, MoreInfo } from "@/components/portal/more-info";
import { getT } from "@/i18n/server";

export const dynamic = "force-dynamic";

export default async function ReportKeyPage() {
  const user = await requireUser();
  const t = await getT("portal.reportKey");
  const [keys, activeRuns] = await Promise.all([
    prisma.userKey.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" } }),
    prisma.run.count({ where: { userId: user.id, status: { in: ["QUEUED", "RUNNING", "REPORTING", "PENDING_VERIFICATION"] } } }),
  ]);
  const sealed = keys.length
    ? await prisma.reportBundle.groupBy({ by: ["keyId"], where: { keyId: { in: keys.map((key) => key.keyId) } }, _count: { _all: true } })
    : [];
  const reportsFor = (keyId: string) => sealed.find((row) => row.keyId === keyId)?._count._all ?? 0;

  // The owner's own wrapped keys, for the recovery kit and the local passphrase check.
  // They are useless without the passphrase, which is never on this page's server side.
  const usable = keys.filter((key) => key.encryptedPrivateKey && key.kdfSalt && key.kdfIters);
  const toData = (key: (typeof keys)[number]): ReportKeyData => ({
    keyId: key.keyId,
    publicKeySpki: key.publicKeySpki,
    encryptedPrivateKey: key.encryptedPrivateKey || "",
    kdfSalt: key.kdfSalt || "",
    kdfIters: key.kdfIters || 0,
    createdAt: key.createdAt.toISOString(),
    reports: reportsFor(key.keyId),
    retiredAt: key.revokedAt ? key.revokedAt.toISOString() : null,
  });
  const active = usable.find((key) => !key.revokedAt) ?? null;
  const retired = usable.filter((key) => key.revokedAt);

  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">{t("eyebrow")}</p>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">{t("title")}</h1>
      {/* The main action of the page, right under the title: set or manage the key. */}
      <div className="mt-6 max-w-3xl">
        <ClientMessages namespaces={["portal.reportKey.setup"]}>
          <ReportKeySetup
            activeKey={active ? toData(active) : null}
            retiredKeys={retired.map(toData)}
            activeRuns={activeRuns}
          />
        </ClientMessages>
      </div>
      {/* Why a passphrase, and what it protects: closed. The setup itself warns that there is no reset. */}
      <MoreInfo className="mt-6 max-w-3xl" label={t("explainer.title")}>
        <p>{t("intro")}</p>
        <IconLines
          className="mt-3"
          lines={[
            ["key", <><span className="font-medium text-slate-900">{t("explainer.makeTitle")}</span>: {t("explainer.makeText")}</>],
            ["lock", <><span className="font-medium text-slate-900">{t("explainer.lockTitle")}</span>: {t("explainer.lockText")}</>],
            ["visibility_off", <><span className="font-medium text-slate-900">{t("explainer.staffTitle")}</span>: {t("explainer.staffText")}</>],
          ]}
        />
        <p className="mt-3 border-t border-slate-200 pt-3">{t("explainer.note")}</p>
      </MoreInfo>
      <div className="mt-6 flex flex-wrap gap-4 text-sm">
        <Link className="inline-flex items-center gap-2 text-blue-700 hover:underline" href="/dashboard">
          <Icon name="arrow_back" size={16} /> {t("dashboard")}
        </Link>
        <Link className="inline-flex items-center gap-2 text-slate-500 hover:underline" href="/assessments">
          {t("assessments")} <Icon name="arrow_forward" size={15} />
        </Link>
      </div>
    </div>
  );
}
