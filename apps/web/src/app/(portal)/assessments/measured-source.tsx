/**
 * The address the portal measured for this run's traffic, against the one assigned to the run
 * (scenario S2 of docs/SIMULATION-OPEN-DECISIONS.md, D2). A run without a measurement, also one from
 * before the portal measured, says "not measured".
 */
export function MeasuredSource({ measured, assigned }: { measured: string | null; assigned: string | null }) {
  if (!measured) {
    return (
      <p className="mt-2 text-sm leading-6 text-slate-600" data-measured-source="none">
        Measured source: not measured.
      </p>
    );
  }
  const matches = Boolean(assigned) && measured === assigned;
  return (
    <p className="mt-2 text-sm leading-6 text-slate-600" data-measured-source={matches ? "match" : "mismatch"}>
      Measured source: <span className="font-mono text-slate-900">{measured}</span>{" "}
      {matches
        ? "(matches the address assigned to this run)."
        : assigned
          ? "(not the address assigned to this run, so a safety check stopped the run)."
          : "(no address was assigned to this run)."}
    </p>
  );
}
