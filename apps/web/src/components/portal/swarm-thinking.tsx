"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/icon";
import { isOpenStatus } from "@/lib/assessments";
import { getSwarmAgent, goalText, noteText, SWARM_AGENTS, type SwarmThought } from "@/lib/swarm-agents";
import { findingWord } from "@/app/(portal)/run-status";
import { useFormat, useT } from "@/i18n/client";

const POLL_MS = 3_500;
/** After a run ends the page keeps looking a little longer: the delivery code is made a moment later. */
const SETTLE_POLLS = 6;
/** Notes kept in the browser. Older ones stay on the server and in the sealed report. */
const KEEP = 400;

/** The colour of a finding's severity in the expanded note. */
function severityTone(severity: string): string {
  const value = (severity || "").toLowerCase();
  if (value === "critical" || value === "high") return "text-red-700";
  if (value === "medium") return "text-amber-700";
  if (value === "low") return "text-blue-700";
  return "text-slate-500";
}

type Feed = {
  status?: string;
  version?: string;
  total?: number;
  lastSeq?: number;
  events?: SwarmThought[];
};

/**
 * The live feed of a run and the heartbeat of its page. While the run is open it asks
 * /api/assessments/[id]/events every few seconds for the notes it does not have yet,
 * and it refreshes the server-rendered page whenever the run's state has changed
 * (status, queue position, briefings, spend, findings, the sealed report).
 */
export function SwarmThinking({
  runId,
  initialThoughts,
  initialStatus,
  initialTotal,
  initialVersion,
}: {
  runId: string;
  initialThoughts: SwarmThought[];
  initialStatus: string;
  initialTotal: number;
  initialVersion: string;
}) {
  const router = useRouter();
  const t = useT("portal.swarm");
  const root = useT();
  const f = useFormat();
  const [thoughts, setThoughts] = useState(initialThoughts);
  const [total, setTotal] = useState(initialTotal);
  const [status, setStatus] = useState(initialStatus);
  const [polling, setPolling] = useState(isOpenStatus(initialStatus));
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const known = useRef(new Set(initialThoughts.map((thought) => thought.id)));
  const lastSeq = useRef(initialThoughts.reduce((max, thought) => Math.max(max, thought.seq), 0));
  const version = useRef(initialVersion);
  const settleLeft = useRef(SETTLE_POLLS);
  const live = isOpenStatus(status);
  const latest = thoughts.at(-1);
  const latestAgent = latest ? getSwarmAgent(latest.agent) : null;

  useEffect(() => {
    if (!polling) return;
    let cancelled = false;
    let timer: number | undefined;
    const load = async () => {
      try {
        // The first request carries no cursor: there is nothing to continue from yet.
        const cursor = lastSeq.current > 0 ? `?after=${lastSeq.current}` : "";
        const response = await fetch(`/api/assessments/${runId}/events${cursor}`, {
          cache: "no-store",
          // A request that hangs must not hold up the next one for ever.
          signal: AbortSignal.timeout(15_000),
        });
        if (cancelled) return;
        if (!response.ok) {
          setError(true);
          return;
        }
        const data = (await response.json()) as Feed;
        if (cancelled) return;
        setError(false);
        if (Array.isArray(data.events) && data.events.length > 0) {
          const fresh = data.events.filter((thought) => !known.current.has(thought.id));
          fresh.forEach((thought) => known.current.add(thought.id));
          if (fresh.length > 0) setThoughts((current) => [...current, ...fresh].slice(-KEEP));
        }
        if (typeof data.lastSeq === "number" && data.lastSeq > lastSeq.current) lastSeq.current = data.lastSeq;
        if (typeof data.total === "number") setTotal(data.total);
        if (typeof data.status === "string") setStatus(data.status);
        if (typeof data.version === "string" && data.version !== version.current) {
          version.current = data.version;
          router.refresh();
        }
        if (typeof data.status === "string" && !isOpenStatus(data.status)) {
          settleLeft.current -= 1;
          if (settleLeft.current <= 0) setPolling(false);
        }
      } catch {
        if (!cancelled) setError(true);
      }
    };
    // One request at a time: the next one is planned when the last one has answered.
    const loop = async () => {
      await load();
      if (!cancelled) timer = window.setTimeout(loop, POLL_MS);
    };
    void loop();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [polling, runId, router]);

  // The red warning treatment in this panel is intentional and stays as it is: the owner
  // asked to leave these colours alone when the rest of the portal was calmed down.
  const warningChip = (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-[2px] border border-red-300 bg-red-50 px-1.5 py-0.5 text-xs font-semibold uppercase tracking-[0.06em] text-red-700">
      <Icon name="warning" size={12} />
      {t("warning")}
    </span>
  );

  return (
    <section className="overflow-hidden rounded-[2px] border border-slate-200 bg-white text-slate-900" aria-label={t("title")}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3.5 sm:px-5">
        <div className="flex items-center gap-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-[2px] border border-slate-200 bg-white text-blue-700">
            <Icon name="psychology" size={18} />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-slate-900">{t("title")}</h2>
            <p className="mt-0.5 text-[11px] text-slate-500">{t("subtitle")}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
            {t("notes", { count: total })}
          </span>
          {live ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.06em] text-slate-600">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
              {t("live")}
            </span>
          ) : (
            <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">{t("archive")}</span>
          )}
          {latest?.important ? warningChip : null}
          <button
            type="button"
            className="inline-flex h-8 items-center rounded-[2px] border border-slate-200 bg-white px-2.5 text-[11px] text-slate-600 transition hover:border-slate-400 hover:text-slate-900"
            onClick={() => setOpen((current) => !current)}
            aria-expanded={open}
          >
            {open ? t("collapse") : t("expand")}
          </button>
        </div>
      </div>

      {open ? (
        <div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-slate-100 px-4 py-2.5 text-[10px] sm:px-5">
            {SWARM_AGENTS.map((agent) => (
              <span key={agent.id} className="inline-flex items-center gap-1.5 text-slate-500">
                <span className={`h-1.5 w-1.5 rounded-full ${agent.dot}`} />
                <span className={agent.lightText}>{agent.name}</span>
              </span>
            ))}
            <span className="ml-auto inline-flex items-center gap-1.5 text-red-700">
              <Icon name="warning" size={12} />
              {t("warningLabel")}
            </span>
          </div>

          {thoughts.length === 0 ? (
            <div className="px-4 py-10 text-center text-slate-500 sm:px-5">
              <p className="text-sm">{live ? t("waiting") : t("empty")}</p>
            </div>
          ) : (
            <div className="max-h-[420px] divide-y divide-slate-100 overflow-y-auto">
              {total > thoughts.length ? (
                <p className="px-4 py-2 text-[11px] text-slate-400 sm:px-5">
                  {t("showing", { shown: thoughts.length, total })}
                </p>
              ) : null}
              {thoughts.map((thought) => {
                const agent = getSwarmAgent(thought.agent);
                return (
                  <article
                    key={thought.id}
                    className={`flex gap-3 border-l-2 px-4 py-3.5 sm:px-5 ${
                      thought.important ? "border-red-500 bg-red-50/70" : `${agent.lightBorder} bg-white`
                    }`}
                  >
                    <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${thought.important ? "bg-red-500" : agent.dot}`} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`text-xs font-semibold uppercase tracking-[0.06em] ${agent.lightText}`}>{agent.name}</span>
                        <span className="font-mono text-[10px] text-slate-500">{t(`roles.${agent.id}`)}</span>
                        {thought.important ? warningChip : null}
                        <time className="ml-auto font-mono text-[9px] text-slate-400" dateTime={thought.createdAt}>
                          {f.time(thought.createdAt, { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                        </time>
                      </div>
                      <p
                        className={`mt-1.5 break-words text-sm leading-6 ${
                          thought.important ? "font-medium text-red-800 underline decoration-red-400 underline-offset-4" : "text-slate-700"
                        }`}
                      >
                        {noteText(thought, t)}
                      </p>
                      {thought.detail ? (
                        <details className="mt-2">
                          <summary className="cursor-pointer list-none text-[11px] font-medium text-blue-700 hover:underline">
                            {t("detailOpen")}
                          </summary>
                          <div className="mt-2 space-y-1.5 rounded-[2px] border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600">
                            {thought.detail.objective ? (
                              <p>
                                <span className="font-semibold text-slate-700">{t("goal")}: </span>
                                {goalText(thought.agent, thought.detail.objective, t)}
                              </p>
                            ) : null}
                            {thought.detail.angle ? (
                              <p>
                                <span className="font-semibold text-slate-700">{t("angle")}: </span>
                                {t("newAngle")}
                              </p>
                            ) : null}
                            {thought.detail.tested !== undefined ? (
                              <p>
                                <span className="font-semibold text-slate-700">{t("tested")}: </span>
                                {String(thought.detail.tested)}
                              </p>
                            ) : null}
                            {thought.detail.findings && thought.detail.findings.length > 0 ? (
                              <ul className="space-y-1 pt-0.5">
                                {thought.detail.findings.map((finding) => (
                                  <li key={`${thought.id}-${finding.title}`} className="flex gap-2">
                                    <span className={`shrink-0 font-semibold uppercase tracking-[0.04em] ${severityTone(finding.severity)}`}>
                                      {findingWord(root, "severity", finding.severity || "info")}
                                    </span>
                                    <span className="break-words">{finding.title}</span>
                                  </li>
                                ))}
                              </ul>
                            ) : thought.detail.tested !== undefined ? (
                              <p className="text-slate-500">{t("noFindings")}</p>
                            ) : null}
                          </div>
                        </details>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {live ? <p className="border-t border-slate-100 px-4 py-2 text-[10px] text-slate-400 sm:px-5">{t("updates")}</p> : null}
        </div>
      ) : (
        <button
          type="button"
          className="flex w-full items-center gap-3 border-t border-slate-100 px-4 py-3 text-left transition hover:bg-slate-50 sm:px-5"
          onClick={() => setOpen(true)}
          aria-expanded={false}
        >
          {latest && latestAgent ? (
            <>
              <span className={`h-2 w-2 shrink-0 rounded-full ${latest.important ? "bg-red-500" : latestAgent.dot}`} />
              <span className={`shrink-0 text-xs font-semibold uppercase tracking-[0.06em] ${latestAgent.lightText}`}>{latestAgent.name}</span>
              {latest.important ? warningChip : null}
              <span
                className={`min-w-0 flex-1 truncate text-xs ${
                  latest.important ? "text-red-800 underline decoration-red-400 underline-offset-2" : "text-slate-600"
                }`}
              >
                {noteText(latest, t)}
              </span>
            </>
          ) : (
            <span className="flex-1 text-xs text-slate-500">{live ? t("waiting") : t("empty")}</span>
          )}
          <span className="ml-auto shrink-0 text-[11px] text-slate-500">{t("read")}</span>
        </button>
      )}

      {error ? <p className="border-t border-slate-100 px-4 py-2 text-[11px] text-slate-500 sm:px-5">{t("error")}</p> : null}
    </section>
  );
}
