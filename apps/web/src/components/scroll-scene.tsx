"use client";

// The scroll story as a live 3D scene: a sticky canvas whose camera and objects follow the
// scroll position. The drawing lives in scroll-scene-stage.ts and is loaded on demand, so
// three.js stays out of the first bundle. Without WebGL the page shows `fallback` instead.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "@/i18n/client";
import type { AnchorName, Stage } from "./scroll-scene-stage";

export type SceneCaptionItem = { label: string; detail?: string; dot?: string };
export type SceneCaption = {
  from: number;
  to: number;
  title: string;
  text: string;
  items?: SceneCaptionItem[];
  /** A small heading above the items, saying what they are. */
  itemsTitle?: string;
  /** The thing in the scene the dot is pinned to. */
  anchor: AnchorName;
  /** Which side of the dot the text goes. */
  side: "left" | "right";
  /** "light" text for the dark scenes. */
  ink?: "light" | "dark";
  /** Length of the line from the dot to the text, in vw. */
  line?: number;
  /** No dot of its own: the line runs straight into the thing it points at. For the cable,
   * whose own packets are the dots. */
  bare?: boolean;
  /** How strong the wash behind the text is, 0 to 1. Default 1; 0 where the scene is already calm. */
  wash?: number;
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
// How long the story takes to catch up with the scroll wheel, in seconds.
const GLIDE = 0.2;

export function ScrollScene({
  id,
  captions,
  heightVh = 1000,
  fallback,
  address = null,
}: {
  id?: string;
  captions: SceneCaption[];
  heightVh?: number;
  fallback?: ReactNode;
  /** Our published scanner address, shown on every agent's tag. Null while none is published. */
  address?: string | null;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const curtainRef = useRef<HTMLDivElement>(null);
  const washRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const captionRefs = useRef<(HTMLDivElement | null)[]>([]);
  const pinRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const captionsRef = useRef(captions);
  captionsRef.current = captions;
  const addressRef = useRef(address);
  addressRef.current = address;
  const t = useT("scrollFilm");
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    const curtain = curtainRef.current;
    if (!wrap || !canvas || !curtain) return;

    let stage: Stage | null = null;
    let gone = false;
    let raf = 0;
    let visible = false;
    let target = 0;
    let current = 0;
    const started = performance.now();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const mobile = window.matchMedia("(max-width: 820px)").matches;
    // Development only: `window.__sceneP = 0.62` in the console pins the story at one point.
    const dev = process.env.NODE_ENV !== "production";
    const pinned = () => (dev ? (window as unknown as { __sceneP?: number }).__sceneP : undefined);

    function measure() {
      const rect = wrap!.getBoundingClientRect();
      const total = wrap!.offsetHeight - window.innerHeight;
      const scrolled = clamp01(-rect.top / Math.max(1, total));
      target = reduced ? 1 : scrolled;
    }

    let washed = -1;
    let washedBackground = "";
    function place(p: number) {
      let strongest = -1;
      let strength = 0;
      captionsRef.current.forEach((c, index) => {
        const box = captionRefs.current[index];
        const pin = pinRefs.current[index];
        if (!box || !pin || !stage) return;
        const ramp = Math.min(0.025, (c.to - c.from) / 3);
        const linear = clamp01(Math.min((p - (c.from - ramp)) / ramp, (c.to + ramp - p) / ramp));
        const o = linear * linear * (3 - 2 * linear);
        box.style.opacity = String(o);
        box.style.visibility = o > 0 ? "visible" : "hidden";
        // The words come into focus as they rise. Only on wide screens: a blur costs a phone too much.
        box.style.filter = !mobile && o > 0 && o < 0.995 ? `blur(${((1 - o) * 5).toFixed(2)}px)` : "none";
        if (o > strength) {
          strength = o;
          strongest = index;
        }
        if (o <= 0) return;
        const at = stage.project(c.anchor);
        pin.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
        box.style.setProperty("--o", o.toFixed(3));
      });
      // The wash behind the text: a gradient from the side the text is on, so the words stay
      // readable over whatever the scene shows there. White on the light scenes, navy on the dark.
      const wash = washRef.current;
      if (wash) {
        wash.style.opacity = String(strongest >= 0 ? strength * (captionsRef.current[strongest].wash ?? 1) : 0);
        const active = strongest >= 0 ? captionsRef.current[strongest] : null;
        if (active?.bare && stage) {
          // A caption on the cable: the wash fades out across the words and the line and is gone just
          // before the cable, so the packets on it keep their full blue.
          const right = active.side === "right";
          const at = stage.project(active.anchor);
          const toCable = right ? wash.clientWidth - at.x : at.x;
          const words = Math.max(0, toCable - ((active.line ?? 7) * window.innerWidth) / 100 - 12);
          const end = Math.max(words + 1, toCable - 10);
          const rgb = active.ink === "light" ? "3,11,31" : "255,255,255";
          const background = `linear-gradient(${right ? "to left" : "to right"}, rgba(${rgb},0.9) 0px, rgba(${rgb},0.8) ${Math.round(words * 0.5)}px, rgba(${rgb},0.5) ${Math.round(words)}px, rgba(${rgb},0) ${Math.round(end)}px)`;
          if (background !== washedBackground) wash.style.background = washedBackground = background;
          washed = -1;
        } else if (strongest >= 0 && strongest !== washed) {
          washed = strongest;
          const c = captionsRef.current[strongest];
          const toward = c.side === "right" ? "to left" : "to right";
          const rgb = c.ink === "light" ? "3,11,31" : "255,255,255";
          wash.style.background = `linear-gradient(${toward}, rgba(${rgb},0.9) 0%, rgba(${rgb},0.82) 36%, rgba(${rgb},0.45) 47%, rgba(${rgb},0) 60%)`;
          washedBackground = "";
        }
      }
      if (hintRef.current) {
        const o = clamp01((p - 0.975) / 0.02);
        hintRef.current.style.opacity = String(o);
        hintRef.current.style.transform = `translateY(${(1 - o) * 10}px)`;
      }
      if (controlsRef.current) {
        const on = p > 0.002 && p < 0.97;
        controlsRef.current.style.opacity = on ? "1" : "0";
        controlsRef.current.style.pointerEvents = on ? "auto" : "none";
      }
    }

    let velocity = 0;
    let lastFrame = 0;
    function frame(now: number) {
      raf = 0;
      if (!stage || gone) return;
      const dt = lastFrame ? Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000)) : 1 / 60;
      lastFrame = now;
      const pin = pinned();
      if (typeof pin === "number") {
        current = target = clamp01(pin);
        velocity = 0;
      }
      // A critically damped spring toward the scroll position. Unlike a plain ease-out it also
      // starts gently, so the steps of a scroll wheel melt into one move, at any frame rate.
      const omega = 2 / GLIDE;
      const x = omega * dt;
      const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
      const gap = current - target;
      const push = (velocity + omega * gap) * dt;
      velocity = (velocity - omega * push) * decay;
      current = target + (gap + push) * decay;
      if (Math.abs(target - current) < 0.00005 && Math.abs(velocity) < 0.0005) {
        current = target;
        velocity = 0;
      }
      stage.render(current, reduced ? 0 : (performance.now() - started) / 1000);
      place(current);
      // The scene drifts a little on its own, so it keeps drawing while it is on screen.
      if (visible && (!reduced || current !== target)) raf = requestAnimationFrame(frame);
    }
    const wake = () => {
      if (!raf && stage && !gone) raf = requestAnimationFrame(frame);
    };

    function onScroll() {
      measure();
      wake();
    }
    function onResize() {
      stage?.resize();
      onScroll();
    }
    function onPointer(event: PointerEvent) {
      if (event.pointerType !== "mouse") return;
      stage?.pointer((event.clientX / window.innerWidth) * 2 - 1, (event.clientY / window.innerHeight) * 2 - 1);
    }

    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) wake();
    });
    observer.observe(wrap);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    window.addEventListener("pointermove", onPointer, { passive: true });

    import("./scroll-scene-stage")
      .then((module) => module.createStage(canvas, curtain, mobile, addressRef.current))
      .then((made) => {
        if (gone) {
          made.dispose();
          return;
        }
        stage = made;
        measure();
        current = target;
        setState("ready");
        wake();
      })
      .catch((error) => {
        console.warn("[scroll-scene] 3D is not available, showing the film instead.", error);
        if (!gone) setState("failed");
      });

    return () => {
      gone = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onPointer);
      stage?.dispose();
    };
  }, []);

  // Automatic run: the same glide as the film had. The user's own scrolling always wins.
  const [auto, setAuto] = useState(false);
  const autoRef = useRef(0);
  const restRef = useRef(0);
  const smooth = (v: number) => (v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2);

  function bounds() {
    const wrap = wrapRef.current;
    if (!wrap) return null;
    const top = wrap.getBoundingClientRect().top + window.scrollY;
    return { top, end: top + wrap.offsetHeight - window.innerHeight };
  }
  function glide(from: number, to: number, ms: number, curve: (v: number) => number, done?: () => void) {
    cancelAnimationFrame(autoRef.current);
    const start = performance.now();
    const step = (now: number) => {
      const v = Math.min(1, (now - start) / ms);
      window.scrollTo(0, from + (to - from) * curve(v));
      if (v < 1) autoRef.current = requestAnimationFrame(step);
      else done?.();
    };
    autoRef.current = requestAnimationFrame(step);
  }
  function stopAuto() {
    cancelAnimationFrame(autoRef.current);
    window.clearTimeout(restRef.current);
    setAuto(false);
  }
  // "Skip": straight to whatever follows the scene on the page. The story is long, and a visitor
  // who came for the prices or the explanation must not have to scroll through all of it.
  function skip() {
    stopAuto();
    const next = wrapRef.current?.nextElementSibling;
    if (!(next instanceof HTMLElement)) return;
    const to = window.scrollY + next.getBoundingClientRect().top;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) window.scrollTo(0, to);
    else glide(window.scrollY, to, 700, smooth);
  }
  // When the story has played out it rests on its last frame for a moment, then moves on to
  // whatever follows the scene on the page, so nobody is left on an end frame.
  function moveOn() {
    restRef.current = window.setTimeout(() => {
      const next = wrapRef.current?.nextElementSibling;
      if (!(next instanceof HTMLElement)) {
        setAuto(false);
        return;
      }
      const box = next.getBoundingClientRect();
      // in the middle of the screen when it is shorter than the screen, otherwise from its top
      const to = window.scrollY + box.top - Math.max(0, (window.innerHeight - box.height) / 2);
      glide(window.scrollY, to, 1400, smooth, () => setAuto(false));
    }, 2500);
  }
  function startAuto() {
    const b = bounds();
    if (!b) return;
    setAuto(true);
    const inside = window.scrollY >= b.top && window.scrollY < b.end;
    const from = inside ? window.scrollY : b.top + window.innerHeight * 0.05;
    const left = (b.end - from) / Math.max(1, b.end - b.top);
    const run = () => glide(from, b.end, Math.max(2000, 45000 * left), (v) => v, moveOn);
    if (Math.abs(window.scrollY - from) > 4) glide(window.scrollY, from, 900, smooth, run);
    else run();
  }

  useEffect(() => {
    if (!auto) return;
    const cancel = () => stopAuto();
    window.addEventListener("wheel", cancel, { passive: true });
    window.addEventListener("touchstart", cancel, { passive: true });
    window.addEventListener("keydown", cancel);
    return () => {
      window.removeEventListener("wheel", cancel);
      window.removeEventListener("touchstart", cancel);
      window.removeEventListener("keydown", cancel);
    };
  }, [auto]);

  useEffect(() => () => {
    cancelAnimationFrame(autoRef.current);
    window.clearTimeout(restRef.current);
  }, []);

  // "How it works" (href="#<id>") glides to the start of the story; scrolling is then yours.
  useEffect(() => {
    if (!id || state === "failed") return;
    function jump(event: MouseEvent) {
      const link = (event.target as HTMLElement)?.closest(`a[href="#${id}"]`);
      if (!link || !bounds()) return;
      event.preventDefault();
      startAuto();
    }
    document.addEventListener("click", jump);
    return () => document.removeEventListener("click", jump);
  }, [id, state]);

  if (state === "failed" && fallback) return <>{fallback}</>;

  return (
    <section id={id} ref={wrapRef} className="relative bg-[#f1f4f8]" style={{ height: `${heightVh}vh` }}>
      <div className="sticky top-0 h-[100svh] w-full overflow-hidden">
        <canvas
          ref={canvasRef}
          className="absolute inset-0 h-full w-full transition-opacity duration-700"
          style={{ opacity: state === "ready" ? 1 : 0 }}
          aria-hidden="true"
        />
        <div ref={curtainRef} className="pointer-events-none absolute inset-0" style={{ opacity: 0 }} />
        <div ref={washRef} className="pointer-events-none absolute inset-0 hidden md:block" style={{ opacity: 0 }} />

        <div ref={hintRef} className="pointer-events-none absolute inset-x-0 bottom-12 flex flex-col items-center gap-3" style={{ opacity: 0 }}>
          <span className="text-xs tracking-wide text-slate-400">{t("scrollHint")}</span>
          <span className="flex h-9 w-6 justify-center rounded-full border border-slate-300 pt-2">
            <span className="h-2 w-[3px] animate-bounce rounded-full bg-slate-400" />
          </span>
        </div>
        {/* Play by itself, or leave the story behind. Both are there for as long as the story runs. */}
        <div
          ref={controlsRef}
          className="absolute inset-x-0 bottom-6 z-10 flex flex-wrap items-center justify-center gap-2 px-4 transition-opacity"
          style={{ opacity: 0, pointerEvents: "none" }}
          data-scroll-controls
        >
          <button type="button" onClick={() => (auto ? stopAuto() : startAuto())} className="inline-flex items-center gap-2 rounded-[2px] border border-slate-200/80 bg-white/80 px-4 py-2 text-sm text-slate-700 shadow-sm backdrop-blur hover:bg-white">
            <span className="material-symbols-outlined text-[18px] leading-none" aria-hidden="true">{auto ? "pause" : "play_arrow"}</span>
            {auto ? t("pause") : t("play")}
          </button>
          <button type="button" onClick={skip} className="inline-flex items-center gap-2 rounded-[2px] border border-slate-200/80 bg-white/80 px-4 py-2 text-sm text-slate-700 shadow-sm backdrop-blur hover:bg-white" data-skip-film>
            {t("skip")}
            <span className="material-symbols-outlined text-[18px] leading-none" aria-hidden="true">keyboard_double_arrow_down</span>
          </button>
        </div>

        {captions.map((c, index) => {
          const right = c.side === "right";
          const light = c.ink === "light";
          const ink = light ? "text-white [text-shadow:0_1px_14px_rgba(3,11,31,0.85)]" : "text-slate-900";
          const sub = light ? "text-slate-200 [text-shadow:0_1px_10px_rgba(3,11,31,0.9)]" : "text-slate-600";
          const rule = light ? "bg-white/60" : "bg-slate-400";
          const lineLength = `${c.line ?? 7}vw`;
          const body = (
            <>
              <span className={`block font-display text-xl font-semibold tracking-tight sm:text-2xl ${ink}`}>{c.title}</span>
              <span className={`mt-2 block text-sm leading-6 ${sub}`}>{c.text}</span>
              {c.items?.length && c.itemsTitle ? (
                <span className={`mt-3 block text-[11px] font-semibold uppercase tracking-[0.14em] ${sub}`}>{c.itemsTitle}</span>
              ) : null}
              {c.items?.length ? (
                <span className={`${c.itemsTitle ? "mt-1.5" : "mt-3"} flex flex-wrap gap-x-4 gap-y-1.5 text-xs ${right ? "" : "md:justify-end"} ${sub}`}>
                  {c.items.map((item) => (
                    <span key={item.label} className="inline-flex items-center gap-1.5">
                      <span className={`h-1.5 w-1.5 rounded-full ${item.dot ?? (light ? "bg-white/70" : "bg-slate-400")}`} />
                      <span className={ink}>{item.label}</span>
                      {item.detail ? <span>{item.detail}</span> : null}
                    </span>
                  ))}
                </span>
              ) : null}
            </>
          );
          return (
            <div
              key={c.title}
              ref={(node) => { captionRefs.current[index] = node; }}
              className="pointer-events-none absolute inset-0"
              style={{ opacity: 0, visibility: "hidden" }}
            >
              {/* the dot, pinned to the thing in the scene */}
              <span ref={(node) => { pinRefs.current[index] = node; }} className="absolute left-0 top-0">
                {c.bare ? null : (
                  <>
                    <span
                      className="absolute -left-[6px] -top-[6px] h-3 w-3 rounded-full bg-blue-500 ring-4 ring-blue-500/25"
                      style={{ transform: "scale(calc(0.4 + 0.6 * var(--o, 0)))" }}
                    />
                    <span className="absolute -left-[14px] -top-[14px] h-7 w-7 animate-ping rounded-full bg-blue-400/30" />
                  </>
                )}
                {/* wide screens: a line from the dot, with the text at its end */}
                <span
                  className={`absolute top-0 hidden h-px md:block ${rule} ${c.bare ? (right ? "left-0 origin-left" : "right-0 origin-right") : right ? "left-[10px] origin-left" : "right-[10px] origin-right"}`}
                  style={{ width: lineLength, transform: "scaleX(var(--o, 0))" }}
                />
                <span
                  className={`absolute top-0 hidden w-[min(21rem,30vw)] md:block ${right ? "text-left" : "text-right"}`}
                  style={{
                    [right ? "left" : "right"]: `calc(${lineLength} + ${c.bare ? 12 : 22}px)`,
                    transform: `translateY(${["-85%", "-12px", "-40%"][index % 3]}) translateY(calc((1 - var(--o, 0)) * 18px))`,
                  }}
                >
                  {body}
                </span>
              </span>
              {/* narrow screens: the text sits in a card at the bottom */}
              <span
                className={`absolute inset-x-4 bottom-24 block rounded-[2px] px-4 py-3 backdrop-blur md:hidden ${light ? "bg-slate-950/55" : "bg-white/80"}`}
                style={{ transform: "translateY(calc((1 - var(--o, 0)) * 14px))" }}
              >
                {body}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
