import Link from "next/link";
import { isPublishableRange } from "@/lib/abuse-contact";
import { prisma } from "@/lib/db";

/** The scanner ranges a customer may be told about: active pools, never a documentation range. */
export async function publishedScannerRanges(): Promise<string[]> {
  const pools = await prisma.egressPool.findMany({ where: { status: "ACTIVE" }, orderBy: { cidr: "asc" }, select: { cidr: true } });
  return pools.map((pool) => pool.cidr).filter((cidr) => isPublishableRange(cidr));
}

function list(ranges: string[]) {
  return ranges.map((range, index) => (
    <span key={range}>
      {index > 0 ? (index === ranges.length - 1 ? " and " : ", ") : ""}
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
  const ownRange = assignedRange && isPublishableRange(assignedRange) ? [assignedRange] : [];
  const ranges = ownRange.length > 0 ? ownRange : await publishedScannerRanges();
  if (ranges.length === 0) {
    return (
      <p className="text-sm leading-6 text-slate-500">
        The address range our scans come from is published on the{" "}
        <Link className="text-blue-700 hover:underline" href="/abuse">
          abuse page
        </Link>{" "}
        before the first production assessment starts. Until then there is nothing to allowlist.
      </p>
    );
  }
  return (
    <p className="text-sm leading-6 text-slate-600">
      {forRun ? "Our scans for this run originate from " : "Our scans originate from "}
      {list(ranges)}. Allowlist {ranges.length === 1 ? "this range" : "these ranges"} at your firewall or WAF
      {forRun ? "." : " before you queue, so the assessment is not cut short."}
      {assignedIp && ownRange.length > 0 ? (
        <>
          {" "}
          This run uses <span className="font-mono text-slate-900">{assignedIp}</span>.
        </>
      ) : null}
    </p>
  );
}
