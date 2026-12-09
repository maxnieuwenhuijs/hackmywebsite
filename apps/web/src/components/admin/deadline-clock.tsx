"use client";

import { useEffect, useState } from "react";
import { useT } from "@/i18n/client";
import { duration } from "./ui-format";

/**
 * "Answer due in 3 h 20 min" or "Overdue by 45 min", kept current while the page is open.
 * The server renders the first value from its own clock, so the page is right without JavaScript.
 */
export function DeadlineClock({ deadline, initialNow }: { deadline: string; initialNow: string }) {
  const t = useT("admin.deadline");
  const tc = useT("admin.common");
  const [now, setNow] = useState(() => new Date(initialNow).getTime());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const left = new Date(deadline).getTime() - now;
  const time = duration(left, tc);
  return (
    <span data-deadline-clock data-overdue={left < 0 ? "true" : "false"}>
      {left < 0 ? t("overdue", { time }) : t("due", { time })}
    </span>
  );
}
