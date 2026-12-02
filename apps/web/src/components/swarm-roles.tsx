"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "@/components/icon";

const AGENTS = [
  {
    id: "mapper",
    icon: "travel_explore",
    name: "Mapper",
    tag: "Surface mapping",
    text: "Charts every page, form, script and API the site exposes, so the rest of the swarm knows where to look.",
    steps: [
      "Crawls pages, scripts and sitemaps",
      "Lists forms, parameters and API routes",
      "Posts the map to the shared board",
    ],
  },
  {
    id: "access",
    icon: "key",
    name: "Access",
    tag: "Access control",
    text: "Tries every door with the wrong key: other users' records, admin routes and sessions that should have expired.",
    steps: [
      "Swaps account and record IDs",
      "Calls protected routes without a session",
      "Replays old and expired tokens",
    ],
  },
  {
    id: "injector",
    icon: "bug_report",
    name: "Injector",
    tag: "Input and injection",
    text: "Feeds unexpected input into every field and parameter and watches how the application reacts.",
    steps: [
      "Tests forms, headers and query parameters",
      "Checks for SQL, script and template injection",
      "Stays within the consent you gave",
    ],
  },
  {
    id: "impact",
    icon: "bolt",
    name: "Impact",
    tag: "Impact proof",
    text: "Turns a weakness into proof of what an attacker could actually reach, so you can judge the real risk.",
    steps: [
      "Chains findings into an attack path",
      "Measures what is exposed",
      "Attaches the request, the response and the fix",
    ],
  },
];

const STEP_KEYS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export function SwarmRoles() {
  const [active, setActive] = useState(0);
  const baseId = useId();
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const panel = useRef<HTMLDivElement | null>(null);
  const agent = AGENTS[active];

  function select(index: number) {
    setActive(index);
    // On a single-column layout the panel can sit below the fold: bring it into view.
    requestAnimationFrame(() => {
      const box = panel.current?.getBoundingClientRect();
      if (box && box.bottom > window.innerHeight) {
        const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        panel.current?.scrollIntoView({ block: "nearest", behavior: smooth ? "smooth" : "auto" });
      }
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    let next: number | null = null;
    if (event.key in STEP_KEYS) next = (active + STEP_KEYS[event.key] + AGENTS.length) % AGENTS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = AGENTS.length - 1;
    if (next === null) return;
    event.preventDefault();
    setActive(next);
    tabs.current[next]?.focus();
  }

  return (
    <div className="mt-16">
      <div
        role="tablist"
        aria-label="Swarm agents"
        onKeyDown={onKeyDown}
        className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4"
      >
        {AGENTS.map((item, index) => {
          const selected = index === active;
          return (
            <button
              key={item.id}
              ref={(element) => {
                tabs.current[index] = element;
              }}
              type="button"
              role="tab"
              id={`${baseId}-tab-${item.id}`}
              aria-selected={selected}
              aria-controls={`${baseId}-panel`}
              tabIndex={selected ? 0 : -1}
              onClick={() => select(index)}
              className={`group flex cursor-pointer items-center gap-4 rounded-[2px] border bg-white p-6 text-left transition-all duration-300 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 motion-reduce:transition-none ${
                selected
                  ? "-translate-y-0.5 border-slate-400 shadow-[0_18px_40px_-30px_rgba(15,23,42,0.5)]"
                  : "border-slate-200 hover:-translate-y-0.5 hover:border-slate-400"
              }`}
            >
              <span
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[2px] border transition-colors duration-300 ${
                  selected
                    ? "border-transparent bg-linear-to-br from-blue-600 to-blue-500 text-white"
                    : "border-slate-200 text-slate-500 group-hover:text-slate-900"
                }`}
              >
                <Icon name={item.icon} />
              </span>
              <span className="flex-1 text-base font-medium text-slate-900">{item.name}</span>
            </button>
          );
        })}
      </div>

      <div
        ref={panel}
        id={`${baseId}-panel`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-${agent.id}`}
        className="relative mt-6 scroll-mb-6 overflow-hidden rounded-[2px] border border-slate-200 bg-slate-50"
      >
        <span
          key={`scan-${agent.id}`}
          aria-hidden="true"
          className="absolute inset-x-0 top-0 h-px origin-left animate-swarm-scan bg-blue-500/70 motion-reduce:hidden"
        />
        <div key={agent.id} className="grid gap-8 p-7 sm:p-9 lg:grid-cols-2 lg:items-center lg:gap-12">
          <div className="animate-swarm-in motion-reduce:animate-none">
            <p className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">{agent.tag}</p>
            <h3 className="mt-3 text-xl font-semibold text-slate-900">{agent.name}</h3>
            <p className="mt-3 max-w-md text-sm leading-6 text-slate-600">{agent.text}</p>
          </div>
          <ol className="space-y-3">
            {agent.steps.map((step, index) => (
              <li
                key={step}
                style={{ animationDelay: `${140 + index * 120}ms` }}
                className="flex animate-swarm-in items-center gap-3 rounded-[2px] border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700 motion-reduce:animate-none"
              >
                <span className="font-mono text-[10px] text-slate-400">0{index + 1}</span>
                <span className="flex-1">{step}</span>
                <Icon name="check" size={16} className="text-blue-700" />
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}
