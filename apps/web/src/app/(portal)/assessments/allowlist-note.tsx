import Link from "next/link";
import { IconLines, type IconLine } from "@/components/portal/more-info";
import { getT } from "@/i18n/server";
import { addressCount, rangeText, type ScanSource } from "@/lib/scan-source";
import { publishedScanSources, scanSourceOf } from "@/lib/scanner-address";

/** The scanner ranges a customer may be told about: active pools, never a documentation range. */
export async function publishedScannerRanges(): Promise<string[]> {
  return (await publishedScanSources()).map((source) => source.range);
}

/** The name first, the number under it. A range without a name shows its number alone. */
function Source({ source }: { source: ScanSource }) {
  const number = rangeText(source.range);
  return (
    <span className="font-mono" data-scan-source={source.range}>
      {source.name ? <span className="block break-all text-slate-900">{source.name}</span> : null}
      <span className={source.name ? "block text-slate-500" : "text-slate-900"}>{number}</span>
    </span>
  );
}

/**
 * Where the scan traffic comes from, so the customer can allowlist it
 * (docs/EGRESS-PLAN.md section 5). A run that has an address assigned names its own
 * source. Without a published range the note says so and invents nothing.
 */
export async function AllowlistNote({
  assignedIp = null,
  assignedRange = null,
}: {
  assignedIp?: string | null;
  assignedRange?: string | null;
}) {
  const t = await getT("portal.run.allowlist");
  const own = assignedRange ? await scanSourceOf(assignedRange) : null;
  const sources = own ? [own] : await publishedScanSources();
  if (sources.length === 0) {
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
  const lines: IconLine[] = sources.map((source) => ["dns", <Source key={source.range} source={source} />]);
  // Out of a range of several addresses, the run leaves from one.
  if (own && assignedIp && addressCount(own.range) > 1) {
    lines.push(["lan", <span key="uses">{t("usesBefore")}<span className="font-mono text-slate-900">{assignedIp}</span>{t("usesAfter")}</span>]);
  }
  lines.push(["shield", t("allow", { count: sources.reduce((sum, source) => sum + addressCount(source.range), 0) })]);
  return <IconLines lines={lines} />;
}
