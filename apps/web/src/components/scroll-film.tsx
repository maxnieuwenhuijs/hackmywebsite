"use client";

// Apple-style scroll film: a sticky canvas that shows one frame per scroll position.
// Frames live in /public/scroll/<clip>/001.webp ... and are drawn with object-fit: cover.

import { useEffect, useRef, useState } from "react";
import { useT } from "@/i18n/client";

export type CaptionItem = { label: string; detail?: string; dot?: string };
export type Caption = {
  from: number;
  to: number;
  title: string;
  text: string;
  items?: CaptionItem[];
  /** Where the dot sits on the frame, in percent of width and height. */
  dot: [number, number];
  /** Where the dot ends up when the object moves during the caption. */
  dotEnd?: [number, number];
  /** Extra stops for a dot that follows a curved path: [fraction of the caption, x, y]. */
  dotPath?: [number, number, number][];
  /** Length of the line from the dot to the text, in vw. */
  line?: number;
  /** No dot of its own: the line runs straight into the thing it points at. */
  bare?: boolean;
  /** Which side of the dot the text goes. */
  side?: "left" | "right";
  /** "light" when the frame behind is bright, so the text turns dark. */
  tone?: "light" | "dark";
};

export function ScrollFilm({
  clip,
  mobileClip,
  frames,
  captions,
  heightVh = 400,
  id,
}: {
  id?: string;
  clip: string;
  mobileClip?: string;
  frames: number;
  captions: Caption[];
  heightVh?: number;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imagesRef = useRef<HTMLImageElement[]>([]);
  const t = useT("scrollFilm");
  const [progress, setProgress] = useState(0);
  const [box, setBox] = useState({ w: 1600, h: 900 });

  // The frames are drawn with object-fit: cover, so a dot given in percent of the frame
  // must be mapped through the same crop to land on the object.
  useEffect(() => {
    const measure = () => setBox({ w: window.innerWidth, h: window.innerHeight });
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const ASPECT = 16 / 9;
  const scale = Math.max(box.w / ASPECT, box.h) ;
  const drawnW = scale * ASPECT;
  const drawnH = scale;
  const place = (x: number, y: number) => ({
    left: (box.w - drawnW) / 2 + (x / 100) * drawnW,
    top: (box.h - drawnH) / 2 + (y / 100) * drawnH,
  });

  useEffect(() => {
    const images: HTMLImageElement[] = [];
    const folder = mobileClip && window.matchMedia("(max-width: 820px)").matches ? mobileClip : clip;
    for (let i = 1; i <= frames; i += 1) {
      const img = new Image();
      img.decoding = "async";
      img.src = `/scroll/${folder}/${String(i).padStart(3, "0")}.webp`;
      if (i === 1) img.onload = () => draw(0);
      images.push(img);
    }
    imagesRef.current = images;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;

    let target = 0;
    let current = 0;
    let running = false;

    function loop() {
      current += (target - current) * 0.12;
      if (Math.abs(target - current) < 0.0002) current = target;
      setProgress(current);
      draw(current);
      if (current !== target) raf = requestAnimationFrame(loop);
      else running = false;
    }

    function draw(p: number) {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const exact = Math.min(frames - 1, Math.max(0, p * (frames - 1)));
      const index = Math.floor(exact);
      const frac = exact - index;
      let img = imagesRef.current[index];
      const next = imagesRef.current[Math.min(frames - 1, index + 1)];
      // Fall back to the nearest frame that has loaded.
      for (let k = index; (!img || !img.complete) && k >= 0; k -= 1) img = imagesRef.current[k];
      if (!img || !img.complete || !img.naturalWidth) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const scale = Math.max(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight);
      const dw = img.naturalWidth * scale;
      const dh = img.naturalHeight * scale;
      ctx.globalAlpha = 1;
      ctx.drawImage(img, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
      if (frac > 0.01 && next && next.complete && next.naturalWidth && next !== img) {
        ctx.globalAlpha = frac;
        ctx.drawImage(next, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
        ctx.globalAlpha = 1;
      }
    }

    function onScroll() {
      const wrap = wrapRef.current;
      if (!wrap) return;
      const rect = wrap.getBoundingClientRect();
      const total = wrap.offsetHeight - window.innerHeight;
      target = reduced ? 1 : Math.min(1, Math.max(0, -rect.top / Math.max(1, total)));
      if (reduced) {
        current = target;
        setProgress(current);
        draw(current);
        return;
      }
      if (!running) {
        running = true;
        raf = requestAnimationFrame(loop);
      }
    }

    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [clip, mobileClip, frames]);

  const [auto, setAuto] = useState(false);
  const autoRef = useRef<{ raf: number }>({ raf: 0 });
  const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  function filmBounds() {
    const wrap = wrapRef.current;
    if (!wrap) return null;
    const top = wrap.getBoundingClientRect().top + window.scrollY;
    return { top, end: top + wrap.offsetHeight - window.innerHeight };
  }

  function glide(from: number, to: number, ms: number, curve: (t: number) => number, done?: () => void) {
    cancelAnimationFrame(autoRef.current.raf);
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      window.scrollTo(0, from + (to - from) * curve(t));
      if (t < 1) autoRef.current.raf = requestAnimationFrame(step);
      else done?.();
    };
    autoRef.current.raf = requestAnimationFrame(step);
  }

  function stopAuto() {
    cancelAnimationFrame(autoRef.current.raf);
    setAuto(false);
  }

  function startAuto() {
    const b = filmBounds();
    if (!b) return;
    setAuto(true);
    const inside = window.scrollY >= b.top && window.scrollY < b.end;
    const from = inside ? window.scrollY : b.top + window.innerHeight * 0.05;
    const left = (b.end - from) / Math.max(1, b.end - b.top);
    const run = () => glide(from, b.end, Math.max(2000, 45000 * left), (t) => t, () => setAuto(false));
    if (Math.abs(window.scrollY - from) > 4) glide(window.scrollY, from, 900, ease, run);
    else run();
  }

  // "Skip": straight to whatever follows the film on the page.
  function skip() {
    stopAuto();
    const next = wrapRef.current?.nextElementSibling;
    if (!(next instanceof HTMLElement)) return;
    const to = window.scrollY + next.getBoundingClientRect().top;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) window.scrollTo(0, to);
    else glide(window.scrollY, to, 700, ease);
  }

  // The user's own scrolling always wins over the automatic run.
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

  // "How it works" (href="#<id>") glides to the start of the film; scrolling is then yours.
  useEffect(() => {
    if (!id) return;
    function jump(event: MouseEvent) {
      const link = (event.target as HTMLElement)?.closest(`a[href="#${id}"]`);
      const b = filmBounds();
      if (!link || !b) return;
      event.preventDefault();
      startAuto();
    }
    document.addEventListener("click", jump);
    return () => document.removeEventListener("click", jump);
  }, [id]);

  return (
    <section id={id} ref={wrapRef} className="relative bg-white" style={{ height: `${heightVh}vh` }}>
      <div className="sticky top-0 h-[100svh] w-full overflow-hidden">
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden="true" />
        <div className="absolute inset-0 bg-linear-to-b from-[#04122e]/30 via-transparent to-[#04122e]/45" />

        <div
          className="pointer-events-none absolute inset-0 bg-slate-50"
          style={{ opacity: Math.max(0, (progress - 0.998) / 0.002) }}
        />
        {(() => {
          let side: "left" | "right" | null = null;
          let strength = 0;
          let dark = false;
          captions.forEach((c) => {
            const ramp = Math.min(0.025, (c.to - c.from) / 3);
            const o = Math.max(0, Math.min(1, (progress - (c.from - ramp)) / ramp, (c.to + ramp - progress) / ramp));
            if (o > strength) {
              strength = o;
              side = (c.side ?? (c.dot[0] < 50 ? "right" : "left")) as "left" | "right";
              dark = c.tone === "dark";
            }
          });
          if (!side || strength <= 0) return null;
          const toward = side === "right" ? "to left" : "to right";
          return (
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                opacity: strength,
                background: dark
                  ? `linear-gradient(${toward}, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.9) 38%, rgba(255,255,255,0.55) 62%, rgba(255,255,255,0) 86%)`
                  : `linear-gradient(${toward}, rgba(255,255,255,0.82) 0%, rgba(255,255,255,0.6) 30%, rgba(255,255,255,0.15) 62%, rgba(255,255,255,0) 80%)`,
              }}
            />
          );
        })()}
        <div
          className="pointer-events-none absolute inset-x-0 bottom-12 flex flex-col items-center gap-3"
          style={{ opacity: Math.max(0, Math.min(1, (progress - 0.975) / 0.02)), transform: `translateY(${(1 - Math.max(0, Math.min(1, (progress - 0.975) / 0.02))) * 10}px)` }}
        >
          <span className="text-xs tracking-wide text-slate-400">{t("scrollHint")}</span>
          <span className="flex h-9 w-6 justify-center rounded-full border border-slate-300 pt-2">
            <span className="h-2 w-[3px] animate-bounce rounded-full bg-slate-400" />
          </span>
        </div>
        {/* Play by itself, or leave the film behind. Both are there for as long as the film runs. */}
        <div
          className="absolute inset-x-0 bottom-6 z-10 flex flex-wrap items-center justify-center gap-2 px-4 transition-opacity"
          style={{ opacity: progress > 0.002 && progress < 0.97 ? 1 : 0, pointerEvents: progress > 0.002 && progress < 0.97 ? "auto" : "none" }}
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
          const ramp = Math.min(0.025, (c.to - c.from) / 3);
          const fadeIn = (progress - (c.from - ramp)) / ramp;
          const fadeOut = (c.to + ramp - progress) / ramp;
          const o = Math.max(0, Math.min(1, fadeIn, fadeOut));
          if (o <= 0) return null;
          const k = Math.max(0, Math.min(1, (progress - c.from) / Math.max(0.001, c.to - c.from)));
          const stops: [number, number, number][] = [[0, c.dot[0], c.dot[1]], ...(c.dotPath ?? []), [1, ...(c.dotEnd ?? c.dot)] as [number, number, number]];
          let seg = 0;
          while (seg < stops.length - 2 && k > stops[seg + 1][0]) seg += 1;
          const [k0, x0, y0] = stops[seg];
          const [k1, x1, y1] = stops[seg + 1];
          const t = Math.max(0, Math.min(1, (k - k0) / Math.max(0.0001, k1 - k0)));
          const x = x0 + (x1 - x0) * t;
          const y = y0 + (y1 - y0) * t;
          const right = (c.side ?? (x < 50 ? "right" : "left")) === "right";
          const light = true;
          const ink = light ? "text-slate-900" : "text-white";
          const sub = light ? "text-slate-600" : "text-slate-300";
          const line = light ? "bg-slate-400" : "bg-white/60";
          const lineLength = `${c.line ?? 8}vw`;
          return (
            <div key={c.title} className="pointer-events-none absolute inset-0" style={{ opacity: Math.min(1, o * 1.4) }}>
              {/* the dot, pinned to the thing in the frame */}
              <span className="absolute" style={place(x, y)}>
                {c.bare ? null : (
                  <>
                    <span
                      className="absolute -left-[6px] -top-[6px] h-3 w-3 rounded-full bg-blue-500 ring-4 ring-blue-500/25"
                      style={{ transform: `scale(${0.4 + 0.6 * o})` }}
                    />
                    <span className="absolute -left-[14px] -top-[14px] h-7 w-7 animate-ping rounded-full bg-blue-400/30" />
                  </>
                )}
                {/* the line, drawn out from the dot */}
                <span
                  className={`absolute top-0 h-px ${line} ${c.bare ? (right ? "left-0 origin-left" : "right-0 origin-right") : right ? "left-[10px] origin-left" : "right-[10px] origin-right"}`}
                  style={{ width: lineLength, transform: `scaleX(${o})` }}
                />
                {/* the text, at the end of the line */}
                <span
                  className={`absolute top-0 block w-[min(20rem,28vw)] ${right ? "text-left" : "text-right"}`}
                  style={{
                    [right ? "left" : "right"]: `calc(${lineLength} + ${c.bare ? 12 : 22}px)`,
                    transform: `translate(${(1 - o) * (right ? -12 : 12)}px, ${["-85%", "-12px", "-40%"][index % 3]})`,

                  }}
                >
                  <span className={`block font-display text-xl font-semibold tracking-tight sm:text-2xl ${ink}`}>{c.title}</span>
                  <span className={`mt-2 block text-sm leading-6 ${sub}`}>{c.text}</span>
                  {c.items?.length ? (
                    <span className={`mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs ${right ? "" : "justify-end"} ${sub}`}>
                      {c.items.map((item) => (
                        <span key={item.label} className="inline-flex items-center gap-1.5">
                          <span className={`h-1.5 w-1.5 rounded-full ${item.dot ?? (light ? "bg-slate-400" : "bg-white/70")}`} />
                          <span className={ink}>{item.label}</span>
                          {item.detail ? <span>{item.detail}</span> : null}
                        </span>
                      ))}
                    </span>
                  ) : null}
                </span>
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
