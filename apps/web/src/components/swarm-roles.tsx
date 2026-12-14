"use client";

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "@/components/icon";
import { useT } from "@/i18n/client";

// Names stay in English (they are the agents' names); the rest comes from messages (swarmRoles).
// What each one does is in swarm.mjs (ROLES): Access is the authz lane, Impact the exploiter and chain
// lanes, which only run in a Deep test. The Overseer and the other specialists are in swarm-team.tsx.
const AGENTS = [
  { id: "mapper", icon: "travel_explore", name: "Mapper" },
  { id: "access", icon: "key", name: "Access" },
  { id: "injector", icon: "bug_report", name: "Injector" },
  { id: "impact", icon: "bolt", name: "Impact" },
];

// Tailwind's lg breakpoint: from here the roles stand in one row, with the open role's details below the row.
const WIDE = "(min-width: 64rem)";
// The fixed site header is 64px tall: a role that is scrolled stays below it, with some room.
const HEADER_SPACE = 80;
// The arrow keys, Home and End move the focus between the roles; Enter or Space opens one.
// Each role has four steps in the messages (swarmRoles.agents.<id>.steps).
const STEPS = [0, 1, 2, 3];
const STEP_KEYS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * The four roles as an accordion, one open at a time. On a phone it is a short list and the open
 * role's details sit right under it. On a wide screen the same roles are a row of cards with the
 * details below the row, and one role always stays open.
 */
export function SwarmRoles() {
  const t = useT("swarmRoles");
  const [open, setOpen] = useState<number | null>(0);
  const baseId = useId();
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const panels = useRef<Array<HTMLDivElement | null>>([]);
  // The role just pressed and where it stood on screen, so it can stay there when the list changes.
  const pressed = useRef<{ index: number; top: number } | null>(null);

  function toggle(index: number) {
    // A second tap closes the role in the list; on a wide screen one role stays open, as with tabs.
    const next = index === open && !window.matchMedia(WIDE).matches ? null : index;
    if (next === open) return;
    const top = buttons.current[index]?.getBoundingClientRect().top;
    pressed.current = top === undefined ? null : { index, top };
    setOpen(next);
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    // Alt+Left and the like stay the browser's (back, forward).
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    let next: number | null = null;
    if (event.key in STEP_KEYS) next = (index + STEP_KEYS[event.key] + AGENTS.length) % AGENTS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = AGENTS.length - 1;
    if (next === null) return;
    event.preventDefault();
    buttons.current[next]?.focus();
  }

  // Runs before the screen is painted, so the list never visibly jumps.
  useLayoutEffect(() => {
    const anchor = pressed.current;
    pressed.current = null;
    const button = anchor ? buttons.current[anchor.index] : null;
    if (!anchor || !button) return;
    // Closing a role above the pressed one moves it up: scroll back, so it stays under the finger.
    const moved = button.getBoundingClientRect().top - anchor.top;
    if (moved) window.scrollBy({ top: moved, behavior: "auto" });
    // Its details may open below the screen: bring them up, without pushing the role itself out of view.
    const panel = open === anchor.index ? panels.current[anchor.index] : null;
    if (!panel) return;
    const below = panel.getBoundingClientRect().bottom + 16 - window.innerHeight;
    const by = Math.min(below, button.getBoundingClientRect().top - HEADER_SPACE);
    if (by > 0) {
      const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.scrollBy({ top: by, behavior: smooth ? "smooth" : "auto" });
    }
  }, [open]);

  return (
    // The label's key is still called "tablist": the roles were tabs before they became this accordion.
    <div
      role="group"
      aria-label={t("tablist")}
      className="mt-10 divide-y divide-slate-200 rounded-[2px] border border-slate-200 lg:mt-16 lg:grid lg:grid-cols-4 lg:gap-6 lg:border-0"
    >
      {AGENTS.map((item, index) => {
        const expanded = index === open;
        const buttonId = `${baseId}-${item.id}`;
        const panelId = `${buttonId}-details`;
        const tag = t(`agents.${item.id}.tag`);
        return (
          // On a wide screen this wrapper steps aside (display: contents): the cards fill the first row
          // of the grid and the open role's details span the second.
          <div key={item.id} className="lg:contents">
            <h3>
              <button
                ref={(element) => {
                  buttons.current[index] = element;
                }}
                type="button"
                id={buttonId}
                aria-expanded={expanded}
                aria-controls={panelId}
                onClick={() => toggle(index)}
                onKeyDown={(event) => onKeyDown(event, index)}
                className={`group flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left transition-all duration-300 ease-out focus-visible:outline-2 focus-visible:outline-blue-700 motion-reduce:transition-none max-lg:hover:bg-slate-50 max-lg:focus-visible:-outline-offset-2 lg:h-full lg:gap-4 lg:rounded-[2px] lg:border lg:bg-white lg:p-6 lg:focus-visible:outline-offset-2 ${
                  expanded
                    ? "lg:-translate-y-0.5 lg:border-slate-400 lg:shadow-[0_18px_40px_-30px_rgba(15,23,42,0.5)]"
                    : "lg:border-slate-200 lg:hover:-translate-y-0.5 lg:hover:border-slate-400"
                }`}
              >
                <span
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-[2px] border transition-colors duration-300 lg:h-10 lg:w-10 ${
                    expanded
                      ? "border-transparent bg-linear-to-br from-blue-600 to-blue-500 text-white"
                      : "border-slate-200 text-slate-500 group-hover:text-slate-900"
                  }`}
                >
                  <Icon name={item.icon} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-medium text-slate-900">{item.name}</span>
                  <span className="block text-sm text-slate-500 lg:hidden">{tag}</span>
                </span>
                {/* The wrapper hides the chevron: the icon font's own stylesheet sets display on the icon. */}
                <span
                  className={`flex shrink-0 text-slate-400 transition-transform duration-300 motion-reduce:transition-none lg:hidden ${
                    expanded ? "rotate-180" : ""
                  }`}
                >
                  <Icon name="expand_more" />
                </span>
              </button>
            </h3>
            <div
              ref={(element) => {
                panels.current[index] = element;
              }}
              id={panelId}
              role="region"
              aria-labelledby={buttonId}
              hidden={!expanded}
              className="relative overflow-hidden bg-slate-50 lg:col-span-4 lg:row-start-2 lg:rounded-[2px] lg:border lg:border-slate-200"
            >
              <span
                aria-hidden="true"
                className="absolute inset-x-0 top-0 h-px origin-left animate-swarm-scan bg-blue-500/70 motion-reduce:hidden"
              />
              <div className="grid gap-4 p-4 sm:p-6 lg:grid-cols-2 lg:items-center lg:gap-12 lg:p-9">
                <div className="animate-swarm-in motion-reduce:animate-none">
                  {/* In the list the role's name and tag are already in its row, so only a wide screen repeats them here. */}
                  <p className="hidden text-xs font-semibold uppercase tracking-[0.06em] text-slate-400 lg:block">{tag}</p>
                  <p aria-hidden="true" className="mt-3 hidden text-xl font-semibold text-slate-900 lg:block">
                    {item.name}
                  </p>
                  <p className="max-w-md text-sm leading-6 text-slate-600 lg:mt-3">{t(`agents.${item.id}.text`)}</p>
                  {/* In which tests this agent works. */}
                  <p className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-blue-700">
                    <Icon name="schedule" size={14} />
                    {t(`agents.${item.id}.when`)}
                  </p>
                </div>
                <ol className="space-y-2 lg:space-y-3">
                  {STEPS.map((i) => (
                    <li
                      key={i}
                      style={{ animationDelay: `${140 + i * 120}ms` }}
                      className="flex animate-swarm-in items-center gap-3 rounded-[2px] border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 motion-reduce:animate-none lg:px-4 lg:py-3"
                    >
                      <span className="font-mono text-[10px] text-slate-400">0{i + 1}</span>
                      <span className="flex-1">{t(`agents.${item.id}.steps.${i}`)}</span>
                      <Icon name="check" size={16} className="text-blue-700" />
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
