"use client";

import { useEffect, useState } from "react";

function span(ms: number): string {
  const minutes = Math.max(0, Math.round(Math.abs(ms) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

/**
 * "Answer due in 3 h 20 min" or "Overdue by 45 min", kept current while the page is open.
 * The server renders the first value from its own clock, so the page is right without JavaScript.
 */
export function DeadlineClock({ deadline, initialNow }: { deadline: string; initialNow: string }) {
  const [now, setNow] = useState(() => new Date(initialNow).getTime());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const left = new Date(deadline).getTime() - now;
  return (
    <span data-deadline-clock data-overdue={left < 0 ? "true" : "false"}>
      {left < 0 ? `Overdue by ${span(left)}` : `Answer due in ${span(left)}`}
    </span>
  );
}
