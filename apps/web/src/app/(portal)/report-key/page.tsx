import Link from "next/link";
import { requireUser } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { Icon } from "@/components/icon";
import { ReportKeySetup, type ReportKeyData } from "@/components/portal/report-key-setup";
import { Explainer } from "@/components/portal/explainer";

export const dynamic = "force-dynamic";

export default async function ReportKeyPage() {
  const user = await requireUser();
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
      <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-700">Report access</p>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">Your report key.</h1>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
        Every final report is encrypted to this key before the portal stores it, and decrypted only in your browser. The
        portal keeps the sealed report and your key in locked form. It does not keep your passphrase.
      </p>
      <div className="max-w-3xl">
        <Explainer
          title="Why a passphrase, and what it protects"
          open={!active}
          items={[
            { icon: "key", title: "Your browser makes the key", text: "A key pair is created on this device. The private half never leaves it unencrypted." },
            { icon: "lock", title: "Locked with your passphrase", text: "Before it is stored, the private key is encrypted with a passphrase only you know." },
            { icon: "visibility_off", title: "Staff cannot open the report", text: "The final report is sealed to your key. Staff and support can handle the sealed file, not read it." },
          ]}
          note="The sealed report is the full report with its evidence. The short live findings and briefings you see on a run page are not sealed: the portal stores those to show them to you. There is no passphrase reset. If you lose it, reports sealed to this key stay closed, and you can replace the key for future reports."
        />
      </div>
      <div className="mt-6 max-w-3xl">
        <ReportKeySetup
          activeKey={active ? toData(active) : null}
          retiredKeys={retired.map(toData)}
          activeRuns={activeRuns}
        />
      </div>
      <div className="mt-6 flex flex-wrap gap-4 text-sm">
        <Link className="inline-flex items-center gap-2 text-blue-700 hover:underline" href="/dashboard">
          <Icon name="arrow_back" size={16} /> Dashboard
        </Link>
        <Link className="inline-flex items-center gap-2 text-slate-500 hover:underline" href="/assessments">
          Assessments <Icon name="arrow_forward" size={15} />
        </Link>
      </div>
    </div>
  );
}
