import Link from "next/link";
import { isPublishableRange } from "@/lib/abuse-contact";
import { prisma } from "@/lib/db";
import { getT } from "@/i18n/server";
import type { Translate } from "@/i18n/translator";

/** The scanner ranges a customer may be told about: active pools, never a documentation range. */
export async function publishedScannerRanges(): Promise<string[]> {
  const pools = await prisma.egressPool.findMany({ where: { status: "ACTIVE" }, orderBy: { cidr: "asc" }, select: { cidr: true } });
  return pools.map((pool) => pool.cidr).filter((cidr) => isPublishableRange(cidr));
}

function list(ranges: string[], t: Translate) {
  return ranges.map((range, index) => (
    <span key={range}>
      {index > 0 ? (index === ranges.length - 1 ? t("and") : t("comma")) : ""}
      <span className="font-mono text-slate-900">{range}</span>
    </span>
  ));
}

/**
 * Where the scan traffic comes from, so the customer can allowlist it
 * (docs/EGRESS-PLAN.md section 5). A run that has an address assigned names its own
 * range. Without a published range the note says so and invents nothing.
 */
export async function AllowlistNote({
  forRun = false,
  assignedIp = null,
  assignedRange = null,
}: {
  forRun?: boolean;
  assignedIp?: string | null;
  assignedRange?: string | null;
}) {
  const t = await getT("portal.run.allowlist");
  const ownRange = assignedRange && isPublishableRange(assignedRange) ? [assignedRange] : [];
  const ranges = ownRange.length > 0 ? ownRange : await publishedScannerRanges();
  if (ranges.length === 0) {
    return (
      <p className="text-sm leading-6 text-slate-500">
        {t("noneBefore")}{" "}
        <Link className="text-blue-700 hover:underline" href="/abuse">
          {t("noneLink")}
        </Link>{" "}
        {t("noneAfter")}
      </p>
    );
  }
  return (
    <p className="text-sm leading-6 text-slate-600">
      {forRun ? t("originRun") : t("origin")}
      {list(ranges, t)}
      {t(forRun ? "allowlistRun" : "allowlist", { count: ranges.length })}
      {assignedIp && ownRange.length > 0 ? (
        <>
          {" "}
          {t("usesBefore")}<span className="font-mono text-slate-900">{assignedIp}</span>{t("usesAfter")}
        </>
      ) : null}
    </p>
  );
}
