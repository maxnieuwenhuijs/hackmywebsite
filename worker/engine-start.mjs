// The arguments the worker's swarm engine wrapper hands to startSwarm().
//
// Why this is its own module: the swarm chooses its roster from the run's mode
// (swarm.mjs selectRoster):
//   mode 'recon'   -> the six-lane read-only roster (GET, HEAD and OPTIONS only)
//   anything else  -> the standard eight-lane Pentest roster
// The worker used to pass `mode: "swarm"` here, so every Quick scan (tier RECON) ran the
// Pentest assignment: eight lanes and an ACTIVE PENTEST brief, while the package promises
// light read-only checks with GET, HEAD and OPTIONS. The portal sends the run's mode in the
// claim and the adapter normalises it to 'recon' | 'pentest'; this function keeps that value
// and never lets 'swarm' (or a missing mode) select the heavier roster: an unknown mode falls
// back to the read-only recon roster, the safe side.
export function swarmEngineArgs(args = {}) {
  return {
    id: args.id,
    url: args.url,
    budgetUsd: args.budgetUsd,
    aggressive: Boolean(args.aggressive),
    premium: Boolean(args.premium),
    // The context the customer took out of their previous report in their browser
    // (report_context.mjs); null: this run starts without context. The worker reads no previous
    // run by itself, so a claim without a context gives a run without one.
    reportContext: args.reportContext && typeof args.reportContext === "object" && !Array.isArray(args.reportContext) ? args.reportContext : null,
    mode: String(args.mode || "").toLowerCase() === "pentest" ? "pentest" : "recon",
  };
}
