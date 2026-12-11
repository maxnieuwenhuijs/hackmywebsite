import { ClientMessages } from "@/i18n/client-messages";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { ReportKeySetup, type ReportKeyData } from "@/components/portal/report-key-setup";
import { IconLines, MoreInfo } from "@/components/portal/more-info";
import { getI18n } from "@/i18n/server";

export const dynamic = "force-dynamic";

export default async function ReportKeyPage() {
  const user = await requireUser();
  const { t } = await getI18n("portal.reportKey");
  const tAll = (await getI18n()).t;
  const [keys, activeRuns, verified] = await Promise.all([
    prisma.userKey.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" } }),
    prisma.run.count({ where: { userId: user.id, status: { in: ["QUEUED", "RUNNING", "REPORTING", "PENDING_VERIFICATION"] } } }),
    prisma.domain.count({ where: { userId: user.id, status: "VERIFIED", OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } }),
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

  // Why a passphrase, and what it protects: closed. The first step itself says that nobody can reset it.
  const info = (
    <MoreInfo className="mt-8" label={t("explainer.title")}>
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
  );

  return (
    <ClientMessages namespaces={["portal.steps", "portal.reportKey.setup", "delivery.unlock.crypto", "portal.run.notice.cancelRate"]}>
      <ReportKeySetup
        account={user.email || ""}
        activeKey={active ? toData(active) : null}
        retiredKeys={retired.map(toData)}
        activeRuns={activeRuns}
        after={
          verified > 0
            ? { href: "/assessments/new", label: tAll("portal.dashboard.startAssessment") }
            : { href: "/domains", label: tAll("portal.newTest.reqDomain.action") }
        }
        info={info}
        kitInfo={
          <MoreInfo className="mt-4" label={tAll("portal.explainer.more")}>
            {t("setup.kitText")}
          </MoreInfo>
        }
      />
    </ClientMessages>
  );
}
