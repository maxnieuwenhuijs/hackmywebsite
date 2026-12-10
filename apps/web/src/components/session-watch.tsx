"use client";

import { useEffect } from "react";
import { loginPathFor } from "@/app/login/return-path";

// Keeps the sign-in of an open page in step with the person in front of it (src/lib/session-core.ts).
//
// Somebody who reads, scrolls or types asks the server for nothing, so the page tells it that they are
// there, at most once a minute. And a page that is left open does not stay on screen after its sign-in
// ended: it goes to the login page, which says why, and the visitor comes back to it after signing in.

const ONE_MINUTE = 60_000;
const SIGNS_OF_LIFE = ["pointerdown", "keydown", "wheel", "touchmove"] as const;

type Answer = { active: true; endsInMs: number } | { active: false };

export function SessionWatch() {
  useEffect(() => {
    let timer: number | undefined;
    let reportedAt = Date.now(); // Opening the page was a sign of life by itself.
    let asking = false;
    let leaving = false; // On its way to the login page.
    let stopped = false; // No longer on screen.

    async function ask(method: "GET" | "POST") {
      if (asking || leaving || stopped) return;
      asking = true;
      // Without an answer (no network, a restart of the server) nothing is known: ask again later.
      let wait = ONE_MINUTE;
      try {
        const response = await fetch("/api/session", { method, cache: "no-store" });
        const answer = response.ok ? ((await response.json()) as Answer) : null;
        if (stopped) return;
        if (answer && !answer.active) {
          leaving = true;
          window.location.assign(loginPathFor(`${window.location.pathname}${window.location.search}`));
          return;
        }
        if (answer) wait = answer.endsInMs + 1000;
      } catch {
        // See above.
      } finally {
        asking = false;
      }
      if (stopped) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void ask("GET"), wait);
    }

    function alive() {
      if (asking || Date.now() - reportedAt < ONE_MINUTE) return;
      reportedAt = Date.now();
      void ask("POST");
    }

    // A laptop that was asleep, a tab that was in the background, a page that came back with the back button.
    function back(event: Event) {
      if (event.type === "pageshow") leaving = false;
      if (document.visibilityState === "visible") void ask("GET");
    }

    for (const sign of SIGNS_OF_LIFE) window.addEventListener(sign, alive, { passive: true, capture: true });
    document.addEventListener("visibilitychange", back);
    window.addEventListener("pageshow", back);
    void ask("GET");

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      for (const sign of SIGNS_OF_LIFE) window.removeEventListener(sign, alive, { capture: true });
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("pageshow", back);
    };
  }, []);
  return null;
}
