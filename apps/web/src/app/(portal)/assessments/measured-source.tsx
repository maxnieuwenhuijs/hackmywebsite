import { IconLines, type IconLine } from "@/components/portal/more-info";
import { getT } from "@/i18n/server";

/**
 * Whether the traffic of this run really came from the address assigned to it, as the portal measured it
 * (scenario S2 of docs/SIMULATION-OPEN-DECISIONS.md, D2). Right above it stands that address, so a match
 * needs no number; any other measurement names the address. A run without a measurement, also one from
 * before the portal measured, says "not measured".
 */
export async function MeasuredSource({ measured, assigned }: { measured: string | null; assigned: string | null }) {
  const t = await getT("portal.run.measured");
  let state = "none";
  let line: IconLine = ["schedule", t("none")];
  if (measured && measured === assigned) {
    state = "match";
    line = ["check_circle", t("confirmed")];
  } else if (measured) {
    state = "mismatch";
    line = [
      "warning",
      <>
        {t("label")} <span className="font-mono text-slate-900">{measured}</span> {assigned ? t("mismatch") : t("unassigned")}
      </>,
    ];
  }
  return (
    <div className="mt-1.5" data-measured-source={state}>
      <IconLines lines={[line]} />
    </div>
  );
}
