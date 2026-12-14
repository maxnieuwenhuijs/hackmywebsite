import { Icon } from "@/components/icon";
import type { Translate } from "@/i18n/translator";

// The rest of the agent team on the homepage, below the four roles of swarm-roles.tsx: the other
// specialists and the Overseer that leads them all. Server components; `t` is the translator of
// swarmRoles. The names are the agents' names and stay in English.
//
// Every line must be true of what swarm.mjs does. The specialists are the frontend, api, cloud,
// session and logic lanes of ROLES. Which test each one works in follows selectRoster for the run's
// mode (worker/engine-start.mjs): a Quick scan runs the recon roster, with frontend, api and cloud
// but without session and logic; a Pentest and a Deep test run them all. The Overseer is the leader and the final gate of every swarm: it has a reserved
// share of the budget (OVERSEER_SLICE), reproduces every high and critical claim with read-only
// probes, gives each finding a verdict (applyOverseerReport: a rejected one leaves the report) and
// takes an agent off the run for a claim it could not prove.

// `when` is the key under swarmRoles.more.when: "every" test, or only a Pentest and a Deep test.
export const SPECIALISTS = [
  { id: "frontend", name: "Frontend", icon: "code", when: "every" },
  { id: "api", name: "API", icon: "api", when: "every" },
  { id: "cloud", name: "Cloud", icon: "cloud", when: "every" },
  { id: "session", name: "Session", icon: "badge", when: "pentestDeep" },
  { id: "logic", name: "Logic", icon: "account_tree", when: "pentestDeep" },
] as const;

const OVERSEER_STEPS = [0, 1, 2, 3, 4];

export function MoreSpecialists({ t }: { t: Translate }) {
  return (
    <div className="mt-6 rounded-[2px] border border-slate-200 bg-white p-6 sm:p-8" data-more-specialists>
      <div className="lg:flex lg:items-baseline lg:gap-6">
        <h3 className="text-base font-semibold text-slate-900">{t("more.title")}</h3>
        <p className="mt-1 text-sm leading-6 text-slate-500 lg:mt-0">{t("more.text")}</p>
      </div>
      <ul className="mt-6 grid gap-x-6 gap-y-5 sm:grid-cols-2 lg:grid-cols-5">
        {SPECIALISTS.map((agent) => (
          <li key={agent.id} className="flex gap-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] border border-slate-200 text-slate-500">
              <Icon name={agent.icon} size={18} />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium text-slate-900">{agent.name}</span>
              <span className="mt-0.5 block text-sm leading-5 text-slate-500">{t(`more.agents.${agent.id}`)}</span>
              <span className="mt-2 flex items-center gap-1.5 text-xs font-medium text-blue-700">
                <Icon name="schedule" size={14} />
                {t(`more.when.${agent.when}`)}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Overseer({ t }: { t: Translate }) {
  return (
    <div
      className="mt-6 grid gap-6 rounded-[2px] border border-slate-800 bg-slate-900 p-6 text-white sm:p-9 lg:grid-cols-2 lg:items-center lg:gap-12"
      data-overseer
    >
      <div>
        <div className="flex items-center gap-4">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[2px] bg-linear-to-br from-blue-600 to-blue-500 text-white">
            <Icon name="policy" />
          </span>
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.06em] text-blue-300">{t("overseer.tag")}</p>
            <h3 className="mt-1 text-xl font-semibold">Overseer</h3>
          </div>
        </div>
        <p className="mt-5 max-w-md text-sm leading-6 text-slate-300">{t("overseer.text")}</p>
      </div>
      <ol className="space-y-2 lg:space-y-3">
        {OVERSEER_STEPS.map((i) => (
          <li
            key={i}
            className="flex items-center gap-3 rounded-[2px] border border-slate-700 bg-slate-800/60 px-3 py-2.5 text-sm text-slate-200 lg:px-4 lg:py-3"
          >
            <span className="font-mono text-[10px] text-slate-500">0{i + 1}</span>
            <span className="flex-1">{t(`overseer.steps.${i}`)}</span>
            <Icon name="check" size={16} className="text-blue-300" />
          </li>
        ))}
      </ol>
    </div>
  );
}
