import { getT } from "@/i18n/server";

/**
 * The address the portal measured for this run's traffic, against the one assigned to the run
 * (scenario S2 of docs/SIMULATION-OPEN-DECISIONS.md, D2). A run without a measurement, also one from
 * before the portal measured, says "not measured".
 */
export async function MeasuredSource({ measured, assigned }: { measured: string | null; assigned: string | null }) {
  const t = await getT("portal.run.measured");
  if (!measured) {
    return (
      <p className="mt-2 text-sm leading-6 text-slate-600" data-measured-source="none">
        {t("none")}
      </p>
    );
  }
  const matches = Boolean(assigned) && measured === assigned;
  return (
    <p className="mt-2 text-sm leading-6 text-slate-600" data-measured-source={matches ? "match" : "mismatch"}>
      {t("label")} <span className="font-mono text-slate-900">{measured}</span>{" "}
      {matches ? t("matches") : assigned ? t("mismatch") : t("unassigned")}
    </p>
  );
}
